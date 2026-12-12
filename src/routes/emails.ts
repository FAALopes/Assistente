import { Router, Request, Response } from 'express';
import { RuleAction } from '@prisma/client';
import { isValidCategory, listCategories, categoryMarksRead } from '../services/categories';
import { ruleText } from '../services/ruleEngine';

// Priorities ticked "marcar como lido": the email is marked as read on the server and here.
// Best effort: a mailbox that fails does not undo the priority.
async function markReadForCategory(category: string, ids: string[]): Promise<void> {
  if (!(await categoryMarksRead(category))) return;
  const unread = await prisma.email.findMany({
    where: { id: { in: ids }, isRead: false },
    select: { id: true, accountId: true, externalId: true },
  });
  for (const e of unread) {
    try {
      await markRead(e.accountId, e.externalId);
      await prisma.email.update({ where: { id: e.id }, data: { isRead: true } });
    } catch (err: any) {
      console.error('Error marking as read (priority):', err?.message);
    }
  }
}
import { prisma } from '../index';
import { deleteEmail as mailDeleteEmail, moveEmailToInbox as mailMoveToInbox, moveEmailToFolder as mailMoveToFolder, getRawMime, importMime, getComposeDefaults, sendComposed, markRead } from '../services/mailService';
import { getValidToken, fetchMessageBody } from '../services/graphService';
import { fetchImapMessageBody, parseExternalId } from '../services/imapService';
import { resolveFolderId, resolveFolderIdForAccounts } from '../services/folderResolver';
import { fetchBody, checkAndStore } from '../services/riskScan';
import { startSyncJob } from '../services/syncJob';
import { learnCategory, learnMove, learnRead } from '../services/ruleLearning';
import { classifyJunkEmails, recordOverride, TriageActionType, TriageClassification } from '../services/triageService';

const router = Router();

// GET /api/emails - List emails with filters
router.get('/', async (req: Request, res: Response) => {
  try {
    const {
      account,
      category,
      folder,
      search,
      page = '1',
      limit = '50',
      sortField,
      sortOrder,
    } = req.query;

    const pageNum = Math.max(1, parseInt(page as string, 10));
    // The list shows the whole folder (no pages); 20k is just a safety cap for the "all folders" view
    const limitNum = Math.min(20000, Math.max(1, parseInt(limit as string, 10)));
    const skip = (pageNum - 1) * limitNum;

    const where: any = {};

    if (account && typeof account === 'string') {
      where.accountId = account;
    }

    if (folder && typeof folder === 'string') {
      where.folder = folder;
    }

    if (category && typeof category === 'string') {
      where.category = category;
    }

    // "INBOXES": everything not yet categorised sitting in the inbox of every mailbox
    if (req.query.inboxes === '1' || req.query.inboxes === 'true') {
      const ids = (await prisma.emailAccount.findMany({ select: { id: true } })).map((a) => a.id);
      const inbox = await resolveFolderIdForAccounts(ids, 'inbox');
      const pairs = [...inbox.entries()].map(([accountId, folder]) => ({ accountId, folder }));
      where.AND = [{ OR: pairs.length > 0 ? pairs : [{ id: '__none__' }] }, { category: 'UNCATEGORIZED' }];
    }

    // "AGORA": unread mail, not yet categorised, sitting in the inbox of every mailbox
    if (req.query.agora === '1' || req.query.agora === 'true') {
      where.isRead = false;
      const ids = (await prisma.emailAccount.findMany({ select: { id: true } })).map((a) => a.id);
      const inbox = await resolveFolderIdForAccounts(ids, 'inbox');
      const pairs = [...inbox.entries()].map(([accountId, folder]) => ({ accountId, folder }));
      where.AND = [{ OR: pairs.length > 0 ? pairs : [{ id: '__none__' }] }, { category: 'UNCATEGORIZED' }];
    }

    // "AGORA tratados": mail the automatic rules took out of AGORA (not reverted, not cleared)
    const isAutoView = req.query.agoraTratados === '1' || req.query.agoraTratados === 'true';
    if (isAutoView) {
      const apps = await prisma.ruleApplication.findMany({
        where: { auto: true, reverted: false, acknowledgedAt: null }, select: { emailId: true },
      });
      where.id = { in: apps.map((a) => a.emailId) };
    }

    // "TRATAR": mail already categorised (read or not) sitting in the inbox of every mailbox
    if (req.query.tratar === '1' || req.query.tratar === 'true') {
      const ids = (await prisma.emailAccount.findMany({ select: { id: true } })).map((a) => a.id);
      const inbox = await resolveFolderIdForAccounts(ids, 'inbox');
      const pairs = [...inbox.entries()].map(([accountId, folder]) => ({ accountId, folder }));
      where.AND = [{ OR: pairs.length > 0 ? pairs : [{ id: '__none__' }] }, { category: { not: 'UNCATEGORIZED' } }];
    }

    // An Assunto: every email in it, whatever the mailbox or folder
    if (req.query.topic && typeof req.query.topic === 'string') {
      const links = await prisma.emailTopic.findMany({ where: { topicId: req.query.topic, removedAt: null }, select: { emailId: true } });
      where.id = { in: links.map((l) => l.emailId) };
    }

    // "SPAM": everything sitting in the junk folder of every mailbox
    if (req.query.spam === '1' || req.query.spam === 'true') {
      const ids = (await prisma.emailAccount.findMany({ select: { id: true } })).map((a) => a.id);
      const junk = await resolveFolderIdForAccounts(ids, 'junkemail');
      const pairs = [...junk.entries()].map(([accountId, folder]) => ({ accountId, folder }));
      // ...plus the inbox mail whose links look like fraud (high risk), for the user to decide
      const inbox = await resolveFolderIdForAccounts(ids, 'inbox');
      const risky = [...inbox.entries()].map(([accountId, folder]) => ({ accountId, folder, riskLevel: 'HIGH' }));
      const any = [...pairs, ...risky];
      where.AND = [{ OR: any.length > 0 ? any : [{ id: '__none__' }] }];
    }

    if (search && typeof search === 'string') {
      where.OR = [
        { from: { contains: search, mode: 'insensitive' } },
        { subject: { contains: search, mode: 'insensitive' } },
        { bodyPreview: { contains: search, mode: 'insensitive' } },
      ];
    }

    // Build sort order
    const allowedSortFields = ['from', 'subject', 'receivedAt', 'folder', 'category'];
    const field = typeof sortField === 'string' && allowedSortFields.includes(sortField) ? sortField : 'receivedAt';
    const direction = sortOrder === 'ascend' ? 'asc' : 'desc';
    // AGORA and SPAM group the mail by mailbox, in the same order as the accounts in the sidebar
    // (unless the user sorted by a column)
    const isAgora = ['inboxes', 'spam', 'agora', 'tratar', 'agoraTratados'].some((k) => req.query[k] === '1' || req.query[k] === 'true');
    const orderBy: any = isAgora && !sortField
      ? [{ account: { sortOrder: 'asc' } }, { account: { createdAt: 'desc' } }, { receivedAt: 'desc' }]
      : { [field]: direction };

    // Sorting by priority (the category) follows the order set in the categories window, not the
    // alphabet, so it is done here; within a priority: mailbox, then newest first.
    // It is the default order of TRATAR.
    const isTratar = req.query.tratar === '1' || req.query.tratar === 'true';
    const byPriority = sortField === 'category' || (isTratar && !sortField);
    const include = { account: { select: { id: true, email: true, displayName: true } } };

    let emails;
    let total: number;
    if (byPriority) {
      const rank = new Map((await listCategories()).map((c, i) => [c.key, i]));
      const dir = sortField === 'category' && sortOrder !== 'ascend' ? -1 : 1;
      const all = await prisma.email.findMany({
        where,
        orderBy: [{ account: { sortOrder: 'asc' } }, { account: { createdAt: 'desc' } }, { receivedAt: 'desc' }],
        include,
      });
      const r = (k: string) => rank.get(k) ?? rank.size;
      all.sort((a, b) => dir * (r(a.category) - r(b.category))); // stable: keeps mailbox/date order
      total = all.length;
      emails = all.slice(skip, skip + limitNum);
    } else {
      [emails, total] = await Promise.all([
        prisma.email.findMany({ where, orderBy, take: limitNum, skip, include }),
        prisma.email.count({ where }),
      ]);
    }

    // AGORA tratados: each row says which rule treated it, for the revert button
    if (isAutoView && emails.length > 0) {
      const apps = await prisma.ruleApplication.findMany({
        where: { auto: true, reverted: false, acknowledgedAt: null, emailId: { in: emails.map((e: any) => e.id) } },
        orderBy: { appliedAt: 'desc' },
      });
      const rules = new Map((await prisma.rule.findMany({ where: { id: { in: [...new Set(apps.map((a) => a.ruleId))] } } })).map((r) => [r.id, r]));
      const folderNames = new Map((await prisma.mailFolder.findMany({
        where: { id: { in: apps.map((a) => a.movedToFolder).filter((x): x is string => !!x) } },
        select: { accountId: true, id: true, displayName: true },
      })).map((f) => [`${f.accountId}|${f.id}`, f.displayName]));
      const byEmail = new Map<string, typeof apps[0]>();
      for (const a of apps) if (!byEmail.has(a.emailId)) byEmail.set(a.emailId, a);
      emails = emails.map((e: any) => {
        const a = byEmail.get(e.id);
        if (!a) return e;
        const r = rules.get(a.ruleId);
        const moved = a.movedToFolder ? folderNames.get(`${e.accountId}|${a.movedToFolder}`) : null;
        return { ...e, autoRule: {
          applicationId: a.id, rule: `${r ? ruleText(r) : '(regra apagada)'}${a.movedToFolder ? ` · → ${moved || 'pasta'}` : ''}${a.forwardedTo ? ` · reencaminhado para ${a.forwardedTo}` : ''}`, newCategory: a.newCategory,
          markedRead: a.markedRead, appliedAt: a.appliedAt,
        } };
      });
    }

    // The Assuntos of each email (the links are few: read them all and match here)
    const topicLinks = await prisma.emailTopic.findMany({
      where: { removedAt: null },
      select: { emailId: true, topic: { select: { id: true, name: true, color: true, archived: true } } },
    });
    if (topicLinks.length > 0) {
      const byEmail = new Map<string, { id: string; name: string; color: string | null; archived: boolean }[]>();
      for (const l of topicLinks) {
        const list = byEmail.get(l.emailId) ?? [];
        list.push(l.topic);
        byEmail.set(l.emailId, list);
      }
      emails = emails.map((e: any) => (byEmail.has(e.id) ? { ...e, topics: byEmail.get(e.id) } : e));
    }

    res.json({
      data: emails,
      total,
      page: pageNum,
      limit: limitNum,
    });
  } catch (error) {
    console.error('Error fetching emails:', error);
    res.status(500).json({ error: 'Failed to fetch emails' });
  }
});

// POST /api/emails/sync - Triggers the background sync job (returns immediately).
// For progress, poll /api/sync/status/:jobId.
router.post('/sync', async (_req: Request, res: Response) => {
  try {
    const jobId = await startSyncJob();
    res.json({ message: 'Sync started', jobId });
  } catch (error: any) {
    console.error('Error starting sync:', error);
    res.status(500).json({ error: 'Failed to start sync' });
  }
});

// GET /api/emails/folders - List available folders (optionally per account)
// Reads from MailFolder table (populated by sync job) and joins with email counts.
router.get('/folders', async (req: Request, res: Response) => {
  try {
    const { account } = req.query;

    const accounts = await prisma.emailAccount.findMany({ select: { id: true } });

    const mailFolders = await prisma.mailFolder.findMany({
      where: account && typeof account === 'string' ? { accountId: account } : {},
      orderBy: [{ path: 'asc' }],
    });

    // Group email counts by account + folder (total + unread)
    const counts = await prisma.email.groupBy({
      by: ['accountId', 'folder'],
      _count: { id: true },
    });
    const unreadCounts = await prisma.email.groupBy({
      by: ['accountId', 'folder'],
      where: { isRead: false },
      _count: { id: true },
    });
    const countMap: Record<string, number> = {};
    const unreadMap: Record<string, number> = {};
    for (const c of counts) countMap[`${c.accountId}:${c.folder}`] = c._count.id;
    for (const c of unreadCounts) unreadMap[`${c.accountId}:${c.folder}`] = c._count.id;

    const toRow = (f: typeof mailFolders[number]) => ({
      id: f.id,
      label: f.displayName,
      path: f.path,
      depth: f.depth,
      wellKnownName: f.wellKnownName,
      parentId: f.parentId,
      count: countMap[`${f.accountId}:${f.id}`] || 0,
      unreadCount: unreadMap[`${f.accountId}:${f.id}`] || 0,
      lastMovedToAt: f.lastMovedToAt,
    });

    if (account && typeof account === 'string') {
      res.json(mailFolders.map(toRow));
      return;
    }

    const byAccount: Record<string, ReturnType<typeof toRow>[]> = {};
    for (const acc of accounts) byAccount[acc.id] = [];
    for (const f of mailFolders) {
      if (!byAccount[f.accountId]) byAccount[f.accountId] = [];
      byAccount[f.accountId].push(toRow(f));
    }
    res.json(byAccount);
  } catch (error) {
    console.error('Error fetching folders:', error);
    res.status(500).json({ error: 'Failed to fetch folders' });
  }
});

// POST /api/emails/folders/forget-recent - take a folder out of the "last used folders" list
router.post('/folders/forget-recent', async (req: Request, res: Response) => {
  try {
    const { accountId, folderId } = req.body || {};
    if (typeof accountId !== 'string' || typeof folderId !== 'string') {
      res.status(400).json({ error: 'accountId and folderId are required' });
      return;
    }
    await prisma.mailFolder.update({
      where: { accountId_id: { accountId, id: folderId } },
      data: { lastMovedToAt: null },
    });
    res.json({ ok: true });
  } catch (error) {
    console.error('Error forgetting recent folder:', error);
    res.status(500).json({ error: 'Failed to update folder' });
  }
});

// PATCH /api/emails/bulk/category - Bulk update category
// (must stay before /:id/category, which would otherwise take "bulk" for an email id)
router.patch('/bulk/category', async (req: Request, res: Response) => {
  try {
    const { ids, category } = req.body;

    if (!ids || !Array.isArray(ids) || !category) {
      res.status(400).json({ error: 'ids (array) and category are required' });
      return;
    }
    if (typeof category !== 'string' || !(await isValidCategory(category))) {
      res.status(400).json({ error: 'Invalid category' });
      return;
    }

    const result = await prisma.email.updateMany({
      where: { id: { in: ids } },
      data: { category, categorySetAt: new Date() },
    });
    await markReadForCategory(category, ids);
    const sample = await prisma.email.findMany({ where: { id: { in: ids } }, select: { from: true }, distinct: ['from'], take: 50 });
    for (const e of sample) await learnCategory(e, category);

    res.json({ updated: result.count });
  } catch (error) {
    console.error('Error bulk updating category:', error);
    res.status(500).json({ error: 'Failed to bulk update category' });
  }
});

// PATCH /api/emails/:id/category - Update email category
router.patch('/:id/category', async (req: Request, res: Response) => {
  try {
    const id = req.params.id as string;
    const { category } = req.body;

    if (!category || typeof category !== 'string' || !(await isValidCategory(category))) {
      res.status(400).json({ error: 'Invalid category' });
      return;
    }

    const email = await prisma.email.findUnique({ where: { id } });
    if (!email) {
      res.status(404).json({ error: 'Email not found' });
      return;
    }

    let updated = await prisma.email.update({
      where: { id },
      data: {
        category,
        categorySetAt: new Date(),
      },
    });
    if (!updated.isRead) {
      await markReadForCategory(category, [id]);
      updated = (await prisma.email.findUnique({ where: { id } })) || updated;
    }

    // Learning: the same priority on 3 emails of a sender suggests a rule (never active by itself)
    void learnCategory(email, category);

    res.json({ email: updated });
  } catch (error) {
    console.error('Error updating email category:', error);
    res.status(500).json({ error: 'Failed to update email category' });
  }
});

// POST /api/emails/bulk/delete - Bulk delete emails
router.post('/bulk/delete', async (req: Request, res: Response) => {
  try {
    const { ids } = req.body;

    if (!ids || !Array.isArray(ids)) {
      res.status(400).json({ error: 'ids (array) is required' });
      return;
    }

    const emails = await prisma.email.findMany({
      where: { id: { in: ids } },
      include: { account: true },
    });

    // Try to delete from Graph for each email
    for (const email of emails) {
      try {
        await mailDeleteEmail(email.accountId, email.externalId);
      } catch (graphError: any) {
        console.error(`Graph delete error for ${email.id}:`, graphError.message);
      }
    }

    // Remove from local DB
    const result = await prisma.email.deleteMany({
      where: { id: { in: ids } },
    });

    res.json({ deleted: result.count });
  } catch (error) {
    console.error('Error bulk deleting emails:', error);
    res.status(500).json({ error: 'Failed to bulk delete emails' });
  }
});

// DELETE /api/emails/:id - Delete email (move to trash via Graph)
// GET /api/emails/:id/body - Fetch full body (HTML or text) on demand
router.get('/:id/body', async (req: Request, res: Response) => {
  try {
    const id = req.params.id as string;
    const email = await prisma.email.findUnique({ where: { id }, include: { account: true } });
    if (!email) { res.status(404).json({ error: 'Email not found' }); return; }

    if (email.account.provider === 'MICROSOFT' || email.account.provider === 'IMAP') {
      const body = await fetchBody(email);
      // Phishing check on what was just read (kept on the email, shown above the body)
      const risk = await checkAndStore(email, body).catch(() => null);
      res.json({ ...body, risk });
      return;
    }
    res.status(400).json({ error: 'Unsupported provider' });
  } catch (e: any) {
    console.error('Error fetching email body:', e);
    res.status(500).json({ error: e?.message || 'Failed to fetch body' });
  }
});

// POST /api/emails/:id/risk - the user's verdict on a phishing warning: { safe: true } clears it
// (and it is not raised again for this email); { safe: false } lets it be analysed again
router.post('/:id/risk', async (req: Request, res: Response) => {
  try {
    const safe = req.body?.safe !== false;
    const email = await prisma.email.update({
      where: { id: req.params.id as string },
      data: safe ? { riskLevel: 'SAFE' } : { riskLevel: null, riskCheckedAt: null },
      select: { id: true, riskLevel: true },
    });
    res.json(email);
  } catch (e: any) {
    res.status(404).json({ error: 'Email not found' });
  }
});

// POST /api/emails/:id/read - mark as read, on the server and here
router.post('/:id/read', async (req: Request, res: Response) => {
  try {
    const email = await prisma.email.findUnique({ where: { id: req.params.id as string } });
    if (!email) { res.status(404).json({ error: 'Email not found' }); return; }
    const manual = req.body?.manual === true; // "Marcar como lido" from the menu, not opening it
    if (!email.isRead) {
      await markRead(email.accountId, email.externalId);
      await prisma.email.update({ where: { id: email.id }, data: { isRead: true, ...(manual ? { manualReadAt: new Date() } : {}) } });
      if (manual) void learnRead(email);
    }
    res.json({ ok: true });
  } catch (e: any) {
    console.error('Error marking as read:', e?.message);
    res.status(502).json({ error: `Não ficou marcado como lido: ${e?.message || 'erro'}` });
  }
});

const MODES = ['reply', 'replyAll', 'forward'];
const ADDR = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;

// GET /api/emails/counts - how many emails each view button holds (same rules as the list)
router.get('/counts', async (_req: Request, res: Response) => {
  try {
    const ids = (await prisma.emailAccount.findMany({ select: { id: true } })).map((a) => a.id);
    const none = [{ id: '__none__' }];
    const inboxPairs = [...(await resolveFolderIdForAccounts(ids, 'inbox')).entries()].map(([accountId, folder]) => ({ accountId, folder }));
    const junkPairs = [...(await resolveFolderIdForAccounts(ids, 'junkemail')).entries()].map(([accountId, folder]) => ({ accountId, folder }));
    const inb = { OR: inboxPairs.length > 0 ? inboxPairs : none };
    const spamOr = [...junkPairs, ...inboxPairs.map((p) => ({ ...p, riskLevel: 'HIGH' }))];
    const apps = await prisma.ruleApplication.findMany({
      where: { auto: true, reverted: false, acknowledgedAt: null }, select: { emailId: true },
    });
    const [agora, agoraTratados, tratar, inboxes, spam] = await Promise.all([
      prisma.email.count({ where: { AND: [inb, { category: 'UNCATEGORIZED' }], isRead: false } }),
      prisma.email.count({ where: { id: { in: [...new Set(apps.map((a) => a.emailId))] } } }),
      prisma.email.count({ where: { AND: [inb, { category: { not: 'UNCATEGORIZED' } }] } }),
      prisma.email.count({ where: { AND: [inb, { category: 'UNCATEGORIZED' }] } }),
      prisma.email.count({ where: { OR: spamOr.length > 0 ? spamOr : none } }),
    ]);
    res.json({ agora, agoraTratados, tratar, inboxes, spam });
  } catch (error) {
    console.error('Error counting emails:', error);
    res.status(500).json({ error: 'Failed to count emails' });
  }
});

// GET /api/emails/used-addresses - addresses mail was sent to, most recent first
router.get('/used-addresses', async (_req: Request, res: Response) => {
  try {
    const rows = await prisma.usedAddress.findMany({ orderBy: [{ lastUsedAt: 'desc' }, { timesUsed: 'desc' }], take: 2000 });
    res.json(rows.map((r) => r.address));
  } catch (e: any) {
    console.error('Error listing used addresses:', e?.message);
    res.status(500).json({ error: 'Failed to list addresses' });
  }
});

// DELETE /api/emails/used-addresses/:address - stop suggesting an address
router.delete('/used-addresses/:address', async (req: Request, res: Response) => {
  try {
    await prisma.usedAddress.deleteMany({ where: { address: String(req.params.address).toLowerCase() } });
    res.json({ ok: true });
  } catch (e: any) {
    console.error('Error forgetting address:', e?.message);
    res.status(500).json({ error: 'Failed to forget address' });
  }
});

// GET /api/emails/:id/compose?mode=reply|replyAll|forward - recipients and subject to prefill
router.get('/:id/compose', async (req: Request, res: Response) => {
  try {
    const mode = String(req.query.mode || '');
    if (!MODES.includes(mode)) { res.status(400).json({ error: 'mode inválido' }); return; }
    const email = await prisma.email.findUnique({ where: { id: req.params.id as string }, include: { account: { select: { email: true } } } });
    if (!email) { res.status(404).json({ error: 'Email not found' }); return; }
    const d = await getComposeDefaults(email.accountId, email.externalId, mode as any);
    res.json({ ...d, from: email.account.email });
  } catch (e: any) {
    console.error('Error preparing compose:', e);
    res.status(500).json({ error: e?.message || 'Failed to prepare reply' });
  }
});

// POST /api/emails/:id/send { mode, to[], cc[], subject, html } - reply / reply all / forward
router.post('/:id/send', async (req: Request, res: Response) => {
  try {
    const { mode, subject, html } = req.body || {};
    const clean = (v: unknown) => (Array.isArray(v) ? v : []).map((x) => String(x).trim()).filter(Boolean);
    const to = clean(req.body?.to);
    const cc = clean(req.body?.cc);
    if (!MODES.includes(mode)) { res.status(400).json({ error: 'mode inválido' }); return; }
    if (to.length === 0) { res.status(400).json({ error: 'Falta o destinatário' }); return; }
    const bad = [...to, ...cc].find((a) => !ADDR.test(a));
    if (bad) { res.status(400).json({ error: `Endereço inválido: ${bad}` }); return; }
    if (typeof html !== 'string' || typeof subject !== 'string') { res.status(400).json({ error: 'Pedido inválido' }); return; }

    const email = await prisma.email.findUnique({ where: { id: req.params.id as string } });
    if (!email) { res.status(404).json({ error: 'Email not found' }); return; }
    try {
      await sendComposed(email.accountId, email.externalId, mode, { to, cc, subject, html });
    } catch (e: any) {
      console.error('Send error:', e?.message);
      res.status(502).json({ error: `Não foi enviado: ${e?.message || 'erro'}` });
      return;
    }
    // Remember the recipients, to suggest them next time
    for (const address of new Set([...to, ...cc].map((a) => a.toLowerCase()))) {
      await prisma.usedAddress.upsert({
        where: { address },
        create: { address },
        update: { timesUsed: { increment: 1 }, lastUsedAt: new Date() },
      }).catch((e) => console.error('Error remembering address:', e?.message));
    }
    // The message went through Drafts on its way out: a sync that ran meanwhile leaves the draft
    // listed and Sent without the new message. Sync this mailbox again once the send has settled
    // (waiting for a running sync to finish first, as it may already be past those folders).
    const accId = email.accountId;
    void (async () => {
      for (let i = 0; i < 30; i++) {
        await new Promise((r) => setTimeout(r, 4000));
        if (!(await prisma.syncJob.findFirst({ where: { status: 'running' }, select: { id: true } }))) break;
      }
      await startSyncJob([accId]);
    })().catch((e) => console.error('Post-send sync failed:', e?.message));
    res.json({ sent: true });
  } catch (e: any) {
    console.error('Error sending email:', e);
    res.status(500).json({ error: 'Failed to send email' });
  }
});

router.delete('/:id', async (req: Request, res: Response) => {
  try {
    const id = req.params.id as string;

    const email = await prisma.email.findUnique({
      where: { id },
      include: { account: true },
    });

    if (!email) {
      res.status(404).json({ error: 'Email not found' });
      return;
    }

    // Move to trash in Microsoft Graph
    try {
      await mailDeleteEmail(email.accountId, email.externalId);
    } catch (graphError: any) {
      console.error('Graph delete error (continuing with local delete):', graphError.message);
    }

    // Remove from local DB
    await prisma.email.delete({ where: { id } });

    res.json({ message: 'Email deleted successfully' });
  } catch (error) {
    console.error('Error deleting email:', error);
    res.status(500).json({ error: 'Failed to delete email' });
  }
});

// POST /api/emails/:id/move-to-inbox - Move email to inbox
router.post('/:id/move-to-inbox', async (req: Request, res: Response) => {
  try {
    const id = req.params.id as string;

    const email = await prisma.email.findUnique({
      where: { id },
      include: { account: true },
    });

    if (!email) {
      res.status(404).json({ error: 'Email not found' });
      return;
    }

    // Move to inbox in Microsoft Graph
    try {
      await mailMoveToInbox(email.accountId, email.externalId);
    } catch (graphError: any) {
      console.error('Graph move error:', graphError.message);
      res.status(500).json({ error: 'Failed to move email in server' });
      return;
    }

    // Update folder in local DB to the account's REAL inbox id (not the literal 'inbox')
    const inboxId = await resolveFolderId(email.accountId, 'inbox');
    await prisma.email.update({
      where: { id },
      data: { folder: inboxId || email.folder, triageAction: null, triageReason: null, triageConfidence: null, triageClassifiedAt: null },
    });

    res.json({ message: 'Email moved to inbox' });
  } catch (error) {
    console.error('Error moving email:', error);
    res.status(500).json({ error: 'Failed to move email' });
  }
});

// POST /api/emails/:id/move - Move email to any folder of its own account. Body: { folderId }
router.post('/:id/move', async (req: Request, res: Response) => {
  try {
    const id = req.params.id as string;
    const folderId = req.body?.folderId;
    if (!folderId || typeof folderId !== 'string') {
      res.status(400).json({ error: 'folderId is required' });
      return;
    }

    const email = await prisma.email.findUnique({ where: { id } });
    if (!email) {
      res.status(404).json({ error: 'Email not found' });
      return;
    }
    const targetAccountId: string = typeof req.body?.accountId === 'string' && req.body.accountId ? req.body.accountId : email.accountId;
    const target = await prisma.mailFolder.findUnique({
      where: { accountId_id: { accountId: targetAccountId, id: folderId } },
      include: { account: { select: { email: true } } },
    });
    if (!target) {
      res.status(400).json({ error: 'Pasta de destino não encontrada' });
      return;
    }
    // Remember the destination for the "recent folders" list of the picker
    const touchTarget = () => prisma.mailFolder.update({
      where: { accountId_id: { accountId: targetAccountId, id: folderId } },
      data: { lastMovedToAt: new Date() },
    }).catch(() => {});
    if (targetAccountId === email.accountId && email.folder === folderId) {
      res.json({ moved: false, folder: target.displayName });
      return;
    }
    const cleared = { triageAction: null, triageReason: null, triageConfidence: null, triageClassifiedAt: null };

    if (targetAccountId !== email.accountId) {
      // Another mailbox: servers cannot move between accounts, so copy the full message
      // (MIME, with attachments) into the destination, then send the original to the Trash.
      let copiedId: string | null;
      try {
        const raw = await getRawMime(email.accountId, email.externalId);
        copiedId = await importMime(targetAccountId, folderId, raw, { isRead: email.isRead, receivedAt: email.receivedAt });
      } catch (e: any) {
        console.error('Cross-account copy error:', e?.message);
        res.status(502).json({ error: `Não foi possível copiar para a outra caixa (o original não foi tocado): ${e?.message || 'erro'}` });
        return;
      }
      let warning: string | null = null;
      try {
        await mailDeleteEmail(email.accountId, email.externalId);
      } catch (e: any) {
        warning = `Copiado, mas o original não foi para o Lixo: ${e?.message || 'erro'}`;
      }
      if (warning) {
        await touchTarget();
        res.json({ moved: true, folder: `${target.account.email} / ${target.displayName}`, warning });
        return;
      }
      if (copiedId) {
        await prisma.email.update({
          where: { id },
          data: { accountId: targetAccountId, folder: folderId, externalId: copiedId, ...cleared },
        });
      } else {
        await prisma.email.delete({ where: { id } }); // next sync of the destination brings it back
      }
      await touchTarget();
      res.json({ moved: true, folder: `${target.account.email} / ${target.displayName}` });
      return;
    }

    let newExternalId: string | null;
    try {
      newExternalId = await mailMoveToFolder(email.accountId, email.externalId, folderId);
    } catch (moveError: any) {
      console.error('Move error:', moveError?.message);
      res.status(502).json({ error: `O servidor de email recusou mover: ${moveError?.message || 'erro'}` });
      return;
    }

    if (newExternalId) {
      await prisma.email.update({ where: { id }, data: { folder: folderId, externalId: newExternalId, ...cleared } });
    } else if (email.externalId.startsWith('imap:')) {
      // IMAP server did not report the new UID: the old id is dead, so drop the local row;
      // the next sync of the destination folder brings the message back with its new id.
      await prisma.email.delete({ where: { id } });
    } else {
      await prisma.email.update({ where: { id }, data: { folder: folderId, ...cleared } });
    }

    await touchTarget();
    void learnMove(email, email.accountId, folderId);

    res.json({ moved: true, folder: target.displayName });
  } catch (error) {
    console.error('Error moving email:', error);
    res.status(500).json({ error: 'Failed to move email' });
  }
});

// POST /api/emails/triage - Classify junk emails with AI (with cache)
router.post('/triage', async (req: Request, res: Response) => {
  try {
    const { accountId, forceReclassify } = req.body;

    // Resolve each account's real junk folder id (Hotmail PT etc. have no wellKnownName)
    const accountIds = accountId
      ? [accountId]
      : (await prisma.emailAccount.findMany({ select: { id: true } })).map(a => a.id);
    const junkByAccount = await resolveFolderIdForAccounts(accountIds, 'junkemail');
    const junkFolderIds = Array.from(junkByAccount.values());
    if (junkFolderIds.length === 0) {
      res.json({ classifications: [], total: 0, fromCache: 0, newlyClassified: 0 });
      return;
    }
    const where: any = { folder: { in: junkFolderIds } };
    if (accountId) where.accountId = accountId;

    const junkEmails = await prisma.email.findMany({
      where,
      orderBy: { receivedAt: 'desc' },
      take: 200,
      select: {
        id: true,
        from: true,
        subject: true,
        bodyPreview: true,
        receivedAt: true,
        triageAction: true,
        triageReason: true,
        triageConfidence: true,
        triageClassifiedAt: true,
      },
    });

    if (junkEmails.length === 0) {
      res.json({ classifications: [], total: 0, fromCache: 0, newlyClassified: 0 });
      return;
    }

    // Separate already-classified from needing AI
    const cached: TriageClassification[] = [];
    const needsClassification: typeof junkEmails = [];

    for (const email of junkEmails) {
      if (!forceReclassify && email.triageAction && email.triageClassifiedAt) {
        cached.push({
          emailId: email.id,
          action: email.triageAction as TriageActionType,
          reason: email.triageReason || '',
          confidence: email.triageConfidence || 50,
        });
      } else {
        needsClassification.push(email);
      }
    }

    console.log(`Triage: ${cached.length} from cache, ${needsClassification.length} need AI classification`);

    // Only call AI for unclassified emails
    let newClassifications: TriageClassification[] = [];
    if (needsClassification.length > 0) {
      newClassifications = await classifyJunkEmails(needsClassification);

      // Save classifications to DB (skip failed ones so they get retried)
      for (const c of newClassifications) {
        if (c.confidence === 0) continue; // AI error fallback — don't cache
        try {
          await prisma.email.update({
            where: { id: c.emailId },
            data: {
              triageAction: c.action as any,
              triageReason: c.reason,
              triageConfidence: c.confidence,
              triageClassifiedAt: new Date(),
            },
          });
        } catch (saveErr: any) {
          console.error(`Failed to save triage for email ${c.emailId}:`, saveErr.message);
        }
      }
    }

    const allClassifications = [...cached, ...newClassifications];

    res.json({
      classifications: allClassifications,
      total: junkEmails.length,
      fromCache: cached.length,
      newlyClassified: needsClassification.length,
    });
  } catch (error) {
    console.error('Error triaging emails:', error);
    res.status(500).json({ error: 'Failed to triage emails' });
  }
});

// POST /api/emails/triage/execute - Execute triage decisions
router.post('/triage/execute', async (req: Request, res: Response) => {
  try {
    const { actions } = req.body as {
      actions: Array<{ emailId: string; action: string }>;
    };

    if (!actions || !Array.isArray(actions)) {
      res.status(400).json({ error: 'actions array is required' });
      return;
    }

    const deleteIds: string[] = [];
    const moveIds: string[] = [];
    let reviewed = 0;
    const errors: string[] = [];

    for (const item of actions) {
      if (item.action === 'DELETE') deleteIds.push(item.emailId);
      else if (item.action === 'MOVE_TO_INBOX') moveIds.push(item.emailId);
      else reviewed++;
    }

    // DELETE: move to trash in Graph + remove from DB
    if (deleteIds.length > 0) {
      const emails = await prisma.email.findMany({
        where: { id: { in: deleteIds } },
        include: { account: true },
      });

      for (const email of emails) {
        try {
          await mailDeleteEmail(email.accountId, email.externalId);
        } catch (err: any) {
          errors.push(`Delete failed for ${email.from}: ${err.message}`);
        }
      }

      await prisma.email.deleteMany({ where: { id: { in: deleteIds } } });
    }

    // MOVE_TO_INBOX: move in Graph + update folder in DB
    if (moveIds.length > 0) {
      const emails = await prisma.email.findMany({
        where: { id: { in: moveIds } },
        include: { account: true },
      });

      const inboxIds = await resolveFolderIdForAccounts(
        Array.from(new Set(emails.map(e => e.accountId))),
        'inbox'
      );
      for (const email of emails) {
        try {
          await mailMoveToInbox(email.accountId, email.externalId);
          const inboxId = inboxIds.get(email.accountId);
          await prisma.email.update({
            where: { id: email.id },
            data: { folder: inboxId || email.folder },
          });
        } catch (err: any) {
          errors.push(`Move failed for ${email.from}: ${err.message}`);
        }
      }
    }

    res.json({
      deleted: deleteIds.length,
      moved: moveIds.length,
      reviewed,
      errors,
    });
  } catch (error) {
    console.error('Error executing triage:', error);
    res.status(500).json({ error: 'Failed to execute triage actions' });
  }
});

// POST /api/emails/triage/override - Record learning override
router.post('/triage/override', async (req: Request, res: Response) => {
  try {
    const { emailId, aiDecision, userDecision } = req.body;

    if (!emailId || !aiDecision || !userDecision) {
      res.status(400).json({ error: 'emailId, aiDecision, and userDecision are required' });
      return;
    }

    const email = await prisma.email.findUnique({ where: { id: emailId } });
    if (!email) {
      res.status(404).json({ error: 'Email not found' });
      return;
    }

    await recordOverride(
      email.from,
      aiDecision as TriageActionType,
      userDecision as TriageActionType,
    );

    res.json({ message: 'Override recorded', sender: email.from });
  } catch (error) {
    console.error('Error recording triage override:', error);
    res.status(500).json({ error: 'Failed to record override' });
  }
});

// GET /api/emails/:id - One email, in the same shape as the list (to open it from elsewhere)
router.get('/:id', async (req: Request, res: Response) => {
  try {
    const e = await prisma.email.findUnique({
      where: { id: String(req.params.id) },
      include: { account: { select: { id: true, email: true, displayName: true } } },
    });
    if (!e) return res.status(404).json({ error: 'Email não encontrado' });
    const links = await prisma.emailTopic.findMany({
      where: { emailId: e.id, removedAt: null },
      select: { topic: { select: { id: true, name: true, color: true, archived: true } } },
    });
    res.json(links.length ? { ...e, topics: links.map((l) => l.topic) } : e);
  } catch (error) {
    console.error('Error fetching email:', error);
    res.status(500).json({ error: 'Failed to fetch email' });
  }
});

export default router;

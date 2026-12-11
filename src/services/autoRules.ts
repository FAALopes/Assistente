import { prisma } from '../index';
import { resolveFolderIdForAccounts } from './folderResolver';
import { ruleMatchesEmail } from './ruleEngine';
import { categoryMarksRead, isValidCategory, UNCATEGORIZED } from './categories';
import { markRead, moveEmailToFolder as mailMoveToFolder, getComposeDefaults, sendComposed } from './mailService';

// Automatic treatment: after each sync the rules are applied to the mail that arrived in AGORA
// (unread, no priority, in the inbox). Each email is looked at once (autoRuledAt), so a revert
// is never undone by the next sync. Every change is logged (rule_applications.auto) for the
// "AGORA tratados" view, where it can be reverted.
let running = false;
const BATCH = 300;
const RISK_WAIT_MS = 60 * 60_000; // mail the phishing check has not looked at yet waits up to 1 h

export async function autoApplyRules(): Promise<void> {
  if (running) return;
  running = true;
  try {
    const cfg = await prisma.appConfig.findUnique({
      where: { id: 'singleton' },
      select: { autoRulesOn: true, autoRulesSince: true },
    });
    if (cfg && !cfg.autoRulesOn) return;
    const since = cfg?.autoRulesSince ?? null;

    const ids = (await prisma.emailAccount.findMany({ select: { id: true } })).map((a) => a.id);
    const inbox = await resolveFolderIdForAccounts(ids, 'inbox');
    const pairs = [...inbox.entries()].map(([accountId, folder]) => ({ accountId, folder }));
    if (pairs.length === 0) return;

    const emails = await prisma.email.findMany({
      where: {
        AND: [
          { OR: pairs },
          // Never on mail that looks like fraud, and only once the phishing check has run
          { OR: [{ riskLevel: null }, { riskLevel: { notIn: ['HIGH', 'MEDIUM'] } }] },
          { OR: [{ riskCheckedAt: { not: null } }, { createdAt: { lt: new Date(Date.now() - RISK_WAIT_MS) } }] },
        ],
        isRead: false,
        category: UNCATEGORIZED,
        autoRuledAt: null,
        ...(since ? { createdAt: { gte: since } } : {}),
      },
      orderBy: { receivedAt: 'desc' },
      take: BATCH,
    });
    if (emails.length === 0) return;

    const now = new Date();
    await prisma.email.updateMany({ where: { id: { in: emails.map((e) => e.id) } }, data: { autoRuledAt: now } });

    const rules = await prisma.rule.findMany({ where: { status: 'ACTIVE' }, orderBy: { createdAt: 'asc' } });
    if (rules.length === 0) return;
    const counts = new Map<string, number>();
    let applied = 0;

    for (const e of emails) {
      // First active rule that matches and has something to do with this email
      const rule = rules.find((r) => (!r.accountId || r.accountId === e.accountId)
        && (r.category || r.markRead || r.forwardTo || (r.moveFolderId && r.accountId === e.accountId))
        && ruleMatchesEmail(r, e));
      if (!rule) continue;

      // The user may have acted on it in the meantime
      const cur = await prisma.email.findUnique({ where: { id: e.id } });
      if (!cur || cur.category !== UNCATEGORIZED || cur.isRead) continue;

      let newCategory = UNCATEGORIZED;
      if (rule.category && rule.category !== UNCATEGORIZED && await isValidCategory(rule.category)) {
        const upd = await prisma.email.updateMany({
          where: { id: e.id, category: UNCATEGORIZED },
          data: { category: rule.category, categorySetAt: now },
        });
        if (upd.count === 0) continue;
        newCategory = rule.category;
      }

      let markedRead = false;
      if (!rule.keepUnread && (rule.markRead || (newCategory !== UNCATEGORIZED && await categoryMarksRead(newCategory)))) {
        try {
          await markRead(cur.accountId, cur.externalId);
          await prisma.email.update({ where: { id: e.id }, data: { isRead: true } });
          markedRead = true;
        } catch (err: any) {
          console.error('[AutoRules] mark as read failed:', err?.message);
        }
      }

      // Forward before moving: the move can change the message id. Once only (autoRuledAt).
      let forwardedTo: string | null = null;
      if (rule.forwardTo) {
        try {
          const d = await getComposeDefaults(cur.accountId, cur.externalId, 'forward');
          await sendComposed(cur.accountId, cur.externalId, 'forward', { to: [rule.forwardTo], cc: [], subject: d.subject, html: '' });
          forwardedTo = rule.forwardTo;
        } catch (err: any) {
          console.error('[AutoRules] forward failed:', err?.message);
        }
      }

      let movedFromFolder: string | null = null;
      let movedToFolder: string | null = null;
      if (rule.moveFolderId && rule.accountId === cur.accountId && cur.folder !== rule.moveFolderId) {
        try {
          const newExt = await mailMoveToFolder(cur.accountId, cur.externalId, rule.moveFolderId);
          await prisma.email.update({
            where: { id: e.id },
            data: { folder: rule.moveFolderId, ...(newExt ? { externalId: newExt } : {}) },
          });
          movedFromFolder = cur.folder;
          movedToFolder = rule.moveFolderId;
        } catch (err: any) {
          console.error('[AutoRules] move failed:', err?.message);
        }
      }

      if (newCategory === UNCATEGORIZED && !markedRead && !movedToFolder && !forwardedTo) continue; // nothing was done
      await prisma.ruleApplication.create({
        data: {
          emailId: e.id, ruleId: rule.id, previousCategory: UNCATEGORIZED, newCategory,
          auto: true, markedRead, movedFromFolder, movedToFolder, forwardedTo,
        },
      });
      counts.set(rule.id, (counts.get(rule.id) || 0) + 1);
      applied++;
    }
    for (const [ruleId, n] of counts) {
      await prisma.rule.update({ where: { id: ruleId }, data: { timesApplied: { increment: n } } });
    }
    if (applied > 0) console.log(`[AutoRules] ${applied} de ${emails.length} emails tratados`);
  } catch (e: any) {
    console.error('[AutoRules] failed:', e?.message || e);
  } finally {
    running = false;
  }
}

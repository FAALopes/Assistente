import { Router, Request, Response } from 'express';
import { RuleField, RuleOperator, RuleAction } from '@prisma/client';

type EmailCategory = string;
import { prisma } from '../index';
import { applySuggestions, ruleCategory } from '../services/ruleEngine';
import { resolveFolderIdForAccounts } from '../services/folderResolver';
import { isValidCategory, UNCATEGORIZED } from '../services/categories';
import { markUnread, moveEmailToFolder as mailMoveToFolder } from '../services/mailService';

const router = Router();

// GET /api/rules - List all rules
router.get('/', async (_req: Request, res: Response) => {
  try {
    const rules = await prisma.rule.findMany({
      where: { status: { not: 'REJECTED' } },
      orderBy: [{ status: 'desc' }, { createdAt: 'desc' }], // SUGGESTED before ACTIVE
    });
    const folders = await prisma.mailFolder.findMany({
      where: { id: { in: rules.map((r) => r.moveFolderId).filter((x): x is string => !!x) } },
      select: { accountId: true, id: true, path: true },
    });
    const fName = new Map(folders.map((f) => [`${f.accountId}|${f.id}`, f.path]));
    const accs = new Map((await prisma.emailAccount.findMany({ select: { id: true, email: true, displayName: true } })).map((a) => [a.id, a.displayName || a.email]));
    res.json(rules.map((r) => ({
      ...r,
      folderName: r.moveFolderId ? fName.get(`${r.accountId}|${r.moveFolderId}`) || '(pasta já não existe)' : null,
      accountName: r.accountId ? accs.get(r.accountId) || null : null,
    })));
  } catch (error) {
    console.error('Error fetching rules:', error);
    res.status(500).json({ error: 'Failed to fetch rules' });
  }
});

// GET /api/rules/auto - is the automatic treatment of AGORA on?
router.get('/auto', async (_req: Request, res: Response) => {
  try {
    const cfg = await prisma.appConfig.findUnique({ where: { id: 'singleton' }, select: { autoRulesOn: true, autoRulesSince: true } });
    res.json({ on: cfg ? cfg.autoRulesOn : true, since: cfg?.autoRulesSince ?? null });
  } catch (error) {
    console.error('Error reading auto rules:', error);
    res.status(500).json({ error: 'Failed to read auto rules' });
  }
});

// PUT /api/rules/auto - body { on }: switching it on again only treats mail that arrives from now on
router.put('/auto', async (req: Request, res: Response) => {
  try {
    const on = req.body?.on === true;
    const data = on ? { autoRulesOn: true, autoRulesSince: new Date() } : { autoRulesOn: false };
    const cfg = await prisma.appConfig.upsert({
      where: { id: 'singleton' }, create: { id: 'singleton', ...data }, update: data,
      select: { autoRulesOn: true, autoRulesSince: true },
    });
    res.json({ on: cfg.autoRulesOn, since: cfg.autoRulesSince });
  } catch (error) {
    console.error('Error saving auto rules:', error);
    res.status(500).json({ error: 'Failed to save auto rules' });
  }
});

// POST /api/rules - Create a rule
router.post('/', async (req: Request, res: Response) => {
  try {
    const { field, operator, value, confidence } = req.body;
    let { action } = req.body;
    // What the rule does: a priority, mark as read, move to a folder (any combination).
    // The old action column only keeps a valid value.
    const category: string | null = typeof req.body?.category === 'string' && req.body.category ? req.body.category : null;
    const markRead = req.body?.markRead === true;
    const keepUnread = !markRead && req.body?.keepUnread === true;
    const moveFolderId: string | null = typeof req.body?.moveFolderId === 'string' && req.body.moveFolderId ? req.body.moveFolderId : null;
    let accountId: string | null = typeof req.body?.accountId === 'string' && req.body.accountId ? req.body.accountId : null;
    const forwardTo: string | null = typeof req.body?.forwardTo === 'string' && req.body.forwardTo.trim() ? req.body.forwardTo.trim() : null;
    if (forwardTo && !/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(forwardTo)) {
      res.status(400).json({ error: 'Endereço de reencaminhamento inválido' });
      return;
    }
    if (category !== null && (category === UNCATEGORIZED || !(await isValidCategory(category)))) {
      res.status(400).json({ error: 'Prioridade inválida' });
      return;
    }
    if (moveFolderId) {
      const f = accountId ? await prisma.mailFolder.findUnique({ where: { accountId_id: { accountId, id: moveFolderId } } }) : null;
      if (!f) { res.status(400).json({ error: 'Pasta inválida' }); return; }
    }
    if (!category && !markRead && !moveFolderId && !forwardTo) {
      res.status(400).json({ error: 'Escolhe pelo menos o que a regra faz: prioridade, marcar como lido, pasta ou reencaminhar' });
      return;
    }
    action = category && (Object.values(RuleAction) as string[]).includes(category) ? category : 'TODO';
    if (!moveFolderId && req.body?.accountId === undefined) accountId = null;

    // Validate field
    if (!field || !Object.values(RuleField).includes(field)) {
      res.status(400).json({
        error: 'Invalid field',
        validFields: Object.values(RuleField),
      });
      return;
    }

    // Validate operator
    if (!operator || !Object.values(RuleOperator).includes(operator)) {
      res.status(400).json({
        error: 'Invalid operator',
        validOperators: Object.values(RuleOperator),
      });
      return;
    }

    // Validate value
    if (!value || typeof value !== 'string' || value.trim().length === 0) {
      res.status(400).json({ error: 'Value is required' });
      return;
    }

    // Validate action
    if (!action || !Object.values(RuleAction).includes(action)) {
      res.status(400).json({
        error: 'Invalid action',
        validActions: Object.values(RuleAction),
      });
      return;
    }

    // Check for duplicate rule
    const existing = await prisma.rule.findFirst({
      where: { field, operator, value: value.trim(), category, markRead, moveFolderId, forwardTo, accountId, status: { not: 'REJECTED' } },
    });

    if (existing) {
      res.status(409).json({
        error: 'A rule with these exact parameters already exists',
        existingRule: existing,
      });
      return;
    }

    const rule = await prisma.rule.create({
      data: {
        field,
        operator,
        value: value.trim(),
        action,
        category,
        markRead,
        keepUnread,
        moveFolderId,
        forwardTo,
        accountId,
        status: 'ACTIVE',
        confidence: confidence ? Math.min(100, Math.max(1, confidence)) : 100,
      },
    });

    res.status(201).json(rule);
  } catch (error) {
    console.error('Error creating rule:', error);
    res.status(500).json({ error: 'Failed to create rule' });
  }
});

// PATCH /api/rules/:id - body { status: 'ACTIVE' | 'REJECTED' }: approve or reject a suggested rule
router.patch('/:id', async (req: Request, res: Response) => {
  try {
    const status = req.body?.status;
    if (status !== 'ACTIVE' && status !== 'REJECTED') { res.status(400).json({ error: 'status inválido' }); return; }
    const rule = await prisma.rule.update({ where: { id: req.params.id as string }, data: { status, ...(status === 'ACTIVE' ? { confidence: 100 } : {}) } });
    res.json(rule);
  } catch (error) {
    console.error('Error updating rule:', error);
    res.status(500).json({ error: 'Failed to update rule' });
  }
});

// DELETE /api/rules/:id - Delete a rule
router.delete('/:id', async (req: Request, res: Response) => {
  try {
    const id = req.params.id as string;

    const rule = await prisma.rule.findUnique({ where: { id } });
    if (!rule) {
      res.status(404).json({ error: 'Rule not found' });
      return;
    }

    await prisma.rule.delete({ where: { id } });

    res.json({ message: 'Rule deleted successfully' });
  } catch (error) {
    console.error('Error deleting rule:', error);
    res.status(500).json({ error: 'Failed to delete rule' });
  }
});

// POST /api/rules/check-sender - Check if sender has an existing rule
router.post('/check-sender', async (req: Request, res: Response) => {
  try {
    const { senderAddress } = req.body;

    if (!senderAddress || typeof senderAddress !== 'string') {
      res.status(400).json({ error: 'senderAddress is required' });
      return;
    }

    const email = senderAddress.toLowerCase().trim();

    // Find rules where field=FROM and value matches the sender address
    const fromRules = await prisma.rule.findMany({
      where: { field: 'FROM' },
    });

    // Check if any FROM rule matches: email contains rule value OR rule value contains email
    const matchingRules = fromRules.filter((rule) => {
      const ruleVal = rule.value.toLowerCase();
      return email.includes(ruleVal) || ruleVal.includes(email);
    });

    res.json({ hasRule: matchingRules.length > 0, rules: matchingRules });
  } catch (error) {
    console.error('Error checking sender rule:', error);
    res.status(500).json({ error: 'Failed to check sender rule' });
  }
});

// POST /api/rules/preview-apply - Preview rule application without applying
router.post('/preview-apply', async (_req: Request, res: Response) => {
  try {
    const rules = await prisma.rule.findMany({
      orderBy: { confidence: 'desc' },
    });

    if (rules.length === 0) {
      res.json({ matches: [], totalMatched: 0 });
      return;
    }

    const emails = await prisma.email.findMany({
      where: { category: 'UNCATEGORIZED' },
      orderBy: { receivedAt: 'desc' },
      take: 500,
    });

    const suggestions = applySuggestions(emails, rules);

    // Group by rule
    const ruleMap = new Map<string, { rule: typeof rules[0]; emails: Array<{ id: string; from: string; subject: string; receivedAt: string }>; action: string }>();

    for (const suggestion of suggestions) {
      const rule = rules.find((r) => r.id === suggestion.matchedRuleId);
      if (!rule) continue;

      const email = emails.find((e) => e.id === suggestion.emailId);
      if (!email) continue;

      if (!ruleMap.has(rule.id)) {
        ruleMap.set(rule.id, {
          rule,
          emails: [],
          action: ruleCategory(rule) || '', // the priority it gives
        });
      }

      ruleMap.get(rule.id)!.emails.push({
        id: email.id,
        from: email.from,
        subject: email.subject || '(sem assunto)',
        receivedAt: email.receivedAt.toISOString(),
      });
    }

    const matches = Array.from(ruleMap.values()).map((m) => ({
      ...m,
      count: m.emails.length,
    }));

    res.json({
      matches,
      totalMatched: suggestions.length,
    });
  } catch (error) {
    console.error('Error previewing rule application:', error);
    res.status(500).json({ error: 'Failed to preview rule application' });
  }
});

// POST /api/rules/apply - Apply rules to uncategorized emails
router.post('/apply', async (_req: Request, res: Response) => {
  try {
    const rules = await prisma.rule.findMany({
      orderBy: { confidence: 'desc' },
    });

    if (rules.length === 0) {
      res.json({ applied: 0 });
      return;
    }

    const emails = await prisma.email.findMany({
      where: { category: 'UNCATEGORIZED' },
      orderBy: { receivedAt: 'desc' },
      take: 500,
    });

    const suggestions = applySuggestions(emails, rules);

    // Map RuleAction to EmailCategory
    const actionToCategory: Record<string, EmailCategory> = {
      DELETE: 'DELETE',
      TODO: 'TODO',
      SAVE_LATER: 'SAVE_LATER',
      SAVE_ONEDRIVE: 'SAVE_ONEDRIVE',
    };

    let applied = 0;

    // Track rule application counts
    const ruleCounts = new Map<string, number>();

    for (const suggestion of suggestions) {
      const category = actionToCategory[suggestion.suggestedCategory] || suggestion.suggestedCategory as EmailCategory;

      const email = emails.find((e) => e.id === suggestion.emailId);
      if (!email) continue;

      await prisma.email.update({
        where: { id: suggestion.emailId },
        data: {
          category,
          categorySetAt: new Date(),
        },
      });

      // Log the rule application for potential revert
      await prisma.ruleApplication.create({
        data: {
          emailId: suggestion.emailId,
          ruleId: suggestion.matchedRuleId,
          previousCategory: email.category,
          newCategory: category,
        },
      });

      const count = ruleCounts.get(suggestion.matchedRuleId) || 0;
      ruleCounts.set(suggestion.matchedRuleId, count + 1);
      applied++;
    }

    // Increment timesApplied for each rule
    for (const [ruleId, count] of ruleCounts) {
      await prisma.rule.update({
        where: { id: ruleId },
        data: { timesApplied: { increment: count } },
      });
    }

    res.json({ applied });
  } catch (error) {
    console.error('Error applying rules:', error);
    res.status(500).json({ error: 'Failed to apply rules' });
  }
});

// GET /api/rules/applications/recent - List recent unacknowledged rule applications
router.get('/applications/recent', async (_req: Request, res: Response) => {
  try {
    const applications = await prisma.ruleApplication.findMany({
      where: {
        acknowledgedAt: null,
        reverted: false,
        auto: false, // the automatic ones have their own view (AGORA tratados)
      },
      orderBy: { appliedAt: 'desc' },
      take: 200,
    });

    // Enrich with email and rule info
    const emailIds = applications.map((a) => a.emailId);
    const ruleIds = [...new Set(applications.map((a) => a.ruleId))];

    const [emails, rules] = await Promise.all([
      prisma.email.findMany({
        where: { id: { in: emailIds } },
        select: { id: true, from: true, subject: true, receivedAt: true },
      }),
      prisma.rule.findMany({
        where: { id: { in: ruleIds } },
      }),
    ]);

    const emailMap = new Map(emails.map((e) => [e.id, e]));
    const ruleMap = new Map(rules.map((r) => [r.id, r]));

    const enriched = applications.map((app) => ({
      id: app.id,
      emailId: app.emailId,
      ruleId: app.ruleId,
      previousCategory: app.previousCategory,
      newCategory: app.newCategory,
      appliedAt: app.appliedAt.toISOString(),
      email: emailMap.get(app.emailId) || null,
      rule: ruleMap.get(app.ruleId) || null,
    }));

    res.json({ applications: enriched, total: applications.length });
  } catch (error) {
    console.error('Error fetching recent applications:', error);
    res.status(500).json({ error: 'Failed to fetch recent applications' });
  }
});

// POST /api/rules/applications/:id/revert - Revert a rule application
router.post('/applications/:id/revert', async (req: Request, res: Response) => {
  try {
    const id = req.params.id as string;
    const application = await prisma.ruleApplication.findUnique({ where: { id } });
    if (!application) {
      res.status(404).json({ error: 'Application not found' });
      return;
    }
    if (application.reverted) {
      res.status(400).json({ error: 'Already reverted' });
      return;
    }

    // Restore previous category (and unread, when the priority had marked it as read)
    let email = await prisma.email.findUnique({ where: { id: application.emailId } });
    let unreadFailed = false;
    let moveFailed = false;
    // Moved by the rule: back to where it was (only if it is still where the rule put it)
    if (email && application.movedToFolder && application.movedFromFolder && email.folder === application.movedToFolder) {
      try {
        const newExt = await mailMoveToFolder(email.accountId, email.externalId, application.movedFromFolder);
        email = await prisma.email.update({
          where: { id: email.id },
          data: { folder: application.movedFromFolder, ...(newExt ? { externalId: newExt } : {}) },
        });
      } catch (e: any) { moveFailed = true; console.error('Error moving back (revert):', e?.message); }
    }
    if (email) {
      if (application.markedRead && email.isRead) {
        try { await markUnread(email.accountId, email.externalId); }
        catch (e: any) { unreadFailed = true; console.error('Error marking as unread (revert):', e?.message); }
      }
      await prisma.email.update({
        where: { id: application.emailId },
        data: {
          category: application.previousCategory,
          categorySetAt: application.previousCategory === UNCATEGORIZED ? null : new Date(),
          ...(application.markedRead && !unreadFailed ? { isRead: false } : {}),
        },
      });
    }

    await prisma.ruleApplication.update({
      where: { id },
      data: { reverted: true, revertedAt: new Date() },
    });

    res.json({ message: 'Reverted successfully', unreadFailed, moveFailed });
  } catch (error) {
    console.error('Error reverting application:', error);
    res.status(500).json({ error: 'Failed to revert application' });
  }
});

// POST /api/rules/applications/acknowledge-auto - clear the AGORA tratados list (keeps the treatment)
router.post('/applications/acknowledge-auto', async (_req: Request, res: Response) => {
  try {
    const result = await prisma.ruleApplication.updateMany({
      where: { acknowledgedAt: null, auto: true },
      data: { acknowledgedAt: new Date() },
    });
    res.json({ acknowledged: result.count });
  } catch (error) {
    console.error('Error acknowledging auto applications:', error);
    res.status(500).json({ error: 'Failed to acknowledge' });
  }
});

// POST /api/rules/applications/acknowledge - Acknowledge all unacknowledged applications
router.post('/applications/acknowledge', async (_req: Request, res: Response) => {
  try {
    const result = await prisma.ruleApplication.updateMany({
      where: { acknowledgedAt: null, auto: false },
      data: { acknowledgedAt: new Date() },
    });
    res.json({ acknowledged: result.count });
  } catch (error) {
    console.error('Error acknowledging applications:', error);
    res.status(500).json({ error: 'Failed to acknowledge applications' });
  }
});

// POST /api/rules/suggest - Suggest categories for emails based on rules
router.post('/suggest', async (req: Request, res: Response) => {
  try {
    const { emailIds } = req.body;

    // Fetch emails
    let emails;
    if (emailIds && Array.isArray(emailIds) && emailIds.length > 0) {
      emails = await prisma.email.findMany({
        where: { id: { in: emailIds } },
      });
    } else {
      // Default: what is in AGORA (unread, uncategorised, in an inbox), never the trash or other folders
      const ids = (await prisma.emailAccount.findMany({ select: { id: true } })).map((a) => a.id);
      const inbox = await resolveFolderIdForAccounts(ids, 'inbox');
      const pairs = [...inbox.entries()].map(([accountId, folder]) => ({ accountId, folder }));
      emails = pairs.length === 0 ? [] : await prisma.email.findMany({
        where: { category: 'UNCATEGORIZED', isRead: false, OR: pairs },
        orderBy: { receivedAt: 'desc' },
      });
    }

    // Only approved rules
    const rules = await prisma.rule.findMany({ where: { status: 'ACTIVE' } });

    if (rules.length === 0) {
      res.json({
        suggestions: [],
        message: 'Sem regras definidas. Crie regras para receber sugestoes.',
      });
      return;
    }

    const suggestions = applySuggestions(emails, rules);

    res.json({
      suggestions,
      totalEmails: emails.length,
      totalMatched: suggestions.length,
    });
  } catch (error) {
    console.error('Error generating suggestions:', error);
    res.status(500).json({ error: 'Failed to generate suggestions' });
  }
});

export default router;

import { prisma } from '../index';
import { resolveFolderIdForAccounts } from './folderResolver';
import { applySuggestions } from './ruleEngine';
import { categoryMarksRead, isValidCategory, UNCATEGORIZED } from './categories';
import { markRead } from './mailService';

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

    const rules = await prisma.rule.findMany();
    if (rules.length === 0) return;
    const byId = new Map(emails.map((e) => [e.id, e]));
    const counts = new Map<string, number>();
    let applied = 0;

    for (const s of applySuggestions(emails, rules)) {
      const e = byId.get(s.emailId);
      if (!e || s.suggestedCategory === UNCATEGORIZED || !(await isValidCategory(s.suggestedCategory))) continue;
      // The user may have acted on it in the meantime
      const upd = await prisma.email.updateMany({
        where: { id: e.id, category: UNCATEGORIZED },
        data: { category: s.suggestedCategory, categorySetAt: now },
      });
      if (upd.count === 0) continue;

      let markedRead = false;
      if (await categoryMarksRead(s.suggestedCategory)) {
        try {
          await markRead(e.accountId, e.externalId);
          await prisma.email.update({ where: { id: e.id }, data: { isRead: true } });
          markedRead = true;
        } catch (err: any) {
          console.error('[AutoRules] mark as read failed:', err?.message);
        }
      }
      await prisma.ruleApplication.create({
        data: {
          emailId: e.id, ruleId: s.matchedRuleId, previousCategory: UNCATEGORIZED,
          newCategory: s.suggestedCategory, auto: true, markedRead,
        },
      });
      counts.set(s.matchedRuleId, (counts.get(s.matchedRuleId) || 0) + 1);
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

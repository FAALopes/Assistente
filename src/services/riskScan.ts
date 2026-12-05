import { prisma } from '../index';
import { getValidToken, fetchMessageBody } from './graphService';
import { fetchImapMessageBody, parseExternalId } from './imapService';
import { resolveFolderIdForAccounts } from './folderResolver';
import { analyseEmail, RiskResult } from './linkRisk';

// Phishing check of the emails (see linkRisk.ts). New inbox mail is checked after each sync;
// any other email is checked the first time it is opened.

export type MailBody = { contentType: 'html' | 'text'; content: string };

// Mail received before the feature existed is not scanned in bulk (only when opened)
const SCAN_SINCE = new Date('2026-12-04T00:00:00Z');
const SCAN_BATCH = 40;

export async function fetchBody(email: { accountId: string; externalId: string; account: { provider: string } }): Promise<MailBody> {
  if (email.account.provider === 'MICROSOFT') {
    const token = await getValidToken(email.accountId);
    return fetchMessageBody(token, email.externalId);
  }
  if (email.account.provider === 'IMAP') {
    const parsed = parseExternalId(email.externalId);
    if (!parsed) throw new Error('Invalid IMAP externalId');
    return fetchImapMessageBody(email.accountId, parsed.folder, parsed.uid);
  }
  throw new Error('Unsupported provider');
}

/** Analyses the email and stores the result. An email the user marked as safe keeps that mark. */
export async function checkAndStore(
  email: { id: string; from: string; subject: string | null; riskLevel: string | null },
  body: MailBody,
): Promise<{ level: string; reasons: string[] }> {
  const r: RiskResult = analyseEmail({ from: email.from, subject: email.subject, content: body.content || '', contentType: body.contentType });
  if (email.riskLevel === 'SAFE') return { level: 'SAFE', reasons: r.reasons };
  await prisma.email.update({
    where: { id: email.id },
    data: { riskLevel: r.level, riskReasons: r.reasons, riskCheckedAt: new Date() },
  }).catch(() => {});
  return { level: r.level, reasons: r.reasons };
}

let scanning = false;

/** Checks the new inbox mail that was not looked at yet. Called at the end of each sync. */
export async function scanNewInboxRisk(): Promise<void> {
  if (scanning) return;
  scanning = true;
  try {
    const ids = (await prisma.emailAccount.findMany({ select: { id: true } })).map((a) => a.id);
    const inbox = await resolveFolderIdForAccounts(ids, 'inbox');
    const pairs = [...inbox.entries()].map(([accountId, folder]) => ({ accountId, folder }));
    if (pairs.length === 0) return;
    const todo = await prisma.email.findMany({
      where: { riskCheckedAt: null, receivedAt: { gte: SCAN_SINCE }, OR: pairs },
      orderBy: { receivedAt: 'desc' },
      take: SCAN_BATCH,
      include: { account: { select: { provider: true } } },
    });
    let flagged = 0;
    for (const e of todo) {
      try {
        const r = await checkAndStore(e, await fetchBody(e));
        if (r.level === 'HIGH' || r.level === 'MEDIUM') flagged++;
      } catch {
        // Could not be read (gone from the server, ...): do not try again at every sync
        await prisma.email.update({ where: { id: e.id }, data: { riskCheckedAt: new Date() } }).catch(() => {});
      }
    }
    if (todo.length > 0) console.log(`[risk] ${todo.length} email(s) analisados, ${flagged} com aviso`);
  } catch (e: any) {
    console.error('[risk] scan:', e?.message);
  } finally {
    scanning = false;
  }
}

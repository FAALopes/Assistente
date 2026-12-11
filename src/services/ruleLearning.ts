import { Email } from '@prisma/client';
import { prisma } from '../index';
import { UNCATEGORIZED } from './categories';

// The app learns from the user's gestures: the same gesture on 3 emails of the same sender
// creates a SUGGESTED rule. Suggested rules never act; the user approves (or rejects) them
// in the rules window. A rejected suggestion is kept (status REJECTED) so it does not come back.
const THRESHOLD = 3;

/** The address inside "Name <addr>", or the whole text when it is an address. */
export function senderAddress(from: string | null | undefined): string {
  const f = (from || '').trim().toLowerCase();
  const m = f.match(/<([^<>\s]+@[^<>\s]+)>/);
  if (m) return m[1];
  return /^[^\s@]+@[^\s@]+$/.test(f) ? f : '';
}

async function suggest(value: string, what: { category?: string | null; accountId?: string | null; moveFolderId?: string | null; markRead?: boolean }) {
  const category = what.category ?? null;
  const moveFolderId = what.moveFolderId ?? null;
  const markRead = !!what.markRead;
  const exists = await prisma.rule.findFirst({
    where: { field: 'FROM', operator: 'CONTAINS', value, category, moveFolderId, markRead },
  });
  if (exists) return;
  // Nothing to suggest when an active rule already does this for the sender ("linkedin.com")
  const active = await prisma.rule.findMany({ where: { field: 'FROM', operator: 'CONTAINS', status: 'ACTIVE' } });
  const covered = active.some((r) => value.includes(r.value.toLowerCase())
    && (!category || r.category === category) && (!moveFolderId || r.moveFolderId === moveFolderId) && (!markRead || r.markRead));
  if (covered) return;
  await prisma.rule.create({
    data: {
      field: 'FROM', operator: 'CONTAINS', value, action: 'TODO', category, markRead,
      accountId: what.accountId ?? null, moveFolderId, status: 'SUGGESTED', confidence: 75,
    },
  });
  console.log(`[Learning] regra sugerida para ${value}`);
}

const fromSender = (addr: string) => ({ from: { contains: addr, mode: 'insensitive' as const } });

export async function learnCategory(email: Pick<Email, 'from'>, category: string): Promise<void> {
  try {
    if (category === UNCATEGORIZED) return;
    const addr = senderAddress(email.from);
    if (!addr) return;
    const n = await prisma.email.count({ where: { ...fromSender(addr), category } });
    if (n >= THRESHOLD) await suggest(addr, { category });
  } catch (e: any) {
    console.error('[Learning] category:', e?.message);
  }
}

export async function learnMove(email: Pick<Email, 'from'>, accountId: string, folderId: string): Promise<void> {
  try {
    const addr = senderAddress(email.from);
    if (!addr) return;
    const n = await prisma.email.count({ where: { ...fromSender(addr), accountId, folder: folderId } });
    if (n >= THRESHOLD) await suggest(addr, { accountId, moveFolderId: folderId });
  } catch (e: any) {
    console.error('[Learning] move:', e?.message);
  }
}

export async function learnRead(email: Pick<Email, 'from'>): Promise<void> {
  try {
    const addr = senderAddress(email.from);
    if (!addr) return;
    const n = await prisma.email.count({ where: { ...fromSender(addr), manualReadAt: { not: null } } });
    if (n >= THRESHOLD) await suggest(addr, { markRead: true });
  } catch (e: any) {
    console.error('[Learning] read:', e?.message);
  }
}

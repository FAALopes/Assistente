import { prisma } from '../index';

// Assuntos: an email joins a topic on its own when it belongs to the same conversation as an email
// already there: same subject (without RE:/FW:/ENC:…) and a person in common (sender or recipient,
// not counting the user's own mailboxes). An email the user took out never comes back.

const PREFIX = /^\s*((re|res|fw|fwd|enc|tr|aw|wg|rv)\s*(\[\d+\])?\s*:\s*)+/i;
export const subjectKey = (s?: string | null) => (s || '').replace(PREFIX, '').replace(/\s+/g, ' ').trim().toLowerCase();
const addresses = (s?: string | null) => ((s || '').toLowerCase().match(/[^\s<>,;"'()]+@[^\s<>,;"'()]+\.[a-z]{2,}/g) || []);

let running = false;

/**
 * Adds to their topics the emails of the same conversation.
 * topicId: only that topic, looking at all the mail (after the user put emails in it);
 * otherwise every open topic, looking at the mail synced in the last 3 days.
 * Returns the emails added.
 */
export async function joinConversations(topicId?: string): Promise<string[]> {
  if (running && !topicId) return [];
  if (!topicId) running = true;
  try {
    const own = new Set((await prisma.emailAccount.findMany({ select: { email: true } })).map((a) => a.email.toLowerCase()));
    const links = await prisma.emailTopic.findMany({
      where: { removedAt: null, topic: { archived: false }, ...(topicId ? { topicId } : {}) },
      select: { topicId: true, email: { select: { subject: true, from: true, to: true } } },
    });
    // subject → topic → people in that conversation
    const byKey = new Map<string, Map<string, Set<string>>>();
    for (const l of links) {
      const key = subjectKey(l.email.subject);
      if (key.length < 6) continue; // "Olá", "Fatura": too vague to group by
      const topics = byKey.get(key) ?? new Map<string, Set<string>>();
      byKey.set(key, topics);
      const people = topics.get(l.topicId) ?? new Set<string>();
      topics.set(l.topicId, people);
      for (const a of [...addresses(l.email.from), ...addresses(l.email.to)]) if (!own.has(a)) people.add(a);
    }
    if (byKey.size === 0) return [];

    const since = new Date(Date.now() - 3 * 24 * 3600_000);
    const candidates = await prisma.email.findMany({
      where: topicId ? {} : { createdAt: { gte: since } },
      select: { id: true, subject: true, from: true, to: true },
    });
    const wanted: { emailId: string; topicId: string }[] = [];
    for (const e of candidates) {
      const topics = byKey.get(subjectKey(e.subject));
      if (!topics) continue;
      const people = [...addresses(e.from), ...addresses(e.to)].filter((a) => !own.has(a));
      for (const [tid, known] of topics) {
        if (people.some((a) => known.has(a))) wanted.push({ emailId: e.id, topicId: tid });
      }
    }
    if (wanted.length === 0) return [];
    // Already in (or taken out by the user): left as they are
    const existing = await prisma.emailTopic.findMany({
      where: { emailId: { in: [...new Set(wanted.map((w) => w.emailId))] } },
      select: { emailId: true, topicId: true },
    });
    const has = new Set(existing.map((x) => `${x.emailId}|${x.topicId}`));
    const add = wanted.filter((w) => !has.has(`${w.emailId}|${w.topicId}`));
    if (add.length === 0) return [];
    const r = await prisma.emailTopic.createMany({ data: add.map((w) => ({ ...w, auto: true })), skipDuplicates: true });
    if (r.count > 0) console.log(`[Topics] ${r.count} emails juntados ao seu assunto`);
    return add.map((w) => w.emailId);
  } catch (e: any) {
    console.error('[Topics] join failed:', e?.message || e);
    return [];
  } finally {
    if (!topicId) running = false;
  }
}

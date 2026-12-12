import { Router, Request, Response } from 'express';
import { prisma } from '../index';
import { joinConversations } from '../services/topics';

const router = Router();

// GET /api/topics - every topic with how many emails it has
router.get('/', async (_req: Request, res: Response) => {
  try {
    const topics = await prisma.topic.findMany({ orderBy: [{ archived: 'asc' }, { name: 'asc' }] });
    const counts = await prisma.emailTopic.groupBy({ by: ['topicId'], where: { removedAt: null }, _count: { _all: true } });
    const n = new Map(counts.map((c) => [c.topicId, c._count._all]));
    res.json(topics.map((t) => ({ ...t, count: n.get(t.id) || 0 })));
  } catch (e: any) {
    console.error('Error listing topics:', e?.message);
    res.status(500).json({ error: 'Failed to list topics' });
  }
});

// POST /api/topics { name } - new topic
router.post('/', async (req: Request, res: Response) => {
  try {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (!name) { res.status(400).json({ error: 'Falta o nome' }); return; }
    const same = await prisma.topic.findFirst({ where: { name: { equals: name, mode: 'insensitive' } } });
    if (same) { res.status(409).json({ error: 'Já existe um tópico com esse nome', topic: same }); return; }
    const topic = await prisma.topic.create({ data: { name } });
    res.status(201).json({ ...topic, count: 0 });
  } catch (e: any) {
    console.error('Error creating topic:', e?.message);
    res.status(500).json({ error: 'Failed to create topic' });
  }
});

// PATCH /api/topics/:id { name?, archived? }
router.patch('/:id', async (req: Request, res: Response) => {
  try {
    const data: { name?: string; archived?: boolean } = {};
    if (typeof req.body?.name === 'string' && req.body.name.trim()) data.name = req.body.name.trim();
    if (typeof req.body?.archived === 'boolean') data.archived = req.body.archived;
    const topic = await prisma.topic.update({ where: { id: req.params.id as string }, data });
    res.json(topic);
  } catch (e: any) {
    console.error('Error updating topic:', e?.message);
    res.status(500).json({ error: 'Failed to update topic' });
  }
});

// DELETE /api/topics/:id - removes the topic (the emails stay where they are)
router.delete('/:id', async (req: Request, res: Response) => {
  try {
    await prisma.topic.delete({ where: { id: req.params.id as string } });
    res.json({ ok: true });
  } catch (e: any) {
    console.error('Error deleting topic:', e?.message);
    res.status(500).json({ error: 'Failed to delete topic' });
  }
});

// POST /api/topics/:id/emails { ids } - puts emails in the topic; the rest of their conversations
// already in the mailboxes join too
router.post('/:id/emails', async (req: Request, res: Response) => {
  try {
    const topicId = req.params.id as string;
    const ids: string[] = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
    if (ids.length === 0) { res.status(400).json({ error: 'Faltam os emails' }); return; }
    const topic = await prisma.topic.findUnique({ where: { id: topicId } });
    if (!topic) { res.status(404).json({ error: 'Tópico não encontrado' }); return; }
    const found = await prisma.email.findMany({ where: { id: { in: ids } }, select: { id: true } });
    for (const e of found) {
      await prisma.emailTopic.upsert({
        where: { emailId_topicId: { emailId: e.id, topicId } },
        create: { emailId: e.id, topicId },
        update: { removedAt: null, auto: false },
      });
    }
    if (topic.archived) await prisma.topic.update({ where: { id: topicId }, data: { archived: false } });
    const joined = await joinConversations(topicId);
    // A Tópico means work in progress: the emails put in it now (and the rest of their conversations
    // joined with them) get the priority "Ongoing". Replies arriving later keep theirs, to show up in AGORA.
    await prisma.email.updateMany({ where: { id: { in: [...found.map((e) => e.id), ...joined] } }, data: { category: 'ONGOING', categorySetAt: new Date() } });
    res.json({ added: found.length, joined: joined.length });
  } catch (e: any) {
    console.error('Error adding to topic:', e?.message);
    res.status(500).json({ error: 'Failed to add to topic' });
  }
});

// DELETE /api/topics/:id/emails/:emailId - takes the email out (it will not come back on its own)
router.delete('/:id/emails/:emailId', async (req: Request, res: Response) => {
  try {
    await prisma.emailTopic.updateMany({
      where: { topicId: req.params.id as string, emailId: req.params.emailId as string },
      data: { removedAt: new Date() },
    });
    res.json({ ok: true });
  } catch (e: any) {
    console.error('Error removing from topic:', e?.message);
    res.status(500).json({ error: 'Failed to remove from topic' });
  }
});

export default router;

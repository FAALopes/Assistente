import { Router, Request, Response } from 'express';
import { prisma } from '../index';
import { startClaudeRequest, sendOutboxItem } from '../services/claudeAgent';
import { listSources } from '../services/externalDb';

const router = Router();

const out = (r: any) => ({
  id: r.id, emailId: r.emailId, prompt: r.prompt, status: r.status, answer: r.answer, error: r.error,
  steps: r.steps, outbox: r.outbox || [], model: r.model, inputTokens: r.inputTokens, outputTokens: r.outputTokens,
  createdAt: r.createdAt, finishedAt: r.finishedAt,
  files: (r.files || []).map((f: any) => ({ id: f.id, name: f.name })),
});
const withFiles = { files: { select: { id: true, name: true }, orderBy: { createdAt: 'asc' as const } } };

// GET /api/claude/sources - the other apps Claude can read (configured on the server)
router.get('/sources', (_req: Request, res: Response) => {
  res.json(listSources().map((s) => ({ key: s.key, label: s.label })));
});

// GET /api/claude/email/:emailId - every request made about this email, oldest first
router.get('/email/:emailId', async (req: Request, res: Response) => {
  try {
    const rows = await prisma.claudeRequest.findMany({
      where: { emailId: req.params.emailId as string }, orderBy: { createdAt: 'asc' }, include: withFiles,
    });
    res.json(rows.map(out));
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Erro' });
  }
});

// POST /api/claude/email/:emailId { prompt } - starts a request; poll GET /request/:id for progress
router.post('/email/:emailId', async (req: Request, res: Response) => {
  try {
    const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
    if (!prompt) { res.status(400).json({ error: 'Escreve o pedido.' }); return; }
    const running = await prisma.claudeRequest.count({ where: { emailId: req.params.emailId as string, status: 'running' } });
    if (running > 0) { res.status(409).json({ error: 'Já há um pedido a correr para este email.' }); return; }
    res.json({ id: await startClaudeRequest(req.params.emailId as string, prompt) });
  } catch (e: any) {
    res.status(400).json({ error: e?.message || 'Erro' });
  }
});

// GET /api/claude/request/:id
router.get('/request/:id', async (req: Request, res: Response) => {
  try {
    const row = await prisma.claudeRequest.findUnique({ where: { id: req.params.id as string }, include: withFiles });
    if (!row) { res.status(404).json({ error: 'Pedido não encontrado' }); return; }
    res.json(out(row));
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Erro' });
  }
});

// POST /api/claude/request/:id/outbox/:itemId/send - the user confirms an email Claude prepared
router.post('/request/:id/outbox/:itemId/send', async (req: Request, res: Response) => {
  try {
    res.json(await sendOutboxItem(req.params.id as string, req.params.itemId as string));
  } catch (e: any) {
    res.status(502).json({ error: e?.message || 'Erro' });
  }
});

// GET /api/claude/file/:id - download a file Claude produced
router.get('/file/:id', async (req: Request, res: Response) => {
  try {
    const f = await prisma.claudeFile.findUnique({ where: { id: req.params.id as string } });
    if (!f) { res.status(404).send('Ficheiro não encontrado'); return; }
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`);
    res.send(Buffer.from(f.data));
  } catch (e: any) {
    res.status(500).send(e?.message || 'Erro');
  }
});

export default router;

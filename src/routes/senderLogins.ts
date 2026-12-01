import { Router, Request, Response } from 'express';
import { prisma } from '../index';

const router = Router();

// Full address ("a@b.pt") or a whole domain ("@b.pt")
const PATTERN = /^[^\s@]*@[^\s@]+\.[^\s@]+$/;

function cleanUrl(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  try {
    const u = new URL(v.trim());
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null;
  } catch { return null; }
}

// GET /api/sender-logins
router.get('/', async (_req: Request, res: Response) => {
  try {
    res.json(await prisma.senderLogin.findMany({ orderBy: { pattern: 'asc' } }));
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// PUT /api/sender-logins { pattern, url } - create or change the site of a sender
router.put('/', async (req: Request, res: Response) => {
  try {
    const pattern = String(req.body?.pattern || '').trim().toLowerCase();
    const url = cleanUrl(req.body?.url);
    if (!PATTERN.test(pattern)) { res.status(400).json({ error: 'Remetente inválido' }); return; }
    if (!url) { res.status(400).json({ error: 'Endereço do site inválido (tem de começar por https://)' }); return; }
    res.json(await prisma.senderLogin.upsert({ where: { pattern }, create: { pattern, url }, update: { url } }));
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// DELETE /api/sender-logins/:id
router.delete('/:id', async (req: Request, res: Response) => {
  try {
    await prisma.senderLogin.deleteMany({ where: { id: req.params.id as string } });
    res.json({ ok: true });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

export default router;

import { Router, Request, Response } from 'express';
import { ConfidentialClientApplication, CryptoProvider } from '@azure/msal-node';
import crypto from 'crypto';
import { prisma } from '../index';
import { requireAuth, isAuthenticated, verifyCredentials, loginRateLimit, recordLoginFailure, clearLoginFailures } from '../middleware/auth';
import { encryptSecret } from '../services/crypto';
import { testImapConnection } from '../services/imapService';

const router = Router();

const SCOPES = ['user.read', 'mail.read', 'mail.readwrite', 'mail.send', 'files.readwrite', 'offline_access'];

// Stateless signed state (no session dependency — survives Railway restarts/multi-instance)
const STATE_SECRET = process.env.SESSION_SECRET || process.env.AZURE_CLIENT_SECRET || 'dev-fallback-change-me';
const STATE_MAX_AGE_MS = 10 * 60 * 1000; // 10 minutes

function createSignedState(payloadObj: Record<string, string>): string {
  const payload = Buffer.from(JSON.stringify({ ...payloadObj, ts: Date.now() })).toString('base64url');
  const sig = crypto.createHmac('sha256', STATE_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifySignedState(state: string): Record<string, string> | null {
  const parts = state.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', STATE_SECRET).update(payload).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length) return null;
  if (!crypto.timingSafeEqual(sigBuf, expBuf)) return null;
  try {
    const obj = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    const age = Date.now() - (obj.ts || 0);
    if (age < 0 || age > STATE_MAX_AGE_MS) return null;
    return obj;
  } catch {
    return null;
  }
}

// Build MSAL client dynamically so client secret can be rotated via UI (DB → env fallback)
async function getMsalClient(): Promise<ConfidentialClientApplication> {
  let clientSecret = process.env.AZURE_CLIENT_SECRET || '';
  try {
    const config = await prisma.appConfig.findUnique({ where: { id: 'singleton' } });
    if (config?.azureClientSecret) clientSecret = config.azureClientSecret;
  } catch { /* table may not exist yet */ }
  return new ConfidentialClientApplication({
    auth: {
      clientId: process.env.AZURE_CLIENT_ID || '',
      authority: 'https://login.microsoftonline.com/common',
      clientSecret,
    },
  });
}

const cryptoProvider = new CryptoProvider();


// POST /auth/login - Local user/password login (ADMIN_USER / ADMIN_PASSWORD_HASH)
router.post('/login', loginRateLimit, (req: Request, res: Response) => {
  const { username, password } = req.body || {};
  if (typeof username !== 'string' || typeof password !== 'string' || !verifyCredentials(username, password)) {
    recordLoginFailure(req);
    res.status(401).json({ error: 'Credenciais inválidas' });
    return;
  }
  clearLoginFailures(req);
  req.session.regenerate((err) => {
    if (err) {
      res.status(500).json({ error: 'Falha ao iniciar sessão' });
      return;
    }
    req.session.user = { username: username.trim().toLowerCase() };
    res.json({ authenticated: true, user: req.session.user });
  });
});

// GET /auth/me - Current session (public; the frontend uses it to decide whether to show login)
router.get('/me', (req: Request, res: Response) => {
  if (req.session.user) {
    res.json({ authenticated: true, user: req.session.user });
  } else {
    res.json({ authenticated: false });
  }
});

// POST /auth/logout - End session
router.post('/logout', (req: Request, res: Response) => {
  req.session.destroy(() => {
    res.clearCookie('connect.sid');
    res.json({ success: true });
  });
});

// Everything below (Microsoft connect flow and account management) requires a logged-in session.
// The callback keeps the session cookie because it is a top-level GET navigation (sameSite=lax).
// Browser navigations to /auth/microsoft* without session go back to the login page instead of JSON.
router.use((req: Request, res: Response, next) => {
  if (isAuthenticated(req)) return next();
  if (req.method === 'GET' && req.path.startsWith('/microsoft')) {
    const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
    return res.redirect(`${frontendUrl}/?error=session_expired`);
  }
  return requireAuth(req, res, next);
});

// GET /auth/microsoft - Redirect to Microsoft login (connects an email account)
router.get('/microsoft', async (_req: Request, res: Response) => {
  try {
    const nonce = cryptoProvider.createNewGuid();
    const state = createSignedState({ nonce });

    const msalClient = await getMsalClient();
    const authCodeUrl = await msalClient.getAuthCodeUrl({
      scopes: SCOPES,
      redirectUri: process.env.REDIRECT_URI || '',
      state,
      prompt: 'consent',
    });

    res.redirect(authCodeUrl);
  } catch (error) {
    console.error('Error initiating Microsoft auth:', error);
    res.status(500).json({ error: 'Failed to initiate authentication' });
  }
});

// GET /auth/microsoft/callback - Handle OAuth callback
router.get('/microsoft/callback', async (req: Request, res: Response) => {
  try {
    const { code, state } = req.query;

    if (!code || typeof code !== 'string') {
      res.status(400).json({ error: 'Authorization code missing' });
      return;
    }

    // Verify signed state (stateless CSRF — survives server restarts and multi-instance)
    if (typeof state !== 'string' || !verifySignedState(state)) {
      res.status(403).json({ error: 'Invalid or expired state' });
      return;
    }

    const msalClient = await getMsalClient();
    const tokenResponse = await msalClient.acquireTokenByCode({
      code,
      scopes: SCOPES,
      redirectUri: process.env.REDIRECT_URI || '',
    });

    if (!tokenResponse) {
      res.status(500).json({ error: 'Failed to acquire token' });
      return;
    }

    const { accessToken, account, expiresOn } = tokenResponse;
    const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';

    // Extract refresh token from MSAL cache
    let refreshToken: string | null = null;
    try {
      const cacheData = JSON.parse(msalClient.getTokenCache().serialize());
      const refreshTokens = cacheData.RefreshToken || {};
      const refreshTokenEntry = Object.values(refreshTokens)[0] as any;
      if (refreshTokenEntry?.secret) {
        refreshToken = refreshTokenEntry.secret;
      }
    } catch (cacheErr) {
      console.warn('Could not extract refresh token from MSAL cache:', cacheErr);
    }

    // Fetch user profile from Graph
    const profileRes = await fetch('https://graph.microsoft.com/v1.0/me', {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    const profile: any = await profileRes.json();

    const profileEmail: string = profile.mail || profile.userPrincipalName || '';

    const existingAccount = await prisma.emailAccount.findFirst({
      where: { email: { equals: profileEmail, mode: 'insensitive' } },
    });

    if (existingAccount) {
      await prisma.emailAccount.update({
        where: { id: existingAccount.id },
        data: {
          accessToken,
          refreshToken,
          tokenExpiry: expiresOn || null,
          // The name is the user's (renamed in the app): signing in again must not overwrite it
          ...(existingAccount.displayName ? {} : { displayName: profile.displayName }),
          userId: account?.homeAccountId || null,
        },
      });
    } else {
      await prisma.emailAccount.create({
        data: {
          email: profile.mail || profile.userPrincipalName,
          displayName: profile.displayName,
          provider: 'MICROSOFT',
          accessToken,
          refreshToken: refreshToken || '',
          tokenExpiry: expiresOn || null,
          userId: account?.homeAccountId || null,
        },
      });
    }

    res.redirect(`${frontendUrl}/accounts?connected=true`);
  } catch (error) {
    console.error('Error in Microsoft callback:', error);
    const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
    res.redirect(`${frontendUrl}/accounts?error=auth_failed`);
  }
});

// GET /auth/accounts - List connected accounts
router.get('/accounts', async (_req: Request, res: Response) => {
  try {
    const accounts = await prisma.emailAccount.findMany({
      select: {
        id: true,
        email: true,
        displayName: true,
        color: true,
        provider: true,
        sortOrder: true,
        autoSyncMinutes: true,
        lastSyncAt: true,
        createdAt: true,
        _count: { select: { emails: true } },
      },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'desc' }],
    });

    res.json(accounts);
  } catch (error) {
    console.error('Error fetching accounts:', error);
    res.status(500).json({ error: 'Failed to fetch accounts' });
  }
});

// POST /auth/accounts/:id/move - Swap sortOrder with the previous/next account
router.post('/accounts/:id/move', async (req: Request, res: Response) => {
  try {
    const id = req.params.id as string;
    const direction = (req.body?.direction as string) || '';
    if (direction !== 'up' && direction !== 'down') {
      res.status(400).json({ error: 'direction must be "up" or "down"' });
      return;
    }

    const accounts = await prisma.emailAccount.findMany({
      select: { id: true, sortOrder: true, createdAt: true },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'desc' }],
    });

    const idx = accounts.findIndex(a => a.id === id);
    if (idx === -1) {
      res.status(404).json({ error: 'Account not found' });
      return;
    }
    const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
    if (swapIdx < 0 || swapIdx >= accounts.length) {
      res.json({ moved: false });
      return;
    }

    // Normalize first so ties don't break the swap
    const normalized = accounts.map((acc, i) => ({ ...acc, sortOrder: (i + 1) * 10 }));
    const a = normalized[idx];
    const b = normalized[swapIdx];

    await prisma.$transaction([
      ...normalized.map(acc =>
        prisma.emailAccount.update({ where: { id: acc.id }, data: { sortOrder: acc.sortOrder } }),
      ),
      prisma.emailAccount.update({ where: { id: a.id }, data: { sortOrder: b.sortOrder } }),
      prisma.emailAccount.update({ where: { id: b.id }, data: { sortOrder: a.sortOrder } }),
    ]);

    res.json({ moved: true });
  } catch (error) {
    console.error('Error moving account:', error);
    res.status(500).json({ error: 'Failed to move account' });
  }
});

// PATCH /auth/accounts/:id - Update account displayName or color
router.patch('/accounts/:id', async (req: Request, res: Response) => {
  try {
    const id = req.params.id as string;
    const { displayName, color, autoSyncMinutes } = req.body;

    const account = await prisma.emailAccount.findUnique({ where: { id } });
    if (!account) {
      res.status(404).json({ error: 'Account not found' });
      return;
    }

    const data: { displayName?: string | null; color?: string | null; autoSyncMinutes?: number | null } = {};
    if (displayName !== undefined) {
      const trimmed = typeof displayName === 'string' ? displayName.trim() : '';
      data.displayName = trimmed.length > 0 ? trimmed : null;
    }
    if (color !== undefined) {
      data.color = color || null;
    }
    if (autoSyncMinutes !== undefined) {
      const n = Number(autoSyncMinutes);
      data.autoSyncMinutes = Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
    }

    const updated = await prisma.emailAccount.update({
      where: { id },
      data,
      select: {
        id: true,
        email: true,
        displayName: true,
        color: true,
        provider: true,
        autoSyncMinutes: true,
        lastSyncAt: true,
        createdAt: true,
        _count: { select: { emails: true } },
      },
    });

    res.json(updated);
  } catch (error) {
    console.error('Error updating account:', error);
    res.status(500).json({ error: 'Failed to update account' });
  }
});

// POST /auth/accounts/imap/test - Test IMAP connection (no save)
router.post('/accounts/imap/test', async (req: Request, res: Response) => {
  const { host, port, user, password, tls } = req.body || {};
  if (!host || !port || !user || !password) {
    res.status(400).json({ error: 'host, port, user, password required' });
    return;
  }
  const result = await testImapConnection({
    host: String(host),
    port: Number(port),
    user: String(user),
    password: String(password),
    tls: tls !== false,
  });
  res.json(result);
});

// POST /auth/accounts/imap - Create IMAP account
router.post('/accounts/imap', async (req: Request, res: Response) => {
  try {
    const { email, displayName, host, port, user, password, tls } = req.body || {};
    if (!email || !host || !port || !user || !password) {
      res.status(400).json({ error: 'email, host, port, user, password required' });
      return;
    }

    const test = await testImapConnection({
      host: String(host),
      port: Number(port),
      user: String(user),
      password: String(password),
      tls: tls !== false,
    });
    if (!test.ok) {
      res.status(400).json({ error: `IMAP connect failed: ${test.error}` });
      return;
    }

    const existing = await prisma.emailAccount.findFirst({
      where: { email: { equals: String(email), mode: 'insensitive' } },
    });
    if (existing) {
      // Same address already connected through Microsoft but with an empty mailbox (the mail lives on
      // another server): switch that account to IMAP in place, keeping its name, colour and position.
      const mails = existing.provider === 'MICROSOFT' ? await prisma.email.count({ where: { accountId: existing.id } }) : -1;
      if (mails !== 0) {
        res.status(409).json({ error: 'Já existe uma conta com esse email. Remove-a primeiro em Contas, ou usa outro email.' });
        return;
      }
      await prisma.mailFolder.deleteMany({ where: { accountId: existing.id } });
      const switched = await prisma.emailAccount.update({
        where: { id: existing.id },
        data: {
          provider: 'IMAP', accessToken: '', refreshToken: null, tokenExpiry: null, userId: null, globalDeltaLink: null,
          ...(displayName ? { displayName: String(displayName) } : {}),
          imapHost: String(host), imapPort: Number(port), imapUser: String(user),
          imapPasswordEnc: encryptSecret(String(password)), imapTls: tls !== false,
        },
        select: { id: true, email: true, displayName: true, color: true, provider: true, createdAt: true },
      });
      res.json({ ...switched, folders: test.folders });
      return;
    }

    const account = await prisma.emailAccount.create({
      data: {
        email: String(email),
        displayName: displayName ? String(displayName) : null,
        provider: 'IMAP',
        accessToken: '',
        imapHost: String(host),
        imapPort: Number(port),
        imapUser: String(user),
        imapPasswordEnc: encryptSecret(String(password)),
        imapTls: tls !== false,
      },
      select: { id: true, email: true, displayName: true, color: true, provider: true, createdAt: true },
    });

    res.json({ ...account, folders: test.folders });
  } catch (error: any) {
    console.error('Error creating IMAP account:', error);
    res.status(500).json({ error: 'Failed to create IMAP account' });
  }
});

// DELETE /auth/accounts/:id - Disconnect account
router.delete('/accounts/:id', async (req: Request, res: Response) => {
  try {
    const id = req.params.id as string;

    const account = await prisma.emailAccount.findUnique({ where: { id } });
    if (!account) {
      res.status(404).json({ error: 'Account not found' });
      return;
    }

    await prisma.emailAccount.delete({ where: { id } });

    res.json({ message: 'Account disconnected successfully' });
  } catch (error) {
    console.error('Error disconnecting account:', error);
    res.status(500).json({ error: 'Failed to disconnect account' });
  }
});

export default router;

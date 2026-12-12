import 'dotenv/config';
import 'isomorphic-fetch';
import express from 'express';
import cors from 'cors';
import session from 'express-session';
import connectPgSimple from 'connect-pg-simple';
import { Pool } from 'pg';
import path from 'path';
import { PrismaClient } from '@prisma/client';
import authRoutes from './routes/auth';
import emailRoutes from './routes/emails';
import ruleRoutes from './routes/rules';
import emailActionRoutes from './routes/emailActions';
import diagnosticsRoutes from './routes/diagnostics';
import configRoutes from './routes/config';
import syncRoutes from './routes/sync';
import archiveRoutes from './routes/archive';
import categoryRoutes from './routes/categories';
import topicRoutes from './routes/topics';
import senderLoginRoutes from './routes/senderLogins';
import claudeRoutes from './routes/claude';
import { cleanupOrphanClaudeRequests } from './services/claudeAgent';
import { startAutoCleanup, runCleanup } from './services/autoCleanup';
import { cleanupOrphanJobs, startAutoSync } from './services/syncJob';
import { requireAuth, requireAuthOrCronToken } from './middleware/auth';

export const prisma = new PrismaClient();

const app = express();
const PORT = process.env.PORT || 3001;

// Trust Railway's reverse proxy (needed for secure cookies over HTTPS)
app.set('trust proxy', 1);

// Middleware
app.use(express.json());
app.use(cors({
  origin: process.env.FRONTEND_URL || 'http://localhost:3000',
  credentials: true,
}));
const PgSession = connectPgSimple(session);
const sessionPool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 2,
});
app.use(session({
  store: new PgSession({
    pool: sessionPool,
    tableName: 'user_sessions',
    createTableIfMissing: true,
    pruneSessionInterval: 60 * 60, // seconds — prune expired every hour
  }),
  secret: process.env.SESSION_SECRET || 'dev-secret-change-me',
  resave: false,
  saveUninitialized: false,
  rolling: true, // reset expiry on each request
  cookie: {
    secure: process.env.NODE_ENV === 'production',
    httpOnly: true,
    sameSite: 'lax',
    maxAge: 30 * 24 * 60 * 60 * 1000, // 30 days
  },
}));

// Health check
app.get('/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Routes
app.use('/auth', authRoutes); // login/callback/me/logout public; /auth/accounts* protected inside the router

// Manual/cron trigger for auto-cleanup: session OR Authorization: Bearer <CRON_TOKEN>.
// Registered before the global /api guard so the cron (no session) can reach it.
app.post('/api/auto-cleanup/run', requireAuthOrCronToken, async (_req, res) => {
  try {
    const results = await runCleanup();
    res.json({ results });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

// Everything else under /api requires a logged-in session
app.use('/api', requireAuth);
app.use('/api/emails', emailRoutes);
app.use('/api/rules', ruleRoutes);
app.use('/api/email-actions', emailActionRoutes);
app.use('/api/diagnostics', diagnosticsRoutes);
app.use('/api/config', configRoutes);
app.use('/api/sync', syncRoutes);
app.use('/api/archive', archiveRoutes);
app.use('/api/categories', categoryRoutes);
app.use('/api/topics', topicRoutes);
app.use('/api/sender-logins', senderLoginRoutes);
app.use('/api/claude', claudeRoutes);

// Serve frontend static files in production
const clientPath = path.join(__dirname, '..', 'dist', 'client');
app.use(express.static(clientPath));

// Catch-all: serve index.html for client-side routing
app.get('*', (_req, res, next) => {
  if (_req.path.startsWith('/api') || _req.path.startsWith('/auth') || _req.path === '/health') {
    return next();
  }
  res.sendFile(path.join(clientPath, 'index.html'));
});

// Global error handler
app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error('Unhandled error:', err.message);
  res.status(500).json({ error: 'Internal server error' });
});

// Graceful shutdown
process.on('SIGTERM', async () => {
  console.log('SIGTERM received, shutting down...');
  await prisma.$disconnect();
  process.exit(0);
});

app.listen(PORT, () => {
  console.log(`Assistente backend running on port ${PORT}`);
  startAutoCleanup();
  cleanupOrphanClaudeRequests().catch(e => console.error('[claude] cleanup failed:', e));
  // Old Word files are converted with LibreOffice: say at startup whether it is there
  import('child_process').then(({ execFile }) => execFile('soffice', ['--version'], { timeout: 30000 }, (err, out) =>
    console.log(err ? `[office] LibreOffice NOT available: ${err.message}` : `[office] ${String(out).trim()}`)));
  cleanupOrphanJobs()
    .catch(e => console.error('[SyncJob] cleanup orphans failed:', e))
    .finally(() => startAutoSync());
});

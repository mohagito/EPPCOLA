import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const IS_PRODUCTION = process.env.NODE_ENV === 'production';

// Ephemeral HMAC signing secret (process.env override or per-boot random 256-bit key)
const SESSION_SECRET =
  process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim().length >= 16
    ? process.env.SESSION_SECRET.trim()
    : crypto.randomBytes(32).toString('hex');

const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

// Salted scrypt digests for initial access (overridden anytime by process.env.MANAGER_PIN / OPERATOR_PIN)
const DEFAULT_PIN_DIGESTS: Record<'MANAGER' | 'OPERATOR', { salt: string; hash: string }> = {
  MANAGER: {
    salt: 'e01d057db8b303148d76ae8219ef07e3',
    hash: 'edd1a364fcb0db2cee9ee75ca58298c0cd9a906c61a409ca8c8962202de30b71',
  },
  OPERATOR: {
    salt: 'edaa800b38ffb51674e73cd79d6566bf',
    hash: '0c88f5a2d0f58ec8a40f8d3d72aab75409a099a4495cae0ab0e93ebb022de592',
  },
};

type RoleKey = 'MANAGER' | 'OPERATOR';

interface RateLimitEntry {
  failures: number;
  resetAt: number;
}

const RATE_LIMIT_MAX_FAILURES = 5;
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const pinRateLimits = new Map<string, RateLimitEntry>();

function timingSafeHexEqual(hexA: string, hexB: string): boolean {
  const bufA = Buffer.from(hexA, 'hex');
  const bufB = Buffer.from(hexB, 'hex');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function verifyRolePin(role: RoleKey, candidatePin: string): boolean {
  const envVar = role === 'MANAGER' ? process.env.MANAGER_PIN : process.env.OPERATOR_PIN;
  const configuredEnvPin = typeof envVar === 'string' ? envVar.trim() : '';

  if (/^\d{4}$/.test(configuredEnvPin)) {
    return timingSafeStringEqual(candidatePin, configuredEnvPin);
  }

  const record = DEFAULT_PIN_DIGESTS[role];
  const derivedHex = crypto.scryptSync(candidatePin, record.salt, 32).toString('hex');
  return timingSafeHexEqual(derivedHex, record.hash);
}

function signSessionToken(role: RoleKey): string {
  const now = Date.now();
  const payload = {
    role,
    uid: role === 'MANAGER' ? 'test-manager-01' : 'test-operator-01',
    iat: now,
    exp: now + SESSION_TTL_MS,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(payloadB64)
    .digest('base64url');
  return `${payloadB64}.${sig}`;
}

function verifySessionToken(token: string): { role: RoleKey; uid: string; exp: number } | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, providedSig] = parts;
  if (!payloadB64 || !providedSig) return null;

  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(payloadB64)
    .digest('base64url');

  const sigA = Buffer.from(providedSig, 'utf8');
  const sigB = Buffer.from(expectedSig, 'utf8');
  if (sigA.length !== sigB.length || !crypto.timingSafeEqual(sigA, sigB)) {
    return null;
  }

  try {
    const decoded = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (
      (decoded?.role !== 'MANAGER' && decoded?.role !== 'OPERATOR') ||
      typeof decoded?.uid !== 'string' ||
      typeof decoded?.exp !== 'number' ||
      decoded.exp < Date.now()
    ) {
      return null;
    }
    return { role: decoded.role, uid: decoded.uid, exp: decoded.exp };
  } catch {
    return null;
  }
}

function getRateLimitKey(req: express.Request, role: RoleKey): string {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  return `${ip}:${role}`;
}

function checkRateLimit(key: string): { blocked: boolean; retryAfterSec: number } {
  const now = Date.now();
  const entry = pinRateLimits.get(key);
  if (!entry || entry.resetAt <= now) {
    pinRateLimits.delete(key);
    return { blocked: false, retryAfterSec: 0 };
  }
  if (entry.failures >= RATE_LIMIT_MAX_FAILURES) {
    return { blocked: true, retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)) };
  }
  return { blocked: false, retryAfterSec: 0 };
}

function recordPinFailure(key: string): void {
  const now = Date.now();
  const existing = pinRateLimits.get(key);
  if (!existing || existing.resetAt <= now) {
    pinRateLimits.set(key, { failures: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
  } else {
    existing.failures += 1;
  }
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '16kb' }));

  // Verify 4-digit security PIN for Manager or Operator
  app.post('/api/auth/verify-pin', (req, res) => {
    const rawRole = typeof req.body?.role === 'string' ? req.body.role.trim().toUpperCase() : '';
    const rawPin = typeof req.body?.pin === 'string' ? req.body.pin.trim() : '';

    if (rawRole !== 'MANAGER' && rawRole !== 'OPERATOR') {
      res.status(400).json({ error: 'Invalid role selected.' });
      return;
    }
    if (!/^\d{4}$/.test(rawPin)) {
      res.status(400).json({ error: 'PIN must be exactly 4 digits.' });
      return;
    }

    const role: RoleKey = rawRole;
    const rlKey = getRateLimitKey(req, role);
    const rl = checkRateLimit(rlKey);
    if (rl.blocked) {
      res.status(429).json({
        error: `Too many failed attempts. Try again in ${rl.retryAfterSec}s.`,
      });
      return;
    }

    if (!verifyRolePin(role, rawPin)) {
      recordPinFailure(rlKey);
      res.status(401).json({ error: 'Incorrect PIN. Please try again.' });
      return;
    }

    pinRateLimits.delete(rlKey);
    const token = signSessionToken(role);
    res.json({
      authenticated: true,
      role,
      token,
    });
  });

  // Verify active Bearer session token
  app.get('/api/auth/session', (req, res) => {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const session = token ? verifySessionToken(token) : null;
    if (!session) {
      res.status(401).json({ authenticated: false });
      return;
    }
    res.json({
      authenticated: true,
      role: session.role,
      uid: session.uid,
    });
  });

  app.post('/api/auth/logout', (_req, res) => {
    res.json({ ok: true });
  });

  if (!IS_PRODUCTION) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) {
        next();
        return;
      }
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`ColaStock server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});

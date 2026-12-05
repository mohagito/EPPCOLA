import crypto from 'node:crypto';

// Ephemeral HMAC signing secret (process.env override or per-boot random 256-bit key)
const SESSION_SECRET =
  process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim().length >= 16
    ? process.env.SESSION_SECRET.trim()
    : crypto.randomBytes(32).toString('hex');

const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
const MAX_JSON_BODY_BYTES = 16 * 1024; // 16 KB

// Salted scrypt digests for initial access (overridden anytime by process.env.MANAGER_PIN / OPERATOR_PIN)
const DEFAULT_PIN_DIGESTS = {
  MANAGER: {
    salt: 'e01d057db8b303148d76ae8219ef07e3',
    hash: 'edd1a364fcb0db2cee9ee75ca58298c0cd9a906c61a409ca8c8962202de30b71',
  },
  OPERATOR: {
    salt: 'edaa800b38ffb51674e73cd79d6566bf',
    hash: '0c88f5a2d0f58ec8a40f8d3d72aab75409a099a4495cae0ab0e93ebb022de592',
  },
};

const RATE_LIMIT_MAX_FAILURES = 5;
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const pinRateLimits = new Map();

function timingSafeHexEqual(hexA, hexB) {
  const bufA = Buffer.from(hexA, 'hex');
  const bufB = Buffer.from(hexB, 'hex');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function timingSafeStringEqual(a, b) {
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

export function verifyRolePin(role, candidatePin) {
  const envVar = role === 'MANAGER' ? process.env.MANAGER_PIN : process.env.OPERATOR_PIN;
  const configuredEnvPin = typeof envVar === 'string' ? envVar.trim() : '';

  if (/^\d{4}$/.test(configuredEnvPin)) {
    return timingSafeStringEqual(candidatePin, configuredEnvPin);
  }

  const record = DEFAULT_PIN_DIGESTS[role];
  if (!record) return false;
  const derivedHex = crypto.scryptSync(candidatePin, record.salt, 32).toString('hex');
  return timingSafeHexEqual(derivedHex, record.hash);
}

export function signSessionToken(role) {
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

export function verifySessionToken(token) {
  if (typeof token !== 'string') return null;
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

function getClientIp(req) {
  const forwarded = req.headers?.['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim().length > 0) {
    return forwarded.split(',')[0].trim();
  }
  const realIp = req.headers?.['x-real-ip'];
  if (typeof realIp === 'string' && realIp.trim().length > 0) {
    return realIp.trim();
  }
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

function checkRateLimit(key) {
  const now = Date.now();
  const entry = pinRateLimits.get(key);
  if (!entry || entry.resetAt <= now) {
    pinRateLimits.delete(key);
    return { blocked: false, retryAfterSec: 0 };
  }
  if (entry.failures >= RATE_LIMIT_MAX_FAILURES) {
    return {
      blocked: true,
      retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
    };
  }
  return { blocked: false, retryAfterSec: 0 };
}

function recordPinFailure(key) {
  const now = Date.now();
  const existing = pinRateLimits.get(key);
  if (!existing || existing.resetAt <= now) {
    pinRateLimits.set(key, { failures: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
  } else {
    existing.failures += 1;
  }
}

export async function readJsonBody(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    return req.body;
  }
  if (typeof req.body === 'string') {
    if (Buffer.byteLength(req.body, 'utf8') > MAX_JSON_BODY_BYTES) {
      throw new Error('PAYLOAD_TOO_LARGE');
    }
    try {
      return JSON.parse(req.body);
    } catch {
      return {};
    }
  }
  if (Buffer.isBuffer(req.body)) {
    if (req.body.length > MAX_JSON_BODY_BYTES) {
      throw new Error('PAYLOAD_TOO_LARGE');
    }
    try {
      return JSON.parse(req.body.toString('utf8'));
    } catch {
      return {};
    }
  }

  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    req.on('data', (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_JSON_BODY_BYTES) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        resolve({});
      }
    });
    req.on('error', () => resolve({}));
  });
}

export function sendJson(res, statusCode, payload) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (typeof res.status === 'function' && typeof res.json === 'function') {
    res.status(statusCode).json(payload);
    return;
  }
  res.statusCode = statusCode;
  res.end(JSON.stringify(payload));
}

export async function handleVerifyPinRequest(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    sendJson(res, 405, { error: 'Method not allowed.' });
    return;
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    if (err?.message === 'PAYLOAD_TOO_LARGE') {
      sendJson(res, 413, { error: 'Request payload too large.' });
      return;
    }
    sendJson(res, 400, { error: 'Invalid request body.' });
    return;
  }

  const rawRole = typeof body?.role === 'string' ? body.role.trim().toUpperCase() : '';
  const rawPin = typeof body?.pin === 'string' ? body.pin.trim() : '';

  if (rawRole !== 'MANAGER' && rawRole !== 'OPERATOR') {
    sendJson(res, 400, { error: 'Invalid role selected.' });
    return;
  }
  if (!/^\d{4}$/.test(rawPin)) {
    sendJson(res, 400, { error: 'PIN must be exactly 4 digits.' });
    return;
  }

  const rlKey = `${getClientIp(req)}:${rawRole}`;
  const rl = checkRateLimit(rlKey);
  if (rl.blocked) {
    sendJson(res, 429, {
      error: `Too many failed attempts. Try again in ${rl.retryAfterSec}s.`,
    });
    return;
  }

  if (!verifyRolePin(rawRole, rawPin)) {
    recordPinFailure(rlKey);
    sendJson(res, 401, { error: 'Incorrect PIN. Please try again.' });
    return;
  }

  pinRateLimits.delete(rlKey);
  const token = signSessionToken(rawRole);
  sendJson(res, 200, {
    authenticated: true,
    role: rawRole,
    token,
  });
}

export function handleSessionRequest(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    sendJson(res, 405, { error: 'Method not allowed.' });
    return;
  }

  const authHeader =
    typeof req.headers?.authorization === 'string' ? req.headers.authorization : '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const session = token ? verifySessionToken(token) : null;
  if (!session) {
    sendJson(res, 401, { authenticated: false });
    return;
  }

  sendJson(res, 200, {
    authenticated: true,
    role: session.role,
    uid: session.uid,
  });
}

export function handleLogoutRequest(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    sendJson(res, 405, { error: 'Method not allowed.' });
    return;
  }
  sendJson(res, 200, { ok: true });
}

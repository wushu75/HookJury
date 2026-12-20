// Password hashing (scrypt) and cookie sessions. Session tokens are random;
// only their SHA-256 hash is stored, so a database leak can't hijack sessions.
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { now } from './db.js';

const scrypt = promisify(crypto.scrypt);
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
export const SESSION_COOKIE = 'hj_session';

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, 64, SCRYPT);
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(password, stored) {
  const [alg, saltB64, keyB64] = String(stored).split('$');
  if (alg !== 'scrypt') return false;
  const expected = Buffer.from(keyB64, 'base64');
  const key = await scrypt(password, Buffer.from(saltB64, 'base64'), expected.length, SCRYPT);
  return crypto.timingSafeEqual(key, expected);
}

export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

export function createSession(db, cfg, userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const t = now();
  db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?,?,?,?)')
    .run(sha256(token), userId, t, t + cfg.sessionDays * 86400_000);
  return token;
}

export function sessionCookieOptions(cfg) {
  return {
    httpOnly: true,
    secure: cfg.appUrl.startsWith('https://'),
    sameSite: 'lax',
    path: '/',
    maxAge: cfg.sessionDays * 86400_000,
  };
}

// Attaches req.user if the session cookie is valid. Never trusts client data.
export function loadUser(db) {
  const stmt = db.prepare(`SELECT u.id, u.email, u.plan, u.stripe_customer_id, u.subscription_status, u.created_at
    FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?`);
  return (req, _res, next) => {
    const token = req.cookies?.[SESSION_COOKIE];
    req.user = token ? stmt.get(sha256(token), now()) || null : null;
    next();
  };
}

export function requireUser(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Please log in.' });
  next();
}

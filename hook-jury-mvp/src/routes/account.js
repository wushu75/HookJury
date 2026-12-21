// Sign up, log in, log out, account info and account deletion.
import express from 'express';
import { newId, now } from '../db.js';
import { hashPassword, verifyPassword, createSession, sessionCookieOptions, requireUser, sha256, SESSION_COOKIE } from '../auth.js';
import { usageSummary } from '../plans.js';
import { deleteUserData } from '../lifecycle.js';
import { HttpError } from '../errors.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// A dummy hash so that login takes the same time for unknown emails.
const DUMMY_HASH = 'scrypt$AAAAAAAAAAAAAAAAAAAAAA==$' + Buffer.alloc(64).toString('base64');

export function accountRoutes({ db, cfg, storage, stripe, limiters, log }) {
  const r = express.Router();

  const readCreds = (body) => {
    const email = String(body?.email ?? '').trim().toLowerCase();
    const password = String(body?.password ?? '');
    if (!EMAIL_RE.test(email) || email.length > 254) throw new HttpError(400, 'Enter a valid email address.');
    if (password.length < 10 || password.length > 200) throw new HttpError(400, 'Use a password of at least 10 characters.');
    return { email, password };
  };

  r.post('/signup', limiters.auth, async (req, res) => {
    const { email, password } = readCreds(req.body);
    if (req.body?.acceptPrivacy !== true) throw new HttpError(400, 'Please agree to the Terms of Service and privacy notice to create an account.');
    if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) {
      throw new HttpError(409, 'An account with that email already exists. Try logging in.');
    }
    const id = newId();
    db.prepare('INSERT INTO users (id, email, password_hash, created_at) VALUES (?,?,?,?)')
      .run(id, email, await hashPassword(password), now());
    res.cookie(SESSION_COOKIE, createSession(db, cfg, id), sessionCookieOptions(cfg));
    res.status(201).json({ ok: true });
  });

  r.post('/login', limiters.auth, async (req, res) => {
    const { email, password } = readCreds(req.body);
    const u = db.prepare('SELECT id, password_hash FROM users WHERE email = ?').get(email);
    const ok = await verifyPassword(password, u?.password_hash || DUMMY_HASH);
    if (!u || !ok) throw new HttpError(401, 'Email or password is incorrect.');
    res.cookie(SESSION_COOKIE, createSession(db, cfg, u.id), sessionCookieOptions(cfg));
    res.json({ ok: true });
  });

  r.post('/logout', (req, res) => {
    const token = req.cookies?.[SESSION_COOKIE];
    if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    res.json({ ok: true });
  });

  r.get('/me', (req, res) => {
    if (!req.user) return res.json({ user: null });
    res.json({
      user: { email: req.user.email, plan: req.user.plan, subscriptionStatus: req.user.subscription_status, hasBillingAccount: !!req.user.stripe_customer_id },
      usage: usageSummary(cfg, db, req.user),
      limits: {
        maxUploadMb: Math.round(cfg.video.maxBytes / 1048576),
        maxClipSeconds: cfg.video.maxDurationSeconds,
        maxOptions: cfg.poll.maxOptions,
        videoMaxRetentionDays: cfg.video.maxRetentionDays,
      },
    });
  });

  // Deletes the account and everything tied to it. Cancels any subscription first
  // so the creator is never billed for a deleted account.
  r.delete('/', requireUser, limiters.auth, async (req, res) => {
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    if (!(await verifyPassword(String(req.body?.password ?? ''), u.password_hash))) {
      throw new HttpError(401, 'Password is incorrect.');
    }
    if (u.stripe_subscription_id && !['canceled', 'incomplete_expired'].includes(u.subscription_status)) {
      if (!stripe) throw new HttpError(503, 'Billing is unavailable right now, so we could not cancel your subscription. Please try again later.');
      try {
        await stripe.subscriptions.cancel(u.stripe_subscription_id);
      } catch (e) {
        if (e?.code !== 'resource_missing') {
          log.error(`[account] subscription cancel failed: ${e.message}`);
          throw new HttpError(502, 'We could not cancel your subscription. Please try again, or cancel it in the billing portal first.');
        }
      }
    }
    if (u.stripe_customer_id && stripe) {
      // Best effort: removes the customer record (Stripe keeps invoices it must keep by law).
      try { await stripe.customers.del(u.stripe_customer_id); } catch (e) { log.warn?.(`[account] customer delete failed: ${e.message}`); }
    }
    if (!(await deleteUserData(db, storage, u.id, log))) {
      throw new HttpError(502, 'Some videos could not be deleted yet. Please try again in a minute.');
    }
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    res.json({ ok: true });
  });

  return r;
}

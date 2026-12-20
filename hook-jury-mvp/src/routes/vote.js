// Public voter API. No account needed: anyone with the unguessable link can
// view and vote. Duplicate votes are discouraged with a random per-browser
// cookie that is stored only as an HMAC tied to the poll (no fingerprinting,
// no IP storage).
import express from 'express';
import crypto from 'node:crypto';
import { newId, now } from '../db.js';
import { HttpError } from '../errors.js';

const VOTER_COOKIE = 'hj_voter';
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

export function voteRoutes({ db, cfg, storage, limiters }) {
  const r = express.Router();
  const voterKey = crypto.createHmac('sha256', cfg.appSecret).update('voter').digest();

  const findPoll = (token) => {
    if (!TOKEN_RE.test(token)) throw new HttpError(404, 'This voting link is not valid.');
    const p = db.prepare(`SELECT * FROM polls WHERE share_token = ? AND status IN ('open','closed')`).get(token);
    if (!p) throw new HttpError(404, 'This voting link is not valid or the test was deleted.');
    return p;
  };

  const voterId = (req, res) => {
    let v = req.cookies?.[VOTER_COOKIE];
    if (typeof v !== 'string' || !/^[A-Za-z0-9_-]{32}$/.test(v)) {
      v = crypto.randomBytes(24).toString('base64url');
      res.cookie(VOTER_COOKIE, v, {
        httpOnly: true, sameSite: 'lax', secure: cfg.appUrl.startsWith('https://'),
        path: '/api/v', maxAge: 60 * 86400_000,
      });
    }
    return v;
  };
  const voterHash = (pollId, v) => crypto.createHmac('sha256', voterKey).update(`${pollId}:${v}`).digest('hex');

  r.get('/:token', async (req, res) => {
    const p = findPoll(req.params.token);
    const open = p.status === 'open' && p.closes_at > now();
    const v = voterId(req, res);
    const voted = !!db.prepare('SELECT 1 FROM votes WHERE poll_id = ? AND voter_hash = ?').get(p.id, voterHash(p.id, v));
    let options = [];
    if (open) {
      const rows = db.prepare('SELECT id, storage_key FROM options WHERE poll_id = ? AND storage_key IS NOT NULL').all(p.id);
      // Fisher-Yates shuffle with a CSPRNG: a fresh random order for every viewer.
      for (let i = rows.length - 1; i > 0; i--) {
        const j = crypto.randomInt(i + 1);
        [rows[i], rows[j]] = [rows[j], rows[i]];
      }
      options = await Promise.all(rows.map(async (o, i) => ({
        id: o.id,
        label: `Opening ${String.fromCharCode(65 + i)}`, // creator labels are hidden to avoid bias
        url: await storage.signedUrl(o.storage_key),
      })));
    }
    res.json({ poll: { title: p.title, open, closesAt: p.closes_at, voted }, options, commentMaxLength: cfg.poll.commentMaxLength });
  });

  r.post('/:token/vote', limiters.vote, (req, res) => {
    const p = findPoll(req.params.token);
    if (p.status !== 'open' || p.closes_at <= now()) throw new HttpError(410, 'Voting on this test has closed.');
    const optionId = String(req.body?.optionId ?? '');
    const option = db.prepare('SELECT id FROM options WHERE id = ? AND poll_id = ?').get(optionId, p.id);
    if (!option) throw new HttpError(400, 'Pick one of the openings.');
    const comment = String(req.body?.comment ?? '').replace(/\s+/g, ' ').trim();
    if (comment.length > cfg.poll.commentMaxLength) {
      throw new HttpError(400, `Keep your reason under ${cfg.poll.commentMaxLength} characters.`);
    }
    const hash = voterHash(p.id, voterId(req, res));
    const t = now();
    try {
      db.transaction(() => {
        const voteId = newId();
        db.prepare('INSERT INTO votes (id, poll_id, option_id, voter_hash, created_at) VALUES (?,?,?,?,?)')
          .run(voteId, p.id, option.id, hash, t);
        if (comment) {
          db.prepare('INSERT INTO comments (id, poll_id, vote_id, body, created_at) VALUES (?,?,?,?,?)')
            .run(newId(), p.id, voteId, comment, t);
        }
      })();
    } catch (e) {
      if (String(e.code).startsWith('SQLITE_CONSTRAINT')) throw new HttpError(409, 'You already voted on this test. Thanks!', { code: 'already_voted' });
      throw e;
    }
    res.status(201).json({ ok: true });
  });

  return r;
}

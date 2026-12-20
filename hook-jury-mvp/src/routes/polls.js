// Creator-side poll API. Every handler loads the poll with
// "WHERE id = ? AND user_id = ?" so ownership is enforced on the server.
import express from 'express';
import multer from 'multer';
import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { newId, now } from '../db.js';
import { requireUser } from '../auth.js';
import { planFor, testsUsedThisMonth, usageSummary } from '../plans.js';
import { processUpload } from '../video.js';
import { newStorageKey } from '../storage/index.js';
import { closePoll, deletePoll } from '../lifecycle.js';
import { HttpError } from '../errors.js';

export function pollRoutes({ db, cfg, storage, limiters, log }) {
  const r = express.Router();
  r.use(requireUser);

  const uploadDir = path.join(os.tmpdir(), 'hookjury-uploads');
  const upload = multer({
    dest: uploadDir,
    limits: { fileSize: cfg.video.maxBytes, files: 1, fields: 5, fieldSize: 1024 },
  });

  const getOwned = (req) => {
    const p = db.prepare('SELECT * FROM polls WHERE id = ? AND user_id = ?').get(String(req.params.id), req.user.id);
    if (!p) throw new HttpError(404, 'Test not found.');
    return p;
  };

  const shareUrl = (p) => (p.share_token ? `${cfg.appUrl}/v/${p.share_token}` : null);

  async function serialize(p, { withMedia = false } = {}) {
    const options = db.prepare('SELECT * FROM options WHERE poll_id = ? ORDER BY position').all(p.id);
    const votes = db.prepare('SELECT COUNT(*) AS n FROM votes WHERE poll_id = ?').get(p.id).n;
    return {
      id: p.id,
      title: p.title,
      status: p.status,
      durationDays: p.duration_days,
      notes: p.notes,
      createdAt: p.created_at,
      publishedAt: p.published_at,
      closesAt: p.closes_at,
      closedAt: p.closed_at,
      videosDeletedAt: p.videos_deleted_at,
      resultsExpireAt: p.results_expire_at,
      shareUrl: p.status === 'open' ? shareUrl(p) : null,
      voteCount: votes,
      options: await Promise.all(options.map(async (o) => ({
        id: o.id,
        label: o.label,
        position: o.position,
        hasVideo: !!o.storage_key,
        durationMs: o.duration_ms,
        previewUrl: withMedia && o.storage_key ? await storage.signedUrl(o.storage_key) : null,
      }))),
    };
  }

  const cleanTitle = (t) => String(t ?? '').replace(/\s+/g, ' ').trim().slice(0, cfg.poll.titleMaxLength);
  const cleanLabel = (t) => String(t ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);

  r.get('/', async (req, res) => {
    const polls = db.prepare('SELECT * FROM polls WHERE user_id = ? ORDER BY created_at DESC').all(req.user.id);
    res.json({ polls: await Promise.all(polls.map((p) => serialize(p))), usage: usageSummary(cfg, db, req.user) });
  });

  r.post('/', (req, res) => {
    const title = cleanTitle(req.body?.title);
    if (!title) throw new HttpError(400, 'Give your test a title.');
    const plan = planFor(cfg, req.user);
    const maxDays = Math.min(plan.maxPollDurationDays, cfg.video.maxRetentionDays);
    const durationDays = Math.max(1, Math.min(maxDays, Number.parseInt(req.body?.durationDays, 10) || 3));
    const drafts = db.prepare(`SELECT COUNT(*) AS n FROM polls WHERE user_id = ? AND status = 'draft'`).get(req.user.id).n;
    if (drafts >= cfg.poll.maxUnpublishedDrafts) {
      throw new HttpError(429, 'You have too many unpublished drafts. Publish or delete one first.');
    }
    if (testsUsedThisMonth(db, req.user.id) >= plan.testsPerMonth) {
      throw new HttpError(402, `You've used all ${plan.testsPerMonth} tests on the ${plan.name} plan this month.`, { code: 'plan_limit' });
    }
    const id = newId();
    db.prepare('INSERT INTO polls (id, user_id, title, duration_days, created_at) VALUES (?,?,?,?,?)')
      .run(id, req.user.id, title, durationDays, now());
    res.status(201).json({ poll: { id } });
  });

  r.get('/:id', async (req, res) => {
    res.json({ poll: await serialize(getOwned(req), { withMedia: true }) });
  });

  r.patch('/:id', async (req, res) => {
    const p = getOwned(req);
    if (req.body?.title !== undefined) {
      if (p.status !== 'draft') throw new HttpError(409, 'The title can only change before publishing.');
      const title = cleanTitle(req.body.title);
      if (!title) throw new HttpError(400, 'Give your test a title.');
      db.prepare('UPDATE polls SET title = ? WHERE id = ?').run(title, p.id);
    }
    if (req.body?.notes !== undefined) {
      if (!planFor(cfg, req.user).privateNotes) throw new HttpError(402, 'Private notes are part of the Creator plan.', { code: 'plan_feature' });
      db.prepare('UPDATE polls SET notes = ? WHERE id = ?').run(String(req.body.notes).slice(0, 2000), p.id);
    }
    if (req.body?.options && p.status === 'draft' && Array.isArray(req.body.options)) {
      for (const o of req.body.options) {
        const label = cleanLabel(o?.label);
        if (label) db.prepare('UPDATE options SET label = ? WHERE id = ? AND poll_id = ?').run(label, String(o.id), p.id);
      }
    }
    res.json({ poll: await serialize(getOwned(req), { withMedia: true }) });
  });

  r.post('/:id/options', limiters.upload, upload.single('clip'), async (req, res) => {
    const tmp = req.file?.path;
    try {
      const p = getOwned(req);
      if (p.status !== 'draft') throw new HttpError(409, 'Clips can only be added before publishing.');
      if (req.body?.consent !== 'true') {
        throw new HttpError(400, 'Please confirm you have the right to upload this clip and agree to the privacy terms.');
      }
      if (!req.file) throw new HttpError(400, 'Choose a video file to upload.');
      const count = db.prepare('SELECT COUNT(*) AS n FROM options WHERE poll_id = ?').get(p.id).n;
      if (count >= cfg.poll.maxOptions) throw new HttpError(409, `A test can have at most ${cfg.poll.maxOptions} openings.`);

      const outBase = path.join(uploadDir, `clean-${crypto.randomBytes(8).toString('hex')}`);
      const v = await processUpload(cfg, tmp, outBase);
      try {
        const key = newStorageKey(v.container);
        await storage.put(key, v.outFile, v.mime);
        const id = newId();
        const label = cleanLabel(req.body?.label) || `Opening ${count + 1}`;
        db.prepare(`INSERT INTO options (id, poll_id, position, label, storage_key, mime, size_bytes, duration_ms, created_at)
          VALUES (?,?,?,?,?,?,?,?,?)`).run(id, p.id, count, label, key, v.mime, v.sizeBytes, v.durationMs, now());
      } finally {
        await fs.rm(v.outFile, { force: true });
      }
      res.status(201).json({ poll: await serialize(getOwned(req), { withMedia: true }) });
    } finally {
      if (tmp) await fs.rm(tmp, { force: true }); // never keep the original (unsanitised) upload
    }
  });

  r.delete('/:id/options/:optionId', async (req, res) => {
    const p = getOwned(req);
    if (p.status !== 'draft') throw new HttpError(409, 'Clips can only be removed before publishing. Close or delete the test instead.');
    const o = db.prepare('SELECT * FROM options WHERE id = ? AND poll_id = ?').get(String(req.params.optionId), p.id);
    if (!o) throw new HttpError(404, 'Clip not found.');
    if (o.storage_key) await storage.delete(o.storage_key);
    db.prepare('DELETE FROM options WHERE id = ?').run(o.id);
    const rest = db.prepare('SELECT id FROM options WHERE poll_id = ? ORDER BY position').all(p.id);
    rest.forEach((x, i) => db.prepare('UPDATE options SET position = ? WHERE id = ?').run(i, x.id));
    res.json({ poll: await serialize(getOwned(req), { withMedia: true }) });
  });

  r.post('/:id/publish', async (req, res) => {
    const p = getOwned(req);
    if (p.status !== 'draft') throw new HttpError(409, 'This test is already published.');
    const n = db.prepare('SELECT COUNT(*) AS n FROM options WHERE poll_id = ? AND storage_key IS NOT NULL').get(p.id).n;
    if (n < cfg.poll.minOptions) throw new HttpError(400, `Add at least ${cfg.poll.minOptions} openings before publishing.`);
    const plan = planFor(cfg, req.user);
    const token = crypto.randomBytes(32).toString('base64url'); // 256-bit unguessable link
    const t = now();
    const publish = db.transaction(() => {
      if (testsUsedThisMonth(db, req.user.id, t) >= plan.testsPerMonth) {
        throw new HttpError(402, `You've used all ${plan.testsPerMonth} tests on the ${plan.name} plan this month.`, { code: 'plan_limit' });
      }
      db.prepare(`UPDATE polls SET status = 'open', share_token = ?, published_at = ?, closes_at = ? WHERE id = ?`)
        .run(token, t, t + p.duration_days * 86400_000, p.id);
      db.prepare(`INSERT INTO usage_events (id, user_id, kind, created_at) VALUES (?,?, 'test_published', ?)`)
        .run(newId(), req.user.id, t);
    });
    publish();
    res.json({ poll: await serialize(getOwned(req), { withMedia: true }) });
  });

  r.post('/:id/close', async (req, res) => {
    const p = getOwned(req);
    if (p.status === 'draft') throw new HttpError(409, 'Drafts can be deleted, not closed.');
    if (p.status === 'open') await closePoll(db, storage, cfg, p, log);
    res.json({ poll: await serialize(getOwned(req)) });
  });

  r.delete('/:id', async (req, res) => {
    const p = getOwned(req);
    if (!(await deletePoll(db, storage, p.id, log))) {
      throw new HttpError(502, 'We could not delete the videos right now. Please try again; we will also keep retrying automatically.');
    }
    res.json({ ok: true });
  });

  function results(p) {
    const options = db.prepare(`SELECT o.id, o.label, o.position, COUNT(v.id) AS votes
      FROM options o LEFT JOIN votes v ON v.option_id = o.id WHERE o.poll_id = ? GROUP BY o.id ORDER BY o.position`).all(p.id);
    const comments = db.prepare(`SELECT c.body, c.created_at AS createdAt, v.option_id AS optionId
      FROM comments c JOIN votes v ON v.id = c.vote_id WHERE c.poll_id = ? ORDER BY c.created_at DESC`).all(p.id);
    const total = options.reduce((s, o) => s + o.votes, 0);
    return { total, options, comments };
  }

  r.get('/:id/results', async (req, res) => {
    const p = getOwned(req);
    res.json({ poll: await serialize(p), results: results(p) });
  });

  r.get('/:id/results.csv', (req, res) => {
    const p = getOwned(req);
    if (!planFor(cfg, req.user).csvExport) throw new HttpError(402, 'CSV export is part of the Creator plan.', { code: 'plan_feature' });
    const { options, comments } = results(p);
    const esc = (s) => {
      let v = String(s ?? '');
      if (/^[=+\-@\t\r]/.test(v)) v = `'${v}`; // prevent spreadsheet formula injection
      return `"${v.replace(/"/g, '""')}"`;
    };
    const label = Object.fromEntries(options.map((o) => [o.id, o.label]));
    const lines = ['type,opening,votes,comment,created_at'];
    for (const o of options) lines.push(['total', esc(o.label), o.votes, '', ''].join(','));
    for (const c of comments) lines.push(['comment', esc(label[c.optionId]), '', esc(c.body), new Date(c.createdAt).toISOString()].join(','));
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="hook-jury-results.csv"`);
    res.send(lines.join('\n') + '\n');
  });

  return r;
}

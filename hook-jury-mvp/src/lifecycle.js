// Poll lifecycle and data retention: closing, deleting and the periodic sweep
// that enforces automatic deletion of videos, drafts and expired results.
import { now } from './db.js';
import { planFor } from './plans.js';

const DAY = 86400_000;

export async function deletePollVideos(db, storage, pollId, log = console) {
  const opts = db.prepare('SELECT id, storage_key FROM options WHERE poll_id = ? AND storage_key IS NOT NULL').all(pollId);
  let failed = 0;
  for (const o of opts) {
    try {
      await storage.delete(o.storage_key);
      db.prepare('UPDATE options SET storage_key = NULL WHERE id = ?').run(o.id);
    } catch (e) {
      failed++;
      log.error?.(`[retention] could not delete a clip for poll ${pollId}: ${e.message}`);
    }
  }
  if (!failed) db.prepare('UPDATE polls SET videos_deleted_at = COALESCE(videos_deleted_at, ?) WHERE id = ?').run(now(), pollId);
  return failed === 0;
}

export async function closePoll(db, storage, cfg, poll, log) {
  const owner = db.prepare('SELECT plan FROM users WHERE id = ?').get(poll.user_id);
  const keepDays = planFor(cfg, owner).resultRetentionDaysAfterClose;
  const t = now();
  db.prepare(`UPDATE polls SET status = 'closed', closed_at = COALESCE(closed_at, ?),
    results_expire_at = ? WHERE id = ?`).run(t, keepDays == null ? null : t + keepDays * DAY, poll.id);
  // Raw videos are deleted as soon as voting ends.
  await deletePollVideos(db, storage, poll.id, log);
}

export async function deletePoll(db, storage, pollId, log) {
  const ok = await deletePollVideos(db, storage, pollId, log);
  if (!ok) return false; // keep the row so the sweep retries the storage delete
  db.prepare('DELETE FROM polls WHERE id = ?').run(pollId); // cascades to options, votes, comments
  return true;
}

export async function deleteUserData(db, storage, userId, log) {
  const polls = db.prepare('SELECT id FROM polls WHERE user_id = ?').all(userId);
  for (const p of polls) {
    if (!(await deletePoll(db, storage, p.id, log))) return false;
  }
  db.prepare('DELETE FROM users WHERE id = ?').run(userId); // cascades sessions, usage
  return true;
}

/** One retention pass. Safe to run repeatedly. Returns counts for logging/tests. */
export async function sweep(db, storage, cfg, log = console, t = now()) {
  const stats = { closed: 0, videosDeleted: 0, draftsDeleted: 0, resultsDeleted: 0 };

  // 1. Close polls whose voting window has ended.
  for (const p of db.prepare(`SELECT * FROM polls WHERE status = 'open' AND closes_at <= ?`).all(t)) {
    await closePoll(db, storage, cfg, p, log);
    stats.closed++;
  }

  // 2. Hard cap: no raw video survives longer than VIDEO_MAX_RETENTION_DAYS,
  //    and closed polls never keep videos (retries failed deletes).
  const cap = t - cfg.video.maxRetentionDays * DAY;
  const withVideos = db.prepare(`SELECT DISTINCT p.id FROM polls p JOIN options o ON o.poll_id = p.id
    WHERE o.storage_key IS NOT NULL AND (p.status = 'closed' OR o.created_at <= ?)`).all(cap);
  for (const p of withVideos) {
    if (await deletePollVideos(db, storage, p.id, log)) stats.videosDeleted++;
  }

  // 3. Abandoned drafts.
  const draftCutoff = t - cfg.video.draftRetentionHours * 3600_000;
  for (const p of db.prepare(`SELECT id FROM polls WHERE status = 'draft' AND created_at <= ?`).all(draftCutoff)) {
    if (await deletePoll(db, storage, p.id, log)) stats.draftsDeleted++;
  }

  // 4. Results past their plan's retention window.
  for (const p of db.prepare(`SELECT id FROM polls WHERE results_expire_at IS NOT NULL AND results_expire_at <= ?`).all(t)) {
    if (await deletePoll(db, storage, p.id, log)) stats.resultsDeleted++;
  }

  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(t);
  db.prepare('DELETE FROM stripe_events WHERE received_at <= ?').run(t - 30 * DAY);
  return stats;
}

// When a Creator downgrades, unlimited result history becomes the Free window.
export function applyPlanRetention(db, cfg, userId) {
  const user = db.prepare('SELECT plan FROM users WHERE id = ?').get(userId);
  const keepDays = planFor(cfg, user).resultRetentionDaysAfterClose;
  if (keepDays == null) {
    // Upgraded: results that still exist are kept until the creator deletes them.
    db.prepare(`UPDATE polls SET results_expire_at = NULL WHERE user_id = ? AND status = 'closed'`).run(userId);
    return;
  }
  db.prepare(`UPDATE polls SET results_expire_at = ? WHERE user_id = ? AND status = 'closed' AND results_expire_at IS NULL`)
    .run(now() + keepDays * DAY, userId);
}

export function startSweeper(db, storage, cfg, log = console) {
  const run = () => sweep(db, storage, cfg, log).catch((e) => log.error(`[retention] sweep failed: ${e.message}`));
  run();
  const timer = setInterval(run, cfg.cleanupIntervalMinutes * 60_000);
  timer.unref();
  return () => clearInterval(timer);
}

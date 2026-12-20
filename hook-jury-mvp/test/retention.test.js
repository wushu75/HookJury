import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { makeTestApp, fixtures, signup, publishedPoll, createDraft, uploadClip, storedFiles, H } from './helpers.js';
import { sweep } from '../src/lifecycle.js';

let fx;
before(() => { fx = fixtures(); });
const DAY = 86400_000;

test('closing a poll deletes its videos immediately but keeps results', async () => {
  const { app, cfg } = makeTestApp();
  const owner = await signup(app);
  const { id } = await publishedPoll(owner, fx);
  assert.equal(storedFiles(cfg).length, 2);
  const res = await owner.post(`/api/polls/${id}/close`).set(H);
  assert.equal(res.body.poll.status, 'closed');
  assert.ok(res.body.poll.videosDeletedAt);
  assert.ok(res.body.poll.resultsExpireAt > Date.now() + 29 * DAY); // free plan: 30 days
  assert.equal(storedFiles(cfg).length, 0);
  assert.equal((await owner.get(`/api/polls/${id}/results`)).status, 200);
});

test('the sweep closes expired polls and deletes their videos', async () => {
  const { app, db, cfg, storage, log } = makeTestApp();
  const owner = await signup(app);
  const { id, token } = await publishedPoll(owner, fx);
  db.prepare('UPDATE polls SET closes_at = ? WHERE id = ?').run(Date.now() - 1, id);
  // Even before the sweep runs, voting is refused once the window has passed.
  assert.equal((await request(app).get(`/api/v/${token}`)).body.poll.open, false);
  const stats = await sweep(db, storage, cfg, log);
  assert.equal(stats.closed, 1);
  assert.equal(storedFiles(cfg).length, 0);
  assert.equal(db.prepare('SELECT status FROM polls WHERE id = ?').get(id).status, 'closed');
});

test('no video outlives the maximum retention period', async () => {
  const { app, db, cfg, storage, log } = makeTestApp();
  const owner = await signup(app);
  const { id } = await publishedPoll(owner, fx);
  db.prepare('UPDATE polls SET closes_at = ? WHERE id = ?').run(Date.now() + 30 * DAY, id); // window misconfigured long
  db.prepare('UPDATE options SET created_at = ?').run(Date.now() - (cfg.video.maxRetentionDays * DAY + 1000));
  await sweep(db, storage, cfg, log);
  assert.equal(storedFiles(cfg).length, 0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM options WHERE storage_key IS NOT NULL').get().n, 0);
});

test('abandoned drafts are deleted with their videos', async () => {
  const { app, db, cfg, storage, log } = makeTestApp();
  const owner = await signup(app);
  const id = await createDraft(owner);
  await uploadClip(owner, id, fx.a);
  db.prepare('UPDATE polls SET created_at = ?').run(Date.now() - 25 * 3600_000);
  const stats = await sweep(db, storage, cfg, log);
  assert.equal(stats.draftsDeleted, 1);
  assert.equal(storedFiles(cfg).length, 0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM polls').get().n, 0);
});

test('free-plan results expire; creator results are kept', async () => {
  const { app, db, cfg, storage, log } = makeTestApp();
  const free = await signup(app, 'free-user@example.com');
  const creator = await signup(app, 'creator-user@example.com');
  db.prepare(`UPDATE users SET plan = 'creator' WHERE email = 'creator-user@example.com'`).run();
  const f = await publishedPoll(free, fx);
  const c = await publishedPoll(creator, fx);
  await free.post(`/api/polls/${f.id}/close`).set(H);
  await creator.post(`/api/polls/${c.id}/close`).set(H);
  assert.equal(db.prepare('SELECT results_expire_at r FROM polls WHERE id = ?').get(c.id).r, null);
  const stats = await sweep(db, storage, cfg, log, Date.now() + 31 * DAY);
  assert.equal(stats.resultsDeleted, 1);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM polls WHERE id = ?').get(f.id).n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM polls WHERE id = ?').get(c.id).n, 1);
});

test('deleting a poll removes videos, votes and comments', async () => {
  const { app, db, cfg } = makeTestApp();
  const owner = await signup(app);
  const { id, token, options } = await publishedPoll(owner, fx);
  const voter = request.agent(app);
  await voter.get(`/api/v/${token}`);
  await voter.post(`/api/v/${token}/vote`).set(H).send({ optionId: options[0].id, comment: 'nice' });
  assert.equal((await owner.delete(`/api/polls/${id}`).set(H)).status, 200);
  assert.equal(storedFiles(cfg).length, 0);
  for (const t of ['polls', 'options', 'votes', 'comments']) {
    assert.equal(db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n, 0, t);
  }
  assert.equal((await request(app).get(`/api/v/${token}`)).status, 404);
});

test('deleting an account removes all of its data and cancels billing', async () => {
  const calls = [];
  const fakeStripe = {
    subscriptions: { cancel: async (id) => { calls.push(['cancel', id]); } },
    customers: { del: async (id) => { calls.push(['del', id]); } },
  };
  const { app, db, cfg } = makeTestApp({ stripe: fakeStripe });
  const owner = await signup(app, 'leaver@example.com');
  await publishedPoll(owner, fx);
  db.prepare(`UPDATE users SET plan='creator', stripe_customer_id='cus_1', stripe_subscription_id='sub_1', subscription_status='active'`).run();
  assert.equal((await owner.delete('/api/account').set(H).send({ password: 'wrong-password-x' })).status, 401);
  const res = await owner.delete('/api/account').set(H).send({ password: 'a-long-password-1' });
  assert.equal(res.status, 200);
  assert.deepEqual(calls, [['cancel', 'sub_1'], ['del', 'cus_1']]);
  assert.equal(storedFiles(cfg).length, 0);
  for (const t of ['users', 'sessions', 'polls', 'options', 'usage_events']) {
    assert.equal(db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n, 0, t);
  }
  assert.equal((await owner.get('/api/polls')).status, 401);
});

test('account deletion stops if the subscription cannot be cancelled', async () => {
  const fakeStripe = { subscriptions: { cancel: async () => { throw new Error('network'); } }, customers: { del: async () => {} } };
  const { app, db } = makeTestApp({ stripe: fakeStripe });
  const owner = await signup(app);
  db.prepare(`UPDATE users SET stripe_customer_id='cus_2', stripe_subscription_id='sub_2', subscription_status='active'`).run();
  assert.equal((await owner.delete('/api/account').set(H).send({ password: 'a-long-password-1' })).status, 502);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM users').get().n, 1);
});

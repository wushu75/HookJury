import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { makeTestApp, fixtures, signup, publishedPoll, createDraft, uploadClip, H } from './helpers.js';
import { monthStart } from '../src/plans.js';

let fx;
before(() => { fx = fixtures(); });

const plans = (freeN, creatorN) => ({
  free: { name: 'Free', testsPerMonth: freeN, maxPollDurationDays: 7, resultRetentionDaysAfterClose: 30, csvExport: false, privateNotes: false },
  creator: { name: 'Creator', testsPerMonth: creatorN, maxPollDurationDays: 7, resultRetentionDaysAfterClose: null, csvExport: true, privateNotes: true },
});

test('free plan allows 3 published tests a month by default', async () => {
  const { app, cfg } = makeTestApp();
  assert.equal(cfg.plans.free.testsPerMonth, 3);
  const owner = await signup(app);
  for (let i = 0; i < 3; i++) await publishedPoll(owner, fx, `t${i}`);
  const res = await owner.post('/api/polls').set(H).send({ title: 'fourth' });
  assert.equal(res.status, 402);
  assert.equal(res.body.code, 'plan_limit');
});

test('limit is also enforced at publish time and deleting does not refund', async () => {
  const { app } = makeTestApp({ plans: plans(1, 5) });
  const owner = await signup(app);
  const draft = await createDraft(owner, 'draft made early'); // created while quota remained
  await uploadClip(owner, draft, fx.a);
  await uploadClip(owner, draft, fx.b);
  const first = await publishedPoll(owner, fx, 'first');
  assert.equal((await owner.post(`/api/polls/${draft}/publish`).set(H)).status, 402);
  await owner.delete(`/api/polls/${first.id}`).set(H);
  assert.equal((await owner.post(`/api/polls/${draft}/publish`).set(H)).status, 402);
});

test('plan limits are configurable and the creator plan gets more', async () => {
  const { app, db } = makeTestApp({ plans: plans(1, 2) });
  const owner = await signup(app);
  await publishedPoll(owner, fx, 'a');
  assert.equal((await owner.post('/api/polls').set(H).send({ title: 'b' })).status, 402);
  db.prepare(`UPDATE users SET plan = 'creator'`).run();
  await publishedPoll(owner, fx, 'b');
  assert.equal((await owner.post('/api/polls').set(H).send({ title: 'c' })).status, 402);
});

test("last month's tests don't count against this month", async () => {
  const { app, db } = makeTestApp({ plans: plans(1, 5) });
  const owner = await signup(app);
  await publishedPoll(owner, fx, 'old');
  db.prepare('UPDATE usage_events SET created_at = ?').run(monthStart() - 1000);
  const me = await owner.get('/api/account/me');
  assert.equal(me.body.usage.testsUsedThisMonth, 0);
  await publishedPoll(owner, fx, 'new');
});

test('creator-only features are enforced on the server', async () => {
  const { app, db } = makeTestApp();
  const owner = await signup(app);
  const { id } = await publishedPoll(owner, fx);
  assert.equal((await owner.get(`/api/polls/${id}/results.csv`)).status, 402);
  assert.equal((await owner.patch(`/api/polls/${id}`).set(H).send({ notes: 'hi' })).status, 402);
  db.prepare(`UPDATE users SET plan = 'creator'`).run();
  const csv = await owner.get(`/api/polls/${id}/results.csv`);
  assert.equal(csv.status, 200);
  assert.match(csv.text, /^type,opening,votes/);
});

test('a test needs 2–3 openings', async () => {
  const { app } = makeTestApp();
  const owner = await signup(app);
  const id = await createDraft(owner);
  await uploadClip(owner, id, fx.a);
  assert.equal((await owner.post(`/api/polls/${id}/publish`).set(H)).status, 400);
  await uploadClip(owner, id, fx.b);
  await uploadClip(owner, id, fx.a);
  assert.equal((await uploadClip(owner, id, fx.b)).status, 409);
});

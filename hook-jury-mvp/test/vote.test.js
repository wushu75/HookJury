import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { makeTestApp, fixtures, signup, publishedPoll, H } from './helpers.js';

let fx;
before(() => { fx = fixtures(); });

test('a voter can vote once, with an optional comment', async () => {
  const { app } = makeTestApp();
  const owner = await signup(app);
  const { id, token } = await publishedPoll(owner, fx);
  const voter = request.agent(app);
  const { body } = await voter.get(`/api/v/${token}`);
  assert.equal(body.options.length, 2);
  assert.match(body.options[0].label, /^Opening [AB]$/);
  const choice = body.options[0].id;

  const v1 = await voter.post(`/api/v/${token}/vote`).set(H).send({ optionId: choice, comment: '  Instant curiosity  ' });
  assert.equal(v1.status, 201);
  const again = await voter.post(`/api/v/${token}/vote`).set(H).send({ optionId: body.options[1].id });
  assert.equal(again.status, 409);
  assert.equal((await voter.get(`/api/v/${token}`)).body.poll.voted, true);

  // A different browser (no cookie) can vote.
  const other = request.agent(app);
  await other.get(`/api/v/${token}`);
  assert.equal((await other.post(`/api/v/${token}/vote`).set(H).send({ optionId: body.options[1].id })).status, 201);

  const res = await owner.get(`/api/polls/${id}/results`);
  assert.equal(res.body.results.total, 2);
  assert.deepEqual(res.body.results.options.map((o) => o.votes).sort(), [1, 1]);
  assert.equal(res.body.results.comments.length, 1);
  assert.equal(res.body.results.comments[0].body, 'Instant curiosity');
  assert.ok(!JSON.stringify(res.body).includes('voter_hash'));
});

test('votes are validated', async () => {
  const { app } = makeTestApp();
  const owner = await signup(app);
  const p1 = await publishedPoll(owner, fx, 'one');
  const p2 = await publishedPoll(owner, fx, 'two');
  const voter = request.agent(app);
  await voter.get(`/api/v/${p1.token}`);
  // Option from another poll
  assert.equal((await voter.post(`/api/v/${p1.token}/vote`).set(H).send({ optionId: p2.options[0].id })).status, 400);
  assert.equal((await voter.post(`/api/v/${p1.token}/vote`).set(H).send({})).status, 400);
  assert.equal((await voter.post(`/api/v/${p1.token}/vote`).set(H).send({ optionId: p1.options[0].id, comment: 'x'.repeat(281) })).status, 400);
  assert.equal((await voter.post(`/api/v/${p1.token}/vote`).send({ optionId: p1.options[0].id })).status, 403); // no CSRF header
});

test('closed polls refuse votes and hide videos', async () => {
  const { app } = makeTestApp();
  const owner = await signup(app);
  const { id, token, options } = await publishedPoll(owner, fx);
  await owner.post(`/api/polls/${id}/close`).set(H);
  const v = await request(app).get(`/api/v/${token}`);
  assert.equal(v.body.poll.open, false);
  assert.equal(v.body.options.length, 0);
  assert.equal((await request(app).post(`/api/v/${token}/vote`).set(H).send({ optionId: options[0].id })).status, 410);
});

test('option order is randomised per viewer', async () => {
  const { app } = makeTestApp();
  const owner = await signup(app);
  const { token } = await publishedPoll(owner, fx);
  const firsts = new Set();
  for (let i = 0; i < 30 && firsts.size < 2; i++) {
    firsts.add((await request(app).get(`/api/v/${token}`)).body.options[0].id);
  }
  assert.equal(firsts.size, 2);
});

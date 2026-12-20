import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { makeTestApp, fixtures, signup, createDraft, uploadClip, publishedPoll, H } from './helpers.js';

let fx;
before(() => { fx = fixtures(); });

test('poll endpoints require a logged-in user', async () => {
  const { app } = makeTestApp();
  assert.equal((await request(app).get('/api/polls')).status, 401);
  assert.equal((await request(app).post('/api/polls').set(H).send({ title: 'x' })).status, 401);
  assert.equal((await request(app).get('/api/polls/whatever/results')).status, 401);
});

test("creators cannot see or change another creator's poll", async () => {
  const { app } = makeTestApp();
  const owner = await signup(app);
  const intruder = await signup(app);
  const { id } = await publishedPoll(owner, fx);

  for (const [method, url] of [
    ['get', `/api/polls/${id}`],
    ['get', `/api/polls/${id}/results`],
    ['get', `/api/polls/${id}/results.csv`],
    ['patch', `/api/polls/${id}`],
    ['post', `/api/polls/${id}/publish`],
    ['post', `/api/polls/${id}/close`],
    ['delete', `/api/polls/${id}`],
  ]) {
    const res = await intruder[method](url).set(H).send({ title: 'hijack' });
    assert.equal(res.status, 404, `${method.toUpperCase()} ${url} should be 404 for a non-owner`);
  }
  const up = await uploadClip(intruder, id, fx.a);
  assert.equal(up.status, 404);
  const list = await intruder.get('/api/polls');
  assert.equal(list.body.polls.length, 0);
  // Owner still has it, untouched.
  const mine = await owner.get(`/api/polls/${id}`);
  assert.equal(mine.status, 200);
  assert.equal(mine.body.poll.status, 'open');
});

test('the share link gives voting access only, not results', async () => {
  const { app } = makeTestApp();
  const owner = await signup(app);
  const { id, token } = await publishedPoll(owner, fx);
  const voter = request.agent(app);
  const v = await voter.get(`/api/v/${token}`);
  assert.equal(v.status, 200);
  assert.equal(v.body.poll.voted, false);
  assert.ok(!('voteCount' in v.body.poll));
  assert.ok(v.body.options.every((o) => !('votes' in o)));
  assert.equal((await voter.get(`/api/polls/${id}/results`)).status, 401);
  assert.equal((await voter.get('/api/v/not-a-real-token')).status, 404);
  assert.equal((await voter.get(`/api/v/${'A'.repeat(43)}`)).status, 404);
});

test('drafts are not reachable by voters', async () => {
  const { app, db } = makeTestApp();
  const owner = await signup(app);
  const id = await createDraft(owner);
  db.prepare('UPDATE polls SET share_token = ? WHERE id = ?').run('B'.repeat(43), id);
  assert.equal((await request(app).get(`/api/v/${'B'.repeat(43)}`)).status, 404);
});

test('state-changing API calls without the CSRF header are refused', async () => {
  const { app } = makeTestApp();
  const owner = await signup(app);
  const res = await owner.post('/api/polls').send({ title: 'no header' });
  assert.equal(res.status, 403);
});

test('media links are signed and expire', async () => {
  const { app, storage } = makeTestApp();
  const owner = await signup(app);
  const { token } = await publishedPoll(owner, fx);
  const v = await request(app).get(`/api/v/${token}`);
  const url = v.body.options[0].url;
  const ok = await request(app).get(url);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers['cache-control'], 'no-store');
  assert.equal((await request(app).get(url.replace(/s=[^&]+/, 's=forged'))).status, 403);
  const key = url.split('?')[0].replace('/media/', '');
  const past = Math.floor(Date.now() / 1000) - 10;
  assert.equal(storage.verify(key, past, 'x'), false);
  assert.equal((await request(app).get(`/media/${key}`)).status, 403);
});

test('uploads are validated and stripped of location metadata', async () => {
  const { app, cfg, storage } = makeTestApp();
  const owner = await signup(app);
  const id = await createDraft(owner);
  const noConsent = await owner.post(`/api/polls/${id}/options`).set(H).attach('clip', fx.a);
  assert.equal(noConsent.status, 400);
  assert.equal((await uploadClip(owner, id, fx.notVideo)).status, 415);
  assert.equal((await uploadClip(owner, id, fx.long)).status, 400);
  const ok = await uploadClip(owner, id, fx.a);
  assert.equal(ok.status, 201);

  const { execFileSync } = await import('node:child_process');
  const { storedFiles } = await import('./helpers.js');
  const [file] = storedFiles(cfg);
  const plain = `${cfg.storage.localDir}/decrypted-check.mp4`;
  await storage.readToFile(`clips/${file}`, plain);
  const tags = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format_tags', '-of', 'json', plain])
    .toString()).format.tags || {};
  assert.equal(tags.location, undefined);
  assert.equal(tags.title, undefined);
});

test('upload size limit is enforced', async () => {
  const { app } = makeTestApp({ env: { MAX_UPLOAD_MB: '0' } });
  const owner = await signup(app);
  const id = await createDraft(owner);
  assert.equal((await uploadClip(owner, id, fx.a)).status, 413);
});

test('clips are encrypted at rest and served with byte ranges', async () => {
  const fs = await import('node:fs');
  const { app, cfg, storage } = makeTestApp();
  const owner = await signup(app);
  const { token } = await publishedPoll(owner, fx);
  const { storedFiles } = await import('./helpers.js');
  const file = storedFiles(cfg)[0];
  const raw = fs.readFileSync(`${cfg.storage.localDir}/clips/${file}`);
  assert.ok(!raw.includes(Buffer.from('ftyp')), 'stored bytes must not contain plaintext MP4 boxes');

  const v = await request(app).get(`/api/v/${token}`);
  const url = v.body.options.find((o) => true).url;
  const full = await request(app).get(url).buffer(true).parse((res, cb) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); });
  assert.equal(full.status, 200);
  assert.equal(full.body.toString('latin1', 4, 8), 'ftyp');
  assert.equal(Number(full.headers['content-length']), full.body.length);
  const part = await request(app).get(url).set('Range', 'bytes=37-1000').buffer(true).parse((res, cb) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); });
  assert.equal(part.status, 206);
  assert.equal(part.headers['content-range'], `bytes 37-1000/${full.body.length}`);
  assert.ok(part.body.equals(full.body.subarray(37, 1001)));
  const tail = await request(app).get(url).set('Range', 'bytes=-50').buffer(true).parse((res, cb) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); });
  assert.ok(tail.body.equals(full.body.subarray(full.body.length - 50)));
  assert.equal((await request(app).get(url).set('Range', 'bytes=999999999-')).status, 416);
  assert.ok(storage);
});

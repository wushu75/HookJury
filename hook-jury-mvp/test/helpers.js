import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import Stripe from 'stripe';
import request from 'supertest';
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db.js';
import { createStorage } from '../src/storage/index.js';
import { createApp } from '../src/app.js';

export const WEBHOOK_SECRET = 'whsec_test_secret';
const FIXTURES = path.join(os.tmpdir(), 'hookjury-test-fixtures');

// Tiny generated clips (no binary fixtures in git). One carries GPS metadata.
export function fixtures() {
  fs.mkdirSync(FIXTURES, { recursive: true });
  const make = (name, args) => {
    const out = path.join(FIXTURES, name);
    if (!fs.existsSync(out)) execFileSync('ffmpeg', ['-v', 'error', '-y', ...args, out]);
    return out;
  };
  return {
    a: make('a.mp4', ['-f', 'lavfi', '-i', 'testsrc=size=160x284:rate=15:duration=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      '-metadata', 'location=+48.8584+002.2945/', '-metadata', 'title=private']),
    b: make('b.mp4', ['-f', 'lavfi', '-i', 'testsrc2=size=160x284:rate=15:duration=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p']),
    long: make('long.mp4', ['-f', 'lavfi', '-i', 'testsrc=size=64x64:rate=5:duration=45', '-c:v', 'libx264', '-pix_fmt', 'yuv420p']),
    notVideo: (() => { const f = path.join(FIXTURES, 'fake.mp4'); fs.writeFileSync(f, 'this is not a video at all'); return f; })(),
  };
}

export function makeTestApp({ env = {}, plans, stripe, overrides = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hookjury-test-'));
  const cfg = loadConfig({
    APP_SECRET: 'test-secret-test-secret-test-secret-123',
    LOCAL_STORAGE_DIR: path.join(dir, 'storage'),
    STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
    APP_URL: 'http://localhost:3000',
    ...env,
  }, overrides);
  if (plans) cfg.plans = plans;
  const db = openDb(':memory:');
  const storage = createStorage(cfg);
  const silent = { error() {}, warn() {}, log() {} };
  const stripeClient = stripe === undefined ? new Stripe('sk_test_dummy_for_tests') : stripe;
  const app = createApp({ db, cfg, storage, stripe: stripeClient, log: silent, rateLimits: false });
  return { app, db, cfg, storage, dir, stripe: stripeClient, log: silent };
}

let n = 0;
export async function signup(app, email = `user${++n}@example.com`) {
  const agent = request.agent(app);
  const res = await agent.post('/api/account/signup').set('X-HookJury', '1')
    .send({ email, password: 'a-long-password-1', acceptPrivacy: true });
  if (res.status !== 201) throw new Error(`signup failed: ${res.status} ${JSON.stringify(res.body)}`);
  return agent;
}

export const H = { 'X-HookJury': '1' };

export async function createDraft(agent, title = 'My hook test') {
  const res = await agent.post('/api/polls').set(H).send({ title, durationDays: 3 });
  if (res.status !== 201) throw Object.assign(new Error(`create failed ${res.status}`), { res });
  return res.body.poll.id;
}

export async function uploadClip(agent, pollId, file) {
  return agent.post(`/api/polls/${pollId}/options`).set(H).field('consent', 'true').attach('clip', file);
}

/** Creates, uploads two clips and publishes. Returns { id, token, options }. */
export async function publishedPoll(agent, fx, title) {
  const id = await createDraft(agent, title);
  for (const f of [fx.a, fx.b]) {
    const r = await uploadClip(agent, id, f);
    if (r.status !== 201) throw new Error(`upload failed ${r.status} ${JSON.stringify(r.body)}`);
  }
  const pub = await agent.post(`/api/polls/${id}/publish`).set(H);
  if (pub.status !== 200) throw Object.assign(new Error(`publish failed ${pub.status} ${JSON.stringify(pub.body)}`), { res: pub });
  return { id, token: pub.body.poll.shareUrl.split('/v/')[1], options: pub.body.poll.options };
}

export function storedFiles(cfg) {
  const d = path.join(cfg.storage.localDir, 'clips');
  return fs.existsSync(d) ? fs.readdirSync(d) : [];
}

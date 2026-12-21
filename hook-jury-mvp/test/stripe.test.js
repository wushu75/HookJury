import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import Stripe from 'stripe';
import { makeTestApp, signup, H, WEBHOOK_SECRET } from './helpers.js';

const stripe = new Stripe('sk_test_dummy_for_tests');

function signed(event, secret = WEBHOOK_SECRET) {
  const payload = JSON.stringify(event);
  return { payload, header: stripe.webhooks.generateTestHeaderString({ payload, secret }) };
}
const post = (app, { payload, header }) => request(app).post('/api/stripe/webhook')
  .set('Content-Type', 'application/json').set('Stripe-Signature', header).send(payload);

let seq = 0;
const evt = (type, object, extra = {}) => ({ id: `evt_${++seq}`, object: 'event', type, livemode: false, data: { object }, ...extra });
const userId = (db) => db.prepare('SELECT id FROM users').get().id;
const user = (db) => db.prepare('SELECT * FROM users').get();

test('webhooks with a missing or invalid signature are rejected', async () => {
  const { app, db } = makeTestApp();
  await signup(app);
  const e = evt('customer.subscription.updated', { id: 'sub_x', customer: 'cus_x', status: 'active', metadata: { userId: userId(db) } });
  const noSig = await request(app).post('/api/stripe/webhook').set('Content-Type', 'application/json').send(JSON.stringify(e));
  assert.equal(noSig.status, 400);
  assert.equal((await post(app, signed(e, 'whsec_wrong'))).status, 400);
  // Tampered body with a signature for the original body
  const s = signed(e);
  const tampered = await post(app, { payload: s.payload.replace('active', 'trialing'), header: s.header });
  assert.equal(tampered.status, 400);
  assert.equal(user(db).plan, 'free');
});

test('a verified checkout + subscription upgrades the user, and is idempotent', async () => {
  const { app, db } = makeTestApp();
  await signup(app);
  const id = userId(db);
  const checkout = evt('checkout.session.completed', {
    id: 'cs_1', mode: 'subscription', customer: 'cus_1', subscription: 'sub_1', client_reference_id: id, payment_status: 'paid', metadata: { userId: id },
  });
  const s = signed(checkout);
  assert.equal((await post(app, s)).status, 200);
  assert.equal(user(db).plan, 'creator');
  assert.equal(user(db).stripe_customer_id, 'cus_1');
  const dup = await post(app, s);
  assert.equal(dup.body.duplicate, true);

  const del = evt('customer.subscription.deleted', { id: 'sub_1', customer: 'cus_1', status: 'canceled', metadata: { userId: id } });
  assert.equal((await post(app, signed(del))).status, 200);
  assert.equal(user(db).plan, 'free');
  assert.equal(user(db).subscription_status, 'canceled');
});

test('subscription status drives the plan', async () => {
  const { app, db } = makeTestApp();
  await signup(app);
  const id = userId(db);
  await post(app, signed(evt('customer.subscription.created', { id: 'sub_9', customer: 'cus_9', status: 'active', metadata: { userId: id } })));
  assert.equal(user(db).plan, 'creator');
  await post(app, signed(evt('customer.subscription.updated', { id: 'sub_9', customer: 'cus_9', status: 'unpaid', metadata: {} })));
  assert.equal(user(db).plan, 'free');
});

test('metadata cannot attach a subscription to a user already linked to another customer', async () => {
  const { app, db } = makeTestApp();
  await signup(app);
  db.prepare(`UPDATE users SET stripe_customer_id = 'cus_real'`).run();
  await post(app, signed(evt('customer.subscription.created', { id: 'sub_evil', customer: 'cus_other', status: 'active', metadata: { userId: userId(db) } })));
  assert.equal(user(db).plan, 'free');
});

test('live-mode events are refused while in test mode', async () => {
  const { app, db } = makeTestApp();
  await signup(app);
  const e = evt('customer.subscription.created', { id: 'sub_l', customer: 'cus_l', status: 'active', metadata: { userId: userId(db) } }, { livemode: true });
  assert.equal((await post(app, signed(e))).status, 400);
  assert.equal(user(db).plan, 'free');
});

test('live Stripe keys are refused unless explicitly allowed', async () => {
  assert.throws(() => makeTestApp({ env: { STRIPE_SECRET_KEY: 'sk_live_abc' } }), /STRIPE_ALLOW_LIVE/);
});

function fakeStripe(price) {
  const calls = { sessions: [] };
  return {
    calls,
    webhooks: stripe.webhooks,
    prices: { retrieve: async (id) => ({ id, ...price }) },
    checkout: { sessions: { create: async (params) => { calls.sessions.push(params); return { url: 'https://checkout.stripe.com/test' }; } } },
    billingPortal: { sessions: { create: async () => ({ url: 'https://billing.stripe.com/test' }) } },
  };
}

const REGIONAL = { PRICING_CONFIG_PATH: fileURLToPath(new URL('./fixtures/pricing-regional.json', import.meta.url)) };

test('the default config charges one worldwide price of USD 7.99', async () => {
  const { app } = makeTestApp({ env: { COUNTRY_HEADER: 'cf-ipcountry', STRIPE_PRICE_CREATOR_FALLBACK: 'price_usd' } });
  for (const country of ['GB', 'US', 'IN', 'NG']) {
    const res = await request(app).get('/api/billing/price').set('CF-IPCountry', country);
    assert.equal(res.body.price.currency, 'USD');
    assert.equal(res.body.price.unitAmount, 799);
    assert.equal(res.body.price.display, '$7.99');
  }
});

test('checkout uses the server-chosen regional price, never client input', async () => {
  const fs = fakeStripe({ active: true, currency: 'gbp', unit_amount: 599, recurring: { interval: 'month' } });
  const { app } = makeTestApp({
    stripe: fs,
    env: { ...REGIONAL, COUNTRY_HEADER: 'cf-ipcountry', STRIPE_PRICE_CREATOR_GB: 'price_gb_test', STRIPE_PRICE_CREATOR_FALLBACK: 'price_usd_test' },
  });
  const price = await request(app).get('/api/billing/price').set('CF-IPCountry', 'GB');
  assert.equal(price.body.price.currency, 'GBP');
  assert.equal(price.body.price.display, '£5.99');
  assert.ok(!('priceId' in price.body.price));

  const agent = await signup(app);
  const res = await agent.post('/api/billing/checkout').set(H).set('CF-IPCountry', 'GB')
    .send({ priceId: 'price_attacker', plan: 'creator', country: 'IN', unitAmount: 1, expectedRegionId: 'GB' });
  assert.equal(res.status, 200);
  assert.equal(fs.calls.sessions[0].line_items[0].price, 'price_gb_test');
  assert.equal(fs.calls.sessions[0].mode, 'subscription');

  const changed = await agent.post('/api/billing/checkout').set(H).set('CF-IPCountry', 'GB').send({ expectedRegionId: 'US' });
  assert.equal(changed.status, 409);
});

test('checkout refuses when the Stripe price does not match the displayed price', async () => {
  const fs = fakeStripe({ active: true, currency: 'usd', unit_amount: 999, recurring: { interval: 'month' } });
  const { app } = makeTestApp({ stripe: fs, env: { STRIPE_PRICE_CREATOR_FALLBACK: 'price_usd_test' } });
  const agent = await signup(app);
  const res = await agent.post('/api/billing/checkout').set(H).send({});
  assert.equal(res.status, 503);
  assert.equal(fs.calls.sessions.length, 0);
});

test('regions without a configured price fall back to the default price', async () => {
  const { app } = makeTestApp({ env: { ...REGIONAL, COUNTRY_HEADER: 'cf-ipcountry', STRIPE_PRICE_CREATOR_FALLBACK: 'price_usd' } });
  const res = await request(app).get('/api/billing/price').set('CF-IPCountry', 'NG');
  assert.equal(res.body.price.isFallback, true);
  assert.equal(res.body.price.currency, 'USD');
  assert.equal(res.body.price.unitAmount, 799);
});

test('the country header is ignored unless configured as trusted', async () => {
  const { app } = makeTestApp({ env: { ...REGIONAL, STRIPE_PRICE_CREATOR_IN: 'price_in', STRIPE_PRICE_CREATOR_FALLBACK: 'price_usd' } });
  const res = await request(app).get('/api/billing/price').set('CF-IPCountry', 'IN');
  assert.equal(res.body.price.currency, 'USD');
});

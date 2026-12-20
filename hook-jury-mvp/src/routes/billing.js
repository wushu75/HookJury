// Stripe billing: server-side Checkout, Customer Portal and verified webhooks.
// The client never sends a price, plan or country: the server decides all three.
import express from 'express';
import { now } from '../db.js';
import { requireUser } from '../auth.js';
import { priceForRequest, publicPrice } from '../pricing.js';
import { applyPlanRetention } from '../lifecycle.js';
import { HttpError } from '../errors.js';

const PAID_STATUSES = new Set(['active', 'trialing', 'past_due']);

export function billingRoutes({ db, cfg, stripe, log }) {
  const r = express.Router();

  r.get('/price', (req, res) => {
    const plans = Object.fromEntries(['free', 'creator'].map((k) => [k, {
      name: cfg.plans[k].name,
      testsPerMonth: cfg.plans[k].testsPerMonth,
      resultRetentionDaysAfterClose: cfg.plans[k].resultRetentionDaysAfterClose,
    }]));
    res.json({ price: publicPrice(priceForRequest(cfg, req)), plans, billingEnabled: !!stripe });
  });

  r.post('/checkout', requireUser, async (req, res) => {
    if (!stripe) throw new HttpError(503, 'Billing is not set up on this server yet.');
    const price = priceForRequest(cfg, req);
    if (!price.priceId) throw new HttpError(503, 'The Creator plan is not available for purchase yet.');
    // The client echoes the region it displayed so we never charge a price the
    // creator did not see (e.g. if config changed). It cannot choose the price.
    if (req.body?.expectedRegionId && req.body.expectedRegionId !== price.regionId) {
      throw new HttpError(409, 'Prices were updated. Please review the new price and try again.', { code: 'price_changed' });
    }
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    if (u.plan === 'creator' && PAID_STATUSES.has(u.subscription_status)) {
      throw new HttpError(409, 'You already have the Creator plan. Manage it from the billing portal.');
    }

    const sp = await stripe.prices.retrieve(price.priceId);
    if (!sp?.active || sp.currency !== price.currency.toLowerCase() || sp.unit_amount !== price.unitAmount
        || sp.recurring?.interval !== cfg.pricing.interval) {
      log.error(`[billing] Stripe Price for region ${price.regionId} does not match config/pricing.json (currency, amount, interval or active).`);
      throw new HttpError(503, 'The Creator plan is temporarily unavailable. Please try again later.');
    }

    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      line_items: [{ price: price.priceId, quantity: 1 }],
      ...(u.stripe_customer_id ? { customer: u.stripe_customer_id } : { customer_email: u.email }),
      client_reference_id: u.id,
      metadata: { userId: u.id, regionId: price.regionId },
      subscription_data: { metadata: { userId: u.id, regionId: price.regionId } },
      success_url: `${cfg.appUrl}/app#/account?checkout=success`,
      cancel_url: `${cfg.appUrl}/app#/account?checkout=cancelled`,
    });
    res.json({ url: session.url });
  });

  r.post('/portal', requireUser, async (req, res) => {
    if (!stripe) throw new HttpError(503, 'Billing is not set up on this server yet.');
    const u = db.prepare('SELECT stripe_customer_id FROM users WHERE id = ?').get(req.user.id);
    if (!u.stripe_customer_id) throw new HttpError(400, 'You do not have a billing account yet.');
    const session = await stripe.billingPortal.sessions.create({
      customer: u.stripe_customer_id,
      return_url: `${cfg.appUrl}/app#/account`,
    });
    res.json({ url: session.url });
  });

  return r;
}

// Finds our user for a Stripe object: by customer id first, then by the
// userId we put in metadata (only if that user isn't linked to another customer).
function findUser(db, customerId, userId) {
  if (customerId) {
    const u = db.prepare('SELECT * FROM users WHERE stripe_customer_id = ?').get(customerId);
    if (u) return u;
  }
  if (userId) {
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (u && (!u.stripe_customer_id || u.stripe_customer_id === customerId)) return u;
  }
  return null;
}

export function handleStripeEvent(db, cfg, event, log = console) {
  const obj = event.data?.object || {};
  switch (event.type) {
    case 'checkout.session.completed': {
      if (obj.mode !== 'subscription') return;
      const u = findUser(db, obj.customer, obj.client_reference_id || obj.metadata?.userId);
      if (!u) { log.warn?.('[stripe] checkout.session.completed for unknown user'); return; }
      const paid = obj.payment_status === 'paid' || obj.payment_status === 'no_payment_required';
      db.prepare(`UPDATE users SET stripe_customer_id = ?, stripe_subscription_id = ?,
        plan = CASE WHEN ? THEN 'creator' ELSE plan END,
        subscription_status = CASE WHEN ? THEN COALESCE(subscription_status, 'active') ELSE subscription_status END
        WHERE id = ?`).run(obj.customer, obj.subscription, paid ? 1 : 0, paid ? 1 : 0, u.id);
      applyPlanRetention(db, cfg, u.id);
      return;
    }
    case 'customer.subscription.created':
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted': {
      const u = findUser(db, obj.customer, obj.metadata?.userId);
      if (!u) { log.warn?.(`[stripe] ${event.type} for unknown customer`); return; }
      // Ignore events about an older subscription once a newer one is linked.
      if (u.stripe_subscription_id && u.stripe_subscription_id !== obj.id && event.type !== 'customer.subscription.created') return;
      const status = event.type === 'customer.subscription.deleted' ? 'canceled' : obj.status;
      const plan = PAID_STATUSES.has(status) ? 'creator' : 'free';
      db.prepare(`UPDATE users SET stripe_customer_id = ?, stripe_subscription_id = ?, subscription_status = ?, plan = ? WHERE id = ?`)
        .run(obj.customer, obj.id, status, plan, u.id);
      applyPlanRetention(db, cfg, u.id);
      return;
    }
    default:
      // Unhandled event types are acknowledged and ignored.
  }
}

export function stripeWebhook({ db, cfg, stripe, log }) {
  const r = express.Router();
  r.post('/', express.raw({ type: 'application/json', limit: '1mb' }), (req, res) => {
    if (!stripe || !cfg.stripe.webhookSecret) return res.status(503).json({ error: 'Webhooks not configured.' });
    let event;
    try {
      event = stripe.webhooks.constructEvent(req.body, req.get('stripe-signature') || '', cfg.stripe.webhookSecret);
    } catch {
      return res.status(400).json({ error: 'Invalid signature.' });
    }
    if (event.livemode && process.env.STRIPE_ALLOW_LIVE !== 'true') {
      return res.status(400).json({ error: 'Live-mode events are not accepted.' });
    }
    const fresh = db.prepare('INSERT OR IGNORE INTO stripe_events (id, type, received_at) VALUES (?,?,?)')
      .run(event.id, event.type, now()).changes === 1;
    if (!fresh) return res.json({ received: true, duplicate: true });
    try {
      handleStripeEvent(db, cfg, event, log);
    } catch (e) {
      db.prepare('DELETE FROM stripe_events WHERE id = ?').run(event.id); // let Stripe retry
      log.error(`[stripe] failed to handle ${event.type}: ${e.message}`);
      return res.status(500).json({ error: 'Webhook handling failed.' });
    }
    res.json({ received: true });
  });
  return r;
}

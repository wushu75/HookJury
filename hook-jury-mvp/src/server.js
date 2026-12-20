import Stripe from 'stripe';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { createStorage } from './storage/index.js';
import { createApp } from './app.js';
import { startSweeper } from './lifecycle.js';

const cfg = loadConfig();
const db = openDb(cfg.databasePath);
const storage = createStorage(cfg);
const stripe = cfg.stripe.secretKey ? new Stripe(cfg.stripe.secretKey) : null;
if (!stripe) console.warn('[billing] STRIPE_SECRET_KEY not set: billing is disabled (free plan only).');

const app = createApp({ db, cfg, storage, stripe });
startSweeper(db, storage, cfg);
const server = app.listen(cfg.port, () => console.log(`Hook Jury listening on ${cfg.appUrl} (port ${cfg.port})`));

const shutdown = () => server.close(() => { db.close(); process.exit(0); });
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

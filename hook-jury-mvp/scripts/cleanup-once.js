// Runs one retention sweep and exits (for cron jobs / scheduled tasks).
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db.js';
import { createStorage } from '../src/storage/index.js';
import { sweep } from '../src/lifecycle.js';

const cfg = loadConfig();
const db = openDb(cfg.databasePath);
const stats = await sweep(db, createStorage(cfg), cfg);
console.log('[retention]', JSON.stringify(stats));
db.close();

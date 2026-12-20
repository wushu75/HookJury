// Central configuration. Everything comes from environment variables or the
// JSON files in /config, so prices and limits can change without code edits.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function int(value, fallback) {
  const n = Number.parseInt(value ?? '', 10);
  return Number.isFinite(n) ? n : fallback;
}

export function loadConfig(env = process.env, overrides = {}) {
  const isProd = env.NODE_ENV === 'production';
  const appSecret = env.APP_SECRET || (isProd ? null : 'dev-only-insecure-secret-change-me');
  if (!appSecret || appSecret.length < 32 && isProd) {
    throw new Error('APP_SECRET must be set to a random string of at least 32 characters in production.');
  }

  const plans = readJson(env.PLANS_CONFIG_PATH || path.join(ROOT, 'config/plans.json'));
  const pricing = readJson(env.PRICING_CONFIG_PATH || path.join(ROOT, 'config/pricing.json'));

  const stripeKey = env.STRIPE_SECRET_KEY || '';
  if (stripeKey.startsWith('sk_live_') && env.STRIPE_ALLOW_LIVE !== 'true') {
    throw new Error('A live Stripe key was provided but STRIPE_ALLOW_LIVE is not "true". Hook Jury starts in Stripe test mode only.');
  }

  const cfg = {
    root: ROOT,
    isProd,
    port: int(env.PORT, 3000),
    appUrl: (env.APP_URL || env.RENDER_EXTERNAL_URL || 'http://localhost:3000').replace(/\/$/, ''),
    // Shows a 'test version' banner on every page (for trial deployments).
    testMode: env.TEST_MODE === 'true',
    // Public production origin used for canonical/og URLs and the sitemap.
    siteUrl: (env.SITE_URL || '').replace(/\/$/, ''),
    // Search engines may index public pages only when this is "true" and TEST_MODE is off.
    allowIndexing: env.ALLOW_INDEXING === 'true',
    appSecret,
    trustProxy: env.TRUST_PROXY ? (env.TRUST_PROXY === 'true' ? true : env.TRUST_PROXY) : false,
    databasePath: env.DATABASE_PATH || path.join(ROOT, 'data/hookjury.sqlite'),

    storage: {
      driver: env.STORAGE_DRIVER || 'local',
      localDir: env.LOCAL_STORAGE_DIR || path.join(ROOT, 'data/storage'),
      encryptionKey: env.STORAGE_ENCRYPTION_KEY || '',
      s3: {
        bucket: env.S3_BUCKET,
        region: env.S3_REGION || 'auto',
        endpoint: env.S3_ENDPOINT || undefined,
        accessKeyId: env.S3_ACCESS_KEY_ID,
        secretAccessKey: env.S3_SECRET_ACCESS_KEY,
        forcePathStyle: env.S3_FORCE_PATH_STYLE === 'true',
      },
      // Origin that serves signed media URLs (added to the CSP media-src).
      mediaOrigin: env.MEDIA_ORIGIN || '',
      signedUrlTtlSeconds: int(env.SIGNED_URL_TTL_SECONDS, 600),
    },

    video: {
      maxBytes: int(env.MAX_UPLOAD_MB, 60) * 1024 * 1024,
      maxDurationSeconds: int(env.MAX_CLIP_SECONDS, 30),
      ffmpegPath: env.FFMPEG_PATH || 'ffmpeg',
      ffprobePath: env.FFPROBE_PATH || 'ffprobe',
      // Hard cap on how long any raw video can exist, even if a poll stays open.
      maxRetentionDays: int(env.VIDEO_MAX_RETENTION_DAYS, 7),
      // Unpublished drafts (and their clips) are deleted after this many hours.
      draftRetentionHours: int(env.DRAFT_RETENTION_HOURS, 24),
    },

    poll: {
      minOptions: 2,
      maxOptions: 3,
      maxUnpublishedDrafts: int(env.MAX_UNPUBLISHED_DRAFTS, 5),
      commentMaxLength: 280,
      titleMaxLength: 80,
    },

    sessionDays: int(env.SESSION_DAYS, 30),
    cleanupIntervalMinutes: int(env.CLEANUP_INTERVAL_MINUTES, 5),

    plans,
    pricing,
    // Header set by your hosting edge (e.g. "cf-ipcountry" on Cloudflare,
    // "x-vercel-ip-country" on Vercel). Only set this if your proxy overwrites
    // it for every request; otherwise clients could spoof it.
    countryHeader: (env.COUNTRY_HEADER || '').toLowerCase(),
    // Country used when no trusted header is available (useful in dev).
    defaultCountry: (env.DEFAULT_COUNTRY || '').toUpperCase(),

    stripe: {
      secretKey: stripeKey,
      webhookSecret: env.STRIPE_WEBHOOK_SECRET || '',
      priceIds: Object.fromEntries(
        [...pricing.regions, pricing.fallback].map((r) => [r.id, env[r.priceIdEnv] || ''])
      ),
    },
    ...overrides,
  };
  return cfg;
}

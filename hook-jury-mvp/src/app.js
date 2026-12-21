import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import path from 'node:path';
import { rateLimit, ipKeyGenerator } from 'express-rate-limit';
import { loadUser } from './auth.js';
import { errorHandler, HttpError } from './errors.js';
import { pollRoutes } from './routes/polls.js';
import { voteRoutes } from './routes/vote.js';
import { accountRoutes } from './routes/account.js';
import { billingRoutes, stripeWebhook } from './routes/billing.js';
import { serveLocal } from './storage/local.js';
import compression from 'compression';
import { seoSettings, renderPublicPages, robotsTxt, sitemapXml } from './seo.js';

/**
 * Builds the Express app. Dependencies are injected so tests can use an
 * in-memory database, a temp storage folder and a fake Stripe client.
 */
export function createApp({ db, cfg, storage, stripe = null, log = console, rateLimits = true }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', cfg.trustProxy);

  const https = cfg.appUrl.startsWith('https://');
  const mediaSrc = ["'self'", 'blob:'];
  if (cfg.storage.mediaOrigin) mediaSrc.push(cfg.storage.mediaOrigin);
  app.use(helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        styleSrcAttr: ["'unsafe-inline'"], // style="" attributes only; no inline <style> or scripts
        imgSrc: ["'self'", 'data:'],
        mediaSrc,
        connectSrc: ["'self'"],
        fontSrc: ["'self'"],
        manifestSrc: ["'self'"],
        workerSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        ...(https ? { upgradeInsecureRequests: [] } : {}),
      },
    },
    // Share links are secrets: never leak them through the Referer header.
    referrerPolicy: { policy: 'no-referrer' },
    strictTransportSecurity: https ? { maxAge: 31536000, includeSubDomains: true } : false,
  }));
  // Gzip text responses (HTML, CSS, JS, JSON). Video isn't compressible and is skipped.
  app.use(compression());

  // Keep non-production deployments out of search results entirely.
  const { indexable } = seoSettings(cfg);
  if (!indexable) {
    app.use((_req, res, next) => { res.set('X-Robots-Tag', 'noindex, nofollow'); next(); });
  }

  app.use((req, res, next) => {
    res.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), interest-cohort=()');
    next();
  });

  const limiter = (windowMin, limit, message, keyByUser = false) => (rateLimits
    ? rateLimit({
      windowMs: windowMin * 60_000, limit, standardHeaders: 'draft-8', legacyHeaders: false,
      message: { error: message },
      keyGenerator: keyByUser ? (req) => req.user?.id || ipKeyGenerator(req.ip) : (req) => ipKeyGenerator(req.ip),
    })
    : (_req, _res, next) => next());
  const limiters = {
    api: limiter(15, 600, 'Too many requests. Please slow down.'),
    auth: limiter(15, 20, 'Too many attempts. Please wait a few minutes and try again.'),
    upload: limiter(60, 30, 'Upload limit reached. Please try again in an hour.', true),
    vote: limiter(10, 30, 'Too many votes from this network. Please try again later.'),
  };

  const deps = { db, cfg, storage, stripe, log, limiters };

  // Never cache API or media responses anywhere (browser, CDN or service worker).
  app.use(['/api', '/media'], (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.set('X-Robots-Tag', 'noindex, nofollow');
    next();
  });

  // Stripe needs the raw body for signature verification, so mount it first.
  app.use('/api/stripe/webhook', stripeWebhook(deps));

  app.use(cookieParser());
  app.use(express.json({ limit: '32kb' }));
  app.use(loadUser(db));

  // CSRF defence: state-changing API calls must carry a custom header, which
  // browsers won't send cross-site without a CORS preflight (we allow none).
  app.use('/api', limiters.api, (req, _res, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.get('x-hookjury') !== '1') {
      return next(new HttpError(403, 'Request blocked.'));
    }
    next();
  });

  app.use('/api/account', accountRoutes(deps));
  app.use('/api/polls', pollRoutes(deps));
  app.use('/api/v', voteRoutes(deps));
  app.use('/api/billing', billingRoutes(deps));
  // Public, non-personal settings so marketing pages state the real configured values.
  app.get('/api/site', (_req, res) => {
    const plan = (k) => ({
      name: cfg.plans[k].name,
      testsPerMonth: cfg.plans[k].testsPerMonth,
      resultRetentionDaysAfterClose: cfg.plans[k].resultRetentionDaysAfterClose,
      csvExport: !!cfg.plans[k].csvExport,
      privateNotes: !!cfg.plans[k].privateNotes,
    });
    res.json({
      testMode: cfg.testMode,
      videoMaxRetentionDays: cfg.video.maxRetentionDays,
      draftRetentionHours: cfg.video.draftRetentionHours,
      maxClipSeconds: cfg.video.maxDurationSeconds,
      maxOptions: cfg.poll.maxOptions,
      plans: { free: plan('free'), creator: plan('creator') },
    });
  });
  app.get('/healthz', (_req, res) => res.json({ ok: true }));
  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Not found.')));

  // Signed media URLs for the local storage driver.
  if (storage.kind === 'local') {
    app.get('/media/clips/:file', (req, res, next) => {
      const key = `clips/${req.params.file}`;
      if (!storage.verify(key, req.query.e, req.query.s)) return next(new HttpError(403, 'This link has expired.'));
      res.set({ 'Content-Type': key.endsWith('.webm') ? 'video/webm' : 'video/mp4', 'Content-Disposition': 'inline' });
      serveLocal(storage, key, req, res).catch(() => { if (!res.headersSent) next(new HttpError(404, 'Not found.')); else res.destroy(); });
    });
  }

  // Public app shell.
  const pub = path.join(cfg.root, 'public');
  const page = (file, extra = {}) => (_req, res) => {
    res.set({ 'Cache-Control': 'no-cache', ...extra });
    res.sendFile(path.join(pub, file));
  };
  const rendered = renderPublicPages(cfg, pub);
  const seoPage = (p) => (_req, res) => {
    res.set({ 'Cache-Control': 'no-cache', 'Content-Type': 'text/html; charset=utf-8' });
    res.send(rendered[p]);
  };
  app.get('/robots.txt', (_req, res) => res.type('text/plain').set('Cache-Control', 'public, max-age=3600').send(robotsTxt(cfg)));
  app.get('/sitemap.xml', (_req, res) => res.type('application/xml').set('Cache-Control', 'public, max-age=3600').send(sitemapXml(cfg)));
  app.get('/', seoPage('/'));
  app.get('/privacy', seoPage('/privacy'));
  app.get('/terms', seoPage('/terms'));
  app.get('/app', page('app.html', { 'X-Robots-Tag': 'noindex' }));
  app.get('/offline', page('offline.html'));
  app.get('/v/:token', page('vote.html', { 'X-Robots-Tag': 'noindex, nofollow' }));
  // Pages are served on clean URLs only; never expose the raw .html templates.
  app.get(/\.html$/, (req, res, next) => {
    if (req.path === '/index.html') return res.redirect(301, '/');
    if (req.path === '/privacy.html') return res.redirect(301, '/privacy');
    if (req.path === '/terms.html') return res.redirect(301, '/terms');
    next(new HttpError(404, 'Not found.'));
  });
  app.use(express.static(pub, {
    index: false,
    extensions: false,
    setHeaders(res, file) {
      if (file.endsWith('sw.js') || file.endsWith('.webmanifest') || file.endsWith('.html')) res.set('Cache-Control', 'no-cache');
      else res.set('Cache-Control', 'public, max-age=3600');
    },
  }));

  app.use((req, res, next) => {
    if (req.accepts('html')) return res.status(404).sendFile(path.join(pub, '404.html'));
    next(new HttpError(404, 'Not found.'));
  });
  app.use(errorHandler(log));
  return app;
}

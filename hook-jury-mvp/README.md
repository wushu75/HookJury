# Hook Jury

**Test the first few seconds before you post.**

Hook Jury is a privacy-first, installable PWA for short-form video creators. A creator uploads two or three alternative openings, shares a private, unguessable voting link, and sees which opening makes voters most likely to keep watching, along with optional short reasons. Voters don't need an account or the app.

Hook Jury collects informal opinions. It does not predict virality, and small polls are not statistically significant. The UI says this to creators.

## Stack

- **Node.js 22 + Express 5.** One small server process that serves the API and the static app shell.
- **SQLite (better-sqlite3).** A relational model with foreign keys and cascading deletes. It needs one server with a persistent disk. The SQL is plain, so moving to Postgres later is straightforward.
- **Vanilla HTML, CSS and JS** with no build step. `public/` contains only the public app shell.
- **ffmpeg / ffprobe.** Validate clips and remove all metadata, including GPS location.
- **Private object storage.** Local folder in development, any S3-compatible bucket in production.
- **Stripe.** Server-side Checkout, Customer Portal, and signed webhooks.
- **Tests:** `node:test` + `supertest`.

```
src/
  app.js            Express app, security headers, CSRF guard, rate limits
  server.js         entry point (+ retention sweeper)
  config.js         env + config/*.json loading
  db.js             schema
  auth.js           scrypt passwords, hashed session tokens
  video.js          type sniffing, duration check, metadata stripping
  lifecycle.js      close / delete / retention sweep / account deletion
  plans.js          plan limits
  pricing.js        server-side region + price resolution
  storage/          local (signed /media URLs) and S3 (presigned URLs) drivers
  routes/           account, polls (creator), vote (public), billing (+ webhook)
config/plans.json   plan limits (editable)
config/pricing.json Creator price: one worldwide USD 7.99 price today, regional prices optional (editable)
public/             landing, app, voter page, privacy notice, terms, sw.js, manifest, icons
test/               automated tests
```

## Static preview (GitHub Pages)

`docs/index.html` is a self-contained copy of the landing page with CSS and icon inlined and the configured plan values written in. It makes no server calls, so it can be served by GitHub Pages from the `docs/` folder. `docs/privacy.html` is the matching privacy notice and `docs/terms.html` the matching Terms of Service. These files are generated from `public/` and `config/`, so regenerate them if you change the landing page, plans or prices. The real app serves `public/index.html`.

## Local setup

Requirements: Node 22.9+ and ffmpeg (which includes ffprobe) on your PATH. Install ffmpeg with `brew install ffmpeg`, `apt install ffmpeg`, or from ffmpeg.org.

```bash
npm install
cp .env.example .env      # then set APP_SECRET (see the comment in the file)
npm run dev               # http://localhost:3000
npm test
```

The app runs without Stripe. In that case billing shows "not available yet" and everyone is on the Free plan.

### Database

SQLite is created automatically at `DATABASE_PATH` (default `./data/hookjury.sqlite`) with the schema in `src/db.js`. There's no separate migration step for the MVP. Back the file up with `sqlite3 data/hookjury.sqlite ".backup backup.sqlite"`. `secure_delete` is enabled, so deleted rows are overwritten on disk.

### Storage

- **Disk (`STORAGE_DRIVER=local`).** Clips are stored in `LOCAL_STORAGE_DIR` (default `./data/storage`), which is outside `public/`. The app encrypts each clip itself (AES-256-CTR, random IV per file, key from `STORAGE_ENCRYPTION_KEY` or derived from `APP_SECRET`). Clips can only be fetched through `/media/...` URLs signed with HMAC that expire after `SIGNED_URL_TTL_SECONDS`, and they're decrypted on the fly with range support. In production this driver needs `ALLOW_LOCAL_STORAGE_IN_PRODUCTION=true` and a single server with a persistent disk, which is how the test deployment runs.
- **Production (`STORAGE_DRIVER=s3`).** Create a **private** bucket with public access blocked, and set `S3_*`. Objects are uploaded with SSE-AES256. On Cloudflare R2, set `S3_SSE=none`, because R2 always encrypts and rejects the header. Set `MEDIA_ORIGIN` to the bucket's endpoint origin so the Content Security Policy allows playback. Configure bucket CORS to allow `GET` from your `APP_URL`. As a backstop, also add a bucket lifecycle rule that expires `clips/` objects after 8 days.

## PWA testing

1. Run `npm run dev` and open http://localhost:3000 in Chrome. Service workers are allowed on `localhost` without HTTPS.
2. In DevTools, open **Application**. Under **Manifest**, check that the icons and the installability status look right. Under **Service Workers**, confirm `sw.js` is active.
3. Under **Cache Storage → hj-shell-v1**, only shell files should appear: `/`, `/app`, `/privacy`, `/terms`, `/offline`, CSS, JS and icons. Nothing under `/api/` or `/media/` and no signed URLs should ever be listed.
4. Tick **Offline** in the Network panel and reload. Shell pages load from cache, and anything else shows the offline page.
5. To test on a phone, expose the app over HTTPS (for example with `cloudflared tunnel` or `ngrok`), set `APP_URL` to that URL, and use **Add to Home Screen** or **Install app**.

When you change any shell file, bump `VERSION` in `public/sw.js` so clients pick up the new files.

## Stripe (test mode)

Hook Jury refuses to start with an `sk_live_` key, and rejects live-mode webhook events, unless `STRIPE_ALLOW_LIVE=true`. Leave it off until you approve going live.

1. In the Stripe Dashboard, turn on **Test mode**.
2. **Product:** create a product called "Hook Jury Creator".
3. **Prices:** on that product, add one **recurring, monthly** price of USD 7.99 and put its ID in `STRIPE_PRICE_CREATOR_FALLBACK` (the regional rows below are only needed if you add regions back to `config/pricing.json`). The amount and currency must match `config/pricing.json` exactly, or checkout refuses to start (this prevents charging a different price from the one shown):

   | Env var | Amount |
   |---|---|
   | `STRIPE_PRICE_CREATOR_US` | USD 7.99 |
   | `STRIPE_PRICE_CREATOR_CA` | CAD 10.99 |
   | `STRIPE_PRICE_CREATOR_GB` | GBP 5.99 |
   | `STRIPE_PRICE_CREATOR_EU` | EUR 6.99 |
   | `STRIPE_PRICE_CREATOR_AU` | AUD 12.99 |
   | `STRIPE_PRICE_CREATOR_BR` | BRL 24.90 |
   | `STRIPE_PRICE_CREATOR_MX` | MXN 79.00 |
   | `STRIPE_PRICE_CREATOR_ZA` | ZAR 89.00 |
   | `STRIPE_PRICE_CREATOR_IN` | INR 249.00 |
   | `STRIPE_PRICE_CREATOR_ID` | IDR 39,000 |
   | `STRIPE_PRICE_CREATOR_PH` | PHP 149.00 |
   | `STRIPE_PRICE_CREATOR_NG` | NGN 3,500 |
   | `STRIPE_PRICE_CREATOR_FALLBACK` | USD 7.99 (the single worldwide price) |

   Copy each `price_...` ID into `.env`. You can do this as a single Price with currency options, but separate Prices keep the config simplest. Check that Stripe supports subscriptions in each currency for your account country.
4. **API key:** set `STRIPE_SECRET_KEY=sk_test_...` (from Developers → API keys). Never put it in `public/` or commit it.
5. **Webhook:**
   - Local: run `stripe listen --forward-to localhost:3000/api/stripe/webhook` and put the printed `whsec_...` into `STRIPE_WEBHOOK_SECRET`.
   - Deployed: add an endpoint at `https://<your-domain>/api/stripe/webhook` with the events `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated` and `customer.subscription.deleted`.
6. **Customer portal:** under Settings → Billing → Customer portal, enable it, and allow cancelling subscriptions and updating payment methods.
7. **Region detection:** set `DEFAULT_COUNTRY=GB` (for example) to preview a region locally. In production, set `COUNTRY_HEADER` to the header your edge always overwrites, such as `cf-ipcountry` on Cloudflare.
8. **Test:** use card `4242 4242 4242 4242`. After paying, the Account page shows the Creator plan once the webhook arrives.

### Changing prices or limits

- **Prices:** create a new Stripe Price, update `unitAmount` and `currency` in `config/pricing.json` (in minor units, as Stripe uses), update the env var, and restart. Stripe Prices can't be edited, so a new Price is always needed.
- **Limits:** edit `config/plans.json` and restart.
- **Alternative locations:** both files can live elsewhere via `PLANS_CONFIG_PATH` and `PRICING_CONFIG_PATH`.
- **Privacy notice:** if you change retention values, update the matching text in `public/privacy.html` and on the landing page.

## Environment variables

See `.env.example` for the full list with comments. In production you need at least `NODE_ENV=production`, `APP_URL` (https), `APP_SECRET` (32+ random characters), `DATABASE_PATH` (on a persistent encrypted volume), `TRUST_PROXY` (when behind a proxy), `STORAGE_DRIVER=s3` with the `S3_*` settings and `MEDIA_ORIGIN`, plus the Stripe variables if billing is on.

## Test-mode deployment (Render)

The repository root has a `render.yaml` Blueprint that deploys this folder as one Docker web service:

- **Size and cost:** the `0.5c-512mb` plan (about US$7/month) plus a 1 GB persistent disk at `/var/data` (about US$0.25/month).
- **Data:** SQLite and the encrypted clips live on that disk.
- **Secrets:** `APP_SECRET` and `STORAGE_ENCRYPTION_KEY` are generated by Render.
- **Test mode:** `TEST_MODE=true` shows a "Test version" banner on every page. Stripe is optional and must use **test** keys, because live keys are refused.
- **Domain:** the public URL comes from Render's `RENDER_EXTERNAL_URL`, so `APP_URL` isn't needed unless you add a custom domain.
- **Pricing region:** there's no trusted country header on Render, so everyone sees the fallback price, USD 7.99.

To deploy, open the Render Dashboard, then **New → Blueprint**. Pick this repository, fill in the optional Stripe values or leave them blank, and click **Apply**. The `Dockerfile` installs ffmpeg and runs the app as an unprivileged user.

## SEO

- **Public pages:** `/`, `/privacy` and `/terms` are server-rendered with a title, meta description, canonical link, Open Graph and Twitter tags (with absolute image URLs), and on `/` a JSON-LD graph (Organization, WebSite, WebApplication, FAQPage). See `src/seo.js`.
- **Generated files:** `robots.txt` and `sitemap.xml` are generated from settings.
- **Private pages:** `/app`, `/v/*`, `/api/*` and `/media/*` always send `noindex` and are disallowed in robots.txt.
- **Indexing is off by default.** Every response carries `X-Robots-Tag: noindex` and robots.txt is `Disallow: /`, unless `ALLOW_INDEXING=true` **and** `TEST_MODE` is off. This keeps test deployments out of search.
- **Performance:** text responses are gzip-compressed, static assets are cached for an hour, and the HTML is small and loads no third-party resources.

**Turning SEO on when the production domain is ready:**
1. Add the domain to the host (Render → Settings → Custom Domains) and wait for HTTPS.
2. Set `SITE_URL=https://your-domain` and `APP_URL=https://your-domain`.
3. Set `TEST_MODE=false` and `ALLOW_INDEXING=true`, then redeploy.
4. Check `https://your-domain/robots.txt` and `/sitemap.xml`. Then submit the sitemap in Google Search Console and Bing Webmaster Tools.
5. Share the home page once in a link-preview checker to confirm the image and title.

## Deployment notes

- Any host that runs a long-lived Node process with a persistent disk works, such as Fly.io, Railway, Render, or a VPS. Docker images need `ffmpeg` installed (`apt-get install -y ffmpeg`).
- Run **one instance**, because of SQLite and the in-memory rate limits. To scale out, move to Postgres and a shared rate-limit store such as Redis.
- Serve over HTTPS only. HSTS and `upgrade-insecure-requests` turn on automatically when `APP_URL` starts with `https://`.
- Put the database on an encrypted volume (most managed hosts encrypt disks at rest) and back it up.
- The retention sweeper runs inside the server every `CLEANUP_INTERVAL_MINUTES`. `npm run cleanup` runs one pass, which is useful as a cron job.
- Replace the placeholder contact address in `public/privacy.html` before launch, and have the privacy notice reviewed for the regions you serve.
- Fill in the `[TODO: …]` placeholders in `public/terms.html` (company name, company number and registered office, once the company is registered in England) and in the matching preview copies, and have the Terms of Service reviewed by a UK solicitor before launch.

## Privacy decisions

| Data | Why | Where | How long |
|---|---|---|---|
| Creator email | Login | DB | Until account deletion |
| Password | Login | DB, scrypt hash only | Until account deletion |
| Session token | Stay logged in | DB, SHA-256 hash only, httpOnly cookie | 30 days, purged when expired |
| Test title, labels, notes | Run the test | DB | With the test |
| Video clips | Let voters watch | Private object storage, encrypted at rest, signed URLs (10 min) | Deleted when voting closes, or at most `VIDEO_MAX_RETENTION_DAYS` (7) after upload; drafts after 24 h |
| Original upload | Processing only | Server temp dir | Deleted right after processing, success or failure |
| Votes and reasons | Results | DB | Free: 30 days after close. Creator: until deleted. On downgrade, the 30-day clock starts |
| Voter dedupe | Discourage repeat votes | Random httpOnly cookie in the browser. The DB stores only `HMAC(secret, pollId:cookie)`, which can't be linked across polls | With the vote |
| Monthly usage count | Plan limits | DB (timestamp only) | Until account deletion |
| Stripe IDs and status | Billing | DB. Card data stays at Stripe | Until account deletion (Stripe keeps legally required records) |

Other decisions:

- **No IP addresses** are stored with votes or accounts. Rate limiting uses IPs in memory only.
- **No fingerprinting, analytics, ad trackers or third-party scripts.** The CSP allows only `'self'`.
- **Metadata stripping.** Every clip is rewritten by ffmpeg with `-map_metadata -1`, which removes GPS location, device and date tags. Clips with codecs browsers can't play are re-encoded to H.264.
- **Share links** are 256-bit random tokens. Voter pages send `Referrer-Policy: no-referrer` and `noindex`, and `robots.txt` disallows them. Anyone who has the link can view and vote, and creators are told this before publishing. Screenshots and screen recording can't be prevented, and the UI says so.
- **Server-side authorization.** Every creator endpoint loads the poll with `WHERE id = ? AND user_id = ?` and returns 404 to non-owners. Plan features (limits, CSV, notes) are enforced on the server.
- **The service worker** caches only the public shell. It never intercepts `/api/*` or `/media/*` or cross-origin requests. Those responses are also sent with `Cache-Control: no-store`.
- **Deletion:**
  - Closing a test deletes its clips immediately.
  - Deleting a test removes its clips, options, votes and comments (database cascade).
  - Deleting an account cancels the Stripe subscription first, then deletes the Stripe customer and all of the account's data. If deleting a clip from storage fails, the database row is kept so the sweeper retries, which prevents orphaned videos.
- **Your data isn't used for other purposes.** Videos, votes and comments are never used for AI training or advertising, and never sold.

## Security notes

- CSRF: cookies are `SameSite=Lax`, and every state-changing API call needs an `X-HookJury: 1` header, which can't be sent cross-site without a CORS preflight that the server never approves. The Stripe webhook is exempt because it's verified by signature.
- Rate limits: logins and signups (20 per 15 min per IP), votes (30 per 10 min per IP), uploads (30 per hour per user), and the overall API.
- Uploads: at most 60 MB, one file per request, at most 30 s long. The file type is checked from its bytes (MP4/MOV/WebM) and by ffprobe, and ffmpeg runs with a timeout.
- Errors return friendly messages without stack traces. Request bodies are never logged.

## Known gaps

- No password reset or email verification, because that needs an email provider.
- Duplicate-vote protection is best-effort. Clearing cookies or switching browsers allows another vote. This is deliberate, to avoid invasive tracking.
- Stripe webhooks can arrive out of order. The handler ignores events about older subscriptions, but it doesn't compare event timestamps.
- Tax collection (Stripe Tax) isn't configured.

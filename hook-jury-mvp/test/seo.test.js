import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { makeTestApp } from './helpers.js';

test('by default the site is not indexable', async () => {
  const { app } = makeTestApp();
  const robots = await request(app).get('/robots.txt');
  assert.match(robots.text, /Disallow: \/\n/);
  const home = await request(app).get('/');
  assert.equal(home.headers['x-robots-tag'], 'noindex, nofollow');
  assert.match(home.text, /<meta name="robots" content="noindex, nofollow">/);
  assert.match(home.text, /<link rel="canonical" href="http:\/\/localhost:3000\/">/);
  assert.ok(!home.text.includes('SEO_HEAD'));
});

test('TEST_MODE keeps indexing off even if ALLOW_INDEXING is set', async () => {
  const { app } = makeTestApp({ env: { TEST_MODE: 'true', ALLOW_INDEXING: 'true', SITE_URL: 'https://hookjury.example' } });
  assert.match((await request(app).get('/robots.txt')).text, /Disallow: \/\n/);
  assert.equal((await request(app).get('/privacy')).headers['x-robots-tag'], 'noindex, nofollow');
});

test('with a production domain the public pages become indexable', async () => {
  const { app } = makeTestApp({ env: { ALLOW_INDEXING: 'true', SITE_URL: 'https://hookjury.example/' } });
  const home = await request(app).get('/');
  assert.equal(home.headers['x-robots-tag'], undefined);
  assert.match(home.text, /<link rel="canonical" href="https:\/\/hookjury\.example\/">/);
  assert.match(home.text, /<meta property="og:image" content="https:\/\/hookjury\.example\/icons\/og-image\.png">/);
  assert.match(home.text, /<meta name="robots" content="index, follow/);
  const ld = JSON.parse(home.text.match(/<script type="application\/ld\+json">(.*?)<\/script>/)[1]);
  assert.ok(ld['@graph'].some((n) => n['@type'] === 'WebApplication'));

  const privacy = await request(app).get('/privacy');
  assert.match(privacy.text, /<link rel="canonical" href="https:\/\/hookjury\.example\/privacy">/);
  const terms = await request(app).get('/terms');
  assert.equal(terms.status, 200);
  assert.match(terms.text, /<h1>Terms of Service<\/h1>/);
  assert.match(terms.text, /<link rel="canonical" href="https:\/\/hookjury\.example\/terms">/);

  const robots = (await request(app).get('/robots.txt')).text;
  assert.match(robots, /Disallow: \/v\//);
  assert.match(robots, /Disallow: \/app/);
  assert.match(robots, /Sitemap: https:\/\/hookjury\.example\/sitemap\.xml/);
  const sitemap = (await request(app).get('/sitemap.xml')).text;
  assert.match(sitemap, /<loc>https:\/\/hookjury\.example\/<\/loc>/);
  assert.match(sitemap, /<loc>https:\/\/hookjury\.example\/privacy<\/loc>/);
  assert.match(sitemap, /<loc>https:\/\/hookjury\.example\/terms<\/loc>/);

  // Private pages stay out of search even then.
  assert.match((await request(app).get(`/v/${'A'.repeat(43)}`)).headers['x-robots-tag'], /noindex/);
  assert.match((await request(app).get('/app')).headers['x-robots-tag'], /noindex/);
});

test('raw templates are not served', async () => {
  const { app } = makeTestApp();
  assert.equal((await request(app).get('/index.html')).status, 301);
  assert.equal((await request(app).get('/app.html')).status, 404);
});

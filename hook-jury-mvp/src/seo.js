// Search-engine settings. Indexing is OFF unless ALLOW_INDEXING=true and the
// deployment isn't in TEST_MODE, so trial deployments never show up in search.
// SITE_URL is the public production origin (e.g. https://hookjury.com); until
// it is set, absolute URLs fall back to APP_URL.
import fs from 'node:fs';
import path from 'node:path';

const PUBLIC_PAGES = [
  { path: '/', file: 'index.html', changefreq: 'weekly', priority: '1.0' },
  { path: '/privacy', file: 'privacy.html', changefreq: 'monthly', priority: '0.3' },
  { path: '/terms', file: 'terms.html', changefreq: 'monthly', priority: '0.3' },
];

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function seoSettings(cfg) {
  const base = (cfg.siteUrl || cfg.appUrl).replace(/\/$/, '');
  return { base, indexable: cfg.allowIndexing && !cfg.testMode };
}

function jsonLd(cfg, base) {
  const graph = [
    {
      '@type': 'Organization',
      '@id': `${base}/#org`,
      name: 'Hook Jury',
      url: `${base}/`,
      logo: `${base}/icons/icon-512.png`,
    },
    {
      '@type': 'WebSite',
      '@id': `${base}/#website`,
      name: 'Hook Jury',
      url: `${base}/`,
      description: 'Test the first few seconds before you post.',
      publisher: { '@id': `${base}/#org` },
    },
    {
      '@type': 'WebApplication',
      name: 'Hook Jury',
      url: `${base}/`,
      applicationCategory: 'MultimediaApplication',
      operatingSystem: 'Any (web browser)',
      description: 'Compare two or three short-form video openings with quick feedback from people you invite, before you post.',
      isAccessibleForFree: true,
      publisher: { '@id': `${base}/#org` },
    },
    {
      '@type': 'FAQPage',
      mainEntity: [
        ['Do voters need an account?', 'No. Voters open your private link, watch the openings and vote. They don’t sign up or install anything.'],
        ['How long are uploaded clips kept?', `Clips are deleted automatically when voting closes, or ${cfg.video.maxRetentionDays} days after upload at the latest, whichever comes first.`],
        ['Is Hook Jury predicting virality?', 'No. Hook Jury shows you what the people you invited preferred. A small, informal poll isn’t statistically significant and can’t predict how a video will perform.'],
      ].map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })),
    },
  ];
  // JSON-LD is a data block, not executable script, so the CSP doesn't block it.
  const json = JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }).replace(/</g, '\\u003c');
  return `<script type="application/ld+json">${json}</script>`;
}

export function headTags(cfg, page) {
  const { base, indexable } = seoSettings(cfg);
  const url = `${base}${page.path}`;
  const tags = [
    `<link rel="canonical" href="${esc(url)}">`,
    `<meta property="og:url" content="${esc(url)}">`,
    `<meta property="og:image" content="${esc(`${base}/icons/og-image.png`)}">`,
    `<meta name="twitter:image" content="${esc(`${base}/icons/og-image.png`)}">`,
    `<meta name="robots" content="${indexable ? 'index, follow, max-image-preview:large' : 'noindex, nofollow'}">`,
  ];
  if (page.path === '/') tags.push(jsonLd(cfg, base));
  return tags.map((t) => `  ${t}`).join('\n');
}

/** Pre-renders the public pages once at startup. */
export function renderPublicPages(cfg, pubDir) {
  const out = {};
  for (const page of PUBLIC_PAGES) {
    const html = fs.readFileSync(path.join(pubDir, page.file), 'utf8');
    out[page.path] = html.replace(/[ \t]*<!-- SEO_HEAD[\s\S]*?-->/, headTags(cfg, page));
  }
  return out;
}

export function robotsTxt(cfg) {
  const { base, indexable } = seoSettings(cfg);
  if (!indexable) {
    return '# Indexing is disabled on this deployment (test mode or ALLOW_INDEXING not set).\nUser-agent: *\nDisallow: /\n';
  }
  return [
    'User-agent: *',
    'Disallow: /v/',
    'Disallow: /app',
    'Disallow: /api/',
    'Disallow: /media/',
    '',
    `Sitemap: ${base}/sitemap.xml`,
    '',
  ].join('\n');
}

export function sitemapXml(cfg) {
  const { base } = seoSettings(cfg);
  const urls = PUBLIC_PAGES.map((p) => `  <url>\n    <loc>${esc(`${base}${p.path}`)}</loc>\n    <changefreq>${p.changefreq}</changefreq>\n    <priority>${p.priority}</priority>\n  </url>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
}

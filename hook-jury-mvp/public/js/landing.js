// Landing page: fills in the real configured limits, retention and prices.
// Static HTML holds the defaults so the page reads correctly without JS.
(async () => {
  const set = (sel, fn) => document.querySelectorAll(sel).forEach(fn);
  const get = (obj, path) => path.split('.').reduce((o, k) => o?.[k], obj);

  try {
    const site = await HJ.api('/api/site');
    set('[data-site]', (n) => { const v = site[n.dataset.site]; if (v != null) n.textContent = v; });

    const { price } = await HJ.api('/api/billing/price');
    set('[data-plan]', (n) => { const v = get(site.plans, n.dataset.plan); if (v != null) n.textContent = v; });
    set('[data-plan-feature]', (n) => { n.hidden = !get(site.plans, n.dataset.planFeature); });
    set('[data-plan-retention]', (n) => {
      const days = site.plans[n.dataset.planRetention]?.resultRetentionDaysAfterClose;
      n.textContent = days == null
        ? 'Saved result history, kept until you delete it'
        : `Results kept for ${days} days after a test closes`;
    });

    document.getElementById('creator-price').textContent = price.display;
    document.getElementById('creator-price-note').textContent = price.isFallback
      ? `Shown in ${price.currency}. Local pricing isn't available in your region yet. Taxes may apply.`
      : `Price for ${price.regionLabel}, in ${price.currency}. Taxes may apply.`;
    document.getElementById('pricing').hidden = false;
    set('[data-pricing-link]', (n) => { n.hidden = false; });
  } catch {
    // Pricing stays hidden rather than showing placeholder prices.
  }

  try {
    const { user } = await HJ.api('/api/account/me');
    if (user) document.getElementById('nav-app').textContent = 'My tests';
  } catch { /* offline: keep default */ }
})();

(async () => {
  const el = document.getElementById('creator-price');
  const note = document.getElementById('creator-price-note');
  try {
    const { price, plans } = await HJ.api('/api/billing/price');
    document.querySelectorAll('[data-plan]').forEach((n) => {
      const [plan, key] = n.dataset.plan.split('.');
      if (plans?.[plan]?.[key] != null) n.textContent = plans[plan][key];
    });
    el.textContent = `${price.display} / month`;
    note.textContent = price.isFallback
      ? `Shown in ${price.currency}. Local pricing isn't available in your region yet.`
      : `Price for ${price.regionLabel}, in ${price.currency}. Taxes may apply.`;
  } catch {
    el.textContent = 'See in app';
  }
  try {
    const { user } = await HJ.api('/api/account/me');
    if (user) document.getElementById('nav-app').textContent = 'My tests';
  } catch { /* offline: keep default */ }
})();

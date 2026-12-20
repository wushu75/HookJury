// Regional Creator-plan pricing. The region is decided on the server from a
// trusted edge header (or DEFAULT_COUNTRY), never from client input.
export function resolveCountry(cfg, req) {
  let c = '';
  if (cfg.countryHeader) c = String(req.get(cfg.countryHeader) || '').toUpperCase();
  if (!/^[A-Z]{2}$/.test(c) || c === 'XX' || c === 'T1') c = cfg.defaultCountry || '';
  return c || null;
}

export function formatPrice(currency, unitAmount, locale = 'en') {
  const amount = unitAmount / 100;
  return new Intl.NumberFormat(locale, {
    style: 'currency', currency,
    minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(amount);
}

/**
 * Returns the price the server will charge for this request.
 * If the region has no configured Stripe Price ID, the fallback price is used.
 */
export function priceForRequest(cfg, req) {
  const country = resolveCountry(cfg, req);
  const region = cfg.pricing.regions.find((r) => country && r.countries.includes(country));
  const configured = region && cfg.stripe.priceIds[region.id];
  const chosen = configured ? region : cfg.pricing.fallback;
  return {
    country,
    regionId: chosen.id,
    regionLabel: chosen.label,
    currency: chosen.currency,
    unitAmount: chosen.unitAmount,
    interval: cfg.pricing.interval,
    display: formatPrice(chosen.currency, chosen.unitAmount),
    isFallback: !configured,
    priceId: cfg.stripe.priceIds[chosen.id] || null, // server-side only, never sent to the client
  };
}

export function publicPrice(p) {
  const { priceId, ...rest } = p;
  return { ...rest, checkoutAvailable: !!priceId };
}

// Plan limits, read from config/plans.json.
export function planFor(cfg, user) {
  const key = user?.plan === 'creator' ? 'creator' : 'free';
  return { key, ...cfg.plans[key] };
}

export function monthStart(t = Date.now()) {
  const d = new Date(t);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
}

export function testsUsedThisMonth(db, userId, t = Date.now()) {
  return db.prepare(`SELECT COUNT(*) AS n FROM usage_events
    WHERE user_id = ? AND kind = 'test_published' AND created_at >= ?`).get(userId, monthStart(t)).n;
}

export function usageSummary(cfg, db, user) {
  const plan = planFor(cfg, user);
  const used = testsUsedThisMonth(db, user.id);
  return {
    plan: plan.key,
    planName: plan.name,
    testsPerMonth: plan.testsPerMonth,
    testsUsedThisMonth: used,
    testsRemaining: Math.max(0, plan.testsPerMonth - used),
    maxPollDurationDays: Math.min(plan.maxPollDurationDays, cfg.video.maxRetentionDays),
    resultRetentionDaysAfterClose: plan.resultRetentionDaysAfterClose,
    csvExport: !!plan.csvExport,
    privateNotes: !!plan.privateNotes,
  };
}

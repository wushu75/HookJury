// Creator app: a small hash-routed single page app. All access control happens
// on the server; this UI only reflects what the API allows.
(() => {
  const { api, upload, h, fmtDate } = HJ;
  const main = document.getElementById('main');
  const nav = document.getElementById('app-nav');
  let me = null;

  const loading = (text = 'Loading…') => h('div', { class: 'loading', role: 'status' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), text);
  const errorBox = (msg) => h('div', { class: 'status error', role: 'alert' }, msg);
  const okBox = (msg) => h('div', { class: 'status success', role: 'status' }, msg);
  function render(...nodes) {
    main.replaceChildren(...nodes.filter((n) => n != null && n !== ''));
    main.focus({ preventScroll: true });
  }
  const go = (hash) => { location.hash = hash; };

  async function refreshMe() {
    const data = await api('/api/account/me');
    me = data.user ? data : null;
    nav.replaceChildren(...(me
      ? [h('a', { href: '#/' }, 'My tests'), h('a', { href: '#/account' }, 'Account')]
      : [h('a', { href: '#/login' }, 'Log in'), h('a', { href: '#/signup' }, 'Sign up')]));
    return me;
  }

  // ---------- Auth ----------
  function authView(mode) {
    const signup = mode === 'signup';
    const status = h('div', { 'aria-live': 'polite' });
    const form = h('form', { class: 'card', novalidate: true },
      h('h1', {}, signup ? 'Create your account' : 'Welcome back'),
      signup ? h('p', { class: 'muted' }, 'You only need an email and password. Voters never need an account.') : null,
      h('div', { class: 'field' }, h('label', { for: 'email' }, 'Email'),
        h('input', { id: 'email', type: 'email', name: 'email', autocomplete: 'email', required: true })),
      h('div', { class: 'field' }, h('label', { for: 'password' }, 'Password'),
        h('input', { id: 'password', type: 'password', name: 'password', minlength: '10', required: true,
          autocomplete: signup ? 'new-password' : 'current-password' }),
        signup ? h('p', { class: 'hint' }, 'At least 10 characters.') : null),
      signup ? h('div', { class: 'field' }, h('label', { class: 'check' },
        h('input', { type: 'checkbox', name: 'acceptPrivacy', required: true }),
        h('span', {}, 'I agree to the ', h('a', { href: '/terms', target: '_blank', rel: 'noopener' }, 'Terms of Service'),
          ' and have read the ', h('a', { href: '/privacy', target: '_blank', rel: 'noopener' }, 'privacy notice'),
          '. Hook Jury stores my email and the tests I create, and never sells data or uses my videos for AI training or advertising.'))) : null,
      status,
      h('button', { class: 'btn primary block', type: 'submit' }, signup ? 'Create account' : 'Log in'),
      h('p', { class: 'hint', style: 'margin-top:14px' }, signup
        ? h('span', {}, 'Already have an account? ', h('a', { href: '#/login' }, 'Log in'))
        : h('span', {}, 'New here? ', h('a', { href: '#/signup' }, 'Create an account'))));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = form.querySelector('button[type=submit]');
      btn.disabled = true;
      status.replaceChildren();
      try {
        const fd = new FormData(form);
        await api(`/api/account/${signup ? 'signup' : 'login'}`, {
          method: 'POST',
          body: { email: fd.get('email'), password: fd.get('password'), acceptPrivacy: fd.get('acceptPrivacy') === 'on' },
        });
        await refreshMe();
        go('#/');
      } catch (err) {
        status.replaceChildren(errorBox(err.message));
      } finally {
        btn.disabled = false;
      }
    });
    render(h('div', { style: 'max-width:460px;margin:0 auto' }, form));
  }

  // ---------- Dashboard ----------
  async function dashboard() {
    render(loading());
    try {
      const { polls, usage } = await api('/api/polls');
      const header = h('div', { class: 'row', style: 'justify-content:space-between;margin-bottom:16px' },
        h('h1', {}, 'My tests'),
        h('a', { class: 'btn primary', href: '#/new' }, 'New test'));
      const usageEl = h('p', { class: 'usage' },
        h('span', { class: 'pill' }, `${usage.planName} plan`),
        `${usage.testsUsedThisMonth} of ${usage.testsPerMonth} tests used this month.`,
        usage.plan === 'free' ? h('a', { href: '#/account' }, 'Need more?') : null);
      const list = polls.length
        ? h('ul', { class: 'poll-list' }, polls.map((p) => h('li', {}, h('a', { href: `#/poll/${p.id}` },
          h('span', {}, h('strong', {}, p.title), h('br'), h('small', {}, `${p.voteCount} vote${p.voteCount === 1 ? '' : 's'} · created ${fmtDate(p.createdAt)}`)),
          h('span', { class: `pill ${p.status}` }, p.status)))))
        : h('div', { class: 'empty' },
          h('span', { class: 'stamp violet' }, 'No cases yet'),
          h('h2', { style: 'margin-top:12px' }, 'Your jury is waiting'),
          h('p', {}, 'Create your first test with two or three versions of your opening.'),
          h('a', { class: 'btn primary', href: '#/new' }, 'Create a test'));
      render(header, usageEl, list);
    } catch (err) {
      render(errorBox(err.message), h('button', { class: 'btn', onclick: dashboard }, 'Try again'));
    }
  }

  // ---------- New test ----------
  function newTest() {
    const maxDays = me.usage.maxPollDurationDays;
    const status = h('div', { 'aria-live': 'polite' });
    const days = [1, 3, 5, 7].filter((d) => d <= maxDays);
    const form = h('form', { class: 'card' },
      h('h1', {}, 'New test'),
      h('div', { class: 'field' }, h('label', { for: 'title' }, 'Title'),
        h('input', { id: 'title', type: 'text', name: 'title', maxlength: '80', required: true, placeholder: 'e.g. Morning routine hook' }),
        h('p', { class: 'hint' }, 'Voters will see this title.')),
      h('div', { class: 'field' }, h('label', { for: 'days' }, 'Voting stays open for'),
        h('select', { id: 'days', name: 'durationDays' }, days.map((d) => h('option', { value: d, selected: d === 3 || null }, `${d} day${d > 1 ? 's' : ''}`))),
        h('p', { class: 'hint' }, 'When voting closes, your clips are deleted automatically. Results stay.')),
      status,
      h('button', { class: 'btn primary', type: 'submit' }, 'Continue to upload'));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = form.querySelector('button');
      btn.disabled = true;
      try {
        const fd = new FormData(form);
        const { poll } = await api('/api/polls', { method: 'POST', body: { title: fd.get('title'), durationDays: Number(fd.get('durationDays')) } });
        go(`#/poll/${poll.id}`);
      } catch (err) {
        status.replaceChildren(errorBox(err.message),
          err.data?.code === 'plan_limit' ? h('p', {}, h('a', { href: '#/account' }, 'See the Creator plan')) : '');
        btn.disabled = false;
      }
    });
    render(h('div', { style: 'max-width:560px;margin:0 auto' }, form));
  }

  // ---------- Poll page ----------
  async function pollView(id, flash) {
    render(loading());
    let poll;
    try {
      await refreshMe();
      ({ poll } = await api(`/api/polls/${encodeURIComponent(id)}`));
    } catch (err) {
      return render(errorBox(err.status === 404 ? 'That test was not found. It may have been deleted.' : err.message), h('a', { class: 'btn', href: '#/' }, 'Back to my tests'));
    }
    const parts = [
      h('p', {}, h('a', { href: '#/' }, '← My tests')),
      h('div', { class: 'row', style: 'justify-content:space-between' }, h('h1', {}, poll.title), h('span', { class: `pill ${poll.status}` }, poll.status)),
      flash ? okBox(flash) : null,
    ];
    if (poll.status === 'draft') parts.push(...draftSection(poll));
    else parts.push(...(await liveSection(poll)));
    parts.push(dangerZone(poll));
    render(...parts);
  }

  function draftSection(poll) {
    const nodes = [];
    const lim = me.limits;
    const hasRoom = poll.options.length < lim.maxOptions;
    nodes.push(h('p', { class: 'muted' }, `Add ${poll.options.length < 2 ? 'at least two' : 'up to three'} versions of the same opening. Keep each one short, just the hook.`));

    if (poll.options.length) {
      nodes.push(h('div', { class: 'clips' }, poll.options.map((o) => {
        const label = h('input', { type: 'text', value: o.label, maxlength: '40', 'aria-label': `Private label for ${o.label}` });
        label.addEventListener('change', async () => {
          try { await api(`/api/polls/${poll.id}`, { method: 'PATCH', body: { options: [{ id: o.id, label: label.value }] } }); } catch { /* keep value */ }
        });
        return h('div', { class: 'clip' },
          o.previewUrl ? h('video', { src: o.previewUrl, controls: true, playsinline: true, preload: 'metadata' }) : h('p', {}, 'Video unavailable'),
          label,
          h('p', { class: 'hint' }, 'This label is only visible to you. Voters see “Opening A, B, C” in a random order.'),
          h('button', { class: 'btn small', type: 'button', onclick: async (e) => {
            e.target.disabled = true;
            try { await api(`/api/polls/${poll.id}/options/${o.id}`, { method: 'DELETE' }); pollView(poll.id); } catch (err) { alertInline(e.target, err.message); }
          } }, 'Remove clip'));
      })));
    }

    if (hasRoom) nodes.push(uploadCard(poll));

    if (poll.options.length >= 2) {
      const status = h('div', { 'aria-live': 'polite' });
      const confirm = h('input', { type: 'checkbox', id: 'link-ok' });
      const btn = h('button', { class: 'btn primary', type: 'button', disabled: true }, 'Create private voting link');
      confirm.addEventListener('change', () => { btn.disabled = !confirm.checked; });
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          await api(`/api/polls/${poll.id}/publish`, { method: 'POST' });
          pollView(poll.id, 'Your private voting link is ready. Share it with people you trust.');
        } catch (err) {
          status.replaceChildren(errorBox(err.message), err.data?.code === 'plan_limit' ? h('a', { href: '#/account' }, 'See the Creator plan') : '');
          btn.disabled = false;
        }
      });
      nodes.push(h('div', { class: 'card' },
        h('h2', {}, 'Preview and publish'),
        h('p', {}, 'Voters will see your clips in a random order, labelled Opening A, B and C, then pick the one that makes them most likely to keep watching. They can add a short reason.'),
        h('div', { class: 'notice' }, h('strong', {}, 'How the link works: '),
          `It's unlisted and practically impossible to guess, but anyone who has it can watch your clips and vote, including people it gets forwarded to. Voting closes after ${poll.durationDays} day${poll.durationDays > 1 ? 's' : ''}, and then your clips are deleted. You can close or delete the test sooner. We can't stop viewers from taking screenshots or recording their screen.`),
        h('label', { class: 'check', for: 'link-ok' }, confirm, h('span', {}, 'I understand that anyone with the link can view and vote.')),
        h('p', { class: 'hint' }, `This uses 1 of your ${me.usage.testsPerMonth} tests this month (${me.usage.testsRemaining} left).`),
        status, btn));
    }
    return nodes;
  }

  function uploadCard(poll) {
    const lim = me.limits;
    const status = h('div', { 'aria-live': 'polite' });
    const bar = h('span');
    const progress = h('div', { class: 'progress', hidden: true, role: 'progressbar', 'aria-label': 'Upload progress', 'aria-valuemin': '0', 'aria-valuemax': '100' }, bar);
    const file = h('input', { type: 'file', id: 'clip', name: 'clip', accept: 'video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm', required: true });
    const consent = h('input', { type: 'checkbox', id: 'consent', name: 'consent', required: true });
    const btn = h('button', { class: 'btn lime', type: 'submit' }, 'Upload clip');
    const form = h('form', { class: 'card' },
      h('h2', {}, `Add opening ${poll.options.length + 1}`),
      h('div', { class: 'field' }, h('label', { for: 'clip' }, 'Video clip'), file,
        h('p', { class: 'hint' }, `MP4, MOV or WebM, up to ${lim.maxClipSeconds} seconds and ${lim.maxUploadMb} MB.`)),
      h('div', { class: 'notice', id: 'upload-privacy' },
        h('strong', {}, 'Privacy: '),
        `Your clip is stored privately and encrypted, with location and other metadata removed. It's only played through links that expire after a few minutes, to people who have your voting link. It's deleted automatically when voting closes, or ${lim.videoMaxRetentionDays} days after upload at the latest. We never use it for AI training or advertising. `,
        h('a', { href: '/privacy', target: '_blank', rel: 'noopener' }, 'Privacy notice')),
      h('div', { class: 'field' }, h('label', { class: 'check', for: 'consent' }, consent,
        h('span', {}, 'I own this clip or have permission to upload it, everyone who appears in it agreed to being shown to voters, and I agree to it being shown to anyone who has my voting link. ',
          h('a', { href: '/terms', target: '_blank', rel: 'noopener' }, 'Terms of Service')))),
      progress, status, btn);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      status.replaceChildren();
      const f = file.files[0];
      if (!f) return status.replaceChildren(errorBox('Choose a video file first.'));
      if (!consent.checked) return status.replaceChildren(errorBox('Please confirm the consent statement first.'));
      if (f.size > lim.maxUploadMb * 1048576) return status.replaceChildren(errorBox(`That file is larger than ${lim.maxUploadMb} MB.`));
      const dur = await clientDuration(f);
      if (dur && dur > lim.maxClipSeconds + 0.5) return status.replaceChildren(errorBox(`That clip is ${Math.round(dur)} seconds long. Trim it to ${lim.maxClipSeconds} seconds or less.`));
      const fd = new FormData();
      fd.append('consent', 'true');
      fd.append('clip', f);
      btn.disabled = true; file.disabled = true;
      progress.hidden = false;
      try {
        await upload(`/api/polls/${poll.id}/options`, fd, (p) => {
          const pct = Math.round(p * 100);
          bar.style.width = `${pct}%`;
          progress.setAttribute('aria-valuenow', String(pct));
          if (pct >= 100) status.replaceChildren(loading('Processing: removing metadata and checking the clip…'));
        });
        pollView(poll.id, 'Clip uploaded.');
      } catch (err) {
        status.replaceChildren(errorBox(err.message));
        btn.disabled = false; file.disabled = false; progress.hidden = true;
      }
    });
    return form;
  }

  // Best-effort client check (the server checks again with ffprobe).
  function clientDuration(f) {
    return new Promise((resolve) => {
      const v = document.createElement('video');
      const url = URL.createObjectURL(f);
      const done = (d) => { URL.revokeObjectURL(url); resolve(d); };
      v.preload = 'metadata';
      v.onloadedmetadata = () => done(Number.isFinite(v.duration) ? v.duration : null);
      v.onerror = () => done(null);
      setTimeout(() => done(null), 4000);
      v.src = url;
    });
  }

  async function liveSection(poll) {
    const nodes = [];
    if (poll.status === 'open') {
      const input = h('input', { type: 'text', readonly: true, value: poll.shareUrl, 'aria-label': 'Private voting link' });
      const copied = h('span', { 'aria-live': 'polite', class: 'hint' });
      nodes.push(h('div', { class: 'card' },
        h('h2', {}, 'Your private voting link'),
        h('div', { class: 'share-box' }, input,
          h('button', { class: 'btn primary', type: 'button', onclick: async () => {
            try { await navigator.clipboard.writeText(poll.shareUrl); copied.textContent = 'Copied!'; } catch { input.select(); copied.textContent = 'Select the link and copy it.'; }
          } }, 'Copy link'),
          navigator.share ? h('button', { class: 'btn', type: 'button', onclick: () => navigator.share({ title: 'Help me pick a hook', text: 'Which opening makes you want to keep watching? Vote here:', url: poll.shareUrl }).catch(() => {}) }, 'Share…') : null),
        copied,
        h('p', { class: 'notice' }, `Anyone with this link can watch the clips and vote. Voting closes ${fmtDate(poll.closesAt)}, and then the clips are deleted automatically.`)));
    } else {
      nodes.push(h('div', { class: 'notice' },
        h('strong', {}, 'Voting is closed. '),
        poll.videosDeletedAt ? `Clips were deleted ${fmtDate(poll.videosDeletedAt)}. ` : 'Clips are being deleted. ',
        poll.resultsExpireAt ? `These results will be deleted ${fmtDate(poll.resultsExpireAt)}.` : 'These results are kept until you delete them.'));
    }

    try {
      const { results } = await api(`/api/polls/${poll.id}/results`);
      nodes.push(resultsCard(poll, results));
    } catch (err) {
      nodes.push(errorBox(err.message));
    }
    if (me.usage.privateNotes) nodes.push(notesCard(poll));
    return nodes;
  }

  function resultsCard(poll, results) {
    const max = Math.max(...results.options.map((o) => o.votes), 0);
    const labelOf = Object.fromEntries(results.options.map((o) => [o.id, o.label]));
    return h('div', { class: 'card' },
      h('div', { class: 'row', style: 'justify-content:space-between' },
        h('h2', {}, 'The verdict so far'),
        results.total ? h('span', { class: 'stamp violet' }, `${results.total} vote${results.total === 1 ? '' : 's'}`) : null),
      results.total === 0
        ? h('div', { class: 'empty' }, h('p', {}, poll.status === 'open' ? 'No votes yet. Share your link to gather the jury.' : 'This test closed without votes.'))
        : h('div', {}, results.options.map((o) => {
          const pct = Math.round((o.votes / results.total) * 100);
          return h('div', { class: `result-row${o.votes === max && max > 0 ? ' lead' : ''}` },
            h('div', { class: 'top' }, h('span', {}, o.label), h('span', {}, `${o.votes} · ${pct}%`)),
            h('div', { class: 'result-bar', role: 'img', 'aria-label': `${o.label}: ${o.votes} votes, ${pct} percent` }, h('span', { style: `width:${pct}%` })));
        })),
      results.total > 0 && results.total < 20 ? h('p', { class: 'hint' }, 'Small sample: treat this as early feedback, not a reliable prediction.') : null,
      h('h3', { style: 'margin-top:20px' }, `Reasons (${results.comments.length})`),
      results.comments.length
        ? h('ul', { class: 'comments' }, results.comments.map((c) => h('li', {}, h('small', {}, `Voted ${labelOf[c.optionId] || ''}`), h('br'), c.body)))
        : h('p', { class: 'muted' }, 'No written reasons yet.'),
      me.usage.csvExport ? h('a', { class: 'btn small', href: `/api/polls/${poll.id}/results.csv` }, 'Export CSV') : null);
  }

  function notesCard(poll) {
    const ta = h('textarea', { id: 'notes', maxlength: '2000' });
    ta.value = poll.notes || '';
    const st = h('span', { class: 'hint', 'aria-live': 'polite' });
    return h('div', { class: 'card' }, h('h3', {}, h('label', { for: 'notes' }, 'Private notes')), ta,
      h('div', { class: 'row', style: 'margin-top:10px' },
        h('button', { class: 'btn small', type: 'button', onclick: async () => {
          try { await api(`/api/polls/${poll.id}`, { method: 'PATCH', body: { notes: ta.value } }); st.textContent = 'Saved.'; } catch (err) { st.textContent = err.message; }
        } }, 'Save notes'), st));
  }

  function dangerZone(poll) {
    const st = h('div', { 'aria-live': 'polite' });
    const card = h('div', { class: 'card', style: 'margin-top:24px' }, h('h3', {}, 'Manage this test'));
    if (poll.status === 'open') {
      card.append(h('p', {}, 'Closing stops voting and deletes the clips straight away. You keep the results.'),
        h('button', { class: 'btn', type: 'button', onclick: (e) => confirmThen(e.target, 'Close voting and delete the clips now?', async () => {
          await api(`/api/polls/${poll.id}/close`, { method: 'POST' });
          pollView(poll.id, 'Voting closed and clips deleted.');
        }, st) }, 'Close voting now'), ' ');
    }
    card.append(h('p', { style: 'margin-top:12px' }, 'Deleting removes the clips, votes and comments permanently.'),
      h('button', { class: 'btn danger', type: 'button', onclick: (e) => confirmThen(e.target, 'Delete this test, its clips, votes and comments permanently?', async () => {
        await api(`/api/polls/${poll.id}`, { method: 'DELETE' });
        go('#/');
      }, st) }, 'Delete test'), st);
    return card;
  }

  function confirmThen(btn, question, action, statusEl) {
    const dlg = h('dialog', { 'aria-labelledby': 'dlg-q' },
      h('h2', { id: 'dlg-q' }, question),
      h('form', { method: 'dialog', class: 'row' },
        h('button', { class: 'btn danger', value: 'yes' }, 'Yes, do it'),
        h('button', { class: 'btn', value: 'no' }, 'Cancel')));
    document.body.append(dlg);
    dlg.addEventListener('close', async () => {
      const yes = dlg.returnValue === 'yes';
      dlg.remove();
      if (!yes) return btn.focus();
      btn.disabled = true;
      try { await action(); } catch (err) { statusEl.replaceChildren(errorBox(err.message)); btn.disabled = false; }
    });
    dlg.showModal();
  }

  function alertInline(el, msg) { el.after(errorBox(msg)); el.disabled = false; }

  // ---------- Account ----------
  async function account() {
    render(loading());
    await refreshMe();
    const params = new URLSearchParams(location.hash.split('?')[1] || '');
    const u = me.user;
    const usage = me.usage;
    let priceInfo = null;
    try { priceInfo = await api('/api/billing/price'); } catch { /* shown below */ }

    const billingStatus = h('div', { 'aria-live': 'polite' });
    const planCard = h('div', { class: 'card' },
      h('h2', {}, 'Your plan'),
      h('p', {}, h('span', { class: 'pill' }, usage.planName), ' ', `${usage.testsUsedThisMonth} of ${usage.testsPerMonth} tests used this month.`),
      params.get('checkout') === 'success' ? okBox('Thanks! Your Creator plan will appear here within a few seconds of payment.') : null,
      params.get('checkout') === 'cancelled' ? h('div', { class: 'notice' }, 'Checkout cancelled. You have not been charged.') : null);

    if (u.plan === 'free') {
      const p = priceInfo?.price;
      planCard.append(h('h3', {}, 'Creator plan'),
        h('ul', {}, h('li', {}, `More tests each month (${priceInfo?.plans?.creator?.testsPerMonth ?? 'more'})`), h('li', {}, 'Saved result history, kept until you delete it'), h('li', {}, 'Private notes for each test and CSV export')));
      if (p) {
        planCard.append(
          h('p', { class: 'price-tag' }, `${p.display} `, h('small', { style: 'font-size:1rem' }, `${p.currency} / month`)),
          h('p', { class: 'hint' }, p.isFallback ? 'Local pricing is not available for your region, so this is our standard price in USD.' : `Local price for ${p.regionLabel}. Taxes may be added at checkout.`));
        const btn = h('button', { class: 'btn primary', type: 'button', disabled: !p.checkoutAvailable || !priceInfo.billingEnabled }, `Continue to secure checkout · ${p.display}/month`);
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          try {
            const { url } = await api('/api/billing/checkout', { method: 'POST', body: { expectedRegionId: p.regionId } });
            location.href = url;
          } catch (err) {
            billingStatus.replaceChildren(errorBox(err.message));
            btn.disabled = false;
          }
        });
        planCard.append(h('p', { class: 'hint', id: 'checkout-terms' }, `Renews monthly at ${p.display} until you cancel. Cancel any time in Manage billing. By continuing you agree to the `,
          h('a', { href: '/terms', target: '_blank', rel: 'noopener' }, 'Terms of Service'), ', including billing and refunds.'), btn, (!p.checkoutAvailable || !priceInfo.billingEnabled) ? h('p', { class: 'hint' }, 'Upgrades are not available yet.') : null);
      } else {
        planCard.append(errorBox('Pricing could not be loaded.'));
      }
    }
    if (u.hasBillingAccount) {
      planCard.append(h('p', { style: 'margin-top:12px' }, h('button', { class: 'btn', type: 'button', onclick: async (e) => {
        e.target.disabled = true;
        try { const { url } = await api('/api/billing/portal', { method: 'POST' }); location.href = url; }
        catch (err) { billingStatus.replaceChildren(errorBox(err.message)); e.target.disabled = false; }
      } }, 'Manage billing'), h('span', { class: 'hint' }, ' Change or cancel your plan, update your card, and download invoices in Stripe.')));
    }
    planCard.append(billingStatus);

    const delStatus = h('div', { 'aria-live': 'polite' });
    const pw = h('input', { type: 'password', id: 'del-pw', autocomplete: 'current-password' });
    const delCard = h('div', { class: 'card' },
      h('h2', {}, 'Delete account'),
      h('p', {}, 'This permanently deletes your account, all your tests, clips, votes and comments, and cancels any subscription. It cannot be undone.'),
      h('div', { class: 'field' }, h('label', { for: 'del-pw' }, 'Confirm with your password'), pw),
      delStatus,
      h('button', { class: 'btn danger', type: 'button', onclick: (e) => confirmThen(e.target, 'Delete your account and all data permanently?', async () => {
        await api('/api/account', { method: 'DELETE', body: { password: pw.value } });
        location.href = '/';
      }, delStatus) }, 'Delete my account'));

    render(h('h1', {}, 'Account'),
      h('div', { class: 'card' }, h('p', {}, 'Signed in as ', h('strong', {}, u.email)),
        h('button', { class: 'btn small', type: 'button', onclick: async () => { await api('/api/account/logout', { method: 'POST' }); location.href = '/'; } }, 'Log out')),
      planCard, delCard);
  }

  // ---------- Router ----------
  async function route() {
    const hash = location.hash.replace(/^#/, '').split('?')[0] || '/';
    try {
      if (me === null) await refreshMe();
    } catch (err) {
      return render(errorBox(err.message), h('button', { class: 'btn', onclick: route }, 'Try again'));
    }
    if (hash === '/signup') return me ? go('#/') : authView('signup');
    if (hash === '/login') return me ? go('#/') : authView('login');
    if (!me) return go('#/login');
    if (hash === '/') return dashboard();
    if (hash === '/new') return newTest();
    if (hash === '/account') return account();
    const m = hash.match(/^\/poll\/([\w-]+)$/);
    if (m) return pollView(m[1]);
    render(errorBox('Page not found.'), h('a', { class: 'btn', href: '#/' }, 'My tests'));
  }

  window.addEventListener('hashchange', route);
  route();
})();

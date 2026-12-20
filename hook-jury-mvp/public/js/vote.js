// Voter page: watch the openings (random order), pick one, optionally say why.
(() => {
  const { api, h } = HJ;
  const main = document.getElementById('main');
  const token = location.pathname.split('/')[2] || '';
  const render = (...n) => { main.replaceChildren(...n.filter(Boolean)); };
  const errorBox = (msg) => h('div', { class: 'status error', role: 'alert' }, msg);

  const invite = () => h('aside', { class: 'invite', 'aria-labelledby': 'invite-h' },
    h('h2', { id: 'invite-h' }, 'Got your own openings to test?'),
    h('p', {}, 'Hook Jury lets you test the first few seconds before you post. It’s free to try.'),
    h('a', { class: 'btn lime', href: '/' }, 'Learn more'));

  function thanks(title) {
    render(h('div', { class: 'card', style: 'text-align:center' },
      h('span', { class: 'stamp lime' }, 'Verdict recorded'),
      h('h1', { style: 'margin-top:16px' }, 'Thanks for voting!'),
      h('p', {}, `Your vote on “${title}” has been counted. The creator sees the totals and any reasons, but not who voted.`)),
    invite());
    main.focus();
  }

  async function load() {
    let data;
    try {
      data = await api(`/api/v/${encodeURIComponent(token)}`);
    } catch (err) {
      return render(h('div', { class: 'card' }, h('h1', {}, 'Link not available'),
        h('p', {}, err.status === 404 ? 'This voting link is not valid, or the creator deleted the test.' : err.message),
        err.status === 404 ? null : h('button', { class: 'btn', onclick: load }, 'Try again')), invite());
    }
    const { poll, options, commentMaxLength } = data;
    document.title = `Vote: ${poll.title} · Hook Jury`;
    if (!poll.open) {
      return render(h('div', { class: 'card' }, h('span', { class: 'stamp coral' }, 'Case closed'),
        h('h1', { style: 'margin-top:12px' }, poll.title), h('p', {}, 'Voting on this test has closed. Thanks for stopping by.')), invite());
    }
    if (poll.voted) return thanks(poll.title);

    let selected = null;
    const status = h('div', { 'aria-live': 'polite' });
    const submit = h('button', { class: 'btn primary block', type: 'submit', disabled: true }, 'Pick an opening to vote');
    const clips = options.map((o) => {
      const video = h('video', { src: o.url, controls: true, playsinline: true, preload: 'metadata', 'aria-label': o.label });
      // Pause the others when one plays, so it's easy to compare.
      video.addEventListener('play', () => document.querySelectorAll('video').forEach((v) => { if (v !== video) v.pause(); }));
      video.addEventListener('error', () => { video.replaceWith(h('p', { class: 'status error' }, 'This clip could not load. Reload the page to try again.')); });
      const radio = h('input', { type: 'radio', name: 'option', value: o.id, id: `opt-${o.id}` });
      const card = h('div', { class: 'clip' },
        h('div', { class: 'label' }, o.label),
        video,
        h('div', { class: 'row' },
          h('button', { class: 'btn small', type: 'button', onclick: () => { video.currentTime = 0; video.play().catch(() => {}); } }, '↺ Replay')),
        h('label', { class: 'vote-choice', for: `opt-${o.id}` }, radio, `This one keeps me watching`));
      radio.addEventListener('change', () => {
        selected = o.id;
        document.querySelectorAll('.clip').forEach((c) => c.classList.remove('selected'));
        card.classList.add('selected');
        submit.disabled = false;
        submit.textContent = `Vote for ${o.label}`;
      });
      return card;
    });

    const comment = h('textarea', { id: 'comment', maxlength: String(commentMaxLength), placeholder: 'e.g. The question made me curious' });
    const counter = h('span', { class: 'hint' }, `0/${commentMaxLength}`);
    comment.addEventListener('input', () => { counter.textContent = `${comment.value.length}/${commentMaxLength}`; });

    const form = h('form', {},
      h('fieldset', { style: 'border:0;padding:0;margin:0' },
        h('legend', {}, h('h1', {}, poll.title)),
        h('p', {}, 'Watch each opening, then pick the one that makes you most likely to keep watching.'),
        h('div', { class: 'vote-options' }, clips)),
      h('div', { class: 'field', style: 'margin-top:20px' },
        h('label', { for: 'comment' }, 'Why? (optional)'), comment, counter,
        h('p', { class: 'hint' }, 'The creator sees your reason but not who you are. Please don’t include personal details.')),
      h('div', { class: 'sticky-submit' }, status, submit));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!selected) return;
      submit.disabled = true;
      submit.textContent = 'Sending your vote…';
      try {
        await api(`/api/v/${encodeURIComponent(token)}/vote`, { method: 'POST', body: { optionId: selected, comment: comment.value } });
        thanks(poll.title);
      } catch (err) {
        if (err.data?.code === 'already_voted') return thanks(poll.title);
        status.replaceChildren(errorBox(err.message));
        submit.disabled = false;
        submit.textContent = 'Try again';
      }
    });
    render(form);
  }
  load();
})();

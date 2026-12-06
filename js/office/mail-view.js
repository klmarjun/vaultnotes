// Email quick-access: search Outlook, see key facts at a glance, pin important emails.
// Everything here stays on this device (never synced to GitHub).
import { mailLocal } from './store.js';
import { extract, highlight } from './extract.js';
import { esc, toast, ask, confirmBox } from '../ui.js';

const PRESETS = [['recent', '📥 Recent'], ['unread', '🔵 Unread'], ['flagged', '🚩 Flagged'], ['important', '❗ Important'], ['attachments', '📎 Attachments'], ['pinned', '📌 Pinned']];
const ago = iso => {
  const d = new Date(iso), diff = (Date.now() - d) / 60000;
  if (diff < 60) return `${Math.max(1, Math.round(diff))}m ago`;
  if (diff < 1440) return `${Math.round(diff / 60)}h ago`;
  if (diff < 7 * 1440) return d.toLocaleDateString(undefined, { weekday: 'short' });
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: d.getFullYear() !== new Date().getFullYear() ? 'numeric' : undefined });
};

export function initMailView(app, office) {
  const list = document.getElementById('omail-list');
  const detail = document.getElementById('omail-detail');
  const search = document.getElementById('omail-search');
  const ui = { kind: 'recent', query: '', items: [], selected: null, loading: false, pinned: [] };

  const pinnedIds = () => new Set(ui.pinned.map(p => p.id));

  async function load(kind = ui.kind, query = ui.query) {
    ui.kind = kind; ui.query = query;
    renderPresets();
    ui.pinned = await mailLocal.pinned();
    if (kind === 'pinned') { ui.items = ui.pinned; return renderList(); }
    const cacheKey = kind === 'search' ? `search:${query.toLowerCase()}` : kind;
    const cached = await mailLocal.cache(cacheKey);
    if (cached) { ui.items = cached.items; renderList(`Cached ${ago(new Date(cached.at).toISOString())}`); }
    const gr = await office.graph();
    if (!gr) { if (!cached) renderList(); return; }
    ui.loading = true; renderList();
    try {
      const items = await gr.mail(kind, query);
      ui.items = items.map(m => ({ ...m, k: summarize(m) }));
      await mailLocal.setCache(cacheKey, ui.items);
      ui.loading = false; renderList();
    } catch (e) {
      ui.loading = false;
      renderList();
      office.handleGraphError(e);
    }
  }

  // Compact version of the extraction for list cards (stored in local cache).
  function summarize(m) {
    const x = extract(m);
    return { tldr: x.tldr.slice(0, 2), actions: x.actions.slice(0, 2), deadlines: x.deadlines.slice(0, 2), facts: x.facts, importance: x.importance };
  }

  function factChips(f, max = 6) {
    const chips = [
      ...f.dates.map(v => ['📅', v]), ...f.times.map(v => ['🕘', v]), ...f.amounts.map(v => ['💰', v]),
      ...f.refs.map(v => ['#', v]), ...f.codes.map(v => ['🔑', v]), ...f.phones.map(v => ['📞', v]),
      ...f.meetingLinks.map(() => ['🎥', 'Meeting link']),
    ];
    return chips.slice(0, max).map(([i, v]) => `<span class="kchip" data-copy="${esc(v)}" title="Click to copy">${i} ${esc(v)}</span>`).join('');
  }

  function renderPresets() {
    document.getElementById('omail-presets').innerHTML = PRESETS.map(([k, l]) => `<button data-kind="${k}" class="${ui.kind === k ? 'active' : ''}">${l}</button>`).join('');
    mailLocal.searches().then(s => {
      document.getElementById('omail-saved').innerHTML = s.map(q => `<span class="saved-q" data-q="${esc(q)}">🔎 ${esc(q)}<button class="saved-x" data-del="${esc(q)}" title="Remove">✕</button></span>`).join('')
        + '<button class="saved-add" title="Save current search">＋ Save search</button>';
    });
  }

  function renderList(note = '') {
    const pins = pinnedIds();
    const head = ui.loading ? '<div class="hint pad">Loading from Outlook…</div>' : note ? `<div class="hint pad">${esc(note)}</div>` : '';
    if (!ui.items.length) {
      list.innerHTML = head + (ui.loading ? '' : `<div class="tasks-empty">${ui.kind === 'pinned' ? 'No pinned emails yet. Open an email and click 📌 Pin to keep it here for instant access.' : office.connected() ? 'No emails found.' : 'Connect Microsoft in the Office header to load your emails.'}</div>`);
      return;
    }
    list.innerHTML = head + ui.items.map(m => {
      const k = m.k || summarize(m);
      return `<div class="mail-card${ui.selected === m.id ? ' sel' : ''}${m.unread ? ' unread' : ''}" data-id="${esc(m.id)}">
        <div class="mc-top"><b class="mc-from">${esc(m.from)}</b><small>${ago(m.received)}</small></div>
        <div class="mc-subj">${pins.has(m.id) ? '📌 ' : ''}${m.important ? '❗ ' : ''}${m.flagged ? '🚩 ' : ''}${m.hasAttachments ? '📎 ' : ''}${esc(m.subject)}</div>
        ${k.actions[0] ? `<div class="mc-action">👉 ${esc(k.actions[0].slice(0, 160))}</div>` : k.tldr[0] ? `<div class="mc-tldr">${esc(k.tldr[0].slice(0, 160))}</div>` : `<div class="mc-tldr">${esc((m.preview || '').slice(0, 140))}</div>`}
        <div class="mc-chips">${factChips(k.facts, 5)}</div>
      </div>`;
    }).join('');
  }

  async function openMail(id) {
    ui.selected = id;
    renderList();
    let m = ui.items.find(x => x.id === id) || ui.pinned.find(x => x.id === id);
    detail.innerHTML = '<div class="hint pad">Loading…</div>';
    detail.classList.add('open');
    const gr = await office.graph();
    if (gr) {
      try { m = { ...m, ...(await gr.message(id)) }; m.text = m.text || m.body; } catch (e) { office.handleGraphError(e); }
    }
    if (!m) { detail.innerHTML = '<div class="hint pad">Email not available.</div>'; return; }
    renderDetail(m);
  }

  function renderDetail(m) {
    const x = extract({ ...m, text: m.text || m.body || m.preview });
    const pinned = pinnedIds().has(m.id);
    const sec = (title, arr, fn = v => esc(v)) => (arr.length ? `<div class="kf-sec"><h5>${title}</h5><ul>${arr.map(v => `<li>${fn(v)}</li>`).join('')}</ul></div>` : '');
    const f = x.facts;
    const copyable = v => `<span class="kchip" data-copy="${esc(v)}" title="Click to copy">${esc(v)}</span>`;
    detail.innerHTML = `
      <div class="md-head">
        <button class="md-back" title="Back">←</button>
        <div class="md-title"><h3>${esc(m.subject)}</h3>
          <small>From <b>${esc(m.from)}</b>${m.fromEmail ? ` &lt;${esc(m.fromEmail)}&gt;` : ''} · ${new Date(m.received).toLocaleString()}</small>
          ${m.to?.length ? `<small>To: ${esc(m.to.slice(0, 6).join(', '))}${m.to.length > 6 ? '…' : ''}${m.cc?.length ? ` · Cc: ${esc(m.cc.slice(0, 4).join(', '))}` : ''}</small>` : ''}</div>
      </div>
      <div class="md-actions">
        <button class="md-pin ${pinned ? 'on' : ''}">${pinned ? '📌 Pinned' : '📌 Pin'}</button>
        ${m.webLink ? `<a class="btn-link" href="${esc(m.webLink)}" target="_blank" rel="noopener">Open in Outlook ↗</a>` : ''}
        <button class="md-copy">📋 Copy key facts</button>
        <button class="md-task">✅ Make task</button>
        <button class="md-note">📝 Save to note</button>
      </div>
      <div class="kf-card">
        ${x.tldr.length ? `<div class="kf-sec tldr"><h5>⚡ In short</h5><ul>${x.tldr.map(s => `<li>${esc(s)}</li>`).join('')}</ul></div>` : ''}
        ${sec('👉 Asked of you', x.actions)}
        ${sec('⏰ Deadlines & dates mentioned', x.deadlines)}
        <div class="kf-grid">
          ${[['📅 Dates', f.dates], ['🕘 Times', f.times], ['💰 Amounts', f.amounts], ['# References / IDs', f.refs], ['🔑 Codes', f.codes], ['📞 Phones', f.phones], ['✉️ Emails', f.emails]]
    .filter(([, a]) => a.length).map(([t, a]) => `<div><h5>${t}</h5>${a.map(copyable).join(' ')}</div>`).join('')}
        </div>
        ${f.meetingLinks.length ? `<div class="kf-sec"><h5>🎥 Meeting links</h5>${f.meetingLinks.map(u => `<a class="join-btn" href="${esc(u)}" target="_blank" rel="noopener">Join</a>`).join(' ')}</div>` : ''}
        ${f.urls.length ? `<div class="kf-sec"><h5>🔗 Links</h5><ul>${f.urls.map(u => `<li><a href="${esc(u)}" target="_blank" rel="noopener">${esc(u.length > 70 ? `${u.slice(0, 70)}…` : u)}</a></li>`).join('')}</ul></div>` : ''}
        ${m.attachments?.length ? `<div class="kf-sec"><h5>📎 Attachments</h5><ul>${m.attachments.map(a => `<li>${esc(a.name)} <small>(${Math.round(a.size / 1024)} KB)</small></li>`).join('')}</ul><small class="hint">Open the email in Outlook to download them.</small></div>` : ''}
      </div>
      <details class="md-body" ${x.tldr.length ? '' : 'open'}><summary>Full message (key facts highlighted)</summary>
        <pre>${highlight(esc(x.body || m.preview || ''), f)}</pre></details>`;

    detail.querySelector('.md-back').onclick = () => { detail.classList.remove('open'); ui.selected = null; renderList(); };
    detail.querySelector('.md-pin').onclick = () => togglePin(m, x);
    detail.querySelector('.md-copy').onclick = async () => { await navigator.clipboard.writeText(factsText(m, x)); toast('Key facts copied'); };
    detail.querySelector('.md-task').onclick = () => app.tasksView.newTask({
      title: x.actions[0] ? x.actions[0].slice(0, 120) : `Reply: ${m.subject}`, project: 'Email',
      notes: `From email “${m.subject}” (${m.from}, ${new Date(m.received).toLocaleDateString()})${m.webLink ? `\n${m.webLink}` : ''}`,
    });
    detail.querySelector('.md-note').onclick = () => saveNote(m, x);
  }

  function factsText(m, x) {
    const f = x.facts;
    const lines = [`${m.subject} — ${m.from}, ${new Date(m.received).toLocaleString()}`];
    if (x.tldr.length) lines.push('', 'In short:', ...x.tldr.map(s => `• ${s}`));
    if (x.actions.length) lines.push('', 'Asked of you:', ...x.actions.map(s => `• ${s}`));
    if (x.deadlines.length) lines.push('', 'Deadlines:', ...x.deadlines.map(s => `• ${s}`));
    for (const [t, a] of [['Dates', f.dates], ['Times', f.times], ['Amounts', f.amounts], ['References', f.refs], ['Codes', f.codes], ['Phones', f.phones]]) if (a.length) lines.push(`${t}: ${a.join(', ')}`);
    if (f.meetingLinks.length) lines.push(`Meeting: ${f.meetingLinks[0]}`);
    return lines.join('\n');
  }

  async function togglePin(m, x) {
    let pins = await mailLocal.pinned();
    if (pins.some(p => p.id === m.id)) pins = pins.filter(p => p.id !== m.id);
    else {
      pins.unshift({ id: m.id, subject: m.subject, from: m.from, fromEmail: m.fromEmail, received: m.received, preview: m.preview, text: (x.body || '').slice(0, 20000), webLink: m.webLink, hasAttachments: m.hasAttachments, important: m.important, k: summarize(m), pinnedAt: Date.now() });
    }
    await mailLocal.setPinned(pins.slice(0, 300));
    ui.pinned = pins;
    toast(pins.some(p => p.id === m.id) ? '📌 Pinned — find it under “Pinned”, even offline' : 'Unpinned');
    renderDetail(m); renderList();
  }

  async function saveNote(m, x) {
    if (!(await confirmBox('Save to a note?', 'This copies the key facts of this email into a note in your vault, which syncs to your private GitHub repo. Only do this if your company policy allows it.', { okText: 'Save note' }))) return;
    const date = new Date(m.received);
    const name = `${date.toISOString().slice(0, 10)} ${m.subject}`.replace(/[\\/:*?"<>|#^[\]]/g, '-').slice(0, 110);
    const body = `---\ntags: [email]\n---\n# ${m.subject}\n**From:** ${m.from} · **Received:** ${date.toLocaleString()}\n${m.webLink ? `[Open in Outlook](${m.webLink})\n` : ''}\n${factsText(m, x).split('\n').slice(1).join('\n')}\n\n## My notes\n- \n`;
    office.hide();
    await app.createNote('Email notes', name, body);
  }

  // ---------- Events ----------
  document.getElementById('omail-presets').addEventListener('click', e => {
    const b = e.target.closest('[data-kind]');
    if (b) { search.value = ''; detail.classList.remove('open'); load(b.dataset.kind, ''); }
  });
  document.getElementById('omail-saved').addEventListener('click', async e => {
    const del = e.target.closest('[data-del]');
    if (del) {
      e.stopPropagation();
      await mailLocal.setSearches((await mailLocal.searches()).filter(q => q !== del.dataset.del));
      return renderPresets();
    }
    if (e.target.closest('.saved-add')) {
      const q = await ask('Save a quick search', { label: 'Search words (e.g. a project name, “invoice”, a person)', value: search.value.trim(), okText: 'Save' });
      if (!q) return;
      const s = await mailLocal.searches();
      if (!s.includes(q)) await mailLocal.setSearches([...s, q]);
      return renderPresets();
    }
    const sq = e.target.closest('[data-q]');
    if (sq) { search.value = sq.dataset.q; detail.classList.remove('open'); load('search', sq.dataset.q); }
  });
  search.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      const q = search.value.trim();
      detail.classList.remove('open');
      if (ui.kind === 'pinned' && q) { // filter pinned locally
        const t = q.toLowerCase();
        ui.items = ui.pinned.filter(p => `${p.subject} ${p.from} ${p.text}`.toLowerCase().includes(t));
        return renderList();
      }
      load(q ? 'search' : 'recent', q);
    }
  });
  list.addEventListener('click', async e => {
    const chip = e.target.closest('[data-copy]');
    if (chip) { e.stopPropagation(); await navigator.clipboard.writeText(chip.dataset.copy); toast(`Copied “${esc(chip.dataset.copy)}”`); return; }
    const card = e.target.closest('.mail-card');
    if (card) openMail(card.dataset.id);
  });
  detail.addEventListener('click', async e => {
    const chip = e.target.closest('[data-copy]');
    if (chip) { await navigator.clipboard.writeText(chip.dataset.copy); toast(`Copied “${esc(chip.dataset.copy)}”`); }
  });

  return { load, refresh: () => load(), focusSearch: () => search.focus() };
}

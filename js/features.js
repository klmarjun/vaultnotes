// Search, quick switcher, settings dialog, graph launcher.
import { db } from './db.js';
import { Syncer } from './sync.js';
import { drawGraph } from './graph.js';
import { confirmBox, toast } from './ui.js';
import { taskStore } from './tasks.js';

const $ = s => document.querySelector(s);
const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Simple fuzzy score: all chars in order; bonus for contiguous/prefix.
function fuzzy(q, text) {
  q = q.toLowerCase(); text = text.toLowerCase();
  if (!q) return 1;
  const idx = text.indexOf(q);
  if (idx >= 0) return 100 - idx;
  let ti = 0, score = 0;
  for (const c of q) {
    const f = text.indexOf(c, ti);
    if (f < 0) return 0;
    score += f === ti ? 2 : 1;
    ti = f + 1;
  }
  return score;
}

export function initFeatures(app) {
  const { state } = app;

  // ---------- Full-text search ----------
  const search = $('#search');
  const results = $('#search-results');
  const tree = $('#file-tree');

  function runSearch() {
    const q = search.value.trim();
    if (!q) { results.classList.add('hidden'); tree.classList.remove('hidden'); return; }
    results.classList.remove('hidden'); tree.classList.add('hidden');
    const hits = [];
    if (q.startsWith('#') && !q.includes(' ')) {
      const tag = q.slice(1).toLowerCase();
      for (const [p, tags] of state.tags) {
        if (tags.some(t => t.toLowerCase() === tag || t.toLowerCase().startsWith(`${tag}/`))) hits.push({ p, snippet: '' });
      }
    } else {
      const terms = q.toLowerCase().split(/\s+/);
      for (const n of state.notes.values()) {
        const hay = `${n.path}\n${n.content}`.toLowerCase();
        if (!terms.every(t => hay.includes(t))) continue;
        const i = n.content.toLowerCase().indexOf(terms[0]);
        const snippet = i >= 0 ? n.content.slice(Math.max(0, i - 40), i + 80).replace(/\n/g, ' ') : '';
        hits.push({ p: n.path, snippet, score: app.baseName(n.path).toLowerCase().includes(terms[0]) ? 1 : 0 });
      }
      hits.sort((a, b) => b.score - a.score);
    }
    const re = new RegExp(`(${q.replace(/^#/, '').split(/\s+/).map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
    results.innerHTML = hits.length
      ? hits.slice(0, 100).map(h => `<div class="search-hit" data-path="${esc(h.p)}"><b>${esc(app.baseName(h.p))}</b><small>${esc(h.snippet).replace(re, '<mark>$1</mark>')}</small></div>`).join('')
      : '<div class="hint" style="padding:6px">No matches</div>';
  }
  search.addEventListener('input', runSearch);
  search.addEventListener('keydown', e => { if (e.key === 'Escape') { search.value = ''; runSearch(); } });
  results.addEventListener('click', e => { const h = e.target.closest('.search-hit'); if (h) app.openNote(h.dataset.path); });
  $('#tag-list').addEventListener('click', e => { const t = e.target.closest('.tag-chip'); if (t) searchFor(`#${t.dataset.tag}`); });

  function searchFor(q) { search.value = q; runSearch(); $('#sidebar').classList.remove('collapsed'); }

  // ---------- Quick switcher ----------
  const sw = $('#switcher-dialog'), swIn = $('#switcher-input'), swList = $('#switcher-list');
  let swItems = [], sel = 0;

  function renderSwitcher() {
    const q = swIn.value.trim();
    swItems = [...state.notes.keys()]
      .map(p => ({ p, s: Math.max(fuzzy(q, app.baseName(p)) * 2, fuzzy(q, p)), t: state.notes.get(p).updatedAt }))
      .filter(x => x.s > 0)
      .sort((a, b) => (q ? b.s - a.s : b.t - a.t))
      .slice(0, 50);
    sel = Math.min(sel, Math.max(0, swItems.length - 1));
    swList.innerHTML = swItems.map((x, i) => `<li class="${i === sel ? 'sel' : ''}" data-i="${i}">${esc(app.baseName(x.p))}<small>${esc(app.dirName(x.p))}</small></li>`).join('')
      + (q && !app.resolve(q) ? `<li class="${swItems.length === sel ? 'sel' : ''}" data-i="${swItems.length}">＋ Create "${esc(q)}"</li>` : '');
  }
  function pick(i) {
    sw.close();
    if (i < swItems.length) app.openNote(swItems[i].p);
    else if (swIn.value.trim()) app.openOrCreate(swIn.value.trim());
  }
  function openSwitcher() { swIn.value = ''; sel = 0; renderSwitcher(); sw.showModal(); swIn.focus(); }
  swIn.addEventListener('input', () => { sel = 0; renderSwitcher(); });
  swIn.addEventListener('keydown', e => {
    const max = swList.children.length - 1;
    if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(max, sel + 1); renderSwitcher(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); renderSwitcher(); }
    else if (e.key === 'Enter') { e.preventDefault(); pick(sel); }
  });
  swList.addEventListener('click', e => { const li = e.target.closest('li'); if (li) pick(+li.dataset.i); });
  sw.addEventListener('click', e => { if (e.target === sw) sw.close(); });

  // ---------- Settings ----------
  const dlg = $('#settings-dialog'), form = $('#settings-form'), msg = $('#settings-msg');
  const readForm = () => {
    const f = new FormData(form);
    return {
      owner: f.get('owner').trim(), repo: f.get('repo').trim(), branch: f.get('branch').trim() || 'main',
      token: f.get('token').trim(), autosync: form.autosync.checked, theme: f.get('theme'),
      attachmentFolder: (f.get('attachmentFolder') || '').trim().replace(/^\/+|\/+$/g, '') || 'attachments',
      officeEnabled: form.officeEnabled.checked,
    };
  };

  $('#btn-settings').onclick = async () => {
    const s = await db.getMeta('settings', {});
    form.owner.value = s.owner || ''; form.repo.value = s.repo || ''; form.branch.value = s.branch || 'main';
    form.token.value = s.token || ''; form.autosync.checked = s.autosync !== false; form.theme.value = s.theme || 'dark';
    form.attachmentFolder.value = s.attachmentFolder || 'attachments';
    form.officeEnabled.checked = !!s.officeEnabled;
    msg.textContent = '';
    dlg.showModal();
  };

  $('#btn-test-conn').onclick = async () => {
    msg.textContent = 'Testing…';
    try { msg.textContent = `✅ ${await new Syncer().test(readForm())}`; }
    catch (e) { msg.textContent = `❌ ${e.message}`; }
  };

  $('#btn-disconnect').onclick = async () => {
    if (!(await confirmBox('Disconnect sync?', 'Your notes stay on this device, but the GitHub token is removed and syncing stops.', { okText: 'Disconnect', danger: true }))) return;
    const s = await db.getMeta('settings', {});
    await db.setMeta('settings', { theme: s.theme, autosync: s.autosync, attachmentFolder: s.attachmentFolder, officeEnabled: s.officeEnabled });
    await db.setMeta('lastHead', null);
    dlg.close();
    app.runSync();
  };

  form.addEventListener('submit', async e => {
    if (e.submitter?.value !== 'save') return;
    const next = readForm();
    const prev = await db.getMeta('settings', {});
    const repoChanged = prev.owner !== next.owner || prev.repo !== next.repo || prev.branch !== next.branch;
    await db.setMeta('settings', next);
    app.applyTheme(next.theme);
    if (repoChanged) {
      // New vault: forget sync state so everything is reconciled fresh (local notes are pushed, remote pulled).
      await db.setMeta('lastHead', null);
      for (const n of await db.allNotes(true)) {
        if (n.deleted) await db.deleteNoteRecord(n.path);
        else await db.putNote({ ...n, sha: null, dirty: true });
      }
      await db.setMeta('tasksSync', { sha: null, dirty: taskStore.list().length > 0 });
      await taskStore.load();
      await app.loadAll();
    }
    toast('Settings saved');
    // Opt-in workspaces
    if (next.officeEnabled && !prev.officeEnabled) {
      const office = await app.enableOffice();
      toast('🏢 Office workspace enabled — find it in the sidebar.');
      office.show('calendar');
    } else if (!next.officeEnabled && prev.officeEnabled) {
      toast('Office workspace turned off. Reloading…');
      setTimeout(() => location.reload(), 800);
      return;
    }
    if (next.token) app.runSync();
    else if (next.owner || next.repo) msg.textContent = 'Add a token to turn on sync.';
  });

  // ---------- Graph ----------
  const gd = $('#graph-dialog');
  let stopGraph = null;
  function openGraph() {
    gd.showModal();
    stopGraph = drawGraph($('#graph-canvas'), app, p => { gd.close(); app.openNote(p); });
  }
  gd.addEventListener('close', () => { stopGraph?.(); stopGraph = null; });
  $('#btn-graph').onclick = openGraph;
  $('#btn-close-graph').onclick = () => gd.close();

  return { searchFor, openSwitcher, openGraph };
}

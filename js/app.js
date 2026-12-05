// VaultNotes — main application (state, file tree, editor, preview).
import { db } from './db.js';
import { render, setResolver, extractLinks, extractTags } from './markdown.js';
import { Syncer } from './sync.js';
import { initFeatures } from './features.js';

const $ = sel => document.querySelector(sel);
const el = {
  tree: $('#file-tree'), editor: $('#editor'), preview: $('#preview'), title: $('#note-title'),
  workspace: $('#workspace'), backlinks: $('#backlink-list'), tags: $('#tag-list'),
  status: $('#sync-status'), words: $('#word-count'), empty: $('#empty-state'), sidebar: $('#sidebar'),
};

// ---------- State ----------
export const state = {
  notes: new Map(),      // path -> note (non-deleted)
  folders: new Set(),    // explicit (possibly empty) folders
  openFolders: new Set(),
  current: null,         // open note path
  links: new Map(),      // path -> [target names]
  tags: new Map(),       // path -> [tags]
  byName: new Map(),     // lowercased basename -> path
};

export const baseName = p => p.split('/').pop().replace(/\.md$/i, '');
export const dirName = p => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const joinPath = (dir, name) => (dir ? `${dir}/${name}` : name);
const sanitizeName = n => n.replace(/[\\:*?"<>|]/g, '').replace(/^\/+|\/+$/g, '').trim();

// ---------- Index ----------
function indexNote(n) {
  state.links.set(n.path, extractLinks(n.content));
  state.tags.set(n.path, extractTags(n.content));
}
function rebuildNameIndex() {
  state.byName.clear();
  // Shorter paths win for duplicate basenames (like Obsidian).
  [...state.notes.keys()].sort((a, b) => b.length - a.length)
    .forEach(p => state.byName.set(baseName(p).toLowerCase(), p));
}
export function resolve(target) {
  const t = target.trim().replace(/\.md$/i, '');
  if (state.notes.has(`${t}.md`)) return `${t}.md`;
  return state.byName.get(baseName(t).toLowerCase()) || null;
}
setResolver(resolve);

export function backlinksOf(path) {
  const out = [];
  for (const [src, targets] of state.links) {
    if (src !== path && targets.some(t => resolve(t) === path)) out.push(src);
  }
  return out.sort();
}

// ---------- Persistence helpers ----------
// Write (create or update) a note; reuses tombstone sha so sync sees it as an update.
export async function writeNote(path, content) {
  const existing = await db.getNote(path);
  const note = { path, content, sha: existing?.sha ?? null, updatedAt: Date.now(), dirty: true, deleted: false };
  await db.putNote(note);
  state.notes.set(path, note);
  indexNote(note);
  return note;
}

async function removeNote(path) {
  const n = await db.getNote(path);
  if (n?.sha) await db.putNote({ ...n, deleted: true, dirty: true, updatedAt: Date.now() });
  else await db.deleteNoteRecord(path);
  state.notes.delete(path);
  state.links.delete(path);
  state.tags.delete(path);
}

async function saveFolders() { await db.setMeta('folders', [...state.folders]); }

export async function loadAll() {
  const notes = await db.allNotes();
  state.notes = new Map(notes.map(n => [n.path, n]));
  state.links.clear(); state.tags.clear();
  notes.forEach(indexNote);
  state.folders = new Set(await db.getMeta('folders', []));
  rebuildNameIndex();
  renderTree(); renderTags();
}

// ---------- Note operations ----------
function uniquePath(dir, name) {
  let p = joinPath(dir, `${name}.md`), i = 1;
  while (state.notes.has(p)) p = joinPath(dir, `${name} ${i++}.md`);
  return p;
}

export async function createNote(dir = '', name = 'Untitled', content = '') {
  const path = uniquePath(dir, sanitizeName(name) || 'Untitled');
  await writeNote(path, content);
  rebuildNameIndex();
  if (dir) state.openFolders.add(dir);
  renderTree(); renderTags();
  await openNote(path);
  if (name === 'Untitled') { el.title.focus(); el.title.select(); } else el.editor.focus();
  scheduleSync();
  return path;
}

// Open a note by link name, creating it if missing.
export async function openOrCreate(name) {
  const p = resolve(name);
  if (p) return openNote(p);
  const clean = sanitizeName(name);
  return createNote(dirName(clean), baseName(clean));
}

export async function renameNote(oldPath, newPath, { updateLinks = true } = {}) {
  newPath = newPath.replace(/\/+/g, '/');
  if (!/\.md$/i.test(newPath)) newPath += '.md';
  if (oldPath === newPath) return oldPath;
  if (state.notes.has(newPath)) { alert(`"${newPath}" already exists.`); return oldPath; }
  await flushSave();
  const note = state.notes.get(oldPath);
  await writeNote(newPath, note.content);
  await removeNote(oldPath);

  const oldName = baseName(oldPath), newName = baseName(newPath);
  if (updateLinks && oldName !== newName) {
    const esc = oldName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`\\[\\[(?:[^\\]|#]*/)?${esc}(#[^\\]|]*)?(\\|[^\\]]*)?\\]\\]`, 'gi');
    for (const n of [...state.notes.values()]) {
      if (!re.test(n.content)) continue;
      re.lastIndex = 0;
      await writeNote(n.path, n.content.replace(re, (_, h = '', a = '') => `[[${newName}${h}${a}]]`));
    }
  }
  rebuildNameIndex();
  if (state.current === oldPath) state.current = newPath;
  renderTree(); renderTags();
  if (state.current) await openNote(state.current);
  scheduleSync();
  return newPath;
}

export async function deleteNote(path, ask = true) {
  if (ask && !confirm(`Delete "${baseName(path)}"?`)) return;
  await removeNote(path);
  rebuildNameIndex();
  if (state.current === path) { state.current = null; showNote(null); }
  renderTree(); renderTags();
  scheduleSync();
}

export async function createFolder(parent = '') {
  const name = sanitizeName(prompt('Folder name:') || '');
  if (!name) return;
  const path = joinPath(parent, name);
  state.folders.add(path);
  state.openFolders.add(path);
  if (parent) state.openFolders.add(parent);
  await saveFolders();
  renderTree();
}

async function renameFolder(oldDir) {
  const name = sanitizeName(prompt('Rename folder:', oldDir.split('/').pop()) || '');
  if (!name) return;
  const newDir = joinPath(dirName(oldDir), name);
  if (newDir === oldDir) return;
  for (const p of [...state.notes.keys()]) {
    if (p.startsWith(`${oldDir}/`)) await renameNote(p, newDir + p.slice(oldDir.length), { updateLinks: false });
  }
  state.folders = new Set([...state.folders].map(f => (f === oldDir || f.startsWith(`${oldDir}/`) ? newDir + f.slice(oldDir.length) : f)));
  await saveFolders();
  renderTree();
}

async function deleteFolder(dir) {
  const inside = [...state.notes.keys()].filter(p => p.startsWith(`${dir}/`));
  if (!confirm(`Delete folder "${dir}"${inside.length ? ` and its ${inside.length} note(s)` : ''}?`)) return;
  for (const p of inside) await deleteNote(p, false);
  state.folders = new Set([...state.folders].filter(f => f !== dir && !f.startsWith(`${dir}/`)));
  await saveFolders();
  renderTree();
}

// ---------- Editor ----------
let saveTimer = null;
let pendingSave = null;

export async function openNote(path) {
  await flushSave();
  state.current = path;
  const dir = dirName(path);
  dir.split('/').reduce((acc, part) => { if (part) { acc = joinPath(acc, part); state.openFolders.add(acc); } return acc; }, '');
  showNote(state.notes.get(path) || null);
  await db.setMeta('lastOpen', path);
  renderTree();
}

function showNote(note) {
  el.empty.classList.toggle('hidden', !!note);
  el.editor.disabled = !note;
  el.title.disabled = !note;
  if (!note) {
    el.editor.value = ''; el.title.value = ''; el.preview.innerHTML = ''; el.backlinks.innerHTML = ''; el.words.textContent = '';
    return;
  }
  if (el.editor.value !== note.content) el.editor.value = note.content;
  el.title.value = baseName(note.path);
  el.title.title = note.path;
  renderPreview();
  renderBacklinks();
}

function renderPreview() {
  el.preview.innerHTML = render(el.editor.value);
  el.preview.querySelectorAll('input[type=checkbox]').forEach((cb, i) => {
    cb.disabled = false;
    cb.dataset.idx = i;
    cb.closest('li')?.classList.add('task');
  });
  const words = (el.editor.value.match(/\S+/g) || []).length;
  el.words.textContent = `${words} words · ${el.editor.value.length} chars`;
}

function renderBacklinks() {
  const items = backlinksOf(state.current);
  el.backlinks.innerHTML = items.length ? '' : '<li><small>No backlinks</small></li>';
  for (const p of items) {
    const li = document.createElement('li');
    const a = document.createElement('a');
    a.textContent = baseName(p);
    a.onclick = () => openNote(p);
    li.append(a, ' ');
    if (dirName(p)) { const s = document.createElement('small'); s.textContent = dirName(p); li.append(s); }
    el.backlinks.append(li);
  }
}

function onEdit() {
  if (!state.current) return;
  renderPreview();
  const path = state.current, content = el.editor.value;
  pendingSave = async () => {
    const n = state.notes.get(path);
    if (!n || n.content === content) return;
    await writeNote(path, content);
    renderTags(); renderBacklinks(); markDirty(path);
    scheduleSync();
  };
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushSave, 400);
}

export async function flushSave() {
  clearTimeout(saveTimer);
  const fn = pendingSave; pendingSave = null;
  if (fn) await fn();
}

function markDirty(path) {
  el.tree.querySelector(`[data-path="${CSS.escape(path)}"]`)?.classList.add('dirty');
}

// Editor conveniences: Tab indent, list continuation.
function onEditorKey(e) {
  const ta = el.editor;
  if (e.key === 'Tab') {
    e.preventDefault();
    const { selectionStart: s, selectionEnd: end } = ta;
    const lineStart = ta.value.lastIndexOf('\n', s - 1) + 1;
    if (e.shiftKey) {
      if (ta.value.slice(lineStart, lineStart + 2) === '  ') {
        ta.setRangeText('', lineStart, lineStart + 2, 'preserve');
      }
    } else if (s === end) {
      ta.setRangeText('  ', s, end, 'end');
    } else {
      ta.setRangeText('  ', lineStart, lineStart, 'preserve');
    }
    onEdit();
  } else if (e.key === 'Enter' && !e.shiftKey) {
    const s = ta.selectionStart;
    const lineStart = ta.value.lastIndexOf('\n', s - 1) + 1;
    const line = ta.value.slice(lineStart, s);
    const m = /^(\s*)([-*+]|\d+\.)\s(\[[ xX]\]\s)?/.exec(line);
    if (!m) return;
    e.preventDefault();
    if (line.trim() === m[0].trim()) { // empty item → end list
      ta.setRangeText('', lineStart, s, 'end');
    } else {
      const bullet = /\d+\./.test(m[2]) ? `${parseInt(m[2], 10) + 1}.` : m[2];
      ta.setRangeText(`\n${m[1]}${bullet} ${m[3] ? '[ ] ' : ''}`, s, ta.selectionEnd, 'end');
    }
    onEdit();
  }
}

// ---------- File tree ----------
function buildTree() {
  const root = { folders: new Map(), files: [] };
  const ensure = dir => dir.split('/').filter(Boolean).reduce((node, part, i, arr) => {
    if (!node.folders.has(part)) node.folders.set(part, { path: arr.slice(0, i + 1).join('/'), folders: new Map(), files: [] });
    return node.folders.get(part);
  }, root);
  state.folders.forEach(ensure);
  for (const p of state.notes.keys()) ensure(dirName(p)).files.push(p);
  return root;
}

export function renderTree() {
  const root = buildTree();
  const frag = document.createDocumentFragment();
  const walk = (node, container) => {
    [...node.folders.values()].sort((a, b) => a.path.localeCompare(b.path)).forEach(f => {
      const wrap = document.createElement('div');
      wrap.className = `tree-folder${state.openFolders.has(f.path) ? '' : ' closed'}`;
      const head = document.createElement('div');
      head.className = 'tree-item';
      head.dataset.folder = f.path;
      head.textContent = `${state.openFolders.has(f.path) ? '▾' : '▸'} ${f.path.split('/').pop()}`;
      const kids = document.createElement('div');
      kids.className = 'tree-children';
      wrap.append(head, kids);
      container.append(wrap);
      walk(f, kids);
    });
    node.files.sort((a, b) => baseName(a).localeCompare(baseName(b))).forEach(p => {
      const item = document.createElement('div');
      const n = state.notes.get(p);
      item.className = `tree-item${p === state.current ? ' active' : ''}${n.dirty ? ' dirty' : ''}`;
      item.dataset.path = p;
      item.draggable = true;
      item.textContent = `📄 ${baseName(p)}`;
      item.title = p;
      container.append(item);
    });
  };
  walk(root, frag);
  el.tree.replaceChildren(frag);
}

export function renderTags() {
  const counts = new Map();
  for (const tags of state.tags.values()) tags.forEach(t => counts.set(t, (counts.get(t) || 0) + 1));
  el.tags.replaceChildren(...[...counts].sort((a, b) => b[1] - a[1]).map(([t, c]) => {
    const s = document.createElement('span');
    s.className = 'tag-chip';
    s.dataset.tag = t;
    s.textContent = `#${t} ${c}`;
    return s;
  }));
}

// Context menu (right-click) for tree items.
function showMenu(x, y, items) {
  document.querySelector('.ctx-menu')?.remove();
  const m = document.createElement('div');
  m.className = 'ctx-menu';
  Object.assign(m.style, { position: 'fixed', left: `${x}px`, top: `${y}px`, zIndex: 100, background: 'var(--bg-3)', border: '1px solid var(--border)', borderRadius: '6px', padding: '4px', display: 'flex', flexDirection: 'column', gap: '2px' });
  for (const [label, fn] of items) {
    const b = document.createElement('button');
    b.textContent = label;
    b.style.textAlign = 'left';
    b.onclick = () => { m.remove(); fn(); };
    m.append(b);
  }
  document.body.append(m);
  setTimeout(() => document.addEventListener('click', () => m.remove(), { once: true }));
}

function wireTree() {
  el.tree.addEventListener('click', e => {
    const item = e.target.closest('.tree-item');
    if (!item) return;
    if (item.dataset.folder) {
      const f = item.dataset.folder;
      state.openFolders.has(f) ? state.openFolders.delete(f) : state.openFolders.add(f);
      renderTree();
    } else {
      openNote(item.dataset.path);
      if (window.innerWidth < 760) el.sidebar.classList.add('collapsed');
    }
  });
  el.tree.addEventListener('contextmenu', e => {
    const item = e.target.closest('.tree-item');
    e.preventDefault();
    if (!item) return showMenu(e.clientX, e.clientY, [['New note', () => createNote()], ['New folder', () => createFolder()]]);
    if (item.dataset.folder) {
      const f = item.dataset.folder;
      showMenu(e.clientX, e.clientY, [
        ['New note here', () => createNote(f)], ['New subfolder', () => createFolder(f)],
        ['Rename folder', () => renameFolder(f)], ['Delete folder', () => deleteFolder(f)],
      ]);
    } else {
      const p = item.dataset.path;
      showMenu(e.clientX, e.clientY, [
        ['Open', () => openNote(p)],
        ['Rename / move', () => { const np = prompt('New path (folder/name):', p.replace(/\.md$/i, '')); if (np) renameNote(p, sanitizeName(np)); }],
        ['Delete', () => deleteNote(p)],
      ]);
    }
  });
  // Drag notes onto folders (or empty space = root) to move them.
  el.tree.addEventListener('dragstart', e => { const p = e.target.dataset?.path; if (p) e.dataTransfer.setData('text/plain', p); });
  el.tree.addEventListener('dragover', e => { e.preventDefault(); });
  el.tree.addEventListener('drop', e => {
    e.preventDefault();
    const p = e.dataTransfer.getData('text/plain');
    if (!p || !state.notes.has(p)) return;
    const target = e.target.closest('.tree-item');
    const dir = target?.dataset.folder ?? (target?.dataset.path ? dirName(target.dataset.path) : '');
    renameNote(p, joinPath(dir, `${baseName(p)}.md`), { updateLinks: false });
  });
}

// ---------- Preview interactions ----------
function wirePreview() {
  el.preview.addEventListener('click', e => {
    const link = e.target.closest('a.wikilink');
    if (link) { e.preventDefault(); openOrCreate(link.dataset.target); return; }
    const tag = e.target.closest('.tag');
    if (tag) { features.searchFor(`#${tag.dataset.tag}`); return; }
    const a = e.target.closest('a[href]');
    if (a && /^https?:/.test(a.getAttribute('href'))) { e.preventDefault(); window.open(a.href, '_blank', 'noopener'); }
  });
  el.preview.addEventListener('change', e => {
    if (e.target.type !== 'checkbox') return;
    const idx = +e.target.dataset.idx;
    let i = -1;
    el.editor.value = el.editor.value.replace(/^(\s*(?:[-*+]|\d+\.)\s)\[([ xX])\]/gm, (m, pre, c) => (++i === idx ? `${pre}[${c === ' ' ? 'x' : ' '}]` : m));
    onEdit();
  });
}

// ---------- Modes / theme ----------
export async function setMode(mode) {
  el.workspace.className = `mode-${mode}`;
  document.querySelectorAll('.mode-switch button').forEach(b => b.classList.toggle('active', b.dataset.mode === mode));
  await db.setMeta('mode', mode);
}
export function applyTheme(theme) { document.documentElement.dataset.theme = theme || 'dark'; }

// ---------- Sync ----------
const syncer = new Syncer((kind, text) => {
  el.status.className = kind;
  el.status.textContent = text;
});
let syncTimer = null;
function scheduleSync() { clearTimeout(syncTimer); syncTimer = setTimeout(runSync, 5000); }

export async function runSync() {
  clearTimeout(syncTimer);
  await flushSave();
  const res = await syncer.sync();
  // Refresh UI from DB (dirty flags, pulled changes).
  const cur = state.current;
  const cursor = el.editor.selectionStart;
  const beforeContent = el.editor.value;
  await loadAll();
  if (cur && state.notes.has(cur)) {
    const n = state.notes.get(cur);
    if (pendingSave) {
      renderBacklinks(); // user typed during sync — never clobber the editor
    } else {
      if (n.content !== beforeContent) {
        el.editor.value = n.content;
        el.editor.selectionStart = el.editor.selectionEnd = Math.min(cursor, n.content.length);
      }
      showNote(n);
    }
  } else if (cur) {
    state.current = null; showNote(null);
  }
  if (res?.conflicts) alert(`${res.conflicts} note(s) were edited on another device too. Your local version was saved as a "(conflict …)" copy.`);
  return res;
}

// ---------- Daily note ----------
export function openDaily() {
  const d = new Date();
  const name = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const p = `Daily/${name}.md`;
  if (state.notes.has(p)) return openNote(p);
  return createNote('Daily', name, `# ${d.toDateString()}\n\n## Tasks\n- [ ] \n\n## Notes\n`);
}

// ---------- Boot ----------
let features;

async function boot() {
  const settings = await db.getMeta('settings', {});
  applyTheme(settings.theme);
  await loadAll();

  if (state.notes.size === 0 && !(await db.getMeta('welcomed'))) {
    await writeNote('Welcome.md', `# Welcome to VaultNotes 👋\n\nA local-first markdown notes app that syncs through **your own GitHub repo**.\n\n- Link notes with [[Getting Started]] — click to create it.\n- Tag notes with #ideas or #todo\n- Press **Ctrl/Cmd+O** to jump to any note, **Ctrl/Cmd+N** for a new one.\n- Press **Ctrl/Cmd+E** to toggle preview, **Ctrl/Cmd+S** to sync.\n- Open ⚙ **Settings** to connect GitHub sync.\n\n- [ ] Connect sync\n- [ ] Install as an app (browser menu → Install)\n`);
    await db.setMeta('welcomed', true);
    await loadAll();
  }

  wireTree();
  wirePreview();
  el.editor.addEventListener('input', onEdit);
  el.editor.addEventListener('keydown', onEditorKey);
  el.title.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); el.editor.focus(); } if (e.key === 'Escape') { el.title.value = baseName(state.current || ''); el.editor.focus(); } });
  el.title.addEventListener('change', () => {
    const name = sanitizeName(el.title.value.replace(/\//g, '-'));
    if (state.current && name) renameNote(state.current, joinPath(dirName(state.current), `${name}.md`));
    else el.title.value = baseName(state.current || '');
  });
  document.querySelectorAll('.mode-switch button').forEach(b => b.addEventListener('click', () => setMode(b.dataset.mode)));
  $('#btn-new-note').onclick = () => createNote(state.current ? dirName(state.current) : '');
  $('#btn-empty-new').onclick = () => createNote();
  $('#btn-new-folder').onclick = () => createFolder();
  $('#btn-daily').onclick = openDaily;
  $('#btn-delete').onclick = () => state.current && deleteNote(state.current);
  $('#btn-sync').onclick = runSync;
  $('#btn-toggle-sidebar').onclick = () => el.sidebar.classList.toggle('collapsed');

  features = initFeatures({ state, resolve, openNote, openOrCreate, createNote, runSync, applyTheme, backlinksOf, baseName, dirName, loadAll });

  document.addEventListener('keydown', e => {
    const mod = e.ctrlKey || e.metaKey;
    if (!mod) return;
    const k = e.key.toLowerCase();
    if (k === 'n' && !e.shiftKey) { e.preventDefault(); createNote(state.current ? dirName(state.current) : ''); }
    else if (k === 'o' || k === 'p') { e.preventDefault(); features.openSwitcher(); }
    else if (k === 'e') { e.preventDefault(); setMode(el.workspace.classList.contains('mode-preview') ? 'split' : 'preview'); }
    else if (k === 's') { e.preventDefault(); runSync(); }
    else if (k === 'f' && e.shiftKey) { e.preventDefault(); $('#search').focus(); }
    else if (k === 'g' && e.shiftKey) { e.preventDefault(); features.openGraph(); }
  });

  await setMode(await db.getMeta('mode', window.innerWidth < 760 ? 'edit' : 'split'));
  const last = await db.getMeta('lastOpen');
  if (last && state.notes.has(last)) await openNote(last);
  else if (state.notes.size) await openNote([...state.notes.keys()][0]);
  else showNote(null);

  // Sync triggers
  window.addEventListener('beforeunload', () => { flushSave(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushSave(); else runSync(); });
  window.addEventListener('online', runSync);
  setInterval(async () => {
    const s = await db.getMeta('settings', {});
    if (s.autosync !== false && document.visibilityState === 'visible') runSync();
  }, 60000);
  runSync();

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch(err => console.warn('SW registration failed', err));
  }
}

boot();

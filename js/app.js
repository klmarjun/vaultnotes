// VaultNotes — main application (state, file tree, editor, preview).
import { db } from './db.js';
import { render, setResolver, extractLinks, extractTags } from './markdown.js';
import { Syncer } from './sync.js';
import { initFeatures } from './features.js';
import { ask, confirmBox, alertBox, toast, esc } from './ui.js';
import { initAttachments, fileIcon } from './attachments.js';
import { taskStore, startReminders } from './tasks.js';
import { initTasksView } from './tasks-view.js';
import { initExtras } from './extras.js';
import { initFormatting } from './format.js';
import { initQA } from './qa.js';
import { initEditor } from './editor.js';
import { highlightIn } from './codehl.js';
import { hooks as liveHooks } from './livepreview.js';

const $ = sel => document.querySelector(sel);
const el = {
  tree: $('#file-tree'), editor: $('#editor'), preview: $('#preview'), title: $('#note-title'),
  workspace: $('#workspace'), backlinks: $('#backlink-list'), tags: $('#tag-list'),
  status: $('#sync-status'), words: $('#word-count'), empty: $('#empty-state'), sidebar: $('#sidebar'),
};

// ---------- State ----------
export const state = {
  notes: new Map(),      // path -> note (non-deleted)
  files: new Map(),      // path -> attachment metadata (non-deleted)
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

let attachments, tasksView, extras, features, office;

// 🏢 Office workspace is opt-in and loaded on demand.
export async function enableOffice(api) {
  if (office) return office;
  const mod = await import('./office/office.js');
  office = await mod.initOffice(api);
  return office;
}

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
// Links to non-note files (e.g. [[report.pdf]]) resolve to attachments.
const resolveFileLink = t => (/\.(?!md$)[a-z0-9]{1,5}$/i.test(t.trim()) ? attachments?.resolveFile(t) : null);
setResolver(resolve, resolveFileLink);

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
  const all = await db.allNotes();
  const notes = all.filter(n => n.kind !== 'file');
  state.notes = new Map(notes.map(n => [n.path, n]));
  state.files = new Map(all.filter(n => n.kind === 'file').map(n => [n.path, n]));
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
  tasksView?.hide();
  office?.hide();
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
  if (state.notes.has(newPath)) { await alertBox('Name already used', `"${newPath}" already exists.`); el.title.value = baseName(oldPath); return oldPath; }
  await flushSave();
  const note = state.notes.get(oldPath);
  await writeNote(newPath, note.content);
  await removeNote(oldPath);

  const oldName = baseName(oldPath), newName = baseName(newPath);
  if (updateLinks && oldName !== newName) {
    const escRe = oldName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(!?)\\[\\[(?:[^\\]|#]*/)?${escRe}(#[^\\]|]*)?(\\|[^\\]]*)?\\]\\]`, 'gi');
    for (const n of [...state.notes.values()]) {
      if (!re.test(n.content)) continue;
      re.lastIndex = 0;
      await writeNote(n.path, n.content.replace(re, (_, bang, h = '', a = '') => `${bang}[[${newName}${h}${a}]]`));
    }
  }
  // Keep linked tasks pointing at the note.
  for (const t of taskStore.list().filter(x => x.note === oldPath)) await taskStore.save({ ...t, note: newPath });
  extras?.renameStar(oldPath, newPath);
  rebuildNameIndex();
  if (state.current === oldPath) state.current = newPath;
  renderTree(); renderTags();
  if (state.current) await openNote(state.current);
  scheduleSync();
  return newPath;
}

export async function deleteNote(path, ask = true) {
  if (ask && !(await confirmBox('Delete note?', `"${baseName(path)}" will be deleted on all your devices. (You can still recover it from version history on GitHub.)`, { okText: 'Delete', danger: true }))) return;
  await removeNote(path);
  rebuildNameIndex();
  if (state.current === path) { state.current = null; showNote(null); }
  renderTree(); renderTags();
  scheduleSync();
}

export async function createFolder(parent = '') {
  const name = sanitizeName(await ask(parent ? `New folder in "${parent}"` : 'New folder', { label: 'Folder name', placeholder: 'e.g. Work', okText: 'Create' }) || '');
  if (!name) return;
  const path = joinPath(parent, name);
  state.folders.add(path);
  state.openFolders.add(path);
  if (parent) state.openFolders.add(parent);
  await saveFolders();
  renderTree();
}

async function renameFolder(oldDir) {
  const name = sanitizeName(await ask('Rename folder', { label: 'New name', value: oldDir.split('/').pop(), okText: 'Rename' }) || '');
  if (!name) return;
  const newDir = joinPath(dirName(oldDir), name);
  if (newDir === oldDir) return;
  for (const p of [...state.notes.keys()]) {
    if (p.startsWith(`${oldDir}/`)) await renameNote(p, newDir + p.slice(oldDir.length), { updateLinks: false });
  }
  for (const p of [...state.files.keys()]) {
    if (p.startsWith(`${oldDir}/`)) await attachments.renameFile(p, newDir + p.slice(oldDir.length));
  }
  state.folders = new Set([...state.folders].map(f => (f === oldDir || f.startsWith(`${oldDir}/`) ? newDir + f.slice(oldDir.length) : f)));
  if (state.openFolders.has(oldDir)) state.openFolders.add(newDir);
  await saveFolders();
  renderTree();
}

async function deleteFolder(dir) {
  const inside = [...state.notes.keys()].filter(p => p.startsWith(`${dir}/`));
  const files = [...state.files.keys()].filter(p => p.startsWith(`${dir}/`));
  const count = inside.length + files.length;
  if (!(await confirmBox('Delete folder?', `Delete "${dir}"${count ? ` and everything in it (${inside.length} note(s), ${files.length} file(s))` : ''}?`, { okText: 'Delete', danger: true }))) return;
  for (const p of inside) await deleteNote(p, false);
  for (const p of files) await attachments.deleteFile(p);
  state.folders = new Set([...state.folders].filter(f => f !== dir && !f.startsWith(`${dir}/`)));
  await saveFolders();
  renderTree();
}

async function moveNotePrompt(p) {
  const np = await ask('Rename / move note', { label: 'Path (folder/name)', value: p.replace(/\.md$/i, ''), okText: 'Move', message: 'Use <code>/</code> to put it in a folder, e.g. <code>Work/Meeting</code>.' });
  if (np) renameNote(p, sanitizeName(np));
}

// ---------- Editor ----------
let saveTimer = null;
let pendingSave = null;

export async function openNote(path) {
  await flushSave();
  tasksView?.hide();
  office?.hide();
  state.current = path;
  const dir = dirName(path);
  dir.split('/').reduce((acc, part) => { if (part) { acc = joinPath(acc, part); state.openFolders.add(acc); } return acc; }, '');
  showNote(state.notes.get(path) || null);
  await db.setMeta('lastOpen', path);
  renderTree();
  if (window.innerWidth < 760) el.sidebar.classList.add('collapsed');
}

let shownPath = null;
function showNote(note) {
  el.empty.classList.toggle('hidden', !!note);
  el.editor.disabled = !note;
  el.title.disabled = !note;
  if (!note) {
    el.editor.value = ''; el.title.value = ''; el.preview.innerHTML = ''; el.backlinks.innerHTML = ''; el.words.textContent = '';
    extras?.onNoteChange();
    return;
  }
  if (el.editor.value !== note.content) el.editor.value = note.content;
  // New note opened → fresh undo history (so Ctrl+Z can't bring back another note's text)
  if (shownPath !== note.path) { shownPath = note.path; el.editor.__resetHistory?.(); }
  el.title.value = baseName(note.path);
  el.title.title = note.path;
  renderPreview();
  renderBacklinks();
  extras?.onNoteChange();
}

let previewSeq = 0;
function renderPreview() {
  const seq = ++previewSeq;
  el.preview.innerHTML = render(el.editor.value);
  el.preview.querySelectorAll('input[type=checkbox]').forEach((cb, i) => {
    cb.disabled = false;
    cb.dataset.idx = i;
    cb.closest('li')?.classList.add('task');
  });
  if (attachments && seq === previewSeq) attachments.hydrate(el.preview);
  highlightIn(el.preview); // colour ```code blocks
  const words = (el.editor.value.match(/\S+/g) || []).length;
  el.words.textContent = `${words} words · ${el.editor.value.length} chars · ~${Math.max(1, Math.round(words / 220))} min read`;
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

let previewTimer = null;
function onEdit() {
  if (!state.current) return;
  clearTimeout(previewTimer);
  previewTimer = setTimeout(renderPreview, 120);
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

// Editor conveniences: Tab indent, list continuation, formatting shortcuts.
function wrapSelection(before, after = before) {
  const ta = el.editor;
  const { selectionStart: s, selectionEnd: e } = ta;
  const sel = ta.value.slice(s, e);
  ta.setRangeText(`${before}${sel}${after}`, s, e, 'select');
  if (!sel) ta.setSelectionRange(s + before.length, s + before.length);
  onEdit();
}

function onEditorKey(e) {
  const ta = el.editor;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && !e.shiftKey && e.key.toLowerCase() === 'b') { e.preventDefault(); return wrapSelection('**'); }
  if (mod && !e.shiftKey && e.key.toLowerCase() === 'i') { e.preventDefault(); return wrapSelection('*'); }
  if (mod && !e.shiftKey && e.key.toLowerCase() === 'k') { e.preventDefault(); return wrapSelection('[[', ']]'); }
  if (mod && e.key === 'Enter') { // toggle checkbox on current line
    e.preventDefault();
    const s = ta.selectionStart;
    const ls = ta.value.lastIndexOf('\n', s - 1) + 1;
    let le = ta.value.indexOf('\n', s); if (le < 0) le = ta.value.length;
    const line = ta.value.slice(ls, le);
    const nl = /\[ \]/.test(line) ? line.replace('[ ]', '[x]') : /\[[xX]\]/.test(line) ? line.replace(/\[[xX]\]/, '[ ]') : line.replace(/^(\s*)(?:[-*+]\s)?/, '$1- [ ] ');
    ta.setRangeText(nl, ls, le, 'end');
    return onEdit();
  }
  if (e.key === 'Tab') {
    e.preventDefault();
    const { selectionStart: s, selectionEnd: end } = ta;
    const lineStart = ta.value.lastIndexOf('\n', s - 1) + 1;
    if (e.shiftKey) {
      if (ta.value.slice(lineStart, lineStart + 2) === '  ') ta.setRangeText('', lineStart, lineStart + 2, 'preserve');
    } else if (s === end) {
      ta.setRangeText('  ', s, end, 'end');
    } else {
      ta.setRangeText('  ', lineStart, lineStart, 'preserve');
    }
    onEdit();
  } else if (e.key === 'Enter' && !e.shiftKey && !mod) {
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
  for (const p of state.files.keys()) ensure(dirName(p)).files.push(p);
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
    const isNoteP = p => state.notes.has(p);
    node.files.sort((a, b) => (isNoteP(b) - isNoteP(a)) || a.split('/').pop().localeCompare(b.split('/').pop())).forEach(p => {
      const item = document.createElement('div');
      const n = state.notes.get(p) || state.files.get(p);
      const isFile = !state.notes.has(p);
      item.className = `tree-item${p === state.current ? ' active' : ''}${n.dirty ? ' dirty' : ''}${isFile ? ' tree-file' : ''}`;
      item.dataset[isFile ? 'file' : 'path'] = p;
      item.draggable = true;
      item.textContent = isFile ? `${fileIcon(p)} ${p.split('/').pop()}` : `📄 ${baseName(p)}`;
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
  for (const [label, fn] of items) {
    const b = document.createElement('button');
    b.textContent = label;
    b.onclick = () => { m.remove(); fn(); };
    m.append(b);
  }
  document.body.append(m);
  const r = m.getBoundingClientRect();
  m.style.left = `${Math.min(x, innerWidth - r.width - 8)}px`;
  m.style.top = `${Math.min(y, innerHeight - r.height - 8)}px`;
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
    } else if (item.dataset.file) {
      attachments.openViewer(item.dataset.file);
    } else {
      openNote(item.dataset.path);
    }
  });
  el.tree.addEventListener('contextmenu', e => {
    const item = e.target.closest('.tree-item');
    e.preventDefault();
    if (!item) return showMenu(e.clientX, e.clientY, [['📄 New note', () => createNote()], ['📁 New folder', () => createFolder()], ['📋 New from template', () => extras.newFromTemplate()]]);
    if (item.dataset.folder) {
      const f = item.dataset.folder;
      showMenu(e.clientX, e.clientY, [
        ['📄 New note here', () => createNote(f)], ['📁 New subfolder', () => createFolder(f)],
        ['✏️ Rename folder', () => renameFolder(f)], ['🗑 Delete folder', () => deleteFolder(f)],
      ]);
    } else if (item.dataset.file) {
      const p = item.dataset.file;
      showMenu(e.clientX, e.clientY, [
        ['👁 Open', () => attachments.openViewer(p)],
        ['🔗 Insert into current note', () => { if (state.current) { el.editor.focus(); el.editor.setRangeText(`![[${p.split('/').pop()}]]`, el.editor.selectionStart, el.editor.selectionEnd, 'end'); onEdit(); } }],
        ['🗑 Delete', async () => { if (await confirmBox('Delete attachment?', `${p} will be deleted on all devices.`, { okText: 'Delete', danger: true })) { await attachments.deleteFile(p); rerender(); } }],
      ]);
    } else {
      const p = item.dataset.path;
      showMenu(e.clientX, e.clientY, [
        ['📄 Open', () => openNote(p)],
        ['✏️ Rename / move', () => moveNotePrompt(p)],
        ['✅ Add task for this note', () => tasksView.newTask({ note: p })],
        ['🗑 Delete', () => deleteNote(p)],
      ]);
    }
  });
  // Drag notes/files onto folders (or empty space = root) to move them. Drop files from your computer to attach.
  el.tree.addEventListener('dragstart', e => { const p = e.target.dataset?.path || e.target.dataset?.file; if (p) e.dataTransfer.setData('text/vault-path', p); });
  el.tree.addEventListener('dragover', e => { e.preventDefault(); });
  el.tree.addEventListener('drop', async e => {
    e.preventDefault();
    const target = e.target.closest('.tree-item');
    const dir = target?.dataset.folder ?? (target?.dataset.path || target?.dataset.file ? dirName(target.dataset.path || target.dataset.file) : '');
    if (e.dataTransfer.files?.length) {
      const paths = await attachments.addFiles([...e.dataTransfer.files]);
      for (const p of paths) if (dirName(p) !== dir && dir) await attachments.renameFile(p, joinPath(dir, p.split('/').pop()));
      toast(`📎 Added ${paths.length} file(s)`);
      return;
    }
    const p = e.dataTransfer.getData('text/vault-path');
    if (!p) return;
    if (state.notes.has(p)) renameNote(p, joinPath(dir, `${baseName(p)}.md`), { updateLinks: false });
    else if (state.files.has(p)) { await attachments.renameFile(p, joinPath(dir, p.split('/').pop())); }
  });
}

// ---------- Preview interactions ----------
function wirePreview() {
  el.preview.addEventListener('click', e => {
    const file = e.target.closest('[data-file]');
    if (file) { e.preventDefault(); attachments.openViewer(file.dataset.file); return; }
    const link = e.target.closest('a.wikilink');
    if (link) { e.preventDefault(); openOrCreate(link.dataset.target); return; }
    const tag = e.target.closest('.tag');
    if (tag) { features.searchFor(`#${tag.dataset.tag}`); return; }
    const a = e.target.closest('a[href]');
    if (a && /^https?:/.test(a.getAttribute('href'))) { e.preventDefault(); window.open(a.href, '_blank', 'noopener'); }
  });
  el.preview.addEventListener('change', e => {
    if (e.target.type !== 'checkbox' || e.target.closest('.embed-note')) return;
    const idx = +e.target.dataset.idx;
    let i = -1;
    el.editor.value = el.editor.value.replace(/^(\s*(?:[-*+]|\d+\.)\s)\[([ xX])\]/gm, (m, pre, c) => (++i === idx ? `${pre}[${c === ' ' ? 'x' : ' '}]` : m));
    onEdit();
  });
}

// ---------- Modes / theme ----------
// Modes: live (Obsidian-style Live Preview), source (plain Markdown), split (source + reading), preview (reading view)
export async function setMode(mode) {
  if (mode === 'edit' || !['live', 'source', 'split', 'preview'].includes(mode)) mode = 'live';
  el.workspace.className = `mode-${mode}`;
  el.editor.__setLive?.(mode === 'live');
  document.querySelectorAll('#toolbar .mode-switch button').forEach(b => b.classList.toggle('active', b.dataset.mode === mode));
  if (mode === 'preview') renderPreview();
  await db.setMeta('mode', mode);
}
export function applyTheme(theme) {
  document.documentElement.dataset.theme = theme || 'dark';
  document.querySelector('meta[name=theme-color]').content = theme === 'light' ? '#ffffff' : '#1e1e2e';
}

// ---------- Sync ----------
const syncer = new Syncer((kind, text) => {
  el.status.className = kind;
  el.status.textContent = text;
});
let syncTimer = null;
export function scheduleSync() { clearTimeout(syncTimer); syncTimer = setTimeout(runSync, 5000); }

export async function runSync() {
  clearTimeout(syncTimer);
  await flushSave();
  const res = await syncer.sync();
  if (res?.tasksChanged) await taskStore.load();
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
  if (res?.conflicts) {
    toast(`⚠ ${res.conflicts} item(s) were changed on another device too. Your version was kept as a "(conflict …)" copy next to the original.`, { kind: 'warn', timeout: 12000 });
  }
  return res;
}

// Re-render current note (e.g. after attachments change).
export function rerender() { renderTree(); if (state.current && !tasksView?.isOpen()) renderPreview(); }

// ---------- Daily note ----------
export function openDaily() {
  const d = new Date();
  const name = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const p = `Daily/${name}.md`;
  if (state.notes.has(p)) return openNote(p);
  const body = extras.dailyTemplate() ?? `# ${d.toDateString()}\n\n## 🎯 Top 3 today\n1. \n2. \n3. \n\n## Tasks\n- [ ] \n\n## Notes\n`;
  return createNote('Daily', name, body);
}

// ---------- Reminders ----------
function fireReminder(t) {
  const when = tasksView.dueLabel(t);
  const title = `⏰ ${t.title}`;
  const bodyText = [when && `Due ${when}`, t.assignee && `👤 ${t.assignee}`].filter(Boolean).join(' · ');
  if ('Notification' in window && Notification.permission === 'granted') {
    try {
      const n = new Notification(title, { body: bodyText, tag: t.id, icon: 'icons/icon.svg', requireInteraction: true });
      n.onclick = () => { window.focus(); tasksView.editTask(taskStore.get(t.id) || t); n.close(); };
    } catch { /* some browsers need SW notifications */ }
  }
  const snooze = mins => { const cur = taskStore.get(t.id); if (cur) taskStore.save({ ...cur, snoozeUntil: new Date(Date.now() + mins * 60000).toISOString() }); };
  toast(`<b>${esc(title)}</b><br><small>${esc(bodyText)}</small>`, {
    kind: 'reminder', timeout: 0,
    actions: [['✅ Done', () => tasksView.toggleDone(t.id, true)], ['💤 10 min', () => snooze(10)], ['1 hour', () => snooze(60)], ['Tomorrow', () => snooze(24 * 60)], ['Open', () => tasksView.editTask(taskStore.get(t.id) || t)]],
  });
}

// ---------- Boot ----------
const step = s => { window.__vnStep = s; };

async function boot() {
  step('starting the editor');
  initEditor(); // CodeMirror, mirrored with the #editor textarea (must run before any note is shown)
  step('opening local storage on this device');
  const settings = await db.getMeta('settings', {});
  applyTheme(settings.theme);
  step('loading tasks');
  await taskStore.load();
  step('loading notes');
  await loadAll();

  if (state.notes.size === 0 && !(await db.getMeta('welcomed'))) {
    await writeNote('Welcome.md', `# Welcome to VaultNotes 👋\n\nA local-first markdown notes app that syncs through **your own GitHub repo**.\n\n- Link notes with [[Getting Started]] — click to create it.\n- Tag notes with #ideas or #todo\n- Press **Ctrl/Cmd+O** to jump to any note, **Ctrl/Cmd+N** for a new one.\n- Press **Ctrl/Cmd+E** to toggle preview, **Ctrl/Cmd+S** to sync.\n- Open ⚙ **Settings** to connect GitHub sync.\n\n- [ ] Connect sync\n- [ ] Install as an app (browser menu → Install)\n`);
    await db.setMeta('welcomed', true);
    await loadAll();
  }

  const api = {
    state, resolve, openNote, openOrCreate, createNote, runSync, applyTheme, backlinksOf, baseName, dirName, loadAll,
    writeNote, scheduleSync, flushSave, syncer, rerender,
    refreshTree: renderTree,
    reindex: () => { rebuildNameIndex(); renderTree(); renderTags(); },
  };
  step('starting the interface');
  attachments = initAttachments(api);
  tasksView = initTasksView(api);
  api.tasksView = tasksView;
  extras = initExtras(api);
  api.enableOffice = () => enableOffice(api);
  api.officeEnabled = () => !!office;
  features = initFeatures(api);
  initFormatting(api);
  api.qa = initQA(api); // THM questions & answers
  // Live Preview: clicking [[links]] / web links / embeds inside the editor
  liveHooks.openLink = target => {
    const f = /\.(?!md$)[a-z0-9]{1,5}$/i.test(target) && attachments.resolveFile(target);
    if (f) attachments.openViewer(f); else openOrCreate(target);
  };
  liveHooks.hydrate = container => attachments.hydrate(container);
  liveHooks.openTag = tag => features.searchFor(`#${tag}`);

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
  document.querySelectorAll('#toolbar .mode-switch button').forEach(b => b.addEventListener('click', () => setMode(b.dataset.mode)));
  $('#btn-new-note').onclick = () => createNote(state.current ? dirName(state.current) : '');
  $('#btn-empty-new').onclick = () => createNote();
  $('#btn-new-folder').onclick = () => createFolder();
  $('#btn-daily').onclick = openDaily;
  $('#btn-delete').onclick = () => state.current && deleteNote(state.current);
  $('#btn-sync').onclick = runSync;
  $('#btn-toggle-sidebar').onclick = () => el.sidebar.classList.toggle('collapsed');
  $('#btn-toggle-sidebar-t').onclick = () => el.sidebar.classList.toggle('collapsed');

  document.addEventListener('keydown', e => {
    // Alt/Option shortcuts (use e.code so they work on Mac too)
    if (e.altKey && !e.ctrlKey && !e.metaKey) {
      if (e.code === 'KeyT') { e.preventDefault(); tasksView.isOpen() ? tasksView.hide() : tasksView.show(); return; }
      if (e.code === 'KeyN') { e.preventDefault(); tasksView.newTask(state.current && !tasksView.isOpen() ? { note: state.current } : {}); return; }
      if (e.code === 'KeyD') { e.preventDefault(); openDaily(); return; }
    }
    const mod = e.ctrlKey || e.metaKey;
    if (!mod || document.querySelector('dialog[open]')) return;
    const k = e.key.toLowerCase();
    if (k === 'n' && !e.shiftKey) { e.preventDefault(); createNote(state.current ? dirName(state.current) : ''); }
    else if (k === 'o' || k === 'p') { e.preventDefault(); features.openSwitcher(); }
    else if (k === 'e') { e.preventDefault(); setMode(el.workspace.classList.contains('mode-preview') ? 'live' : 'preview'); }
    else if (k === 's') { e.preventDefault(); runSync(); }
    else if (k === 'f' && e.shiftKey) { e.preventDefault(); $('#search').focus(); }
    else if (k === 'g' && e.shiftKey) { e.preventDefault(); features.openGraph(); }
  });

  step('opening your last note');
  await setMode(await db.getMeta('mode', 'live'));
  const lastView = await db.getMeta('view');
  const last = await db.getMeta('lastOpen');
  if (last && state.notes.has(last)) await openNote(last);
  else if (state.notes.size) await openNote([...state.notes.keys()][0]);
  else showNote(null);
  if (lastView === 'tasks') tasksView.show();
  tasksView.render();

  // Optional Office workspace: loaded in the background so it can never block startup.
  if (settings.officeEnabled) {
    enableOffice(api)
      .then(o => { if (/^office-/.test(lastView || '') && !o.isOpen()) o.show(lastView.slice(7)); })
      .catch(e => { console.error('Office workspace failed to load', e); toast(`Office workspace failed to load: ${esc(e.message || String(e))}`, { kind: 'bad', timeout: 10000 }); });
  }

  // Tasks edits → sync soon
  taskStore.addEventListener('edited', scheduleSync);
  startReminders(fireReminder);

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
    navigator.serviceWorker.register('sw.js').then(reg => {
      reg.addEventListener('updatefound', () => {
        const nw = reg.installing;
        nw?.addEventListener('statechange', () => {
          if (nw.state === 'installed' && navigator.serviceWorker.controller) {
            toast('✨ A new version of VaultNotes is available.', { timeout: 0, actions: [['Reload now', () => location.reload()]] });
          }
        });
      });
    }).catch(err => console.warn('SW registration failed', err));
  }
}

boot().then(() => {
  window.__vnBooted = true;
  sessionStorage.removeItem('vn-autofix');
  document.getElementById('boot-banner').hidden = true;
});

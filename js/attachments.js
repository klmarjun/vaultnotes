// Attachments (Obsidian-style): files live in the vault (default folder "attachments/"),
// are embedded with ![[file.png]] (or ![[file.png|300]] for width), and sync to GitHub as binary files.
import { db } from './db.js';
import { mimeOf, MAX_FILE_MB } from './sync.js';
import { render } from './markdown.js';
import { esc, toast, panel, confirmBox, ask } from './ui.js';

const urls = new Map(); // path -> { key, url }
const pad = n => String(n).padStart(2, '0');

export const isImage = p => /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i.test(p);
export const isAudio = p => /\.(mp3|wav|m4a|ogg|flac)$/i.test(p);
export const isVideo = p => /\.(mp4|webm|mov)$/i.test(p);
export const isPdf = p => /\.pdf$/i.test(p);
export function fileIcon(p) {
  if (isImage(p)) return '🖼';
  if (isPdf(p)) return '📕';
  if (isAudio(p)) return '🎵';
  if (isVideo(p)) return '🎬';
  if (/\.(docx?|odt|rtf)$/i.test(p)) return '📝';
  if (/\.(xlsx?|csv|ods)$/i.test(p)) return '📊';
  if (/\.(pptx?|key)$/i.test(p)) return '📽';
  if (/\.(zip|rar|7z|tar|gz)$/i.test(p)) return '🗜';
  return '📎';
}
export const fmtSize = b => (b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(1)} KB` : `${(b / 1048576).toFixed(1)} MB`);

export function initAttachments(app) {
  const { state } = app;

  async function folder() {
    const s = await db.getMeta('settings', {});
    return (s.attachmentFolder || 'attachments').replace(/^\/+|\/+$/g, '');
  }

  function uniqueFilePath(dir, name) {
    const dot = name.lastIndexOf('.');
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : '';
    let p = dir ? `${dir}/${name}` : name, i = 1;
    while (state.files.has(p) || state.notes.has(p)) p = `${dir ? `${dir}/` : ''}${stem} ${i++}${ext}`;
    return p;
  }

  // Save File objects into the vault. Returns created paths.
  async function addFiles(files) {
    const dir = await folder();
    const out = [];
    for (const file of files) {
      if (file.size > MAX_FILE_MB * 1048576) { toast(`"${esc(file.name)}" is larger than ${MAX_FILE_MB} MB and was skipped.`, { kind: 'bad' }); continue; }
      let name = (file.name || '').replace(/[\\/:*?"<>|#^[\]]/g, '-').trim();
      if (!name || /^image\.(png|jpe?g|gif|webp)$/i.test(name)) { // pasted screenshot
        const d = new Date();
        const ext = (file.type.split('/')[1] || 'png').replace('jpeg', 'jpg').replace('svg+xml', 'svg');
        name = `Pasted image ${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.${ext}`;
      }
      const path = uniqueFilePath(dir, name);
      const bytes = await file.arrayBuffer();
      await saveFile(path, bytes);
      out.push(path);
    }
    if (out.length) { app.refreshTree(); app.scheduleSync(); }
    return out;
  }

  async function saveFile(path, bytes) {
    const existing = await db.getNote(path);
    await db.putBytes(path, bytes);
    const rec = { path, kind: 'file', size: bytes.byteLength, mime: mimeOf(path), sha: existing?.sha ?? null, updatedAt: Date.now(), dirty: true, deleted: false };
    await db.putNote(rec);
    state.files.set(path, rec);
    urls.delete(path);
    return rec;
  }

  async function deleteFile(path) {
    const rec = await db.getNote(path);
    if (rec?.sha) await db.putNote({ ...rec, deleted: true, dirty: true, updatedAt: Date.now() });
    else await db.deleteNoteRecord(path);
    await db.deleteBytes(path);
    state.files.delete(path);
    urls.delete(path);
    app.refreshTree(); app.scheduleSync();
  }

  async function renameFile(oldPath, newPath) {
    if (oldPath === newPath) return oldPath;
    if (state.files.has(newPath) || state.notes.has(newPath)) { toast(`"${esc(newPath)}" already exists.`, { kind: 'bad' }); return oldPath; }
    const bytes = await db.getBytes(oldPath);
    await saveFile(newPath, bytes);
    await deleteFile(oldPath);
    // Update embeds/links in notes
    const oldName = oldPath.split('/').pop(), newName = newPath.split('/').pop();
    const re = new RegExp(`(!?\\[\\[)(?:[^\\]|]*/)?${oldName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\|[^\\]]*)?\\]\\]`, 'g');
    for (const n of [...state.notes.values()]) {
      if (re.test(n.content)) { re.lastIndex = 0; await app.writeNote(n.path, n.content.replace(re, (_, pre, alias = '') => `${pre}${newName}${alias}]]`)); }
      re.lastIndex = 0;
    }
    app.refreshTree();
    return newPath;
  }

  // Resolve a link target to an attachment path.
  function resolveFile(target) {
    const t = target.trim().replace(/^\.?\//, '');
    if (state.files.has(t)) return t;
    const name = t.split('/').pop().toLowerCase();
    for (const p of state.files.keys()) if (p.split('/').pop().toLowerCase() === name) return p;
    return null;
  }

  async function urlFor(path) {
    const rec = state.files.get(path);
    if (!rec) return null;
    const key = `${rec.updatedAt}:${rec.sha}`;
    const cached = urls.get(path);
    if (cached?.key === key) return cached.url;
    const bytes = await db.getBytes(path);
    if (!bytes) return null;
    if (cached) URL.revokeObjectURL(cached.url);
    const url = URL.createObjectURL(new Blob([bytes], { type: rec.mime || mimeOf(path) }));
    urls.set(path, { key, url });
    return url;
  }

  function mediaHtml(path, url, width) {
    const w = width ? ` style="width:${Number(width)}px;max-width:100%"` : '';
    const name = esc(path.split('/').pop());
    if (isImage(path)) return `<img src="${url}" alt="${name}"${w} data-file="${esc(path)}" class="embed-img" />`;
    if (isPdf(path)) return `<div class="embed-pdf"><iframe src="${url}" title="${name}"></iframe><a class="file-link" data-file="${esc(path)}">📕 ${name}</a></div>`;
    if (isAudio(path)) return `<audio controls src="${url}"></audio>`;
    if (isVideo(path)) return `<video controls src="${url}"${w}></video>`;
    const rec = state.files.get(path);
    return `<a class="file-card" data-file="${esc(path)}">${fileIcon(path)} <b>${name}</b><small>${rec ? fmtSize(rec.size) : ''}</small></a>`;
  }

  // Fill embed placeholders + relative <img> inside rendered preview.
  async function hydrate(container, depth = 0) {
    for (const span of container.querySelectorAll('.embed[data-target]')) {
      const target = span.dataset.target;
      const filePath = resolveFile(target);
      if (filePath) {
        const url = await urlFor(filePath);
        span.innerHTML = url ? mediaHtml(filePath, url, span.dataset.size) : `<span class="embed-missing">⏳ ${esc(target)} (downloading on next sync)</span>`;
        continue;
      }
      const notePath = app.resolve(target.split('#')[0]);
      if (notePath && depth < 2 && state.notes.has(notePath)) {
        span.classList.add('embed-note');
        span.innerHTML = `<div class="embed-note-head"><a class="wikilink" data-target="${esc(target.split('#')[0])}">${esc(app.baseName(notePath))}</a></div>${render(state.notes.get(notePath).content)}`;
        await hydrate(span, depth + 1);
        continue;
      }
      span.innerHTML = `<span class="embed-missing">Missing: ${esc(target)}</span>`;
    }
    for (const img of container.querySelectorAll('img[src]:not([data-file])')) {
      const src = decodeURIComponent(img.getAttribute('src'));
      if (/^(https?:|data:|blob:)/.test(src)) continue;
      const p = resolveFile(src);
      if (p) { img.src = await urlFor(p); img.dataset.file = p; }
    }
  }

  // Insert ![[...]] embeds at the editor cursor.
  function insertEmbeds(paths) {
    const ed = document.getElementById('editor');
    let text = paths.map(p => `${isImage(p) || isPdf(p) || isAudio(p) || isVideo(p) ? '!' : ''}[[${p.split('/').pop()}]]`).join('\n');
    ed.focus();
    // Put embeds on their own line.
    const before = ed.value.slice(0, ed.selectionStart);
    if (before && !before.endsWith('\n')) text = `\n${text}`;
    if (ed.value.slice(ed.selectionEnd, ed.selectionEnd + 1) && !ed.value.slice(ed.selectionEnd).startsWith('\n')) text += '\n';
    ed.setRangeText(text, ed.selectionStart, ed.selectionEnd, 'end');
    ed.dispatchEvent(new Event('input'));
  }

  async function attachToCurrent(files) {
    if (!state.current) { toast('Open a note first, then attach files.'); return; }
    const paths = await addFiles(files);
    if (paths.length) { insertEmbeds(paths); toast(`📎 Attached ${paths.length} file(s)`); }
  }

  // Viewer panel for an attachment.
  async function openViewer(path) {
    const rec = state.files.get(path);
    if (!rec) return toast('File not found (it may still be downloading).');
    const url = await urlFor(path);
    const used = [...state.notes.values()].filter(n => n.content.includes(path.split('/').pop())).map(n => n.path);
    const d = panel(path.split('/').pop(), `
      <div class="viewer-media">${url ? mediaHtml(path, url) : 'Not downloaded yet'}</div>
      <p class="hint">${esc(path)} · ${fmtSize(rec.size)} · ${esc(rec.mime || '')}</p>
      ${used.length ? `<p class="hint">Used in: ${used.map(p => `<a class="wikilink v-note" data-path="${esc(p)}">${esc(app.baseName(p))}</a>`).join(', ')}</p>` : '<p class="hint">Not used in any note.</p>'}
      <div class="dialog-actions">
        <button class="v-dl primary">⬇ Download</button>
        <button class="v-open">↗ Open in new tab</button>
        <button class="v-copy">Copy embed</button>
        ${state.current ? '<button class="v-insert">Insert into note</button>' : ''}
        <span class="spacer"></span>
        <button class="v-ren">Rename</button>
        <button class="v-del danger">Delete</button>
      </div>`);
    d.querySelector('.viewer-media .file-card')?.remove();
    d.querySelector('.v-dl').onclick = () => { const a = document.createElement('a'); a.href = url; a.download = path.split('/').pop(); a.click(); };
    d.querySelector('.v-open').onclick = () => window.open(url, '_blank');
    d.querySelector('.v-copy').onclick = async () => { await navigator.clipboard.writeText(`![[${path.split('/').pop()}]]`); toast('Embed link copied'); };
    d.querySelector('.v-insert')?.addEventListener('click', () => { d.close(); insertEmbeds([path]); });
    d.querySelectorAll('.v-note').forEach(a => a.addEventListener('click', () => { d.close(); app.openNote(a.dataset.path); }));
    d.querySelector('.v-ren').onclick = async () => {
      const name = await ask('Rename attachment', { label: 'New file name', value: path.split('/').pop(), okText: 'Rename' });
      if (!name) return;
      d.close();
      const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
      await renameFile(path, dir ? `${dir}/${name.replace(/[\\/:*?"<>|]/g, '-')}` : name);
      app.rerender();
    };
    d.querySelector('.v-del').onclick = async () => {
      const warn = used.length ? `It is used in ${used.length} note(s); those embeds will show as missing.` : '';
      if (!(await confirmBox('Delete attachment?', `${path} will be deleted on all devices. ${warn}`, { okText: 'Delete', danger: true }))) return;
      d.close();
      await deleteFile(path);
      app.rerender();
    };
  }

  // ---------- Wiring: paste, drop, button ----------
  const editor = document.getElementById('editor');
  editor.addEventListener('vn-files', e => attachToCurrent(e.detail)); // files pasted/dropped into the CodeMirror editor
  editor.addEventListener('paste', e => {
    const files = [...(e.clipboardData?.files || [])];
    if (files.length) { e.preventDefault(); attachToCurrent(files); }
  });
  editor.addEventListener('dragover', e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); editor.classList.add('dropping'); } });
  editor.addEventListener('dragleave', () => editor.classList.remove('dropping'));
  editor.addEventListener('drop', e => {
    editor.classList.remove('dropping');
    const files = [...(e.dataTransfer?.files || [])];
    if (files.length) { e.preventDefault(); attachToCurrent(files); }
  });
  const picker = document.createElement('input');
  picker.type = 'file'; picker.multiple = true; picker.hidden = true;
  document.body.append(picker);
  picker.addEventListener('change', () => { attachToCurrent([...picker.files]); picker.value = ''; });
  document.getElementById('btn-attach').onclick = () => (state.current ? picker.click() : toast('Open a note first, then attach files.'));

  return { addFiles, deleteFile, renameFile, resolveFile, hydrate, openViewer, urlFor, fileIcon };
}

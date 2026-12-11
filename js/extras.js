// Extras: version history (from GitHub), templates, starred notes, outline, note-linked tasks.
import { db } from './db.js';
import { render } from './markdown.js';
import { esc, toast, panel, pick, confirmBox, ask } from './ui.js';
import { taskStore, isDone } from './tasks.js';

const $ = s => document.querySelector(s);
const pad = n => String(n).padStart(2, '0');

// ---------- Tiny line diff (LCS) ----------
function diffLines(a, b) {
  const A = a.split('\n'), B = b.split('\n');
  if (A.length * B.length > 4e6) return null;
  const dp = Array.from({ length: A.length + 1 }, () => new Uint16Array(B.length + 1));
  for (let i = A.length - 1; i >= 0; i--) for (let j = B.length - 1; j >= 0; j--) dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out = [];
  let i = 0, j = 0;
  while (i < A.length && j < B.length) {
    if (A[i] === B[j]) { out.push([' ', A[i]]); i++; j++; } else if (dp[i + 1][j] >= dp[i][j + 1]) out.push(['-', A[i++]]); else out.push(['+', B[j++]]);
  }
  while (i < A.length) out.push(['-', A[i++]]);
  while (j < B.length) out.push(['+', B[j++]]);
  return out;
}

const TEMPLATE_DIR = 'Templates';
const SAMPLE_TEMPLATES = {
  'THM Room': `---
tags: [thm]
---
# 🛡 {{title}}
**Room:** https://tryhackme.com/room/
**Difficulty:** Easy · **Started:** {{date}} · **Target IP:** \`10.10.x.x\`

> [!abstract] Summary
> What this room teaches, in one or two lines.

## 🔍 Recon
\`\`\`bash
nmap -sC -sV -oN nmap.txt 10.10.x.x
\`\`\`
| Port | Service | Version | Notes |
| ---- | ------- | ------- | ----- |
|      |         |         |       |

## 🚪 Enumeration
-

## 💥 Exploitation
-

## ⬆ Privilege escalation
-

## 🚩 Flags
- [ ] user.txt
- [ ] root.txt

## ❓ Questions
> [!qa] Task 1 · Q1
> **Q:**
> **A:**

## 📚 Lessons learned
-
`,
  'Meeting Notes': `---\ntags: [meeting]\n---\n# {{title}}\n**Date:** {{date}} {{time}}\n**Attendees:** \n\n## Agenda\n- \n\n## Notes\n\n## Decisions\n- \n\n## Action items\n- [ ] \n`,
  'Project': `---\ntags: [project]\n---\n# {{title}}\n**Status:** Planning\n**Deadline:** \n**Owner:** \n\n## Goal\n\n## Milestones\n- [ ] \n\n## Risks\n\n## Links\n`,
  'Weekly Review': `# Weekly review — week of {{date}}\n\n## ✅ Wins\n- \n\n## 🚧 Blockers\n- \n\n## 📌 Next week priorities\n1. \n2. \n3. \n\n## 💡 Lessons\n`,
  'Daily Note': `# {{date:dddd, MMMM D, YYYY}}\n\n## 🎯 Top 3 today\n1. \n2. \n3. \n\n## Notes\n\n## End of day\n- Done:\n- Tomorrow:\n`,
};

export function fillTemplate(text, title = '') {
  const d = new Date();
  const fmt = f => f
    .replace('YYYY', d.getFullYear()).replace('MMMM', d.toLocaleDateString(undefined, { month: 'long' }))
    .replace('MM', pad(d.getMonth() + 1)).replace('dddd', d.toLocaleDateString(undefined, { weekday: 'long' }))
    .replace(/\bDD\b/, pad(d.getDate())).replace(/\bD\b/, d.getDate()).replace('HH', pad(d.getHours())).replace('mm', pad(d.getMinutes()));
  return text
    .replace(/\{\{title\}\}/g, title)
    .replace(/\{\{date\}\}/g, `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`)
    .replace(/\{\{time\}\}/g, `${pad(d.getHours())}:${pad(d.getMinutes())}`)
    .replace(/\{\{date:([^}]+)\}\}/g, (_, f) => fmt(f));
}

export function initExtras(app) {
  const { state } = app;

  // ---------- Version history ----------
  async function showHistory() {
    if (!state.current) return;
    const path = state.current;
    const gh = await app.syncer.client();
    if (!gh) return toast('Connect GitHub sync in ⚙ Settings to see version history.');
    const d = panel(`History — ${app.baseName(path)}`, `<div class="history"><ul class="h-list"><li class="hint">Loading…</li></ul>
      <div class="h-view"><div class="h-tools"><label class="row"><input type="checkbox" class="h-diff" checked/> Show changes vs. current</label>
      <span class="spacer"></span><button class="h-restore primary" disabled>↩ Restore this version</button></div>
      <div class="h-body markdown-body"><p class="hint">Select a version on the left.</p></div></div></div>`);
    let commits = [];
    try { commits = await gh.fileHistory(path); } catch (e) { d.querySelector('.h-list').innerHTML = `<li class="hint">${esc(e.message)}</li>`; return; }
    if (!commits.length) { d.querySelector('.h-list').innerHTML = '<li class="hint">No saved versions yet — sync first.</li>'; return; }
    d.querySelector('.h-list').innerHTML = commits.map((c, i) => `<li data-i="${i}"><b>${new Date(c.date).toLocaleString()}</b><small>${esc(c.message.split('\n')[0])}</small></li>`).join('');
    let selected = null;
    const show = () => {
      const cur = state.notes.get(path)?.content || '';
      const bodyEl = d.querySelector('.h-body');
      if (selected == null) return;
      if (d.querySelector('.h-diff').checked) {
        const diff = diffLines(selected, cur);
        bodyEl.classList.remove('markdown-body');
        bodyEl.innerHTML = diff ? `<p class="hint"><span class="d-del">− this version</span> <span class="d-add">+ current</span></p><pre class="diff">${diff.map(([k, l]) => `<div class="${k === '-' ? 'd-del' : k === '+' ? 'd-add' : ''}">${k} ${esc(l)}</div>`).join('')}</pre>` : '<p>Too large to diff.</p>';
      } else {
        bodyEl.classList.add('markdown-body');
        bodyEl.innerHTML = render(selected);
      }
    };
    d.querySelector('.h-list').addEventListener('click', async e => {
      const li = e.target.closest('li[data-i]');
      if (!li) return;
      d.querySelectorAll('.h-list li').forEach(x => x.classList.toggle('sel', x === li));
      d.querySelector('.h-body').innerHTML = '<p class="hint">Loading…</p>';
      selected = await gh.fileAt(path, commits[+li.dataset.i].sha);
      if (selected == null) { d.querySelector('.h-body').innerHTML = '<p class="hint">File did not exist in this version.</p>'; return; }
      selected = selected.replace(/\r\n/g, '\n');
      d.querySelector('.h-restore').disabled = false;
      show();
    });
    d.querySelector('.h-diff').addEventListener('change', show);
    d.querySelector('.h-restore').onclick = async () => {
      if (selected == null || !(await confirmBox('Restore this version?', 'The current text will be replaced (it stays in history, so you can undo this).', { okText: 'Restore' }))) return;
      await app.writeNote(path, selected);
      d.close();
      await app.openNote(path, { force: true });
      app.scheduleSync();
      toast('↩ Version restored');
    };
  }

  // ---------- Templates ----------
  const templates = () => [...state.notes.keys()].filter(p => p.startsWith(`${TEMPLATE_DIR}/`)).sort();

  async function ensureTemplates() {
    if (templates().length) return true;
    if (!(await confirmBox('No templates yet', `Create starter templates (Meeting Notes, Project, Weekly Review, Daily Note) in the "${TEMPLATE_DIR}" folder? You can edit them or add your own there.`, { okText: 'Create templates' }))) return false;
    for (const [name, body] of Object.entries(SAMPLE_TEMPLATES)) await app.writeNote(`${TEMPLATE_DIR}/${name}.md`, body);
    app.reindex();
    return true;
  }

  async function chooseTemplate(title) {
    if (!(await ensureTemplates())) return null;
    // Built-in templates you haven't saved yet are offered too (e.g. THM Room)
    const mine = templates();
    const builtins = Object.keys(SAMPLE_TEMPLATES).filter(n => !mine.includes(`${TEMPLATE_DIR}/${n}.md`))
      .map(n => ({ value: `builtin:${n}`, label: n, hint: 'built-in' }));
    const p = await pick(title, [...mine.map(t => ({ value: t, label: app.baseName(t) })), ...builtins]);
    if (!p) return null;
    if (p.startsWith('builtin:')) {
      const name = p.slice(8);
      await app.writeNote(`${TEMPLATE_DIR}/${name}.md`, SAMPLE_TEMPLATES[name]); // save it so you can customise it
      app.reindex();
      return SAMPLE_TEMPLATES[name];
    }
    return state.notes.get(p).content;
  }

  async function insertTemplate() {
    if (!state.current) return toast('Open a note first.');
    const tpl = await chooseTemplate('Insert template');
    if (tpl == null) return;
    const ed = $('#editor');
    ed.focus();
    ed.setRangeText(fillTemplate(tpl, app.baseName(state.current)), ed.selectionStart, ed.selectionEnd, 'end');
    ed.dispatchEvent(new Event('input'));
  }

  async function newFromTemplate() {
    const tpl = await chooseTemplate('New note from template');
    if (tpl == null) return;
    const name = await ask('New note', { label: 'Note name', placeholder: 'e.g. Sprint planning', okText: 'Create' });
    if (!name) return;
    const dir = state.current && !state.current.startsWith(`${TEMPLATE_DIR}/`) ? app.dirName(state.current) : '';
    await app.createNote(dir, name, fillTemplate(tpl, name));
  }

  function dailyTemplate() {
    const p = `${TEMPLATE_DIR}/Daily Note.md`;
    return state.notes.has(p) ? fillTemplate(state.notes.get(p).content) : null;
  }

  // ---------- Starred ----------
  let starred = [];
  db.getMeta('starred', []).then(s => { starred = s; renderStarred(); });
  async function toggleStar() {
    if (!state.current) return;
    starred = starred.includes(state.current) ? starred.filter(p => p !== state.current) : [...starred, state.current];
    await db.setMeta('starred', starred);
    renderStarred();
  }
  function renderStarred() {
    starred = starred.filter(p => state.notes.has(p));
    const sec = $('#starred-section');
    sec.classList.toggle('hidden', !starred.length);
    $('#starred-list').innerHTML = starred.map(p => `<div class="tree-item ${p === state.current ? 'active' : ''}" data-star="${esc(p)}">★ ${esc(app.baseName(p))}</div>`).join('');
    const b = $('#btn-star');
    const on = starred.includes(state.current);
    b.textContent = on ? '★' : '☆';
    b.title = on ? 'Unstar' : 'Star this note';
    b.classList.toggle('on', on);
  }
  $('#starred-list').addEventListener('click', e => { const i = e.target.closest('[data-star]'); if (i) app.openNote(i.dataset.star); });
  function renameStar(oldP, newP) {
    if (!starred.includes(oldP)) return;
    starred = starred.map(p => (p === oldP ? newP : p));
    db.setMeta('starred', starred);
  }

  // ---------- Bottom panel: Backlinks | Outline | Tasks ----------
  let tab = 'backlinks';
  document.querySelectorAll('#panel-tabs button').forEach(b => b.addEventListener('click', () => { tab = b.dataset.tab; db.setMeta('panelTab', tab); renderPanel(); }));
  db.getMeta('panelTab', 'backlinks').then(t => { tab = t; renderPanel(); });

  function renderPanel() {
    document.querySelectorAll('#panel-tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
    ['backlinks', 'outline', 'ntasks', 'qa'].forEach(k => $(`#panel-${k}`).classList.toggle('hidden', k !== tab));
    const linked = state.current ? taskStore.list().filter(t => t.note === state.current) : [];
    const open = linked.filter(t => !isDone(t)).length;
    $('#tab-ntasks-count').textContent = open ? ` (${open})` : '';
    if (tab === 'outline') renderOutline();
    if (tab === 'ntasks') renderNoteTasks(linked);
    app.qa?.renderPanel(); // Q&A tab (also keeps its answered/total count fresh)
  }

  function renderOutline() {
    const lines = $('#editor').value.split('\n');
    const heads = [];
    let inCode = false;
    lines.forEach((l, i) => {
      if (/^```/.test(l)) inCode = !inCode;
      const m = !inCode && /^(#{1,6})\s+(.+)/.exec(l);
      if (m) heads.push({ level: m[1].length, text: m[2], line: i });
    });
    $('#panel-outline').innerHTML = heads.length
      ? heads.map(h => `<div class="outline-item" style="padding-left:${(h.level - 1) * 14}px" data-line="${h.line}">${esc(h.text)}</div>`).join('')
      : '<small class="hint">No headings in this note.</small>';
  }
  $('#panel-outline').addEventListener('click', e => {
    const it = e.target.closest('[data-line]');
    if (!it) return;
    const ed = $('#editor');
    const line = +it.dataset.line;
    const pos = ed.value.split('\n').slice(0, line).join('\n').length + (line ? 1 : 0);
    if (ed.__scrollToLine) ed.__scrollToLine(line);
    else { ed.focus(); ed.setSelectionRange(pos, pos); ed.scrollTop = (line / ed.value.split('\n').length) * ed.scrollHeight - 40; }
    const idx = [...$('#panel-outline').querySelectorAll('[data-line]')].indexOf(it);
    $('#preview').querySelectorAll('h1,h2,h3,h4,h5,h6')[idx]?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  function renderNoteTasks(linked) {
    const html = linked.sort((a, b) => isDone(a) - isDone(b)).map(t => `<div class="ntask ${isDone(t) ? 'done' : ''}" data-id="${t.id}">
      <input type="checkbox" ${isDone(t) ? 'checked' : ''}/> <span>${esc(t.title)}</span>${t.due ? ` <small>📅 ${esc(app.tasksView.dueLabel(t))}</small>` : ''}${t.assignee ? ` <small>👤 ${esc(t.assignee)}</small>` : ''}</div>`).join('');
    $('#panel-ntasks').innerHTML = `${html || '<small class="hint">No tasks linked to this note.</small>'}<button class="ntask-add">＋ Add task for this note</button>`;
  }
  $('#panel-ntasks').addEventListener('click', e => {
    if (e.target.matches('.ntask-add')) return addTaskForNote();
    const row = e.target.closest('[data-id]');
    if (!row) return;
    if (e.target.type === 'checkbox') return app.tasksView.toggleDone(row.dataset.id, e.target.checked);
    app.tasksView.editTask(taskStore.get(row.dataset.id));
  });

  function addTaskForNote() {
    if (!state.current) return app.tasksView.newTask();
    const ed = $('#editor');
    const sel = ed.value.slice(ed.selectionStart, ed.selectionEnd).trim().replace(/^[-*]\s*(\[.\]\s*)?/, '');
    app.tasksView.newTask({ title: sel.split('\n')[0].slice(0, 200), note: state.current });
  }

  taskStore.addEventListener('change', renderPanel);
  let outlineTimer;
  $('#editor').addEventListener('input', () => { if (tab === 'outline') { clearTimeout(outlineTimer); outlineTimer = setTimeout(renderOutline, 300); } });

  // ---------- Wiring ----------
  $('#btn-history').onclick = showHistory;
  $('#btn-template').onclick = insertTemplate;
  $('#btn-star').onclick = toggleStar;
  $('#btn-add-task').onclick = addTaskForNote;
  $('#btn-new-from-template').onclick = newFromTemplate;

  return { onNoteChange() { renderStarred(); renderPanel(); }, dailyTemplate, renameStar, showHistory, insertTemplate, newFromTemplate, addTaskForNote };
}

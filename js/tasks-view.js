// Tasks UI: list / board / calendar views, editor dialog, quick-add parser.
import {
  taskStore, STATUSES, PRIORITIES, REPEATS, REMINDERS, blankTask, today, addDays, parseYmd, ymd,
  dueDate, isDone, isOverdue, reminderTime, uid, toICS,
} from './tasks.js';
import { esc, confirmBox, toast } from './ui.js';
import { db } from './db.js';

const $ = s => document.querySelector(s);
const PRIO_CLASS = ['p-low', 'p-normal', 'p-high', 'p-urgent'];
const STATUS_LABEL = Object.fromEntries(STATUSES);
const DOW = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

// ---------- Quick add: "Call Ravi tomorrow 3pm !high @Ravi #work every week" ----------
export function parseQuick(text) {
  const t = blankTask();
  let s = ` ${text} `;
  const take = (re, fn) => { s = s.replace(re, (...m) => { fn(...m); return ' '; }); };

  take(/\s!(urgent|high|normal|low|[0-3])(?=\s)/i, (_, p) => { t.priority = isNaN(p) ? { low: 0, normal: 1, high: 2, urgent: 3 }[p.toLowerCase()] : Number(p); });
  take(/\s@([\w.-]+)(?=\s)/, (_, a) => { t.assignee = a; });
  take(/\s#([\w/-]+)(?=\s)/g, (_, p) => { if (!t.project) t.project = p; else t.tags.push(p); });
  take(/\severy\s+(day|weekday|week|2 weeks|month|year)(?=\s)/i, (_, r) => { t.repeat = { day: 'daily', weekday: 'weekdays', week: 'weekly', '2 weeks': 'biweekly', month: 'monthly', year: 'yearly' }[r.toLowerCase()]; });
  take(/\s(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)(?=\s)/i, (_, h, m = '00', ap) => {
    let hh = Number(h) % 12; if (ap.toLowerCase() === 'pm') hh += 12; t.time = `${String(hh).padStart(2, '0')}:${m}`;
  });
  take(/\s(?:at\s+)?([01]?\d|2[0-3]):([0-5]\d)(?=\s)/, (_, h, m) => { t.time = `${h.padStart(2, '0')}:${m}`; });
  take(/\s(today|tonight)(?=\s)/i, () => { t.due = today(); });
  take(/\s(tomorrow|tmrw)(?=\s)/i, () => { t.due = addDays(today(), 1); });
  take(/\snext week(?=\s)/i, () => { t.due = addDays(today(), 7); });
  take(/\sin (\d+) (day|days|week|weeks)(?=\s)/i, (_, n, u) => { t.due = addDays(today(), Number(n) * (u.startsWith('week') ? 7 : 1)); });
  take(/\s(\d{4}-\d{2}-\d{2})(?=\s)/, (_, d) => { t.due = d; });
  take(/\s(?:on\s+|next\s+)?(monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)(?=\s)/i, (_, d) => {
    const target = DOW.indexOf(d.toLowerCase().slice(0, 3));
    const now = new Date().getDay();
    t.due = addDays(today(), ((target - now + 7) % 7) || 7);
  });
  if (t.time && !t.due) t.due = today();
  if (t.due && t.remind === '') t.remind = t.time ? '15' : '';
  t.title = s.replace(/\s+/g, ' ').trim() || text.trim();
  return t;
}

// ---------- Relative date label ----------
function dueLabel(t) {
  if (!t.due) return '';
  const days = Math.round((parseYmd(t.due) - parseYmd(today())) / 864e5);
  let label = days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : days === -1 ? 'Yesterday'
    : days > 1 && days < 7 ? parseYmd(t.due).toLocaleDateString(undefined, { weekday: 'long' })
      : parseYmd(t.due).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: parseYmd(t.due).getFullYear() !== new Date().getFullYear() ? 'numeric' : undefined });
  if (t.time) label += ` ${t.time}`;
  if (isOverdue(t)) label += days < 0 ? ` · ${-days}d overdue` : ' · overdue';
  return label;
}

const sortTasks = arr => arr.sort((a, b) =>
  (dueDate(a)?.getTime() ?? Infinity) - (dueDate(b)?.getTime() ?? Infinity) || b.priority - a.priority || a.createdAt - b.createdAt);

export function initTasksView(app) {
  const view = $('#tasks-view');
  const body = $('#tasks-body');
  const ui = { mode: 'list', calMonth: today().slice(0, 7), showDone: false, q: '', project: '', assignee: '', priority: '' };

  // ---------- Filtering ----------
  function filtered() {
    const q = ui.q.toLowerCase();
    return taskStore.list().filter(t =>
      (!q || `${t.title} ${t.notes} ${t.assignee} ${t.project} ${t.tags.join(' ')}`.toLowerCase().includes(q))
      && (!ui.project || t.project === ui.project)
      && (!ui.assignee || t.assignee === ui.assignee)
      && (ui.priority === '' || t.priority === Number(ui.priority)));
  }

  function fillFilters() {
    const set = (sel, values, label) => {
      const cur = sel.value;
      sel.innerHTML = `<option value="">${label}</option>${values.map(v => `<option>${esc(v)}</option>`).join('')}`;
      sel.value = values.includes(cur) ? cur : '';
    };
    set($('#tf-project'), taskStore.distinct('project'), 'All projects');
    set($('#tf-assignee'), taskStore.distinct('assignee'), 'Anyone');
  }

  // ---------- Stats + badge ----------
  function renderStats() {
    const all = taskStore.list();
    const open = all.filter(t => !isDone(t));
    const overdue = open.filter(isOverdue).length;
    const dueToday = open.filter(t => t.due === today()).length;
    const weekEnd = addDays(today(), 7);
    const thisWeek = open.filter(t => t.due && t.due >= today() && t.due <= weekEnd).length;
    const done7 = all.filter(t => isDone(t) && t.completedAt > Date.now() - 7 * 864e5).length;
    const todayAll = all.filter(t => t.due === today() || (isDone(t) && t.completedAt && ymd(new Date(t.completedAt)) === today()));
    const todayDone = todayAll.filter(isDone).length;
    const pct = todayAll.length ? Math.round((todayDone / todayAll.length) * 100) : 0;
    $('#tasks-stats').innerHTML = `
      <div class="stat ${overdue ? 'bad' : ''}" data-jump="overdue"><b>${overdue}</b><span>Overdue</span></div>
      <div class="stat" data-jump="today"><b>${dueToday}</b><span>Due today</span></div>
      <div class="stat" data-jump="week"><b>${thisWeek}</b><span>Next 7 days</span></div>
      <div class="stat good"><b>${done7}</b><span>Done this week</span></div>
      <div class="stat progress"><span>Today's progress ${todayDone}/${todayAll.length}</span><div class="bar"><i style="width:${pct}%"></i></div></div>`;
    const badge = $('#tasks-badge');
    badge.textContent = overdue || dueToday || '';
    badge.className = overdue ? 'badge bad' : dueToday ? 'badge' : 'badge hidden';
  }

  // ---------- Task row/card ----------
  function chips(t) {
    const out = [];
    if (t.due) out.push(`<span class="chip ${isOverdue(t) ? 'bad' : t.due === today() ? 'warn' : ''}">📅 ${esc(dueLabel(t))}</span>`);
    if (reminderTime(t)) out.push(`<span class="chip" title="Reminder ${esc(reminderTime(t).toLocaleString())}">⏰</span>`);
    if (t.repeat) out.push(`<span class="chip" title="${esc(Object.fromEntries(REPEATS)[t.repeat])}">🔁</span>`);
    if (t.assignee) out.push(`<span class="chip">👤 ${esc(t.assignee)}</span>`);
    if (t.project) out.push(`<span class="chip proj">${esc(t.project)}</span>`);
    t.tags.forEach(g => out.push(`<span class="chip">#${esc(g)}</span>`));
    if (t.subtasks.length) out.push(`<span class="chip">☑ ${t.subtasks.filter(s => s.done).length}/${t.subtasks.length}</span>`);
    if (t.estimate) out.push(`<span class="chip">⏱ ${esc(t.estimate)}h</span>`);
    if (t.note) out.push(`<span class="chip link" data-note="${esc(t.note)}">🔗 ${esc(app.baseName(t.note))}</span>`);
    if (t.status === 'doing' || t.status === 'waiting') out.push(`<span class="chip st-${t.status}">${STATUS_LABEL[t.status]}</span>`);
    return out.join('');
  }

  const row = t => `<div class="task-row ${PRIO_CLASS[t.priority]} ${isDone(t) ? 'done' : ''}" data-id="${t.id}" draggable="true">
      <input type="checkbox" class="task-check" ${isDone(t) ? 'checked' : ''} title="Mark done" />
      <div class="task-main"><div class="task-title">${esc(t.title || '(untitled)')}</div><div class="task-chips">${chips(t)}</div></div>
    </div>`;

  // ---------- Views ----------
  function renderList(tasks) {
    const t0 = today(), t1 = addDays(t0, 1), t7 = addDays(t0, 7);
    const open = sortTasks(tasks.filter(t => !isDone(t)));
    const groups = [
      ['overdue', '⚠ Overdue', open.filter(isOverdue)],
      ['today', '☀ Today', open.filter(t => t.due === t0 && !isOverdue(t))],
      ['tomorrow', 'Tomorrow', open.filter(t => t.due === t1)],
      ['week', 'Next 7 days', open.filter(t => t.due > t1 && t.due <= t7)],
      ['later', 'Later', open.filter(t => t.due > t7)],
      ['nodate', 'No date', open.filter(t => !t.due)],
    ];
    let html = groups.filter(g => g[2].length).map(([k, label, items]) =>
      `<section class="task-group" id="tg-${k}"><h4>${label} <small>${items.length}</small></h4>${items.map(row).join('')}</section>`).join('');
    const done = tasks.filter(isDone).sort((a, b) => b.completedAt - a.completedAt);
    if (done.length) {
      html += `<section class="task-group"><h4 class="toggle-done">${ui.showDone ? '▾' : '▸'} Completed <small>${done.length}</small></h4>${ui.showDone ? done.slice(0, 100).map(row).join('') : ''}</section>`;
    }
    body.innerHTML = html || `<div class="tasks-empty">🎉 Nothing to do. Add a task above, for example: <code>Send report friday 5pm !high @me #work</code></div>`;
  }

  function renderBoard(tasks) {
    body.innerHTML = `<div class="board">${STATUSES.map(([s, label]) => {
      let items = tasks.filter(t => t.status === s);
      items = s === 'done' ? items.sort((a, b) => b.completedAt - a.completedAt).slice(0, 30) : sortTasks(items);
      return `<div class="board-col" data-status="${s}"><h4>${label} <small>${items.length}</small></h4>
        <div class="board-cards">${items.map(row).join('')}</div>
        ${s !== 'done' ? `<button class="board-add" data-status="${s}">＋ Add</button>` : ''}</div>`;
    }).join('')}</div>`;
  }

  function renderCalendar(tasks) {
    const [y, m] = ui.calMonth.split('-').map(Number);
    const first = new Date(y, m - 1, 1);
    const start = new Date(first); start.setDate(1 - ((first.getDay() + 6) % 7)); // Monday start
    const byDay = new Map();
    for (const t of tasks) if (t.due && (ui.showDone || !isDone(t))) (byDay.get(t.due) || byDay.set(t.due, []).get(t.due)).push(t);
    let cells = '';
    for (let i = 0; i < 42; i++) {
      const d = new Date(start); d.setDate(start.getDate() + i);
      const key = ymd(d);
      const items = sortTasks(byDay.get(key) || []);
      cells += `<div class="cal-day ${d.getMonth() !== m - 1 ? 'other' : ''} ${key === today() ? 'today' : ''}" data-day="${key}">
        <div class="cal-num">${d.getDate()}</div>
        ${items.slice(0, 4).map(t => `<div class="cal-task ${PRIO_CLASS[t.priority]} ${isDone(t) ? 'done' : ''} ${isOverdue(t) ? 'bad' : ''}" data-id="${t.id}" draggable="true">${t.time ? `<b>${t.time}</b> ` : ''}${esc(t.title)}</div>`).join('')}
        ${items.length > 4 ? `<div class="cal-more" data-day="${key}">+${items.length - 4} more</div>` : ''}
      </div>`;
    }
    body.innerHTML = `<div class="cal-head">
        <button data-cal="-1">‹</button><button data-cal="0">Today</button><button data-cal="1">›</button>
        <h3>${first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</h3></div>
      <div class="cal-grid">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(d => `<div class="cal-dow">${d}</div>`).join('')}${cells}</div>`;
  }

  function render() {
    if (view.classList.contains('hidden')) { renderStats(); return; }
    fillFilters();
    renderStats();
    document.querySelectorAll('#tasks-modes button').forEach(b => b.classList.toggle('active', b.dataset.tmode === ui.mode));
    const tasks = filtered();
    if (ui.mode === 'board') renderBoard(tasks);
    else if (ui.mode === 'calendar') renderCalendar(tasks);
    else renderList(tasks);
  }

  // ---------- Editor dialog ----------
  function editTask(task, { isNew = false } = {}) {
    const t = structuredClone(task);
    const d = document.createElement('dialog');
    d.className = 'ui-modal wide task-editor';
    const opt = (list, val) => list.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(val) ? 'selected' : ''}>${esc(l)}</option>`).join('');
    const dl = (id, vals) => `<datalist id="${id}">${vals.map(v => `<option value="${esc(v)}">`).join('')}</datalist>`;
    d.innerHTML = `<form method="dialog">
      <div class="te-head"><input name="title" class="te-title" placeholder="Task title" value="${esc(t.title)}" required />
        <button type="button" class="ui-x" title="Close">✕</button></div>
      <div class="te-grid">
        <label>Status<select name="status">${opt(STATUSES, t.status)}</select></label>
        <label>Priority<select name="priority">${opt(PRIORITIES, t.priority)}</select></label>
        <label>Due date<input type="date" name="due" value="${esc(t.due)}" /></label>
        <label>Due time<input type="time" name="time" value="${esc(t.time)}" /></label>
        <label>Start date<input type="date" name="start" value="${esc(t.start)}" /></label>
        <label>Estimate (hours)<input type="number" name="estimate" min="0" step="0.25" value="${esc(t.estimate)}" /></label>
        <label>Reminder<select name="remind">${opt(REMINDERS, t.remind ?? '')}</select></label>
        <label class="te-custom ${t.remind === 'custom' ? '' : 'hidden'}">Remind at<input type="datetime-local" name="remindAt" value="${esc(t.remindAt)}" /></label>
        <label>Repeat<select name="repeat">${opt(REPEATS, t.repeat)}</select></label>
        <label>Assigned to<input name="assignee" list="dl-assignee" value="${esc(t.assignee)}" placeholder="Name" />${dl('dl-assignee', taskStore.distinct('assignee'))}</label>
        <label>Project<input name="project" list="dl-project" value="${esc(t.project)}" placeholder="e.g. Work" />${dl('dl-project', taskStore.distinct('project'))}</label>
        <label>Tags<input name="tags" value="${esc(t.tags.join(', '))}" placeholder="comma, separated" /></label>
        <label class="span2">Linked note<input name="note" list="dl-notes" value="${esc(t.note ? app.baseName(t.note) : '')}" placeholder="Note name (optional)" />${dl('dl-notes', [...app.state.notes.keys()].map(app.baseName))}</label>
      </div>
      <label>Description<textarea name="notes" rows="3" placeholder="Details, links, context…">${esc(t.notes)}</textarea></label>
      <div class="te-subs"><b>Checklist</b> <small class="te-subcount"></small><ul></ul>
        <input class="te-subadd" placeholder="＋ Add a step and press Enter" /></div>
      <p class="hint">${isNew ? '' : `Created ${new Date(t.createdAt).toLocaleString()}${t.completedAt ? ` · Completed ${new Date(t.completedAt).toLocaleString()}` : ''}`}</p>
      <div class="dialog-actions">
        ${isNew ? '' : '<button type="button" class="danger te-del">🗑 Delete</button><button type="button" class="te-dup">Duplicate</button>'}
        ${t.note ? '<button type="button" class="te-open">Open note</button>' : ''}
        <span class="spacer"></span>
        <button type="button" class="ui-cancel">Cancel</button>
        <button value="ok" class="primary">${isNew ? 'Add task' : 'Save'}</button>
      </div></form>`;
    document.body.append(d);
    const f = d.querySelector('form');
    const subsUl = d.querySelector('.te-subs ul');
    const drawSubs = () => {
      subsUl.innerHTML = t.subtasks.map((s, i) => `<li data-i="${i}"><input type="checkbox" ${s.done ? 'checked' : ''}/><input class="te-subtext" value="${esc(s.text)}"/><button type="button" class="te-subdel">✕</button></li>`).join('');
      d.querySelector('.te-subcount').textContent = t.subtasks.length ? `${t.subtasks.filter(s => s.done).length}/${t.subtasks.length}` : '';
    };
    drawSubs();
    subsUl.addEventListener('change', e => {
      const i = +e.target.closest('li').dataset.i;
      if (e.target.type === 'checkbox') t.subtasks[i].done = e.target.checked; else t.subtasks[i].text = e.target.value;
      drawSubs();
    });
    subsUl.addEventListener('click', e => { if (e.target.matches('.te-subdel')) { t.subtasks.splice(+e.target.closest('li').dataset.i, 1); drawSubs(); } });
    d.querySelector('.te-subadd').addEventListener('keydown', e => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      if (e.target.value.trim()) { t.subtasks.push({ id: uid(), text: e.target.value.trim(), done: false }); e.target.value = ''; drawSubs(); }
    });
    f.remind.addEventListener('change', () => d.querySelector('.te-custom').classList.toggle('hidden', f.remind.value !== 'custom'));
    d.querySelector('.ui-x').onclick = () => d.close('cancel');
    d.querySelector('.te-open')?.addEventListener('click', () => { d.close('cancel'); hide(); app.openNote(t.note); });
    d.querySelector('.te-dup')?.addEventListener('click', async () => {
      d.close('cancel');
      await taskStore.save({ ...structuredClone(task), id: uid(), title: `${task.title} (copy)`, status: 'todo', completedAt: null, createdAt: Date.now() });
      toast('Task duplicated');
    });
    d.querySelector('.te-del')?.addEventListener('click', async () => {
      if (!(await confirmBox('Delete task?', `"${task.title}" will be deleted on all devices.`, { okText: 'Delete', danger: true }))) return;
      d.close('cancel');
      deleteWithUndo(task.id);
    });
    d.addEventListener('close', async () => {
      setTimeout(() => d.remove(), 50);
      if (d.returnValue !== 'ok') return;
      const v = Object.fromEntries(new FormData(f));
      const notePath = v.note ? app.resolve(v.note) : '';
      Object.assign(t, {
        title: v.title.trim(), status: v.status, priority: Number(v.priority), due: v.due, time: v.time, start: v.start,
        estimate: v.estimate, remind: v.remind, remindAt: v.remind === 'custom' ? v.remindAt : '', repeat: v.repeat,
        assignee: v.assignee.trim(), project: v.project.trim(), notes: v.notes,
        tags: v.tags.split(',').map(x => x.trim().replace(/^#/, '')).filter(Boolean), note: notePath || '',
      });
      if (t.time && !t.due) t.due = today();
      const { next } = await taskStore.save(t);
      if (next) toast(`🔁 Next "${esc(next.title)}" scheduled for ${esc(dueLabel(next))}`);
      if (t.remind !== '' && 'Notification' in window && Notification.permission === 'default') askNotify();
    });
    d.showModal();
    f.title.focus();
  }

  async function deleteWithUndo(id) {
    const old = await taskStore.remove(id);
    toast(`Deleted "${esc(old.title)}"`, { actions: [['Undo', () => taskStore.restore(old)]], timeout: 7000 });
  }

  async function toggleDone(id, done) {
    const t = taskStore.get(id);
    if (!t) return;
    const { next } = await taskStore.save({ ...t, status: done ? 'done' : 'todo', snoozeUntil: '' });
    if (done) toast(`✅ Completed "${esc(t.title)}"${next ? ` · next one ${esc(dueLabel(next))}` : ''}`, { actions: [['Undo', () => taskStore.save({ ...taskStore.get(id), status: 'todo' }).then(() => next && taskStore.remove(next.id))]] });
  }

  function newTask(prefill = {}) { editTask(blankTask(prefill), { isNew: true }); }

  async function askNotify() {
    if (!('Notification' in window)) return toast('This browser does not support notifications.');
    const p = await Notification.requestPermission();
    toast(p === 'granted' ? '🔔 Desktop reminders enabled on this device' : 'Notifications blocked — reminders will show inside the app only.');
    updateNotifyBtn();
  }
  function updateNotifyBtn() {
    const b = $('#tasks-notify');
    const on = 'Notification' in window && Notification.permission === 'granted';
    b.textContent = on ? '🔔 Reminders on' : '🔕 Enable reminders';
    b.classList.toggle('active', on);
  }

  function exportIcs() {
    const tasks = taskStore.list().filter(t => t.due && !isDone(t));
    if (!tasks.length) return toast('No open tasks with due dates to export.');
    const blob = new Blob([toICS(tasks)], { type: 'text/calendar' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `vaultnotes-tasks-${today()}.ics`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    toast(`Exported ${tasks.length} task(s). Open the .ics file to add them (with alarms) to Apple Calendar or Outlook.`, { timeout: 7000 });
  }

  // ---------- Show / hide ----------
  function show() {
    app.flushSave?.();
    document.getElementById('main').classList.add('tasks-mode');
    view.classList.remove('hidden');
    $('#btn-tasks').classList.add('active');
    db.setMeta('view', 'tasks');
    render();
    $('#task-quick').focus();
  }
  function hide() {
    document.getElementById('main').classList.remove('tasks-mode');
    view.classList.add('hidden');
    $('#btn-tasks').classList.remove('active');
    db.setMeta('view', 'notes');
  }

  // ---------- Events ----------
  $('#btn-tasks').onclick = () => (view.classList.contains('hidden') ? show() : hide());
  $('#tasks-close').onclick = hide;
  $('#tasks-new').onclick = () => newTask(ui.mode === 'calendar' ? {} : {});
  $('#tasks-ics').onclick = exportIcs;
  $('#tasks-notify').onclick = askNotify;
  updateNotifyBtn();
  document.querySelectorAll('#tasks-modes button').forEach(b => b.addEventListener('click', () => { ui.mode = b.dataset.tmode; db.setMeta('tasksMode', ui.mode); render(); }));
  db.getMeta('tasksMode', 'list').then(m => { ui.mode = m; });

  const quick = $('#task-quick');
  const preview = $('#task-quick-preview');
  quick.addEventListener('input', () => {
    if (!quick.value.trim()) { preview.innerHTML = ''; return; }
    const t = parseQuick(quick.value);
    preview.innerHTML = `<b>${esc(t.title)}</b> ${chips(t)}${t.priority !== 1 ? `<span class="chip">${PRIORITIES[t.priority][1]}</span>` : ''}`;
  });
  quick.addEventListener('keydown', async e => {
    if (e.key !== 'Enter' || !quick.value.trim()) return;
    const t = parseQuick(quick.value);
    if (e.ctrlKey || e.metaKey || e.shiftKey) { quick.value = ''; preview.innerHTML = ''; return editTask(t, { isNew: true }); }
    await taskStore.save(t);
    quick.value = ''; preview.innerHTML = '';
    toast(`Added "${esc(t.title)}"${t.due ? ` · ${esc(dueLabel(t))}` : ''}`);
  });

  const bindFilter = (sel, key) => $(sel).addEventListener('input', e => { ui[key] = e.target.type === 'checkbox' ? e.target.checked : e.target.value; render(); });
  bindFilter('#tf-search', 'q'); bindFilter('#tf-project', 'project'); bindFilter('#tf-assignee', 'assignee'); bindFilter('#tf-priority', 'priority');

  $('#tasks-stats').addEventListener('click', e => {
    const s = e.target.closest('[data-jump]');
    if (!s) return;
    ui.mode = 'list'; render();
    document.getElementById(`tg-${s.dataset.jump}`)?.scrollIntoView({ behavior: 'smooth' });
  });

  body.addEventListener('click', e => {
    if (e.target.closest('.toggle-done')) { ui.showDone = !ui.showDone; return render(); }
    const noteChip = e.target.closest('.chip.link');
    if (noteChip) { e.stopPropagation(); hide(); return app.openNote(noteChip.dataset.note); }
    if (e.target.matches('.task-check')) return toggleDone(e.target.closest('[data-id]').dataset.id, e.target.checked);
    const add = e.target.closest('.board-add');
    if (add) return newTask({ status: add.dataset.status });
    const cal = e.target.closest('[data-cal]');
    if (cal) {
      const n = Number(cal.dataset.cal);
      if (n === 0) ui.calMonth = today().slice(0, 7);
      else { const [y, m] = ui.calMonth.split('-').map(Number); const d = new Date(y, m - 1 + n, 1); ui.calMonth = ymd(d).slice(0, 7); }
      return render();
    }
    const more = e.target.closest('.cal-more');
    if (more) { ui.mode = 'list'; ui.q = ''; render(); return; }
    const item = e.target.closest('[data-id]');
    if (item) { const t = taskStore.get(item.dataset.id); if (t) editTask(t); return; }
    const day = e.target.closest('.cal-day');
    if (day) newTask({ due: day.dataset.day });
  });

  // Drag & drop: board columns change status, calendar days change due date.
  body.addEventListener('dragstart', e => { const id = e.target.closest?.('[data-id]')?.dataset.id; if (id) e.dataTransfer.setData('text/task', id); });
  body.addEventListener('dragover', e => { if (e.target.closest('.board-col, .cal-day')) { e.preventDefault(); e.target.closest('.board-col, .cal-day').classList.add('drop'); } });
  body.addEventListener('dragleave', e => e.target.closest?.('.board-col, .cal-day')?.classList.remove('drop'));
  body.addEventListener('drop', async e => {
    const id = e.dataTransfer.getData('text/task');
    const target = e.target.closest('.board-col, .cal-day');
    if (!id || !target) return;
    e.preventDefault();
    const t = taskStore.get(id);
    if (target.dataset.status) {
      if (target.dataset.status === 'done') return toggleDone(id, true);
      await taskStore.save({ ...t, status: target.dataset.status });
    } else if (target.dataset.day) await taskStore.save({ ...t, due: target.dataset.day });
  });

  taskStore.addEventListener('change', render);

  return { show, hide, newTask, editTask, toggleDone, render, isOpen: () => !view.classList.contains('hidden'), dueLabel };
}

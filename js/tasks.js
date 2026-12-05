// Task database: storage, sync merge, recurrence, reminders, calendar export.
// Synced to the vault as .vaultnotes/tasks.json and merged per task (newest edit wins),
// so two devices can edit different tasks at the same time without conflicts.
import { db } from './db.js';

export const TASKS_PATH = '.vaultnotes/tasks.json';
export const STATUSES = [['todo', 'To do'], ['doing', 'In progress'], ['waiting', 'Waiting'], ['done', 'Done']];
export const PRIORITIES = [[0, 'Low'], [1, 'Normal'], [2, 'High'], [3, 'Urgent']];
export const REPEATS = [['', 'Does not repeat'], ['daily', 'Daily'], ['weekdays', 'Every weekday (Mon–Fri)'], ['weekly', 'Weekly'], ['biweekly', 'Every 2 weeks'], ['monthly', 'Monthly'], ['yearly', 'Yearly']];
export const REMINDERS = [['', 'No reminder'], ['0', 'At due time'], ['5', '5 minutes before'], ['15', '15 minutes before'], ['30', '30 minutes before'], ['60', '1 hour before'], ['120', '2 hours before'], ['1440', '1 day before'], ['2880', '2 days before'], ['10080', '1 week before'], ['custom', 'Custom date & time…']];
const TOMBSTONE_DAYS = 60;

// ---------- Date helpers (local time, YYYY-MM-DD) ----------
const pad = n => String(n).padStart(2, '0');
export const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const today = () => ymd(new Date());
export const parseYmd = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
export const addDays = (s, n) => { const d = parseYmd(s); d.setDate(d.getDate() + n); return ymd(d); };
export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

export function dueDate(t) {
  if (!t.due) return null;
  const d = parseYmd(t.due);
  const [h, m] = (t.time || '23:59').split(':').map(Number);
  d.setHours(h, m, 0, 0);
  return d;
}
export const isDone = t => t.status === 'done';
export const isOverdue = t => !isDone(t) && t.due && dueDate(t) < new Date();

export function reminderTime(t) {
  if (isDone(t) || t.remind === '' || t.remind == null) return null;
  let at = null;
  if (t.remind === 'custom') at = t.remindAt ? new Date(t.remindAt) : null;
  else if (t.due) {
    const base = parseYmd(t.due);
    const [h, m] = (t.time || '09:00').split(':').map(Number);
    base.setHours(h, m, 0, 0);
    at = new Date(base.getTime() - Number(t.remind) * 60000);
  }
  if (t.snoozeUntil && (!at || new Date(t.snoozeUntil) > at)) at = new Date(t.snoozeUntil);
  return at && !isNaN(at) ? at : null;
}

export function nextDue(due, repeat) {
  const d = parseYmd(due || today());
  switch (repeat) {
    case 'daily': d.setDate(d.getDate() + 1); break;
    case 'weekdays': do { d.setDate(d.getDate() + 1); } while (d.getDay() === 0 || d.getDay() === 6); break;
    case 'weekly': d.setDate(d.getDate() + 7); break;
    case 'biweekly': d.setDate(d.getDate() + 14); break;
    case 'monthly': { const day = d.getDate(); d.setDate(1); d.setMonth(d.getMonth() + 1); d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate())); break; }
    case 'yearly': d.setFullYear(d.getFullYear() + 1); break;
    default: return null;
  }
  return ymd(d);
}

export function blankTask(extra = {}) {
  return {
    id: uid(), title: '', notes: '', status: 'todo', priority: 1, due: '', time: '', start: '',
    remind: '', remindAt: '', assignee: '', project: '', tags: [], subtasks: [], repeat: '',
    estimate: '', note: '', createdAt: Date.now(), updatedAt: Date.now(), completedAt: null, ...extra,
  };
}

// ---------- Store ----------
class TaskStore extends EventTarget {
  constructor() { super(); this.tasks = new Map(); this.sync = { sha: null, dirty: false }; this.loaded = false; }

  async load() {
    const arr = await db.getMeta('tasks', []);
    this.tasks = new Map(arr.map(t => [t.id, t]));
    this.sync = await db.getMeta('tasksSync', { sha: null, dirty: false });
    this.loaded = true;
    this.emit();
  }

  emit() { this.dispatchEvent(new Event('change')); }

  async persist(dirty = true) {
    if (dirty) this.sync.dirty = true;
    await db.setMeta('tasks', [...this.tasks.values()]);
    await db.setMeta('tasksSync', this.sync);
    this.emit();
    if (dirty) this.dispatchEvent(new Event('edited'));
  }

  list() { return [...this.tasks.values()].filter(t => !t.deleted); }
  get(id) { const t = this.tasks.get(id); return t && !t.deleted ? t : null; }

  async save(task) {
    const prev = this.tasks.get(task.id);
    const t = { ...task, updatedAt: Date.now() };
    if (isDone(t) && !t.completedAt) t.completedAt = Date.now();
    if (!isDone(t)) t.completedAt = null;
    // Changing the time of a reminder re-arms it.
    if (prev && reminderTime(prev)?.getTime() !== reminderTime(t)?.getTime()) t.snoozeUntil = '';
    this.tasks.set(t.id, t);
    // Completing a repeating task schedules the next one.
    let next = null;
    if (isDone(t) && t.repeat && !(prev && isDone(prev))) {
      next = blankTask({
        ...t, id: uid(), status: 'todo', completedAt: null, createdAt: Date.now(), snoozeUntil: '',
        due: nextDue(t.due, t.repeat), start: t.start ? nextDue(t.start, t.repeat) : '',
        remindAt: t.remind === 'custom' && t.remindAt ? `${nextDue(t.remindAt.slice(0, 10), t.repeat)}${t.remindAt.slice(10)}` : t.remindAt,
        subtasks: t.subtasks.map(s => ({ ...s, done: false })),
      });
      this.tasks.set(next.id, next);
    }
    await this.persist();
    return { task: t, next };
  }

  async remove(id) {
    const t = this.tasks.get(id);
    if (!t) return;
    this.tasks.set(id, { id, deleted: true, updatedAt: Date.now() });
    await this.persist();
    return t;
  }

  async restore(task) { this.tasks.set(task.id, { ...task, updatedAt: Date.now() }); await this.persist(); }

  // ----- sync -----
  serialize() {
    const cutoff = Date.now() - TOMBSTONE_DAYS * 864e5;
    const tasks = [...this.tasks.values()].filter(t => !(t.deleted && t.updatedAt < cutoff)).sort((a, b) => (a.id < b.id ? -1 : 1));
    return `${JSON.stringify({ version: 1, tasks }, null, 1)}\n`;
  }

  async syncState() {
    if (!this.loaded) await this.load();
    return { text: this.serialize(), sha: this.sync.sha, dirty: this.sync.dirty };
  }

  // Merge remote JSON into local. Returns true if local data changed.
  async mergeRemote(text, sha) {
    let remote = [];
    try { remote = JSON.parse(text).tasks || []; } catch (e) { console.warn('Bad tasks.json', e); }
    let changed = false;
    for (const r of remote) {
      const l = this.tasks.get(r.id);
      if (!l || (r.updatedAt || 0) > (l.updatedAt || 0)) { this.tasks.set(r.id, r); changed = true; }
    }
    this.sync.sha = sha;
    // Anything local that the remote file doesn't already have → needs push.
    const normalized = `${JSON.stringify({ version: 1, tasks: remote.slice().sort((a, b) => (a.id < b.id ? -1 : 1)) }, null, 1)}\n`;
    this.sync.dirty = this.serialize() !== normalized;
    await this.persist(false);
    return changed;
  }

  async markSynced(sha, text) {
    this.sync.sha = sha;
    if (this.serialize() === text) this.sync.dirty = false;
    await db.setMeta('tasksSync', this.sync);
  }

  // Values used across tasks (for autocomplete).
  distinct(field) {
    const s = new Set();
    for (const t of this.list()) {
      const v = t[field];
      if (Array.isArray(v)) v.forEach(x => x && s.add(x)); else if (v) s.add(v);
    }
    return [...s].sort();
  }
}

export const taskStore = new TaskStore();

// ---------- Reminders ----------
// Fires onFire(task) once per reminder time while the app is open (any device).
export function startReminders(onFire) {
  const check = async () => {
    const fired = new Set(await db.getMeta('remindersFired', []));
    const now = Date.now();
    let dirty = false;
    for (const t of taskStore.list()) {
      const at = reminderTime(t);
      if (!at) continue;
      const key = `${t.id}@${at.getTime()}`;
      if (at.getTime() <= now && at.getTime() > now - 3 * 864e5 && !fired.has(key)) {
        fired.add(key); dirty = true;
        onFire(t);
      }
    }
    if (dirty) await db.setMeta('remindersFired', [...fired].slice(-500));
  };
  check();
  return setInterval(check, 30000);
}

// ---------- Calendar export (.ics) ----------
const icsEsc = s => String(s || '').replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/[,;]/g, m => `\\${m}`);
const icsDate = s => s.replace(/-/g, '');
const icsDT = d => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}T${pad(d.getHours())}${pad(d.getMinutes())}00`;
const RRULE = { daily: 'FREQ=DAILY', weekdays: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', weekly: 'FREQ=WEEKLY', biweekly: 'FREQ=WEEKLY;INTERVAL=2', monthly: 'FREQ=MONTHLY', yearly: 'FREQ=YEARLY' };

export function toICS(tasks) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//VaultNotes//Tasks//EN', 'CALSCALE:GREGORIAN', 'X-WR-CALNAME:VaultNotes Tasks'];
  const stamp = `${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`;
  for (const t of tasks) {
    if (!t.due || isDone(t)) continue;
    lines.push('BEGIN:VEVENT', `UID:${t.id}@vaultnotes`, `DTSTAMP:${stamp}`, `SUMMARY:${icsEsc(`${t.priority >= 3 ? '‼ ' : t.priority === 2 ? '! ' : ''}${t.title}`)}`);
    if (t.time) {
      const start = dueDate(t);
      const end = new Date(start.getTime() + (Number(t.estimate) > 0 ? Number(t.estimate) * 3600000 : 1800000));
      lines.push(`DTSTART:${icsDT(start)}`, `DTEND:${icsDT(end)}`);
    } else {
      lines.push(`DTSTART;VALUE=DATE:${icsDate(t.due)}`, `DTEND;VALUE=DATE:${icsDate(addDays(t.due, 1))}`);
    }
    const desc = [t.notes, t.assignee && `Assigned to: ${t.assignee}`, t.project && `Project: ${t.project}`,
      ...t.subtasks.map(s => `${s.done ? '☑' : '☐'} ${s.text}`)].filter(Boolean).join('\n');
    if (desc) lines.push(`DESCRIPTION:${icsEsc(desc)}`);
    if (t.repeat && RRULE[t.repeat]) lines.push(`RRULE:${RRULE[t.repeat]}`);
    if (t.remind !== '' && t.remind != null && t.remind !== 'custom') {
      lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsEsc(t.title)}`, `TRIGGER:-PT${Number(t.remind)}M`, 'END:VALARM');
    } else if (t.remind === 'custom' && t.remindAt) {
      lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsEsc(t.title)}`, `TRIGGER;VALUE=DATE-TIME:${icsDT(new Date(t.remindAt))}`, 'END:VALARM');
    }
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}

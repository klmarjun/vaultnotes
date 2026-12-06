// Office calendar UI: Agenda / Week / Month, customisable work days & hidden empty days.
import { officeStore } from './store.js';
import { taskStore, isDone } from '../tasks.js';
import { esc, panel, form, toast } from '../ui.js';

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dayStart = d => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const evStart = e => (e.allDay ? new Date(`${e.start}T00:00:00`) : new Date(e.start));
const evEnd = e => (e.allDay ? new Date(`${e.end}T00:00:00`) : new Date(e.end));
const hm = d => d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
const mins = s => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };
const fmtDur = m => (m >= 60 ? `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}` : `${m}m`);

export function initCalendarView(app, office) {
  const root = document.getElementById('office-cal');
  const ui = { view: officeStore.prefs.defaultView || 'agenda', cursor: dayStart(new Date()), agendaExtra: 0 };

  // ---------- Data ----------
  function visibleEvents() {
    const p = officeStore.prefs;
    return officeStore.events().filter(e =>
      (p.showCancelled || !e.cancelled) && (p.showFree || e.showAs !== 'free') && (p.showDeclined || e.response !== 'declined'));
  }

  function itemsByDay(from, to) {
    const map = new Map();
    const add = (k, item) => (map.get(k) || map.set(k, []).get(k)).push(item);
    for (const e of visibleEvents()) {
      const s = evStart(e), en = evEnd(e);
      if (en <= from || s >= to) continue;
      for (let d = dayStart(s < from ? from : s); d < en && d < to; d = addDays(d, 1)) {
        if (!e.allDay && en <= d) break;
        add(ymd(d), { kind: 'event', e });
      }
    }
    if (officeStore.prefs.showTasks) {
      for (const t of taskStore.list()) {
        if (!t.due || isDone(t)) continue;
        const d = new Date(`${t.due}T${t.time || '00:00'}:00`);
        if (d >= from && d < to) add(t.due, { kind: 'task', t });
      }
    }
    for (const list of map.values()) list.sort((a, b) => sortKey(a) - sortKey(b));
    return map;
  }
  const sortKey = it => (it.kind === 'event' ? (it.e.allDay ? -1 : evStart(it.e).getTime()) : it.t.time ? new Date(`${it.t.due}T${it.t.time}:00`).getTime() : 9e15);

  const isWork = d => officeStore.prefs.workDays.includes(d.getDay());
  function showDay(d, items) {
    const p = officeStore.prefs;
    const has = items && items.length;
    const today = ymd(d) === ymd(new Date());
    if (p.hideNonWork && !isWork(d) && !has) return false;
    if (p.hideEmpty && !has && !today) return false;
    return true;
  }

  // Busy minutes (merged overlaps) and free minutes within work hours.
  function dayLoad(d, items) {
    const p = officeStore.prefs;
    const ws = new Date(d); ws.setHours(0, mins(p.workStart), 0, 0);
    const we = new Date(d); we.setHours(0, mins(p.workEnd), 0, 0);
    const spans = items.filter(i => i.kind === 'event' && !i.e.allDay && i.e.showAs !== 'free' && !i.e.cancelled)
      .map(i => [Math.max(evStart(i.e), ws), Math.min(evEnd(i.e), we)]).filter(([a, b]) => b > a).sort((a, b) => a[0] - b[0]);
    let busy = 0, curS = null, curE = null;
    for (const [a, b] of spans) {
      if (curE == null || a > curE) { if (curE != null) busy += curE - curS; curS = a; curE = b; } else curE = Math.max(curE, b);
    }
    if (curE != null) busy += curE - curS;
    const work = Math.max(0, (we - ws) / 60000);
    return { busy: Math.round(busy / 60000), free: Math.max(0, Math.round(work - busy / 60000)), work };
  }

  // ---------- Rendering helpers ----------
  const cls = e => `ev show-${e.showAs || 'busy'}${e.cancelled ? ' cancelled' : ''}${e.response === 'declined' ? ' declined' : ''}`;

  function eventRow(e, d) {
    const s = evStart(e), en = evEnd(e);
    const now = new Date();
    const live = !e.allDay && s <= now && en > now;
    const time = e.allDay ? 'All day' : `${hm(s)} – ${hm(en)}`;
    return `<div class="${cls(e)} agenda-ev${live ? ' live' : ''}" data-ev="${esc(e.id)}">
      <div class="ev-time">${time}${live ? ' <span class="live-dot">● now</span>' : ''}</div>
      <div class="ev-main"><div class="ev-title">${esc(e.subject)}</div>
        <div class="ev-meta">${[e.location && `📍 ${esc(e.location)}`, e.organizer && `👤 ${esc(e.organizer)}`, e.recurring && '🔁', e.showAs === 'tentative' && 'Tentative', e.showAs === 'oof' && 'Out of office', e.cancelled && 'Cancelled'].filter(Boolean).join(' · ')}</div></div>
      ${e.joinUrl && !e.cancelled ? `<a class="join-btn" href="${esc(e.joinUrl)}" target="_blank" rel="noopener" data-join>Join</a>` : e.online && e.lite ? '<span class="chip" title="Join link is only on the device connected to Microsoft">Teams</span>' : ''}
    </div>`;
  }
  const taskRow = t => `<div class="agenda-task" data-task="${t.id}"><input type="checkbox" class="cal-task-check"/> <span>${t.time ? `<b>${t.time}</b> ` : ''}✅ ${esc(t.title)}</span>${t.assignee ? `<small>👤 ${esc(t.assignee)}</small>` : ''}</div>`;

  function nextUpBanner() {
    const now = new Date();
    const todays = visibleEvents().filter(e => !e.allDay && !e.cancelled && evEnd(e) > now && evStart(e) < addDays(dayStart(now), 1)).sort((a, b) => evStart(a) - evStart(b));
    if (!todays.length) return '';
    const live = todays.find(e => evStart(e) <= now);
    const next = todays.find(e => evStart(e) > now);
    const part = (e, label) => `<div class="nextup-item"><span>${label}</span> <b>${esc(e.subject)}</b> <small>${hm(evStart(e))} – ${hm(evEnd(e))}</small>${e.joinUrl ? ` <a class="join-btn" href="${esc(e.joinUrl)}" target="_blank" rel="noopener">Join</a>` : ''}</div>`;
    const inMin = next ? Math.round((evStart(next) - now) / 60000) : 0;
    return `<div class="nextup">${live ? part(live, '🔴 Now') : ''}${next ? part(next, `⏭ Next in ${inMin < 60 ? `${inMin} min` : fmtDur(inMin)}`) : ''}<span class="spacer"></span><small>${todays.length} more today</small></div>`;
  }

  // ---------- Views ----------
  function renderAgenda() {
    const from = ui.cursor;
    const target = (officeStore.prefs.agendaDays || 14) + ui.agendaExtra;
    const to = addDays(from, Math.max(target * 3, 60));
    const map = itemsByDay(from, to);
    let html = '', shown = 0;
    for (let d = new Date(from); d < to && shown < target; d = addDays(d, 1)) {
      const items = map.get(ymd(d)) || [];
      if (!showDay(d, items)) continue;
      shown++;
      const today = ymd(d) === ymd(new Date());
      const load = dayLoad(d, items);
      const evCount = items.filter(i => i.kind === 'event').length;
      html += `<section class="agenda-day${today ? ' today' : ''}${isWork(d) && officeStore.prefs.highlightWork ? ' work' : ''}${!isWork(d) ? ' nonwork' : ''}" data-day="${ymd(d)}">
        <header><div class="ad-date"><b>${d.toLocaleDateString(undefined, { weekday: 'long' })}</b> ${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}${today ? ' <span class="today-pill">Today</span>' : ''}${!isWork(d) ? ' <span class="chip">Day off</span>' : ''}</div>
          <div class="ad-load">${evCount ? `${evCount} meeting${evCount > 1 ? 's' : ''} · busy ${fmtDur(load.busy)}` : 'No meetings'}${isWork(d) ? ` · free ${fmtDur(load.free)}` : ''}
          ${isWork(d) && load.work ? `<div class="loadbar"><i style="width:${Math.min(100, Math.round((load.busy / load.work) * 100))}%"></i></div>` : ''}</div></header>
        ${items.map(i => (i.kind === 'event' ? eventRow(i.e, d) : taskRow(i.t))).join('') || '<div class="ad-empty">Clear day ✨</div>'}
      </section>`;
    }
    return `${nextUpBanner()}<div class="agenda">${html || '<div class="tasks-empty">No meetings in this period.</div>'}</div>
      <div class="agenda-more"><button data-more>Show more days</button></div>`;
  }

  function weekDays() {
    const p = officeStore.prefs;
    const s = dayStart(ui.cursor);
    s.setDate(s.getDate() - ((s.getDay() - p.weekStart + 7) % 7));
    return [...Array(7)].map((_, i) => addDays(s, i));
  }

  function renderWeek() {
    const p = officeStore.prefs;
    const all = weekDays();
    const map = itemsByDay(all[0], addDays(all[6], 1));
    const days = all.filter(d => showDay(d, map.get(ymd(d))));
    // Hour range: working hours, expanded to fit meetings
    let startH = Math.floor(mins(p.workStart) / 60), endH = Math.ceil(mins(p.workEnd) / 60);
    for (const d of days) for (const it of map.get(ymd(d)) || []) {
      if (it.kind !== 'event' || it.e.allDay) continue;
      const s = evStart(it.e), en = evEnd(it.e);
      if (ymd(s) === ymd(d)) startH = Math.min(startH, s.getHours());
      if (ymd(en) === ymd(d)) endH = Math.max(endH, en.getHours() + (en.getMinutes() ? 1 : 0));
    }
    const HP = 52; // px per hour
    const hours = [...Array(Math.max(1, endH - startH))].map((_, i) => startH + i);
    const now = new Date();
    const cols = days.map(d => {
      const items = map.get(ymd(d)) || [];
      const timed = items.filter(i => i.kind === 'event' && !i.e.allDay);
      // Lane layout: overlapping meetings share width only within their own cluster.
      const placed = [];
      let cluster = [], lanes = [], clusterEnd = 0;
      const flush = () => { cluster.forEach(c => { c.n = lanes.length; }); cluster = []; lanes = []; };
      for (const i of timed) {
        const s = Math.max(evStart(i.e), new Date(d.getTime() + startH * 3600000));
        const en = Math.min(evEnd(i.e), new Date(d.getTime() + endH * 3600000));
        if (cluster.length && s >= clusterEnd) flush();
        let lane = lanes.findIndex(end => end <= s);
        if (lane < 0) { lane = lanes.length; lanes.push(en); } else lanes[lane] = en;
        const item = { i, s, en, lane, n: 1 };
        cluster.push(item); placed.push(item);
        clusterEnd = cluster.length === 1 ? en : Math.max(clusterEnd, en);
      }
      flush();
      const blocks = placed.map(({ i, s, en, lane, n }) => {
        const top = ((s - d) / 3600000 - startH) * HP, h = Math.max(18, ((en - s) / 3600000) * HP - 2);
        return `<div class="${cls(i.e)} wk-ev" data-ev="${esc(i.e.id)}" style="top:${top}px;height:${h}px;left:${(lane / n) * 100}%;width:${100 / n}%">
          <b>${esc(i.e.subject)}</b><small>${hm(evStart(i.e))}${i.e.location ? ` · ${esc(i.e.location)}` : ''}</small>${i.e.joinUrl && !i.e.cancelled ? `<a class="join-mini" href="${esc(i.e.joinUrl)}" target="_blank" rel="noopener" data-join>Join</a>` : ''}</div>`;
      }).join('');
      const tasks = items.filter(i => i.kind === 'task').map(i => {
        const top = i.t.time ? ((mins(i.t.time) / 60) - startH) * HP : 0;
        return i.t.time ? `<div class="wk-task" data-task="${i.t.id}" style="top:${Math.max(0, top)}px">✅ ${esc(i.t.title)}</div>` : '';
      }).join('');
      const nowLine = ymd(d) === ymd(now) && now.getHours() >= startH && now.getHours() < endH ? `<div class="now-line" style="top:${((now - d) / 3600000 - startH) * HP}px"></div>` : '';
      const ws = (mins(p.workStart) / 60 - startH) * HP, we = (mins(p.workEnd) / 60 - startH) * HP;
      return `<div class="wk-col${isWork(d) && p.highlightWork ? ' work' : ''}${ymd(d) === ymd(now) ? ' today' : ''}" data-day="${ymd(d)}" style="height:${hours.length * HP}px">
        ${isWork(d) ? `<div class="wk-workband" style="top:${ws}px;height:${we - ws}px"></div>` : ''}${blocks}${tasks}${nowLine}</div>`;
    });
    const allDayRow = days.map(d => {
      const items = (map.get(ymd(d)) || []).filter(i => (i.kind === 'event' && i.e.allDay) || (i.kind === 'task' && !i.t.time));
      return `<div class="wk-allday">${items.map(i => (i.kind === 'event' ? `<div class="${cls(i.e)} wk-ad" data-ev="${esc(i.e.id)}">${esc(i.e.subject)}</div>` : `<div class="wk-ad task" data-task="${i.t.id}">✅ ${esc(i.t.title)}</div>`)).join('')}</div>`;
    }).join('');
    const tmpl = `56px repeat(${days.length}, minmax(110px, 1fr))`;
    return `${nextUpBanner()}<div class="week" style="--cols:${tmpl}">
      <div class="wk-head" style="grid-template-columns:${tmpl}"><div></div>${days.map(d => `<div class="wk-dh${ymd(d) === ymd(now) ? ' today' : ''}${!isWork(d) ? ' nonwork' : ''}">${DAY_NAMES[d.getDay()]} <b>${d.getDate()}</b></div>`).join('')}</div>
      <div class="wk-head" style="grid-template-columns:${tmpl}"><div class="wk-adlabel">all-day</div>${allDayRow}</div>
      <div class="wk-body" style="grid-template-columns:${tmpl}">
        <div class="wk-hours">${hours.map(h => `<div style="height:${HP}px">${new Date(2000, 0, 1, h).toLocaleTimeString(undefined, { hour: 'numeric' })}</div>`).join('')}</div>
        ${cols.join('')}
      </div></div>
      ${days.length < 7 ? `<p class="hint">Hidden: ${all.filter(d => !days.includes(d)).map(d => DAY_NAMES[d.getDay()]).join(', ')} (no meetings / non-working). Change in ⚙ Customize.</p>` : ''}`;
  }

  function renderMonth() {
    const p = officeStore.prefs;
    const first = new Date(ui.cursor.getFullYear(), ui.cursor.getMonth(), 1);
    const start = addDays(first, -((first.getDay() - p.weekStart + 7) % 7));
    const days = [...Array(42)].map((_, i) => addDays(start, i));
    const map = itemsByDay(days[0], addDays(days[41], 1));
    const order = [...Array(7)].map((_, i) => (p.weekStart + i) % 7);
    // Hide non-working weekday columns entirely if none of their days have anything this month
    const cols = order.filter(wd => !p.hideNonWork || p.workDays.includes(wd) || days.some(d => d.getDay() === wd && d.getMonth() === first.getMonth() && (map.get(ymd(d)) || []).length));
    const weeks = [];
    for (let w = 0; w < 6; w++) {
      const row = days.slice(w * 7, w * 7 + 7);
      if (w > 3 && row.every(d => d.getMonth() !== first.getMonth())) break;
      weeks.push(row.filter(d => cols.includes(d.getDay())));
    }
    const today = ymd(new Date());
    const cell = d => {
      const items = map.get(ymd(d)) || [];
      const empty = !items.length;
      const c = ['mo-day', d.getMonth() !== first.getMonth() && 'other', ymd(d) === today && 'today', isWork(d) && p.highlightWork && 'work', !isWork(d) && 'nonwork', empty && p.hideEmpty && 'collapsed'].filter(Boolean).join(' ');
      return `<div class="${c}" data-day="${ymd(d)}"><div class="mo-num">${d.getDate()}${items.length ? ` <small>${items.length}</small>` : ''}</div>
        ${items.slice(0, 3).map(i => (i.kind === 'event'
    ? `<div class="${cls(i.e)} mo-ev" data-ev="${esc(i.e.id)}">${i.e.allDay ? '' : `<b>${hm(evStart(i.e))}</b> `}${esc(i.e.subject)}</div>`
    : `<div class="mo-ev task" data-task="${i.t.id}">✅ ${esc(i.t.title)}</div>`)).join('')}
        ${items.length > 3 ? `<div class="mo-more" data-day="${ymd(d)}">+${items.length - 3} more</div>` : ''}</div>`;
    };
    return `<div class="month" style="grid-template-columns:repeat(${cols.length}, 1fr)">
      ${cols.map(wd => `<div class="mo-dow${p.workDays.includes(wd) ? '' : ' nonwork'}">${DAY_NAMES[wd]}</div>`).join('')}
      ${weeks.map(r => r.map(cell).join('')).join('')}</div>`;
  }

  function rangeLabel() {
    if (ui.view === 'month') return ui.cursor.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    if (ui.view === 'week') { const w = weekDays(); return `${w[0].toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} – ${w[6].toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}`; }
    return `From ${ui.cursor.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}`;
  }

  function render() {
    if (root.closest('.hidden')) return;
    document.querySelectorAll('#ocal-modes button').forEach(b => b.classList.toggle('active', b.dataset.view === ui.view));
    document.getElementById('ocal-range').textContent = rangeLabel();
    office.renderStatus();
    root.innerHTML = ui.view === 'week' ? renderWeek() : ui.view === 'month' ? renderMonth() : renderAgenda();
    if (ui.view === 'week') root.querySelector('.now-line')?.scrollIntoView({ block: 'center' });
  }

  function move(n) {
    if (n === 0) { ui.cursor = dayStart(new Date()); ui.agendaExtra = 0; }
    else if (ui.view === 'month') ui.cursor = new Date(ui.cursor.getFullYear(), ui.cursor.getMonth() + n, 1);
    else ui.cursor = addDays(ui.cursor, 7 * n);
    render();
  }

  // ---------- Event details ----------
  function findEvent(id) { return officeStore.events().find(e => e.id === id); }

  function openEvent(e) {
    const s = evStart(e), en = evEnd(e);
    const when = e.allDay ? `${s.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })} · All day`
      : `${s.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })} · ${hm(s)} – ${hm(en)} (${fmtDur(Math.round((en - s) / 60000))})`;
    const att = e.attendees || [];
    const d = panel(e.subject, `
      <div class="evd">
        <p><b>🕘 ${esc(when)}</b></p>
        ${e.location ? `<p>📍 ${esc(e.location)}</p>` : ''}
        ${e.organizer ? `<p>👤 Organizer: ${esc(e.organizer)}</p>` : ''}
        ${att.length ? `<p>👥 ${att.length} attendee(s): ${esc(att.slice(0, 12).join(', '))}${att.length > 12 ? '…' : ''}</p>` : ''}
        ${e.cancelled ? '<p class="bad">❌ This meeting was cancelled.</p>' : ''}
        ${e.preview ? `<div class="evd-preview">${esc(e.preview)}</div>` : ''}
        ${e.lite ? '<p class="hint">Only the title and time are synced to this device. Join links and details appear on a device signed in to Microsoft (or after importing the .ics here).</p>' : ''}
      </div>
      <div class="dialog-actions">
        ${e.joinUrl && !e.cancelled ? `<a class="join-btn big" href="${esc(e.joinUrl)}" target="_blank" rel="noopener">🎥 Join meeting</a>` : ''}
        ${e.webLink ? `<a class="btn-link" href="${esc(e.webLink)}" target="_blank" rel="noopener">Open in Outlook</a>` : ''}
        <span class="spacer"></span>
        <button class="evd-note">📝 Meeting note</button>
        <button class="evd-task">✅ Follow-up task</button>
      </div>`, { wide: false });
    d.querySelector('.evd-note').onclick = async () => { d.close(); await meetingNote(e); };
    d.querySelector('.evd-task').onclick = () => {
      d.close();
      app.tasksView.newTask({ title: `Follow up: ${e.subject}`, due: ymd(addDays(s, 1)), project: 'Meetings', notes: `From meeting on ${when}` });
    };
  }

  async function meetingNote(e) {
    const s = evStart(e);
    const date = ymd(s);
    const name = `${date} ${e.subject}`.replace(/[\\/:*?"<>|#^[\]]/g, '-').slice(0, 120);
    const path = `Meetings/${name}.md`;
    if (app.state.notes.has(path)) { office.hide(); return app.openNote(path); }
    const tplPath = 'Templates/Meeting Notes.md';
    const people = (e.attendees || []).slice(0, 20).map(a => `[[${a}]]`).join(', ');
    let body;
    if (app.state.notes.has(tplPath)) {
      body = app.state.notes.get(tplPath).content.replace(/\{\{title\}\}/g, e.subject).replace(/\{\{date\}\}/g, date).replace(/\{\{time\}\}/g, e.allDay ? '' : hm(s))
        .replace(/\*\*Attendees:\*\*\s*$/m, `**Attendees:** ${people}`);
    } else {
      body = `---\ntags: [meeting]\ndate: ${date}\n---\n# ${e.subject}\n**When:** ${date}${e.allDay ? '' : ` ${hm(s)}`}\n**Organizer:** ${e.organizer || ''}\n**Attendees:** ${people}\n\n## Agenda\n- \n\n## Notes\n\n## Decisions\n- \n\n## Action items\n- [ ] \n`;
    }
    office.hide();
    await app.createNote('Meetings', name, body);
    toast('📝 Meeting note created in “Meetings”');
  }

  // ---------- Customise ----------
  async function customize() {
    const p = officeStore.prefs;
    const dayChecks = [0, 1, 2, 3, 4, 5, 6].map(i => ({ name: `wd${i}`, type: 'checkbox', label: `Work on ${DAY_NAMES[i]}`, value: p.workDays.includes(i) }));
    const r = await form({
      title: '⚙ Customise calendar',
      message: 'Choose your working days and what to hide. Applies on all your devices.',
      okText: 'Save',
      fields: [
        ...dayChecks,
        { name: 'workStart', type: 'time', label: 'Work day starts', value: p.workStart },
        { name: 'workEnd', type: 'time', label: 'Work day ends', value: p.workEnd },
        { name: 'hideNonWork', type: 'checkbox', label: 'Hide non-working days (they still show if they have a meeting)', value: p.hideNonWork },
        { name: 'hideEmpty', type: 'checkbox', label: 'Hide clear days with no meetings or tasks', value: p.hideEmpty },
        { name: 'highlightWork', type: 'checkbox', label: 'Highlight my working days and hours', value: p.highlightWork },
        { name: 'showTasks', type: 'checkbox', label: 'Show my tasks in the calendar', value: p.showTasks },
        { name: 'showFree', type: 'checkbox', label: 'Show events marked “Free”', value: p.showFree },
        { name: 'showDeclined', type: 'checkbox', label: 'Show meetings I declined', value: p.showDeclined },
        { name: 'showCancelled', type: 'checkbox', label: 'Show cancelled meetings', value: p.showCancelled },
        { name: 'weekStart', type: 'select', label: 'Week starts on', value: p.weekStart, options: [[1, 'Monday'], [0, 'Sunday'], [6, 'Saturday']] },
        { name: 'defaultView', type: 'select', label: 'Default view', value: p.defaultView, options: [['agenda', 'Agenda'], ['week', 'Week'], ['month', 'Month']] },
        { name: 'agendaDays', type: 'number', label: 'Days shown in Agenda', value: p.agendaDays },
        { name: 'remindMins', type: 'select', label: 'Meeting pop-up reminder (this device)', value: officeStore.settings.remindMins, options: [[0, 'Off'], [1, '1 minute before'], [5, '5 minutes before'], [10, '10 minutes before'], [15, '15 minutes before']] },
      ],
    });
    if (!r) return;
    const workDays = [0, 1, 2, 3, 4, 5, 6].filter(i => r[`wd${i}`]);
    await officeStore.savePrefs({
      workDays: workDays.length ? workDays : p.workDays, workStart: r.workStart || p.workStart, workEnd: r.workEnd || p.workEnd,
      hideNonWork: r.hideNonWork, hideEmpty: r.hideEmpty, highlightWork: r.highlightWork, showTasks: r.showTasks,
      showFree: r.showFree, showDeclined: r.showDeclined, showCancelled: r.showCancelled,
      weekStart: Number(r.weekStart), defaultView: r.defaultView, agendaDays: Math.min(60, Math.max(3, Number(r.agendaDays) || 14)),
    });
    await officeStore.saveSettings({ remindMins: Number(r.remindMins) });
    toast('Calendar preferences saved');
  }

  // ---------- Events ----------
  document.querySelectorAll('#ocal-modes button').forEach(b => b.addEventListener('click', () => { ui.view = b.dataset.view; render(); }));
  document.getElementById('ocal-prev').onclick = () => move(-1);
  document.getElementById('ocal-next').onclick = () => move(1);
  document.getElementById('ocal-today').onclick = () => move(0);
  document.getElementById('ocal-custom').onclick = customize;

  root.addEventListener('click', e => {
    if (e.target.closest('[data-join]')) return; // let link open
    if (e.target.matches('[data-more]')) { ui.agendaExtra += 14; return render(); }
    if (e.target.matches('.cal-task-check')) { app.tasksView.toggleDone(e.target.closest('[data-task]').dataset.task, true); return; }
    const ev = e.target.closest('[data-ev]');
    if (ev) { const x = findEvent(ev.dataset.ev); if (x) openEvent(x); return; }
    const t = e.target.closest('[data-task]');
    if (t) { const task = taskStore.get(t.dataset.task); if (task) app.tasksView.editTask(task); return; }
    const day = e.target.closest('.mo-day, .mo-more');
    if (day) { ui.view = 'agenda'; ui.cursor = new Date(`${day.dataset.day}T00:00:00`); ui.agendaExtra = 0; render(); }
  });

  officeStore.addEventListener('change', render);
  taskStore.addEventListener('change', render);
  setInterval(() => { if (ui.view !== 'month') render(); }, 60000); // keep "now" markers fresh

  return { render, customize, openEvent, meetingNote, setView: v => { ui.view = v; render(); } };
}

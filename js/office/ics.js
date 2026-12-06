// .ics (iCalendar) parser for calendars exported from Outlook / Teams / Google.
// Handles TZID via embedded VTIMEZONE blocks or IANA/Windows zone names, all-day events,
// and common recurrence rules (DAILY/WEEKLY/MONTHLY/YEARLY with INTERVAL, COUNT, UNTIL, BYDAY, EXDATE).

// Common Windows time-zone names (used by Outlook) → IANA
const WIN_TZ = {
  'Eastern Standard Time': 'America/New_York', 'Central Standard Time': 'America/Chicago', 'Mountain Standard Time': 'America/Denver',
  'Pacific Standard Time': 'America/Los_Angeles', 'US Mountain Standard Time': 'America/Phoenix', 'Alaskan Standard Time': 'America/Anchorage',
  'Hawaiian Standard Time': 'Pacific/Honolulu', 'Atlantic Standard Time': 'America/Halifax', 'GMT Standard Time': 'Europe/London',
  'Greenwich Standard Time': 'Atlantic/Reykjavik', 'W. Europe Standard Time': 'Europe/Berlin', 'Romance Standard Time': 'Europe/Paris',
  'Central Europe Standard Time': 'Europe/Budapest', 'Central European Standard Time': 'Europe/Warsaw', 'E. Europe Standard Time': 'Europe/Chisinau',
  'FLE Standard Time': 'Europe/Kiev', 'GTB Standard Time': 'Europe/Bucharest', 'Russian Standard Time': 'Europe/Moscow',
  'India Standard Time': 'Asia/Kolkata', 'China Standard Time': 'Asia/Shanghai', 'Tokyo Standard Time': 'Asia/Tokyo',
  'Singapore Standard Time': 'Asia/Singapore', 'AUS Eastern Standard Time': 'Australia/Sydney', 'Arabian Standard Time': 'Asia/Dubai',
  'Israel Standard Time': 'Asia/Jerusalem', 'Korea Standard Time': 'Asia/Seoul', 'SE Asia Standard Time': 'Asia/Bangkok',
  'South Africa Standard Time': 'Africa/Johannesburg', 'E. South America Standard Time': 'America/Sao_Paulo', 'UTC': 'UTC', 'Coordinated Universal Time': 'UTC',
};

// Unfold lines and parse into { name, params, value }.
function parseLines(text) {
  const raw = text.replace(/\r\n/g, '\n').replace(/\n[ \t]/g, '').split('\n');
  return raw.filter(Boolean).map(line => {
    const i = line.indexOf(':');
    const head = line.slice(0, i), value = line.slice(i + 1);
    const [name, ...ps] = head.split(';');
    const params = {};
    ps.forEach(p => { const [k, v] = p.split('='); params[k.toUpperCase()] = (v || '').replace(/^"|"$/g, ''); });
    return { name: name.toUpperCase(), params, value };
  });
}

const unesc = s => s.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1');

// Offset (minutes east of UTC) of an IANA zone at a given UTC instant.
function ianaOffset(tz, utcMs) {
  try {
    const dtf = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const p = Object.fromEntries(dtf.formatToParts(new Date(utcMs)).map(x => [x.type, x.value]));
    const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
    return Math.round((asUtc - utcMs) / 60000);
  } catch { return null; }
}

// VTIMEZONE rule: n-th weekday of month (e.g. BYMONTH=3;BYDAY=2SU, -1SU = last)
function nthWeekday(year, month, spec) {
  const m = /^(-?\d)?(SU|MO|TU|WE|TH|FR|SA)$/.exec(spec || '');
  if (!m) return null;
  const n = Number(m[1] || 1), wd = DAYS.indexOf(m[2]);
  if (n > 0) { const d = new Date(Date.UTC(year, month - 1, 1)); d.setUTCDate(1 + ((wd - d.getUTCDay() + 7) % 7) + (n - 1) * 7); return d; }
  const d = new Date(Date.UTC(year, month, 0)); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() - wd + 7) % 7)); return d;
}

const parseOffset = s => { const m = /([+-])(\d\d)(\d\d)/.exec(s || ''); return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0; };
const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

function buildZones(lines) {
  const zones = {};
  let cur = null, sub = null;
  for (const l of lines) {
    if (l.name === 'BEGIN' && l.value === 'VTIMEZONE') cur = { std: null, dst: null };
    else if (cur && l.name === 'TZID' && !sub) cur.id = l.value;
    else if (cur && l.name === 'BEGIN' && (l.value === 'STANDARD' || l.value === 'DAYLIGHT')) sub = { kind: l.value };
    else if (sub && l.name === 'TZOFFSETTO') sub.offset = parseOffset(l.value);
    else if (sub && l.name === 'DTSTART') sub.start = l.value;
    else if (sub && l.name === 'RRULE') sub.rule = Object.fromEntries(l.value.split(';').map(x => x.split('=')));
    else if (sub && l.name === 'END' && (l.value === 'STANDARD' || l.value === 'DAYLIGHT')) { cur[sub.kind === 'STANDARD' ? 'std' : 'dst'] = sub; sub = null; }
    else if (cur && l.name === 'END' && l.value === 'VTIMEZONE') { if (cur.id) zones[cur.id] = cur; cur = null; }
  }
  return zones;
}

// Convert a wall-clock time in zone `tzid` to a UTC Date.
function zonedToUtc(y, mo, d, h, mi, s, tzid, zones) {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  const iana = WIN_TZ[tzid] || (tzid && tzid.includes('/') ? tzid.replace(/^\/+/, '') : null);
  if (iana) {
    const off1 = ianaOffset(iana, guess);
    if (off1 != null) {
      const off2 = ianaOffset(iana, guess - off1 * 60000);
      return new Date(guess - (off2 ?? off1) * 60000);
    }
  }
  const z = zones[tzid];
  if (z) {
    const std = z.std?.offset ?? 0;
    if (!z.dst?.rule || !z.std?.rule) return new Date(guess - std * 60000);
    const dstStart = nthWeekday(y, Number(z.dst.rule.BYMONTH), z.dst.rule.BYDAY);
    const stdStart = nthWeekday(y, Number(z.std.rule.BYMONTH), z.std.rule.BYDAY);
    const local = new Date(guess);
    const inDst = dstStart < stdStart ? local >= dstStart && local < stdStart : !(local >= stdStart && local < dstStart);
    return new Date(guess - (inDst ? z.dst.offset : std) * 60000);
  }
  return new Date(y, mo - 1, d, h, mi, s); // floating → local time
}

function parseDate(prop, zones) {
  const v = prop.value;
  if (prop.params.VALUE === 'DATE' || /^\d{8}$/.test(v)) return { allDay: true, date: `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}` };
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(v);
  if (!m) return null;
  const [, y, mo, d, h, mi, s, z] = m.map((x, i) => (i && i < 7 ? Number(x) : x));
  const dt = z ? new Date(Date.UTC(y, mo - 1, d, h, mi, s)) : zonedToUtc(y, mo, d, h, mi, s, prop.params.TZID, zones);
  return { allDay: false, date: dt };
}

// Expand recurrence into instances within [from, to].
function expand(ev, rule, exdates, from, to) {
  const r = Object.fromEntries(rule.split(';').map(x => x.split('=')));
  const freq = r.FREQ, interval = Number(r.INTERVAL || 1);
  const count = r.COUNT ? Number(r.COUNT) : Infinity;
  const until = r.UNTIL ? (/^\d{8}$/.test(r.UNTIL) ? new Date(`${r.UNTIL.slice(0, 4)}-${r.UNTIL.slice(4, 6)}-${r.UNTIL.slice(6, 8)}T23:59:59`) : new Date(r.UNTIL.replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z?$/, '$1-$2-$3T$4:$5:$6Z'))) : null;
  const byDay = r.BYDAY ? r.BYDAY.split(',').map(x => DAYS.indexOf(x.slice(-2))) : null;
  const start = ev.allDay ? new Date(`${ev.start}T00:00:00`) : new Date(ev.start);
  const dur = (ev.allDay ? new Date(`${ev.end}T00:00:00`) : new Date(ev.end)) - start;
  const out = [];
  let n = 0;
  const push = d => {
    n++;
    if (d < from || d > to) return;
    const key = d.getTime();
    if (exdates.has(key) || exdates.has(ymdKey(d))) return;
    const s = ev.allDay ? ymdLocal(d) : d.toISOString();
    const e = ev.allDay ? ymdLocal(new Date(d.getTime() + dur)) : new Date(d.getTime() + dur).toISOString();
    out.push({ ...ev, id: `${ev.id}_${key}`, start: s, end: e, recurring: true });
  };
  const cur = new Date(start);
  for (let guard = 0; guard < 5000 && n < count; guard++) {
    if (until && cur > until) break;
    if (cur > to) break;
    if (freq === 'WEEKLY' && byDay) {
      const weekStart = new Date(cur); weekStart.setDate(cur.getDate() - cur.getDay());
      for (const wd of byDay.sort()) {
        const d = new Date(weekStart); d.setDate(weekStart.getDate() + wd);
        d.setHours(start.getHours(), start.getMinutes(), start.getSeconds(), 0);
        if (d < start || (until && d > until) || n >= count) continue;
        push(d);
      }
      cur.setDate(cur.getDate() + 7 * interval);
    } else {
      push(new Date(cur));
      if (freq === 'DAILY') cur.setDate(cur.getDate() + interval);
      else if (freq === 'WEEKLY') cur.setDate(cur.getDate() + 7 * interval);
      else if (freq === 'MONTHLY') cur.setMonth(cur.getMonth() + interval);
      else if (freq === 'YEARLY') cur.setFullYear(cur.getFullYear() + interval);
      else break;
    }
  }
  return out;
}
const ymdLocal = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const ymdKey = d => ymdLocal(d);

export function parseICS(text, { from = new Date(Date.now() - 60 * 864e5), to = new Date(Date.now() + 365 * 864e5) } = {}) {
  const lines = parseLines(text);
  const zones = buildZones(lines);
  const events = [];
  const overrides = new Map(); // uid -> Map(recurrenceKey -> event)
  let cur = null, depth = 0;
  for (const l of lines) {
    if (l.name === 'BEGIN' && l.value === 'VEVENT') { cur = { props: {}, ex: [] }; depth = 0; continue; }
    if (!cur) continue;
    if (l.name === 'BEGIN') { depth++; continue; } // skip VALARM etc.
    if (l.name === 'END' && l.value !== 'VEVENT') { depth--; continue; }
    if (depth > 0) continue;
    if (l.name === 'END' && l.value === 'VEVENT') {
      const p = cur.props;
      const s = p.DTSTART && parseDate(p.DTSTART, zones);
      if (s) {
        let e = p.DTEND ? parseDate(p.DTEND, zones) : null;
        if (!e && p.DURATION) {
          const m = /P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?/.exec(p.DURATION.value);
          const ms = ((+m[1] || 0) * 1440 + (+m[2] || 0) * 60 + (+m[3] || 0)) * 60000;
          e = { allDay: s.allDay, date: s.allDay ? ymdLocal(new Date(new Date(`${s.date}T00:00:00`).getTime() + ms)) : new Date(s.date.getTime() + ms) };
        }
        if (!e) e = s.allDay ? { allDay: true, date: ymdLocal(new Date(new Date(`${s.date}T00:00:00`).getTime() + 864e5)) } : { allDay: false, date: new Date(s.date.getTime() + 30 * 60000) };
        const desc = p.DESCRIPTION ? unesc(p.DESCRIPTION.value) : '';
        const joinUrl = (/(https:\/\/teams\.microsoft\.com\/l\/meetup-join\/[^\s>"]+|https:\/\/[\w.-]*zoom\.us\/j\/[^\s>"]+|https:\/\/meet\.google\.com\/[^\s>"]+)/.exec(desc) || [])[1] || p['X-MICROSOFT-SKYPETEAMSMEETINGURL']?.value || '';
        const ev = {
          id: `ics_${(p.UID?.value || Math.random().toString(36)).slice(0, 80)}`,
          subject: p.SUMMARY ? unesc(p.SUMMARY.value) : '(no title)',
          start: s.allDay ? s.date : s.date.toISOString(),
          end: e.allDay ? e.date : e.date.toISOString(),
          allDay: s.allDay,
          location: p.LOCATION ? unesc(p.LOCATION.value) : '',
          joinUrl, online: !!joinUrl,
          organizer: (p.ORGANIZER?.params.CN || p.ORGANIZER?.value.replace(/^mailto:/i, '') || ''),
          attendees: cur.attendees || [],
          showAs: ({ FREE: 'free', TENTATIVE: 'tentative', OOF: 'oof' })[(p['X-MICROSOFT-CDO-BUSYSTATUS']?.value || p.TRANSP?.value === 'TRANSPARENT' && 'FREE' || 'BUSY').toUpperCase()] || 'busy',
          cancelled: (p.STATUS?.value || '').toUpperCase() === 'CANCELLED',
          preview: desc.replace(/_{5,}[\s\S]*/, '').slice(0, 400),
          source: 'ics',
        };
        if (p['RECURRENCE-ID']) {
          const rid = parseDate(p['RECURRENCE-ID'], zones);
          const key = rid.allDay ? rid.date : rid.date.getTime();
          if (!overrides.has(ev.id)) overrides.set(ev.id, new Map());
          overrides.get(ev.id).set(key, ev);
        } else if (p.RRULE) {
          const ex = new Set(cur.ex.flatMap(x => x.value.split(',').map(v => { const d = parseDate({ value: v, params: x.params }, zones); return d ? (d.allDay ? d.date : d.date.getTime()) : null; })).filter(Boolean));
          events.push(...expand(ev, p.RRULE.value, ex, from, to));
        } else {
          events.push(ev);
        }
      }
      cur = null;
      continue;
    }
    if (l.name === 'EXDATE') cur.ex.push(l);
    else if (l.name === 'ATTENDEE') (cur.attendees ||= []).push(l.params.CN || l.value.replace(/^mailto:/i, ''));
    else cur.props[l.name] = l;
  }
  // Apply single-instance overrides (moved / cancelled occurrences)
  const result = [];
  for (const ev of events) {
    const base = ev.id.replace(/_\d+$/, '');
    const ov = overrides.get(base);
    const key = ev.allDay ? ev.start : new Date(ev.start).getTime();
    if (ov && ov.has(key)) { result.push({ ...ov.get(key), id: ev.id }); ov.delete(key); } else result.push(ev);
  }
  for (const ov of overrides.values()) for (const ev of ov.values()) result.push(ev); // overrides whose base wasn't found
  return result.filter(e => (e.allDay ? new Date(`${e.end}T00:00:00`) : new Date(e.end)) >= from && (e.allDay ? new Date(`${e.start}T00:00:00`) : new Date(e.start)) <= to)
    .sort((a, b) => String(a.start).localeCompare(String(b.start)));
}

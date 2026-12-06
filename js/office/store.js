// Office workspace data layer.
// - Full meeting details (join links, attendees, previews) and ALL email data: this device only.
// - Synced to the vault (.vaultnotes/office-calendar.json): meeting titles + times only, and calendar view preferences.
import { db } from '../db.js';

export const OFFICE_PATH = '.vaultnotes/office-calendar.json';

export const DEFAULT_PREFS = {
  workDays: [1, 2, 3, 4, 5],   // 0=Sun … 6=Sat
  workStart: '09:00',
  workEnd: '18:00',
  hideNonWork: true,           // hide non-working days (unless they have meetings)
  hideEmpty: false,            // hide days with no meetings/tasks
  highlightWork: true,
  showTasks: true,
  showCancelled: false,
  showFree: true,
  showDeclined: false,
  weekStart: 1,                // 1 = Monday, 0 = Sunday
  defaultView: 'agenda',
  agendaDays: 14,
  updatedAt: 0,
};

// Local-only settings (not synced): Microsoft app registration, reminders.
export const DEFAULT_LOCAL = { clientId: '', tenant: 'organizations', remindMins: 5, refreshMins: 10, pastDays: 30, futureDays: 120 };

const lite = e => ({ id: e.id, s: e.subject, start: e.start, end: e.end, allDay: e.allDay, showAs: e.showAs, online: !!e.online, cancelled: !!e.cancelled, response: e.response || '' });
const unlite = (e, source) => ({ id: e.id, subject: e.s, start: e.start, end: e.end, allDay: e.allDay, showAs: e.showAs, online: e.online, cancelled: e.cancelled, response: e.response, source, lite: true });

class OfficeStore extends EventTarget {
  constructor() {
    super();
    this.path = OFFICE_PATH;
    this.doc = { version: 1, prefs: { ...DEFAULT_PREFS }, sources: {} };
    this.local = { graph: null, ics: null }; // full events per source on this device
    this.sync = { sha: null, dirty: false };
    this.settings = { ...DEFAULT_LOCAL };
    this.loaded = false;
  }

  async load() {
    this.doc = await db.getMeta('office.doc', this.doc);
    this.doc.prefs = { ...DEFAULT_PREFS, ...this.doc.prefs };
    this.local.graph = await db.getMeta('office.events.graph', null);
    this.local.ics = await db.getMeta('office.events.ics', null);
    this.sync = await db.getMeta('office.sync', this.sync);
    this.settings = { ...DEFAULT_LOCAL, ...(await db.getMeta('office.settings', {})) };
    this.loaded = true;
    this.emit();
  }

  emit() { this.dispatchEvent(new Event('change')); }
  get prefs() { return this.doc.prefs; }

  async persist(dirty = true) {
    if (dirty) { this.sync.dirty = true; this.dispatchEvent(new Event('edited')); }
    await db.setMeta('office.doc', this.doc);
    await db.setMeta('office.sync', this.sync);
    this.emit();
  }

  async savePrefs(p) { this.doc.prefs = { ...this.doc.prefs, ...p, updatedAt: Date.now() }; await this.persist(); }
  async saveSettings(s) { this.settings = { ...this.settings, ...s }; await db.setMeta('office.settings', this.settings); this.emit(); }

  // Replace a source's events (graph fetch or ics import).
  async setEvents(source, events, meta = {}) {
    const rec = { at: Date.now(), events, ...meta };
    this.local[source] = rec;
    await db.setMeta(`office.events.${source}`, rec);
    this.doc.sources[source] = { at: rec.at, events: events.map(lite), ...(meta.label ? { label: meta.label } : {}) };
    await this.persist();
  }

  async clearSource(source) {
    this.local[source] = null;
    await db.setMeta(`office.events.${source}`, null);
    delete this.doc.sources[source];
    await this.persist();
  }

  // Events for display: prefer this device's full data, else the synced titles/times.
  events() {
    const out = [];
    const seen = new Set();
    for (const source of ['graph', 'ics']) {
      const loc = this.local[source], syn = this.doc.sources[source];
      const useLocal = loc && (!syn || loc.at >= syn.at);
      const list = useLocal ? loc.events : syn ? syn.events.map(e => unlite(e, source)) : [];
      for (const e of list) {
        const key = `${(e.subject || '').toLowerCase()}|${String(e.start).slice(0, 16)}`;
        if (seen.has(key)) continue; // same meeting in both sources → keep Graph version
        seen.add(key);
        out.push(e);
      }
    }
    return out;
  }

  info(source) {
    const loc = this.local[source], syn = this.doc.sources[source];
    if (!loc && !syn) return null;
    const at = Math.max(loc?.at || 0, syn?.at || 0);
    return { at, count: (loc && loc.at >= (syn?.at || 0) ? loc.events : syn.events).length, fromOtherDevice: !loc || (syn && syn.at > loc.at), label: loc?.label || syn?.label };
  }

  // ----- sync hooks -----
  serialize() { return `${JSON.stringify(this.doc, null, 1)}\n`; }
  async syncState() { if (!this.loaded) await this.load(); return { text: this.serialize(), sha: this.sync.sha, dirty: this.sync.dirty }; }

  async mergeRemote(text, sha) {
    let remote;
    try { remote = JSON.parse(text); } catch { return false; }
    let changed = false;
    if ((remote.prefs?.updatedAt || 0) > (this.doc.prefs.updatedAt || 0)) { this.doc.prefs = { ...DEFAULT_PREFS, ...remote.prefs }; changed = true; }
    for (const [src, r] of Object.entries(remote.sources || {})) {
      if (!this.doc.sources[src] || r.at > this.doc.sources[src].at) { this.doc.sources[src] = r; changed = true; }
    }
    this.sync.sha = sha;
    this.sync.dirty = this.serialize() !== `${JSON.stringify({ ...remote }, null, 1)}\n`;
    await this.persist(false);
    return changed;
  }

  async markSynced(sha, text) {
    this.sync.sha = sha;
    if (this.serialize() === text) this.sync.dirty = false;
    await db.setMeta('office.sync', this.sync);
  }
}

export const officeStore = new OfficeStore();

// ----- Pinned emails & saved searches (this device only) -----
export const mailLocal = {
  async pinned() { return db.getMeta('office.mail.pinned', []); },
  async setPinned(list) { return db.setMeta('office.mail.pinned', list); },
  async searches() { return db.getMeta('office.mail.searches', ['invoice', 'PO number', 'deadline', 'meeting notes', 'approval']); },
  async setSearches(list) { return db.setMeta('office.mail.searches', list); },
  async cache(kind) { return db.getMeta(`office.mail.cache.${kind}`, null); },
  async setCache(kind, items) { return db.setMeta(`office.mail.cache.${kind}`, { at: Date.now(), items }); },
};

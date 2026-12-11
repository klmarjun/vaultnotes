// 🏢 Office workspace (opt-in): Teams/Outlook calendar + email quick access.
// Loaded only when enabled in Settings → Workspaces. Adds its own sidebar section, views and styles.
import { db } from '../db.js';
import { registerDataStore } from '../sync.js';
import { esc, toast, panel, form, confirmBox } from '../ui.js';
import { officeStore } from './store.js';
import { MsGraph, REDIRECT_URI, explainAuthError } from './msgraph.js';
import { parseICS } from './ics.js';
import { initCalendarView } from './calendar-view.js';
import { initMailView } from './mail-view.js';

let instance = null;

export async function initOffice(app) {
  if (instance) return instance;
  const css = document.createElement('link');
  css.rel = 'stylesheet'; css.href = 'css/office.css?v=10';
  document.head.append(css);

  await officeStore.load();
  registerDataStore(officeStore);
  officeStore.addEventListener('edited', app.scheduleSync);

  // ---------- DOM ----------
  const side = document.createElement('div');
  side.id = 'office-side';
  side.innerHTML = `<div class="section-label">🏢 Office</div>
    <button class="nav-btn" id="btn-ocal" title="Calendar (Alt/Option+C)">📅 Calendar <span id="ocal-badge" class="badge hidden"></span></button>
    <button class="nav-btn" id="btn-omail" title="Email quick access (Alt/Option+M)">✉️ Email quick access</button>`;
  document.getElementById('btn-tasks').after(side);

  const view = document.createElement('section');
  view.id = 'office-view';
  view.className = 'hidden';
  view.innerHTML = `
    <header class="office-top">
      <button class="office-sidebar-toggle" title="Toggle sidebar">☰</button>
      <div class="office-tabs mode-switch"><button data-otab="calendar">📅 Calendar</button><button data-otab="mail">✉️ Email</button></div>
      <div id="office-status" class="office-status"></div>
      <span class="spacer"></span>
      <button id="office-refresh" title="Refresh from Microsoft">⟳ Refresh</button>
      <button id="office-connect" class="primary">Connect</button>
      <button id="office-close" title="Back to notes">✕</button>
    </header>
    <div id="office-pane-calendar" class="office-pane">
      <div class="ocal-bar">
        <div id="ocal-modes" class="mode-switch"><button data-view="agenda">Agenda</button><button data-view="week">Week</button><button data-view="month">Month</button></div>
        <button id="ocal-prev">‹</button><button id="ocal-today">Today</button><button id="ocal-next">›</button>
        <b id="ocal-range"></b><span class="spacer"></span>
        <button id="ocal-import" title="Import an .ics calendar file exported from Outlook">⬆ Import .ics</button>
        <button id="ocal-custom">⚙ Customise</button>
      </div>
      <div id="office-cal"></div>
    </div>
    <div id="office-pane-mail" class="office-pane hidden">
      <div class="omail-bar">
        <input id="omail-search" type="search" placeholder="Search all your email (Enter) — e.g. invoice 4471, Ravi budget, PO number" autocomplete="off" />
        <div id="omail-presets" class="omail-presets"></div>
        <div id="omail-saved" class="omail-saved"></div>
      </div>
      <div class="omail-split"><div id="omail-list"></div><div id="omail-detail"></div></div>
    </div>`;
  document.getElementById('tasks-view').after(view);

  const icsInput = document.createElement('input');
  icsInput.type = 'file'; icsInput.accept = '.ics,text/calendar'; icsInput.hidden = true;
  document.body.append(icsInput);

  // ---------- Microsoft connection ----------
  const msal = () => (officeStore.settings.clientId ? new MsGraph({ clientId: officeStore.settings.clientId, tenant: officeStore.settings.tenant }) : null);
  let account = null;
  let signedIn = false;
  async function refreshAuthState() {
    const g = msal();
    const t = g ? await g.tokens() : null;
    signedIn = !!t?.refresh_token;
    account = t?.account || null;
  }
  await refreshAuthState();

  async function graph() { await refreshAuthState(); return signedIn ? msal() : null; }

  function handleGraphError(e) {
    console.warn(e);
    if (e.code === 'reauth' || e.code === 'not_signed_in' || e.status === 401) {
      signedIn = false; renderStatus();
      toast(esc(e.message), { kind: 'warn', timeout: 10000, actions: [['Sign in', signIn]] });
    } else if (e.status === 403) {
      toast(esc(explainAuthError(`${e.code} ${e.message}`)), { kind: 'bad', timeout: 12000 });
    } else toast(`Microsoft: ${esc(e.message)}`, { kind: 'bad', timeout: 8000 });
  }

  async function signIn() {
    if (!officeStore.settings.clientId) return setup();
    try {
      toast('A Microsoft sign-in window opened — finish signing in there.', { timeout: 6000 });
      await msal().signIn({ loginHint: account?.email || '' });
      await refreshAuthState();
      toast(`✅ Connected to Microsoft as ${esc(account?.email || '')}`);
      renderStatus();
      await refreshCalendar();
      if (current === 'mail') mail.load();
    } catch (e) {
      toast(`Sign-in failed: ${esc(e.message)}`, { kind: 'bad', timeout: 15000, actions: [['Request for IT', requestForIT]] });
    }
  }

  async function signOut() {
    if (!(await confirmBox('Sign out of Microsoft?', 'Meetings already loaded stay visible. Cached emails on this device are removed.', { okText: 'Sign out', danger: true }))) return;
    await msal()?.signOut();
    for (const k of ['recent', 'unread', 'flagged', 'important', 'attachments']) await db.setMeta(`office.mail.cache.${k}`, null);
    await refreshAuthState();
    renderStatus();
  }

  let refreshing = false;
  async function refreshCalendar({ quiet = false } = {}) {
    const g = await graph();
    if (!g || refreshing) return;
    refreshing = true; renderStatus();
    try {
      const s = officeStore.settings;
      const from = new Date(Date.now() - s.pastDays * 864e5), to = new Date(Date.now() + s.futureDays * 864e5);
      const events = await g.calendarView(from.toISOString(), to.toISOString());
      await officeStore.setEvents('graph', events, { label: account?.email || 'Microsoft 365' });
      if (!quiet) toast(`📅 ${events.length} meetings synced from Outlook/Teams`);
    } catch (e) {
      if (!quiet || e.status !== 401) handleGraphError(e);
    } finally { refreshing = false; renderStatus(); }
  }

  // Complete a full-page-redirect sign-in (popup blocked case)
  const pending = localStorage.getItem('vn-auth-result');
  if (pending && msal()) {
    try { await msal().completeSignIn(JSON.parse(pending)); await refreshAuthState(); toast('✅ Connected to Microsoft'); refreshCalendar(); } catch (e) { toast(`Sign-in failed: ${esc(e.message)}`, { kind: 'bad', timeout: 12000 }); }
    history.replaceState(null, '', location.pathname);
    show('calendar');
  }

  // ---------- Setup / connect panel ----------
  function requestForIT() {
    const text = `Hello IT team,

I'd like to connect a personal productivity web app ("VaultNotes", a notes/tasks app hosted on GitHub Pages) to my Microsoft 365 calendar and mailbox, read-only, for my own account.

Could you please either (a) register an app for me, or (b) grant admin consent for this app registration:

- Platform: Single-page application (SPA)
- Redirect URI: ${REDIRECT_URI}
- Delegated Microsoft Graph permissions (read-only): User.Read, Calendars.Read, Mail.Read, offline_access
- Supported account types: Accounts in this organizational directory only
${officeStore.settings.clientId ? `- Application (client) ID: ${officeStore.settings.clientId}\n` : ''}
Data handling: everything runs in my browser. Emails and meeting details are fetched directly from Microsoft Graph and cached only on my device; nothing is sent to any third-party server. Only meeting titles/times are stored in my private repository.

Thank you!`;
    const d = panel('Request for IT', `<p class="hint">Copy this and send it to your IT/service desk (or raise a ticket).</p><textarea class="it-req" rows="18" readonly>${esc(text)}</textarea>
      <div class="dialog-actions"><span class="spacer"></span><button class="primary it-copy">📋 Copy</button></div>`, { wide: true });
    d.querySelector('.it-copy').onclick = async () => { await navigator.clipboard.writeText(text); toast('Copied — paste it into an email or ticket to IT'); };
  }

  function setupGuide() {
    const d = panel('Set up Microsoft connection', `<div class="guide">
      <p>This connects your <b>work Microsoft 365</b> calendar (Teams meetings) and mailbox, read-only. It is a one-time setup.</p>
      <h4>Option A — register the app yourself (if your company allows it)</h4>
      <ol>
        <li>Open <a href="https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade" target="_blank" rel="noopener">entra.microsoft.com → App registrations</a> and sign in with your work account.</li>
        <li>Click <b>+ New registration</b>. Name: <code>VaultNotes</code>. Supported accounts: <b>this organizational directory only</b>.</li>
        <li>Redirect URI: choose platform <b>Single-page application (SPA)</b> and paste:<br><code class="copyable">${esc(REDIRECT_URI)}</code></li>
        <li>Click <b>Register</b>. Copy the <b>Application (client) ID</b> and <b>Directory (tenant) ID</b> into Office settings here.</li>
        <li>Go to <b>API permissions → + Add a permission → Microsoft Graph → Delegated</b> and add <code>Calendars.Read</code>, <code>Mail.Read</code> (User.Read is already there).</li>
        <li>If you see “<i>Admin consent required</i>” or sign-in says “<i>Need admin approval</i>”, send IT the <b>Request for IT</b> text.</li>
      </ol>
      <p class="hint">If “New registration” is greyed out or you get “insufficient privileges”, your company doesn't let staff register apps — use Option B.</p>
      <h4>Option B — ask IT</h4>
      <p>Click <b>Request for IT</b> below, copy the text and send it to your service desk. Once they reply with a Client ID (and Tenant ID), paste them in Office settings.</p>
      <h4>Meanwhile — import your calendar file (works without IT)</h4>
      <ul>
        <li><b>Classic Outlook on Windows</b>: open Calendar → <b>File → Save Calendar</b> → <b>More Options</b> → Date range “Specify dates” (e.g. today to 3 months ahead), Detail “Full details” → OK → Save. You get an <code>.ics</code> file.</li>
        <li><b>New Outlook / Outlook on the web</b>: Settings → Calendar → Shared calendars → <b>Publish a calendar</b> → choose “Can view all details” → Publish → open the <b>ICS</b> link in your browser to download the file (your company may have disabled publishing).</li>
        <li><b>Mac</b>: Outlook for Mac can't export .ics directly — import the file on your Windows PC; the meeting titles and times sync to your Mac automatically.</li>
      </ul>
      <p>Then click <b>⬆ Import .ics</b> (or drag the file onto the calendar). Re-import any time to update.</p>
      </div>
      <div class="dialog-actions"><button class="g-it">✉ Request for IT</button><span class="spacer"></span><button class="primary g-set">Enter Client ID…</button></div>`, { wide: true });
    d.querySelector('.g-it').onclick = requestForIT;
    d.querySelector('.g-set').onclick = () => { d.close(); setup(); };
  }

  async function setup() {
    const s = officeStore.settings;
    const r = await form({
      title: '🏢 Office settings',
      message: `Microsoft connection for this device. Need a Client ID? <a href="#" class="open-guide">Open the setup guide</a>.<br><small>Redirect URI to register: <code>${esc(REDIRECT_URI)}</code></small>`,
      okText: s.clientId ? 'Save' : 'Save & sign in',
      fields: [
        { name: 'clientId', label: 'Application (client) ID', value: s.clientId, placeholder: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx' },
        { name: 'tenant', label: 'Directory (tenant) ID or domain', value: s.tenant, placeholder: 'organizations, or e.g. regeneron.com / tenant GUID' },
        { name: 'pastDays', type: 'number', label: 'Load meetings from (days back)', value: s.pastDays },
        { name: 'futureDays', type: 'number', label: 'Load meetings up to (days ahead)', value: s.futureDays },
        { name: 'refreshMins', type: 'select', label: 'Auto-refresh while open', value: s.refreshMins, options: [[5, 'Every 5 minutes'], [10, 'Every 10 minutes'], [30, 'Every 30 minutes'], [0, 'Manual only']] },
      ],
    });
    if (!r) return;
    const changed = r.clientId.trim() !== s.clientId || (r.tenant.trim() || 'organizations') !== s.tenant;
    await officeStore.saveSettings({
      clientId: r.clientId.trim(), tenant: r.tenant.trim() || 'organizations',
      pastDays: Math.min(365, Math.max(1, Number(r.pastDays) || 30)), futureDays: Math.min(730, Math.max(7, Number(r.futureDays) || 120)),
      refreshMins: Number(r.refreshMins),
    });
    if (changed) { await db.setMeta('office.auth', null); await refreshAuthState(); }
    renderStatus();
    if (officeStore.settings.clientId && !signedIn) signIn();
  }
  document.addEventListener('click', e => { if (e.target.matches('.open-guide')) { e.preventDefault(); e.target.closest('dialog')?.close(); setupGuide(); } });

  async function connectMenu() {
    if (!signedIn) {
      if (!officeStore.settings.clientId) return setupGuide();
      return signIn();
    }
    const d = panel('Microsoft connection', `<p>✅ Connected as <b>${esc(account?.name || '')}</b> ${esc(account?.email || '')}</p>
      <p class="hint">Meetings refresh automatically every ${officeStore.settings.refreshMins || '–'} minutes while VaultNotes is open. Emails are fetched live and cached only on this device.</p>
      <div class="dialog-actions"><button class="c-set">⚙ Office settings</button><button class="c-it">✉ Request for IT</button><span class="spacer"></span><button class="c-out danger">Sign out</button></div>`, { wide: false });
    d.querySelector('.c-set').onclick = () => { d.close(); setup(); };
    d.querySelector('.c-it').onclick = requestForIT;
    d.querySelector('.c-out').onclick = () => { d.close(); signOut(); };
  }

  // ---------- .ics import ----------
  async function importIcs(file) {
    try {
      const text = await file.text();
      const events = parseICS(text);
      if (!events.length) return toast('No events found in that file.', { kind: 'warn' });
      await officeStore.setEvents('ics', events, { label: file.name });
      toast(`📅 Imported ${events.length} events from ${esc(file.name)}`);
    } catch (e) { console.error(e); toast(`Could not read that file: ${esc(e.message)}`, { kind: 'bad' }); }
  }
  icsInput.addEventListener('change', () => { if (icsInput.files[0]) importIcs(icsInput.files[0]); icsInput.value = ''; });
  view.addEventListener('dragover', e => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); });
  view.addEventListener('drop', e => { const f = [...e.dataTransfer.files].find(x => /\.ics$/i.test(x.name)); if (f) { e.preventDefault(); importIcs(f); } });

  async function importMenu() {
    const info = officeStore.info('ics');
    if (!info) return icsInput.click();
    const d = panel('Calendar file import', `<p>Current import: <b>${esc(info.label || 'calendar.ics')}</b> — ${info.count} events, ${new Date(info.at).toLocaleString()}${info.fromOtherDevice ? ' (from another device: titles & times only)' : ''}.</p>
      <div class="dialog-actions"><button class="i-clear danger">Remove import</button><span class="spacer"></span><button class="primary i-new">⬆ Import a newer file</button></div>`, { wide: false });
    d.querySelector('.i-new').onclick = () => { d.close(); icsInput.click(); };
    d.querySelector('.i-clear').onclick = async () => { d.close(); await officeStore.clearSource('ics'); toast('Import removed'); };
  }

  // ---------- Status ----------
  const agoTxt = at => { const m = Math.round((Date.now() - at) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : new Date(at).toLocaleDateString(); };
  function renderStatus() {
    const g = officeStore.info('graph'), i = officeStore.info('ics');
    const parts = [];
    if (signedIn) parts.push(`<span class="ok">● ${esc(account?.email || 'Microsoft')}</span>`);
    else if (officeStore.settings.clientId) parts.push('<span class="warn">● Signed out</span>');
    if (g) parts.push(`Outlook ${refreshing ? 'updating…' : agoTxt(g.at)}${g.fromOtherDevice && !signedIn ? ' (synced from your other device)' : ''}`);
    if (i) parts.push(`📄 ${esc(i.label || '.ics')} · ${agoTxt(i.at)}`);
    if (!parts.length) parts.push('Not connected — click <b>Connect</b> or <b>Import .ics</b>');
    document.getElementById('office-status').innerHTML = parts.join(' · ');
    const btn = document.getElementById('office-connect');
    btn.textContent = signedIn ? '✓ Connected' : officeStore.settings.clientId ? 'Sign in' : 'Connect';
    btn.classList.toggle('primary', !signedIn);
    document.getElementById('office-refresh').disabled = !signedIn || refreshing;
    renderBadge();
  }

  function renderBadge() {
    const now = new Date(), end = new Date(); end.setHours(23, 59, 59);
    const left = officeStore.events().filter(e => !e.allDay && !e.cancelled && e.showAs !== 'free' && new Date(e.end) > now && new Date(e.start) < end).length;
    const b = document.getElementById('ocal-badge');
    b.textContent = left || '';
    b.className = left ? 'badge' : 'badge hidden';
    b.title = `${left} meeting(s) left today`;
  }

  // ---------- Views ----------
  let current = null;
  const cal = initCalendarView(app, { renderStatus, hide: () => hide() });
  const mail = initMailView(app, { graph, handleGraphError, connected: () => signedIn, hide: () => hide() });

  function show(tab = 'calendar') {
    app.flushSave?.();
    app.tasksView.hide();
    current = tab;
    document.getElementById('main').classList.add('office-mode');
    view.classList.remove('hidden');
    document.getElementById('office-pane-calendar').classList.toggle('hidden', tab !== 'calendar');
    document.getElementById('office-pane-mail').classList.toggle('hidden', tab !== 'mail');
    view.querySelectorAll('[data-otab]').forEach(b => b.classList.toggle('active', b.dataset.otab === tab));
    document.getElementById('btn-ocal').classList.toggle('active', tab === 'calendar');
    document.getElementById('btn-omail').classList.toggle('active', tab === 'mail');
    db.setMeta('view', `office-${tab}`);
    renderStatus();
    if (tab === 'calendar') { cal.render(); const g = officeStore.info('graph'); if (signedIn && (!g || Date.now() - g.at > 2 * 60000)) refreshCalendar({ quiet: true }); }
    else { mail.load(); setTimeout(() => mail.focusSearch(), 50); }
    if (window.innerWidth < 760) document.getElementById('sidebar').classList.add('collapsed');
  }
  function hide() {
    if (view.classList.contains('hidden')) return;
    view.classList.add('hidden');
    document.getElementById('main').classList.remove('office-mode');
    document.getElementById('btn-ocal').classList.remove('active');
    document.getElementById('btn-omail').classList.remove('active');
    current = null;
  }
  const isOpen = () => !view.classList.contains('hidden');

  // Hide when the user goes to notes or tasks.
  const origTasksShow = app.tasksView.show;
  app.tasksView.show = (...a) => { hide(); return origTasksShow(...a); };

  document.getElementById('btn-ocal').onclick = () => (current === 'calendar' ? hide() : show('calendar'));
  document.getElementById('btn-omail').onclick = () => (current === 'mail' ? hide() : show('mail'));
  view.querySelectorAll('[data-otab]').forEach(b => b.addEventListener('click', () => show(b.dataset.otab)));
  document.getElementById('office-close').onclick = hide;
  document.getElementById('office-connect').onclick = connectMenu;
  document.getElementById('office-refresh').onclick = () => (current === 'mail' ? mail.refresh() : refreshCalendar());
  document.getElementById('ocal-import').onclick = importMenu;
  view.querySelector('.office-sidebar-toggle').onclick = () => document.getElementById('sidebar').classList.toggle('collapsed');
  document.addEventListener('keydown', e => {
    if (!e.altKey || e.ctrlKey || e.metaKey || document.querySelector('dialog[open]')) return;
    if (e.code === 'KeyC') { e.preventDefault(); current === 'calendar' ? hide() : show('calendar'); }
    if (e.code === 'KeyM') { e.preventDefault(); current === 'mail' ? hide() : show('mail'); }
  });

  // ---------- Auto refresh + meeting reminders ----------
  setInterval(() => {
    const m = officeStore.settings.refreshMins;
    const g = officeStore.info('graph');
    if (m && signedIn && document.visibilityState === 'visible' && (!g || Date.now() - g.at > m * 60000)) refreshCalendar({ quiet: true });
  }, 60000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { renderBadge(); if (isOpen()) cal.render(); } });

  const fired = new Set(await db.getMeta('office.reminded', []));
  setInterval(async () => {
    const lead = officeStore.settings.remindMins;
    if (!lead) return;
    const now = Date.now();
    for (const e of officeStore.events()) {
      if (e.allDay || e.cancelled || e.showAs === 'free' || e.response === 'declined') continue;
      const s = new Date(e.start).getTime();
      const key = `${e.id}@${s}`;
      if (s - now <= lead * 60000 && s - now > -2 * 60000 && !fired.has(key)) {
        fired.add(key);
        db.setMeta('office.reminded', [...fired].slice(-300));
        const when = new Date(s).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
        if ('Notification' in window && Notification.permission === 'granted') {
          try { const n = new Notification(`📅 ${e.subject}`, { body: `Starts at ${when}${e.location ? ` · ${e.location}` : ''}`, tag: key, icon: 'icons/icon.svg' }); n.onclick = () => { window.focus(); if (e.joinUrl) window.open(e.joinUrl, '_blank'); n.close(); }; } catch { /* ignore */ }
        }
        toast(`<b>📅 ${esc(e.subject)}</b><br><small>Starts at ${when}${e.location ? ` · ${esc(e.location)}` : ''}</small>`, {
          kind: 'reminder', timeout: 0,
          actions: [...(e.joinUrl ? [['🎥 Join', () => window.open(e.joinUrl, '_blank', 'noopener')]] : []), ['📝 Notes', () => cal.meetingNote(e)], ['Open', () => { show('calendar'); cal.openEvent(e); }]],
        });
      }
    }
    renderBadge();
  }, 30000);

  officeStore.addEventListener('change', renderBadge);
  renderStatus();
  if (signedIn) refreshCalendar({ quiet: true });

  instance = { show, hide, isOpen, refreshCalendar, importIcs, setup, setupGuide, requestForIT, store: officeStore };
  return instance;
}

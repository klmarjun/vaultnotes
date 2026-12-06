// Microsoft sign-in (OAuth 2.0 authorization code + PKCE, no library) and a tiny Graph client.
// Tokens are stored only on this device (IndexedDB), never synced.
import { db } from '../db.js';

const SCOPES = ['openid', 'profile', 'offline_access', 'User.Read', 'Calendars.Read', 'Mail.Read'];
const GRAPH = 'https://graph.microsoft.com/v1.0';
export const REDIRECT_URI = new URL('auth.html', location.href.replace(/[?#].*$/, '').replace(/[^/]*$/, '')).href;

export class GraphError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

const b64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const randomStr = n => b64url(crypto.getRandomValues(new Uint8Array(n)));

// Friendly explanations for common Entra (AADSTS) errors.
export function explainAuthError(text = '') {
  if (/AADSTS90094|AADSTS65001|admin approval|consent/i.test(text)) return 'Your organisation requires an IT admin to approve this app before it can read your calendar and mail. Use “Request for IT” below to send them the details.';
  if (/AADSTS700016|not found in the directory/i.test(text)) return 'The Client ID was not found in your organisation. Check the Client ID and Tenant in Office settings.';
  if (/AADSTS50011|redirect URI/i.test(text)) return `The app registration is missing the redirect URI. Add this exactly as a “Single-page application” redirect: ${REDIRECT_URI}`;
  if (/AADSTS9002326|Cross-origin token redemption/i.test(text)) return 'The redirect URI must be registered under the “Single-page application” platform (not “Web”).';
  if (/AADSTS50105|not assigned/i.test(text)) return 'Your account is not assigned to this app. Ask IT to assign you, or to allow all users.';
  if (/AADSTS53003|Conditional Access/i.test(text)) return 'Blocked by your company’s Conditional Access policy (for example, managed devices only). Ask IT, or use .ics import instead.';
  return text;
}

export class MsGraph {
  constructor(cfg) { this.cfg = cfg; } // { clientId, tenant }

  get authority() { return `https://login.microsoftonline.com/${encodeURIComponent(this.cfg.tenant || 'organizations')}/oauth2/v2.0`; }

  async tokens() { return db.getMeta('office.auth', null); }
  async signedIn() { return !!(await this.tokens())?.refresh_token; }
  async signOut() { await db.setMeta('office.auth', null); }

  // Start interactive sign-in (popup; falls back to full-page redirect if popups are blocked).
  async signIn({ loginHint = '' } = {}) {
    const verifier = randomStr(48);
    const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
    const state = randomStr(16);
    localStorage.setItem(`vn-pkce-${state}`, JSON.stringify({ verifier, at: Date.now() }));
    const params = new URLSearchParams({
      client_id: this.cfg.clientId, response_type: 'code', redirect_uri: REDIRECT_URI, response_mode: 'query',
      scope: SCOPES.join(' '), state, code_challenge: challenge, code_challenge_method: 'S256', prompt: 'select_account',
    });
    if (loginHint) params.set('login_hint', loginHint);
    const url = `${this.authority}/authorize?${params}`;
    const popup = window.open(url, 'vn-ms-login', 'width=520,height=680');
    if (!popup) { location.href = url; return new Promise(() => {}); }
    return new Promise((resolve, reject) => {
      const bc = new BroadcastChannel('vn-auth');
      const finish = async result => {
        bc.close(); clearInterval(poll);
        try { resolve(await this.completeSignIn(result)); } catch (e) { reject(e); }
      };
      bc.onmessage = e => finish(e.data);
      // Fallback for browsers where BroadcastChannel is unavailable/partitioned
      const poll = setInterval(() => {
        const raw = localStorage.getItem('vn-auth-result');
        if (raw) { localStorage.removeItem('vn-auth-result'); finish(JSON.parse(raw)); }
      }, 500);
      setTimeout(() => { clearInterval(poll); bc.close(); reject(new Error('Sign-in timed out. Please try again.')); }, 5 * 60000);
    });
  }

  // Called with { code, state, error, error_description } from auth.html.
  async completeSignIn(result) {
    localStorage.removeItem('vn-auth-result');
    if (result.error) throw new Error(explainAuthError(`${result.error}: ${result.error_description || ''}`));
    const saved = JSON.parse(localStorage.getItem(`vn-pkce-${result.state}`) || 'null');
    localStorage.removeItem(`vn-pkce-${result.state}`);
    if (!saved) throw new Error('Sign-in session expired. Please try again.');
    const tok = await this.tokenRequest({ grant_type: 'authorization_code', code: result.code, code_verifier: saved.verifier, redirect_uri: REDIRECT_URI });
    const me = await this.get('/me?$select=displayName,mail,userPrincipalName');
    const auth = await this.tokens();
    await db.setMeta('office.auth', { ...auth, account: { name: me.displayName, email: me.mail || me.userPrincipalName } });
    return { ...tok, account: me };
  }

  async tokenRequest(body) {
    const res = await fetch(`${this.authority}/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: this.cfg.clientId, scope: SCOPES.join(' '), ...body }),
    });
    const json = await res.json();
    if (!res.ok) {
      if (json.error === 'invalid_grant') await this.signOut();
      throw new GraphError(res.status, json.error, explainAuthError(json.error_description || json.error));
    }
    const prev = (await this.tokens()) || {};
    const auth = { ...prev, access_token: json.access_token, refresh_token: json.refresh_token || prev.refresh_token, expires_at: Date.now() + (json.expires_in - 120) * 1000 };
    await db.setMeta('office.auth', auth);
    return auth;
  }

  async accessToken() {
    const t = await this.tokens();
    if (!t?.refresh_token) throw new GraphError(401, 'not_signed_in', 'Not signed in to Microsoft.');
    if (t.access_token && t.expires_at > Date.now()) return t.access_token;
    try {
      return (await this.tokenRequest({ grant_type: 'refresh_token', refresh_token: t.refresh_token })).access_token;
    } catch (e) {
      throw new GraphError(401, 'reauth', 'Your Microsoft session expired (they last about 24 hours for browser apps). Click “Sign in” to reconnect.');
    }
  }

  async get(path, headers = {}) {
    const url = path.startsWith('http') ? path : `${GRAPH}${path}`;
    const res = await fetch(url, { headers: { Authorization: `Bearer ${await this.accessToken()}`, ...headers } });
    if (res.status === 429) { // throttled
      await new Promise(r => setTimeout(r, (Number(res.headers.get('Retry-After')) || 3) * 1000));
      return this.get(path, headers);
    }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new GraphError(res.status, json.error?.code, json.error?.message || res.statusText);
    return json;
  }

  async getAll(path, headers, max = 1000) {
    let out = [], next = path;
    while (next && out.length < max) {
      const page = await this.get(next, headers);
      out = out.concat(page.value || []);
      next = page['@odata.nextLink'];
    }
    return out;
  }

  // ----- Calendar -----
  async calendarView(startISO, endISO) {
    const sel = 'id,subject,start,end,isAllDay,location,isOnlineMeeting,onlineMeeting,onlineMeetingProvider,organizer,showAs,isCancelled,responseStatus,webLink,categories,bodyPreview,attendees,seriesMasterId,type';
    const list = await this.getAll(`/me/calendarView?startDateTime=${encodeURIComponent(startISO)}&endDateTime=${encodeURIComponent(endISO)}&$select=${sel}&$top=100&$orderby=start/dateTime`,
      { Prefer: 'outlook.timezone="UTC"' });
    return list.map(normalizeEvent);
  }

  // ----- Mail -----
  static MAIL_SELECT = 'id,subject,from,toRecipients,ccRecipients,receivedDateTime,bodyPreview,uniqueBody,webLink,hasAttachments,importance,flag,isRead,conversationId';

  async mail(kind = 'recent', query = '') {
    const sel = MsGraph.MAIL_SELECT;
    const h = { Prefer: 'outlook.body-content-type="text"' };
    let path;
    if (kind === 'search') path = `/me/messages?$search=${encodeURIComponent(`"${query.replace(/"/g, '')}"`)}&$top=40&$select=${sel}`;
    else if (kind === 'flagged') path = `/me/messages?$filter=flag/flagStatus eq 'flagged'&$top=40&$select=${sel}`;
    else if (kind === 'important') path = `/me/messages?$filter=importance eq 'high'&$top=40&$select=${sel}`;
    else if (kind === 'attachments') path = `/me/messages?$filter=hasAttachments eq true&$top=40&$select=${sel}`;
    else if (kind === 'unread') path = `/me/mailFolders/inbox/messages?$filter=isRead eq false&$top=40&$select=${sel}`;
    else path = `/me/mailFolders/inbox/messages?$orderby=receivedDateTime desc&$top=40&$select=${sel}`;
    const page = await this.get(path, h);
    return (page.value || []).map(normalizeMail).sort((a, b) => b.received.localeCompare(a.received));
  }

  async message(id) {
    const m = await this.get(`/me/messages/${encodeURIComponent(id)}?$select=${MsGraph.MAIL_SELECT},body`, { Prefer: 'outlook.body-content-type="text"' });
    const out = normalizeMail(m);
    out.body = m.body?.content || '';
    if (m.hasAttachments) {
      try {
        const att = await this.get(`/me/messages/${encodeURIComponent(id)}/attachments?$select=name,size,contentType,isInline`);
        out.attachments = (att.value || []).filter(a => !a.isInline).map(a => ({ name: a.name, size: a.size, type: a.contentType }));
      } catch { out.attachments = []; }
    }
    return out;
  }
}

const utc = s => (s && !/[zZ]|[+-]\d\d:\d\d$/.test(s) ? `${s.replace(/\.\d+$/, '')}Z` : s);

export function normalizeEvent(e) {
  const allDay = !!e.isAllDay;
  return {
    id: e.id,
    subject: e.subject || '(no title)',
    start: allDay ? e.start.dateTime.slice(0, 10) : new Date(utc(e.start.dateTime)).toISOString(),
    end: allDay ? e.end.dateTime.slice(0, 10) : new Date(utc(e.end.dateTime)).toISOString(),
    allDay,
    location: e.location?.displayName || '',
    joinUrl: e.onlineMeeting?.joinUrl || '',
    online: !!(e.isOnlineMeeting || e.onlineMeeting?.joinUrl),
    provider: e.onlineMeetingProvider || '',
    organizer: e.organizer?.emailAddress?.name || '',
    organizerEmail: e.organizer?.emailAddress?.address || '',
    attendees: (e.attendees || []).map(a => a.emailAddress?.name || a.emailAddress?.address).filter(Boolean),
    showAs: e.showAs || 'busy',
    cancelled: !!e.isCancelled,
    response: e.responseStatus?.response || '',
    webLink: e.webLink || '',
    categories: e.categories || [],
    preview: e.bodyPreview || '',
    recurring: !!e.seriesMasterId,
    source: 'graph',
  };
}

export function normalizeMail(m) {
  return {
    id: m.id,
    subject: m.subject || '(no subject)',
    from: m.from?.emailAddress?.name || m.from?.emailAddress?.address || '',
    fromEmail: m.from?.emailAddress?.address || '',
    to: (m.toRecipients || []).map(r => r.emailAddress?.name || r.emailAddress?.address),
    cc: (m.ccRecipients || []).map(r => r.emailAddress?.name || r.emailAddress?.address),
    received: m.receivedDateTime || '',
    preview: m.bodyPreview || '',
    text: m.uniqueBody?.content || m.bodyPreview || '',
    webLink: m.webLink || '',
    hasAttachments: !!m.hasAttachments,
    important: m.importance === 'high',
    flagged: m.flag?.flagStatus === 'flagged',
    unread: m.isRead === false,
  };
}

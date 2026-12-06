// Local (on-device) email key-info extractor. No AI service, nothing leaves the browser.
// Finds: TL;DR sentences, action requests, deadlines/dates, times, meeting links, URLs,
// phone numbers, email addresses, money amounts, reference/ticket numbers, codes/IDs.

const QUOTE_MARKERS = [
  /^-{2,}\s*Original Message\s*-{2,}/im, /^_{5,}/m, /^From:\s.+$/m, /^On .{5,80} wrote:$/m, /^Sent from my /im,
  /^Get Outlook for /im, /^-- ?$/m, /^Thanks(?: and| &)? regards,?$/im, /^(Best|Kind|Warm) regards,?$/im, /^Regards,?$/im, /^Thanks,?$/im, /^Thank you,?$/im, /^Cheers,?$/im,
  /^CONFIDENTIALITY NOTICE/im, /^This (e-?mail|message) (and any attachments )?(is|may be) confidential/im,
];
const GREETING = /^(hi|hello|hey|dear|good (morning|afternoon|evening)|greetings)\b[^.!?\n]{0,40}[,!]?\s*$/i;
const ACTION = /\b(please|kindly|could you|can you|would you|need(s)? (you )?to|required|action required|must|make sure|ensure|let me know|confirm|review|approve|submit|send|share|update|complete|fill (in|out)|respond|reply|follow up|by (eod|cob|end of day))\b/i;
const DEADLINE = /\b(deadline|due|by|before|no later than|until|expires?|expiry|cut-?off|asap|urgent|eod|cob|end of (day|week|month))\b/i;
const MONTHS = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const WEEKDAYS = 'mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?';

const RX = {
  date: new RegExp([
    `\\b\\d{4}-\\d{2}-\\d{2}\\b`,
    `\\b\\d{1,2}[/.-]\\d{1,2}[/.-]\\d{2,4}\\b`,
    `\\b(?:${WEEKDAYS}),?\\s+(?:${MONTHS})\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+\\d{4})?\\b`,
    `\\b(?:${MONTHS})\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+\\d{4})?\\b`,
    `\\b\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?(?:${MONTHS})\\.?(?:,?\\s+\\d{4})?\\b`,
    `\\b(?:next|this|coming)\\s+(?:${WEEKDAYS}|week|month)\\b`,
    `\\b(?:today|tomorrow|tonight)\\b`,
    `\\bby\\s+(?:${WEEKDAYS})\\b`,
  ].join('|'), 'gi'),
  time: /\b(?:[01]?\d|2[0-3])(?::[0-5]\d)?\s?(?:am|pm|a\.m\.|p\.m\.)(?:\s?(?:[A-Z]{2,4}T|IST|GMT|UTC|ET|PT|CT))?|\b(?:[01]\d|2[0-3]):[0-5]\d(?:\s?(?:[A-Z]{2,4}T|IST|GMT|UTC|ET|PT|CT))?\b/gi,
  meeting: /https:\/\/(?:teams\.microsoft\.com\/l\/meetup-join|[\w.-]*zoom\.us\/j|meet\.google\.com|[\w.-]*webex\.com\/(?:meet|join))[^\s<>")\]]*/gi,
  url: /https?:\/\/[^\s<>")\]]+/gi,
  email: /\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g,
  phone: /(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)[\s.-]?)?\d{2,4}[\s.-]\d{3,4}[\s.-]\d{3,4}\b/g,
  money: /(?:[$€£₹¥]\s?\d[\d,]*(?:\.\d+)?(?:\s?(?:k|m|mn|million|bn|billion|lakh|crore))?|\b\d[\d,]*(?:\.\d+)?\s?(?:USD|EUR|GBP|INR|JPY|CHF|CAD|AUD|dollars|euros|rupees)\b)/gi,
  ref: /\b(?:(?:INC|RITM|REQ|CHG|PRB|TASK|SR|CS|PO|SO|INV|JIRA|TKT|CASE|ORDER|TICKET|INVOICE|REF)[\s#:-]*\d{3,}[\w-]*|[A-Z][A-Z0-9]{1,9}-\d{1,6}|(?:PO|invoice|order|ticket|case|ref(?:erence)?|confirmation|booking|tracking|account|employee|cost cent(?:er|re)|project)\s*(?:no\.?|number|#|id)?\s*[:#]?\s*(?=[A-Z-]*\d)[A-Z0-9][A-Z0-9-]{3,})\b/gi,
  code: /\b(?:code|otp|pin|password|passcode|meeting id|conference id)\s*[:#-]?\s*([A-Z0-9 ]{4,14})\b/gi,
};

// Remove quoted replies, signatures and disclaimers.
export function cleanBody(text = '') {
  let t = text.replace(/\r\n/g, '\n').replace(/ /g, ' ');
  let cut = t.length;
  for (const re of QUOTE_MARKERS) { const m = re.exec(t); if (m && m.index > 40 && m.index < cut) cut = m.index; }
  t = t.slice(0, cut);
  t = t.split('\n').filter(l => !/^\s*>/.test(l)).join('\n');
  return t.replace(/\n{3,}/g, '\n\n').trim();
}

function sentences(text) {
  return text.split(/\n+/).flatMap(par => par.split(/(?<=[.!?])\s+(?=[A-Z0-9"“(])/)).map(s => s.trim()).filter(s => s.length > 3 && !GREETING.test(s));
}

const uniq = (arr, key = x => x.toLowerCase()) => { const seen = new Set(); return arr.filter(x => { const k = key(x); if (seen.has(k)) return false; seen.add(k); return true; }); };
const all = (re, text) => uniq([...text.matchAll(re)].map(m => (m[1] && re === RX.code ? m[1] : m[0]).trim().replace(/[.,;:]+$/, '')));

export function extract(mail) {
  const body = cleanBody(mail.text || mail.preview || '');
  const sents = sentences(body);

  const actions = sents.filter(s => ACTION.test(s) && s.length < 300).slice(0, 6);
  const has = (re, s) => { re.lastIndex = 0; const r = re.test(s); re.lastIndex = 0; return r; };
  const deadlines = sents.filter(s => DEADLINE.test(s) && (has(RX.date, s) || has(RX.time, s) || /\b(asap|urgent|eod|cob)\b/i.test(s))).slice(0, 5);

  // TL;DR: score sentences (actions, dates, numbers, question marks), keep original order.
  const scored = sents.map((s, i) => {
    let sc = 0;
    if (ACTION.test(s)) sc += 3;
    if (DEADLINE.test(s)) sc += 2;
    if (/\d/.test(s)) sc += 1;
    if (/\?$/.test(s)) sc += 1;
    if (i < 3) sc += 1.5 - i * 0.5;
    if (s.length > 220) sc -= 1;
    if (/^(thanks|thank you|regards|best)/i.test(s)) sc -= 5;
    return { s, i, sc };
  });
  const tldr = scored.filter(x => x.sc > 0).sort((a, b) => b.sc - a.sc).slice(0, 3).sort((a, b) => a.i - b.i).map(x => x.s);

  const meetingLinks = all(RX.meeting, body);
  const urls = all(RX.url, body).filter(u => !meetingLinks.includes(u) && !/safelinks|aka\.ms\/|unsubscribe|microsoft\.com\/.*privacy/i.test(u)).slice(0, 8);
  const facts = {
    dates: all(RX.date, body).slice(0, 8),
    times: all(RX.time, body).slice(0, 6),
    amounts: all(RX.money, body).slice(0, 8),
    refs: all(RX.ref, body).filter(r => !/^(?:[A-Z]{2,4}T|UTC)-/.test(r)).slice(0, 8),
    codes: all(RX.code, body).slice(0, 4),
    phones: all(RX.phone, body).filter(p => p.replace(/\D/g, '').length >= 9 && !/^\d{4}-\d{2}-\d{2}$/.test(p)).slice(0, 5),
    emails: all(RX.email, body).filter(e => e.toLowerCase() !== (mail.fromEmail || '').toLowerCase()).slice(0, 6),
    meetingLinks, urls,
  };
  const importance = (mail.important ? 2 : 0) + (actions.length ? 2 : 0) + (deadlines.length ? 2 : 0) + (/\b(urgent|asap|immediately|critical)\b/i.test(body) ? 2 : 0);
  return { tldr, actions, deadlines, facts, body, importance };
}

// Highlight extracted facts inside escaped text (for the detail view).
export function highlight(escapedText, facts) {
  const terms = [...facts.dates, ...facts.times, ...facts.amounts, ...facts.refs, ...facts.codes]
    .filter(t => t.length > 2).sort((a, b) => b.length - a.length)
    .map(t => t.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!terms.length) return escapedText;
  return escapedText.replace(new RegExp(`(${terms.join('|')})`, 'g'), '<mark class="kf">$1</mark>');
}

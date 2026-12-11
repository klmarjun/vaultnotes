// Markdown rendering with Obsidian-style [[wikilinks]] and #tags.
/* global marked, DOMPurify */

const WIKILINK_RE = /^!?\[\[([^\]\n|]+?)(?:\|([^\]\n]+))?\]\]/;
const TAG_RE = /^#((?=[\w/-]*[A-Za-z_])[\w/-]+)/;
const TAG_START_RE = /(^|[\s(])#(?=[\w/-]*[A-Za-z_])[\w/-]/;

let resolver = () => null; // (target) => path | null

let fileResolver = () => null; // (target) => attachment path | null

export function setResolver(fn, fileFn) { resolver = fn; if (fileFn) fileResolver = fileFn; }

const escapeHtml = s => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const wikilinkExt = {
  name: 'wikilink',
  level: 'inline',
  start(src) { const i = src.search(/!?\[\[/); return i < 0 ? undefined : i; },
  tokenizer(src) {
    const m = WIKILINK_RE.exec(src);
    if (m) return { type: 'wikilink', raw: m[0], embed: m[0].startsWith('!'), target: m[1].trim(), alias: m[2]?.trim() };
  },
  renderer(tok) {
    // ![[file.png|300]] → placeholder filled in by attachments.hydrate()
    if (tok.embed) {
      const size = /^\d+$/.test(tok.alias || '') ? ` data-size="${tok.alias}"` : '';
      return `<span class="embed" data-target="${escapeHtml(tok.target)}"${size}></span>`;
    }
    const [name, heading] = tok.target.split('#');
    if (fileResolver(tok.target)) {
      return `<a class="file-link" data-file="${escapeHtml(fileResolver(tok.target))}">📎 ${escapeHtml(tok.alias || tok.target)}</a>`;
    }
    const path = resolver(name);
    const label = tok.alias || tok.target;
    return `<a class="wikilink${path ? '' : ' missing'}" data-target="${escapeHtml(name)}"${heading ? ` data-heading="${escapeHtml(heading)}"` : ''}>${escapeHtml(label)}</a>`;
  },
};

const tagExt = {
  name: 'tag',
  level: 'inline',
  start(src) { const m = TAG_START_RE.exec(src); return m ? m.index + m[1].length : undefined; },
  tokenizer(src) {
    const m = TAG_RE.exec(src);
    if (m) return { type: 'tag', raw: m[0], tag: m[1] };
  },
  renderer(tok) { return `<span class="tag" data-tag="${escapeHtml(tok.tag)}">#${escapeHtml(tok.tag)}</span>`; },
};

// ==highlight==
const highlightExt = {
  name: 'highlight',
  level: 'inline',
  start(src) { const i = src.indexOf('=='); return i < 0 ? undefined : i; },
  tokenizer(src) {
    const m = /^==(?=\S)([\s\S]*?\S)==(?!=)/.exec(src);
    if (m) return { type: 'highlight', raw: m[0], tokens: this.lexer.inlineTokens(m[1]) };
  },
  renderer(tok) { return `<mark>${this.parser.parseInline(tok.tokens)}</mark>`; },
};

// Obsidian callouts:  > [!note] Optional title   (use [!tip]- for collapsed, [!tip]+ for expanded-collapsible)
export const CALLOUTS = {
  note: ['📝', 'Note'], info: ['ℹ️', 'Info'], tip: ['💡', 'Tip'], hint: ['💡', 'Hint'], success: ['✅', 'Success'], done: ['✅', 'Done'],
  question: ['❓', 'Question'], faq: ['❓', 'FAQ'], warning: ['⚠️', 'Warning'], caution: ['⚠️', 'Caution'], danger: ['⛔', 'Danger'], error: ['⛔', 'Error'],
  failure: ['❌', 'Failure'], bug: ['🐞', 'Bug'], example: ['📋', 'Example'], quote: ['💬', 'Quote'], cite: ['💬', 'Quote'],
  abstract: ['📄', 'Summary'], summary: ['📄', 'Summary'], tldr: ['📄', 'TL;DR'], todo: ['☑️', 'To do'], important: ['❗', 'Important'],
  qa: ['❓', 'Question'],
};
const calloutRenderer = {
  blockquote(quote) {
    const m = /^<p>\[!([\w-]+)\]([+-]?)[ \t]*([^<\n]*)(<br>\n?|\n|<\/p>\n?)/i.exec(quote);
    if (!m) return false; // default blockquote
    const type = m[1].toLowerCase();
    const [icon, label] = CALLOUTS[type] || ['📌', type.charAt(0).toUpperCase() + type.slice(1)];
    let body = quote.slice(m[0].length);
    if (m[4].startsWith('<br>')) body = `<p>${body}`;
    const title = `<span class="callout-icon">${icon}</span> ${m[3].trim() || label}`;
    const cls = `callout callout-${escapeHtml(type)}`;
    if (m[2]) return `<details class="${cls}"${m[2] === '+' ? ' open' : ''}><summary class="callout-title">${title}</summary><div class="callout-body">${body}</div></details>\n`;
    return `<div class="${cls}"><div class="callout-title">${title}</div>${body.trim() ? `<div class="callout-body">${body}</div>` : ''}</div>\n`;
  },
};

marked.use({ gfm: true, breaks: true, extensions: [wikilinkExt, tagExt, highlightExt], renderer: calloutRenderer });

// Strip YAML front matter (rendered as nothing) and return the body.
function stripFrontMatter(src) {
  return src.replace(/^---\n[\s\S]*?\n---\n?/, '');
}

// ---------- Q&A blocks (TryHackMe-style questions) ----------
//   > [!qa] Task 2 · Q1
//   > **Q:** What port is SSH on?
//   > **A:** `22`
//   > **Why:** nmap -sV showed 22/tcp open ssh
//   > **Hint:** (optional)
const QA_START = /^>\s?\[!qa\]([+-]?)[ \t]*(.*)$/i;
const QA_FIELD = /^\s*(?:\*\*|__)?(Q|Question|A|Answer|Why|Reason|How|Hint)(?:\*\*|__)?\s*:\s*(?:\*\*|__)?\s*(.*)$/i;
const QA_KEY = { q: 'q', question: 'q', a: 'a', answer: 'a', why: 'why', reason: 'why', how: 'why', hint: 'hint' };

// Find all Q&A blocks in a note. Returns [{ title, q, a, why, hint, line, endLine }]
export function parseQA(src) {
  const lines = src.split('\n');
  const out = [];
  let fence = false;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(```|~~~)/.test(lines[i])) fence = !fence;
    if (fence) continue;
    const m = QA_START.exec(lines[i]);
    if (!m) continue;
    const item = { title: m[2].trim(), q: '', a: '', why: '', hint: '', line: i };
    let key = 'q';
    let j = i + 1;
    for (; j < lines.length && /^>/.test(lines[j]); j++) {
      const body = lines[j].replace(/^>\s?/, '');
      const f = QA_FIELD.exec(body);
      if (f) { key = QA_KEY[f[1].toLowerCase()]; item[key] = f[2]; } else item[key] += (item[key] ? '\n' : '') + body;
    }
    item.endLine = j - 1;
    for (const k of ['q', 'a', 'why', 'hint']) item[k] = item[k].trim();
    out.push(item);
    i = j - 1;
  }
  return out;
}

const plainText = s => s.replace(/`([^`]*)`/g, '$1').replace(/\*\*|__|~~|==/g, '').replace(/^\*|\*$/g, '').trim();

function qaHTML(item, n) {
  const md = s => marked.parse(s);
  const inline = s => marked.parseInline(s);
  const head = item.title || `Question ${n}`;
  return `<div class="qa-card ${item.a ? 'answered' : 'unanswered'}">`
    + `<div class="qa-head"><span class="qa-icon">${item.a ? '✅' : '❓'}</span> ${inline(head)}</div>`
    + (item.q ? `<div class="qa-q">${md(item.q)}</div>` : '')
    + `<div class="qa-a"><span class="qa-label">Answer</span>${item.a
      ? `<span class="qa-answer" data-copy="${escapeHtml(plainText(item.a))}" title="Click to reveal (quiz mode)">${inline(item.a)}</span><button class="qa-copy" type="button" title="Copy answer">Copy</button>`
      : '<span class="qa-empty">Not answered yet</span>'}</div>`
    + (item.hint ? `<details class="qa-hint"><summary>💡 Hint</summary>${md(item.hint)}</details>` : '')
    + (item.why ? `<div class="qa-why"><span class="qa-label">Why / how</span><div class="qa-why-body">${md(item.why)}</div></div>` : '')
    + '</div>';
}

// Replace Q&A blocks with placeholders before Markdown parsing, then swap in the cards.
function withQA(src) {
  const items = parseQA(src);
  if (!items.length) return { src, items };
  const lines = src.split('\n');
  for (let k = items.length - 1; k >= 0; k--) {
    const it = items[k];
    lines.splice(it.line, it.endLine - it.line + 1, '', `<div data-qa-slot="${k}"></div>`, '');
  }
  return { src: lines.join('\n'), items };
}

export function render(src) {
  const { src: pre, items } = withQA(stripFrontMatter(src));
  let html = marked.parse(pre);
  if (items.length) html = html.replace(/<div data-qa-slot="(\d+)"><\/div>/g, (_, k) => qaHTML(items[+k], +k + 1));
  return DOMPurify.sanitize(html, { ADD_ATTR: ['target'] });
}

// Remove fenced + inline code so links/tags inside code are ignored.
function stripCode(src) {
  return src.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
}

export function extractLinks(src) {
  const out = new Set();
  const re = /\[\[([^\]\n|#]+)(?:#[^\]\n|]*)?(?:\|[^\]\n]*)?\]\]/g;
  let m;
  const body = stripCode(src);
  while ((m = re.exec(body))) out.add(m[1].trim());
  return [...out];
}

export function extractTags(src) {
  const out = new Set();
  const body = stripCode(src);
  const re = /(?:^|[\s(])#((?=[\w/-]*[A-Za-z_])[\w/-]+)/g;
  let m;
  while ((m = re.exec(body))) out.add(m[1]);
  // front matter "tags: [a, b]" or "tags: a, b"
  const fm = /^---\n([\s\S]*?)\n---/.exec(src);
  if (fm) {
    const t = /^tags:\s*\[?([^\]\n]*)\]?/m.exec(fm[1]);
    if (t) t[1].split(',').map(s => s.trim().replace(/^#/, '')).filter(Boolean).forEach(x => out.add(x));
  }
  return [...out];
}

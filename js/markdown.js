// Markdown rendering with Obsidian-style [[wikilinks]] and #tags.
/* global marked, DOMPurify */

const WIKILINK_RE = /^!?\[\[([^\]\n|]+?)(?:\|([^\]\n]+))?\]\]/;
const TAG_RE = /^#((?=[\w/-]*[A-Za-z_])[\w/-]+)/;
const TAG_START_RE = /(^|[\s(])#(?=[\w/-]*[A-Za-z_])[\w/-]/;

let resolver = () => null; // (target) => path | null

export function setResolver(fn) { resolver = fn; }

const escapeHtml = s => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const wikilinkExt = {
  name: 'wikilink',
  level: 'inline',
  start(src) { const i = src.search(/!?\[\[/); return i < 0 ? undefined : i; },
  tokenizer(src) {
    const m = WIKILINK_RE.exec(src);
    if (m) return { type: 'wikilink', raw: m[0], target: m[1].trim(), alias: m[2]?.trim() };
  },
  renderer(tok) {
    const [name, heading] = tok.target.split('#');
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

marked.use({ gfm: true, breaks: true, extensions: [wikilinkExt, tagExt] });

// Strip YAML front matter (rendered as nothing) and return the body.
function stripFrontMatter(src) {
  return src.replace(/^---\n[\s\S]*?\n---\n?/, '');
}

export function render(src) {
  const html = marked.parse(stripFrontMatter(src));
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

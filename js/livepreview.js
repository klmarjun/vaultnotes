// Obsidian-style Live Preview for CodeMirror 6: formatting is shown while you type,
// and Markdown symbols (#, **, >, [[ ]] …) appear only where the cursor is.
import { Decoration, ViewPlugin, WidgetType, EditorView, StateField, syntaxTree, ensureSyntaxTree } from '../vendor/cm/index.js';
import { render, CALLOUTS } from './markdown.js';
import { findLanguage } from './codehl.js';

export const hooks = { openLink: () => {}, openUrl: u => window.open(u, '_blank', 'noopener'), hydrate: () => {} };

const hide = Decoration.replace({});
const mark = cls => Decoration.mark({ class: cls });
const lineCls = cls => Decoration.line({ class: cls });

class BulletWidget extends WidgetType {
  eq() { return true; }
  toDOM() { const s = document.createElement('span'); s.className = 'cm-bullet'; s.textContent = '•'; return s; }
}
class HrWidget extends WidgetType {
  eq() { return true; }
  toDOM() { const s = document.createElement('span'); s.className = 'cm-hr'; return s; }
}
class CheckboxWidget extends WidgetType {
  constructor(checked, pos) { super(); this.checked = checked; this.pos = pos; }
  eq(o) { return o.checked === this.checked && o.pos === this.pos; }
  toDOM(view) {
    const b = document.createElement('input');
    b.type = 'checkbox'; b.className = 'cm-task-box'; b.checked = this.checked;
    b.addEventListener('mousedown', e => e.preventDefault());
    b.addEventListener('click', e => {
      e.preventDefault();
      const ch = view.state.doc.sliceString(this.pos + 1, this.pos + 2);
      view.dispatch({ changes: { from: this.pos + 1, to: this.pos + 2, insert: ch === ' ' ? 'x' : ' ' }, userEvent: 'input.toggle' });
    });
    return b;
  }
  ignoreEvent() { return true; }
}
class CalloutTitleWidget extends WidgetType {
  constructor(type, hasTitle) { super(); this.type = type; this.hasTitle = hasTitle; }
  eq(o) { return o.type === this.type && o.hasTitle === this.hasTitle; }
  toDOM() {
    const [icon, label] = CALLOUTS[this.type] || ['📌', this.type.charAt(0).toUpperCase() + this.type.slice(1)];
    const s = document.createElement('span');
    s.className = 'cm-callout-label';
    s.textContent = this.hasTitle ? `${icon} ` : `${icon} ${label}`;
    return s;
  }
}
class EmbedWidget extends WidgetType {
  constructor(target, size) { super(); this.target = target; this.size = size; }
  eq(o) { return o.target === this.target && o.size === this.size; }
  toDOM() {
    const wrap = document.createElement('span');
    wrap.className = 'cm-embed markdown-body';
    const inner = document.createElement('span');
    inner.className = 'embed';
    inner.dataset.target = this.target;
    if (this.size) inner.dataset.size = this.size;
    wrap.append(inner);
    Promise.resolve().then(() => hooks.hydrate(wrap));
    return wrap;
  }
}
class ImageWidget extends WidgetType {
  constructor(src, alt) { super(); this.src = src; this.alt = alt; }
  eq(o) { return o.src === this.src; }
  toDOM() {
    const wrap = document.createElement('span');
    wrap.className = 'cm-embed markdown-body';
    wrap.innerHTML = render(`![${this.alt.replace(/[[\]]/g, '')}](${this.src})`);
    Promise.resolve().then(() => hooks.hydrate(wrap));
    return wrap;
  }
}
class CodeHeaderWidget extends WidgetType { // replaces the opening ```lang line
  constructor(lang, text) { super(); this.lang = lang; this.text = text; }
  eq(o) { return o.lang === this.lang && o.text === this.text; }
  toDOM() {
    const bar = document.createElement('span');
    bar.className = 'cm-code-header';
    const desc = findLanguage(this.lang);
    const label = document.createElement('span');
    label.className = 'code-lang';
    label.textContent = this.lang || (desc ? desc.name : 'code');
    const btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'code-copy'; btn.textContent = 'Copy';
    btn.addEventListener('mousedown', e => { e.preventDefault(); e.stopPropagation(); });
    btn.addEventListener('click', async e => {
      e.preventDefault(); e.stopPropagation();
      await navigator.clipboard.writeText(this.text);
      btn.textContent = 'Copied ✓'; setTimeout(() => { btn.textContent = 'Copy'; }, 1500);
    });
    bar.append(label, btn);
    return bar;
  }
  ignoreEvent(e) { return e.type !== 'mousedown' || !!e.target.closest?.('.code-copy'); }
}
class BlockWidget extends WidgetType { // tables rendered as HTML
  constructor(text, from) { super(); this.text = text; this.from = from; }
  eq(o) { return o.text === this.text; }
  toDOM(view) {
    const d = document.createElement('div');
    d.className = 'cm-block-widget markdown-body';
    d.innerHTML = render(this.text);
    d.title = 'Click to edit';
    d.addEventListener('mousedown', e => { e.preventDefault(); view.dispatch({ selection: { anchor: this.from } }); view.focus(); });
    return d;
  }
  ignoreEvent() { return true; }
}

const FRONT_RE = /^---\n[\s\S]*?\n---(\n|$)/;

function selectionTouches(state, from, to) {
  return state.selection.ranges.some(r => r.from <= to && r.to >= from);
}

function build(view) {
  const { state } = view;
  const doc = state.doc;
  const out = [];
  const add = (from, to, deco) => { if (from <= to) out.push(deco.range(from, to)); };
  const activeLines = new Set();
  for (const r of state.selection.ranges) {
    for (let l = doc.lineAt(r.from).number; l <= doc.lineAt(r.to).number; l++) activeLines.add(l);
  }
  const lineActive = pos => activeLines.has(doc.lineAt(pos).number);
  const touches = (a, b) => selectionTouches(state, a, b);

  // YAML front matter → dim "properties" block, no other formatting inside
  const fm = FRONT_RE.exec(doc.sliceString(0, Math.min(doc.length, 5000)));
  const fmEnd = fm ? fm[0].length : -1;
  if (fm) {
    for (let l = 1; l <= doc.lineAt(Math.max(0, fmEnd - 1)).number; l++) add(doc.line(l).from, doc.line(l).from, lineCls('cm-frontmatter'));
  }
  const codeRanges = [];

  const tree = syntaxTree(state);
  for (const { from, to } of view.visibleRanges) {
    tree.iterate({
      from, to,
      enter: node => {
        if (node.from < fmEnd) return node.to > fmEnd ? undefined : false;
        const n = node.name;
        const line = doc.lineAt(node.from);
        if (/^ATXHeading(\d)$/.test(n)) {
          add(line.from, line.from, lineCls(`cm-h cm-h${n.slice(-1)}`));
        } else if (/^SetextHeading(\d)$/.test(n)) {
          add(line.from, line.from, lineCls(`cm-h cm-h${n.slice(-1)}`));
        } else if (n === 'HeaderMark') {
          const p = node.node.parent;
          if (p && p.name.startsWith('Setext')) { if (!lineActive(node.from)) add(node.from, node.to, hide); }
          else if (!lineActive(node.from)) add(node.from, Math.min(doc.lineAt(node.from).to, node.to + (doc.sliceString(node.to, node.to + 1) === ' ' ? 1 : 0)), hide);
        } else if (n === 'StrongEmphasis') add(node.from, node.to, mark('cm-strong'));
        else if (n === 'Emphasis') add(node.from, node.to, mark('cm-em'));
        else if (n === 'Strikethrough') add(node.from, node.to, mark('cm-strike'));
        else if (n === 'InlineCode') add(node.from, node.to, mark('cm-icode'));
        else if (n === 'EmphasisMark' || n === 'StrikethroughMark' || (n === 'CodeMark' && node.node.parent?.name === 'InlineCode')) {
          const p = node.node.parent;
          if (p && !touches(p.from, p.to)) add(node.from, node.to, hide); else add(node.from, node.to, mark('cm-md-mark'));
        } else if (n === 'Link') {
          const link = node.node;
          if (!link.getChild('URL') && !link.getChild('LinkLabel')) return undefined; // "[text]" alone is not a link
          if (!touches(link.from, link.to)) {
            const marks = link.getChildren('LinkMark');
            const url = link.getChild('URL');
            if (marks.length >= 2) {
              add(marks[0].from, marks[0].to, hide);
              const href = url ? doc.sliceString(url.from, url.to) : '';
              add(marks[0].to, marks[1].from, Decoration.mark({ class: 'cm-link', attributes: { 'data-href': href } }));
              add(marks[1].from, link.to, hide);
            }
          } else add(link.from, link.to, mark('cm-link-src'));
          return false;
        } else if (n === 'URL' && node.node.parent?.name !== 'Link' && node.node.parent?.name !== 'Image') {
          add(node.from, node.to, Decoration.mark({ class: 'cm-link', attributes: { 'data-href': doc.sliceString(node.from, node.to) } }));
        } else if (n === 'Image') {
          if (!touches(node.from, node.to)) {
            const url = node.node.getChild('URL');
            const text = doc.sliceString(node.from, node.to);
            const alt = (/^!\[([^\]]*)\]/.exec(text) || [])[1] || '';
            if (url) add(node.from, node.to, Decoration.replace({ widget: new ImageWidget(doc.sliceString(url.from, url.to), alt) }));
          }
          return false;
        } else if (n === 'Blockquote') {
          const first = doc.lineAt(node.from);
          const cm = /^(\s*>\s?)\[!([\w-]+)\]([+-]?)[ \t]*(.*)$/.exec(first.text);
          const type = cm ? cm[2].toLowerCase() : null;
          let qaKey = 'q';
          for (let l = first.number; l <= doc.lineAt(node.to).number; l++) {
            const ln = doc.line(l);
            let qaCls = '';
            if (type === 'qa' && l !== first.number) {
              const f = /^\s*>\s?\s*(?:\*\*|__)?(Q|Question|A|Answer|Why|Reason|How|Hint)(?:\*\*|__)?\s*:/i.exec(ln.text);
              if (f) qaKey = { q: 'q', question: 'q', a: 'a', answer: 'a', why: 'why', reason: 'why', how: 'why', hint: 'hint' }[f[1].toLowerCase()];
              qaCls = ` cm-qa-${qaKey}${f ? ' cm-qa-label-line' : ''}${activeLines.has(l) ? ' cm-qa-active' : ''}`;
            }
            add(ln.from, ln.from, lineCls(type ? `cm-callout cm-callout-${type}${l === first.number ? ' cm-callout-first' : ''}${qaCls}` : 'cm-quote'));
            if (activeLines.has(l)) continue;
            if (type && l === first.number) {
              const end = ln.from + cm[1].length + cm[2].length + 3 + cm[3].length;
              const sp = doc.sliceString(end, end + 1) === ' ' ? 1 : 0;
              add(ln.from, end + sp, Decoration.replace({ widget: new CalloutTitleWidget(type, !!cm[4].trim()) }));
            } else {
              const q = /^(\s*>\s?)+/.exec(ln.text);
              if (q) add(ln.from, ln.from + q[0].length, hide);
            }
          }
        } else if (n === 'QuoteMark') {
          return false;
        } else if (n === 'ListMark') {
          const item = node.node.parent;
          const isTask = item?.getChild('Task');
          const txt = doc.sliceString(node.from, node.to);
          if (/^[-*+]$/.test(txt)) {
            if (isTask) { if (!lineActive(node.from)) add(node.from, node.to + 1, hide); } else if (!lineActive(node.from)) add(node.from, node.to, Decoration.replace({ widget: new BulletWidget() }));
          } else add(node.from, node.to, mark('cm-olmark'));
        } else if (n === 'TaskMarker') {
          const checked = /x/i.test(doc.sliceString(node.from, node.to));
          if (checked) add(line.from, line.from, lineCls('cm-task-done'));
          if (!touches(node.from, node.to) || !lineActive(node.from)) add(node.from, node.to, Decoration.replace({ widget: new CheckboxWidget(checked, node.from) }));
        } else if (n === 'HorizontalRule') {
          if (!lineActive(node.from)) add(node.from, node.to, Decoration.replace({ widget: new HrWidget() }));
        } else if (n === 'FencedCode' || n === 'CodeBlock') {
          const a = doc.lineAt(node.from).number, b = doc.lineAt(node.to).number;
          for (let l = a; l <= b; l++) add(doc.line(l).from, doc.line(l).from, lineCls(`cm-codeblock${l === a ? ' cm-codeblock-begin' : ''}${l === b ? ' cm-codeblock-end' : ''}`));
          codeRanges.push([node.from, node.to]);
          // Not editing this block → show a header (language + Copy) instead of the ``` fences
          if (n === 'FencedCode' && !touches(node.from, node.to)) {
            const open = doc.line(a), close = doc.line(b);
            const info = node.node.getChild('CodeInfo');
            const lang = info ? doc.sliceString(info.from, info.to) : '';
            const codeText = a + 1 <= b - 1 ? doc.sliceString(doc.line(a + 1).from, doc.line(b - 1).to) : '';
            add(open.from, open.to, Decoration.replace({ widget: new CodeHeaderWidget(lang, codeText) }));
            if (b > a && /^\s*(`{3,}|~{3,})\s*$/.test(close.text)) add(close.from, close.to, hide);
          }
          return false;
        } else if (n === 'Table') {
          codeRanges.push([node.from, node.to]);
          if (touches(node.from, node.to)) {
            for (let l = doc.lineAt(node.from).number; l <= doc.lineAt(node.to).number; l++) add(doc.line(l).from, doc.line(l).from, lineCls('cm-table-src'));
          }
          return false;
        } else if (n === 'HTMLBlock' || n === 'CommentBlock') {
          return false;
        }
        return undefined;
      },
    });
  }

  // Regex-based Obsidian extras: [[links]], ![[embeds]], ==highlight==, <u>underline</u>, #tags
  const inCode = pos => codeRanges.some(([a, b]) => pos >= a && pos <= b) || syntaxTree(state).resolveInner(pos, 1).name === 'InlineCode' || syntaxTree(state).resolveInner(pos, 1).name === 'CodeText';
  for (const { from, to } of view.visibleRanges) {
    let ln = doc.lineAt(from);
    for (;;) {
      if (ln.from >= fmEnd) {
        const t = ln.text;
        let m;
        const re = /(!?)\[\[([^\]\n|]+?)(?:\|([^\]\n]+))?\]\]|==(?=\S)([^=\n]*?\S)==|<u>(.+?)<\/u>|(^|[\s(])#((?=[\w/-]*[A-Za-z_])[\w/-]+)/g;
        while ((m = re.exec(t))) {
          const s = ln.from + m.index, e = s + m[0].length;
          if (inCode(s)) continue;
          const active = touches(s, e);
          if (m[2] !== undefined) {
            if (m[1]) { // ![[embed]]
              if (!active) add(s, e, Decoration.replace({ widget: new EmbedWidget(m[2].trim(), /^\d+$/.test(m[3] || '') ? m[3] : '') }));
              else add(s, e, mark('cm-wikilink-src'));
            } else if (!active) {
              const target = m[2].trim();
              add(s, s + 2 + (m[3] ? m[2].length + 1 : 0), hide);
              add(s + 2 + (m[3] ? m[2].length + 1 : 0), e - 2, Decoration.mark({ class: 'cm-wikilink', attributes: { 'data-target': target } }));
              add(e - 2, e, hide);
            } else add(s, e, mark('cm-wikilink-src'));
          } else if (m[4] !== undefined) {
            if (!active) { add(s, s + 2, hide); add(s + 2, e - 2, mark('cm-hl')); add(e - 2, e, hide); } else add(s, e, mark('cm-hl'));
          } else if (m[5] !== undefined) {
            if (!active) { add(s, s + 3, hide); add(s + 3, e - 4, mark('cm-u')); add(e - 4, e, hide); } else add(s, e, mark('cm-u'));
          } else if (m[7] !== undefined) {
            const ts = s + m[6].length;
            add(ts, e, Decoration.mark({ class: 'cm-tag', attributes: { 'data-tag': m[7] } }));
          }
        }
      }
      if (ln.to >= to || ln.number >= doc.lines) break;
      ln = doc.line(ln.number + 1);
    }
  }
  return Decoration.set(out, true);
}

const inlinePlugin = ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = build(view); }
  update(u) { if (u.docChanged || u.selectionSet || u.viewportChanged || syntaxTree(u.startState) !== syntaxTree(u.state)) this.decorations = build(u.view); }
}, {
  decorations: v => v.decorations,
  eventHandlers: {
    mousedown(e, view) {
      const wl = e.target.closest('.cm-wikilink');
      if (wl) { e.preventDefault(); hooks.openLink(wl.dataset.target); return true; }
      const ln = e.target.closest('.cm-link[data-href]');
      if (ln && ln.dataset.href) { e.preventDefault(); hooks.openUrl(ln.dataset.href); return true; }
      const tag = e.target.closest('.cm-tag');
      if (tag && (e.ctrlKey || e.metaKey)) { e.preventDefault(); hooks.openTag?.(tag.dataset.tag); return true; }
      return false;
    },
  },
});

// Tables: rendered as real tables (block widgets) unless the cursor is inside.
function buildBlocks(state) {
  const tree = ensureSyntaxTree(state, state.doc.length, 200) || syntaxTree(state);
  const out = [];
  tree.iterate({
    enter: node => {
      if (node.name === 'Table') {
        if (!selectionTouches(state, node.from, node.to)) {
          const from = state.doc.lineAt(node.from).from, to = state.doc.lineAt(node.to).to;
          out.push(Decoration.replace({ widget: new BlockWidget(state.doc.sliceString(from, to), from), block: true }).range(from, to));
        }
        return false;
      }
      if (node.name === 'FencedCode') return false;
      return undefined;
    },
  });
  return Decoration.set(out, true);
}
const blockField = StateField.define({
  create: buildBlocks,
  update: (v, tr) => (tr.docChanged || tr.selection ? buildBlocks(tr.state) : v),
  provide: f => EditorView.decorations.from(f),
});

export const livePreview = [inlinePlugin, blockField];

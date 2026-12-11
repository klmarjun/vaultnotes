// Formatting toolbar, "/" block menu, table builder and formatting guide for the Markdown editor.
import { form, panel, esc } from './ui.js';
import { render, CALLOUTS } from './markdown.js';
import { highlightIn } from './codehl.js';

const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = isMac ? '⌘' : 'Ctrl';

export function initFormatting(app) {
  const ed = document.getElementById('editor');
  const changed = () => ed.dispatchEvent(new Event('input'));

  // ---------- Text helpers ----------
  function wrap(before, after = before, placeholder = 'text') {
    const { selectionStart: s, selectionEnd: e, value } = ed;
    const sel = value.slice(s, e);
    // Toggle off if already wrapped
    if (sel && value.slice(s - before.length, s) === before && value.slice(e, e + after.length) === after) {
      ed.setRangeText(sel, s - before.length, e + after.length, 'select');
    } else if (sel.startsWith(before) && sel.endsWith(after) && sel.length >= before.length + after.length) {
      ed.setRangeText(sel.slice(before.length, sel.length - after.length), s, e, 'select');
    } else {
      const inner = sel || placeholder;
      ed.setRangeText(`${before}${inner}${after}`, s, e, 'end');
      ed.setSelectionRange(s + before.length, s + before.length + inner.length);
    }
    ed.focus(); changed();
  }

  function lineRange() {
    const v = ed.value;
    const start = v.lastIndexOf('\n', ed.selectionStart - 1) + 1;
    let end = v.indexOf('\n', ed.selectionEnd - (ed.selectionEnd > ed.selectionStart && v[ed.selectionEnd - 1] === '\n' ? 1 : 0));
    if (end < 0) end = v.length;
    return [start, end];
  }

  // Apply a transform to every selected line.
  function mapLines(fn) {
    const [s, e] = lineRange();
    const lines = ed.value.slice(s, e).split('\n');
    const out = lines.map(fn).join('\n');
    ed.setRangeText(out, s, e, 'select');
    if (lines.length === 1) ed.setSelectionRange(s + out.length, s + out.length);
    ed.focus(); changed();
  }

  const LIST_RE = /^(\s*)(?:[-*+]\s\[[ xX]\]\s|[-*+]\s|\d+[.)]\s|>\s?)?/;
  function setPrefix(kind) {
    const [s, e] = lineRange();
    const lines = ed.value.slice(s, e).split('\n');
    const has = re => lines.every(l => !l.trim() || re.test(l));
    const res = { bullet: /^\s*[-*+]\s(?!\[[ xX]\])/, number: /^\s*\d+[.)]\s/, task: /^\s*[-*+]\s\[[ xX]\]\s/, quote: /^\s*>\s?/ }[kind];
    const off = has(res); // toggle off if all lines already have it
    let n = 0;
    mapLines(l => {
      if (!l.trim() && lines.length > 1) return l;
      const [, indent] = LIST_RE.exec(l);
      const body = l.replace(LIST_RE, '');
      if (off) return indent + body;
      n++;
      return indent + ({ bullet: '- ', number: `${n}. `, task: '- [ ] ', quote: '> ' }[kind]) + body;
    });
  }

  function heading(level) {
    mapLines(l => {
      const body = l.replace(/^#{1,6}\s+/, '');
      const cur = (/^(#{1,6})\s/.exec(l) || [])[1]?.length || 0;
      return level === 0 || cur === level ? body : `${'#'.repeat(level)} ${body}`;
    });
  }

  // Insert a block on its own line(s); `cursor` = offset within block to place caret (or [start,end] to select).
  function insertBlock(text, cursor) {
    const { selectionStart: s, selectionEnd: e, value } = ed;
    const before = value.slice(0, s);
    const pre = before && !before.endsWith('\n') ? '\n' : '';
    const post = value.slice(e) && !value.slice(e).startsWith('\n') ? '\n' : '';
    const block = `${pre}${text}${post}`;
    ed.setRangeText(block, s, e, 'end');
    const base = s + pre.length;
    if (Array.isArray(cursor)) ed.setSelectionRange(base + cursor[0], base + cursor[1]);
    else if (cursor != null) ed.setSelectionRange(base + cursor, base + cursor);
    ed.focus(); changed();
  }

  function codeBlock() {
    const sel = ed.value.slice(ed.selectionStart, ed.selectionEnd);
    if (sel.includes('\n') || !sel) insertBlock(`\`\`\`\n${sel || ''}\n\`\`\``, 4 + (sel ? sel.length : 0));
    else wrap('`');
  }

  function link() {
    const sel = ed.value.slice(ed.selectionStart, ed.selectionEnd);
    if (/^https?:\/\//.test(sel)) { const s = ed.selectionStart; ed.setRangeText(`[link](${sel})`, s, ed.selectionEnd, 'end'); ed.setSelectionRange(s + 1, s + 5); ed.focus(); changed(); return; }
    const s = ed.selectionStart;
    const txt = sel || 'link text';
    ed.setRangeText(`[${txt}](https://)`, s, ed.selectionEnd, 'end');
    const urlStart = s + txt.length + 3;
    ed.setSelectionRange(urlStart, urlStart + 8);
    ed.focus(); changed();
  }

  // Dialogs move focus away from the editor; remember and restore the cursor position.
  const keepSel = () => { const s = [ed.selectionStart, ed.selectionEnd]; return () => { ed.focus(); ed.setSelectionRange(...s); }; };

  async function table() {
    const restore = keepSel();
    const r = await form({
      title: '⊞ Insert table', okText: 'Insert',
      fields: [
        { name: 'cols', type: 'number', label: 'Columns', value: 3 },
        { name: 'rows', type: 'number', label: 'Rows (not counting the header)', value: 3 },
        { name: 'headers', label: 'Column titles (optional, comma separated)', placeholder: 'e.g. Name, Owner, Due date' },
        { name: 'align', type: 'select', label: 'Alignment', value: 'left', options: [['left', 'Left'], ['center', 'Center'], ['right', 'Right']] },
      ],
    });
    restore();
    if (!r) return;
    const cols = Math.min(12, Math.max(1, Number(r.cols) || 3));
    const rows = Math.min(50, Math.max(1, Number(r.rows) || 3));
    const titles = r.headers.split(',').map(x => x.trim()).filter(Boolean);
    const head = [...Array(cols)].map((_, i) => titles[i] || `Column ${i + 1}`);
    const w = head.map(h => Math.max(3, h.length));
    const sep = w.map(n => ({ left: `:${'-'.repeat(n - 1)}`, center: `:${'-'.repeat(Math.max(1, n - 2))}:`, right: `${'-'.repeat(n - 1)}:` }[r.align]));
    const line = cells => `| ${cells.map((c, i) => c.padEnd(w[i])).join(' | ')} |`;
    const body = [...Array(rows)].map(() => line(head.map(() => '')));
    const text = [line(head), `| ${sep.join(' | ')} |`, ...body].join('\n');
    insertBlock(text, text.indexOf('\n', text.indexOf('\n') + 1) + 3);
  }

  async function callout(type) {
    if (!type) {
      const restore = keepSel();
      const r = await form({
        title: '💬 Insert callout', okText: 'Insert',
        fields: [
          { name: 'type', type: 'select', label: 'Type', value: 'note', options: Object.entries(CALLOUTS).filter(([k]) => !['hint', 'done', 'faq', 'caution', 'error', 'cite', 'summary', 'tldr'].includes(k)).map(([k, [i, l]]) => [k, `${i} ${l}`]) },
          { name: 'title', label: 'Title (optional)' },
          { name: 'fold', type: 'select', label: 'Collapsible?', value: '', options: [['', 'No'], ['+', 'Yes — open'], ['-', 'Yes — collapsed']] },
        ],
      });
      restore();
      if (!r) return;
      type = r.type;
      const sel = ed.value.slice(ed.selectionStart, ed.selectionEnd);
      const body = (sel || 'Write here').split('\n').map(l => `> ${l}`).join('\n');
      const head = `> [!${type}]${r.fold}${r.title ? ` ${r.title}` : ''}\n`;
      insertBlock(head + body, [head.length + 2, head.length + body.length]);
      return;
    }
    const head = `> [!${type}]\n`;
    insertBlock(`${head}> Write here`, [head.length + 2, head.length + 12]);
  }

  function clearFormatting() {
    const { selectionStart: s, selectionEnd: e } = ed;
    if (s === e) return mapLines(l => l.replace(/^#{1,6}\s+/, '').replace(LIST_RE, '$1'));
    const t = ed.value.slice(s, e).replace(/(\*\*|__|~~|==)(.*?)\1/g, '$2').replace(/(\*|_)(.*?)\1/g, '$2').replace(/<\/?u>/g, '').replace(/`([^`]*)`/g, '$1');
    ed.setRangeText(t, s, e, 'select'); ed.focus(); changed();
  }

  const insertDate = () => { const d = new Date(); insertInline(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`); };
  function insertInline(t) { ed.setRangeText(t, ed.selectionStart, ed.selectionEnd, 'end'); ed.focus(); changed(); }

  // ---------- Commands (used by toolbar, shortcuts and "/" menu) ----------
  const CMDS = {
    h1: { label: 'Heading 1', icon: 'H1', run: () => heading(1), md: '# ', keys: `${MOD}+Alt+1` },
    h2: { label: 'Heading 2', icon: 'H2', run: () => heading(2), md: '## ', keys: `${MOD}+Alt+2` },
    h3: { label: 'Heading 3', icon: 'H3', run: () => heading(3), md: '### ', keys: `${MOD}+Alt+3` },
    p: { label: 'Normal text', icon: '¶', run: () => heading(0), md: '', keys: `${MOD}+Alt+0` },
    bold: { label: 'Bold', icon: '<b>B</b>', run: () => wrap('**'), md: '**bold**', keys: `${MOD}+B` },
    italic: { label: 'Italic', icon: '<i>I</i>', run: () => wrap('*'), md: '*italic*', keys: `${MOD}+I` },
    underline: { label: 'Underline', icon: '<u>U</u>', run: () => wrap('<u>', '</u>'), md: '<u>underline</u>', keys: `${MOD}+U` },
    strike: { label: 'Strikethrough', icon: '<s>S</s>', run: () => wrap('~~'), md: '~~strike~~', keys: `${MOD}+Shift+X` },
    highlight: { label: 'Highlight', icon: '<mark>H</mark>', run: () => wrap('=='), md: '==highlight==', keys: `${MOD}+Shift+H` },
    code: { label: 'Inline code / code block', icon: '&lt;/&gt;', run: codeBlock, md: '`code`' },
    bullet: { label: 'Bulleted list', icon: '•≡', run: () => setPrefix('bullet'), md: '- ', keys: `${MOD}+Shift+8` },
    number: { label: 'Numbered list', icon: '1≡', run: () => setPrefix('number'), md: '1. ', keys: `${MOD}+Shift+7` },
    task: { label: 'Checklist', icon: '☑', run: () => setPrefix('task'), md: '- [ ] ', keys: `${MOD}+Shift+9` },
    quote: { label: 'Quote', icon: '❝', run: () => setPrefix('quote'), md: '> ', keys: `${MOD}+Shift+.` },
    callout: { label: 'Callout box (note, tip, warning…)', icon: '💬', run: () => callout(), md: '> [!note]' },
    table: { label: 'Table', icon: '⊞', run: table, md: '| a | b |' },
    link: { label: 'Web link', icon: '🔗', run: link, md: '[text](url)', keys: `${MOD}+Shift+K` },
    wikilink: { label: 'Link to a note', icon: '[[ ]]', run: () => wrap('[[', ']]', 'Note name'), md: '[[Note]]', keys: `${MOD}+K` },
    hr: { label: 'Divider line', icon: '―', run: () => insertBlock('\n---\n', 5), md: '---' },
    codeblock: { label: 'Code block (type the language right after ```)', icon: '{ }', run: () => insertBlock('```\n\n```', 3), md: '```' },
    date: { label: "Today's date", icon: '📅', run: insertDate, md: '2026-01-01' },
    clear: { label: 'Clear formatting', icon: '⌫', run: clearFormatting, md: '' },
    qa: { label: 'Question & answer (THM)', icon: '❓ Q&amp;A', run: () => app.qa?.insert(), md: '> [!qa]' },
  };

  // ---------- Toolbar ----------
  const bar = document.getElementById('format-bar');
  const groups = [['heading'], ['bold', 'italic', 'underline', 'strike', 'highlight', 'code'], ['bullet', 'number', 'task', 'quote', 'callout'], ['table', 'link', 'wikilink', 'hr', 'codeblock'], ['qa'], ['clear', 'guide']];
  bar.innerHTML = groups.map(g => `<div class="fb-group">${g.map(k => {
    if (k === 'heading') {
      return `<select class="fb-heading" title="Text style"><option value="">Style…</option><option value="p">Normal text</option><option value="h1">Heading 1</option><option value="h2">Heading 2</option><option value="h3">Heading 3</option><option value="h4">Heading 4</option></select>`;
    }
    if (k === 'guide') return '<button class="fb-btn" data-cmd="guide" title="Formatting guide">❓ Guide</button>';
    const c = CMDS[k];
    return `<button class="fb-btn" data-cmd="${k}" title="${esc(c.label)}${c.keys ? ` (${c.keys})` : ''}">${c.icon}</button>`;
  }).join('')}</div>`).join('');

  bar.addEventListener('mousedown', e => { if (e.target.closest('.fb-btn')) e.preventDefault(); }); // keep editor selection
  bar.addEventListener('click', e => {
    const b = e.target.closest('[data-cmd]');
    if (!b || !app.state.current) return;
    if (b.dataset.cmd === 'guide') return guide();
    CMDS[b.dataset.cmd].run();
  });
  bar.querySelector('.fb-heading').addEventListener('change', e => {
    const v = e.target.value;
    e.target.value = '';
    if (!v || !app.state.current) return;
    if (v === 'p') heading(0); else heading(Number(v.slice(1)));
  });

  // ---------- Keyboard shortcuts ----------
  ed.addEventListener('keydown', e => {
    const mod = e.ctrlKey || e.metaKey;
    if (!mod) return;
    const k = e.key.toLowerCase();
    let cmd = null;
    if (e.altKey && /^Digit[0-6]$/.test(e.code)) { e.preventDefault(); const n = Number(e.code.slice(5)); return n ? heading(n) : heading(0); }
    if (!e.shiftKey && !e.altKey && k === 'u') cmd = 'underline';
    else if (e.shiftKey && k === 'x') cmd = 'strike';
    else if (e.shiftKey && k === 'h') cmd = 'highlight';
    else if (e.shiftKey && k === 'k') cmd = 'link';
    else if (e.shiftKey && (e.code === 'Digit8')) cmd = 'bullet';
    else if (e.shiftKey && (e.code === 'Digit7')) cmd = 'number';
    else if (e.shiftKey && (e.code === 'Digit9')) cmd = 'task';
    else if (e.shiftKey && (e.code === 'Period')) cmd = 'quote';
    if (cmd) { e.preventDefault(); e.stopPropagation(); CMDS[cmd].run(); }
  });

  // ---------- "/" slash menu ----------
  const SLASH = ['qa', 'h1', 'h2', 'h3', 'bullet', 'number', 'task', 'quote', 'table', 'codeblock', 'hr', 'link', 'wikilink', 'date',
    ...['note', 'tip', 'warning', 'important', 'question', 'example', 'todo', 'danger'].map(t => `callout:${t}`), 'callout'];
  const slashLabel = k => (k.startsWith('callout:') ? `${CALLOUTS[k.slice(8)][0]} ${CALLOUTS[k.slice(8)][1]} callout` : CMDS[k].label);
  const slashIcon = k => (k.startsWith('callout:') ? CALLOUTS[k.slice(8)][0] : CMDS[k].icon);
  const menu = document.createElement('div');
  menu.className = 'slash-menu hidden';
  document.body.append(menu);
  let slash = null; // { start, items, sel }

  function caretXY() {
    const c = ed.__caretCoords?.();
    if (c) return c;
    // Mirror div technique to find caret pixel position inside the textarea
    const m = document.createElement('div');
    const cs = getComputedStyle(ed);
    for (const p of ['font', 'letterSpacing', 'lineHeight', 'padding', 'border', 'boxSizing', 'whiteSpace', 'wordWrap', 'tabSize', 'width']) m.style[p] = cs[p];
    Object.assign(m.style, { position: 'absolute', visibility: 'hidden', whiteSpace: 'pre-wrap', wordWrap: 'break-word', overflow: 'hidden', top: '0', left: '-9999px' });
    m.textContent = ed.value.slice(0, ed.selectionStart);
    const span = document.createElement('span'); span.textContent = '​'; m.append(span);
    document.body.append(m);
    const r = ed.getBoundingClientRect();
    const x = r.left + span.offsetLeft - ed.scrollLeft, y = r.top + span.offsetTop - ed.scrollTop + parseFloat(cs.lineHeight || 20);
    m.remove();
    return { x, y: y + 4 };
  }

  function openSlash() {
    slash = { start: ed.selectionStart - 1, sel: 0, items: SLASH };
    drawSlash();
  }
  function closeSlash() { slash = null; menu.classList.add('hidden'); }
  function drawSlash() {
    const q = ed.value.slice(slash.start + 1, ed.selectionStart).toLowerCase();
    slash.items = SLASH.filter(k => slashLabel(k).toLowerCase().includes(q) || k.includes(q));
    if (!slash.items.length || q.length > 20 || /\s{2}/.test(q)) return closeSlash();
    slash.sel = Math.min(slash.sel, slash.items.length - 1);
    menu.innerHTML = `<div class="slash-head">Insert block</div>${slash.items.map((k, i) => `<div class="slash-item${i === slash.sel ? ' sel' : ''}" data-i="${i}"><span class="si-icon">${slashIcon(k)}</span>${esc(slashLabel(k))}</div>`).join('')}`;
    const { x, y } = caretXY();
    menu.classList.remove('hidden');
    const mh = menu.offsetHeight;
    menu.style.left = `${Math.min(x, innerWidth - 260)}px`;
    menu.style.top = `${y + mh > innerHeight - 10 ? Math.max(10, y - mh - 24) : y}px`;
    menu.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
  }
  function runSlash(i) {
    const k = slash.items[i];
    ed.setRangeText('', slash.start, ed.selectionStart, 'end'); // remove "/query"
    closeSlash();
    changed(); // let the app save the removal before any dialog opens
    if (k.startsWith('callout:')) callout(k.slice(8)); else CMDS[k].run();
  }

  ed.addEventListener('input', e => {
    if (slash) {
      if (ed.selectionStart <= slash.start || ed.value[slash.start] !== '/') return closeSlash();
      return drawSlash();
    }
    if (e.inputType === 'insertText' && e.data === '/') {
      const prev = ed.value[ed.selectionStart - 2];
      if (prev === undefined || prev === '\n' || prev === ' ') openSlash();
    }
  });
  ed.addEventListener('keydown', e => {
    if (!slash) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); slash.sel = (slash.sel + 1) % slash.items.length; drawSlash(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); slash.sel = (slash.sel - 1 + slash.items.length) % slash.items.length; drawSlash(); }
    else if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); e.stopImmediatePropagation(); runSlash(slash.sel); }
    else if (e.key === 'Escape') { e.preventDefault(); closeSlash(); }
  }, true);
  ed.addEventListener('blur', () => setTimeout(closeSlash, 150));
  ed.addEventListener('scroll', closeSlash);
  menu.addEventListener('mousedown', e => {
    const it = e.target.closest('.slash-item');
    if (it) { e.preventDefault(); runSlash(Number(it.dataset.i)); }
  });

  // ---------- Formatting guide ----------
  const EXAMPLES = [
    ['Headings', '# Heading 1\n## Heading 2\n### Heading 3'],
    ['Text styles', '**bold**  *italic*  <u>underline</u>  ~~strikethrough~~  ==highlight==  `code`  ***bold italic***'],
    ['Bulleted list', '- First\n- Second\n  - Indented (Tab)'],
    ['Numbered list', '1. First\n2. Second\n3. Third'],
    ['Checklist', '- [ ] To do\n- [x] Done'],
    ['Quote', '> A wise quote'],
    ['Callouts', '> [!tip] Pro tip\n> Callouts make key info stand out.\n\n> [!warning]- Click to expand\n> Hidden until opened.'],
    ['Table', '| Name | Owner | Due |\n| :--- | :---: | ---: |\n| Report | Ravi | Fri |\n| Deck | Me | Mon |'],
    ['Links', '[Website](https://example.com)  ·  [[Another note]]  ·  #tag'],
    ['Embeds', '![[image.png]]  ![[image.png|300]]  ![[Another note]]'],
    ['Code block (any language)', '```python\ndef greet(name):\n    # say hello\n    return f"Hello {name}!"\n```'],
    ['Shell / terminal', '```bash\nnmap -sC -sV 10.10.10.10 -oN scan.txt\n```'],
    ['Divider', 'Above\n\n---\n\nBelow'],
    ['Superscript / subscript', 'x<sup>2</sup>  H<sub>2</sub>O'],
  ];
  function guide() {
    const d = panel('Formatting guide', `
      <p class="hint">Type these directly, use the toolbar, or type <b>/</b> at the start of a line for a menu. Shortcuts: ${MOD}+B bold · ${MOD}+I italic · ${MOD}+U underline · ${MOD}+Shift+X strike · ${MOD}+Shift+H highlight · ${MOD}+Alt+1/2/3 headings · ${MOD}+Shift+8 bullets · ${MOD}+Shift+7 numbers · ${MOD}+Shift+9 checklist · ${MOD}+K note link · ${MOD}+Enter tick a checkbox.</p>
      <div class="guide-grid">${EXAMPLES.map(([t, md]) => `<div class="gg-row"><div class="gg-title">${esc(t)}</div><pre class="gg-md">${esc(md)}</pre><div class="gg-out markdown-body">${render(md)}</div></div>`).join('')}</div>`, { wide: true });
    highlightIn(d);
  }

  // Show toolbar only when a note is open and the editor is visible
  return { guide, CMDS };
}

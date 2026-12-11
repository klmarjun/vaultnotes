// Shared syntax highlighting for code blocks (editor + reading view), using CodeMirror's
// language pack (~100 languages, each loaded only when first used).
import { HighlightStyle, LanguageDescription, highlightCode, languages, tags as t } from '../vendor/cm/index.js';

// One highlight style (CSS classes) for Markdown + code, so colours match everywhere.
export const vnHighlight = HighlightStyle.define([
  // Markdown structure
  { tag: t.heading1, class: 'tok-h tok-h1' }, { tag: t.heading2, class: 'tok-h tok-h2' }, { tag: t.heading3, class: 'tok-h tok-h3' },
  { tag: [t.heading4, t.heading5, t.heading6], class: 'tok-h' },
  { tag: t.strong, class: 'tok-strong' }, { tag: t.emphasis, class: 'tok-em' }, { tag: t.strikethrough, class: 'tok-strike' },
  { tag: [t.link, t.url], class: 'tok-link' }, { tag: t.monospace, class: 'tok-code' },
  { tag: t.quote, class: 'tok-quote' }, { tag: t.list, class: 'tok-list' },
  { tag: [t.processingInstruction, t.contentSeparator], class: 'tok-mark' },
  // Code
  { tag: [t.keyword, t.controlKeyword, t.moduleKeyword, t.operatorKeyword, t.definitionKeyword, t.modifier], class: 'tok-kw' },
  { tag: [t.string, t.special(t.string), t.character, t.docString], class: 'tok-str' },
  { tag: [t.regexp, t.escape], class: 'tok-re' },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], class: 'tok-com' },
  { tag: [t.number, t.integer, t.float], class: 'tok-num' },
  { tag: [t.bool, t.null, t.atom, t.self], class: 'tok-bool' },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.macroName], class: 'tok-fn' },
  { tag: [t.definition(t.variableName), t.definition(t.propertyName)], class: 'tok-def' },
  { tag: [t.typeName, t.className, t.namespace, t.standard(t.typeName)], class: 'tok-type' },
  { tag: [t.propertyName, t.attributeName], class: 'tok-prop' },
  { tag: [t.tagName, t.angleBracket], class: 'tok-tag' },
  { tag: [t.operator, t.derefOperator, t.arithmeticOperator, t.logicOperator, t.compareOperator, t.updateOperator], class: 'tok-op' },
  { tag: [t.variableName, t.special(t.variableName)], class: 'tok-var' },
  { tag: [t.meta, t.annotation, t.labelName], class: 'tok-meta' },
  { tag: [t.punctuation, t.bracket, t.separator], class: 'tok-punct' },
  { tag: t.invalid, class: 'tok-invalid' },
]);

// Friendly aliases people type after ``` that the language pack doesn't know by that name.
const ALIASES = { sh: 'shell', zsh: 'shell', bash: 'shell', console: 'shell', terminal: 'shell', ps: 'powershell', ps1: 'powershell', pwsh: 'powershell',
  py: 'python', js: 'javascript', ts: 'typescript', yml: 'yaml', md: 'markdown', 'c#': 'csharp', cs: 'csharp', 'c++': 'cpp', kt: 'kotlin', rb: 'ruby', rs: 'rust',
  golang: 'go', dockerfile: 'dockerfile', docker: 'dockerfile', html: 'html', xml: 'xml', json: 'json', jsonc: 'json', txt: '', text: '', plain: '' };

export function findLanguage(name) {
  if (!name) return null;
  let n = name.trim().toLowerCase();
  if (n in ALIASES) n = ALIASES[n];
  if (!n) return null;
  return LanguageDescription.matchLanguageName(languages, n, true);
}
export const codeLanguages = info => findLanguage(info);

const loaded = new Map();
async function parserFor(name) {
  const desc = findLanguage(name);
  if (!desc) return null;
  if (!loaded.has(desc.name)) loaded.set(desc.name, desc.load().then(s => s.language.parser).catch(() => null));
  return loaded.get(desc.name);
}

const esc = s => s.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

// Highlight <pre><code class="language-x"> blocks inside a container (reading view, widgets).
export async function highlightIn(container) {
  for (const code of container.querySelectorAll('pre > code')) {
    const pre = code.parentElement;
    if (pre.dataset.hl) continue;
    pre.dataset.hl = '1';
    const lang = ([...code.classList].find(c => c.startsWith('language-')) || '').slice(9);
    addCodeChrome(pre, lang, code.textContent);
    const parser = await parserFor(lang);
    if (!parser) continue;
    const text = code.textContent;
    let html = '';
    highlightCode(text, parser.parse(text), vnHighlight,
      (txt, cls) => { html += cls ? `<span class="${cls}">${esc(txt)}</span>` : esc(txt); },
      () => { html += '\n'; });
    code.innerHTML = html;
    code.classList.add('hl');
  }
}

// Language label + copy button on a code block.
export function addCodeChrome(pre, lang, text) {
  if (pre.querySelector('.code-chrome')) return;
  pre.classList.add('code-pre');
  const bar = document.createElement('div');
  bar.className = 'code-chrome';
  const desc = findLanguage(lang);
  bar.innerHTML = `<span class="code-lang">${esc(lang || (desc ? desc.name : ''))}</span><button class="code-copy" type="button" title="Copy code">Copy</button>`;
  bar.querySelector('.code-copy').addEventListener('mousedown', e => e.preventDefault());
  const btn = bar.querySelector('.code-copy');
  btn.addEventListener('click', async e => {
    e.preventDefault(); e.stopPropagation();
    try { await navigator.clipboard.writeText(text.replace(/\n$/, '')); btn.textContent = 'Copied ✓'; } catch { btn.textContent = 'Copy failed'; }
    setTimeout(() => { btn.textContent = 'Copy'; }, 1500);
  });
  pre.prepend(bar);
}

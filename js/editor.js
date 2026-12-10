// CodeMirror 6 editor, kept in two-way sync with the (hidden) <textarea id="editor">.
// The textarea stays the app's single source of truth, so all existing features
// (toolbar, "/" menu, attachments, templates, outline, sync) keep working unchanged:
//  - typing in CodeMirror updates the textarea and fires its normal "input"/"keydown" events
//  - code that changes the textarea (value =, setRangeText, setSelectionRange…) is mirrored into CodeMirror
import {
  EditorView, EditorState, Compartment, Annotation, keymap, drawSelection, dropCursor, placeholder,
  history, historyKeymap, defaultKeymap, syntaxHighlighting, HighlightStyle, markdown, markdownLanguage,
  searchKeymap, highlightSelectionMatches, tags,
} from '../vendor/cm/index.js';
import { livePreview } from './livepreview.js';

const External = Annotation.define();
const P = HTMLTextAreaElement.prototype;
const native = {
  value: Object.getOwnPropertyDescriptor(P, 'value'),
  selStart: Object.getOwnPropertyDescriptor(P, 'selectionStart'),
  selEnd: Object.getOwnPropertyDescriptor(P, 'selectionEnd'),
  disabled: Object.getOwnPropertyDescriptor(P, 'disabled'),
  setRangeText: P.setRangeText,
  setSelectionRange: P.setSelectionRange,
  focus: HTMLElement.prototype.focus,
};

const mdHighlight = HighlightStyle.define([
  { tag: tags.heading1, class: 'tok-h tok-h1' }, { tag: tags.heading2, class: 'tok-h tok-h2' }, { tag: tags.heading3, class: 'tok-h tok-h3' },
  { tag: [tags.heading4, tags.heading5, tags.heading6], class: 'tok-h' },
  { tag: tags.strong, class: 'tok-strong' }, { tag: tags.emphasis, class: 'tok-em' }, { tag: tags.strikethrough, class: 'tok-strike' },
  { tag: [tags.link, tags.url], class: 'tok-link' }, { tag: tags.monospace, class: 'tok-code' },
  { tag: tags.quote, class: 'tok-quote' }, { tag: [tags.processingInstruction, tags.meta, tags.contentSeparator], class: 'tok-mark' },
  { tag: tags.list, class: 'tok-list' },
]);

export function initEditor() {
  const ta = document.getElementById('editor');
  const host = document.createElement('div');
  host.id = 'cm-host';
  ta.after(host);

  const liveC = new Compartment(), editableC = new Compartment();
  let isLive = true;
  let syncing = false;

  const extensions = () => [
    history(),
    drawSelection(),
    dropCursor(),
    EditorView.lineWrapping,
    markdown({ base: markdownLanguage, addKeymap: false }),
    syntaxHighlighting(mdHighlight),
    highlightSelectionMatches(),
    placeholder(ta.getAttribute('placeholder') || ''),
    keymap.of([...searchKeymap, ...historyKeymap, ...defaultKeymap]),
    liveC.of(isLive ? livePreview : []),
    editableC.of(EditorView.editable.of(!native.disabled.get.call(ta))),
    EditorView.updateListener.of(onUpdate),
    EditorView.contentAttributes.of({ spellcheck: 'true', autocorrect: 'on', autocapitalize: 'sentences' }),
  ];

  const view = new EditorView({ parent: host, state: EditorState.create({ doc: native.value.get.call(ta), extensions: extensions() }) });
  host.classList.toggle('cm-live', isLive);

  // ----- CodeMirror → textarea -----
  function onUpdate(u) {
    if (syncing || u.transactions.some(t => t.annotation(External))) return;
    if (u.docChanged) {
      native.value.set.call(ta, u.state.doc.toString());
      const sel = u.state.selection.main;
      native.setSelectionRange.call(ta, sel.from, sel.to);
      // Describe the edit like a native input event (the "/" menu uses inputType + data)
      let inputType = 'insertText', data = null;
      const tr = u.transactions.find(t => t.docChanged);
      if (tr) {
        const parts = [];
        tr.changes.iterChanges((fa, ta2, fb, tb, ins) => parts.push([fa, ta2, ins.toString()]));
        if (tr.isUserEvent('delete')) inputType = 'deleteContentBackward';
        else if (tr.isUserEvent('input.paste')) inputType = 'insertFromPaste';
        else if (parts.length === 1 && parts[0][2].length === 1) data = parts[0][2];
        else inputType = 'insertReplacementText';
      }
      ta.dispatchEvent(new InputEvent('input', { inputType, data }));
    } else if (u.selectionSet) {
      const sel = u.state.selection.main;
      native.setSelectionRange.call(ta, sel.from, sel.to);
    }
  }

  // ----- textarea → CodeMirror -----
  function pushToCM() {
    const text = native.value.get.call(ta);
    const cur = view.state.doc.toString();
    const s = Math.min(native.selStart.get.call(ta), text.length), e = Math.min(native.selEnd.get.call(ta), text.length);
    const spec = { selection: { anchor: s, head: e }, annotations: External.of(true), scrollIntoView: view.hasFocus };
    if (text !== cur) {
      let a = 0;
      while (a < cur.length && a < text.length && cur[a] === text[a]) a++;
      let b = 0;
      while (b < cur.length - a && b < text.length - a && cur[cur.length - 1 - b] === text[text.length - 1 - b]) b++;
      spec.changes = { from: a, to: cur.length - b, insert: text.slice(a, text.length - b) };
    }
    syncing = true;
    try { view.dispatch(spec); } finally { syncing = false; }
  }

  Object.defineProperty(ta, 'value', {
    configurable: true,
    get() { return native.value.get.call(ta); },
    set(v) { native.value.set.call(ta, v); pushToCM(); },
  });
  for (const [prop, d] of [['selectionStart', native.selStart], ['selectionEnd', native.selEnd]]) {
    Object.defineProperty(ta, prop, { configurable: true, get() { return d.get.call(ta); }, set(v) { d.set.call(ta, v); pushToCM(); } });
  }
  Object.defineProperty(ta, 'disabled', {
    configurable: true,
    get() { return native.disabled.get.call(ta); },
    set(v) { native.disabled.set.call(ta, v); view.dispatch({ effects: editableC.reconfigure(EditorView.editable.of(!v)) }); host.classList.toggle('cm-disabled', !!v); },
  });
  ta.setRangeText = function (...args) { native.setRangeText.apply(ta, args); pushToCM(); };
  ta.setSelectionRange = function (...args) { native.setSelectionRange.apply(ta, args); pushToCM(); };
  ta.focus = function () { if (host.offsetParent !== null) view.focus(); else native.focus.call(ta); };

  // Helpers for features that need real geometry/scrolling
  ta.__view = view;
  ta.__caretCoords = () => {
    const c = view.coordsAtPos(view.state.selection.main.head);
    return c ? { x: c.left, y: c.bottom } : null;
  };
  ta.__scrollToLine = n => {
    const line = view.state.doc.line(Math.min(view.state.doc.lines, n + 1));
    view.dispatch({ selection: { anchor: line.from }, effects: EditorView.scrollIntoView(line.from, { y: 'start', yMargin: 40 }) });
    view.focus();
  };
  ta.__resetHistory = () => {
    const sel = view.state.selection;
    view.setState(EditorState.create({ doc: view.state.doc, selection: sel, extensions: extensions() }));
  };
  ta.__setLive = on => {
    isLive = on;
    host.classList.toggle('cm-live', on);
    view.dispatch({ effects: liveC.reconfigure(on ? livePreview : []) });
  };

  // ----- Forward events so existing textarea listeners keep working -----
  view.contentDOM.addEventListener('keydown', e => {
    const fwd = new KeyboardEvent('keydown', { key: e.key, code: e.code, ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: e.shiftKey, altKey: e.altKey, repeat: e.repeat, bubbles: false, cancelable: true });
    ta.dispatchEvent(fwd);
    if (fwd.defaultPrevented) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);
  view.contentDOM.addEventListener('focusout', () => ta.dispatchEvent(new Event('blur')));
  view.scrollDOM.addEventListener('scroll', () => ta.dispatchEvent(new Event('scroll')));
  // Files pasted or dropped → attachments
  const files = dt => [...(dt?.files || [])];
  view.dom.addEventListener('paste', e => {
    const f = files(e.clipboardData);
    if (f.length) { e.preventDefault(); e.stopPropagation(); ta.dispatchEvent(new CustomEvent('vn-files', { detail: f })); }
  }, true);
  view.dom.addEventListener('dragover', e => { if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); host.classList.add('dropping'); } }, true);
  view.dom.addEventListener('dragleave', () => host.classList.remove('dropping'));
  view.dom.addEventListener('drop', e => {
    host.classList.remove('dropping');
    const f = files(e.dataTransfer);
    if (f.length) {
      e.preventDefault(); e.stopPropagation();
      const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
      if (pos != null) view.dispatch({ selection: { anchor: pos } });
      ta.dispatchEvent(new CustomEvent('vn-files', { detail: f }));
    }
  }, true);

  // Test/automation hook: set the note text as if typed.
  window.__vnSetEditor = text => { ta.value = text; ta.dispatchEvent(new InputEvent('input', { inputType: 'insertReplacementText' })); };

  return { view, ta, host };
}

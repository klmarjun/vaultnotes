// TryHackMe-style Questions & Answers: insert dialog, Q&A panel with progress, quiz mode, copy answers.
// Stored as Obsidian-compatible callouts:  > [!qa] Task 2 · Q1 / > **Q:** … / > **A:** … / > **Why:** …
import { parseQA } from './markdown.js';
import { form, toast, esc } from './ui.js';
import { db } from './db.js';

export function initQA(app) {
  const ed = document.getElementById('editor');
  const $ = s => document.querySelector(s);
  let lastTask = '';

  // ---------- Insert ----------
  const quoteLines = (label, text) => {
    const ls = text.replace(/\r/g, '').split('\n');
    return [`> **${label}:** ${ls[0]}`, ...ls.slice(1).map(l => `> ${l}`)];
  };

  function blockText({ task, num, question, answer, why, hint }) {
    const title = [task.trim(), num ? `Q${num}` : ''].filter(Boolean).join(' · ');
    const lines = [`> [!qa] ${title}`, ...quoteLines('Q', question.trim() || '…'), ...quoteLines('A', answer.trim())];
    if (why.trim()) lines.push(...quoteLines('Why', why.trim()));
    if (hint.trim()) lines.push(...quoteLines('Hint', hint.trim()));
    return lines.join('\n');
  }

  function insertAtCursor(text) {
    const { selectionStart: s, selectionEnd: e, value } = ed;
    const before = value.slice(0, s), after = value.slice(e);
    // Callouts need a blank line around them
    const pre = !before ? '' : before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
    const post = !after ? '\n' : after.startsWith('\n\n') ? '' : after.startsWith('\n') ? '\n' : '\n\n';
    ed.setRangeText(`${pre}${text}${post}`, s, e, 'end');
    ed.focus();
    ed.dispatchEvent(new Event('input'));
  }

  // Keep questions together: fill an empty placeholder, else add after the last question, else at the cursor.
  function placeBlock(text) {
    const items = parseQA(ed.value);
    if (!items.length) return insertAtCursor(text);
    const lines = ed.value.split('\n');
    const offsetOf = n => lines.slice(0, n).reduce((a, l) => a + l.length + 1, 0);
    const empty = items.find(i => !i.q.replace(/…/g, '').trim() && !i.a.trim());
    if (empty) {
      const s = offsetOf(empty.line), e = offsetOf(empty.endLine) + lines[empty.endLine].length;
      ed.setSelectionRange(s, e);
      ed.setRangeText(text, s, e, 'end');
      ed.dispatchEvent(new Event('input'));
      return;
    }
    const last = items[items.length - 1];
    const pos = offsetOf(last.endLine) + lines[last.endLine].length;
    ed.setSelectionRange(pos, pos);
    insertAtCursor(text);
  }

  async function insert(prefill = {}) {
    if (!app.state.current) return toast('Open a note first (tip: use the THM Room template).');
    const restoreSel = [ed.selectionStart, ed.selectionEnd];
    const existing = parseQA(ed.value);
    const guessTask = prefill.task ?? (lastTask || (existing.length ? (existing[existing.length - 1].title.split('·')[0] || '').trim() : ''));
    const r = await form({
      title: '❓ Add question & answer',
      message: 'Added under your other questions in this note. Only the question is required — you can fill in the answer later.',
      okText: 'Add',
      fields: [
        { name: 'task', label: 'Task / section (optional)', value: guessTask, placeholder: 'e.g. Task 3 — Enumeration' },
        { name: 'num', type: 'number', label: 'Question number', value: existing.filter(i => i.q.replace(/…/g, '').trim() || i.a.trim()).length + 1 },
        { name: 'question', type: 'textarea', rows: 2, label: 'Question', value: prefill.question || '', placeholder: 'e.g. How many ports are open?' },
        { name: 'answer', label: 'Answer', value: prefill.answer || '', placeholder: 'e.g. 3   (or THM{flag_here})' },
        { name: 'why', type: 'textarea', rows: 3, label: 'Why / how I found it (optional)', placeholder: 'e.g. nmap -sV 10.10.x.x showed 22, 80 and 3306 open' },
        { name: 'hint', label: 'Hint (optional)', placeholder: 'THM hint or your own reminder' },
        { name: 'another', type: 'checkbox', label: 'Add another question after this', value: !!prefill.another },
      ],
    });
    ed.focus(); ed.setSelectionRange(...restoreSel);
    if (!r) return;
    if (!r.question.trim() && !r.answer.trim()) return toast('Nothing to add — type a question.');
    lastTask = r.task.trim();
    placeBlock(blockText(r));
    renderPanel();
    if (r.another) setTimeout(() => insert({ task: r.task, another: true }), 50);
  }

  // ---------- Quiz mode (hide answers for revision) ----------
  let quiz = false;
  db.getMeta('qaQuiz', false).then(v => { quiz = v; applyQuiz(); });
  function applyQuiz() {
    document.body.classList.toggle('qa-quiz', quiz);
    const b = $('#qa-quiz-btn');
    if (b) { b.textContent = quiz ? '👁 Show answers' : '🙈 Quiz mode'; b.classList.toggle('active', quiz); }
  }
  async function toggleQuiz() {
    quiz = !quiz; await db.setMeta('qaQuiz', quiz); applyQuiz();
    document.querySelectorAll('.qa-revealed').forEach(x => x.classList.remove('qa-revealed'));
    toast(quiz ? '🙈 Answers hidden — click an answer to reveal it' : '👁 Answers visible');
  }

  // ---------- Panel ----------
  const panelEl = $('#panel-qa');
  function renderPanel() {
    const items = app.state.current ? parseQA(ed.value) : [];
    const done = items.filter(i => i.a).length;
    const count = $('#tab-qa-count');
    if (count) count.textContent = items.length ? ` (${done}/${items.length})` : '';
    if (!panelEl || panelEl.classList.contains('hidden')) return;
    const pct = items.length ? Math.round((done / items.length) * 100) : 0;
    panelEl.innerHTML = `
      <div class="qa-panel-top">
        <b>${items.length ? `${done}/${items.length} answered` : 'No questions yet'}</b>
        ${items.length ? `<div class="bar qa-bar"><i style="width:${pct}%"></i></div>` : ''}
        <span class="spacer"></span>
        <button class="qa-add">＋ Add question</button>
        <button id="qa-quiz-btn">🙈 Quiz mode</button>
        ${items.length ? '<button class="qa-copyall" title="Copy all questions and answers">📋 Copy all</button>' : ''}
      </div>
      <ol class="qa-list">${items.map((it, k) => `<li class="${it.a ? 'done' : 'todo'}" data-line="${it.line}">
        <span class="qa-li-q">${esc(it.title ? `${it.title}: ` : '')}${esc((it.q || '…').split('\n')[0].slice(0, 140))}</span>
        <span class="qa-li-a">${it.a ? `<code class="qa-ans" data-copy="${esc(it.a.replace(/`/g, ''))}" title="Click to copy">${esc(it.a.replace(/`/g, ''))}</code>` : '<i>not answered</i>'}</span>
      </li>`).join('')}</ol>`;
    applyQuiz();
  }
  panelEl?.addEventListener('click', async e => {
    if (e.target.closest('.qa-add')) return insert();
    if (e.target.closest('#qa-quiz-btn')) return toggleQuiz();
    if (e.target.closest('.qa-copyall')) {
      const items = parseQA(ed.value);
      const text = items.map((it, k) => `${k + 1}. ${it.title ? `[${it.title}] ` : ''}${it.q}\n   Answer: ${it.a.replace(/`/g, '') || '—'}${it.why ? `\n   Why: ${it.why.replace(/\n/g, ' ')}` : ''}`).join('\n\n');
      await navigator.clipboard.writeText(text); return toast('All Q&A copied');
    }
    const ans = e.target.closest('.qa-ans');
    if (ans) {
      if (quiz && !ans.classList.contains('qa-revealed')) { ans.classList.add('qa-revealed'); return; }
      await navigator.clipboard.writeText(ans.dataset.copy); return toast(`Copied “${esc(ans.dataset.copy)}”`);
    }
    const li = e.target.closest('li[data-line]');
    if (li) {
      const line = Number(li.dataset.line);
      if (document.getElementById('workspace').classList.contains('mode-preview')) {
        document.querySelectorAll('#preview .qa-card')[[...panelEl.querySelectorAll('li[data-line]')].indexOf(li)]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } else ed.__scrollToLine?.(line);
    }
  });

  // Reading view: copy / reveal answers
  document.getElementById('preview').addEventListener('click', async e => {
    const btn = e.target.closest('.qa-copy');
    const ansEl = e.target.closest('.qa-answer');
    if (ansEl && quiz && !ansEl.closest('.qa-card').classList.contains('qa-revealed')) { ansEl.closest('.qa-card').classList.add('qa-revealed'); return; }
    if (btn) {
      const a = btn.parentElement.querySelector('.qa-answer');
      await navigator.clipboard.writeText(a.dataset.copy);
      btn.textContent = 'Copied ✓'; setTimeout(() => { btn.textContent = 'Copy'; }, 1500);
    }
  });

  let t;
  ed.addEventListener('input', () => { clearTimeout(t); t = setTimeout(renderPanel, 300); });

  return { insert, renderPanel, toggleQuiz };
}

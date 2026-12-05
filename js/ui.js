// In-app dialogs & toasts (replace browser prompt/confirm/alert).

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function modal(html, { wide = false } = {}) {
  const d = document.createElement('dialog');
  d.className = `ui-modal${wide ? ' wide' : ''}`;
  d.innerHTML = html;
  document.body.append(d);
  d.addEventListener('close', () => setTimeout(() => d.remove(), 50));
  d.addEventListener('click', e => { if (e.target === d) d.close('cancel'); });
  d.showModal();
  return d;
}

// Generic form dialog. fields: [{ name, label, type, value, placeholder, options:[[value,label]], required, rows }]
export function form({ title, message = '', fields = [], okText = 'OK', cancelText = 'Cancel', danger = false }) {
  return new Promise(resolve => {
    const inputs = fields.map(f => {
      const id = `f_${f.name}`;
      const common = `name="${esc(f.name)}" id="${id}" ${f.required ? 'required' : ''} placeholder="${esc(f.placeholder || '')}"`;
      let input;
      if (f.type === 'select') {
        input = `<select ${common}>${f.options.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(f.value ?? '') ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
      } else if (f.type === 'textarea') {
        input = `<textarea ${common} rows="${f.rows || 4}">${esc(f.value || '')}</textarea>`;
      } else if (f.type === 'checkbox') {
        return `<label class="row"><input type="checkbox" ${common} ${f.value ? 'checked' : ''}/> ${esc(f.label)}</label>`;
      } else {
        input = `<input type="${f.type || 'text'}" ${common} value="${esc(f.value ?? '')}" ${f.list ? `list="${id}_list"` : ''}/>`
          + (f.list ? `<datalist id="${id}_list">${f.list.map(v => `<option value="${esc(v)}">`).join('')}</datalist>` : '');
      }
      return `<label>${esc(f.label || '')}${input}</label>`;
    }).join('');
    const d = modal(`<form method="dialog" class="ui-form">
      <h3>${esc(title)}</h3>
      ${message ? `<p class="ui-msg">${message}</p>` : ''}
      ${inputs}
      <div class="dialog-actions"><span class="spacer"></span>
        ${cancelText ? `<button type="button" class="ui-cancel">${esc(cancelText)}</button>` : ''}
        <button value="ok" class="${danger ? 'danger-solid' : 'primary'}">${esc(okText)}</button>
      </div></form>`);
    const f = d.querySelector('form');
    const first = f.querySelector('input:not([type=checkbox]),select,textarea');
    if (first) { first.focus(); first.select?.(); } else f.querySelector('button.primary,button.danger-solid')?.focus();
    d.addEventListener('close', () => {
      if (d.returnValue !== 'ok') return resolve(null);
      const out = {};
      for (const fl of fields) {
        const elx = f.elements[fl.name];
        out[fl.name] = fl.type === 'checkbox' ? elx.checked : elx.value;
      }
      resolve(out);
    });
  });
}

export async function ask(title, { label = '', value = '', placeholder = '', okText = 'OK', message = '' } = {}) {
  const r = await form({ title, message, okText, fields: [{ name: 'v', label, value, placeholder }] });
  return r ? r.v.trim() || null : null;
}

export async function confirmBox(title, message = '', { okText = 'OK', danger = false } = {}) {
  return (await form({ title, message: esc(message), okText, danger })) !== null;
}

export async function alertBox(title, message = '') {
  await form({ title, message: esc(message), okText: 'OK', cancelText: '' });
}

// Picker with filter: items [{ value, label, hint }]
export function pick(title, items, { placeholder = 'Type to filter…' } = {}) {
  return new Promise(resolve => {
    const d = modal(`<div class="ui-pick"><h3>${esc(title)}</h3>
      <input placeholder="${esc(placeholder)}" /><ul></ul></div>`);
    const input = d.querySelector('input'), ul = d.querySelector('ul');
    let sel = 0, shown = [];
    const draw = () => {
      const q = input.value.toLowerCase();
      shown = items.filter(i => i.label.toLowerCase().includes(q));
      sel = Math.min(sel, Math.max(0, shown.length - 1));
      ul.innerHTML = shown.map((i, k) => `<li class="${k === sel ? 'sel' : ''}" data-k="${k}">${esc(i.label)}${i.hint ? `<small>${esc(i.hint)}</small>` : ''}</li>`).join('') || '<li class="hint">Nothing found</li>';
    };
    let result = null;
    const done = v => { result = v; d.close(); };
    input.addEventListener('input', () => { sel = 0; draw(); });
    input.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(shown.length - 1, sel + 1); draw(); }
      if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); draw(); }
      if (e.key === 'Enter') { e.preventDefault(); if (shown[sel]) done(shown[sel].value); }
    });
    ul.addEventListener('click', e => { const li = e.target.closest('li[data-k]'); if (li) done(shown[+li.dataset.k].value); });
    d.addEventListener('close', () => resolve(result));
    draw(); input.focus();
  });
}

// Custom-content modal; returns the dialog element.
export function panel(title, bodyHtml, { wide = true } = {}) {
  return modal(`<div class="ui-panel"><div class="ui-panel-head"><h3>${esc(title)}</h3><button class="ui-x" value="x">✕</button></div><div class="ui-panel-body">${bodyHtml}</div></div>`, { wide });
}
// Close buttons / cancel buttons (type=button so Enter submits the primary action instead).
document.addEventListener('click', e => { if (e.target.matches('.ui-x, .ui-cancel')) e.target.closest('dialog')?.close('cancel'); });

// Toasts: toast('Saved'), toast('Reminder', { actions: [['Done', fn]], timeout: 0 })
export function toast(message, { actions = [], timeout = 3500, kind = '' } = {}) {
  let host = document.getElementById('toasts');
  if (!host) { host = document.createElement('div'); host.id = 'toasts'; document.body.append(host); }
  const t = document.createElement('div');
  t.className = `toast ${kind}`;
  t.innerHTML = `<div class="toast-msg">${message}</div>`;
  const row = document.createElement('div');
  row.className = 'toast-actions';
  const close = () => { t.classList.add('out'); setTimeout(() => t.remove(), 200); };
  for (const [label, fn] of actions) {
    const b = document.createElement('button');
    b.textContent = label;
    b.onclick = () => { close(); fn?.(); };
    row.append(b);
  }
  const x = document.createElement('button'); x.textContent = '✕'; x.className = 'toast-x'; x.onclick = close;
  row.append(x);
  t.append(row);
  host.append(t);
  // Keep the stack short: drop the oldest auto-closing toasts (reminders stay).
  const auto = [...host.children].filter(x => !x.classList.contains('reminder') && !x.classList.contains('out'));
  auto.slice(0, Math.max(0, auto.length - 3)).forEach(x => x.remove());
  if (timeout) setTimeout(close, timeout);
  return close;
}

export { esc };

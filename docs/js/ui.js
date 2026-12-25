// Shared bits of interface: icons, toasts, dialogs, handing a file to iPadOS.
const svg = (body) => `<svg viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`;
export const icons = {
  back: svg('<path d="M14.5 5.5 8 12l6.5 6.5"/>'),
  pen: svg('<path d="M4.5 19.5 6 14.6 15.9 4.7a1.8 1.8 0 0 1 2.6 0l.8.8a1.8 1.8 0 0 1 0 2.6L9.4 18z"/><path d="m14.2 6.4 3.4 3.4"/>'),
  hl: svg('<path d="m9 14.5-1.5-1.5 7.8-8.2a1.6 1.6 0 0 1 2.3 0l1.6 1.6a1.6 1.6 0 0 1 0 2.3L11 16.5z"/><path d="M7.5 13 6 17l1 1 4-1.5M4 21h16"/>'),
  erase: svg('<path d="m8.5 19-4-4a1.7 1.7 0 0 1 0-2.4l8-8a1.7 1.7 0 0 1 2.4 0l4.6 4.6a1.7 1.7 0 0 1 0 2.4L12.5 19zM8.5 8.7l7 7M8 19h12"/>'),
  note: svg('<ellipse cx="7.2" cy="17.4" rx="3.3" ry="2.5" transform="rotate(-20 7.2 17.4)"/><path d="M10.4 16.4V4.5"/><path d="m14.2 13 3-8 3 8m-5.1-2.4h4.2"/>'),
  undo: svg('<path d="M8.5 5 4.5 9l4 4"/><path d="M5 9h9a5 5 0 0 1 0 10h-3"/>'),
  redo: svg('<path d="m15.5 5 4 4-4 4"/><path d="M19 9h-9a5 5 0 0 0 0 10h3"/>'),
  view: svg('<path d="M12 6.5C10 5 7.3 4.5 4 4.7v13.2c3.3-.2 6 .3 8 1.8 2-1.5 4.7-2 8-1.8V4.7c-3.3-.2-6 .3-8 1.8zM12 6.5v13"/>'),
  share: svg('<path d="M12 14.5V3.5M8.2 7 12 3.3 15.8 7"/><path d="M7.5 10.5H6A1.5 1.5 0 0 0 4.5 12v7A1.5 1.5 0 0 0 6 20.5h12a1.5 1.5 0 0 0 1.5-1.5v-7a1.5 1.5 0 0 0-1.5-1.5h-1.5"/>'),
  more: svg('<g fill="currentColor" stroke="none"><circle cx="5.5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="18.5" cy="12" r="1.6"/></g>'),
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  search: svg('<circle cx="10.8" cy="10.8" r="6"/><path d="m15.3 15.3 4.7 4.7"/>'),
  folder: svg('<path d="M3.5 7A1.5 1.5 0 0 1 5 5.5h4.2l2 2.3H19a1.5 1.5 0 0 1 1.5 1.5V17a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 17z"/>'),
  all: svg('<rect x="4" y="4" width="7" height="7" rx="1.3"/><rect x="13" y="4" width="7" height="7" rx="1.3"/><rect x="4" y="13" width="7" height="7" rx="1.3"/><rect x="13" y="13" width="7" height="7" rx="1.3"/>'),
  check: svg('<path d="m5.5 12.5 4.2 4.2 8.8-9.4"/>'),
  trash: svg('<path d="M5 7h14M9.5 7V4.8h5V7M7 7l.8 12.5h8.4L17 7M10.3 10.5v5.5M13.7 10.5v5.5"/>'),
};
document.querySelectorAll('[data-icon]').forEach((el) => el.insertAdjacentHTML('afterbegin', icons[el.dataset.icon]));

export function h(tag, props = {}, ...kids) {
  const el = Object.assign(document.createElement(tag), props);
  for (const [k, v] of Object.entries(props.attrs ?? {})) el.setAttribute(k, v);
  el.append(...kids.filter((k) => k != null));
  return el;
}

let toastTimer;
export function toast(text, { bad = false, action, onAction, stay = false } = {}) {
  const box = document.getElementById('toast');
  clearTimeout(toastTimer);
  box.className = bad ? 'bad' : '';
  box.replaceChildren(h('span', { textContent: text }));
  if (action) box.append(h('button', { textContent: action, onclick: () => { hideToast(); onAction(); } }));
  box.hidden = false;
  if (!stay) toastTimer = setTimeout(hideToast, bad ? 7000 : 3500);
}
export function hideToast() { document.getElementById('toast').hidden = true; }

// Opens a dialog and resolves with whatever the pressed button returns.
// buttons: [{ label, kind, value }] where value may be a function.
export function dialog({ title, body, buttons, className = '' }) {
  return new Promise((ok) => {
    let result = null;
    const d = h('dialog', { className });
    const form = h('form', { method: 'dialog' }, h('h2', { textContent: title }));
    if (body) form.append(typeof body === 'string' ? h('p', { textContent: body }) : body);
    const row = h('div', { className: 'buttons' });
    for (const b of buttons) {
      row.append(h('button', {
        type: b.kind === 'main' || b.kind === 'danger' ? 'submit' : 'button', className: b.kind ?? '', textContent: b.label,
        onclick: (e) => {
          e.preventDefault();
          result = typeof b.value === 'function' ? b.value() : b.value;
          if (result !== undefined) d.close();
        },
      }));
    }
    form.append(row);
    d.append(form);
    d.addEventListener('click', (e) => { if (e.target === d) { result = null; d.close(); } });
    d.addEventListener('close', () => { d.remove(); ok(result); });
    document.body.append(d);
    d.showModal();
    const field = d.querySelector('input');
    if (field) { field.focus(); field.select?.(); }
  });
}

export const confirmBox = (title, body, label) => dialog({
  title, body, buttons: [{ label: 'Cancel', value: false }, { label, kind: 'danger', value: true }],
});

export function askText(title, value, label, placeholder = '') {
  const input = h('input', { type: 'text', value, placeholder, autocomplete: 'off', enterKeyHint: 'done', maxLength: 120, attrs: { 'aria-label': title } });
  return dialog({
    title, body: input,
    buttons: [{ label: 'Cancel', value: null }, { label, kind: 'main', value: () => input.value.trim() || undefined }],
  });
}

// A small menu anchored to a button. items: [{ label, icon, danger, run }]
export function menu(anchor, items) {
  document.querySelector('.menu')?.remove();
  const box = h('div', { className: 'menu', attrs: { role: 'menu' } });
  const close = () => { box.remove(); removeEventListener('pointerdown', away, true); removeEventListener('keydown', esc, true); };
  const away = (e) => { if (!box.contains(e.target)) close(); };
  const esc = (e) => { if (e.key === 'Escape') { close(); anchor.focus(); } };
  for (const it of items) {
    if (!it) { box.append(h('hr')); continue; }
    const b = h('button', { className: it.danger ? 'danger' : '', attrs: { role: 'menuitem' }, onclick: () => { close(); it.run(); } });
    b.innerHTML = it.icon ? icons[it.icon] : '';
    b.append(h('span', { textContent: it.label }));
    if (it.note) b.append(h('small', { textContent: it.note }));
    box.append(b);
  }
  document.body.append(box);
  const a = anchor.getBoundingClientRect(), m = box.getBoundingClientRect();
  box.style.left = Math.max(12, Math.min(innerWidth - m.width - 12, a.right - m.width)) + 'px';
  box.style.top = (a.bottom + 6 + m.height > innerHeight - 12 ? Math.max(12, a.top - m.height - 6) : a.bottom + 6) + 'px';
  addEventListener('pointerdown', away, true);
  addEventListener('keydown', esc, true);
}

// iPadOS only allows sharing straight after a tap, and building a file can take
// longer than that. So build first, then offer a button.
export async function handOver(title, build) {
  const status = h('p', { textContent: 'Preparing the file…', attrs: { role: 'status' } });
  const go = h('button', { type: 'button', className: 'main', textContent: 'Save or share', disabled: true });
  const cancel = h('button', { type: 'button', textContent: 'Close' });
  const d = h('dialog', {}, h('form', { method: 'dialog' }, h('h2', { textContent: title }), status, h('div', { className: 'buttons' }, cancel, go)));
  document.body.append(d);
  d.addEventListener('close', () => d.remove());
  cancel.onclick = () => d.close();
  d.showModal();
  try {
    const file = await build((text) => { status.textContent = text; });
    if (!file) return void d.close();
    status.textContent = `${file.name} is ready (${size(file.size)}). ${file.note ?? ''}`;
    go.disabled = false;
    go.onclick = async () => {
      if (navigator.canShare?.({ files: [file] })) {
        try { await navigator.share({ files: [file] }); d.close(); } catch (err) {
          if (err.name !== 'AbortError') status.textContent = 'Sharing did not work. Tap Save or share to try again.';
        }
      } else {
        const a = h('a', { href: URL.createObjectURL(file), download: file.name });
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 60000);
        d.close();
      }
    };
  } catch (err) {
    console.error(err);
    status.textContent = `The file could not be made. ${err.message ?? ''}`;
  }
}

export const size = (b) => (b < 1e6 ? `${Math.max(1, Math.round(b / 1e3))} KB` : `${(b / 1e6).toFixed(b < 1e7 ? 1 : 0)} MB`);
export const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;

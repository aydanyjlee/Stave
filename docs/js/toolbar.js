// Buttons around the page: tools, colours, page view, and the letter picker.
import { settings, save } from './settings.js';
import { PEN_COLORS, HL_COLORS, PEN_WIDTHS, HL_WIDTHS } from './ink.js';
import { h, icons, toast } from './ui.js';

const $ = (id) => document.getElementById(id);
const COLOR_NAMES = {
  '#1b1b1f': 'Black', '#1f5fe0': 'Blue', '#d92b2b': 'Red', '#13834a': 'Green', '#8a3fd1': 'Purple',
  '#ffe45c': 'Yellow', '#b9f09c': 'Light green', '#ffc2dc': 'Pink', '#b4e0ff': 'Light blue', '#ffd09c': 'Orange',
};

export function initToolbar(reader) {
  let editing = null;

  const segments = (label, options, value, pick) => h('div', { className: 'segments', attrs: { role: 'group', 'aria-label': label } },
    ...options.map(([v, text]) => h('button', { textContent: text, attrs: { 'aria-pressed': v === value }, onclick: () => { pick(v); save(); draw(); } })));

  function options() {
    const t = settings.tool;
    if (t === 'erase') {
      return [h('button', { className: 'text', textContent: 'Clear this page', onclick: () => { reader.clearPages(); toast('Page cleared', { action: 'Undo', onAction: () => reader.undo() }); } })];
    }
    const state = settings[t], out = [];
    const swatches = h('div', { className: 'swatches', attrs: { role: 'group', 'aria-label': 'Color' } });
    for (const c of t === 'hl' ? HL_COLORS : PEN_COLORS) {
      const b = h('button', { className: 'swatch', attrs: { 'aria-label': COLOR_NAMES[c], 'aria-pressed': c === state.color }, onclick: () => { state.color = c; save(); draw(); } });
      b.style.setProperty('--c', c);
      swatches.append(b);
    }
    out.push(swatches);
    if (t === 'note') {
      out.push(segments('Letter size', [[0.82, 'S'], [1, 'M'], [1.3, 'L']], state.size, (v) => { state.size = v; }));
      out.push(segments('Clef', [['auto', 'Auto'], ['treble', 'Treble'], ['bass', 'Bass']], state.clef, (v) => { state.clef = v; }));
    } else {
      const widths = h('div', { className: 'swatches', attrs: { role: 'group', 'aria-label': 'Thickness' } });
      (t === 'hl' ? HL_WIDTHS : PEN_WIDTHS).forEach((w, i) => {
        const b = h('button', { className: 'width', attrs: { 'aria-label': ['Thin', 'Medium', 'Thick'][i], 'aria-pressed': w === state.width }, onclick: () => { state.width = w; save(); draw(); } }, h('i'));
        b.style.setProperty('--w', (t === 'hl' ? [7, 11, 16] : [2, 4, 7])[i] + 'px');
        b.style.setProperty('--c', state.color);
        widths.append(b);
      });
      out.push(widths);
    }
    return out;
  }

  function draw() {
    const t = settings.tool;
    for (const b of $('tools').children) b.setAttribute('aria-pressed', b.dataset.tool === t);
    $('options').replaceChildren(...options());
    $('chip').innerHTML = icons[t];
    $('chip').style.setProperty('--c', t === 'erase' ? 'transparent' : settings[t].color);
    $('reader').classList.toggle('bare', !settings.chrome);
    $('two-up').checked = settings.twoUp;
    $('half-turns').checked = settings.halfTurns;
    reader.refit();
  }

  // While the toolbars show, the page fits between them so no music is covered.
  reader.insets = () => {
    if (!settings.chrome) return { top: 0, bottom: 0 };
    const all = $('reader').getBoundingClientRect();
    return { top: $('topbar').getBoundingClientRect().bottom - all.top + 6, bottom: all.bottom - $('dock').getBoundingClientRect().top + 6 };
  };

  function status() {
    if (!reader.doc) return;
    const first = reader.page + 1, last = Math.min(reader.count, reader.page + reader.perView);
    const next = reader.half ? '½' : '';
    $('page-count').textContent = `${last > first ? `${first}–${last}` : first}${next} / ${reader.count}`;
    $('undo').disabled = !reader.undoStack.length;
    $('redo').disabled = !reader.redoStack.length;
    $('fit').hidden = reader.z === 1;
    $('jump-row').hidden = reader.count < 2;
    $('jump').max = reader.count;
    $('jump').value = first;
    $('jump-out').textContent = first;
  }

  const showChrome = (on) => { settings.chrome = on; save(); closePanels(); draw(); };
  function closePanels() { $('view-panel').hidden = $('letters').hidden = true; editing = null; }

  $('tools').onclick = (e) => {
    const b = e.target.closest('[data-tool]');
    if (!b) return;
    settings.tool = b.dataset.tool;
    save(); closePanels(); draw();
    if (settings.tool === 'note') {
      reader.warmAnalysis();
      if (!settings.noteHintSeen) {
        settings.noteHintSeen = true; save();
        toast('Tap a note with the Pencil to name it. Tap a letter to change it, or drag it to move it.');
      }
    }
  };
  $('undo').onclick = () => { closePanels(); reader.undo(); };
  $('redo').onclick = () => { closePanels(); reader.redo(); };
  $('fit').onclick = () => reader.resetZoom();
  $('chip').onclick = () => showChrome(true);
  $('view-options').onclick = () => { const open = $('view-panel').hidden; closePanels(); $('view-panel').hidden = !open; };
  $('two-up').onchange = (e) => { settings.twoUp = e.target.checked; save(); reader.relayout(); status(); };
  $('half-turns').onchange = (e) => { settings.halfTurns = e.target.checked; save(); reader.relayout(); status(); };
  $('jump').oninput = (e) => { $('jump-out').textContent = e.target.value; };
  $('jump').onchange = (e) => reader.goTo(e.target.value - 1);

  // Letter picker: opens beside a label that was tapped or that needs checking.
  function drawLetters() {
    const { page, label } = editing;
    const set = (next) => {
      const edited = reader.updateLabel(page, label.id, next);
      if (!edited) return closePanels();
      editing.label = edited;
      return true;
    };
    const letters = [...'CDEFGAB'].map((l) => h('button', { textContent: l, attrs: { 'aria-pressed': l === label.l }, onclick: () => { set({ l }); closePanels(); } }));
    const accidental = (a, text, name) => h('button', { textContent: text, attrs: { 'aria-label': name, 'aria-pressed': label.a === a }, onclick: () => { if (set({ a: label.a === a ? '' : a })) drawLetters(); } });
    const bin = h('button', { className: 'danger', attrs: { 'aria-label': 'Remove letter' }, onclick: () => { reader.updateLabel(page, label.id, null); closePanels(); } });
    bin.innerHTML = icons.trash;
    $('letters').replaceChildren(h('div', { className: 'row' }, ...letters), h('div', { className: 'row' }, accidental('b', '♭', 'Flat'), accidental('#', '♯', 'Sharp'), bin));
  }
  reader.addEventListener('label', (e) => {
    closePanels();
    editing = e.detail;
    drawLetters();
    const p = $('letters');
    p.hidden = false;
    const m = p.getBoundingClientRect(), { x, y, r } = e.detail;
    const above = y - r - 14 - m.height;
    p.style.left = Math.max(12, Math.min(innerWidth - m.width - 12, x - m.width / 2)) + 'px';
    p.style.top = (above > 60 ? above : y + r + 14) + 'px';
  });

  reader.addEventListener('press', closePanels);
  reader.addEventListener('toggle', () => showChrome(!settings.chrome));
  reader.addEventListener('change', status);
  draw();
  return { draw, status, closePanels };
}

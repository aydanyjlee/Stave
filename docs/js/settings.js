// Small preferences, kept in localStorage so they are ready synchronously.
import { PEN_COLORS, HL_COLORS, PEN_WIDTHS, HL_WIDTHS } from './ink.js';

const KEY = 'stave.settings';
const defaults = {
  tool: 'pen',
  pen: { color: PEN_COLORS[1], width: PEN_WIDTHS[1] },
  hl: { color: HL_COLORS[0], width: HL_WIDTHS[1] },
  note: { color: PEN_COLORS[2], size: 1, clef: 'auto' },
  twoUp: true, halfTurns: false, chrome: true, sort: 'recent',
};

let saved = {};
try { saved = JSON.parse(localStorage.getItem(KEY)) ?? {}; } catch { /* start fresh */ }

export const settings = {
  ...defaults, ...saved,
  pen: { ...defaults.pen, ...saved.pen }, hl: { ...defaults.hl, ...saved.hl }, note: { ...defaults.note, ...saved.note },
};
export function save() {
  try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch { /* not worth interrupting */ }
}

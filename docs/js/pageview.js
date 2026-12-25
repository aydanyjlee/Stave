// One page on screen: the rendered PDF, a highlighter layer that multiplies
// over it (so notes stay black), and an ink layer. All three fill the same box,
// so they can only ever move together.
import { drawItem, drawSegment } from './ink.js';
import { freeCanvas } from './pdf.js';

const MAX_AREA = 16e6; // iPad canvas limit is about 16.7 million pixels

export class PageView {
  constructor(index, ratio) {
    this.index = index;
    this.ratio = ratio; // height / width
    this.items = [];
    this.px = 0;
    this.el = document.createElement('div');
    this.el.className = 'page';
    this.el.dataset.page = index + 1;
    this.base = null;
    this.layers = { hl: null, ink: null };
  }

  setRatio(ratio) { this.ratio = ratio; }

  setBox(box) {
    this.box = box;
    const s = this.el.style;
    s.left = box.x + 'px'; s.top = box.y + 'px';
    s.width = box.w + 'px'; s.height = box.h + 'px';
  }

  // Clamp a wanted pixel width to what the device can hold.
  fitWidth(px) { return Math.round(Math.min(px, Math.sqrt(MAX_AREA / this.ratio))); }

  setBase(canvas) {
    freeCanvas(this.base);
    this.base?.remove();
    this.base = canvas;
    canvas.className = 'base';
    this.el.prepend(canvas);
    this.px = canvas.width;
    this.redraw();
  }

  // Layers are created only for pages that need them, to save memory.
  layer(name) {
    let c = this.layers[name];
    const w = this.px || Math.round(this.box.w * devicePixelRatio);
    const h = this.base?.height || Math.round(w * this.ratio);
    if (c && c.width === w) return c.getContext('2d');
    if (!c) {
      c = this.layers[name] = document.createElement('canvas');
      c.className = name;
      if (name === 'hl' && this.layers.ink) this.layers.ink.before(c);
      else this.el.append(c);
    }
    c.width = w; c.height = h;
    return c.getContext('2d');
  }

  setItems(items) { this.items = items; this.redraw(); }

  redraw() {
    for (const name of ['hl', 'ink']) {
      const list = this.items.filter((i) => (i.t === 'hl') === (name === 'hl'));
      const c = this.layers[name];
      if (!list.length) {
        if (c) { freeCanvas(c); c.remove(); this.layers[name] = null; }
        continue;
      }
      const ctx = this.layer(name);
      ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
      for (const item of list) drawItem(ctx, item, ctx.canvas.width);
    }
  }

  // Draws segments from..to of a stroke still being written.
  drawLive(item, from, to) {
    if (from >= to) return;
    const ctx = this.layer(item.t === 'hl' ? 'hl' : 'ink');
    for (let i = from; i < to; i++) drawSegment(ctx, item, i, ctx.canvas.width);
  }

  destroy() {
    this.cancel?.();
    freeCanvas(this.base); freeCanvas(this.layers.hl); freeCanvas(this.layers.ink);
    this.el.remove();
  }
}

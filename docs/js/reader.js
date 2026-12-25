// The reading screen: page layout and turns, finger gestures, Pencil input.
//
// Coordinates, outermost first:
//   stage  the visible area, in CSS pixels
//   zoom   pinch zoom: translate(tx, ty) scale(z)
//   track  views side by side, one stage width each; view v sits at v * W
//   page   ink units: x and y divided by the page's width
import * as db from './db.js';
import { openPdf, renderToCanvas, unitViewport, freeCanvas } from './pdf.js';
import { PageView } from './pageview.js';
import { newStroke, addPoint, pointCount, hits, uid } from './ink.js';
import { binarize, readNote, placeLabel } from './staff.js';
import { settings } from './settings.js';
import { toast } from './ui.js';

const TURN_MS = 260, HALF_MS = 240;
const EDGE = 0.25;            // outer quarter of the screen turns pages
const MAX_ZOOM = 4;
const PALM_MS = 450;          // ignore touches this soon after the Pencil lifts
const ANALYSIS_WIDTH = 1800;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export class Reader extends EventTarget {
  constructor(stage) {
    super();
    this.stage = stage;
    this.zoomEl = stage.querySelector('.zoom');
    this.track = stage.querySelector('.track');
    this.fold = stage.querySelector('.fold');
    this.views = new Map();
    this.touches = new Map();
    this.insets = () => ({ top: 0, bottom: 0 }); // space taken by visible toolbars
    this.bindInput();
    new ResizeObserver(() => this.doc && this.relayout()).observe(stage);
  }

  // ---------- opening and closing ----------

  async open(sheet) {
    const ticket = (this.ticket = Symbol());
    const [data, ink] = await Promise.all([db.getFile(sheet.id), db.getInk(sheet.id)]);
    if (!data) throw new Error('The PDF is missing from this iPad.');
    const doc = await openPdf(data);
    if (this.ticket !== ticket) return void doc.close();
    this.doc = doc;
    this.sheet = sheet;
    this.count = doc.numPages;
    this.ink = new Map(ink.map((r) => [r.page, r.items]));
    this.undoStack = []; this.redoStack = [];
    this.pages = new Array(this.count);
    this.ratios = new Array(this.count);
    this.analyses = new Map();
    this.half = false; this.z = 1; this.tx = this.ty = 0;
    const start = clamp(sheet.lastPage ?? 0, 0, this.count - 1);
    this.defaultRatio = (await this.loadPage(start), this.ratios[start]);
    if (this.ticket !== ticket) return;
    this.page = start;
    this.relayout();
    this.keepAwake();
    this.emit();
    // Learn the remaining page shapes quietly in the background.
    for (let i = 0; i < this.count && this.ticket === ticket; i++) {
      if (!this.ratios[i]) {
        await this.loadPage(i).catch(() => {});
        if (this.ticket === ticket && Math.abs(this.ratios[i] - this.defaultRatio) > 0.002 && this.views.has(i)) this.layout();
      }
    }
  }

  async loadPage(i) {
    if (this.pages[i]) return this.pages[i];
    const doc = this.doc, p = await doc.getPage(i + 1);
    if (this.doc !== doc) throw new Error('closed');
    const v = unitViewport(p);
    this.ratios[i] = v.height / v.width;
    return (this.pages[i] = p);
  }

  close() {
    this.finishTurn();
    this.ticket = null;
    for (const v of this.views.values()) v.destroy();
    this.views.clear();
    this.doc?.close();
    this.doc = null;
    this.analyses?.clear();
    this.wake?.release().catch(() => {});
    this.wake = null;
  }

  // Stop the iPad dimming and locking in the middle of a piece.
  async keepAwake() {
    try {
      if (this.doc && !document.hidden) this.wake = await navigator.wakeLock?.request('screen');
    } catch { /* low power mode can refuse; reading still works */ }
  }

  emit() { this.dispatchEvent(new Event('change')); }

  // ---------- layout ----------

  get spread() { return settings.twoUp && this.W > this.H && this.count > 1; }
  get perView() { return this.spread ? 2 : 1; }
  get view() { return Math.floor(this.page / this.perView); }
  get viewCount() { return Math.ceil(this.count / this.perView); }

  relayout() {
    this.finishTurn();
    this.W = this.stage.clientWidth;
    this.H = this.stage.clientHeight;
    if (!this.W || !this.doc) return;
    if (this.spread) this.page -= this.page % 2;
    this.half = this.half && settings.halfTurns;
    this.setZoom(1, 0, 0);
    this.layout();
  }

  // Where page i belongs inside a view, ignoring half turns.
  boxFor(i) {
    const n = this.perView, v = Math.floor(i / n), W = this.W, H = this.H;
    const r = this.ratios[i] ?? this.defaultRatio, room = H - this.inset.top - this.inset.bottom;
    const w = Math.min(W / n, room / r), h = w * r;
    // Facing pages meet in the middle, like an open book.
    const x = n === 1 ? (W - w) / 2 : i % 2 ? W / 2 : W / 2 - w;
    return { x: v * W + x, y: this.inset.top + (room - h) / 2, w, h };
  }

  // Height at which a half turn is split.
  get middle() { return this.inset.top + (this.H - this.inset.top - this.inset.bottom) / 2; }

  // Toolbars came or went: refit the page, keeping zoom and half turns.
  refit() {
    const { top, bottom } = this.insets();
    if (!this.doc || (top === this.inset.top && bottom === this.inset.bottom)) return;
    this.finishTurn();
    this.layout();
  }

  // During a half turn, pages from the next view are laid over the current one.
  overlayPage() {
    if (!this.half) return -1;
    const next = (this.view + 1) * this.perView;
    return next < this.count ? next : -1;
  }

  layout() {
    this.inset = this.insets();
    const n = this.perView, v = this.view;
    const from = Math.max(0, (v - 1) * n), to = Math.min(this.count, (v + (n === 1 ? 3 : 2)) * n);
    for (const [i, pv] of this.views) if (i < from || i >= to) { pv.destroy(); this.views.delete(i); }
    for (let i = from; i < to; i++) {
      let pv = this.views.get(i);
      if (!pv) {
        pv = new PageView(i, this.ratios[i] ?? this.defaultRatio);
        this.views.set(i, pv);
        this.track.append(pv.el);
        pv.setBox(this.boxFor(i));
        pv.setItems(this.ink.get(i) ?? []);
      }
      pv.setRatio(this.ratios[i] ?? this.defaultRatio);
      pv.setBox(this.boxFor(i));
      pv.el.style.zIndex = '';
      pv.el.style.clipPath = '';
      pv.el.style.transition = '';
    }
    const over = this.overlayPage();
    if (over >= 0) this.placeOver(over, this.spread ? 'full' : 'half');
    this.fold.hidden = over < 0 || this.spread;
    this.fold.style.top = this.middle + 'px';
    this.moveTrack(0, false);
    this.pump();
  }

  // Lay page i of the next view over this one, revealed 'none' | 'half' | 'full'.
  placeOver(i, reveal) {
    const pv = this.views.get(i);
    if (!pv) return;
    const b = this.boxFor(i);
    pv.setBox({ ...b, x: b.x - this.W });
    pv.el.style.zIndex = 2;
    const cut = reveal === 'full' ? 0 : reveal === 'half' ? Math.max(0, b.y + b.h - this.middle) : b.h;
    pv.el.style.clipPath = `inset(0 0 ${cut}px 0)`;
  }

  moveTrack(offset, animate) {
    this.offset = offset;
    this.track.style.transition = animate ? `transform ${TURN_MS}ms cubic-bezier(.2,.75,.25,1)` : 'none';
    this.track.style.transform = `translate3d(${-this.view * this.W + offset}px,0,0)`;
  }

  setZoom(z, tx, ty) {
    this.z = z;
    this.tx = clamp(tx, this.W * (1 - z), 0);
    this.ty = clamp(ty, this.H * (1 - z), 0);
    this.zoomEl.style.transform = z === 1 ? '' : `translate3d(${this.tx}px,${this.ty}px,0) scale(${z})`;
    this.stage.classList.toggle('zoomed', z > 1);
  }

  resetZoom() { this.setZoom(1, 0, 0); this.pump(); this.emit(); }

  // ---------- rendering queue: visible pages first, one at a time ----------

  wanted() {
    const dpr = devicePixelRatio || 1, n = this.perView, v = this.view, list = [];
    const add = (view, scale) => {
      for (let i = view * n; i < Math.min(this.count, (view + 1) * n); i++) {
        const pv = i >= 0 && this.views.get(i);
        if (pv) list.push([pv, pv.fitWidth(pv.box.w * dpr * scale)]);
      }
    };
    add(v, this.z);
    add(v + 1, this.half ? this.z : 1);
    add(v - 1, 1);
    if (n === 1) add(v + 2, 1);
    // Slightly too sharp is fine: it saves redrawing when toolbars appear.
    // Neighbours left over from a higher zoom are fine too.
    return list.filter(([pv, px]) => pv.px < px || (pv.px > px * 1.3 && Math.floor(pv.index / n) === v));
  }

  async pump() {
    if (this.pumping) return void (this.pumpAgain = true);
    this.pumping = true;
    try {
      for (let next; this.doc && (next = this.wanted()[0]); ) {
        const [pv, px] = next, doc = this.doc;
        try {
          const page = await this.loadPage(pv.index);
          const canvas = await renderToCanvas(page, px);
          await this.idle();
          if (this.doc !== doc || this.views.get(pv.index) !== pv) { freeCanvas(canvas); continue; }
          pv.setBase(canvas);
          pv.px = px;
          pv.el.classList.add('ready');
        } catch (err) {
          if (this.doc !== doc) break;
          console.error('render failed', pv.index, err);
          pv.px = px; // don't retry forever
          pv.el.classList.add('failed');
        }
      }
    } finally {
      this.pumping = false;
      if (this.pumpAgain) { this.pumpAgain = false; this.pump(); }
    }
  }

  // Resolves when no stroke is in progress, so a redraw never eats live ink.
  idle() {
    return new Promise((ok) => {
      const check = () => (this.pen ? setTimeout(check, 60) : ok());
      check();
    });
  }

  // ---------- turning pages ----------

  goTo(page) {
    this.finishTurn();
    this.half = false;
    this.page = clamp(page, 0, this.count - 1);
    if (this.spread) this.page -= this.page % 2;
    this.layout();
    this.turned();
  }

  turned() {
    db.patchSheet(this.sheet.id, { lastPage: this.page }).catch(() => {});
    this.emit();
    if (settings.tool === 'note') this.warmAnalysis();
  }

  // Slide by exactly one view.
  slide(dir) {
    this.finishTurn();
    const target = this.view + dir;
    if (target < 0 || target >= this.viewCount) return this.moveTrack(0, true);
    const carried = this.offset;
    this.page = target * this.perView;
    if (this.z > 1) this.setZoom(this.z, dir > 0 ? 0 : -Infinity, dir > 0 ? 0 : this.ty);
    // Rebase the current offset on the new view, then animate it to zero.
    this.moveTrack(carried + dir * this.W, false);
    this.track.getBoundingClientRect();
    this.moveTrack(0, true);
    this.afterTurn(TURN_MS, () => this.layout());
    this.turned();
  }

  afterTurn(ms, done) {
    this.commit = done;
    this.commitTimer = setTimeout(() => this.finishTurn(), ms + 20);
  }

  // Completes a running animation at once, so fast page turns are never lost.
  finishTurn() {
    const done = this.commit;
    clearTimeout(this.commitTimer);
    this.commit = null;
    done?.();
  }

  // One step forward or back: a half turn when enabled, else a full page.
  step(dir) {
    this.finishTurn();
    if (!settings.halfTurns) return this.slide(dir);
    if (dir > 0) {
      if (this.half) return this.completeHalf();
      if (this.view + 1 >= this.viewCount) return this.slide(1);
      return this.openHalf('none');
    }
    if (this.half) return this.closeHalf();
    if (this.view === 0) return this.slide(-1);
    this.page = (this.view - 1) * this.perView;
    this.half = true;
    this.layout();
    this.openHalf('full');
    this.turned();
  }

  wipe(i, from, to, done) {
    const el = this.views.get(i)?.el;
    if (!el) return done();
    this.placeOver(i, from);
    el.getBoundingClientRect();
    el.style.transition = `clip-path ${HALF_MS}ms cubic-bezier(.3,.6,.3,1)`;
    this.placeOver(i, to);
    this.afterTurn(HALF_MS, done);
  }

  openHalf(from) {
    this.half = true;
    this.fold.hidden = this.spread;
    this.wipe(this.overlayPage(), from, this.spread ? 'full' : 'half', () => this.layout());
    this.emit();
  }

  completeHalf() {
    const next = (this.view + 1) * this.perView;
    const finish = () => { this.half = false; this.page = next; this.layout(); this.turned(); };
    this.fold.hidden = true;
    // Facing pages: the left is already new, so bring in the right one.
    if (!this.spread) this.wipe(next, 'half', 'full', finish);
    else if (next + 1 < this.count) this.wipe(next + 1, 'none', 'full', finish);
    else finish();
  }

  closeHalf() {
    const i = this.overlayPage();
    this.fold.hidden = true;
    this.wipe(i, this.spread ? 'full' : 'half', 'none', () => { this.half = false; this.layout(); this.emit(); });
  }

  // ---------- input ----------

  bindInput() {
    const s = this.stage;
    // Without this, iPadOS Scribble can swallow quick Pencil strokes.
    for (const t of ['touchstart', 'touchmove']) {
      s.addEventListener(t, (e) => e.cancelable && e.preventDefault(), { passive: false });
    }
    s.addEventListener('contextmenu', (e) => e.preventDefault());
    s.addEventListener('pointerdown', (e) => {
      if (!this.doc) return;
      this.dispatchEvent(new Event('press'));
      try { s.setPointerCapture(e.pointerId); } catch { /* already gone */ }
      const pen = e.pointerType === 'pen' || (e.pointerType === 'mouse' && e.button === 0);
      if (pen) this.penDown(e);
      else if (e.pointerType === 'touch') this.touchDown(e);
    });
    s.addEventListener('pointermove', (e) => {
      if (this.pen?.id === e.pointerId) this.penMove(e);
      else if (this.touches.has(e.pointerId)) this.touchMove(e);
    });
    for (const t of ['pointerup', 'pointercancel']) {
      s.addEventListener(t, (e) => {
        if (this.pen?.id === e.pointerId) this.penUp(e);
        else if (this.touches.has(e.pointerId)) this.touchUp(e, t === 'pointercancel');
      });
    }
    addEventListener('keydown', (e) => {
      if (!this.doc || e.target.closest?.('input,dialog') || (e.key === ' ' && e.target.closest?.('button'))) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); return e.shiftKey ? this.redo() : this.undo(); }
      const dir = { ArrowRight: 1, ArrowDown: 1, PageDown: 1, ' ': 1, ArrowLeft: -1, ArrowUp: -1, PageUp: -1 }[e.key];
      if (dir) { e.preventDefault(); this.step(dir); }
    });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) this.keepAwake(); });
  }

  // ---------- fingers: swipe, tap, pinch ----------

  touchDown(e) {
    if (this.pen || e.timeStamp - (this.penEnded ?? -1e9) < PALM_MS) return; // resting palm
    this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.touches.size === 1) {
      // Catch the track mid-slide so rapid swipes feel continuous.
      let caught = 0;
      if (this.commit && !this.half) {
        const m = new DOMMatrix(getComputedStyle(this.track).transform);
        caught = m.m41 + this.view * this.W;
      }
      this.finishTurn();
      if (caught) this.moveTrack(caught, false);
      this.g = {
        kind: 'press', t: e.timeStamp, x: e.clientX, y: e.clientY, tx: this.tx, ty: this.ty, caught,
        atLeft: this.tx > -2, atRight: this.tx < this.W * (1 - this.z) + 2,
        trail: [[e.timeStamp, e.clientX]],
      };
    } else if (this.touches.size === 2 && this.g?.kind !== 'done') {
      if (this.offset) this.moveTrack(0, true);
      const [a, b] = [...this.touches.values()];
      const r = this.stage.getBoundingClientRect();
      this.g = {
        kind: 'pinch', d: Math.hypot(a.x - b.x, a.y - b.y) || 1, z: this.z,
        // the point of the content under the fingers stays under them
        cx: ((a.x + b.x) / 2 - r.left - this.tx) / this.z, cy: ((a.y + b.y) / 2 - r.top - this.ty) / this.z,
      };
    }
  }

  touchMove(e) {
    const g = this.g;
    this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (!g) return;
    if (g.kind === 'pinch' && this.touches.size >= 2) {
      const [a, b] = [...this.touches.values()];
      const r = this.stage.getBoundingClientRect();
      const z = clamp((g.z * Math.hypot(a.x - b.x, a.y - b.y)) / g.d, 1, MAX_ZOOM);
      this.setZoom(z, (a.x + b.x) / 2 - r.left - g.cx * z, (a.y + b.y) / 2 - r.top - g.cy * z);
      return;
    }
    const dx = e.clientX - g.x, dy = e.clientY - g.y;
    if (g.kind === 'press' && Math.hypot(dx, dy) > 8) g.kind = 'drag';
    if (g.kind !== 'drag') return;
    g.trail.push([e.timeStamp, e.clientX]);
    if (g.trail.length > 8) g.trail.shift();
    if (this.half) return; // a half turn swipes as a step, decided on release
    if (this.z > 1) this.setZoom(this.z, g.tx + dx, g.ty + dy);
    // Movement past the edge of a zoomed page pulls in the next one.
    let over = (g.tx + dx - this.tx) / this.z;
    if ((over < 0 && !g.atRight) || (over > 0 && !g.atLeft)) over = 0;
    g.pull = over; // what this finger did, without any slide it caught
    over += g.caught;
    const blocked = (over > 0 && this.view === 0) || (over < 0 && this.view === this.viewCount - 1);
    this.moveTrack(blocked ? over * 0.25 : over, false);
  }

  touchUp(e, cancelled) {
    this.touches.delete(e.pointerId);
    const g = this.g;
    if (!g) return;
    if (g.kind === 'pinch') {
      g.kind = 'done'; // the finger left on the glass must not start a swipe
      if (this.z < 1.04) this.resetZoom();
      else { this.emit(); clearTimeout(this.sharpen); this.sharpen = setTimeout(() => this.pump(), 120); }
    }
    if (this.touches.size) return;
    this.g = null;
    if (g.kind === 'press') {
      if (!cancelled && e.timeStamp - g.t < 350 && Math.max(e.width || 0, e.height || 0) < 90) this.tap(g.x);
      if (this.offset && !this.commit) this.moveTrack(0, true);
      return;
    }
    if (g.kind !== 'drag') return;
    const [t0, x0] = g.trail[0], dt = e.timeStamp - t0;
    const speed = dt > 0 ? (e.clientX - x0) / dt : 0; // px per ms
    const pull = this.half ? e.clientX - g.x : g.pull ?? 0, shown = this.half ? pull : this.offset;
    let dir = 0;
    if (!cancelled) {
      if (Math.abs(speed) > 0.3 && Math.abs(pull) > 12 && Math.sign(speed) === Math.sign(pull)) dir = -Math.sign(speed);
      else if (Math.abs(shown) > this.W * 0.3 && Math.abs(speed) < 0.3) dir = -Math.sign(shown);
    }
    if (this.half) {
      if (dir) dir > 0 ? this.completeHalf() : this.closeHalf();
    } else if (dir) this.slide(dir);
    else if (this.offset) this.moveTrack(0, true);
  }

  tap(clientX) {
    const f = (clientX - this.stage.getBoundingClientRect().left) / this.W;
    if (f < EDGE) this.step(-1);
    else if (f > 1 - EDGE) this.step(1);
    else this.dispatchEvent(new Event('toggle'));
  }

  // ---------- Pencil ----------

  // Which page is under a screen point, and where on it (in ink units).
  locate(clientX, clientY, within = null) {
    const r = this.stage.getBoundingClientRect();
    const sx = (clientX - r.left - this.tx) / this.z, sy = (clientY - r.top - this.ty) / this.z;
    const x = sx + this.view * this.W;
    const spot = (pv) => ({ pv, x: (x - pv.box.x) / pv.box.w, y: (sy - pv.box.y) / pv.box.w });
    if (within) return spot(within);
    const over = this.views.get(this.overlayPage());
    const inside = (pv) => pv && x >= pv.box.x && x <= pv.box.x + pv.box.w && sy >= pv.box.y && sy <= pv.box.y + pv.box.h;
    if (inside(over) && (this.spread || sy < this.middle)) return spot(over);
    for (const pv of this.views.values()) if (pv !== over && inside(pv)) return spot(pv);
    return null;
  }

  penDown(e) {
    // The hand often lands before the Pencil: undo whatever it started.
    this.touches.clear();
    if (this.g) { this.g = null; if (this.offset) this.moveTrack(0, false); }
    this.finishTurn();
    if (this.offset) this.moveTrack(0, false);
    const at = this.locate(e.clientX, e.clientY);
    if (!at) return;
    const tool = settings.tool, { pv } = at;
    this.pen = { id: e.pointerId, tool, pv, sx: e.clientX, sy: e.clientY };
    if (tool === 'pen' || tool === 'hl') {
      const s = tool === 'pen' ? settings.pen : settings.hl;
      this.pen.item = newStroke(tool, s.color, s.width);
      this.pen.drawn = 0;
      this.addInk(e);
    } else if (tool === 'erase') {
      this.pen.before = pv.items;
      this.pen.last = at;
      this.eraseAt(at);
    } else {
      this.pen.label = [...pv.items].reverse().find((i) => i.t === 'note' && hits(i, at.x, at.y, 0.004));
      this.pen.before = pv.items;
      this.pen.from = at;
    }
  }

  penMove(e) {
    const pen = this.pen;
    if (pen.item) return this.addInk(e);
    if (pen.tool === 'erase') {
      for (const ev of coalesced(e)) {
        const at = this.locate(ev.clientX, ev.clientY, pen.pv), last = pen.last;
        const n = Math.ceil(Math.hypot(at.x - last.x, at.y - last.y) / 0.006) || 1;
        for (let i = 1; i <= n; i++) this.eraseAt({ x: last.x + ((at.x - last.x) * i) / n, y: last.y + ((at.y - last.y) * i) / n });
        pen.last = at;
      }
    } else if (pen.label && (pen.moved || Math.hypot(e.clientX - pen.sx, e.clientY - pen.sy) > 6)) {
      pen.moved = true;
      const at = this.locate(e.clientX, e.clientY, pen.pv);
      const next = { ...pen.label, x: pen.label.x + at.x - pen.from.x, y: pen.label.y + at.y - pen.from.y };
      pen.pv.setItems(pen.before.map((i) => (i === pen.label ? next : i)));
    }
  }

  addInk(e) {
    const { item, pv } = this.pen;
    for (const ev of coalesced(e)) {
      const at = this.locate(ev.clientX, ev.clientY, pv);
      addPoint(item, at.x, at.y, ev.pointerType === 'mouse' ? 0.5 : ev.pressure);
    }
    // The newest point's curve is not final until its successor arrives.
    const ready = pointCount(item) - 1;
    pv.drawLive(item, this.pen.drawn, ready);
    this.pen.drawn = Math.max(this.pen.drawn, ready);
  }

  eraseAt({ x, y }) {
    const { pv } = this.pen, r = 9 / (pv.box.w * this.z);
    const left = pv.items.filter((i) => !hits(i, x, y, r));
    if (left.length !== pv.items.length) pv.setItems(left);
  }

  penUp(e) {
    const pen = this.pen, { pv } = pen;
    this.pen = null;
    this.penEnded = e.timeStamp;
    if (pen.item) {
      pv.drawLive(pen.item, pen.drawn, pointCount(pen.item));
      this.change(pv.index, [...pv.items, pen.item], pv.items, false);
    } else if (pen.tool === 'erase') {
      if (pv.items !== pen.before) this.change(pv.index, pv.items, pen.before);
    } else if (pen.moved) {
      this.change(pv.index, pv.items, pen.before);
    } else if (e.type === 'pointerup' && Math.hypot(e.clientX - pen.sx, e.clientY - pen.sy) < 12) {
      if (pen.label) this.editLabel(pv, pen.label);
      else this.nameNote(pv, pen.from.x, pen.from.y);
    }
  }

  // ---------- note names ----------

  analysis(i) {
    if (!this.analyses.has(i)) {
      const job = (async () => {
        const canvas = await renderToCanvas(await this.loadPage(i), ANALYSIS_WIDTH, { annotations: false });
        const { width: w, height: h } = canvas;
        const img = binarize(canvas.getContext('2d').getImageData(0, 0, w, h).data, w, h);
        freeCanvas(canvas);
        return img;
      })();
      job.catch(() => this.analyses.delete(i));
      this.analyses.set(i, job);
      // Each page costs about 5 MB; keep the few most recent.
      for (const k of this.analyses.keys()) { if (this.analyses.size <= 6) break; if (k !== i) this.analyses.delete(k); }
    }
    return this.analyses.get(i);
  }

  warmAnalysis() {
    const n = this.perView;
    for (let i = this.view * n; i < Math.min(this.count, (this.view + 1) * n); i++) this.analysis(i).catch(() => {});
  }

  async nameNote(pv, x, y) {
    const { color, size, clef } = settings.note, page = pv.index, doc = this.doc;
    let img = null, note = null;
    try {
      img = await this.analysis(page);
      note = readNote(img, x * img.w, y * img.w, clef);
    } catch (err) { console.error(err); }
    if (this.doc !== doc) return;
    const items = this.ink.get(page) ?? [];
    const label = { id: uid(), t: 'note', l: note?.letter ?? 'C', a: '', c: color, x, y: y - 0.014, s: 0.0105 * size };
    if (note) {
      const s = note.p * 1.2 * size;
      const taken = items.filter((i) => i.t === 'note').map((i) => ({ x: i.x * img.w, y: i.y * img.w, s: i.s * img.w }));
      const spot = placeLabel(img, note, s, taken);
      Object.assign(label, { x: spot.x / img.w, y: spot.y / img.w, s: s / img.w });
    }
    this.change(page, [...items, label], items);
    // Not certain? Put the letters under the user's hand straight away.
    if (!note?.sure && this.views.has(page)) this.editLabel(this.views.get(page), label);
  }

  // Asks the screen to show the letter picker next to a label.
  editLabel(pv, label) {
    const r = this.stage.getBoundingClientRect();
    const px = (pv.box.x - this.view * this.W + label.x * pv.box.w) * this.z + this.tx + r.left;
    const py = (pv.box.y + label.y * pv.box.w) * this.z + this.ty + r.top;
    this.dispatchEvent(new CustomEvent('label', { detail: { page: pv.index, label, x: px, y: py, r: label.s * pv.box.w * this.z } }));
  }

  // Replace a label with an edited copy, or remove it when next is null.
  updateLabel(page, id, next) {
    const items = this.ink.get(page) ?? [];
    if (!items.some((i) => i.id === id)) return null;
    const edited = next && { ...items.find((i) => i.id === id), ...next };
    this.change(page, edited ? items.map((i) => (i.id === id ? edited : i)) : items.filter((i) => i.id !== id), items);
    return edited;
  }

  // ---------- history and saving ----------

  change(page, after, before, redraw = true) {
    this.undoStack.push({ page, before, after });
    if (this.undoStack.length > 200) this.undoStack.shift();
    this.redoStack = [];
    this.apply(page, after, redraw);
  }

  apply(page, items, redraw = true) {
    this.ink.set(page, items);
    const pv = this.views.get(page);
    if (pv) redraw ? pv.setItems(items) : (pv.items = items);
    this.saving = db.putInk(this.sheet.id, page, items).catch((err) => {
      console.error(err);
      toast('Could not save that marking. The iPad may be out of storage.', { bad: true });
    });
    this.emit();
  }

  undo() { this.replay(this.undoStack, this.redoStack, 'before'); }
  redo() { this.replay(this.redoStack, this.undoStack, 'after'); }
  replay(from, to, key) {
    const op = from.pop();
    if (!op) return;
    to.push(op);
    const visible = Math.floor(op.page / this.perView) === this.view || op.page === this.overlayPage();
    if (!visible) this.goTo(op.page);
    this.apply(op.page, op[key]);
  }

  clearPages() {
    const n = this.perView;
    for (let i = this.view * n; i < Math.min(this.count, (this.view + 1) * n); i++) {
      const items = this.ink.get(i) ?? [];
      if (items.length) this.change(i, [], items);
    }
  }
}

function coalesced(e) {
  const list = e.getCoalescedEvents?.();
  return list?.length ? list : [e];
}

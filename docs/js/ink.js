// Ink model and drawing.
//
// Every coordinate is stored relative to the page itself: x runs 0..1 across
// the page width and y uses the same unit. Nothing depends on screen size,
// zoom, or orientation, which is why markings cannot drift.
//
//   stroke { id, t: 'pen' | 'hl', c: '#rrggbb', w, p: [x, y, pressure, ...] }
//   label  { id, t: 'note', l: 'C', a: '' | '#' | 'b', x, y, s, c }   (x, y = centre)
import { GLYPHS } from './glyphs.js';

export const uid = () => crypto.randomUUID();
const round = (v) => Math.round(v * 1e5) / 1e5;

export const PEN_COLORS = ['#1b1b1f', '#1f5fe0', '#d92b2b', '#13834a', '#8a3fd1'];
export const HL_COLORS = ['#ffe45c', '#b9f09c', '#ffc2dc', '#b4e0ff', '#ffd09c'];
export const PEN_WIDTHS = [0.0014, 0.0024, 0.0042];
export const HL_WIDTHS = [0.011, 0.018, 0.028];

export function newStroke(t, c, w) {
  return { id: uid(), t, c, w, p: [] };
}

// Returns false when the point is too close to the last one to matter.
export function addPoint(item, x, y, pressure) {
  const p = item.p, n = p.length;
  if (n && Math.hypot(x - p[n - 3], y - p[n - 2]) < 0.0004) return false;
  // Apple Pencil (USB-C) has no pressure and may report 0; treat that as normal.
  p.push(round(x), round(y), Math.round((pressure > 0 ? pressure : 0.5) * 100) / 100);
  return true;
}

export const pointCount = (item) => item.p.length / 3;

// Segment i is a quadratic curve centred on point i, running between the
// midpoints to its neighbours. Drawing live and redrawing later give the same
// picture because both use exactly this.
export function segment(item, i) {
  const p = item.p, n = p.length / 3, k = i * 3;
  const cx = p[k], cy = p[k + 1];
  const x0 = i ? (p[k - 3] + cx) / 2 : cx, y0 = i ? (p[k - 2] + cy) / 2 : cy;
  const last = i === n - 1;
  const x1 = last ? cx : (cx + p[k + 3]) / 2, y1 = last ? cy : (cy + p[k + 4]) / 2;
  const w = item.t === 'hl' ? item.w : item.w * (0.6 + 0.8 * p[k + 2]);
  return { x0, y0, cx, cy, x1, y1, w };
}

export function drawSegment(ctx, item, i, k) {
  const s = segment(item, i);
  ctx.strokeStyle = item.c;
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.lineWidth = s.w * k;
  ctx.beginPath();
  ctx.moveTo(s.x0 * k, s.y0 * k);
  if (item.p.length === 3) ctx.lineTo(s.x0 * k + 0.01, s.y0 * k);
  else ctx.quadraticCurveTo(s.cx * k, s.cy * k, s.x1 * k, s.y1 * k);
  ctx.stroke();
}

export function labelLayout(item) {
  const main = GLYPHS[item.l];
  const acc = item.a ? GLYPHS[item.a] : null;
  const gap = 0.12, accScale = 0.82;
  const w = main.w + (acc ? gap + acc.w * accScale : 0);
  const parts = [{ ops: main.ops, dx: -w / 2, dy: 0.5, k: 1, ch: item.l }];
  if (acc) parts.push({ ops: acc.ops, dx: -w / 2 + main.w + gap, dy: 0.42, k: accScale, ch: item.a });
  return { w, parts };
}
export const HALO = 0.36;

const paths = {};
function glyphPath(ch) {
  return (paths[ch] ??= new Path2D(
    GLYPHS[ch].ops.map(([op, ...a]) => op + a.join(' ')).join(' ')));
}

export function drawLabel(ctx, item, k) {
  const { parts } = labelLayout(item);
  const size = item.s * k;
  for (const pass of ['halo', 'fill']) {
    for (const part of parts) {
      ctx.save();
      ctx.translate(item.x * k + part.dx * size, item.y * k + part.dy * size);
      ctx.scale(size * part.k, size * part.k);
      const path = glyphPath(part.ch);
      if (pass === 'halo') {
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = HALO;
        ctx.lineJoin = 'round';
        ctx.stroke(path);
      } else {
        ctx.fillStyle = item.c;
        ctx.fill(path);
      }
      ctx.restore();
    }
  }
}

export function drawItem(ctx, item, k) {
  if (item.t === 'note') return drawLabel(ctx, item, k);
  for (let i = 0, n = pointCount(item); i < n; i++) drawSegment(ctx, item, i, k);
}

function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len)) : 0;
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

export function hits(item, x, y, r) {
  if (item.t === 'note') {
    const halfW = (labelLayout(item).w / 2) * item.s;
    return Math.abs(x - item.x) < halfW + r && Math.abs(y - item.y) < item.s / 2 + r;
  }
  const p = item.p, reach = r + item.w / 2;
  if (p.length === 3) return Math.hypot(x - p[0], y - p[1]) < reach;
  for (let i = 3; i < p.length; i += 3) {
    if (segDist(x, y, p[i - 3], p[i - 2], p[i], p[i + 1]) < reach) return true;
  }
  return false;
}

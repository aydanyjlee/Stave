// Works out which note was tapped, from the picture of the page alone.
//
// 1. Look at a window around the tap and find groups of five evenly spaced
//    long lines, allowing for a slightly crooked scan.
// 2. Snap the tap to a real notehead, which can only sit on a line or space.
// 3. Follow the staff left to its clef to learn treble or bass.
//
// Pure functions over a black/white bitmap (1 = ink), so they run in Node tests.

const LETTERS = 'CDEFGAB';
const BOTTOM_LINE = { treble: 2 /* E */, bass: 4 /* G */ };

export function binarize(rgba, w, h) {
  const n = w * h, gray = new Uint8Array(n), hist = new Uint32Array(256);
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const a = rgba[j + 3];
    const v = (rgba[j] * 77 + rgba[j + 1] * 150 + rgba[j + 2] * 29) >> 8;
    gray[i] = a === 255 ? v : (v * a + 255 * (255 - a)) / 255;
    hist[gray[i]]++;
  }
  // Otsu's threshold copes with grey or yellowed scans.
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, best = 0, thr = 128;
  for (let i = 0; i < 256; i++) {
    wB += hist[i];
    if (!wB) continue;
    const wF = n - wB;
    if (!wF) break;
    sumB += i * hist[i];
    const d = sumB / wB - (sum - sumB) / wF, v = wB * wF * d * d;
    if (v > best) { best = v; thr = i; }
  }
  thr = Math.max(90, Math.min(200, thr));
  const bin = new Uint8Array(n);
  for (let i = 0; i < n; i++) bin[i] = gray[i] <= thr ? 1 : 0;
  return { bin, w, h };
}

const at = (img, x, y) => {
  x = Math.round(x); y = Math.round(y);
  return x >= 0 && y >= 0 && x < img.w && y < img.h ? img.bin[y * img.w + x] : 0;
};

// Distance between neighbouring staff lines: the most common
// "ink run + following gap" length measured down the columns.
function linePeriod(img, x0, x1, y0, y1) {
  const hist = new Float64Array(80);
  for (let x = x0; x < x1; x += 2) {
    let run = 0, ink = 0, prev = 0;
    for (let y = y0; y < y1; y++) {
      const v = img.bin[y * img.w + x];
      if (v === prev) { run++; continue; }
      if (prev) ink = run;
      else if (ink && ink < run) { const s = ink + run; if (s >= 6 && s < 80) hist[s]++; }
      prev = v; run = 1;
    }
  }
  let best = 0, period = 0;
  for (let i = 6; i < 79; i++) {
    const v = hist[i - 1] * 0.5 + hist[i] + hist[i + 1] * 0.5;
    if (v > best) { best = v; period = i; }
  }
  const a = hist[period - 1] || 0, b = hist[period] || 0, c = hist[period + 1] || 0;
  return best > 20 ? period + (c - a) / (a + b + c || 1) : 0;
}

// All staves crossing the window around (x, y). Each: { top, p, slope, x, score }
// where line k at column c sits at top + k * p + slope * (c - x).
export function findStaves(img, x, y) {
  const halfW = Math.round(img.w * 0.075), halfH = Math.round(img.w * 0.17);
  const x0 = Math.max(0, Math.round(x) - halfW), x1 = Math.min(img.w, Math.round(x) + halfW);
  const y0 = Math.max(0, Math.round(y) - halfH), y1 = Math.min(img.h, Math.round(y) + halfH);
  const period = linePeriod(img, x0, x1, y0, y1);
  if (!period) return [];

  const rows = y1 - y0, cols = Math.ceil((x1 - x0) / 2);
  let prof = null, slope = 0, bestE = -1;
  for (let s = -12; s <= 12; s++) {
    const sl = s * 0.0025, pr = new Float32Array(rows);
    for (let c = x0; c < x1; c += 2) {
      const dy = Math.round(sl * (c - x));
      const from = Math.max(0, -dy - y0), to = Math.min(rows, img.h - y0 - dy);
      let i = (y0 + from + dy) * img.w + c;
      for (let r = from; r < to; r++, i += img.w) pr[r] += img.bin[i];
    }
    let e = 0;
    for (let r = 0; r < rows; r++) e += pr[r] * pr[r];
    if (e > bestE * 1.0001) { bestE = e; prof = pr; slope = sl; }
  }
  const cover = (r) => {
    const i = Math.round(r);
    let m = 0;
    for (let k = i - 1; k <= i + 1; k++) if (k >= 0 && k < rows) m = Math.max(m, prof[k]);
    return m / cols;
  };
  const found = [];
  for (let top = 0; top + 4 * (period - 1) < rows; top += 0.5) {
    let best = null;
    for (let p = period - 0.75; p <= period + 0.75; p += 0.25) {
      let min = 1, sum = 0;
      for (let k = 0; k < 5; k++) { const v = cover(top + k * p); min = Math.min(min, v); sum += v; }
      // A real staff has no sixth line; this rejects off-by-one matches.
      const outer = Math.max(cover(top - p), cover(top + 5 * p));
      const score = min * 2 + sum / 5 - outer;
      if (min > 0.42 && outer < 0.75 * (sum / 5) && (!best || score > best.score)) best = { top, p, score };
    }
    if (best) found.push(best);
  }
  found.sort((a, b) => b.score - a.score);
  const staves = [];
  for (const f of found) {
    if (staves.some((s) => Math.abs(s.top - f.top) < 3 * period)) continue;
    staves.push(f);
  }
  // Refine to the centre of each line's thickness.
  return staves.map((s) => {
    let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (let k = 0; k < 5; k++) {
      let num = 0, den = 0;
      const mid = Math.round(s.top + k * s.p), reach = Math.max(2, Math.round(period * 0.2));
      for (let r = mid - reach; r <= mid + reach; r++) {
        const v = r >= 0 && r < rows ? Math.max(0, prof[r] / cols - 0.35) : 0;
        num += v * r; den += v;
      }
      if (!den) continue;
      const c = num / den;
      n++; sx += k; sy += c; sxx += k * k; sxy += k * c;
    }
    const p = n > 2 ? (n * sxy - sx * sy) / (n * sxx - sx * sx) : s.p;
    const top = n > 2 ? (sy - p * sx) / n : s.top;
    return { top: top + y0, p, slope, x, score: s.score };
  }).sort((a, b) => a.top - b.top);
}

const yOf = (st, step, cx) => st.top + 4 * st.p - (step * st.p) / 2 + st.slope * (cx - st.x);

// How much a spot looks like a notehead: solid, hollow, or a small grace note.
function headScore(img, cx, cy, p) {
  const tilt = -0.42, cos = Math.cos(tilt), sin = Math.sin(tilt);
  const fill = (a, b, lo, hi) => {
    let ink = 0, n = 0;
    const R = Math.ceil(a) + 1;
    for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
      const u = (dx * cos + dy * sin) / a, v = (-dx * sin + dy * cos) / b, d = u * u + v * v;
      if (d < lo * lo || d > hi * hi) continue;
      n++; ink += at(img, cx + dx, cy + dy);
    }
    return n ? ink / n : 0;
  };
  const solid = fill(p * 0.56, p * 0.4, 0, 1);
  // Solid ink running past both sides is a beam or slur, not a head.
  let run = 0;
  for (const s of [-1, 1]) for (const oy of [-0.18, 0.18]) run += at(img, cx + s * p * 0.92, cy + oy * p);
  let best = solid - run * 0.06;
  const rim = fill(p * 0.6, p * 0.46, 0.72, 1), hole = fill(p * 0.6, p * 0.46, 0, 0.34);
  best = Math.max(best, rim - Math.max(0, hole - 0.3) * 1.5);
  const wide = (() => { // whole notes are wider and upright
    let ink = 0, n = 0, mid = 0, m = 0;
    const a = p * 0.84, b = p * 0.48, R = Math.ceil(a) + 1;
    for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
      const d = Math.hypot(dx / a, dy / b);
      if (d > 0.72 && d <= 1) { n++; ink += at(img, cx + dx, cy + dy); }
      else if (d < 0.25) { m++; mid += at(img, cx + dx, cy + dy); }
    }
    return ink / n - Math.max(0, mid / m - 0.3) * 1.5;
  })();
  best = Math.max(best, wide);
  if (best < 0.75) best = Math.max(best, (fill(p * 0.36, p * 0.27, 0, 1) - run * 0.06) * 0.82);
  return best;
}

// Fraction of the ledger lines that must exist if this note belongs to this staff.
function ledgerSupport(img, st, cx, step) {
  const lines = [];
  for (let s = -2; s >= step; s -= 2) lines.push(s);
  for (let s = 10; s <= step; s += 2) lines.push(s);
  if (!lines.length) return 1;
  let ok = 0;
  for (const s of lines) {
    const y = yOf(st, s, cx);
    let sides = 0;
    for (const dir of [-1, 1]) {
      let hit = 0;
      for (const f of [0.62, 0.72]) {
        let v = 0;
        for (let o = -2; o <= 2; o++) v |= at(img, cx + dir * f * st.p, y + o);
        hit += v;
      }
      sides += hit / 2;
    }
    ok += sides / 2;
  }
  return ok / lines.length;
}

// Walk left along the staff to where it starts, re-centring on the lines every
// few columns so crooked or slightly curved scans stay on track.
export function staffStart(img, st, fromX) {
  const BLOCK = 24;
  let off = 0, miss = 0, start = fromX, startOff = 0;
  const lineY = (k, c) => st.top + k * st.p + st.slope * (c - st.x);
  for (let right = Math.round(fromX); right > 0; right -= BLOCK) {
    const left = Math.max(0, right - BLOCK);
    let best = -1, shift = 0;
    for (const d of [0, -0.5, 0.5, -1, 1, -1.5, 1.5]) {
      let ink = 0;
      for (let c = left; c < right; c += 2) for (let k = 0; k < 5; k++) ink += at(img, c, lineY(k, c) + off + d);
      if (ink > best) { best = ink; shift = d; }
    }
    if (best > BLOCK) off += shift; // enough line visible to trust the correction
    for (let c = right; c > left; c--) {
      let n = 0;
      for (let k = 0; k < 5; k++) {
        const y = lineY(k, c) + off;
        n += at(img, c, y) | at(img, c, y - 1) | at(img, c, y + 1);
      }
      if (n >= 4) { miss = 0; start = c; startOff = off; }
      else if (++miss > st.p * 1.2) return { x: start, top: lineY(0, start) + startOff };
    }
  }
  return { x: start, top: lineY(0, start) + startOff };
}

// A treble clef hangs below the staff; a bass clef never does. (A small 8 under
// a bass clef does, but then the lowest space is empty.) If neither is clear, use
// the piano rule: a staff joined to one below it is the right hand.
export function detectClef(img, st, fromX) {
  const s = staffStart(img, st, fromX), p = st.p;
  const band = (y0, y1) => {
    let cols = 0, n = 0;
    for (let c = s.x + p * 0.55; c < s.x + p * 3.3; c++, n++) {
      let ink = 0;
      for (let y = s.top + y0 * p; y <= s.top + y1 * p; y++) ink |= at(img, c, y + st.slope * (c - s.x));
      cols += ink;
    }
    return cols / n;
  };
  const lowSpace = band(3.3, 3.72), below = band(4.4, 5.2), upper = band(1.25, 1.75);
  if (upper > 0.2) {
    if (below > 0.12 && lowSpace > 0.2) return 'treble';
    if (below < 0.06 || lowSpace < 0.12) return 'bass';
  }
  const joined = (y0, y1) => {
    for (let c = s.x - 3; c <= s.x + 4; c++) {
      let ink = 0, n = 0;
      for (let y = y0; y < y1; y++, n++) ink += at(img, c, y);
      if (n && ink / n > 0.9) return true;
    }
    return false;
  };
  if (joined(s.top + 4.3 * p, s.top + 7.5 * p)) return 'treble';
  if (joined(s.top - 3.5 * p, s.top - 0.3 * p)) return 'bass';
  return lowSpace > 0.2 ? 'treble' : 'bass';
}

export const letterFor = (clef, step) => LETTERS[(((BOTTOM_LINE[clef] + step) % 7) + 7) % 7];

// Returns null when there is no staff near the tap, otherwise
// { letter, clef, step, x, y, p, sure }. clef: 'auto' | 'treble' | 'bass'.
export function readNote(img, x, y, clef = 'auto') {
  let best = null;
  for (const st of findStaves(img, x, y)) {
    const raw = ((st.top + 4 * st.p + st.slope * (x - st.x) - y) * 2) / st.p;
    if (raw < -14 || raw > 22) continue;
    const outside = Math.max(0, -raw, raw - 8);
    for (let step = Math.round(raw) - 3; step <= Math.round(raw) + 3; step++) {
      for (let dx = -1.4; dx <= 1.4; dx += 0.1) {
        const cx = x + dx * st.p, cy = yOf(st, step, cx);
        const dist = Math.hypot(cx - x, cy - y) / st.p;
        if (dist > 1.6) continue;
        const head = headScore(img, cx, cy, st.p);
        if (head < 0.55) continue;
        const support = ledgerSupport(img, st, cx, step);
        const total = head - 0.35 * dist * dist - 0.3 * (1 - support) - outside * 0.008;
        if (!best || total > best.total) best = { total, head, support, st, step, cx, cy };
      }
    }
    // Fallback: no notehead recognised, so take the tap at face value.
    const step = Math.round(raw), total = -outside * 0.05;
    if (!best || total > best.total) best = { total, head: 0, support: 1, st, step, cx: x, cy: yOf(st, step, x) };
  }
  if (!best) return null;
  const kind = clef === 'auto' ? detectClef(img, best.st, best.cx) : clef;
  return {
    letter: letterFor(kind, best.step), clef: kind, step: best.step,
    x: best.cx, y: best.cy, p: best.st.p, sure: best.head > 0.78 && best.support > 0.6,
  };
}

// Finds the emptiest spot beside a notehead for a label of cap height s.
// taken: centres of labels already on the page, as { x, y, s }.
export function placeLabel(img, note, s, taken = []) {
  const { x, y, p } = note, halfW = s * 0.5, halfH = s * 0.5;
  const v = p * 0.5 + halfH + p * 0.22, side = p * 0.66 + halfW + p * 0.2;
  const spots = [
    [0, -v, 0], [0, v, 0.02], [side, 0, 0.05], [-side, 0, 0.07],
    [side * 0.8, -v * 0.9, 0.1], [-side * 0.8, -v * 0.9, 0.1],
    [side * 0.8, v * 0.9, 0.11], [-side * 0.8, v * 0.9, 0.11],
    [0, -v - s, 0.16], [0, v + s, 0.17],
  ];
  let best = null;
  for (const [dx, dy, bias] of spots) {
    const cx = x + dx, cy = y + dy;
    let ink = 0, n = 0;
    for (let yy = cy - halfH - 1; yy <= cy + halfH + 1; yy += 1.5) {
      for (let xx = cx - halfW - 1; xx <= cx + halfW + 1; xx += 1.5) { n++; ink += at(img, xx, yy); }
    }
    let cost = ink / n + bias;
    if (cx - halfW < 0 || cx + halfW > img.w || cy - halfH < 0 || cy + halfH > img.h) cost += 5;
    for (const t of taken) {
      const gap = (s + t.s) / 2;
      if (Math.abs(t.x - cx) < gap && Math.abs(t.y - cy) < gap) cost += 1;
    }
    if (!best || cost < best.cost) best = { x: cx, y: cy, cost };
  }
  return best;
}

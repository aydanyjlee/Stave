// Bakes ink into a copy of the PDF as real vector artwork.
//
// The matrix below comes from the same viewport the page was displayed with, so
// cropped and rotated pages (the usual reason markings shift between apps) land
// exactly where they were drawn.
import * as db from './db.js';
import { openPdf, renderToCanvas, unitViewport, freeCanvas } from './pdf.js';
import { segment, pointCount, labelLayout, HALO } from './ink.js';

let lib;
const pdfLib = async () => (lib ??= await import('../vendor/pdf-lib.esm.min.js'));

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);

function inkOps(L, items, mul) {
  const ops = [], put = (...o) => ops.push(...o);
  const strokes = (item) => {
    put(L.setStrokingRgbColor(...rgb(item.c)));
    const n = pointCount(item);
    const cubic = (s) => n === 1
      ? L.lineTo(s.x0 + 1e-5, s.y0)
      : L.appendBezierCurve(s.x0 + (2 / 3) * (s.cx - s.x0), s.y0 + (2 / 3) * (s.cy - s.y0),
        s.x1 + (2 / 3) * (s.cx - s.x1), s.y1 + (2 / 3) * (s.cy - s.y1), s.x1, s.y1);
    if (item.t === 'hl') { // one continuous path, so it never darkens over itself
      put(L.setLineWidth(item.w), L.moveTo(item.p[0], item.p[1]));
      for (let i = 0; i < n; i++) put(cubic(segment(item, i)));
      return put(L.stroke());
    }
    for (let i = 0; i < n; i++) {
      const s = segment(item, i);
      put(L.setLineWidth(s.w), L.moveTo(s.x0, s.y0), cubic(s), L.stroke());
    }
  };
  const label = (item) => {
    const { parts } = labelLayout(item);
    for (const pass of ['halo', 'fill']) for (const part of parts) {
      const k = item.s * part.k;
      put(L.pushGraphicsState(), L.concatTransformationMatrix(k, 0, 0, k, item.x + part.dx * item.s, item.y + part.dy * item.s));
      put(pass === 'halo' ? L.setStrokingRgbColor(1, 1, 1) : L.setFillingRgbColor(...rgb(item.c)));
      if (pass === 'halo') put(L.setLineWidth(HALO));
      for (const [op, ...a] of part.ops) {
        put(op === 'M' ? L.moveTo(...a) : op === 'L' ? L.lineTo(...a) : op === 'C' ? L.appendBezierCurve(...a) : L.closePath());
      }
      put(pass === 'halo' ? L.stroke() : L.fill(), L.popGraphicsState());
    }
  };
  put(L.setLineCap(L.LineCapStyle.Round), L.setLineJoin(L.LineJoinStyle.Round));
  const hl = items.filter((i) => i.t === 'hl');
  if (hl.length) { put(L.pushGraphicsState(), L.setGraphicsState(mul)); hl.forEach(strokes); put(L.popGraphicsState()); }
  for (const i of items) if (i.t === 'pen') strokes(i); else if (i.t === 'note') label(i);
  return ops;
}

function stamp(L, doc, page, matrix, items) {
  const name = page.node.newExtGState('StaveMultiply', doc.context.obj({ Type: 'ExtGState', BM: 'Multiply' }));
  page.pushOperators(L.pushGraphicsState(), L.concatTransformationMatrix(...matrix), ...inkOps(L, items, name), L.popGraphicsState());
}

// Matrix from ink units (origin top left, page width = 1, y down) to PDF space.
export function inkMatrix(viewport) {
  const W = viewport.width;
  const o = viewport.convertToPdfPoint(0, 0), x = viewport.convertToPdfPoint(W, 0), y = viewport.convertToPdfPoint(0, W);
  return [x[0] - o[0], x[1] - o[1], y[0] - o[0], y[1] - o[1], o[0], o[1]];
}

export async function exportPdf(sheet, onProgress = () => {}) {
  const L = await pdfLib();
  const [data, records] = await Promise.all([db.getFile(sheet.id), db.getInk(sheet.id)]);
  const ink = new Map(records.map((r) => [r.page, r.items]));
  const view = await openPdf(data.slice(0));
  try {
    let bytes, flattened = false;
    try {
      const doc = await L.PDFDocument.load(data, { updateMetadata: false });
      const pages = doc.getPages();
      for (const [i, items] of ink) {
        stamp(L, doc, pages[i], inkMatrix(unitViewport(await view.getPage(i + 1))), items);
      }
      bytes = await doc.save();
    } catch (err) {
      // Locked or unusual PDFs can't be edited, so rebuild them from page images.
      console.warn('falling back to page images', err);
      flattened = true;
      const doc = await L.PDFDocument.create();
      for (let i = 0; i < view.numPages; i++) {
        onProgress(`Page ${i + 1} of ${view.numPages}`);
        const page = await view.getPage(i + 1), vp = unitViewport(page);
        const canvas = await renderToCanvas(page, 2200);
        const jpg = await new Promise((ok) => canvas.toBlob(ok, 'image/jpeg', 0.9));
        freeCanvas(canvas);
        const out = doc.addPage([vp.width, vp.height]);
        out.drawImage(await doc.embedJpg(await jpg.arrayBuffer()), { x: 0, y: 0, width: vp.width, height: vp.height });
        if (ink.has(i)) stamp(L, doc, out, [vp.width, 0, 0, -vp.width, 0, vp.height], ink.get(i));
      }
      bytes = await doc.save();
    }
    const file = new File([bytes], `${safeName(sheet.title)} (marked).pdf`, { type: 'application/pdf' });
    if (flattened) file.note = 'This PDF is locked against editing, so its pages were exported as images.';
    return file;
  } finally { view.close(); }
}

export const safeName = (s) => s.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100) || 'Untitled';

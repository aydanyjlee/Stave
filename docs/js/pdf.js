// One place that knows how to open a PDF with pdf.js.
import * as pdfjs from '../vendor/pdfjs/pdf.min.mjs';

const base = new URL('../vendor/pdfjs/', import.meta.url).href;
pdfjs.GlobalWorkerOptions.workerSrc = base + 'pdf.worker.min.mjs';
let worker;

export async function openPdf(data) {
  worker ??= new pdfjs.PDFWorker();
  const task = pdfjs.getDocument({
    data, worker,
    cMapUrl: base + 'cmaps/', cMapPacked: true,
    standardFontDataUrl: base + 'standard_fonts/',
    wasmUrl: base + 'wasm/', iccUrl: base + 'iccs/',
  });
  const doc = await task.promise;
  doc.close = () => task.destroy();
  return doc;
}

export const unitViewport = (page) => page.getViewport({ scale: 1 });

export async function renderToCanvas(page, width, { annotations = true } = {}) {
  const vp = page.getViewport({ scale: width / unitViewport(page).width });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(vp.width);
  canvas.height = Math.round(vp.height);
  await page.render({
    canvas, viewport: vp,
    annotationMode: annotations ? pdfjs.AnnotationMode.ENABLE : pdfjs.AnnotationMode.DISABLE,
  }).promise;
  return canvas;
}

// Safari frees canvas memory promptly only when the canvas is shrunk.
export function freeCanvas(canvas) {
  if (canvas) canvas.width = canvas.height = 0;
}

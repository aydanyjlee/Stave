// Turns picked files into library entries. The PDF bytes are stored untouched.
import * as db from './db.js';
import { openPdf, renderToCanvas, unitViewport, freeCanvas } from './pdf.js';
import { uid } from './ink.js';

export async function sha256(buf) {
  const d = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function describePdf(data) {
  const doc = await openPdf(data); // takes ownership of the buffer it is given
  try {
    const page = await doc.getPage(1);
    const v = unitViewport(page);
    const canvas = await renderToCanvas(page, 360);
    const thumb = canvas.toDataURL('image/jpeg', 0.72);
    freeCanvas(canvas);
    return { pages: doc.numPages, thumb, ratio: v.height / v.width };
  } finally { doc.close(); }
}

const isPdf = (f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);

// Folder uploads carry a path like "Sheets/Chopin/Nocturne.pdf"; the folder that
// directly holds the file becomes its folder here.
export function folderFromPath(path) {
  const parts = (path ?? '').split('/').filter(Boolean);
  return parts.length > 1 ? parts.at(-2) : '';
}

export async function importFiles(files, { folder = '', onProgress = () => {} } = {}) {
  const pdfs = [...files].filter(isPdf);
  const result = { added: [], duplicates: [], failed: [], ignored: files.length - pdfs.length };
  for (const [i, file] of pdfs.entries()) {
    const title = file.name.replace(/\.pdf$/i, '').replace(/_/g, ' ').trim() || 'Untitled';
    onProgress(i + 1, pdfs.length, title);
    try {
      const data = await file.arrayBuffer();
      const hash = await sha256(data);
      const twin = await db.findByHash(hash);
      if (twin) { result.duplicates.push(twin.title); continue; }
      const info = await describePdf(data.slice(0));
      const into = folderFromPath(file.webkitRelativePath) || folder;
      if (into) await db.addFolder(into);
      const sheet = { id: uid(), title, folder: into, hash, size: data.byteLength, addedAt: Date.now() + i / 1000, openedAt: 0, lastPage: 0, ...info };
      await db.addSheet(sheet, data);
      result.added.push(sheet);
    } catch (err) {
      console.error('import failed', file.name, err);
      const why = err.name === 'PasswordException' ? 'it needs a password'
        : err.name === 'QuotaExceededError' ? 'the iPad is out of storage'
        : err.name === 'InvalidPDFException' ? 'the file is damaged' : 'it could not be read';
      result.failed.push({ title, why });
    }
  }
  if (result.added.length) navigator.storage?.persist?.().catch(() => {});
  return result;
}

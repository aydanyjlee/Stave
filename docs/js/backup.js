// Backup and restore. A backup is an ordinary .zip: the original PDFs in their
// folders plus library.json, which holds titles, folders and all ink.
import * as db from './db.js';
import { safeName } from './export.js';

const table = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = table[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// Uncompressed zip: PDFs barely shrink, and this keeps memory use low.
export class ZipWriter {
  parts = []; dir = []; offset = 0;
  add(name, bytes) {
    const n = new TextEncoder().encode(name), crc = crc32(bytes);
    const common = (v, at) => {
      v.setUint16(at, 20, true); v.setUint16(at + 2, 0x0800, true); v.setUint16(at + 4, 0, true);
      v.setUint16(at + 6, 0, true); v.setUint16(at + 8, 0x21, true); v.setUint32(at + 10, crc, true);
      v.setUint32(at + 14, bytes.length, true); v.setUint32(at + 18, bytes.length, true); v.setUint16(at + 22, n.length, true);
    };
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); common(local, 4);
    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0, 0x02014b50, true); central.setUint16(4, 20, true); common(central, 6);
    central.setUint32(42, this.offset, true);
    this.parts.push(local.buffer, n, new Blob([bytes]));
    this.dir.push(central.buffer, n);
    this.offset += 30 + n.length + bytes.length;
  }
  finish() {
    const size = this.dir.reduce((a, p) => a + p.byteLength, 0), count = this.dir.length / 2;
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, count, true); end.setUint16(10, count, true);
    end.setUint32(12, size, true); end.setUint32(16, this.offset, true);
    return new Blob([...this.parts, ...this.dir, end.buffer], { type: 'application/zip' });
  }
}

// Returns Map(name -> Blob) without loading the whole file into memory.
export async function readZip(file) {
  const bad = () => new Error('This is not a Stave backup.');
  const tail = new DataView(await file.slice(Math.max(0, file.size - 65557)).arrayBuffer());
  let e = tail.byteLength - 22;
  while (e >= 0 && tail.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw bad();
  const start = tail.getUint32(e + 16, true);
  const dir = new DataView(await file.slice(start, start + tail.getUint32(e + 12, true)).arrayBuffer());
  const out = new Map();
  for (let p = 0; p + 46 <= dir.byteLength; ) {
    if (dir.getUint32(p, true) !== 0x02014b50) throw bad();
    const size = dir.getUint32(p + 20, true), n = dir.getUint16(p + 28, true), at = dir.getUint32(p + 42, true);
    if (dir.getUint16(p + 10, true) !== 0) throw new Error('This backup was re-compressed by another app. Use the original file.');
    const name = new TextDecoder().decode(new Uint8Array(dir.buffer, p + 46, n));
    const head = new DataView(await file.slice(at, at + 30).arrayBuffer());
    const from = at + 30 + head.getUint16(26, true) + head.getUint16(28, true);
    out.set(name, file.slice(from, from + size));
    p += 46 + n + dir.getUint16(p + 30, true) + dir.getUint16(p + 32, true);
  }
  return out;
}

export async function makeBackup({ withPdfs }, onProgress = () => {}) {
  const [sheets, ink, folders] = await Promise.all([db.allSheets(), db.allInk(), db.allFolders()]);
  const zip = new ZipWriter(), used = new Set();
  const list = [];
  for (const [i, s] of sheets.entries()) {
    const entry = { ...s };
    if (withPdfs) {
      onProgress(`Packing ${i + 1} of ${sheets.length}`);
      const stem = `pdfs/${s.folder ? safeName(s.folder) + '/' : ''}${safeName(s.title)}`;
      let name = `${stem}.pdf`;
      for (let k = 2; used.has(name.toLowerCase()); k++) name = `${stem} ${k}.pdf`;
      used.add(name.toLowerCase());
      zip.add(name, new Uint8Array(await db.getFile(s.id)));
      entry.file = name;
    }
    list.push(entry);
  }
  const doc = { app: 'stave', version: 1, savedAt: new Date().toISOString(), folders, sheets: list, ink };
  zip.add('library.json', new TextEncoder().encode(JSON.stringify(doc)));
  const day = new Date().toLocaleDateString('sv');
  return new File([zip.finish()], `Stave ${withPdfs ? 'backup' : 'markings'} ${day}.zip`, { type: 'application/zip' });
}

// Restoring only ever adds. Sheets are matched by the content of the PDF, and
// markings already on this iPad are kept alongside the ones in the backup.
export async function restoreBackup(file, onProgress = () => {}) {
  const zip = await readZip(file);
  const json = zip.get('library.json');
  const doc = json && JSON.parse(await json.text());
  if (doc?.app !== 'stave') throw new Error('This is not a Stave backup.');
  const result = { added: 0, matched: 0, missing: [] };
  for (const f of doc.folders) await db.addFolder(f);
  const inkBySheet = Map.groupBy ? Map.groupBy(doc.ink, (r) => r.sheetId) : doc.ink.reduce((m, r) => m.set(r.sheetId, [...(m.get(r.sheetId) ?? []), r]), new Map());
  for (const [i, { file: name, ...sheet }] of doc.sheets.entries()) {
    onProgress(`Restoring ${i + 1} of ${doc.sheets.length}`);
    let target = await db.findByHash(sheet.hash);
    if (target) result.matched++;
    else if (name && zip.has(name)) {
      target = sheet;
      await db.addSheet(sheet, await zip.get(name).arrayBuffer());
      result.added++;
    } else { result.missing.push(sheet.title); continue; }
    const records = inkBySheet.get(sheet.id) ?? [];
    if (!records.length) continue;
    const mine = new Map((await db.getInk(target.id)).map((r) => [r.page, r.items]));
    for (const r of records) {
      const have = mine.get(r.page) ?? [], ids = new Set(have.map((x) => x.id));
      await db.putInk(target.id, r.page, [...have, ...r.items.filter((x) => !ids.has(x.id))]);
    }
  }
  return result;
}

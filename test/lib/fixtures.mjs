// Test PDFs, engraved once and cached in test/output/fixtures.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { PDFDocument, degrees } from 'pdf-lib';
import { engrave, randomMei } from './score.mjs';

const dir = 'test/output/fixtures/';
export async function fixtures() {
  try { return JSON.parse(await readFile(dir + 'index.json')); } catch { /* build below */ }
  await mkdir(dir, { recursive: true });
  const b = await chromium.launch();
  const out = {};
  for (const [name, seed, measures] of [['Nocturne in G', 1, 150], ['Little Waltz', 2, 24], ['Étude No. 10', 3, 60]]) {
    const s = await engrave(b, randomMei(seed, { measures }), {});
    await writeFile(`${dir}${name}.pdf`, s.pdf);
    out[name] = { file: `${dir}${name}.pdf`, notes: s.notes, pages: s.pages };
  }
  await b.close();
  // Rotated and cropped pages: the kind that make markings shift in other apps.
  const doc = await PDFDocument.load(await readFile(out['Little Waltz'].file));
  const src = doc.getPage(0);
  src.setCropBox(37, 61, 480, 700);
  src.setRotation(degrees(90));
  await writeFile(`${dir}Cropped and Rotated.pdf`, await doc.save());
  out['Cropped and Rotated'] = { file: `${dir}Cropped and Rotated.pdf`, notes: [], pages: doc.getPageCount() };
  await writeFile(dir + 'index.json', JSON.stringify(out));
  return out;
}

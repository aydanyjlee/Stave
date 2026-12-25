// A full-size library plus scanned pages, timed in WebKit: npm run test:load
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { webkit } from 'playwright';
import { PDFDocument, PDFName } from 'pdf-lib';
import { serve } from '../../tools/serve.mjs';
import { fixtures } from '../lib/fixtures.mjs';

const fx = await fixtures(), dir = 'test/output/load/', N = 100;
await mkdir(dir, { recursive: true });
const src = await readFile(fx['Nocturne in G'].file), files = [];
for (let i = 0; i < N; i++) { files.push(`${dir}Piece ${i + 1}.pdf`); await writeFile(files[i], Buffer.concat([src, Buffer.from(`\n%${i}\n`)])); }

// A scan stored as JPEG 2000, which Safari itself can't show inside a canvas.
execFileSync('python', ['-c', `from PIL import Image
im=Image.open('test/output/score-1.png').convert('L'); im.save('${dir}scan.jp2', quality_mode='rates', quality_layers=[12]); print(im.size)`]);
const doc = await PDFDocument.create(), page = doc.addPage([595, 842]), jp2 = await readFile(dir + 'scan.jp2');
const ref = doc.context.register(doc.context.stream(jp2, { Type: 'XObject', Subtype: 'Image', Width: 1800, Height: 2547, Filter: 'JPXDecode' }));
page.node.setXObject(PDFName.of('Scan'), ref);
const cs = doc.context.stream('q 595 0 0 842 0 0 cm /Scan Do Q');
page.node.addContentStream(doc.context.register(cs));
await writeFile(dir + 'Old Scan.pdf', await doc.save());

const server = await serve(), b = await webkit.launch();
const ctx = await b.newContext({ viewport: { width: 820, height: 1180 }, deviceScaleFactor: 2, hasTouch: true });
const p = await ctx.newPage();
p.setDefaultTimeout(60000);
await p.goto(`http://localhost:${server.address().port}/?nosw`);
let t = Date.now();
await p.setInputFiles('#pick-files', [...files, dir + 'Old Scan.pdf']);
await p.waitForFunction((n) => document.querySelectorAll('.card').length === n, N + 1);
console.log(`import ${N + 1} sheets: ${((Date.now() - t) / 1000).toFixed(1)}s (${Math.round((Date.now() - t) / (N + 1))} ms each)`);
t = Date.now(); await p.reload(); await p.waitForFunction((n) => document.querySelectorAll('.card').length === n, N + 1);
console.log(`library ready after launch: ${Date.now() - t} ms`);
const search = await p.evaluate(() => { const i = document.getElementById('search'), t = performance.now(); i.value = 'piece 17'; i.dispatchEvent(new Event('input')); document.body.offsetHeight; return [Math.round(performance.now() - t), document.querySelectorAll('.card').length]; });
console.log(`search: ${search[0]} ms, ${search[1]} results`);
await p.fill('#search', 'old scan');
t = Date.now(); await p.locator('.card .open').click();
await p.waitForFunction(() => stave.reader.doc && !stave.reader.pumping && !stave.reader.wanted().length);
console.log(`open a scan: ${Date.now() - t} ms`);
const dark = await p.evaluate(() => { const c = document.querySelector('.base'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] < 110) n++; return n / (d.length / 4); });
console.log(`scan ink coverage: ${(dark * 100).toFixed(1)}%`);
assert.ok(dark > 0.02 && dark < 0.3, 'JPEG 2000 scan is drawn');
await b.close(); server.close();

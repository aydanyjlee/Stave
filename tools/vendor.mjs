// Copies the browser builds of our two libraries into docs/vendor so the
// published site needs no build step and works fully offline.
import { cp, mkdir, rm, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const from = (p) => path.join(root, 'node_modules', p);
const to = (p) => path.join(root, 'docs/vendor', p);

await rm(to(''), { recursive: true, force: true });
await mkdir(to('pdfjs'), { recursive: true });

// The "legacy" build carries polyfills for older Safari versions.
for (const f of ['pdf.min.mjs', 'pdf.worker.min.mjs']) {
  await cp(from(`pdfjs-dist/legacy/build/${f}`), to(`pdfjs/${f}`));
}
await cp(from('pdfjs-dist/LICENSE'), to('pdfjs/LICENSE'));
for (const d of ['cmaps', 'standard_fonts', 'iccs']) {
  await cp(from(`pdfjs-dist/${d}`), to(`pdfjs/${d}`), { recursive: true });
}
// Image decoders for scanned scores. QuickJS (PDF form scripting) is not needed.
await mkdir(to('pdfjs/wasm'));
for (const f of await readdir(from('pdfjs-dist/wasm'))) {
  if (!/quickjs/i.test(f)) await cp(from(`pdfjs-dist/wasm/${f}`), to(`pdfjs/wasm/${f}`));
}
await cp(from('pdf-lib/dist/pdf-lib.esm.min.js'), to('pdf-lib.esm.min.js'));
await cp(from('pdf-lib/LICENSE.md'), to('pdf-lib.LICENSE.md'));
console.log('vendored');

// Measures tap-to-letter accuracy: node test/lib/note-accuracy.mjs
// Taps are deliberately sloppy (about 2 px off on the iPad) and half of the
// runs are degraded to look like a crooked, noisy scan.
import { chromium, webkit } from 'playwright';
import { serve } from '../../tools/serve.mjs';
import { engrave, randomMei } from './score.mjs';

const server = await serve();
const url = `http://localhost:${server.address().port}/`;
const [cr, wk] = await Promise.all([chromium.launch(), webkit.launch()]);

const cases = [
  { font: 'Leipzig', key: '0' }, { font: 'Bravura', key: '3f' }, { font: 'Leipzig', key: '4s' },
  { font: 'Bravura', key: '2s', lhTreble: true }, { font: 'Leipzig', key: '1f', scale: 115 }, { font: 'Bravura', key: '0', scale: 78 },
];
export async function measure() {
  const scores = [];
  for (const [i, c] of cases.entries()) {
    scores.push({ ...c, ...(await engrave(cr, randomMei(100 + i, { measures: 26, ...c }), c)) });
  }
  return Promise.all(scores.flatMap((s) => [false, true].map(async (scan) => {
    const page = await wk.newPage();
    await page.route('**/blank', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
    await page.goto(url + 'blank');
    const out = await page.evaluate(async ({ b64, notes, scan }) => {
      const pdfjs = await import('/vendor/pdfjs/pdf.min.mjs');
      pdfjs.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.min.mjs';
      const { binarize, readNote } = await import('/js/staff.js');
      const doc = await pdfjs.getDocument({ data: Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)) }).promise;
      const pg = await doc.getPage(1), W = 1800;
      const vp = pg.getViewport({ scale: W / pg.getViewport({ scale: 1 }).width });
      let cv = document.createElement('canvas'); cv.width = W; cv.height = Math.round(vp.height);
      await pg.render({ canvas: cv, viewport: vp }).promise;
      let rot = 0; const H = cv.height;
      if (scan) {
        rot = 0.011;
        const c2 = document.createElement('canvas'); c2.width = W; c2.height = H;
        const x = c2.getContext('2d'); x.fillStyle = '#e6e2d8'; x.fillRect(0, 0, W, H);
        x.translate(W / 2, H / 2); x.rotate(rot); x.translate(-W / 2, -H / 2);
        x.globalCompositeOperation = 'multiply'; x.globalAlpha = 0.85; 
        for (const [ox, oy] of [[0, 0], [0.8, 0.4]]) x.drawImage(cv, ox, oy);
        cv = c2;
      }
      const im = cv.getContext('2d').getImageData(0, 0, W, H);
      let s = 7; const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
      if (scan) for (let i = 0; i < im.data.length; i += 4) { const n = (rnd() - 0.5) * 70; for (let k = 0; k < 3; k++) im.data[i + k] += n; }
      const img = binarize(im.data, W, H);
      const g = () => Math.sqrt(-2 * Math.log(rnd() + 1e-9)) * Math.cos(6.2832 * rnd());
      const wrong = []; let ok = 0, sure = 0, sureOk = 0, ms = 0;
      for (const n of notes) {
        let x = n.x * W, y = n.y * W;
        if (rot) { const dx = x - W / 2, dy = y - H / 2; x = W / 2 + dx * Math.cos(rot) - dy * Math.sin(rot); y = H / 2 + dx * Math.sin(rot) + dy * Math.cos(rot); }
        const t0 = performance.now();
        const res = readNote(img, x + g() * 4.4, y + g() * 4.4);
        ms += performance.now() - t0;
        const good = res?.letter === n.letter;
        if (good) ok++; else wrong.push({ x: Math.round(x), y: Math.round(y), want: n.letter, got: res && { l: res.letter, c: res.clef, step: res.step, sure: res.sure, p: +res.p.toFixed(1), dx: Math.round(res.x - x), dy: Math.round(res.y - y) } });
        if (res?.sure) { sure++; if (good) sureOk++; }
      }
      return { n: notes.length, ok, sure, sureOk, ms: ms / notes.length, wrong, png: cv.toDataURL('image/png') };
    }, { b64: s.pdf.toString('base64'), notes: s.notes.filter((n) => n.page === 0), scan });
    await page.close();
    return { name: `${s.font} key ${s.key}${s.lhTreble ? ' LH treble' : ''}${s.scale ? ' small' : ''}${scan ? ' SCAN' : ''}`, ...out };
  })));
}
const t = Date.now();
const res = await measure();
const { writeFile } = await import('node:fs/promises');
for (const [i, r] of res.entries()) {
  console.log(`${r.name.padEnd(34)} ${r.ok}/${r.n} ${(100 * r.ok / r.n).toFixed(1)}%  sure ${r.sure} (${(100 * r.sureOk / (r.sure || 1)).toFixed(1)}% right)  ${r.ms.toFixed(0)} ms/tap`);
  if (process.argv.includes('-v')) for (const w of r.wrong.slice(0, 8)) console.log('   ', JSON.stringify(w));
  await writeFile(`test/output/score-${i}.png`, Buffer.from(r.png.split(',')[1], 'base64'));
}
const sum = (k) => res.reduce((a, r) => a + r[k], 0);
console.log(`TOTAL ${sum('ok')}/${sum('n')} = ${(100 * sum('ok') / sum('n')).toFixed(2)}%   when sure: ${(100 * sum('sureOk') / sum('sure')).toFixed(2)}%   ${((Date.now() - t) / 1000).toFixed(0)}s`);
await Promise.all([cr.close(), wk.close()]);
server.close();
if (sum('ok') / sum('n') < 0.96) { console.log('Below the 96% floor'); process.exitCode = 1; }

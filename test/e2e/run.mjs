// End-to-end tests in WebKit, Safari's engine, at the size of an iPad (A16).
//   node test/e2e/run.mjs [filter]
// Each test has its own browser profile, so they run side by side.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { webkit } from 'playwright';
import { serve } from '../../tools/serve.mjs';
import { fixtures } from '../lib/fixtures.mjs';

const PORTRAIT = { width: 820, height: 1180 }, LANDSCAPE = { width: 1180, height: 820 };
const filter = process.argv[2] ?? '';
const fx = await fixtures();
await mkdir('test/output/shots', { recursive: true });
const server = await serve();
const url = `http://localhost:${server.address().port}/`;
const browser = await webkit.launch();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const tests = [];
const test = (name, fn) => tests.push({ name, fn });

class App {
  constructor(page) { this.page = page; }
  async add(...names) {
    await this.page.setInputFiles('#pick-files', names.map((n) => fx[n].file));
    await this.page.waitForFunction((n) => document.querySelectorAll('.card').length >= n, names.length);
  }
  async open(name) {
    await this.page.locator('.card .open', { hasText: name }).click();
    await this.settled();
  }
  settled() {
    return this.page.waitForFunction(() => { const r = stave.reader; return r.doc && r.views.size && !r.commit && !r.pumping && !r.wanted().length; }, null, { timeout: 20000 });
  }
  state() {
    return this.page.evaluate(() => { const r = stave.reader; return { page: r.page + 1, half: r.half, z: r.z, count: r.count, ink: Object.fromEntries([...r.ink].map(([k, v]) => [k + 1, v.length])) }; });
  }
  // Plays a real-time pointer gesture. tracks: [{ type, pts: [[x, y], ...] }]
  gesture(tracks, step = 12) {
    return this.page.evaluate(async ({ tracks, step }) => {
      const stage = document.getElementById('stage');
      const fire = (kind, t, id, [x, y]) => stage.dispatchEvent(new PointerEvent(kind, {
        bubbles: true, cancelable: true, pointerId: id, pointerType: t.type, clientX: x, clientY: y, button: 0,
        pressure: t.pressure ?? (t.type === 'pen' ? 0 : 0.5), width: t.type === 'pen' ? 1 : 40, height: t.type === 'pen' ? 1 : 40,
      }));
      const n = Math.max(...tracks.map((t) => t.pts.length));
      tracks.forEach((t, k) => fire('pointerdown', t, 100 + k, t.pts[0]));
      for (let i = 1; i < n; i++) {
        await new Promise((r) => setTimeout(r, step));
        tracks.forEach((t, k) => t.pts[i] && fire('pointermove', t, 100 + k, t.pts[i]));
      }
      tracks.forEach((t, k) => fire('pointerup', t, 100 + k, t.pts.at(-1)));
    }, { tracks, step });
  }
  line(a, b, n = 10) { return Array.from({ length: n + 1 }, (_, i) => [a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n]); }
  swipe(from, to, y = 600, n = 8) { return this.gesture([{ type: 'touch', pts: this.line([from, y], [to, y], n) }]); }
  tap(x, y = 600) { return this.gesture([{ type: 'touch', pts: [[x, y]] }]); }
  // Screen point for a position on a page in ink units.
  spot(pageNo, x, y) {
    return this.page.evaluate(([i, x, y]) => {
      const b = document.querySelector(`.page[data-page="${i}"]`).getBoundingClientRect();
      return [b.left + x * b.width, b.top + y * b.width];
    }, [pageNo, x, y]);
  }
  async pen(pageNo, pts) {
    const out = [];
    for (const [x, y] of pts) out.push(await this.spot(pageNo, x, y));
    await this.gesture([{ type: 'pen', pts: out }]);
  }
  tool(name) { return this.page.locator(`[data-tool=${name}]`).click(); }
  shot(name) { return this.page.screenshot({ path: `test/output/shots/${name}.png` }); }
  // Bounding box of ink on a page, in page units, measured from actual pixels.
  inkBox(pageNo) {
    return this.page.evaluate((i) => {
      const c = document.querySelector(`.page[data-page="${i}"] canvas.ink`);
      if (!c) return null;
      const { width: w, height: h } = c, d = c.getContext('2d').getImageData(0, 0, w, h).data;
      let x0 = w, y0 = h, x1 = 0, y1 = 0;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (d[(y * w + x) * 4 + 3] > 120) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
      return [x0 / w, y0 / w, x1 / w, y1 / w];
    }, pageNo);
  }
}
const near = (a, b, tol, msg) => { assert.ok(a && b, `${msg}: missing`); a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) <= tol, `${msg}: ${a.map((n) => n.toFixed(4))} vs ${b.map((n) => n.toFixed(4))}`)); };
const MARK = [[0.3, 0.3], [0.42, 0.36], [0.5, 0.31], [0.61, 0.44]];

test('library: import, duplicates, search, folders, rename, delete', async (app, page) => {
  await app.shot('library-empty');
  await app.add('Nocturne in G', 'Little Waltz', 'Étude No. 10');
  await page.setInputFiles('#pick-files', [fx['Little Waltz'].file]);
  await page.locator('#toast', { hasText: 'already in your library' }).waitFor();
  assert.equal(await page.locator('.card').count(), 3);
  await page.fill('#search', 'etude');
  assert.deepEqual(await page.locator('.card .name').allTextContents(), ['Étude No. 10'], 'search ignores accents');
  await page.fill('#search', '');
  await page.click('[data-sort=name]');
  assert.deepEqual(await page.locator('.card .name').allTextContents(), ['Étude No. 10', 'Little Waltz', 'Nocturne in G']);
  await page.click('.folder.new');
  await page.fill('dialog input', 'Chopin');
  await page.click('dialog .main');
  await page.locator('#shelf-title', { hasText: 'Chopin' }).waitFor();
  await page.locator('.folder', { hasText: 'All sheets' }).click();
  await page.click('#select');
  await page.locator('.card .open', { hasText: 'Nocturne' }).click();
  await page.locator('.card .open', { hasText: 'Étude' }).click();
  await app.shot('library-select');
  await page.click('#select-move');
  await page.locator('dialog label', { hasText: 'Chopin' }).click();
  await page.click('dialog .main');
  await page.locator('.folder', { hasText: 'Chopin' }).locator('small', { hasText: '2' }).waitFor();
  await app.shot('library');
  await page.locator('.card', { hasText: 'Little Waltz' }).locator('.more').click();
  await page.locator('.menu button', { hasText: 'Rename' }).click();
  await page.fill('dialog input', 'Waltz in A');
  await page.click('dialog .main');
  await page.locator('.card .name', { hasText: 'Waltz in A' }).waitFor();
  await page.locator('.card', { hasText: 'Waltz in A' }).locator('.more').click();
  await page.locator('.menu button', { hasText: 'Delete' }).click();
  await page.click('dialog .danger');
  await page.waitForFunction(() => document.querySelectorAll('.card').length === 2);
  await page.reload();
  await page.waitForFunction(() => document.querySelectorAll('.card').length === 2);
});

test('damaged and non-PDF files are reported, not fatal', async (app, page) => {
  await page.setInputFiles('#pick-files', [
    { name: 'broken.pdf', mimeType: 'application/pdf', buffer: Buffer.from('not really a pdf') },
    { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hi') },
  ]);
  await page.locator('dialog', { hasText: 'broken: the file is damaged' }).waitFor();
  await page.click('dialog .main');
});

test('one swipe turns exactly one page', async (app) => {
  await app.add('Nocturne in G');
  await app.open('Nocturne');
  await app.shot('reader');
  const at = async (n, why) => { await app.settled(); assert.equal((await app.state()).page, n, why); };
  await app.swipe(700, 120); await at(2, 'long swipe');
  await app.swipe(500, 430, 600, 3); await at(3, 'short flick');
  await app.gesture([{ type: 'touch', pts: [...app.line([500, 600], [420, 600], 5), ...Array(12).fill([420, 600])] }], 25); await at(3, 'small slow drag springs back');
  await app.gesture([{ type: 'touch', pts: app.line([790, 600], [10, 600], 3) }], 6); await at(4, 'violent swipe is still one page');
  await app.swipe(120, 700); await at(3, 'swipe back');
  for (let i = 0; i < 2; i++) await app.swipe(120, 700);
  await at(1, 'two swipes in quick succession');
  await app.swipe(120, 700); await at(1, 'stops at the first page');
  const { count } = await app.state();
  for (let i = 0; i < count + 1; i++) await app.swipe(600, 300, 600, 4);
  await at(count, 'rapid swipes to the end, one page each, then stops');
});

test('edge taps turn pages, centre tap hides the tools', async (app, page) => {
  await app.add('Nocturne in G');
  await app.open('Nocturne');
  await app.tap(780); await app.settled();
  assert.equal((await app.state()).page, 2);
  await app.tap(40); await app.settled();
  assert.equal((await app.state()).page, 1);
  await app.tap(410);
  await page.locator('#reader.bare').waitFor();
  await wait(250); await app.shot('reader-bare');
  assert.equal((await app.state()).page, 1);
  await page.click('#chip');
  await page.locator('#reader:not(.bare)').waitFor();
});

test('half-page turns', async (app, page) => {
  await app.add('Nocturne in G');
  await app.open('Nocturne');
  await page.click('#view-options');
  await wait(100); await app.shot('view-options');
  await page.locator('#view-panel .switch', { hasText: 'Half-page' }).click();
  const at = async (n, half, why) => { await app.settled(); const s = await app.state(); assert.deepEqual([s.page, s.half], [n, half], why); };
  await app.tap(780); await at(1, true, 'first tap shows the top of page 2');
  await app.shot('half-turn');
  // Writing in the top half must land on page 2, in the bottom half on page 1.
  await app.gesture([{ type: 'pen', pts: app.line([300, 200], [400, 260]) }]);
  await app.gesture([{ type: 'pen', pts: app.line([300, 800], [400, 860]) }]);
  assert.deepEqual((await app.state()).ink, { 1: 1, 2: 1 });
  await wait(500); // touches right after writing count as a palm
  await app.tap(780); await at(2, false, 'second tap completes the turn');
  await app.tap(40); await at(1, true, 'back by half');
  await app.tap(40); await at(1, false, 'back to the full page');
  await app.swipe(700, 120); await at(2, false, 'a swipe still turns a full page');
  await app.tap(780); await at(2, true);
  await app.swipe(700, 120); await at(3, false, 'swipe completes a half turn');
});

test('two pages side by side in landscape', async (app, page) => {
  await app.add('Nocturne in G');
  await app.open('Nocturne');
  await page.setViewportSize(LANDSCAPE);
  await wait(200); await app.settled();
  await app.shot('two-pages');
  const [a, b] = await page.evaluate(() => [1, 2].map((i) => { const r = document.querySelector(`.page[data-page="${i}"]`).getBoundingClientRect(); return [r.left, r.right, r.top, r.bottom].map(Math.round); }));
  assert.ok(a[0] >= 0 && b[1] <= 1180 && Math.abs(a[1] - b[0]) <= 1, `pages meet in the middle ${a} ${b}`);
  await app.swipe(900, 200, 400); await app.settled();
  assert.equal((await app.state()).page, 3, 'a swipe moves two pages');
  await page.click('#view-options');
  await page.locator('#view-panel .switch', { hasText: 'Two pages' }).click();
  await app.settled();
  await app.swipe(900, 200, 400); await app.settled();
  assert.equal((await app.state()).page, 4, 'single pages when switched off');
});

test('ink stays put through rotation, zoom and reopening', async (app, page) => {
  await app.add('Nocturne in G');
  await app.open('Nocturne');
  await app.pen(1, MARK);
  const first = await app.inkBox(1);
  near([first[0], first[2]], [0.3, 0.61], 0.004, 'drawn where the Pencil was');
  await app.shot('ink');
  await page.setViewportSize(LANDSCAPE); await wait(200); await app.settled();
  near(await app.inkBox(1), first, 0.003, 'after rotating');
  await page.setViewportSize(PORTRAIT); await wait(200); await app.settled();
  await app.gesture([{ type: 'touch', pts: app.line([380, 500], [180, 300]) }, { type: 'touch', pts: app.line([440, 560], [640, 760]) }]);
  await wait(300); await app.settled();
  assert.ok((await app.state()).z > 2, 'pinch zooms');
  near(await app.inkBox(1), first, 0.003, 'while zoomed');
  await app.shot('zoomed');
  // Writing while zoomed must also land under the Pencil.
  const p = await app.spot(1, 0.45, 0.5), q = await app.spot(1, 0.5, 0.52);
  await app.gesture([{ type: 'pen', pts: app.line(p, q) }]);
  const second = await page.evaluate(() => stave.reader.ink.get(0)[1].p);
  near([second[0], second[1], second.at(-3), second.at(-2)], [0.45, 0.5, 0.5, 0.52], 0.002, 'zoomed writing');
  await page.click('#undo');
  await page.click('#fit'); await app.settled();
  await page.click('#close');
  await page.reload();
  await app.open('Nocturne');
  near(await app.inkBox(1), first, 0.003, 'after closing and reopening');
});

for (const name of ['Little Waltz', 'Cropped and Rotated']) {
  test(`exported PDF matches the screen: ${name}`, async (app, page) => {
    await app.add(name);
    await app.open(name.split(' ')[0]);
    await app.pen(1, MARK);
    await app.tool('hl');
    await app.pen(1, [[0.2, 0.5], [0.7, 0.5]]);
    await app.tool('note');
    await app.pen(1, [[0.33, 0.62]]);
    await wait(400);
    if (await page.locator('#letters').isVisible()) await page.locator('#letters button', { hasText: 'G' }).click();
    const res = await page.evaluate(async () => {
      const { exportPdf } = await import('/js/export.js');
      const { openPdf, renderToCanvas } = await import('/js/pdf.js');
      const r = stave.reader, el = document.querySelector('.page[data-page="1"]');
      await r.saving;
      const file = await exportPdf(r.sheet);
      const doc = await openPdf(await file.arrayBuffer());
      const out = await renderToCanvas(await doc.getPage(1), 1200);
      const screen = document.createElement('canvas'); screen.width = 1200; screen.height = out.height;
      const x = screen.getContext('2d');
      for (const c of el.querySelectorAll('canvas')) { x.globalCompositeOperation = c.className === 'hl' ? 'multiply' : 'source-over'; x.drawImage(c, 0, 0, 1200, out.height); }
      const a = x.getImageData(0, 0, 1200, out.height).data, b = out.getContext('2d').getImageData(0, 0, 1200, out.height).data;
      // Compare 4 px blocks so antialiasing differences don't count.
      let bad = 0, inked = 0;
      for (let y = 0; y + 4 <= out.height; y += 4) for (let X = 0; X < 1200; X += 4) {
        let d = 0, col = 0;
        for (let k = 0; k < 3; k++) { let s = 0, t = 0; for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) { const o = ((y + j) * 1200 + X + i) * 4 + k; s += a[o]; t += b[o]; } d = Math.max(d, Math.abs(s - t) / 16); }
        const o = ((y + 2) * 1200 + X + 2) * 4; col = Math.max(a[o], a[o + 1], a[o + 2]) - Math.min(a[o], a[o + 1], a[o + 2]);
        if (col > 60) inked++; if (d > 70) bad++;
      }
      return { bad, inked, flattened: !!file.note, name: file.name, url: out.toDataURL() };
    });
    const { writeFile } = await import('node:fs/promises');
    await writeFile(`test/output/shots/export-${name.split(' ')[0]}.png`, Buffer.from(res.url.split(',')[1], 'base64'));
    assert.equal(res.flattened, false);
    assert.ok(res.inked > 300, `ink is visible (${res.inked})`);
    assert.ok(res.bad <= 6, `${res.bad} blocks differ`);
  });
}

test('a resting palm never turns pages or draws', async (app) => {
  await app.add('Nocturne in G');
  await app.open('Nocturne');
  const s = await app.spot(1, 0.3, 0.4), t = await app.spot(1, 0.6, 0.5);
  // palm lands first and slides, Pencil writes, palm lifts afterwards near the edge
  await app.page.evaluate(async ([s, t]) => {
    const st = document.getElementById('stage'), go = (k, id, type, x, y) => st.dispatchEvent(new PointerEvent(k, { bubbles: true, cancelable: true, pointerId: id, pointerType: type, clientX: x, clientY: y, width: 40, height: 40, pressure: 0.4 }));
    const w = (ms) => new Promise((r) => setTimeout(r, ms));
    go('pointerdown', 1, 'touch', 760, 900); await w(20); go('pointermove', 1, 'touch', 730, 905); await w(20);
    go('pointerdown', 2, 'pen', ...s);
    for (let i = 1; i <= 8; i++) { await w(8); go('pointermove', 2, 'pen', s[0] + ((t[0] - s[0]) * i) / 8, s[1] + ((t[1] - s[1]) * i) / 8); go('pointermove', 1, 'touch', 730 - i * 20, 905); }
    go('pointerdown', 3, 'touch', 780, 700); await w(10);
    go('pointerup', 2, 'pen', ...t); go('pointerup', 3, 'touch', 780, 700); go('pointerup', 1, 'touch', 560, 905);
    await w(60); go('pointerdown', 4, 'touch', 790, 800); await w(30); go('pointerup', 4, 'touch', 790, 800);
  }, [s, t]);
  await app.settled();
  const st = await app.state();
  assert.equal(st.page, 1); assert.deepEqual(st.ink, { 1: 1 });
  assert.equal(await app.page.evaluate(() => stave.reader.offset), 0);
  await wait(500); await app.tap(780); await app.settled();
  assert.equal((await app.state()).page, 2, 'taps work again afterwards');
});

test('eraser, undo, redo, clear page', async (app, page) => {
  await app.add('Nocturne in G');
  await app.open('Nocturne');
  await app.pen(1, MARK);
  await app.pen(1, [[0.3, 0.7], [0.6, 0.7]]);
  const n = async () => (await app.state()).ink[1] ?? 0;
  assert.equal(await n(), 2);
  await app.tool('erase');
  await app.pen(1, [[0.45, 0.66], [0.45, 0.74]]);
  assert.equal(await n(), 1, 'only the crossed stroke goes');
  await page.click('#undo'); assert.equal(await n(), 2);
  await page.click('#redo'); assert.equal(await n(), 1);
  await page.click('#options .text'); assert.equal(await n(), 0);
  assert.equal(await app.inkBox(1), null);
  await page.locator('#toast button', { hasText: 'Undo' }).click(); assert.equal(await n(), 1);
  // Undo for a page that is no longer visible goes back to it first.
  await app.swipe(700, 120); await app.settled();
  await page.click('#undo'); await app.settled();
  const s = await app.state();
  assert.equal(s.page, 1); assert.equal(s.ink[1], 2);
});

test('note names: tap, correct, move, remove', async (app, page) => {
  await app.add('Little Waltz');
  await app.open('Waltz');
  await app.tool('note');
  const notes = fx['Little Waltz'].notes.filter((k) => k.page === 0);
  const alone = notes.filter((k) => !notes.some((o) => o !== k && Math.hypot(o.x - k.x, o.y - k.y) < 0.02)).slice(0, 24);
  let right = 0;
  for (const k of alone) {
    await app.pen(1, [[k.x + 0.0012, k.y - 0.0012]]);
    await page.waitForFunction((c) => (stave.reader.ink.get(0) ?? []).length === c, alone.indexOf(k) + 1);
    if (await page.evaluate(() => stave.reader.ink.get(0).at(-1).l) === k.letter) right++;
    if (await page.locator('#letters').isVisible()) await page.evaluate(() => { document.getElementById('letters').hidden = true; });
  }
  await app.shot('note-names');
  assert.ok(right >= alone.length - 1, `${right}/${alone.length} correct`);
  const last = () => page.evaluate(() => stave.reader.ink.get(0).at(-1));
  let l = await last();
  await app.pen(1, [[l.x, l.y]]);
  await page.locator('#letters').waitFor();
  await app.shot('letter-picker');
  await page.locator('#letters [aria-label=Sharp]').click();
  assert.equal((await last()).a, '#');
  await page.locator('#letters button', { hasText: /^B$/ }).click();
  assert.equal((await last()).l, 'B');
  l = await last();
  await app.pen(1, [[l.x, l.y], [l.x + 0.02, l.y + 0.01], [l.x + 0.05, l.y + 0.02]]);
  const moved = await last();
  near([moved.x, moved.y], [l.x + 0.05, l.y + 0.02], 0.003, 'dragged');
  await app.pen(1, [[moved.x, moved.y]]);
  await page.locator('#letters [aria-label="Remove letter"]').click();
  assert.equal((await app.state()).ink[1], alone.length - 1);
});

test('backup and restore keep every marking', async (app, page) => {
  await app.add('Little Waltz', 'Étude No. 10');
  await app.open('Waltz');
  await app.pen(1, MARK);
  await page.click('#close');
  const res = await page.evaluate(async () => {
    const db = await import('/js/db.js'), b = await import('/js/backup.js');
    const full = await b.makeBackup({ withPdfs: true }), light = await b.makeBackup({ withPdfs: false });
    const before = await db.allInk(), bytes = (await db.getFile(before[0].sheetId)).byteLength;
    for (const s of await db.allSheets()) await db.deleteSheet(s.id);
    const gone = (await db.allInk()).length;
    const none = await b.restoreBackup(light);
    const r1 = await b.restoreBackup(full);
    const after = await db.allInk(), again = await b.restoreBackup(full);
    return { gone, none, r1, again, same: JSON.stringify(before) === JSON.stringify(after), still: JSON.stringify(await db.allInk()) === JSON.stringify(after), okBytes: (await db.getFile(before[0].sheetId)).byteLength === bytes, sizes: [full.size, light.size] };
  });
  assert.equal(res.gone, 0); assert.equal(res.none.missing.length, 2); assert.equal(res.r1.added, 2);
  assert.ok(res.same && res.still && res.okBytes, JSON.stringify(res));
  assert.equal(res.again.matched, 2);
});

test('toolbars never cover the page', async (app, page) => {
  await app.add('Nocturne in G');
  await app.open('Nocturne');
  const check = async (where) => {
    for (const t of ['pen', 'hl', 'erase', 'note']) {
      await app.tool(t);
      const r = await page.evaluate(() => {
        const q = (s) => document.querySelector(s).getBoundingClientRect(), p = q('.page[data-page="1"]'), d = q('#dock');
        return { gap: [p.top - q('#topbar').bottom, d.top - p.bottom], redo: d.right - q('#redo').right, over: document.querySelector('#dock').scrollWidth - document.querySelector('#dock').clientWidth };
      });
      assert.ok(r.gap.every((g) => g >= 0) && r.redo >= 0 && r.over <= 0, `${where} ${t}: ${JSON.stringify(r)}`);
    }
  };
  await check('portrait');
  await app.shot('dock-note');
  await page.setViewportSize(LANDSCAPE); await wait(200); await app.settled();
  await check('landscape');
  await app.tap(590, 400); await app.settled();
  const h = await page.evaluate(() => document.querySelector('.page[data-page="1"]').getBoundingClientRect().height);
  assert.ok(Math.abs(h - 820) < 2, `full height once hidden (${h})`);
  await app.shot('two-pages-bare');
});

test('install screen and dark mode', async (app, page) => {
  await app.add('Nocturne in G', 'Little Waltz');
  await page.emulateMedia({ colorScheme: 'dark' });
  await app.shot('dark-library');
  await app.open('Nocturne');
  await app.shot('dark-reader');
  await page.emulateMedia({ colorScheme: 'light' });
  await page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: false }));
  await page.reload();
  await page.locator('#install').waitFor();
  await app.shot('install');
});

test('works offline after the first visit', async (app, page) => {
  const own = await serve(), home = `http://localhost:${own.address().port}/`;
  await page.goto(home);
  await page.locator('#toast', { hasText: 'works without internet' }).waitFor({ timeout: 30000 });
  await page.goto(home);
  await app.add('Little Waltz');
  own.close(); own.closeAllConnections(); // the network is now really gone
  await page.goto(home);
  await app.open('Waltz');
  await app.pen(1, MARK);
  const size = await page.evaluate(() => import('/js/export.js').then((m) => m.exportPdf(stave.reader.sheet)).then((f) => f.size));
  assert.ok(size > 10000);
});

// ---------- runner ----------
const todo = tests.filter((t) => t.name.toLowerCase().includes(filter.toLowerCase()));
let failed = 0;
async function runOne({ name, fn }) {
  const ctx = await browser.newContext({ viewport: PORTRAIT, deviceScaleFactor: 2, hasTouch: true });
  const page = await ctx.newPage(), errors = [], t = Date.now();
  page.setDefaultTimeout(12000);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  try {
    await page.goto(url + '?nosw');
    await Promise.race([fn(new App(page), page, ctx), wait(60000).then(() => { throw new Error('timed out after 60 s'); })]);
    const real = errors.filter((e) => !/import failed broken/.test(e) && !(name.includes('offline') && /sw\.js|Failed to load/i.test(e)));
    assert.deepEqual(real, [], 'no errors logged');
    console.log(`ok    ${name} (${((Date.now() - t) / 1000).toFixed(1)}s)`);
  } catch (err) {
    failed++;
    await page.screenshot({ path: `test/output/shots/FAIL-${name.replace(/\W+/g, '-').slice(0, 40)}.png` }).catch(() => {});
    console.log(`FAIL  ${name}\n      ${String(err.message).split('\n').slice(0, 6).join('\n      ')}${errors.length ? '\n      page: ' + errors.slice(0, 3).join(' | ') : ''}`);
  }
  await ctx.close();
}
const queue = [...todo];
await Promise.all(Array.from({ length: 4 }, async () => { while (queue.length) await runOne(queue.shift()); }));
await browser.close();
server.close();
console.log(`${todo.length - failed}/${todo.length} passed`);
process.exit(failed ? 1 : 0);

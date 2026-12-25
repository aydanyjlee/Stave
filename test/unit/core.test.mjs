import test from 'node:test';
import assert from 'node:assert/strict';
import { newStroke, addPoint, segment, hits, labelLayout, pointCount } from '../../docs/js/ink.js';
import { ZipWriter, readZip, crc32 } from '../../docs/js/backup.js';
import { inkMatrix, safeName } from '../../docs/js/export.js';
import { folderFromPath } from '../../docs/js/importer.js';
import { letterFor, findStaves, readNote, placeLabel } from '../../docs/js/staff.js';

test('strokes: a Pencil without pressure draws at normal width', () => {
  const s = newStroke('pen', '#000000', 0.002);
  addPoint(s, 0.1, 0.1, 0); addPoint(s, 0.2, 0.1, 0);
  assert.equal(addPoint(s, 0.20001, 0.1, 0), false, 'near-duplicate points are dropped');
  assert.equal(pointCount(s), 2);
  assert.ok(Math.abs(segment(s, 0).w - 0.002) < 1e-9);
});
test('strokes: neighbouring segments join up', () => {
  const s = newStroke('pen', '#000000', 0.002);
  for (const [x, y] of [[0, 0], [0.1, 0.05], [0.2, 0], [0.3, 0.1]]) addPoint(s, x, y, 0.5);
  for (let i = 0; i < 3; i++) {
    const a = segment(s, i), b = segment(s, i + 1);
    assert.deepEqual([a.x1, a.y1], [b.x0, b.y0]);
  }
});
test('eraser hits strokes between points and labels', () => {
  const s = newStroke('pen', '#000000', 0.002);
  addPoint(s, 0.1, 0.5, 0.5); addPoint(s, 0.9, 0.5, 0.5);
  assert.ok(hits(s, 0.5, 0.505, 0.01)); assert.ok(!hits(s, 0.5, 0.52, 0.01));
  const l = { t: 'note', l: 'C', a: '#', x: 0.5, y: 0.5, s: 0.02 };
  assert.ok(hits(l, 0.505, 0.5, 0)); assert.ok(!hits(l, 0.6, 0.5, 0));
  assert.ok(labelLayout(l).w > labelLayout({ ...l, a: '' }).w);
});
test('zip round trip with unicode names', async () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  const z = new ZipWriter();
  z.add('pdfs/Étude/夜曲.pdf', new Uint8Array([1, 2, 3])); z.add('library.json', new TextEncoder().encode('{}'));
  const out = await readZip(z.finish());
  assert.deepEqual([...out.keys()], ['pdfs/Étude/夜曲.pdf', 'library.json']);
  assert.deepEqual([...new Uint8Array(await out.get('pdfs/Étude/夜曲.pdf').arrayBuffer())], [1, 2, 3]);
  await assert.rejects(readZip(new Blob(['nope, not a zip file at all'])), /not a Stave backup/);
});
test('ink matrix handles a cropped page turned 90 degrees', () => {
  // viewport of a 480 x 700 crop at (37, 61), rotated clockwise: screen is 700 wide
  const vp = { width: 700, convertToPdfPoint: (x, y) => [37 + y, 61 + x] };
  const [a, b, c, d, e, f] = inkMatrix(vp), at = (x, y) => [a * x + c * y + e, b * x + d * y + f];
  assert.deepEqual(at(0, 0), [37, 61]); assert.deepEqual(at(1, 0), [37, 761]); assert.deepEqual(at(0.5, 0.25), [212, 411]);
});
test('names and folders', () => {
  assert.equal(safeName('Op. 9: No/2?'), 'Op. 9 No 2'); assert.equal(safeName('///'), 'Untitled');
  assert.equal(folderFromPath('Sheets/Chopin/Nocturne.pdf'), 'Chopin'); assert.equal(folderFromPath('a.pdf'), '');
});
test('letters on the staff', () => {
  assert.deepEqual([0, 1, 2, 8, -2].map((s) => letterFor('treble', s)), ['E', 'F', 'G', 'F', 'C']);
  assert.deepEqual([0, 1, 8, 10, -4].map((s) => letterFor('bass', s)), ['G', 'A', 'A', 'C', 'C']);
});
test('finds a staff and a note on a drawn page, and nothing on a blank one', () => {
  const w = 900, h = 700, img = { w, h, bin: new Uint8Array(w * h) }, p = 14;
  assert.equal(readNote(img, 400, 300), null);
  for (let k = 0; k < 5; k++) for (let x = 60; x < 840; x++) for (let t = 0; t < 2; t++) img.bin[(300 + k * p + t) * w + x] = 1;
  const cy = 300 + 2.5 * p + 0.5; // second space from the bottom: A in treble
  for (let dy = -7; dy <= 7; dy++) for (let dx = -9; dx <= 9; dx++) if ((dx / 8.5) ** 2 + (dy / 6.2) ** 2 <= 1) img.bin[Math.round(cy + dy) * w + 400 + dx] = 1;
  assert.equal(findStaves(img, 400, 320).length, 1);
  const n = readNote(img, 404, cy + 3, 'treble');
  assert.equal(n.letter, 'A'); assert.ok(n.sure);
  const spot = placeLabel(img, n, p);
  assert.ok(Math.hypot(spot.x - n.x, spot.y - n.y) > p * 0.7, 'label sits beside the note');
});

// Makes engraved piano scores as PDFs, with the true letter and position of
// every note, so note reading can be measured instead of eyeballed.
import createVerovioModule from 'verovio/wasm';
import { VerovioToolkit } from 'verovio/esm';

export function rng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const P = 'cdefgab';
const name = (d) => ({ p: P[((d % 7) + 7) % 7], o: Math.floor(d / 7) });

export function randomMei(seed, { measures = 40, lhTreble = false, key = '0' } = {}) {
  const r = rng(seed), pick = (a) => a[Math.floor(r() * a.length)];
  let id = 0;
  const pitch = (staff) => {
    // diatonic numbers: middle C (c4) = 28
    const [lo, hi] = staff === 1 || lhTreble ? [26, 45] : [12, 31];
    return lo + Math.floor(((r() + r()) / 2) * (hi - lo + 1));
  };
  const note = (d, dur, acc) => {
    const { p, o } = name(d);
    return `<note xml:id="n${id++}" pname="${p}" oct="${o}"${dur ? ` dur="${dur}"` : ''}>${acc ? `<accid accid="${acc}"/>` : ''}</note>`;
  };
  const event = (staff, dur) => {
    if (r() < 0.06) return `<rest dur="${dur}"/>`;
    const d = pitch(staff), acc = r() < 0.12 ? pick(['s', 'f', 'n']) : null;
    if (r() < 0.3) {
      let s = '', x = d;
      for (let i = 0, n = 2 + Math.floor(r() * 2); i < n; i++) { s += note(x, null, null); x += pick([1, 2, 2, 2, 3, 4]); }
      return `<chord dur="${dur}">${s}</chord>`;
    }
    return note(d, dur, acc);
  };
  const bar = (staff) => {
    let left = 16, s = '';
    while (left) {
      const c = pick([[16, 1], [8, 2], [4, 4], [4, 4], [4, 8], [4, 8], [4, 16]]);
      if (c[0] > left) continue;
      left -= c[0];
      if (c[1] === 8) s += `<beam>${event(staff, 8)}${event(staff, 8)}</beam>`;
      else if (c[1] === 16) s += `<beam>${[0, 0, 0, 0].map(() => event(staff, 16)).join('')}</beam>`;
      else s += event(staff, c[1]);
    }
    return `<staff n="${staff}"><layer n="1">${s}</layer></staff>`;
  };
  let body = '';
  for (let m = 1; m <= measures; m++) {
    const dyn = r() < 0.25 ? `<dynam staff="1" tstamp="1">${pick(['p', 'mf', 'f', 'cresc.'])}</dynam>` : '';
    const slur = r() < 0.3 ? `<slur staff="1" tstamp="1" tstamp2="0m+4" curvedir="above"/>` : '';
    body += `<measure n="${m}">${bar(1)}${bar(2)}${dyn}${slur}</measure>`;
  }
  return `<?xml version="1.0"?><mei xmlns="http://www.music-encoding.org/ns/mei" meiversion="5.0"><meiHead><fileDesc><titleStmt><title>t</title></titleStmt><pubStmt/></fileDesc></meiHead><music><body><mdiv><score><scoreDef keysig="${key}" meter.count="4" meter.unit="4"><staffGrp symbol="brace" bar.thru="true"><staffDef n="1" lines="5" clef.shape="G" clef.line="2"/><staffDef n="2" lines="5" clef.shape="${lhTreble ? 'G' : 'F'}" clef.line="${lhTreble ? 2 : 4}"/></staffGrp></scoreDef><section>${body}</section></score></mdiv></body></mei></music></mei>`.replace('</mei></music></mei>', '</music></mei>');
}

let mod;
// Returns { pdf, notes: [{ page, x, y, letter, staff }] }, x and y in page widths.
export async function engrave(browser, mei, { font = 'Leipzig', scale = 100, format = [210, 297] } = {}) {
  mod ??= await createVerovioModule();
  const tk = new VerovioToolkit(mod);
  tk.setOptions({
    font, scale: 100, pageWidth: (format[0] * 1000) / scale, pageHeight: (format[1] * 1000) / scale,
    adjustPageHeight: false, header: 'none', footer: 'none', pageMarginLeft: 120, pageMarginRight: 100,
    pageMarginTop: 120, pageMarginBottom: 100, breaks: 'auto', svgViewBox: true, justifyVertically: true,
  });
  if (!tk.loadData(mei)) throw new Error('verovio: ' + tk.getLog());
  const svgs = [];
  for (let i = 1; i <= tk.getPageCount(); i++) svgs.push(tk.renderToSVG(i));
  const page = await browser.newPage({ viewport: { width: 1000, height: 1414 } });
  await page.setContent(`<style>@page{size:${format[0]}mm ${format[1]}mm;margin:0}body{margin:0}
    .p{width:${format[0]}mm;height:${format[1]}mm;overflow:hidden;break-after:page}.p:last-child{break-after:auto}
    .p>svg{width:100%;height:100%;display:block}</style>${svgs.map((s) => `<div class="p">${s}</div>`).join('')}`);
  const heads = await page.evaluate(() => [...document.querySelectorAll('.p')].flatMap((p, i) => {
    const b = p.getBoundingClientRect();
    return [...p.querySelectorAll('g.notehead')].map((h) => {
      const r = h.getBoundingClientRect();
      const use = h.querySelector('use').getBoundingClientRect();
      const q = use.width ? use : r;
      return { page: i, id: h.closest('g.note').id, x: (q.x + q.width / 2 - b.x) / b.width, y: (q.y + q.height / 2 - b.y) / b.width };
    });
  }));
  const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
  await page.close();
  const notes = heads.map(({ id, ...h }) => ({ ...h, letter: tk.getElementAttr(id).pname.toUpperCase() }));
  return { pdf, notes, pages: svgs.length };
}

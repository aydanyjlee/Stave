// Draws the app icon and saves the PNG sizes iPadOS needs.
import { chromium } from 'playwright';
const lines = [0, 1, 2, 3, 4].map((i) => `<path d="M0 ${176 + i * 40}H512" stroke="#a9cdbf" stroke-width="7"/>`).join('');
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" fill="#14614a"/>${lines}
<path d="M296 296V112" stroke="#fff" stroke-width="17" stroke-linecap="round"/>
<ellipse cx="238" cy="296" rx="64" ry="46" transform="rotate(-22 238 296)" fill="#fff"/>
<path d="M296 112c10 46 74 52 70 118" stroke="#fff" stroke-width="17" stroke-linecap="round" fill="none"/></svg>`;
const b = await chromium.launch();
for (const s of [180, 192, 512]) {
  const p = await b.newPage({ viewport: { width: s, height: s } });
  await p.setContent(`<style>body{margin:0}svg{display:block;width:${s}px;height:${s}px}</style>${svg}`);
  await p.screenshot({ path: `docs/icons/icon-${s}.png` });
}
await b.close();

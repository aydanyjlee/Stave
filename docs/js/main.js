import * as db from './db.js';
import { Reader } from './reader.js';
import { initLibrary, refresh, exportSheet } from './library.js';
import { initToolbar } from './toolbar.js';
import { toast, hideToast } from './ui.js';

const $ = (id) => document.getElementById(id);
const reader = new Reader($('stage'));
const bar = initToolbar(reader);

async function openSheet(sheet) {
  hideToast();
  $('library').hidden = true;
  $('reader').hidden = false;
  $('reader-title').textContent = sheet.title;
  $('page-count').textContent = '';
  bar.draw();
  try {
    await reader.open(sheet);
    db.patchSheet(sheet.id, { openedAt: Date.now() }).catch(() => {});
  } catch (err) {
    if (err.message === 'closed') return;
    console.error(err);
    closeSheet();
    toast(`“${sheet.title}” could not be opened. ${err.message ?? ''}`, { bad: true });
  }
}

async function closeSheet() {
  await reader.saving;
  reader.close();
  bar.closePanels();
  $('reader').hidden = true;
  $('library').hidden = false;
  refresh();
}

$('close').onclick = closeSheet;
$('export').onclick = async () => { await reader.saving; exportSheet(reader.sheet); };
initLibrary(async (s) => openSheet((await db.getSheet(s.id)) ?? s));

// In a Safari tab on iPad, steer towards installing first: the Home Screen app
// has separate storage, so sheets added in the tab would not show up there.
if (navigator.standalone === false && !sessionStorage.getItem('stay')) {
  $('install').hidden = false;
  $('stay').onclick = () => { sessionStorage.setItem('stay', '1'); $('install').hidden = true; };
}

refresh().catch((err) => {
  console.error(err);
  toast('The library could not be opened. Private Browsing blocks storage.', { bad: true, stay: true });
});

if ('serviceWorker' in navigator && !new URLSearchParams(location.search).has('nosw')) {
  const first = !navigator.serviceWorker.controller;
  let asked = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (asked) location.reload(); });
  navigator.serviceWorker.register('sw.js').then((reg) => {
    const ready = (sw) => {
      if (first) return toast('Stave now works without internet.');
      toast('An update is ready.', { stay: true, action: 'Update', onAction: () => { asked = true; sw.postMessage('activate'); } });
    };
    if (reg.waiting && !first) ready(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const sw = reg.installing;
      sw.addEventListener('statechange', () => { if (sw.state === (first ? 'activated' : 'installed')) ready(sw); });
    });
    // Look for updates when the app comes back to the front.
    document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
  }).catch((err) => console.warn('offline mode unavailable', err));
}

window.stave = { reader, hideToast }; // for tests and debugging

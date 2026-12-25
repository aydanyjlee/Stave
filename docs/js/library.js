// The library screen: folders, search, sorting, importing and housekeeping.
import * as db from './db.js';
import { importFiles } from './importer.js';
import { exportPdf } from './export.js';
import { makeBackup, restoreBackup } from './backup.js';
import { settings, save } from './settings.js';
import { h, icons, toast, hideToast, dialog, confirmBox, askText, menu, handOver, plural } from './ui.js';

const $ = (id) => document.getElementById(id);
const ALL = null, LOOSE = '';
const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const fold = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

let sheets = [], folders = [], current = ALL, query = '', selecting = null, openSheet;

export async function refresh() {
  [sheets, folders] = await Promise.all([db.allSheets(), db.allFolders()]);
  folders.sort(byName.compare);
  if (current && !folders.includes(current)) current = ALL;
  render();
}

function visible() {
  const words = fold(query).split(/\s+/).filter(Boolean);
  const list = sheets.filter((s) => (words.length ? true : current === ALL || s.folder === current)
    && words.every((w) => fold(`${s.title} ${s.folder}`).includes(w)));
  const order = {
    recent: (a, b) => (b.openedAt || b.addedAt) - (a.openedAt || a.addedAt),
    name: (a, b) => byName.compare(a.title, b.title),
    added: (a, b) => b.addedAt - a.addedAt,
  }[settings.sort];
  return list.sort(order);
}

function render() {
  const loose = sheets.filter((s) => !s.folder).length;
  const row = (name, label, icon, count) => {
    const b = h('button', { className: 'folder' + (current === name && !query ? ' on' : ''), onclick: () => { current = name; query = $('search').value = ''; render(); } });
    b.innerHTML = icons[icon];
    b.append(h('span', { textContent: label }), h('small', { textContent: count }));
    if (current === name && !query) b.setAttribute('aria-current', 'true');
    return b;
  };
  $('folders').replaceChildren(
    row(ALL, 'All sheets', 'all', sheets.length),
    ...folders.map((f) => row(f, f, 'folder', sheets.filter((s) => s.folder === f).length)),
    ...(loose && folders.length ? [row(LOOSE, 'Not in a folder', 'folder', loose)] : []),
    Object.assign(h('button', { className: 'folder new', onclick: newFolder }), { innerHTML: `${icons.plus}<span>New folder</span>` }),
  );

  const list = visible();
  $('shelf-title').textContent = query ? 'Search results' : current === ALL ? 'All sheets' : current || 'Not in a folder';
  $('shelf-title').classList.toggle('editable', !!current && !query);
  for (const b of $('sort').children) b.setAttribute('aria-pressed', b.dataset.sort === settings.sort);
  $('grid').replaceChildren(...list.map(card));
  $('select').hidden = !list.length || !!selecting;
  $('select-bar').hidden = !selecting;
  document.body.classList.toggle('selecting', !!selecting);
  if (selecting) {
    $('select-count').textContent = selecting.size ? `${selecting.size} selected` : 'Tap sheets to select';
    $('select-move').disabled = $('select-delete').disabled = !selecting.size;
  }

  const empty = $('empty');
  empty.hidden = !!list.length;
  if (list.length) return;
  if (!sheets.length) {
    const canFolder = 'webkitdirectory' in HTMLInputElement.prototype;
    empty.replaceChildren(
      h('h2', { textContent: 'Add your sheet music' }),
      h('p', { textContent: 'Pick PDFs from the Files app. Stave keeps its own copy, so your originals are never changed.' }),
      h('div', { className: 'buttons' },
        h('button', { className: 'main', textContent: 'Choose PDFs', onclick: () => $('pick-files').click() }),
        canFolder ? h('button', { textContent: 'Choose a whole folder', onclick: () => $('pick-folder').click() }) : null),
      h('p', { className: 'hint', textContent: 'Sheets inside Owlfiles? Save them to a folder in the Files app first, then choose that folder here.' }));
  } else if (query) {
    empty.replaceChildren(h('h2', { textContent: `Nothing matches “${query}”` }), h('p', { textContent: 'Search looks at titles and folder names.' }));
  } else {
    empty.replaceChildren(h('h2', { textContent: 'This folder is empty' }), h('p', { textContent: 'Add sheets here, or select sheets elsewhere and move them in.' }));
  }
}

function card(s) {
  const picked = selecting?.has(s.id);
  const open = h('button', { className: 'open', attrs: { 'aria-label': `${s.title}, ${plural(s.pages, 'page')}` } },
    h('span', { className: 'cover' }, h('img', { src: s.thumb, alt: '', loading: 'lazy', decoding: 'async', draggable: false })),
    h('span', { className: 'name', textContent: s.title }));
  open.onclick = () => {
    if (!selecting) return openSheet(s);
    picked ? selecting.delete(s.id) : selecting.add(s.id);
    render();
  };
  if (selecting) open.setAttribute('aria-pressed', !!picked);
  const el = h('article', { className: 'card' + (picked ? ' picked' : '') }, open,
    h('span', { className: 'meta', textContent: plural(s.pages, 'page') }));
  if (picked) el.append(Object.assign(h('span', { className: 'tick' }), { innerHTML: icons.check }));
  if (!selecting) {
    const more = h('button', { className: 'icon more', attrs: { 'aria-label': `Options for ${s.title}` } });
    more.innerHTML = icons.more;
    more.onclick = () => menu(more, [
      { label: 'Rename', icon: 'pen', run: () => rename(s) },
      { label: 'Move to folder', icon: 'folder', run: () => move([s.id]) },
      { label: 'Export with markings', icon: 'share', run: () => exportSheet(s) },
      null,
      { label: 'Delete', icon: 'trash', danger: true, run: () => remove([s.id]) },
    ]);
    el.append(more);
  }
  return el;
}

export const exportSheet = (s) => handOver('Export with markings', (say) => exportPdf(s, say));

async function rename(s) {
  const title = await askText('Rename sheet', s.title, 'Rename');
  if (title) { await db.patchSheet(s.id, { title }); refresh(); }
}

async function newFolder() {
  const name = await askText('New folder', '', 'Create', 'For example, Chopin');
  if (!name) return null;
  await db.addFolder(name);
  current = name;
  await refresh();
  return name;
}

async function move(ids) {
  const list = h('div', { className: 'choices' });
  let choice;
  const radio = (value, label) => {
    const r = h('input', { type: 'radio', name: 'folder', value });
    r.onchange = () => { choice = value; };
    return h('label', {}, r, h('span', { textContent: label }));
  };
  list.append(...folders.map((f) => radio(f, f)), radio(LOOSE, 'Not in a folder'));
  const fresh = h('input', { type: 'text', placeholder: 'Or type a new folder name', autocomplete: 'off', attrs: { 'aria-label': 'New folder name' } });
  const to = await dialog({
    title: `Move ${plural(ids.length, 'sheet')}`, body: h('div', {}, list, fresh),
    buttons: [{ label: 'Cancel', value: null }, { label: 'Move', kind: 'main', value: () => ({ name: fresh.value.trim() || choice }) }],
  });
  if (!to || to.name === undefined) return;
  if (to.name) await db.addFolder(to.name);
  for (const id of ids) await db.patchSheet(id, { folder: to.name });
  selecting = null;
  await refresh();
  toast(`Moved ${plural(ids.length, 'sheet')} to ${to.name || 'no folder'}`);
}

async function remove(ids) {
  const one = ids.length === 1 && sheets.find((s) => s.id === ids[0]);
  const yes = await confirmBox(one ? `Delete “${one.title}”?` : `Delete ${ids.length} sheets?`,
    'This removes the PDF and its markings from Stave. It cannot be undone. Your original file is not touched.', 'Delete');
  if (!yes) return;
  for (const id of ids) await db.deleteSheet(id);
  selecting = null;
  refresh();
}

function folderMenu() {
  if (!current || query) return;
  menu($('shelf-title'), [
    { label: 'Rename folder', icon: 'pen', run: async () => {
      const name = await askText('Rename folder', current, 'Rename');
      if (!name || name === current) return;
      await db.moveFolder(current, name);
      current = name;
      refresh();
    } },
    { label: 'Remove folder', icon: 'trash', danger: true, run: async () => {
      if (!(await confirmBox(`Remove the folder “${current}”?`, 'Its sheets stay in your library, outside any folder.', 'Remove'))) return;
      await db.moveFolder(current, '');
      current = ALL;
      refresh();
    } },
  ]);
}

let importing = false;
export async function runImport(files) {
  if (importing || !files.length) return;
  importing = true;
  try {
    const r = await importFiles(files, {
      folder: current || '',
      onProgress: (i, n, title) => toast(`Adding ${i} of ${n}: ${title}`, { stay: true }),
    });
    hideToast();
    await refresh();
    const said = [];
    if (r.added.length) said.push(`Added ${plural(r.added.length, 'sheet')}.`);
    if (r.duplicates.length) said.push(`${plural(r.duplicates.length, 'sheet')} already in your library.`);
    if (r.ignored) said.push(`Skipped ${plural(r.ignored, 'file')} that ${r.ignored === 1 ? 'is' : 'are'} not PDF.`);
    if (r.failed.length) {
      const list = h('ul', {}, ...r.failed.slice(0, 12).map((f) => h('li', { textContent: `${f.title}: ${f.why}` })));
      if (r.failed.length > 12) list.append(h('li', { textContent: `and ${r.failed.length - 12} more` }));
      await dialog({
        title: `${plural(r.failed.length, 'file')} could not be added`,
        body: h('div', {}, said.length ? h('p', { textContent: said.join(' ') }) : null, list), buttons: [{ label: 'OK', kind: 'main', value: true }],
      });
    } else toast(said.join(' ') || 'No PDFs found there.');
  } finally { importing = false; }
}

function backupMenu() {
  menu($('library-more'), [
    { label: 'Back up everything', icon: 'share', run: () => handOver('Back up everything', (say) => makeBackup({ withPdfs: true }, say)) },
    { label: 'Back up markings only', icon: 'pen', run: () => handOver('Back up markings only', (say) => makeBackup({ withPdfs: false }, say)) },
    null,
    { label: 'Restore a backup', icon: 'undo', run: () => $('pick-backup').click() },
  ]);
}

async function restore(file) {
  try {
    const r = await restoreBackup(file, (t) => toast(t, { stay: true }));
    hideToast();
    await refresh();
    const said = [];
    if (r.added) said.push(`Added ${plural(r.added, 'sheet')}.`);
    if (r.matched) said.push(`Restored markings for ${plural(r.matched, 'sheet')} you already had.`);
    if (r.missing.length) said.push(`${plural(r.missing.length, 'sheet')} not found here: ${r.missing.slice(0, 5).join(', ')}${r.missing.length > 5 ? '…' : ''}. Add those PDFs, then restore again.`);
    await dialog({ title: 'Backup restored', body: said.join(' ') || 'The backup was empty.', buttons: [{ label: 'OK', kind: 'main', value: true }] });
  } catch (err) {
    console.error(err);
    toast(err.message || 'That backup could not be read.', { bad: true });
  }
}

export function initLibrary(onOpen) {
  openSheet = onOpen;
  $('add').onclick = () => menu($('add'), [
    { label: 'Choose PDFs', icon: 'plus', run: () => $('pick-files').click() },
    { label: 'Choose a whole folder', icon: 'folder', run: () => $('pick-folder').click() },
  ]);
  for (const id of ['pick-files', 'pick-folder']) {
    $(id).onchange = (e) => { const files = [...e.target.files]; e.target.value = ''; runImport(files); };
  }
  $('pick-backup').onchange = (e) => { const [f] = e.target.files; e.target.value = ''; if (f) restore(f); };
  $('library-more').onclick = backupMenu;
  $('shelf-title').onclick = folderMenu;
  $('search').oninput = (e) => { query = e.target.value.trim(); render(); };
  $('sort').onclick = (e) => { const k = e.target.dataset.sort; if (k) { settings.sort = k; save(); render(); } };
  $('select').onclick = () => { selecting = new Set(); render(); };
  $('select-done').onclick = () => { selecting = null; render(); };
  $('select-all').onclick = () => { selecting = new Set(visible().map((s) => s.id)); render(); };
  $('select-move').onclick = () => move([...selecting]);
  $('select-delete').onclick = () => remove([...selecting]);
  // Dragging files over from the Files app in Split View also works.
  const lib = $('library');
  lib.addEventListener('dragover', (e) => e.preventDefault());
  lib.addEventListener('drop', (e) => { e.preventDefault(); runImport([...e.dataTransfer.files]); });
}

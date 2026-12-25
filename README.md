# Stave

A piano sheet reader for iPad. One swipe turns exactly one page, the Apple Pencil always writes, and markings stay where you put them.

It is a Home Screen web app: no App Store, no Mac, no yearly fee. After the first visit it works without internet. PDFs and markings stay on the iPad; nothing is uploaded.

## Install on the iPad

1. Open the site in **Safari**.
2. Tap **Share**, then **Add to Home Screen**, then **Add**.
3. Open **Stave** from the Home Screen and tap **Add sheets**.

Add sheets only after installing. The Home Screen app and the Safari page have separate storage.

## Using it

| To do this | Do this |
| --- | --- |
| Turn a page | Swipe, or tap the left or right quarter of the screen |
| Hide or show the tools | Tap the middle of the page with a finger |
| Write | Use the Pencil. Fingers never draw |
| Zoom | Pinch. **Fit page** returns to normal |
| Half-page turns, two pages, go to page | Book icon, top right |
| Name a note | Choose the note tool, then tap the note with the Pencil |
| Fix a letter | Tap it to change it, drag it to move it |
| Clef changes mid-line | Set **Treble** or **Bass** instead of **Auto** for those notes |
| Save a PDF with markings | Share icon, top right |

**Back up now and then** (three dots in the library). Deleting the Home Screen icon deletes the library with it.

If quick Pencil strokes go missing, turn off Settings > Apple Pencil > Scribble.

## How it stays aligned

Ink is stored relative to the page (x from 0 to 1 across its width), never the screen. Export asks the PDF engine for the same page transform used on screen, so cropped and rotated pages come out right.

## How note naming works

`docs/js/staff.js` looks at the picture of the page around the tap, finds the five staff lines, snaps to the notehead, then follows the staff left to see which clef it has. It does not know about clef changes in the middle of a line.

## Development

Plain JavaScript with no bundler. The site is the `docs` folder.

```
npm install
npm run serve        # http://localhost:5173
npm run build        # after any change: refreshes the offline file list
npm test             # unit tests
npm run test:e2e     # WebKit, iPad size (npx playwright install webkit chromium-headless-shell)
npm run test:notes   # note naming accuracy on generated scores
npm run test:load    # large library and scanned pages (needs Python with Pillow)
```

Always run `npm run build` before publishing, or iPads will keep the old version.

Uses [pdf.js](https://github.com/mozilla/pdf.js) (Apache 2.0) and [pdf-lib](https://github.com/Hopding/pdf-lib) (MIT). Letter shapes come from [Inter](https://github.com/rsms/inter) (SIL OFL 1.1).

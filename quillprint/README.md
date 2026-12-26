# Quillprint

Photograph one handwritten sentence and get a whole alphabet in that handwriting, including the letters
that weren't in the sentence. It runs entirely in the phone's browser: no server, account, API key or
build step, and photos are never uploaded.

## Put it on GitHub Pages

### From a computer

1. On GitHub create a new **public** repository, for example `quillprint`.
2. Click **uploading an existing file**. Unzip `quillprint.zip`, open the folder, and drag in
   **everything inside it** (`index.html` must end up at the top level). Click **Commit changes**.
   Every file is under GitHub's 25 MB upload limit.
3. Open **Settings > Pages**. Choose **Deploy from a branch**, **main**, **/ (root)**, then **Save**.
4. After a minute or two open `https://YOUR-USERNAME.github.io/quillprint/` on the phone and tap
   **Open camera**.

### With only a phone

Phones can't upload folders, so upload the zip and let GitHub unpack it.

1. Create a public repository and upload `quillprint.zip` as it is.
2. Open **Settings > Pages** and set **Source** to **GitHub Actions**.
3. Create a file named `.github/workflows/pages.yml` containing:

```yaml
name: Publish
on:
  push:
  workflow_dispatch:
permissions:
  contents: read
  pages: write
  id-token: write
jobs:
  publish:
    runs-on: ubuntu-latest
    environment: github-pages
    steps:
      - uses: actions/checkout@v4
      - run: unzip -q quillprint.zip -d site
      - uses: actions/upload-pages-artifact@v3
        with:
          path: site
      - uses: actions/deploy-pages@v4
```

4. Commit it. When the **Actions** tab shows a green tick, open
   `https://YOUR-USERNAME.github.io/quillprint/`.

## Camera permission

The browser asks the first time you tap **Open camera**. That only works over HTTPS, which GitHub Pages
provides (if needed, tick **Enforce HTTPS** in Settings > Pages).

* If it was blocked, the app shows the steps to unblock it.
* Browsers inside Instagram, TikTok and similar apps often block cameras. Open the link in Safari or Chrome.
* "Use the phone's camera app" and "Choose a photo" work without camera permission.

## Using it

1. Write a sentence in dark pen on pale paper and photograph it from straight above.
2. Drag the box around the sentence.
3. Correct the text if it was misread. This matters: it tells the app which shape is which letter.
4. Solid green tiles are real letters from the photo. Dashed tiles are predictions. Tap a tile to
   reject a bad cut-out, and the predictions update.
5. Pick a pen, type anything under **Write**, and save it, or download the hand as a font.

More different letters give better predictions. A capital or two helps the capitals a lot.

## How it works

| Step | How | File |
|---|---|---|
| Clean up | Evens out lighting, removes ruled lines, straightens, splits lines | `js/page.js` |
| Read | PP-OCRv6 handwriting-capable text recognition, Latin characters only | `models/reader.onnx` |
| Cut out | Neural network that finds each letter's pixels, baseline and x-height | `models/cutter.onnx` |
| Predict | Fits 251 pen-stroke styles to the writer's slant, width and proportions, then picks each missing letter using learned relationships between letters (n informs h and m) | `js/style.js`, `models/strokes.bin`, `models/relate.bin` |
| Ink | Draws predictions at the writer's pen width, with optional calligraphy nibs | `js/outline.js` |

## Limits

* A prediction is an informed estimate. One sentence can't reveal a quirk in a letter it doesn't contain.
* Very joined-up or old-fashioned cursive is often misread. Correct the text and check the cut-outs.
* Letters are placed one by one, so cursive joins don't always meet.
* English letters, digits and common punctuation only. No accents.
* Needs a browser from 2023 or later (iPhone: iOS 16.4+).
* The first use downloads roughly 13 MB. Use Wi-Fi if you can.

## Run locally

    python3 -m http.server 8000

Then open http://localhost:8000. The camera works on localhost; from another device it needs HTTPS.

Third-party licenses are in `THIRD_PARTY_NOTICES.txt`.

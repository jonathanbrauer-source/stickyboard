# StickyBoard Studio v2.1

Freeform sticky-note whiteboard: free X/Y notes that stack, urgency tags, editable columns, 20-character glance mode, and a file folder on every note.
One codebase builds three ways: **Chrome extension**, **website**, and **installable phone/desktop app (PWA)**.

## Install

### Chrome extension (desktop Chrome, Edge, Brave)
1. Unzip `StickyBoard-chrome-extension.zip` into a folder you'll keep (don't delete it later; Chrome runs it from there).
2. Go to `chrome://extensions` and switch on **Developer mode** (top right).
3. Click **Load unpacked** and pick the unzipped folder.
4. Pin it from the puzzle-piece menu. Click the icon or press **Alt+Shift+S** to open the board in its own tab.

### Phone app (Android or iPhone) and website
The phone app needs the `StickyBoard-web-app.zip` contents hosted on an HTTPS address. Free options:
- **GitHub Pages**: new repo → upload the unzipped files → Settings → Pages → deploy from `main` / root.
- **Netlify Drop** (app.netlify.com/drop): drag the unzipped folder in.

Then open that address on your phone:
- **Android (Chrome)**: ⋮ menu → **Install app** (or StickyBoard's ⋮ menu → 📲 Install as App).
- **iPhone (Safari)**: Share → **Add to Home Screen**.

It opens full-screen like a normal app and works offline after the first visit.
You can also just double-click `index.html` from the unzipped web folder to use it in desktop Chrome without hosting.

## Sync across devices (v2.1)
Notes and files stay the same on every device through **your own private GitHub repo** (`stickyboard-data`):
1. Tap the ☁️ button (top right) → follow **Step 1** to make an access code for that device (fine-grained token, only `stickyboard-data`, Contents: Read and write).
2. Paste it and tap **Connect this device**. The first device you connect uploads its board; later devices load the synced board (or ask whether to combine if they already have their own notes).

How it behaves:
- Changes upload a few seconds after you make them. While the app is open it also checks every 30 seconds and whenever you switch back to it.
- Each device keeps a full copy, so it works with no signal and catches up later.
- Edits merge per field. If one device changes a title while another moves the same note, both changes are kept. Deletes spread to every device.
- Files are stored as real files in the repo, up to GitHub's 100 MB per-file limit.
- The status dot on ☁️ shows the state: green = synced, blue = syncing, amber = offline, red = needs attention (tap it for details).
- Access codes stay on the device that uses them. They're never included in backups or in the synced board.

## Moving your existing notes over
Each copy (extension, phone app, website) keeps its **own** board on that device.
- From the original single-file version: open the old `StickyBoard_Studio.html` → ⋮ → **Export Board JSON**, then in the new one ⋮ → **📥 Import Backup**.
- Between the new copies: ⋮ → **📦 Export Backup (with files)** on one, **Import Backup** on the other. On a phone, Export opens the share sheet (save to Files/Drive/email).

## What changed from v1
- **Works in a Chrome extension and offline**: Tailwind is compiled at build time (the CDN script is blocked in extensions and was ~300 KB of runtime compiling), fonts are bundled, and no inline scripts.
- **Storage**: IndexedDB instead of localStorage. Files are stored as real files with no 1.5 MB per-file cap or ~5 MB total cap. Saves are batched instead of rewriting everything on every click.
- **Speed**: only the changed note re-renders, not the whole board. Dragging is GPU-smoothed (Pointer Events + transform).
- **Phone**: pinch to zoom, one-finger pan, tap a note to open it, a full-screen editor, auto-scroll when dragging near the edge, and no accidental pull-to-refresh.
- **Zoom controls**: −, 100%, +, and fit-all. Ctrl/⌘ + scroll or trackpad pinch also zooms.
- **Safety**: Undo after deleting a note, file, or column. Confirmation before Clear/Reset. Import Backup added (v1 only had export).
- **Folder**: image thumbnails, plus Open and Save buttons for every file. Drop files on empty board space to create a note holding them.
- **Fixes**:
  - The filter and Glance buttons now show the right state after a reload.
  - A new note made while a filter is on gets that urgency instead of vanishing.
  - Columns have a fixed width, so they no longer stretch and shift under your notes when the board grows.
  - The column delete ✕ is visible on touch screens.
  - Notes are solid, so stacked notes don't show through each other.
  - Escape closes dialogs.

## Developing
```
npm install            # tailwindcss@3 + local font packages
./build.sh 2.0.1       # -> dist/web, dist/extension, and both zips (bump the version each release)
python3 tools/test_web.py        # 33 end-to-end checks (desktop, phone touch, offline, import/export, migration)
python3 tools/test_extension.py  # 9 checks loading the unpacked extension
python3 tools/test_sync.py       # 24 two-device sync checks against tools/mock_github.py
```
Layout:
- `src/`: the app itself (index.html, app.js, input.css, fonts, icons).
- `platform/web`: PWA manifest + offline service worker.
- `platform/extension`: Manifest V3 + toolbar handler.

Bump the version on every web release so the service worker refreshes caches; users then see a "New version ready → Reload" toast.

Data model (IndexedDB `stickyboard`):
- `kv/board` = `{version, theme, globalCompact, filterUrgency, maxZ, view:{zoom,scrollX,scrollY}, columns[], notes[]}`.
- Each note holds `attachments[]` metadata.
- The file contents live in `files/<attachmentId>` as Blobs.

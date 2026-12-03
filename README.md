# StickyBoard Studio v2.6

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

## New in v2.6
- **Boards sidebar** on the left: tap to open, drag to reorder, ⋯ to rename, duplicate, save as a template or delete. On a phone, tap ☰.
- **Templates:** ＋ New board lets you pick a layout. If you don't pick one, you get the Default (4 columns). Save any board's layout as a template.
- **✎ Edit board:** columns, headings, text and rows sit behind your notes and stay put. Edit board (or press E) unlocks them, so you can move, size, rename, add or delete them.
- **⚙️ Settings** (⋮ menu): keyboard shortcuts you can change to any key combination (like Alt+Shift+6) or leave blank. They sync across devices. Settings also has the setup Instructions for sync, phone reminders and the Chrome extension.
- **Dark mode** is a switch in the ⋮ menu.

## New in v2.4
- **Due dates:** open a note and set a due date, with an optional time, or tap Today / Tomorrow / +1 week. Cards show 📅 *Due tomorrow*, *Due Fri · 3 days* or *Overdue*. Within 3 days of the due date the note turns 🔴 Urgent by itself. If you change it back, it stays how you set it.
- **Phone reminders (iPhone app):** ⋮ → 🔔 Phone Reminders → Turn on reminders. You get a notification 3 days before a note is due and when it's due (9:00 AM for all-day dates). Tapping it opens the note. Your private notes repo sends them with a free GitHub Action that checks every 30 minutes.

## New in v2.3
- **Bookmarks panel (🔖 in the header):** save links, file them into folders, and pin them to notes.
  - **Folders view** works like a rolodex: folders circle an “All bookmarks” hub. Open one and its bookmarks orbit it, or show as a scrolling list once there are more than 8. **Tiles** and **List** views are there too, and List shows full titles.
  - The folder bar lists every folder. Inside a folder it becomes a “‹ All folders” link back.
  - **Drag** a bookmark onto a folder, onto a sticky note (adds the link to the note), or onto another tile to reorder. On a phone, press and hold first.
  - The panel's **search** looks through your notes on every board and your bookmarks together.
  - **Resize** the panel by dragging its inner edge; **move** it to the other side with the ⠿ grip.
  - Bookmarks sync to your private repo as `bookmarks.json`.
- **Quick note bubble:** pick which board the note goes to (it remembers your last pick), or make a **＋ New board** right there. “Save this page as a bookmark too” adds the link to the note *and* saves a bookmark called “Board name - website” in To sort.

## New in v2.2
- **Quick note bubble (Chrome):** clicking the toolbar icon or pressing Alt+Shift+S opens a small note box over the page you're on.
  - The title is optional, and you can tick a box to add the page's link.
  - Ctrl/⌘+Enter saves it to your Inbox column as a compact note tagged NEW.
  - The toolbar badge counts notes you haven't reviewed. A note counts as reviewed once you open it or move it.
- **Auto titles:** new notes start in the text box. The title fills itself in from the first ~5 words. Type a title to override it; clear it to go back to automatic.
- **Formatting:**
  - **bold** (Ctrl/⌘+B), *italic* (Ctrl/⌘+I) and • lists that continue when you press Enter.
  - Tab / Shift+Tab indent and outdent. The toolbar has the same buttons, for the phone.
  - Links in notes are clickable.
- **Search:** the box in the toolbar searches titles, note text and file names.
- **Boards:** use the board picker and **+ Board** to keep separate boards. Rename or delete them from the ⋮ menu. Every board syncs.
- **Note menu:** the ✏️ button on a note opens Edit, **Stickers** (emoji stuck to the note) and **Connect with a string**. Connecting draws an arrow from that note to the next one you tap; tap a string to cut it.
- **Tidy:** the ≡ button on a column stacks its notes neatly, most urgent first. Undo is available.
- **Trash:**
  - Drag a note onto the 🗑 can (bottom-left) to delete it, or use Trash in the editor or note menu.
  - Trashed notes stay for 30 days and can be restored, then they're deleted automatically everywhere. Clear Board now sends notes to Trash too.
  - With sync on, a copy also sits in your repo's `trash/` folder until then.
- **Markdown download:** ⋮ → Download Notes as Markdown. You get a `.md` file, or a `.zip` that also contains the attached files.
- **Safety copies:** each time the app updates, it first saves a Markdown + data copy of all your notes.
  - On desktop it downloads automatically; on iPhone you tap **Save copy**.
  - Copies are kept on the device and in your repo's `snapshots/` folder.
  - ⋮ → Safety Copies lets you download or restore any of them.
- **Several tabs:** if the board is open in more than one tab or window, they stay in step.

## Sync across devices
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
python3 tools/test_v22.py        # 42 checks for the v2.2 features (incl. multi-board sync)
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

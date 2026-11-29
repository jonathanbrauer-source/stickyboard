/**
 * StickyBoard Studio v2
 * One codebase that runs as a website, an installable phone/desktop app (PWA)
 * and a Chrome extension.
 *
 * Storage: IndexedDB. Board layout lives under kv/'board'; every attached file is
 * stored as a real Blob under files/<attachmentId> (no 5 MB localStorage limit).
 */
(() => {
  'use strict';

  const APP_VERSION = '2.1.0';
  const LEGACY_STORAGE_KEY = 'stickyboard_studio_v1';
  const IS_EXTENSION = location.protocol === 'chrome-extension:';
  const IS_IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const IS_STANDALONE = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

  // Board geometry (CSS px at 100% zoom)
  const COL_W = 336;
  const COL_GAP = 12;
  const COL_PAD = 16;
  const MIN_X = 12;
  const MIN_Y = 68;
  const ZOOM_MIN = 0.25;
  const ZOOM_MAX = 2;
  const UNDO_MS = 8000;

  // Sticky note colour palette (legible in light & dark)
  const NOTE_COLORS = {
    amber: {
      name: 'Warm Yellow',
      swatch: '#facc15',
      cardLight: 'bg-amber-100 border-amber-300 text-slate-900',
      cardDark: 'dark:bg-amber-950 dark:border-amber-600/70 dark:text-amber-50',
      headerTint: 'bg-amber-200/70 dark:bg-amber-900/60',
    },
    rose: {
      name: 'Coral Pink',
      swatch: '#fb7185',
      cardLight: 'bg-rose-100 border-rose-300 text-slate-900',
      cardDark: 'dark:bg-rose-950 dark:border-rose-600/70 dark:text-rose-50',
      headerTint: 'bg-rose-200/70 dark:bg-rose-900/60',
    },
    sky: {
      name: 'Sky Blue',
      swatch: '#38bdf8',
      cardLight: 'bg-sky-100 border-sky-300 text-slate-900',
      cardDark: 'dark:bg-sky-950 dark:border-sky-600/70 dark:text-sky-50',
      headerTint: 'bg-sky-200/70 dark:bg-sky-900/60',
    },
    emerald: {
      name: 'Mint Green',
      swatch: '#34d399',
      cardLight: 'bg-emerald-100 border-emerald-300 text-slate-900',
      cardDark: 'dark:bg-emerald-950 dark:border-emerald-600/70 dark:text-emerald-50',
      headerTint: 'bg-emerald-200/70 dark:bg-emerald-900/60',
    },
    violet: {
      name: 'Lavender',
      swatch: '#a78bfa',
      cardLight: 'bg-violet-100 border-violet-300 text-slate-900',
      cardDark: 'dark:bg-violet-950 dark:border-violet-600/70 dark:text-violet-50',
      headerTint: 'bg-violet-200/70 dark:bg-violet-900/60',
    },
    slate: {
      name: 'Crisp Paper',
      swatch: '#94a3b8',
      cardLight: 'bg-white border-slate-300 text-slate-900',
      cardDark: 'dark:bg-slate-800 dark:border-slate-600 dark:text-slate-100',
      headerTint: 'bg-slate-200/70 dark:bg-slate-700/60',
    },
  };

  const URGENCY_CONFIG = {
    urgent: { label: 'URGENT', emoji: '🔴', badgeClass: 'bg-rose-600 text-white shadow-xs', stripeClass: 'bg-rose-500' },
    soon: { label: 'SOON', emoji: '🟡', badgeClass: 'bg-amber-500 text-slate-950 shadow-xs', stripeClass: 'bg-amber-400' },
    normal: { label: 'NORMAL', emoji: '🟢', badgeClass: 'bg-emerald-600 text-white shadow-xs', stripeClass: 'bg-emerald-500' },
    info: { label: 'INFO', emoji: '🔵', badgeClass: 'bg-sky-600 text-white shadow-xs', stripeClass: 'bg-sky-500' },
  };
  const URGENCY_ORDER = ['urgent', 'soon', 'normal', 'info'];

  const SVG = {
    expand: '<svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2.4" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M4 8V4m0 0h4M4 4l5 5m11-1V4m0 0h-4m4 0l-5 5M4 16v4m0 0h4m-4 0l5-5m11 5l-5-5m5 5v-4m0 4h-4"/></svg>',
    collapse: '<svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2.4" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M20 12H4"/></svg>',
    edit: '<svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2.4" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z"/></svg>',
    clip: '<svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2.3" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M15.172 7l-6.586 6.586a2 2 0 102.828 2.828l6.414-6.586a4 4 0 00-5.656-5.656l-6.415 6.585a6 6 0 108.486 8.486L20.5 13"/></svg>',
    plus: '<svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2.4" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M12 4v16m8-8H4"/></svg>',
    x: '<svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2.4" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12"/></svg>',
  };

  // ==================== SMALL UTILITIES ====================
  const $ = (id) => document.getElementById(id);
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const uid = (prefix) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function toTwentyCharSnippet(text) {
    if (!text) return '(Empty note)';
    const clean = String(text).replace(/\s+/g, ' ').trim();
    if (!clean) return '(Empty note)';
    return clean.length <= 20 ? clean : clean.slice(0, 20) + '…';
  }

  function formatBytes(bytes) {
    if (!bytes) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.min(sizes.length - 1, Math.floor(Math.log(bytes) / Math.log(k)));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
  }
  const formatSize = (size) => (typeof size === 'number' ? formatBytes(size) : String(size || ''));

  function fileIcon(type = '', name = '') {
    if (/^image\//.test(type)) return '🖼️';
    if (type === 'application/pdf' || /\.pdf$/i.test(name)) return '📕';
    if (/word|wordprocessing/.test(type) || /\.docx?$/i.test(name)) return '📘';
    if (/sheet|excel|csv/.test(type) || /\.(xlsx?|csv)$/i.test(name)) return '📗';
    if (/^video\//.test(type)) return '🎞️';
    if (/^audio\//.test(type)) return '🎵';
    if (/zip|compressed|tar|rar/.test(type)) return '🗜️';
    if (/^text\//.test(type)) return '📝';
    return '📄';
  }

  function dataURLtoBlob(dataUrl) {
    const comma = dataUrl.indexOf(',');
    const head = dataUrl.slice(0, comma);
    const data = dataUrl.slice(comma + 1);
    const mime = (head.match(/^data:([^;,]+)/) || [])[1] || 'application/octet-stream';
    let bytes;
    if (/;base64/i.test(head)) {
      const bin = atob(data);
      bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    } else {
      bytes = new TextEncoder().encode(decodeURIComponent(data));
    }
    return new Blob([bytes], { type: mime });
  }

  const blobToDataURL = (blob) =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });

  const hasFiles = (e) => !!(e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files'));

  // ==================== STORAGE (IndexedDB, memory fallback) ====================
  const DB = (() => {
    const memory = { kv: new Map(), files: new Map() };
    let useMemory = false;
    let dbPromise = null;

    function open() {
      if (dbPromise) return dbPromise;
      dbPromise = new Promise((resolve, reject) => {
        let req;
        try {
          req = indexedDB.open('stickyboard', 1);
        } catch (err) {
          reject(err);
          return;
        }
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
          if (!db.objectStoreNames.contains('files')) db.createObjectStore('files');
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
        req.onblocked = () => reject(new Error('IndexedDB blocked'));
      }).catch((err) => {
        console.warn('IndexedDB unavailable, using memory only:', err);
        useMemory = true;
        return null;
      });
      return dbPromise;
    }

    async function run(store, mode, work) {
      const db = await open();
      if (useMemory || !db) return work(null, memory[store]);
      return new Promise((resolve, reject) => {
        const tx = db.transaction(store, mode);
        const os = tx.objectStore(store);
        let result;
        const req = work(os, null);
        if (req && typeof req === 'object' && 'onsuccess' in req) {
          req.onsuccess = () => {
            result = req.result;
          };
        }
        tx.oncomplete = () => resolve(result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
      });
    }

    return {
      get isMemory() {
        return useMemory;
      },
      open,
      get: (store, key) => run(store, 'readonly', (os, m) => (m ? m.get(key) : os.get(key))),
      put: (store, key, val) => run(store, 'readwrite', (os, m) => (m ? void m.set(key, val) : os.put(val, key))),
      del: (store, key) => run(store, 'readwrite', (os, m) => (m ? void m.delete(key) : os.delete(key))),
      clear: (store) => run(store, 'readwrite', (os, m) => (m ? void m.clear() : os.clear())),
      keys: (store) => run(store, 'readonly', (os, m) => (m ? Array.from(m.keys()) : os.getAllKeys())),
      putMany: (store, entries) =>
        run(store, 'readwrite', (os, m) => {
          entries.forEach(([k, v]) => (m ? m.set(k, v) : os.put(v, k)));
        }),
    };
  })();

  // ==================== DEFAULT / SAMPLE BOARD ====================
  const SAMPLE_FILES = {
    'att-2': () => new Blob(['Primary table indexes verified.'], { type: 'text/plain' }),
  };

  function getDefaultState() {
    const prefersDark = window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches;
    const now = Date.now();
    const note = (n) => ({ createdAt: now, updatedAt: now, ...n });
    return {
      version: 2,
      theme: prefersDark ? 'dark' : 'light',
      globalCompact: false,
      filterUrgency: 'all',
      maxZ: 5,
      pristine: true,
      columnsUpdatedAt: now,
      deletedNotes: {},
      deletedAtts: {},
      view: { zoom: 1, scrollX: 0, scrollY: 0 },
      columns: [
        { id: 'col-1', symbol: '🚀', title: 'INBOX & TRIAGE' },
        { id: 'col-2', symbol: '⚡', title: 'ACTIVE SPRINT' },
        { id: 'col-3', symbol: '📂', title: 'CLIENT FOLDERS' },
        { id: 'col-4', symbol: '💡', title: 'IDEAS & SCRATCHPAD' },
      ],
      notes: [
        note({
          id: 'note-1',
          title: 'Q4 Launch Architecture',
          body: 'Finalize database migration checklist before Friday deployment window. Coordinate with DevOps on rollback snapshots and API rate limits.',
          urgency: 'urgent',
          color: 'rose',
          x: 28,
          y: 92,
          zIndex: 4,
          compact: false,
          attachments: [
            { id: 'att-1', name: 'architecture_v4_final_review.pdf', size: 1468006, type: 'application/pdf', hasData: false, sample: true },
            { id: 'att-2', name: 'db_schema_notes.txt', size: 31, type: 'text/plain', hasData: true, sample: true },
          ],
        }),
        note({
          id: 'note-2',
          title: 'Stacked Reference Card',
          body: 'Notice how notes can overlap and stack freely on top of each other! Click or drag any note to bring it right to the top layer.',
          urgency: 'soon',
          color: 'amber',
          x: 85,
          y: 255,
          zIndex: 5,
          compact: true,
          attachments: [],
        }),
        note({
          id: 'note-3',
          title: 'Design System Tokens',
          body: 'Contrast ratio verified at 7.2:1 for both light whiteboard mode and dark slate board mode. Touch targets set to 44px minimum.',
          urgency: 'normal',
          color: 'emerald',
          x: 372,
          y: 98,
          zIndex: 2,
          compact: false,
          attachments: [{ id: 'att-3', name: 'color_palette_swatches.svg', size: 8192, type: 'image/svg+xml', hasData: false, sample: true }],
        }),
        note({
          id: 'note-4',
          title: 'Client Contract Folder',
          body: 'All signed NDAs, scope of work documents, and milestone invoices stored inside this sticky folder.',
          urgency: 'info',
          color: 'sky',
          x: 720,
          y: 110,
          zIndex: 3,
          compact: true,
          attachments: [
            { id: 'att-4', name: 'Master_Services_Agreement_2026.docx', size: 430080, type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', hasData: false, sample: true },
          ],
        }),
        note({
          id: 'note-5',
          title: 'Mobile Gesture Ideas',
          body: 'Drag a note by its colored header. One finger scrolls the board, two fingers pinch to zoom. Tap a note to open it.',
          urgency: 'normal',
          color: 'violet',
          x: 1068,
          y: 130,
          zIndex: 1,
          compact: false,
          attachments: [],
        }),
      ],
    };
  }

  async function seedSampleFiles() {
    try {
      await DB.putMany('files', Object.entries(SAMPLE_FILES).map(([id, make]) => [id, make()]));
    } catch (err) {
      console.warn('Could not seed sample files', err);
    }
  }

  // ==================== STATE: LOAD / NORMALIZE / SAVE ====================
  let state = null;
  let saveTimer = null;
  const heldFileIds = new Set(); // attachment blobs kept alive while an Undo is possible

  const FT_FIELDS = ['title', 'body', 'urgency', 'color', 'pos', 'z', 'compact'];
  const timesMap = (obj) => {
    const out = {};
    if (obj && typeof obj === 'object') for (const [k, v] of Object.entries(obj)) if (Number(v) > 0) out[k] = Number(v);
    return out;
  };

  function normalizeState(s) {
    const base = getDefaultState();
    const view = s.view || {};
    const out = {
      version: 2,
      theme: s.theme === 'dark' ? 'dark' : 'light',
      globalCompact: !!s.globalCompact,
      filterUrgency: ['all', ...URGENCY_ORDER].includes(s.filterUrgency) ? s.filterUrgency : 'all',
      pristine: !!s.pristine,
      maxZ: 0,
      view: {
        zoom: clamp(Number(view.zoom) || 1, ZOOM_MIN, ZOOM_MAX),
        scrollX: Math.max(0, Number(view.scrollX) || 0),
        scrollY: Math.max(0, Number(view.scrollY) || 0),
      },
      columns: (Array.isArray(s.columns) && s.columns.length ? s.columns : base.columns).map((c) => ({
        id: String(c.id || uid('col')),
        symbol: String(c.symbol ?? '📌'),
        title: String(c.title ?? ''),
      })),
      columnsUpdatedAt: Number(s.columnsUpdatedAt) || 0,
      deletedNotes: timesMap(s.deletedNotes),
      deletedAtts: timesMap(s.deletedAtts),
      notes: (Array.isArray(s.notes) ? s.notes : []).map((n) => {
        const created = Number(n.createdAt) || Number(n.updatedAt) || Date.now();
        const t0 = Number(n.updatedAt) || created;
        const ft = {};
        FT_FIELDS.forEach((f) => (ft[f] = Number(n.ft && n.ft[f]) || t0));
        return {
          id: String(n.id || uid('note')),
          title: String(n.title ?? 'Untitled Note'),
          body: String(n.body ?? ''),
          urgency: URGENCY_CONFIG[n.urgency] ? n.urgency : 'normal',
          color: NOTE_COLORS[n.color] ? n.color : 'amber',
          x: Math.max(MIN_X, Math.round(Number(n.x) || MIN_X)),
          y: Math.max(MIN_Y, Math.round(Number(n.y) || MIN_Y)),
          zIndex: Number(n.zIndex) || 1,
          compact: !!n.compact,
          createdAt: created,
          updatedAt: t0,
          revivedAt: Number(n.revivedAt) || 0,
          ft,
          attachments: (Array.isArray(n.attachments) ? n.attachments : []).map((a) => ({
            id: String(a.id || uid('att')),
            name: String(a.name || 'file'),
            size: a.size ?? 0,
            type: String(a.type || 'application/octet-stream'),
            hasData: !!a.hasData,
            sample: !!a.sample,
            addedAt: Number(a.addedAt) || created,
            revivedAt: Number(a.revivedAt) || 0,
            remote: !!a.remote,
            path: a.remote && a.path ? String(a.path) : '',
            localOnly: !!a.localOnly,
          })),
        };
      }),
    };
    out.maxZ = out.notes.reduce((m, n) => Math.max(m, n.zIndex), 0);
    return out;
  }

  /**
   * Accepts a v1 board (original single-file version, files inline as dataUrl) or a
   * v2 board plus a { attachmentId: dataUrl } map. Replaces ALL stored files.
   */
  async function ingestBoard(board, filesMap = null) {
    const copy = JSON.parse(JSON.stringify(board));
    const blobs = [];
    for (const n of copy.notes || []) {
      for (const a of n.attachments || []) {
        const dataUrl = (filesMap && filesMap[a.id]) || a.dataUrl || '';
        delete a.dataUrl;
        a.hasData = false;
        if (typeof a.size === 'string' && !a.size) a.size = 0;
        if (dataUrl) {
          try {
            blobs.push([a.id, dataURLtoBlob(dataUrl)]);
            a.hasData = true;
          } catch (err) {
            console.warn('Skipping unreadable attachment', a.name, err);
          }
        }
      }
    }
    await DB.clear('files');
    if (blobs.length) await DB.putMany('files', blobs);
    return normalizeState(copy);
  }

  function readLegacyBoard() {
    try {
      const raw = localStorage.getItem(LEGACY_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && Array.isArray(parsed.notes) && Array.isArray(parsed.columns) ? parsed : null;
    } catch (err) {
      return null;
    }
  }

  let bootMessage = '';

  async function loadState() {
    let saved = null;
    try {
      saved = await DB.get('kv', 'board');
    } catch (err) {
      console.warn('Could not read board', err);
    }
    if (saved && Array.isArray(saved.notes) && Array.isArray(saved.columns)) return normalizeState(saved);

    const legacy = readLegacyBoard();
    if (legacy) {
      try {
        const migrated = await ingestBoard(legacy);
        bootMessage = '✅ Your existing board was carried over';
        return migrated;
      } catch (err) {
        console.warn('Legacy migration failed', err);
      }
    }
    await seedSampleFiles();
    return normalizeState(getDefaultState());
  }

  async function persistNow() {
    clearTimeout(saveTimer);
    saveTimer = null;
    try {
      await DB.put('kv', 'board', state);
    } catch (err) {
      console.error(err);
      showToast('⚠️ Could not save the board (storage blocked or full)');
    }
  }

  function saveState() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(persistNow, 250);
  }

  function flushSave() {
    if (saveTimer) persistNow();
  }

  /** A user edit to shared board content: save locally and queue a cloud sync. */
  function changed() {
    state.pristine = false;
    saveState();
    Sync.requestSync();
  }
  /** Record when each part of a note was edited, so devices can merge edits field by field. */
  function touch(note, ...fields) {
    const now = Date.now();
    note.ft = note.ft || {};
    fields.forEach((f) => (note.ft[f] = now));
    if (fields.some((f) => f !== 'z')) note.updatedAt = now;
  }
  function touchColumns() {
    state.columnsUpdatedAt = Date.now();
  }

  async function collectGarbageFiles() {
    try {
      const keys = await DB.keys('files');
      const live = new Set(heldFileIds);
      state.notes.forEach((n) => n.attachments.forEach((a) => live.add(a.id)));
      for (const key of keys) if (!live.has(key)) await DB.del('files', key);
    } catch (err) {
      console.warn('File cleanup skipped', err);
    }
  }

  function purgeFilesLater(atts) {
    atts.forEach((a) => heldFileIds.add(a.id));
    return setTimeout(() => purgeFilesNow(atts), UNDO_MS + 500);
  }
  function purgeFilesNow(atts) {
    atts.forEach((a) => {
      heldFileIds.delete(a.id);
      DB.del('files', a.id).catch(() => {});
      if (a.remote && a.path) Sync.queueRemoteDelete(a.path);
    });
  }

  /** Swap in a whole new board (import / reset / clear) so the change syncs correctly to other devices. */
  function replaceBoardContent(next, { keepColumns = false } = {}) {
    const now = Date.now();
    const nextIds = new Set(next.notes.map((n) => n.id));
    const nextAtts = new Set(next.notes.flatMap((n) => n.attachments.map((a) => a.id)));
    state.notes.forEach((n) => {
      if (!nextIds.has(n.id)) state.deletedNotes[n.id] = now;
      purgeFilesNow(n.attachments.filter((a) => !nextAtts.has(a.id)));
    });
    next.notes.forEach((n) => {
      FT_FIELDS.forEach((f) => (n.ft[f] = now));
      n.revivedAt = now;
      delete state.deletedNotes[n.id];
      n.attachments.forEach((a) => {
        a.revivedAt = now;
        delete state.deletedAtts[a.id];
        if (a.hasData) {
          a.remote = false; // re-upload from this device's copy
          a.path = '';
        }
      });
    });
    state.notes = next.notes;
    if (!keepColumns) state.columns = next.columns;
    touchColumns();
    state.maxZ = state.notes.reduce((m, n) => Math.max(m, n.zIndex), 0);
    changed();
  }

  // ==================== DOM REFERENCES ====================
  const els = {};
  function cacheElements() {
    [
      'boardScroller', 'whiteboardCanvas', 'notesLayer', 'columnsHeaderRow', 'columnGuideLanes', 'noteCountBadge',
      'toggleAllViewLabel', 'noteModal', 'modalTitleInput', 'modalBodyInput', 'modalCoordsLabel', 'modalSnippetPreview',
      'modalUrgencyBadge', 'modalColorPicker', 'modalAttachmentsList', 'boardMenuDropdown', 'zoomResetBtn',
      'toastBanner', 'toastMessage', 'toastAction', 'confirmModal', 'installAppBtn', 'themeColorMeta',
    ].forEach((id) => (els[id] = $(id)));
    els.scroller = els.boardScroller;
    els.canvas = els.whiteboardCanvas;
    els.layer = els.notesLayer;
  }

  // ==================== TOAST & CONFIRM ====================
  let toastTimer = null;
  function showToast(msg, action = null, duration = null) {
    const banner = els.toastBanner;
    els.toastMessage.textContent = msg;
    const btn = els.toastAction;
    if (action) {
      btn.textContent = action.label;
      btn.classList.remove('hidden');
      btn.onclick = () => {
        hideToast();
        action.onClick();
      };
      banner.classList.remove('pointer-events-none');
    } else {
      btn.classList.add('hidden');
      btn.onclick = null;
      banner.classList.add('pointer-events-none');
    }
    banner.classList.remove('opacity-0');
    banner.classList.add('opacity-100');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, duration || (action ? UNDO_MS : 2400));
  }
  function hideToast() {
    els.toastBanner.classList.remove('opacity-100');
    els.toastBanner.classList.add('opacity-0', 'pointer-events-none');
  }

  let confirmResolver = null;
  function confirmDialog({ title, message, okLabel = 'Confirm', cancelLabel = 'Cancel', danger = true }) {
    $('confirmTitle').textContent = title;
    $('confirmCancelBtn').textContent = cancelLabel;
    $('confirmMessage').textContent = message;
    const ok = $('confirmOkBtn');
    ok.textContent = okLabel;
    ok.className = `px-4 py-2 rounded-xl text-white text-xs font-bold cursor-pointer ${danger ? 'bg-rose-600 hover:bg-rose-500' : 'bg-indigo-600 hover:bg-indigo-500'}`;
    els.confirmModal.classList.remove('hidden');
    setTimeout(() => ok.focus(), 30);
    return new Promise((resolve) => (confirmResolver = resolve));
  }
  function closeConfirm(result) {
    els.confirmModal.classList.add('hidden');
    if (confirmResolver) confirmResolver(result);
    confirmResolver = null;
  }

  // ==================== THEME / HEADER SYNC ====================
  function applyTheme() {
    const dark = state.theme === 'dark';
    document.documentElement.classList.toggle('dark', dark);
    document.documentElement.classList.toggle('light', !dark);
    if (els.themeColorMeta) els.themeColorMeta.setAttribute('content', dark ? '#0f172a' : '#ffffff');
  }

  function syncFilterButtons() {
    document.querySelectorAll('.filter-btn').forEach((b) => {
      const active = b.dataset.filter === state.filterUrgency;
      b.classList.toggle('bg-white', active);
      b.classList.toggle('dark:bg-slate-700', active);
      b.classList.toggle('shadow-xs', active);
      b.classList.toggle('text-slate-900', active);
      b.classList.toggle('dark:text-white', active);
      b.classList.toggle('font-bold', active);
      b.classList.toggle('text-slate-600', !active);
      b.classList.toggle('dark:text-slate-300', !active);
      b.classList.toggle('font-semibold', !active);
    });
  }

  function syncGlanceLabel() {
    els.toggleAllViewLabel.textContent = state.globalCompact ? 'Expand All' : 'Glance';
  }

  const matchesFilter = (n) => state.filterUrgency === 'all' || n.urgency === state.filterUrgency;
  const findNote = (id) => state.notes.find((n) => n.id === id);

  function updateCountBadge() {
    const total = state.notes.length;
    const shown = state.notes.filter(matchesFilter).length;
    els.noteCountBadge.textContent =
      state.filterUrgency === 'all' ? `${total} ${total === 1 ? 'note' : 'notes'}` : `${shown} of ${total} notes`;
  }

  // ==================== CANVAS SIZE ====================
  const canvasSize = { w: 0, h: 0 };
  const columnsWidth = () => {
    const n = state.columns.length;
    return COL_PAD * 2 + n * COL_W + Math.max(0, n - 1) * COL_GAP;
  };
  const columnX = (index) => COL_PAD + index * (COL_W + COL_GAP) + 6;

  function updateCanvasSize(extraRight = 0, extraBottom = 0) {
    let w = Math.max(1440, columnsWidth(), extraRight);
    let h = Math.max(1100, extraBottom);
    for (const n of state.notes) {
      w = Math.max(w, n.x + 420);
      h = Math.max(h, n.y + 440);
    }
    if (w !== canvasSize.w) els.canvas.style.minWidth = `${(canvasSize.w = w)}px`;
    if (h !== canvasSize.h) els.canvas.style.minHeight = `${(canvasSize.h = h)}px`;
  }

  // ==================== COLUMNS ====================
  function renderColumns() {
    const headerRow = els.columnsHeaderRow;
    const lanes = els.columnGuideLanes;
    headerRow.replaceChildren();
    lanes.replaceChildren();

    state.columns.forEach((col, index) => {
      const colEl = el(
        'div',
        'pointer-events-auto shrink-0 flex items-center gap-2 px-3 py-2 rounded-2xl bg-white/90 dark:bg-slate-900/90 backdrop-blur-md border border-slate-200/90 dark:border-slate-700/90 shadow-xs group transition hover:border-indigo-400 dark:hover:border-indigo-500'
      );
      colEl.style.width = `${COL_W}px`;

      const symbolInput = el(
        'input',
        'w-9 h-9 shrink-0 text-center text-lg rounded-xl bg-slate-100 dark:bg-slate-800 border border-transparent focus:border-indigo-500 focus:bg-white dark:focus:bg-slate-950 focus:outline-none cursor-text transition'
      );
      symbolInput.type = 'text';
      symbolInput.maxLength = 8;
      symbolInput.value = col.symbol || '📌';
      symbolInput.title = 'Type any emoji or symbol';
      symbolInput.setAttribute('aria-label', 'Column symbol');
      symbolInput.addEventListener('input', (e) => {
        col.symbol = e.target.value;
        touchColumns();
        changed();
      });

      const titleInput = el(
        'input',
        'flex-1 min-w-0 bg-transparent font-extrabold text-xs sm:text-sm tracking-wide uppercase text-slate-800 dark:text-slate-100 focus:outline-none focus:bg-slate-100/70 dark:focus:bg-slate-800/70 px-2 py-1.5 rounded-lg transition'
      );
      titleInput.type = 'text';
      titleInput.value = col.title;
      titleInput.placeholder = 'Subject header...';
      titleInput.title = 'Edit column header';
      titleInput.setAttribute('aria-label', 'Column title');
      titleInput.addEventListener('input', (e) => {
        col.title = e.target.value;
        touchColumns();
        changed();
      });
      titleInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') e.target.blur();
      });

      const addHereBtn = el('button', 'p-1.5 rounded-lg text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 dark:hover:bg-indigo-950/60 transition cursor-pointer');
      addHereBtn.type = 'button';
      addHereBtn.title = 'Add a note in this column';
      addHereBtn.innerHTML = SVG.plus;
      addHereBtn.addEventListener('click', () => {
        createNewNote(columnX(index) + Math.floor(Math.random() * 10), 95 + Math.floor(Math.random() * 45));
      });

      const delColBtn = el('button', 'hover-reveal p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/60 transition cursor-pointer');
      delColBtn.type = 'button';
      delColBtn.title = 'Remove column header';
      delColBtn.innerHTML = SVG.x;
      delColBtn.addEventListener('click', () => deleteColumn(col.id));

      colEl.append(symbolInput, titleInput, addHereBtn, delColBtn);
      headerRow.appendChild(colEl);

      const lane = el('div', 'shrink-0 border-x border-dashed border-slate-300/45 dark:border-slate-800/70 rounded-2xl');
      lane.style.width = `${COL_W}px`;
      lanes.appendChild(lane);
    });
    updateCanvasSize();
  }

  function addColumn() {
    const symbols = ['🎯', '📌', '🔥', '🧩', '📅', '🛠️', '✨'];
    state.columns.push({
      id: uid('col'),
      symbol: symbols[state.columns.length % symbols.length],
      title: `SUBJECT ${state.columns.length + 1}`,
    });
    touchColumns();
    changed();
    renderColumns();
    const inputs = els.columnsHeaderRow.querySelectorAll('input[aria-label="Column title"]');
    const last = inputs[inputs.length - 1];
    if (last) {
      last.scrollIntoView({ behavior: 'smooth', inline: 'end', block: 'nearest' });
      if (!matchMedia('(hover: none)').matches) setTimeout(() => last.select(), 250);
    }
    showToast('Added a new column');
  }

  function deleteColumn(colId) {
    if (state.columns.length <= 1) {
      showToast('Keep at least one column header');
      return;
    }
    const idx = state.columns.findIndex((c) => c.id === colId);
    if (idx < 0) return;
    const [removed] = state.columns.splice(idx, 1);
    touchColumns();
    changed();
    renderColumns();
    showToast(`Removed “${removed.title || 'column'}”`, {
      label: 'Undo',
      onClick: () => {
        state.columns.splice(idx, 0, removed);
        touchColumns();
        changed();
        renderColumns();
      },
    });
  }

  // ==================== NOTES ====================
  const cardEls = new Map();

  function renderNotes() {
    els.layer.replaceChildren();
    cardEls.clear();
    const frag = document.createDocumentFragment();
    state.notes.filter(matchesFilter).forEach((note) => {
      const card = buildCard(note);
      cardEls.set(note.id, card);
      frag.appendChild(card);
    });
    els.layer.appendChild(frag);
    updateCountBadge();
    updateCanvasSize();
  }

  /** Re-render a single note card (much cheaper than redrawing the board). */
  function refreshCard(noteId) {
    const note = findNote(noteId);
    const old = cardEls.get(noteId);
    if (!note || !matchesFilter(note)) {
      if (old) old.remove();
      cardEls.delete(noteId);
      updateCountBadge();
      return;
    }
    const card = buildCard(note);
    if (old) old.replaceWith(card);
    else els.layer.appendChild(card);
    cardEls.set(noteId, card);
    updateCountBadge();
  }

  function buildCard(note) {
    const colorStyle = NOTE_COLORS[note.color] || NOTE_COLORS.amber;
    const urgencyInfo = URGENCY_CONFIG[note.urgency] || URGENCY_CONFIG.normal;
    const isCompact = note.compact;

    const card = el(
      'div',
      [
        'note-card absolute rounded-2xl border-2 transition-shadow duration-150 flex flex-col overflow-hidden',
        isCompact ? 'w-[245px]' : 'w-[295px] sm:w-[315px]',
        colorStyle.cardLight,
        colorStyle.cardDark,
        'shadow-note dark:shadow-note-dark hover:shadow-note-hover',
      ].join(' ')
    );
    card.dataset.noteId = note.id;
    card.style.left = `${note.x}px`;
    card.style.top = `${note.y}px`;
    card.style.zIndex = note.zIndex;

    card.appendChild(el('div', `h-1.5 w-full ${urgencyInfo.stripeClass}`));

    // Drag handle header
    const header = el('div', `drag-handle flex items-center justify-between gap-1.5 px-3 py-2 cursor-grab active:cursor-grabbing ${colorStyle.headerTint}`);
    const leftMeta = el('div', 'flex items-center gap-1.5 min-w-0');
    const urgencyPill = el('button', `px-2 py-0.5 rounded-full text-[10px] font-extrabold tracking-wider flex items-center gap-1 cursor-pointer transition hover:scale-105 ${urgencyInfo.badgeClass}`);
    urgencyPill.type = 'button';
    urgencyPill.title = 'Tap to cycle urgency';
    urgencyPill.innerHTML = `<span>${urgencyInfo.emoji}</span><span>${urgencyInfo.label}</span>`;
    urgencyPill.addEventListener('click', (e) => {
      e.stopPropagation();
      cycleNoteUrgency(note.id);
    });
    leftMeta.appendChild(urgencyPill);

    const rightActions = el('div', 'flex items-center gap-1');
    const collapseBtn = el('button', 'p-1.5 rounded-lg hover:bg-black/10 dark:hover:bg-white/10 transition cursor-pointer');
    collapseBtn.type = 'button';
    collapseBtn.title = isCompact ? 'Expand full note' : 'Collapse to 20-char glance';
    collapseBtn.innerHTML = isCompact ? SVG.expand : SVG.collapse;
    collapseBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      note.compact = !note.compact;
      touch(note, 'compact');
      bringNoteToFront(note.id);
      changed();
      refreshCard(note.id);
    });

    const editBtn = el('button', 'p-1.5 rounded-lg hover:bg-black/10 dark:hover:bg-white/10 transition cursor-pointer');
    editBtn.type = 'button';
    editBtn.title = 'Open editor & folder';
    editBtn.innerHTML = SVG.edit;
    editBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      openNoteModal(note.id);
    });

    rightActions.append(collapseBtn, editBtn);
    header.append(leftMeta, rightActions);
    card.appendChild(header);

    // Content
    const content = el('div', 'p-3 flex-1 flex flex-col gap-2 cursor-pointer');
    content.addEventListener('dblclick', (e) => {
      if (!e.target.closest('button')) openNoteModal(note.id);
    });
    content.addEventListener('click', (e) => {
      // Phones/tablets: a single tap opens the note (double-click is unreliable on touch)
      if (lastPointerType !== 'mouse' && !e.target.closest('button, a')) openNoteModal(note.id);
    });

    content.appendChild(el('h3', 'font-extrabold text-sm leading-snug tracking-tight break-words', note.title || 'Untitled Note'));

    if (isCompact) {
      const snippetBox = el('div', 'px-2.5 py-1.5 rounded-xl bg-black/5 dark:bg-white/10 font-mono text-xs font-semibold tracking-tight flex items-center justify-between gap-2');
      snippetBox.append(el('span', 'truncate', toTwentyCharSnippet(note.body)), el('span', 'text-[9px] uppercase opacity-60 shrink-0', '20c'));
      content.appendChild(snippetBox);
    } else {
      content.appendChild(
        el(
          'div',
          'note-body-scroll text-xs sm:text-[13px] leading-relaxed opacity-90 whitespace-pre-wrap break-words max-h-48 overflow-y-auto pr-1 select-text',
          note.body || 'Tap or double-click to write your note...'
        )
      );
    }

    // Folder footer
    const footer = el('div', 'mt-auto pt-2 border-t border-black/10 dark:border-white/10 flex items-center justify-between gap-1.5');
    const atts = note.attachments;
    const folderBtn = el('button', 'flex-1 min-w-0 flex items-center gap-1.5 px-2 py-1 rounded-lg bg-black/5 hover:bg-black/10 dark:bg-white/10 dark:hover:bg-white/15 text-left transition cursor-pointer');
    folderBtn.type = 'button';
    folderBtn.title = atts.length ? `Folder (${atts.length} files): ${atts.map((a) => a.name).join(', ')}` : 'Open folder or attach files';
    if (atts.length) {
      folderBtn.append(el('span', 'text-xs shrink-0', '📁'), el('span', 'font-mono text-[11px] font-semibold truncate', toTwentyCharSnippet(atts[0].name)));
      if (atts.length > 1) folderBtn.append(el('span', 'ml-auto shrink-0 px-1.5 rounded-full bg-black/15 dark:bg-white/20 text-[10px] font-bold', `+${atts.length - 1}`));
    } else {
      folderBtn.append(el('span', 'text-xs opacity-70', '📂'), el('span', 'text-[11px] font-medium opacity-70 truncate', 'Empty folder'));
    }
    folderBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      openNoteModal(note.id);
    });

    const quickUploadBtn = el('button', 'p-1.5 rounded-lg bg-black/5 hover:bg-black/15 dark:bg-white/10 dark:hover:bg-white/20 transition cursor-pointer shrink-0');
    quickUploadBtn.type = 'button';
    quickUploadBtn.title = 'Upload file into this note folder';
    quickUploadBtn.innerHTML = SVG.clip;
    quickUploadBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      quickUploadTargetNoteId = note.id;
      $('quickCardFileInput').click();
    });

    footer.append(folderBtn, quickUploadBtn);
    content.appendChild(footer);
    card.appendChild(content);

    // Drop files from the computer straight onto a note
    card.addEventListener('dragover', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      card.classList.add('note-file-dragover');
    });
    card.addEventListener('dragleave', () => card.classList.remove('note-file-dragover'));
    card.addEventListener('drop', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
      card.classList.remove('note-file-dragover');
      attachFilesToNote(note.id, e.dataTransfer.files);
    });

    card.addEventListener('pointerdown', () => bringNoteToFront(note.id));
    attachDrag(card, header, note);
    return card;
  }

  // ==================== DRAG ENGINE (Pointer Events: mouse, touch, pen) ====================
  let currentDrag = null;

  function attachDrag(card, handle, note) {
    handle.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (e.target.closest('button, input, a')) return;
      if (pinch) return;
      e.preventDefault();

      const scroller = els.scroller;
      const zoom = state.view.zoom;
      const start = { cx: e.clientX, cy: e.clientY, sl: scroller.scrollLeft, st: scroller.scrollTop, x: note.x, y: note.y };
      let lastX = e.clientX;
      let lastY = e.clientY;
      let moved = false;
      let paintRaf = 0;
      let edgeRaf = 0;
      try {
        handle.setPointerCapture(e.pointerId);
      } catch (_) {}

      const target = () => ({
        x: Math.max(MIN_X, Math.round(start.x + (lastX - start.cx + scroller.scrollLeft - start.sl) / zoom)),
        y: Math.max(MIN_Y, Math.round(start.y + (lastY - start.cy + scroller.scrollTop - start.st) / zoom)),
      });

      const paint = () => {
        paintRaf = 0;
        const t = target();
        card.style.transform = `translate3d(${t.x - start.x}px, ${t.y - start.y}px, 0) rotate(0.6deg) scale(1.025)`;
        if (t.x + 420 > canvasSize.w || t.y + 440 > canvasSize.h) updateCanvasSize(t.x + 520, t.y + 540);
      };
      const schedulePaint = () => {
        if (!paintRaf) paintRaf = requestAnimationFrame(paint);
      };

      // Auto-scroll the board when a note is dragged near the screen edge
      const edgeScroll = () => {
        edgeRaf = 0;
        if (!currentDrag) return;
        const r = scroller.getBoundingClientRect();
        const edge = 44;
        const speed = 16;
        let vx = 0;
        let vy = 0;
        if (lastX < r.left + edge) vx = -speed;
        else if (lastX > r.right - edge) vx = speed;
        if (lastY < r.top + edge) vy = -speed;
        else if (lastY > r.bottom - edge) vy = speed;
        if (vx || vy) {
          const beforeL = scroller.scrollLeft;
          const beforeT = scroller.scrollTop;
          scroller.scrollLeft += vx;
          scroller.scrollTop += vy;
          if (scroller.scrollLeft !== beforeL || scroller.scrollTop !== beforeT) schedulePaint();
          edgeRaf = requestAnimationFrame(edgeScroll);
        }
      };

      const onMove = (ev) => {
        if (ev.pointerId !== e.pointerId) return;
        lastX = ev.clientX;
        lastY = ev.clientY;
        if (!moved) {
          if (Math.hypot(lastX - start.cx, lastY - start.cy) < 4) return;
          moved = true;
          card.classList.add('note-dragging');
        }
        schedulePaint();
        if (!edgeRaf) edgeRaf = requestAnimationFrame(edgeScroll);
      };

      const finish = (commit) => {
        handle.removeEventListener('pointermove', onMove);
        handle.removeEventListener('pointerup', onUp);
        handle.removeEventListener('pointercancel', onCancel);
        cancelAnimationFrame(paintRaf);
        cancelAnimationFrame(edgeRaf);
        currentDrag = null;
        card.classList.remove('note-dragging');
        card.style.transform = '';
        if (moved && commit) {
          const t = target();
          note.x = t.x;
          note.y = t.y;
          touch(note, 'pos');
          changed();
        }
        card.style.left = `${note.x}px`;
        card.style.top = `${note.y}px`;
        updateCanvasSize();
      };
      const onUp = (ev) => ev.pointerId === e.pointerId && finish(true);
      const onCancel = (ev) => ev.pointerId === e.pointerId && finish(true);

      handle.addEventListener('pointermove', onMove);
      handle.addEventListener('pointerup', onUp);
      handle.addEventListener('pointercancel', onCancel);
      currentDrag = { cancel: () => finish(false) };
    });
  }

  function bringNoteToFront(noteId) {
    const note = findNote(noteId);
    if (!note || note.zIndex >= state.maxZ) return;
    state.maxZ += 1;
    note.zIndex = state.maxZ;
    touch(note, 'z');
    const card = cardEls.get(noteId);
    if (card) card.style.zIndex = note.zIndex;
    changed();
  }

  function cycleNoteUrgency(noteId) {
    const note = findNote(noteId);
    if (!note) return;
    note.urgency = URGENCY_ORDER[(URGENCY_ORDER.indexOf(note.urgency) + 1) % URGENCY_ORDER.length];
    touch(note, 'urgency');
    bringNoteToFront(noteId);
    changed();
    refreshCard(noteId);
    const u = URGENCY_CONFIG[note.urgency];
    showToast(matchesFilter(note) ? `Urgency set to ${u.emoji} ${u.label}` : `Set to ${u.emoji} ${u.label} (hidden by filter)`);
  }

  function createNewNote(customX = null, customY = null, { openEditor = true, title = 'New Sticky Note' } = {}) {
    const z = state.view.zoom;
    const x = customX ?? Math.round(els.scroller.scrollLeft / z + 40 + Math.random() * 140);
    const y = customY ?? Math.round(els.scroller.scrollTop / z + 95 + Math.random() * 90);
    state.maxZ += 1;
    const now = Date.now();
    const note = {
      id: uid('note'),
      title,
      body: '',
      // While a filter is on, new notes take that urgency so they don't vanish
      urgency: state.filterUrgency !== 'all' ? state.filterUrgency : 'normal',
      color: 'amber',
      x: Math.max(MIN_X, Math.round(x)),
      y: Math.max(MIN_Y, Math.round(y)),
      zIndex: state.maxZ,
      compact: false,
      attachments: [],
      createdAt: now,
      updatedAt: now,
      revivedAt: 0,
      ft: Object.fromEntries(FT_FIELDS.map((f) => [f, now])),
    };
    state.notes.push(note);
    changed();
    refreshCard(note.id);
    updateCanvasSize();
    if (openEditor) openNoteModal(note.id, { isNew: true });
    return note;
  }

  function deleteNote(noteId) {
    const idx = state.notes.findIndex((n) => n.id === noteId);
    if (idx < 0) return;
    const [note] = state.notes.splice(idx, 1);
    state.deletedNotes[noteId] = Date.now();
    refreshCard(noteId);
    changed();
    const timer = purgeFilesLater(note.attachments);
    showToast(`🗑 Deleted “${toTwentyCharSnippet(note.title)}”`, {
      label: 'Undo',
      onClick: () => {
        clearTimeout(timer);
        note.attachments.forEach((a) => heldFileIds.delete(a.id));
        delete state.deletedNotes[note.id];
        note.revivedAt = Date.now();
        state.notes.splice(Math.min(idx, state.notes.length), 0, note);
        changed();
        refreshCard(note.id);
        updateCanvasSize();
      },
    });
  }

  // ==================== FILE ATTACHMENTS ====================
  let quickUploadTargetNoteId = null;

  async function attachFilesToNote(noteId, fileList) {
    const note = findNote(noteId);
    if (!note || !fileList || !fileList.length) return;
    const files = Array.from(fileList);
    let stored = 0;
    for (const file of files) {
      const att = {
        id: uid('att'),
        name: file.name || 'file',
        size: file.size,
        type: file.type || 'application/octet-stream',
        hasData: false,
        sample: false,
        addedAt: Date.now(),
        revivedAt: 0,
        remote: false,
        path: '',
        localOnly: Sync.isOn() && file.size > Sync.MAX_BYTES,
      };
      if (att.localOnly) showToast(`${toTwentyCharSnippet(att.name)} is over GitHub’s 100 MB limit — it stays on this device only`, null, 5000);
      try {
        await DB.put('files', att.id, file);
        att.hasData = true;
        stored++;
      } catch (err) {
        console.error(err);
        showToast(`⚠️ Couldn't store ${toTwentyCharSnippet(att.name)} — storage full?`);
      }
      note.attachments.push(att);
    }
    note.updatedAt = Date.now();
    changed();
    refreshCard(noteId);
    if (activeModalNoteId === noteId) renderModalAttachments(note);
    if (stored) showToast(`📁 Added ${stored} file${stored > 1 ? 's' : ''} to “${toTwentyCharSnippet(note.title)}”`);
  }

  // ==================== MODAL EDITOR & FOLDER ====================
  let activeModalNoteId = null;
  let modalObjectUrls = [];
  let attachmentsRenderToken = 0;

  function openNoteModal(noteId, { isNew = false } = {}) {
    const note = findNote(noteId);
    if (!note) return;
    activeModalNoteId = noteId;
    bringNoteToFront(noteId);
    els.modalTitleInput.value = note.title;
    els.modalBodyInput.value = note.body;
    els.modalCoordsLabel.textContent = `X: ${note.x}px • Y: ${note.y}px • Layer #${note.zIndex}`;
    updateModalSnippetPreview(note.body);
    renderModalPickers(note);
    renderModalAttachments(note);
    els.noteModal.classList.remove('hidden');
    if (isNew) {
      setTimeout(() => {
        els.modalTitleInput.focus();
        els.modalTitleInput.select();
      }, 60);
    }
  }

  function closeNoteModal() {
    if (!activeModalNoteId) return;
    const note = findNote(activeModalNoteId);
    if (note) {
      const title = els.modalTitleInput.value.trim() || 'Untitled Note';
      if (title !== note.title) {
        note.title = title;
        touch(note, 'title');
        changed();
      }
    }
    const id = activeModalNoteId;
    activeModalNoteId = null;
    els.noteModal.classList.add('hidden');
    revokeModalUrls();
    refreshCard(id);
    saveState();
  }

  function revokeModalUrls() {
    modalObjectUrls.forEach((u) => URL.revokeObjectURL(u));
    modalObjectUrls = [];
  }

  function updateModalSnippetPreview(text) {
    els.modalSnippetPreview.textContent = `20-char glance: "${toTwentyCharSnippet(text)}"`;
  }

  function renderModalPickers(note) {
    const u = URGENCY_CONFIG[note.urgency] || URGENCY_CONFIG.normal;
    els.modalUrgencyBadge.className = `px-2.5 py-1 rounded-full text-xs font-extrabold tracking-wider whitespace-nowrap ${u.badgeClass}`;
    els.modalUrgencyBadge.textContent = `${u.emoji} ${u.label}`;

    document.querySelectorAll('#modalUrgencyPicker .urgency-opt').forEach((btn) => {
      btn.className =
        btn.dataset.urgency === note.urgency
          ? 'urgency-opt flex items-center gap-1.5 px-3 py-2 rounded-xl border-2 border-indigo-600 bg-indigo-50 dark:bg-indigo-950/60 text-indigo-900 dark:text-indigo-200 text-xs font-extrabold cursor-pointer transition'
          : 'urgency-opt flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold cursor-pointer transition';
    });

    els.modalColorPicker.replaceChildren();
    Object.entries(NOTE_COLORS).forEach(([key, cfg]) => {
      const sw = el(
        'button',
        `w-8 h-8 rounded-full transition transform cursor-pointer ${
          note.color === key ? 'ring-2 ring-offset-2 ring-indigo-600 dark:ring-offset-slate-900 scale-110' : 'opacity-80 hover:opacity-100 hover:scale-105'
        }`
      );
      sw.type = 'button';
      sw.title = cfg.name;
      sw.setAttribute('aria-label', cfg.name);
      sw.style.backgroundColor = cfg.swatch;
      sw.addEventListener('click', () => {
        note.color = key;
        touch(note, 'color');
        renderModalPickers(note);
        changed();
        refreshCard(note.id);
      });
      els.modalColorPicker.appendChild(sw);
    });
  }

  async function renderModalAttachments(note) {
    const token = ++attachmentsRenderToken;
    const list = els.modalAttachmentsList;

    if (!note.attachments.length) {
      revokeModalUrls();
      const empty = el('div', 'text-center py-5 px-3 text-xs text-slate-400 dark:text-slate-500 border border-dashed border-slate-300 dark:border-slate-700 rounded-xl');
      empty.append('No files in this folder yet. Tap ', el('strong', '', '+ Upload Files'), ' or drop files onto any sticky note.');
      list.replaceChildren(empty);
      return;
    }

    const blobs = await Promise.all(
      note.attachments.map((a) => (a.hasData ? DB.get('files', a.id).catch(() => null) : Promise.resolve(null)))
    );
    if (token !== attachmentsRenderToken) return; // a newer render started
    revokeModalUrls();

    const rows = note.attachments.map((att, i) => {
      const blob = blobs[i];
      const url = blob ? URL.createObjectURL(blob) : '';
      if (url) modalObjectUrls.push(url);

      const row = el('div', 'flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700');
      const left = el('div', 'flex items-center gap-2.5 min-w-0');
      if (url && /^image\//.test(att.type)) {
        const img = el('img', 'w-9 h-9 rounded-lg object-cover shrink-0 bg-slate-100 dark:bg-slate-800');
        img.src = url;
        img.alt = '';
        left.appendChild(img);
      } else {
        left.appendChild(el('span', 'w-9 text-center text-lg shrink-0', fileIcon(att.type, att.name)));
      }
      const meta = el('div', 'min-w-0');
      const nameEl = el('div', 'text-xs font-bold truncate', att.name);
      nameEl.title = att.name;
      const tooBigToAutoFetch = typeof att.size === 'number' && att.size > Sync.AUTO_DOWNLOAD_MAX;
      let where = '';
      if (!blob && att.remote) where = tooBigToAutoFetch ? ' • in the cloud' : ' • downloading…';
      else if (!blob && att.sample) where = ' • sample (no file)';
      else if (!blob && att.localOnly) where = ' • too big to sync (on the device that added it)';
      else if (!blob) where = ' • waiting for the device that added it';
      else if (Sync.isOn() && !att.remote && !att.localOnly) where = ' • uploading…';
      if (!blob && att.remote && !tooBigToAutoFetch && Sync.isOn()) Sync.fetchFile(att).catch(() => {});
      const sub = el('div', 'text-[11px] font-mono text-slate-400 truncate', `${formatSize(att.size)}${where}`);
      meta.append(nameEl, sub);
      left.appendChild(meta);

      const actions = el('div', 'flex items-center gap-1.5 shrink-0');
      if (url) {
        const openLink = el('a', 'px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-[11px] font-semibold transition', 'Open');
        openLink.href = url;
        openLink.target = '_blank';
        openLink.rel = 'noopener';
        const dl = el('a', 'px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-[11px] font-semibold transition', 'Save');
        dl.href = url;
        dl.download = att.name;
        dl.title = 'Download a copy';
        actions.append(openLink, dl);
      }
      if (!blob && att.remote && tooBigToAutoFetch && Sync.isOn()) {
        const getBtn = el('button', 'px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-semibold transition cursor-pointer', 'Get');
        getBtn.type = 'button';
        getBtn.addEventListener('click', () => {
          getBtn.textContent = '…';
          Sync.fetchFile(att).catch((err) => showToast(`⚠️ ${err.message}`));
        });
        actions.appendChild(getBtn);
      }
      const removeBtn = el('button', 'p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition cursor-pointer');
      removeBtn.type = 'button';
      removeBtn.title = 'Remove file from folder';
      removeBtn.innerHTML = SVG.x;
      removeBtn.addEventListener('click', () => removeAttachment(note, att.id));
      actions.appendChild(removeBtn);

      row.append(left, actions);
      return row;
    });
    list.replaceChildren(...rows);
  }

  function removeAttachment(note, attId) {
    const idx = note.attachments.findIndex((a) => a.id === attId);
    if (idx < 0) return;
    const [att] = note.attachments.splice(idx, 1);
    state.deletedAtts[att.id] = Date.now();
    note.updatedAt = Date.now();
    changed();
    refreshCard(note.id);
    if (activeModalNoteId === note.id) renderModalAttachments(note);
    const timer = purgeFilesLater([att]);
    showToast(`Removed ${toTwentyCharSnippet(att.name)}`, {
      label: 'Undo',
      onClick: () => {
        clearTimeout(timer);
        heldFileIds.delete(att.id);
        delete state.deletedAtts[att.id];
        att.revivedAt = Date.now();
        const live = findNote(note.id) || note;
        live.attachments.splice(Math.min(idx, live.attachments.length), 0, att);
        changed();
        refreshCard(live.id);
        if (activeModalNoteId === live.id) renderModalAttachments(live);
      },
    });
  }

  // ==================== ZOOM & PAN ====================
  let pinch = null;

  function applyZoom() {
    els.canvas.style.zoom = state.view.zoom;
    els.zoomResetBtn.textContent = `${Math.round(state.view.zoom * 100)}%`;
  }

  /** Zoom while keeping the board point under (clientX, clientY) fixed on screen. */
  function setZoom(next, clientX, clientY) {
    const z0 = state.view.zoom;
    const z1 = clamp(Math.round(next * 100) / 100, ZOOM_MIN, ZOOM_MAX);
    if (z1 === z0) return;
    const scroller = els.scroller;
    const r = scroller.getBoundingClientRect();
    const ax = (clientX ?? r.left + r.width / 2) - r.left;
    const ay = (clientY ?? r.top + r.height / 2) - r.top;
    const bx = (scroller.scrollLeft + ax) / z0;
    const by = (scroller.scrollTop + ay) / z0;
    state.view.zoom = z1;
    applyZoom();
    scroller.scrollLeft = bx * z1 - ax;
    scroller.scrollTop = by * z1 - ay;
    saveState();
  }

  function zoomToFit() {
    const notes = state.notes.filter(matchesFilter);
    const scroller = els.scroller;
    if (!notes.length) {
      setZoom(1);
      scroller.scrollTo({ left: 0, top: 0 });
      return;
    }
    const z0 = state.view.zoom;
    const layerTop = (els.layer.getBoundingClientRect().top - els.canvas.getBoundingClientRect().top) / z0;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    notes.forEach((n) => {
      const card = cardEls.get(n.id);
      const rect = card ? card.getBoundingClientRect() : null;
      const w = rect ? rect.width / z0 : 315;
      const h = rect ? rect.height / z0 : 220;
      minX = Math.min(minX, n.x);
      minY = Math.min(minY, n.y + layerTop);
      maxX = Math.max(maxX, n.x + w);
      maxY = Math.max(maxY, n.y + layerTop + h);
    });
    const pad = 28;
    const headerSpace = 64;
    const z = clamp(
      Math.min(scroller.clientWidth / (maxX - minX + pad * 2), scroller.clientHeight / (maxY - minY + pad * 2 + headerSpace)),
      ZOOM_MIN,
      1
    );
    state.view.zoom = Math.floor(z * 100) / 100;
    applyZoom();
    scroller.scrollLeft = Math.max(0, (minX - pad) * state.view.zoom);
    scroller.scrollTop = Math.max(0, (minY - pad - headerSpace) * state.view.zoom);
    saveState();
  }

  function initZoomGestures() {
    const scroller = els.scroller;

    // Ctrl/⌘ + wheel and trackpad pinch
    scroller.addEventListener(
      'wheel',
      (e) => {
        if (!(e.ctrlKey || e.metaKey)) return;
        e.preventDefault();
        const dy = clamp(e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY, -50, 50);
        setZoom(state.view.zoom * Math.exp(-dy * 0.0035), e.clientX, e.clientY);
      },
      { passive: false }
    );

    // Two-finger pinch zoom + pan on phones / tablets
    const dist = (a, b) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    scroller.addEventListener(
      'touchstart',
      (e) => {
        if (e.touches.length === 2) {
          if (currentDrag) currentDrag.cancel();
          const [a, b] = e.touches;
          pinch = { d: dist(a, b), z: state.view.zoom, mx: (a.clientX + b.clientX) / 2, my: (a.clientY + b.clientY) / 2 };
        }
      },
      { passive: true }
    );
    scroller.addEventListener(
      'touchmove',
      (e) => {
        if (!pinch || e.touches.length !== 2) return;
        if (e.cancelable) e.preventDefault();
        const [a, b] = e.touches;
        const mx = (a.clientX + b.clientX) / 2;
        const my = (a.clientY + b.clientY) / 2;
        setZoom((pinch.z * dist(a, b)) / pinch.d, mx, my);
        scroller.scrollLeft -= mx - pinch.mx;
        scroller.scrollTop -= my - pinch.my;
        pinch.mx = mx;
        pinch.my = my;
      },
      { passive: false }
    );
    const endPinch = (e) => {
      if (e.touches.length < 2) pinch = null;
    };
    scroller.addEventListener('touchend', endPinch);
    scroller.addEventListener('touchcancel', endPinch);

    // iOS Safari: stop the page itself from zooming
    document.addEventListener('gesturestart', (e) => e.preventDefault());

    // Remember where you were on the board
    scroller.addEventListener(
      'scroll',
      () => {
        state.view.scrollX = Math.round(scroller.scrollLeft);
        state.view.scrollY = Math.round(scroller.scrollTop);
        saveState();
      },
      { passive: true }
    );
  }

  // ==================== EXPORT / IMPORT ====================
  async function exportBoard() {
    flushSave();
    showToast('Packing backup…');
    const files = {};
    for (const n of state.notes) {
      for (const a of n.attachments) {
        if (!a.hasData) continue;
        try {
          const blob = await DB.get('files', a.id);
          if (blob) files[a.id] = await blobToDataURL(blob);
        } catch (err) {
          console.warn('Skipping file in export', a.name, err);
        }
      }
    }
    const payload = { app: 'StickyBoard Studio', format: 2, appVersion: APP_VERSION, exportedAt: new Date().toISOString(), board: state, files };
    const name = `stickyboard-backup-${new Date().toISOString().slice(0, 10)}.json`;
    const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });

    // On phones, hand the file to the share sheet (save to Files / Drive / email)
    const shareFile = typeof File === 'function' ? new File([blob], name, { type: 'application/json' }) : null;
    if (shareFile && matchMedia('(hover: none)').matches && navigator.canShare && navigator.canShare({ files: [shareFile] })) {
      try {
        await navigator.share({ files: [shareFile], title: 'StickyBoard backup' });
        showToast('📦 Backup shared');
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return;
      }
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    showToast(`📦 Backup saved (${formatBytes(blob.size)})`);
  }

  async function importBoardFile(file) {
    let parsed;
    try {
      parsed = JSON.parse(await file.text());
    } catch (err) {
      showToast('⚠️ That file is not a StickyBoard backup');
      return;
    }
    let board = null;
    let filesMap = null;
    if (parsed && parsed.format === 2 && parsed.board) {
      board = parsed.board;
      filesMap = parsed.files || {};
    } else if (parsed && Array.isArray(parsed.notes) && Array.isArray(parsed.columns)) {
      board = parsed; // original single-file version export
    }
    if (!board) {
      showToast('⚠️ That file is not a StickyBoard backup');
      return;
    }
    const count = Array.isArray(board.notes) ? board.notes.length : 0;
    const ok = await confirmDialog({
      title: 'Replace this board?',
      message: `The backup has ${count} note${count === 1 ? '' : 's'}. Importing replaces everything currently on this board, including its files.`,
      okLabel: 'Import',
      danger: true,
    });
    if (!ok) return;
    try {
      heldFileIds.clear();
      replaceBoardContent(await ingestBoard(board, filesMap));
      await persistNow();
      renderAll(true);
      showToast(`📥 Imported ${count} note${count === 1 ? '' : 's'}`);
    } catch (err) {
      console.error(err);
      showToast('⚠️ Import failed — storage may be full');
    }
  }

  // ==================== BOARD-LEVEL ACTIONS ====================
  async function clearBoard() {
    const ok = await confirmDialog({
      title: 'Clear the whole board?',
      message: 'Deletes every note and every attached file. Your columns stay. Export a backup first if you might want them back.',
      okLabel: 'Clear Board',
    });
    if (!ok) return;
    replaceBoardContent({ notes: [] }, { keepColumns: true });
    heldFileIds.clear();
    await DB.clear('files').catch(() => {});
    await persistNow();
    renderNotes();
    showToast('🧹 Board cleared');
  }

  async function resetSampleBoard() {
    const ok = await confirmDialog({
      title: 'Reset to the sample board?',
      message: 'Replaces your notes, columns and files with the demo board. This cannot be undone.',
      okLabel: 'Reset',
    });
    if (!ok) return;
    heldFileIds.clear();
    await DB.clear('files').catch(() => {});
    await seedSampleFiles();
    replaceBoardContent(normalizeState(getDefaultState()));
    await persistNow();
    renderAll(true);
    showToast('🔄 Sample whiteboard restored');
  }

  function setFilter(filter) {
    state.filterUrgency = filter;
    syncFilterButtons();
    renderNotes();
    saveState();
  }

  function renderAll(resetScroll = false) {
    applyTheme();
    syncFilterButtons();
    syncGlanceLabel();
    renderColumns();
    renderNotes();
    applyZoom();
    if (resetScroll) els.scroller.scrollTo({ left: 0, top: 0 });
  }

  // ==================== EVENTS ====================
  let lastPointerType = 'mouse';

  function initEventListeners() {
    document.addEventListener('pointerdown', (e) => (lastPointerType = e.pointerType || 'mouse'), true);

    $('themeToggleBtn').addEventListener('click', () => {
      state.theme = state.theme === 'light' ? 'dark' : 'light';
      applyTheme();
      saveState();
    });
    $('addNoteBtn').addEventListener('click', () => createNewNote());
    $('addColumnBtn').addEventListener('click', addColumn);

    $('toggleAllViewBtn').addEventListener('click', () => {
      state.globalCompact = !state.globalCompact;
      state.notes.forEach((n) => {
        n.compact = state.globalCompact;
        touch(n, 'compact');
      });
      syncGlanceLabel();
      changed();
      renderNotes();
      showToast(state.globalCompact ? 'All notes in 20-char glance view' : 'Expanded all notes');
    });

    document.querySelectorAll('.filter-btn').forEach((btn) => btn.addEventListener('click', () => setFilter(btn.dataset.filter)));

    // Menu
    const menu = els.boardMenuDropdown;
    $('boardMenuBtn').addEventListener('click', (e) => {
      e.stopPropagation();
      menu.classList.toggle('hidden');
    });
    window.addEventListener('click', (e) => {
      if (!menu.contains(e.target)) menu.classList.add('hidden');
    });
    menu.addEventListener('click', (e) => {
      if (e.target.closest('button')) menu.classList.add('hidden');
    });
    $('exportBoardBtn').addEventListener('click', exportBoard);
    $('importBoardBtn').addEventListener('click', () => $('importFileInput').click());
    $('importFileInput').addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (file) importBoardFile(file);
    });
    $('clearFiltersBtn').addEventListener('click', () => setFilter('all'));
    $('clearBoardBtn').addEventListener('click', clearBoard);
    $('resetDemoBtn').addEventListener('click', resetSampleBoard);

    // Zoom buttons
    $('zoomInBtn').addEventListener('click', () => setZoom(state.view.zoom * 1.2));
    $('zoomOutBtn').addEventListener('click', () => setZoom(state.view.zoom / 1.2));
    $('zoomResetBtn').addEventListener('click', () => setZoom(1));
    $('zoomFitBtn').addEventListener('click', zoomToFit);

    // Modal
    $('closeModalBtn').addEventListener('click', closeNoteModal);
    $('modalSaveBtn').addEventListener('click', closeNoteModal);
    els.noteModal.addEventListener('click', (e) => {
      if (e.target === els.noteModal) closeNoteModal();
    });
    els.modalTitleInput.addEventListener('input', (e) => {
      const note = findNote(activeModalNoteId);
      if (!note) return;
      note.title = e.target.value;
      touch(note, 'title');
      changed();
    });
    els.modalTitleInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        els.modalBodyInput.focus();
      }
    });
    els.modalBodyInput.addEventListener('input', (e) => {
      updateModalSnippetPreview(e.target.value);
      const note = findNote(activeModalNoteId);
      if (!note) return;
      note.body = e.target.value;
      touch(note, 'body');
      changed();
    });
    document.querySelectorAll('#modalUrgencyPicker .urgency-opt').forEach((btn) => {
      btn.addEventListener('click', () => {
        const note = findNote(activeModalNoteId);
        if (!note) return;
        note.urgency = btn.dataset.urgency;
        touch(note, 'urgency');
        renderModalPickers(note);
        changed();
        refreshCard(note.id);
      });
    });
    $('modalFileInput').addEventListener('change', (e) => {
      if (activeModalNoteId && e.target.files.length) attachFilesToNote(activeModalNoteId, e.target.files);
      e.target.value = '';
    });
    $('quickCardFileInput').addEventListener('change', (e) => {
      if (quickUploadTargetNoteId && e.target.files.length) attachFilesToNote(quickUploadTargetNoteId, e.target.files);
      e.target.value = '';
      quickUploadTargetNoteId = null;
    });
    $('modalBringFrontBtn').addEventListener('click', () => {
      if (!activeModalNoteId) return;
      bringNoteToFront(activeModalNoteId);
      const note = findNote(activeModalNoteId);
      els.modalCoordsLabel.textContent = `X: ${note.x}px • Y: ${note.y}px • Layer #${note.zIndex}`;
      showToast('⬆️ Note moved to top of stack');
    });
    $('modalDeleteNoteBtn').addEventListener('click', () => {
      const id = activeModalNoteId;
      if (!id) return;
      closeNoteModal();
      deleteNote(id);
    });

    // Confirm dialog
    $('confirmCancelBtn').addEventListener('click', () => closeConfirm(false));
    $('confirmOkBtn').addEventListener('click', () => closeConfirm(true));
    els.confirmModal.addEventListener('click', (e) => {
      if (e.target === els.confirmModal) closeConfirm(false);
    });

    // Keyboard
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (!els.confirmModal.classList.contains('hidden')) closeConfirm(false);
        else if (!$('syncModal').classList.contains('hidden')) closeSyncModal();
        else if (activeModalNoteId) closeNoteModal();
        else els.boardMenuDropdown.classList.add('hidden');
      } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && activeModalNoteId) {
        closeNoteModal();
      }
    });

    // Drop files on empty board space → new note holding those files
    els.scroller.addEventListener('dragover', (e) => {
      if (hasFiles(e)) e.preventDefault();
    });
    els.scroller.addEventListener('drop', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.target.closest('[data-note-id]')) return;
      const z = state.view.zoom;
      const r = els.layer.getBoundingClientRect();
      const files = e.dataTransfer.files;
      const title = files.length === 1 ? files[0].name.replace(/\.[^.]+$/, '') : `${files.length} files`;
      const note = createNewNote((e.clientX - r.left) / z - 30, (e.clientY - r.top) / z - 20, { openEditor: false, title });
      attachFilesToNote(note.id, files);
    });
    // Never let a stray file drop navigate away from the board
    window.addEventListener('dragover', (e) => hasFiles(e) && e.preventDefault());
    window.addEventListener('drop', (e) => hasFiles(e) && e.preventDefault());

    // Save before the tab/app goes to the background
    document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && flushSave());
    window.addEventListener('pagehide', flushSave);
  }

  // ==================== INSTALL (PWA) & OFFLINE ====================
  function initAppShell() {
    if (els.installAppBtn) {
      let deferredPrompt = null;
      window.addEventListener('beforeinstallprompt', (e) => {
        e.preventDefault();
        deferredPrompt = e;
        els.installAppBtn.classList.remove('hidden');
      });
      window.addEventListener('appinstalled', () => {
        els.installAppBtn.classList.add('hidden');
        showToast('📲 StickyBoard installed');
      });
      if (IS_IOS && !IS_STANDALONE && !IS_EXTENSION) els.installAppBtn.classList.remove('hidden');
      els.installAppBtn.addEventListener('click', async () => {
        if (deferredPrompt) {
          deferredPrompt.prompt();
          try {
            await deferredPrompt.userChoice;
          } catch (_) {}
          deferredPrompt = null;
          els.installAppBtn.classList.add('hidden');
        } else if (IS_IOS) {
          showToast('Tap Share ⬆️ then “Add to Home Screen”', null, 6000);
        }
      });
    }

    if (!IS_EXTENSION && 'serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
      const hadController = !!navigator.serviceWorker.controller;
      navigator.serviceWorker.register('sw.js').catch((err) => console.warn('Offline cache not available', err));
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (hadController) showToast('✨ New version ready', { label: 'Reload', onClick: () => location.reload() }, 15000);
      });
    }

    // Ask the browser not to evict the board under storage pressure
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

    const where = IS_EXTENSION ? 'Chrome extension' : IS_STANDALONE ? 'installed app' : 'this browser';
    $('appVersionLabel').textContent = `v${APP_VERSION} • saved in ${where}${DB.isMemory ? ' (not saving!)' : ''}`;
  }

  // ==================== CLOUD SYNC (your private GitHub repo) ====================
  /**
   * Shared board lives in <owner>/<repo>/board.json; each attached file in files/<attId>/<name>.
   * Every device keeps its own full copy (works offline) and merges changes per field:
   * the newest edit of each note's title, body, color, position… wins, deletions are kept
   * as tombstones so they spread to other devices, and attachments merge by id.
   */
  const Sync = (() => {
    const BOARD_PATH = 'board.json';
    const POLL_MS = 30000;
    const PUSH_DELAY_MS = 3500;
    const MAX_BYTES = 95 * 1024 * 1024; // GitHub refuses files over 100 MB
    const AUTO_DOWNLOAD_MAX = 25 * 1024 * 1024;
    const TOMBSTONE_TTL = 180 * 24 * 3600 * 1000;
    const FIELD_KEYS = { title: ['title'], body: ['body'], urgency: ['urgency'], color: ['color'], pos: ['x', 'y'], z: ['zIndex'], compact: ['compact'] };

    let cfg = null; // { owner, repo, token, device, enabled, remoteSha, etag, lastSync, pendingDeletes }
    let status = 'off';
    let detail = '';
    let running = false;
    let rerun = false;
    let pushTimer = 0;
    let pollTimer = 0;
    let downloading = false;
    let knownRemoteCanon; // undefined = not fetched yet this session
    let localFileIds = new Set();
    const inFlight = new Map();

    class SyncError extends Error {}

    function apiBase() {
      // A local test server can stand in for GitHub, but only when the app itself runs on localhost.
      if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) {
        try {
          const o = localStorage.getItem('stickyboard_api_base');
          if (o) return o;
        } catch (_) {}
      }
      return 'https://api.github.com';
    }

    async function api(path, { method = 'GET', body = null, accept = 'application/vnd.github+json', headers = {} } = {}) {
      try {
        return await fetch(apiBase() + path, {
          method,
          cache: 'no-store',
          headers: { Authorization: `Bearer ${cfg.token}`, Accept: accept, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
          body: body ? JSON.stringify(body) : undefined,
        });
      } catch (err) {
        const e = new SyncError('Offline — will sync when you’re back online');
        e.offline = true;
        throw e;
      }
    }

    async function httpError(res, what = 'Sync') {
      let msg = '';
      try {
        msg = (await res.json()).message || '';
      } catch (_) {}
      const transient = (m) => Object.assign(new SyncError(m), { transient: true });
      if (res.status === 401) return new SyncError('GitHub rejected the access code (expired or deleted). Make a new one and reconnect.');
      if (res.status === 403 && /rate limit/i.test(msg)) return transient('GitHub asked us to slow down — will retry shortly.');
      if (res.status === 403) return new SyncError('The access code can’t save to the repo. Give it Contents: “Read and write”.');
      if (res.status === 404) return new SyncError('Can’t reach the notes repo. Was it renamed, or is the access code for a different repo?');
      if (res.status === 409 || res.status >= 500) return transient('GitHub was busy — will retry.');
      return new SyncError(`${what} failed (${res.status}${msg ? ': ' + msg : ''})`);
    }

    const enc = (s) => encodeURIComponent(s);
    const contentsPath = (p) => `/repos/${enc(cfg.owner)}/${enc(cfg.repo)}/contents/${p.split('/').map(enc).join('/')}`;
    const safeName = (name) => String(name).replace(/[^\w.\- ]+/g, '_').replace(/\s+/g, '_').slice(0, 80) || 'file';

    function bytesToB64(bytes) {
      let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      return btoa(bin);
    }
    function b64ToText(b64) {
      const bin = atob(String(b64).replace(/\s/g, ''));
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new TextDecoder().decode(bytes);
    }

    // ---------- board snapshot + merge ----------
    const byCreated = (a, b) => (a.createdAt || 0) - (b.createdAt || 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    const byAdded = (a, b) => (a.addedAt || 0) - (b.addedAt || 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

    function sharedOf(s) {
      return {
        columns: s.columns,
        columnsUpdatedAt: s.columnsUpdatedAt || 0,
        notes: [...s.notes].sort(byCreated).map((n) => ({ ...n, attachments: [...n.attachments].sort(byAdded).map(({ hasData, ...a }) => a) })),
        deletedNotes: s.deletedNotes || {},
        deletedAtts: s.deletedAtts || {},
      };
    }

    function canon(v) {
      if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
      if (v && typeof v === 'object') {
        return '{' + Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
      }
      return JSON.stringify(v);
    }

    const maxTimes = (a = {}, b = {}) => {
      const out = { ...a };
      for (const [k, t] of Object.entries(b)) out[k] = Math.max(out[k] || 0, t);
      return out;
    };
    // When a note was last really edited (bringing it to the front doesn't count)
    const liveAt = (n) => Math.max(n.createdAt || 0, n.revivedAt || 0, ...Object.entries(n.ft || {}).filter(([k]) => k !== 'z').map(([, t]) => t || 0));

    function mergeAttachments(la, ra, tombs) {
      const byId = new Map();
      for (const a of [...la, ...ra]) {
        const prev = byId.get(a.id);
        byId.set(
          a.id,
          prev
            ? { ...prev, remote: prev.remote || a.remote, path: prev.path || a.path, localOnly: prev.localOnly || a.localOnly, revivedAt: Math.max(prev.revivedAt || 0, a.revivedAt || 0), hasData: prev.hasData || a.hasData }
            : { ...a }
        );
      }
      return [...byId.values()].filter((a) => !(tombs[a.id] && tombs[a.id] >= Math.max(a.addedAt || 0, a.revivedAt || 0))).sort(byAdded);
    }

    function mergeBoards(L, R) {
      const deletedNotes = maxTimes(L.deletedNotes, R.deletedNotes);
      const deletedAtts = maxTimes(L.deletedAtts, R.deletedAtts);
      const lm = new Map(L.notes.map((n) => [n.id, n]));
      const rm = new Map(R.notes.map((n) => [n.id, n]));
      const notes = [];
      for (const id of new Set([...lm.keys(), ...rm.keys()])) {
        const a = lm.get(id);
        const b = rm.get(id);
        let n;
        if (a && b) {
          n = { ...a, ft: { ...a.ft } };
          for (const [field, keys] of Object.entries(FIELD_KEYS)) {
            if ((b.ft?.[field] || 0) > (a.ft?.[field] || 0)) {
              keys.forEach((k) => (n[k] = b[k]));
              n.ft[field] = b.ft[field];
            }
          }
          n.createdAt = Math.min(a.createdAt || Infinity, b.createdAt || Infinity);
          n.updatedAt = Math.max(a.updatedAt || 0, b.updatedAt || 0);
          n.revivedAt = Math.max(a.revivedAt || 0, b.revivedAt || 0);
          n.attachments = mergeAttachments(a.attachments, b.attachments, deletedAtts);
        } else {
          const src = a || b;
          n = { ...src, ft: { ...src.ft }, attachments: mergeAttachments(src.attachments, [], deletedAtts) };
        }
        const tomb = deletedNotes[id];
        if (tomb && tomb >= liveAt(n)) continue; // deleted on some device after its last edit
        if (tomb) delete deletedNotes[id]; // edited/restored after the delete → keep it
        n.attachments.forEach((x) => {
          if (deletedAtts[x.id]) delete deletedAtts[x.id];
        });
        notes.push(n);
      }
      const cutoff = Date.now() - TOMBSTONE_TTL;
      for (const map of [deletedNotes, deletedAtts]) for (const [k, t] of Object.entries(map)) if (t < cutoff) delete map[k];
      const useRemoteColumns = (R.columnsUpdatedAt || 0) > (L.columnsUpdatedAt || 0);
      return {
        columns: useRemoteColumns ? R.columns : L.columns,
        columnsUpdatedAt: Math.max(L.columnsUpdatedAt || 0, R.columnsUpdatedAt || 0),
        notes: notes.sort(byCreated),
        deletedNotes,
        deletedAtts,
      };
    }

    /** Put merged content into the live board. Returns true if anything visible changed. */
    function applyShared(m) {
      const before = canon(sharedOf(state));
      const after = canon(sharedOf(m));
      const markLocal = (notes) => notes.forEach((n) => n.attachments.forEach((a) => (a.hasData = !!a.hasData || localFileIds.has(a.id))));
      if (before === after) {
        markLocal(state.notes);
        return false;
      }
      markLocal(m.notes);
      const columnsChanged = canon(state.columns) !== canon(m.columns);
      state.columns = m.columns;
      state.columnsUpdatedAt = m.columnsUpdatedAt;
      state.notes = m.notes;
      state.deletedNotes = m.deletedNotes;
      state.deletedAtts = m.deletedAtts;
      state.maxZ = state.notes.reduce((mx, n) => Math.max(mx, n.zIndex || 0), 0);
      saveState();
      if (columnsChanged) renderColumns();
      renderNotes();
      refreshOpenModal();
      setTimeout(collectGarbageFiles, 1500);
      return true;
    }

    // ---------- GitHub I/O ----------
    async function fetchRemote() {
      const conditional = cfg.etag && knownRemoteCanon !== undefined;
      const res = await api(contentsPath(BOARD_PATH), { headers: conditional ? { 'If-None-Match': cfg.etag } : {} });
      if (res.status === 304) return { unchanged: true };
      if (res.status === 404) return { missing: true };
      if (!res.ok) throw await httpError(res, 'Download');
      const meta = await res.json();
      const etag = res.headers.get('ETag');
      if (knownRemoteCanon !== undefined && meta.sha === cfg.remoteSha) {
        cfg.etag = etag;
        return { unchanged: true };
      }
      let text;
      if (meta.encoding === 'base64' && meta.content) {
        text = b64ToText(meta.content);
      } else {
        // over 1 MB: the contents API leaves content empty, so read the blob instead
        const blobRes = await api(`/repos/${enc(cfg.owner)}/${enc(cfg.repo)}/git/blobs/${meta.sha}`);
        if (!blobRes.ok) throw await httpError(blobRes, 'Download');
        text = b64ToText((await blobRes.json()).content);
      }
      cfg.etag = etag;
      return { board: JSON.parse(text), sha: meta.sha };
    }

    async function pushBoard(mine) {
      const payload = { format: 'stickyboard-sync', version: 1, updatedAt: Date.now(), updatedBy: cfg.device, ...sharedOf(state) };
      const body = { message: `StickyBoard: update from ${cfg.device}`, content: bytesToB64(new TextEncoder().encode(JSON.stringify(payload, null, 1))) };
      if (cfg.remoteSha) body.sha = cfg.remoteSha;
      const res = await api(contentsPath(BOARD_PATH), { method: 'PUT', body });
      if (res.status === 409 || res.status === 422) return false; // another device saved first → merge again
      if (!res.ok) throw await httpError(res, 'Save');
      const out = await res.json();
      cfg.remoteSha = out.content.sha;
      cfg.etag = null;
      knownRemoteCanon = mine;
      return true;
    }

    async function uploadPendingFiles() {
      for (const n of state.notes) {
        for (const a of n.attachments) {
          if (a.remote || a.localOnly || !a.hasData) continue;
          const blob = await DB.get('files', a.id).catch(() => null);
          if (!blob) continue;
          if (blob.size > MAX_BYTES) {
            a.localOnly = true;
            saveState();
            continue;
          }
          setStatus('syncing', `Uploading ${toTwentyCharSnippet(a.name)}…`);
          const path = `files/${a.id}/${safeName(a.name)}`;
          const content = (await blobToDataURL(blob)).split(',')[1] || '';
          const res = await api(contentsPath(path), { method: 'PUT', body: { message: `StickyBoard: add ${a.name} (${cfg.device})`, content } });
          if (!res.ok && res.status !== 422) throw await httpError(res, 'Upload'); // 422 = already uploaded earlier
          a.remote = true;
          a.path = path;
          saveState();
        }
      }
    }

    async function processDeletes() {
      const queue = cfg.pendingDeletes || (cfg.pendingDeletes = []);
      while (queue.length) {
        const path = queue[0];
        const meta = await api(contentsPath(path));
        if (meta.ok) {
          const { sha } = await meta.json();
          const del = await api(contentsPath(path), { method: 'DELETE', body: { message: `StickyBoard: remove ${path.split('/').pop()} (${cfg.device})`, sha } });
          if (!del.ok && del.status !== 404) throw await httpError(del, 'Cleanup');
        } else if (meta.status !== 404) {
          throw await httpError(meta, 'Cleanup');
        }
        queue.shift();
        await saveCfg();
      }
    }

    function fetchFile(a) {
      if (!cfg || !cfg.enabled || !a.remote || !a.path) return Promise.reject(new SyncError('File is not in the cloud'));
      if (inFlight.has(a.id)) return inFlight.get(a.id);
      const job = (async () => {
        const res = await api(contentsPath(a.path), { accept: 'application/vnd.github.raw+json' });
        if (!res.ok) throw await httpError(res, 'Download');
        const data = await res.blob();
        await DB.put('files', a.id, new Blob([data], { type: a.type || data.type }));
        localFileIds.add(a.id);
        state.notes.forEach((n) => n.attachments.forEach((x) => x.id === a.id && (x.hasData = true)));
        saveState();
        const owner = state.notes.find((n) => n.attachments.some((x) => x.id === a.id));
        if (owner && activeModalNoteId === owner.id) renderModalAttachments(owner);
      })().finally(() => inFlight.delete(a.id));
      inFlight.set(a.id, job);
      return job;
    }

    async function downloadMissing() {
      if (downloading || !cfg || !cfg.enabled) return;
      downloading = true;
      try {
        const todo = [];
        state.notes.forEach((n) => n.attachments.forEach((a) => {
          if (!a.hasData && a.remote && a.path && !(typeof a.size === 'number' && a.size > AUTO_DOWNLOAD_MAX)) todo.push(a);
        }));
        for (const a of todo) await fetchFile(a).catch((err) => console.warn('Download failed', a.name, err));
      } finally {
        downloading = false;
      }
    }

    // ---------- the sync loop ----------
    async function cycle() {
      localFileIds = new Set(await DB.keys('files').catch(() => []));
      await uploadPendingFiles(); // files go up before the board that points at them
      for (let attempt = 0; attempt < 5; attempt++) {
        const remote = await fetchRemote();
        if (remote.board) {
          if (currentDrag || pinch) {
            rerun = true; // don't swap notes out from under a finger
            return;
          }
          const R = normalizeState(remote.board);
          knownRemoteCanon = canon(sharedOf(R));
          cfg.remoteSha = remote.sha;
          applyShared(mergeBoards(state, R));
        } else if (remote.missing) {
          knownRemoteCanon = null;
          cfg.remoteSha = null;
        }
        const mine = canon(sharedOf(state));
        if (mine === knownRemoteCanon) return;
        if (await pushBoard(mine)) return;
        cfg.etag = null; // lost a race with another device: fetch, merge, try again
      }
      throw Object.assign(new SyncError('Another device kept saving at the same moment — will retry.'), { transient: true });
    }

    async function syncNow() {
      if (!cfg || !cfg.enabled) return;
      if (running) {
        rerun = true;
        return;
      }
      clearTimeout(pushTimer);
      pushTimer = 0;
      if (navigator.onLine === false) {
        setStatus('offline');
        return;
      }
      running = true;
      setStatus('syncing');
      try {
        await cycle();
        await processDeletes();
        cfg.lastSync = Date.now();
        await saveCfg();
        setStatus('ok');
        downloadMissing();
      } catch (err) {
        console.warn('Sync problem:', err);
        if (err.offline) setStatus('offline');
        else setStatus('error', err.message || String(err));
      } finally {
        running = false;
        if (rerun) {
          rerun = false;
          setTimeout(syncNow, 600);
        }
      }
    }

    function requestSync() {
      if (!cfg || !cfg.enabled) return;
      clearTimeout(pushTimer);
      pushTimer = setTimeout(syncNow, PUSH_DELAY_MS);
    }

    function start() {
      clearInterval(pollTimer);
      pollTimer = setInterval(() => document.visibilityState === 'visible' && syncNow(), POLL_MS);
      syncNow();
    }

    const saveCfg = () => DB.put('kv', 'sync', cfg).catch((err) => console.warn('Could not save sync settings', err));

    function queueRemoteDelete(path) {
      if (!cfg || !cfg.enabled || !path) return;
      (cfg.pendingDeletes || (cfg.pendingDeletes = [])).push(path);
      saveCfg();
      requestSync();
    }

    // ---------- status ----------
    function ago(t) {
      if (!t) return 'not yet';
      const s = Math.round((Date.now() - t) / 1000);
      if (s < 10) return 'just now';
      if (s < 60) return `${s}s ago`;
      if (s < 3600) return `${Math.round(s / 60)} min ago`;
      return new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    }

    function describe() {
      if (status === 'off') return 'Sync is off — tap to keep notes the same on all your devices';
      if (status === 'syncing') return detail || 'Syncing…';
      if (status === 'offline') return 'Offline — changes are saved here and will sync when you’re back online';
      if (status === 'error') return `⚠️ ${detail}`;
      return `Synced ${ago(cfg && cfg.lastSync)}`;
    }

    function setStatus(s, d = '') {
      status = s;
      detail = d;
      const dot = $('syncDot');
      const btn = $('syncStatusBtn');
      if (!dot || !btn) return;
      const color = { off: 'bg-slate-300 dark:bg-slate-600', syncing: 'bg-indigo-500 animate-pulse', ok: 'bg-emerald-500', offline: 'bg-amber-400', error: 'bg-rose-500' }[s];
      dot.className = `absolute top-1 right-1 w-2.5 h-2.5 rounded-full ring-2 ring-white dark:ring-slate-900 ${color}`;
      btn.title = describe();
      const text = $('syncStatusText');
      if (text) text.textContent = describe();
    }

    // ---------- connect / disconnect ----------
    async function connect({ token, repo, device, owner }) {
      const previous = cfg;
      cfg = {
        token: String(token || '').trim(),
        repo: String(repo || '').trim() || 'stickyboard-data',
        device: String(device || '').trim() || 'This device',
        owner: String(owner || '').trim(),
        enabled: false,
        pendingDeletes: [],
      };
      try {
        if (!cfg.token) throw new SyncError('Paste your access code first.');
        if (!cfg.owner) {
          const me = await api('/user');
          if (me.status === 401) throw new SyncError('That access code wasn’t accepted. Make sure you copied all of it — it starts with github_pat_.');
          if (!me.ok) throw new SyncError('Couldn’t look up your GitHub username automatically. Type it in the GitHub username box and try again.');
          cfg.owner = (await me.json()).login;
        }
        const repoRes = await api(`/repos/${enc(cfg.owner)}/${enc(cfg.repo)}`);
        if (repoRes.status === 401) throw new SyncError('That access code wasn’t accepted. Make sure you copied all of it.');
        if (repoRes.status === 404 || repoRes.status === 403) {
          throw new SyncError(`Couldn’t open “${cfg.owner}/${cfg.repo}”. Check the repo name, and that the access code was given access to that repo.`);
        }
        if (!repoRes.ok) throw await httpError(repoRes);
        const info = await repoRes.json();
        if (!info.private) {
          throw new SyncError(`“${cfg.repo}” is PUBLIC, so anyone could read your notes. Make it private on GitHub first (repo Settings → Change visibility), then connect again.`);
        }

        knownRemoteCanon = undefined;
        cfg.etag = null;
        cfg.remoteSha = null;
        const remote = await fetchRemote();
        if (remote.board) {
          const R = normalizeState(remote.board);
          let combine = false;
          if (!state.pristine && state.notes.length) {
            combine = !(await confirmDialog({
              title: 'Your synced board already has notes',
              message: `GitHub has ${R.notes.length} note${R.notes.length === 1 ? '' : 's'}. This device has ${state.notes.length}. Replace this device’s notes with the synced board, or combine both?`,
              okLabel: 'Use synced board',
              cancelLabel: 'Combine both',
              danger: false,
            }));
          }
          localFileIds = new Set(await DB.keys('files').catch(() => []));
          if (combine) {
            applyShared(mergeBoards(state, R));
          } else {
            R.notes.forEach((n) => n.attachments.forEach((a) => (a.hasData = localFileIds.has(a.id))));
            state.columns = R.columns;
            state.columnsUpdatedAt = R.columnsUpdatedAt;
            state.notes = R.notes;
            state.deletedNotes = R.deletedNotes;
            state.deletedAtts = R.deletedAtts;
            state.maxZ = R.maxZ;
            saveState();
            renderColumns();
            renderNotes();
            setTimeout(collectGarbageFiles, 1500);
          }
          knownRemoteCanon = canon(sharedOf(R));
          cfg.remoteSha = remote.sha;
        } else {
          knownRemoteCanon = null;
        }
        state.pristine = false;
        cfg.enabled = true;
        await saveCfg();
        start();
        return { owner: cfg.owner, repo: cfg.repo, existing: !!remote.board };
      } catch (err) {
        cfg = previous && previous.enabled ? previous : null;
        throw err;
      }
    }

    async function disconnect() {
      clearInterval(pollTimer);
      clearTimeout(pushTimer);
      cfg = null;
      knownRemoteCanon = undefined;
      await DB.del('kv', 'sync').catch(() => {});
      setStatus('off');
    }

    async function init() {
      try {
        cfg = await DB.get('kv', 'sync');
      } catch (_) {
        cfg = null;
      }
      if (cfg && cfg.enabled && cfg.token) {
        cfg.etag = null;
        start();
      } else {
        setStatus('off');
      }
      document.addEventListener('visibilitychange', () => {
        if (!cfg || !cfg.enabled) return;
        if (document.visibilityState === 'visible') syncNow();
        else if (pushTimer) syncNow(); // leaving the app: send pending changes right away
      });
      window.addEventListener('online', () => syncNow());
      window.addEventListener('offline', () => cfg && cfg.enabled && setStatus('offline'));
    }

    return {
      init,
      connect,
      disconnect,
      syncNow,
      requestSync,
      queueRemoteDelete,
      fetchFile,
      describe,
      isOn: () => !!(cfg && cfg.enabled),
      info: () => (cfg && cfg.enabled ? { owner: cfg.owner, repo: cfg.repo, device: cfg.device, lastSync: cfg.lastSync } : null),
      MAX_BYTES,
      AUTO_DOWNLOAD_MAX,
      _merge: mergeBoards, // exposed for tests
    };
  })();

  // ==================== SYNC SETUP SCREEN ====================
  function defaultDeviceName() {
    if (IS_EXTENSION) return 'Chrome extension';
    if (IS_IOS) return IS_STANDALONE ? 'iPhone app' : 'iPhone Safari';
    if (/Android/i.test(navigator.userAgent)) return IS_STANDALONE ? 'Android app' : 'Android browser';
    return IS_STANDALONE ? 'Desktop app' : 'Web browser';
  }

  function renderSyncModal() {
    const info = Sync.info();
    $('syncConnectedPanel').classList.toggle('hidden', !info);
    $('syncSetupPanel').classList.toggle('hidden', !!info);
    if (info) {
      $('syncConnectedDetail').textContent = `${info.owner}/${info.repo} (private) • this device: ${info.device}`;
      $('syncStatusText').textContent = Sync.describe();
    } else {
      const deviceInput = $('syncDeviceInput');
      if (!deviceInput.value) deviceInput.value = defaultDeviceName();
      document.querySelectorAll('.sync-device-name').forEach((n) => (n.textContent = deviceInput.value || defaultDeviceName()));
    }
  }

  function openSyncModal() {
    els.boardMenuDropdown.classList.add('hidden');
    renderSyncModal();
    $('syncModal').classList.remove('hidden');
  }
  function closeSyncModal() {
    $('syncModal').classList.add('hidden');
  }

  function initSyncUI() {
    $('syncStatusBtn').addEventListener('click', openSyncModal);
    $('syncMenuBtn').addEventListener('click', openSyncModal);
    $('closeSyncModalBtn').addEventListener('click', closeSyncModal);
    $('syncModal').addEventListener('click', (e) => {
      if (e.target.id === 'syncModal') closeSyncModal();
    });
    $('syncDeviceInput').addEventListener('input', renderSyncModal);
    $('syncConnectBtn').addEventListener('click', async () => {
      const btn = $('syncConnectBtn');
      const errEl = $('syncError');
      errEl.classList.add('hidden');
      btn.disabled = true;
      btn.textContent = 'Connecting…';
      try {
        const result = await Sync.connect({
          token: $('syncTokenInput').value,
          repo: $('syncRepoInput').value,
          device: $('syncDeviceInput').value,
          owner: $('syncOwnerInput').value,
        });
        $('syncTokenInput').value = '';
        renderSyncModal();
        showToast(result.existing ? '☁️ Connected — synced board loaded' : '☁️ Connected — uploading your board', null, 4500);
      } catch (err) {
        errEl.textContent = err.message || String(err);
        errEl.classList.remove('hidden');
        if (/username/i.test(errEl.textContent)) $('syncOwnerRow').classList.remove('hidden');
      } finally {
        btn.disabled = false;
        btn.textContent = 'Connect this device';
      }
    });
    $('syncNowBtn').addEventListener('click', () => Sync.syncNow());
    $('syncDisconnectBtn').addEventListener('click', async () => {
      const ok = await confirmDialog({
        title: 'Turn off sync on this device?',
        message: 'Your notes stay on this device but stop updating with your other devices, and the access code is removed from this device.',
        okLabel: 'Turn Off',
      });
      if (!ok) return;
      await Sync.disconnect();
      renderSyncModal();
      showToast('Sync turned off on this device');
    });
  }

  function refreshOpenModal() {
    if (!activeModalNoteId) return;
    const note = findNote(activeModalNoteId);
    if (!note) {
      activeModalNoteId = null;
      els.noteModal.classList.add('hidden');
      revokeModalUrls();
      showToast('That note was deleted on another device');
      return;
    }
    if (document.activeElement !== els.modalTitleInput) els.modalTitleInput.value = note.title;
    if (document.activeElement !== els.modalBodyInput) {
      els.modalBodyInput.value = note.body;
      updateModalSnippetPreview(note.body);
    }
    renderModalPickers(note);
    renderModalAttachments(note);
  }

  // ==================== BOOT ====================
  async function boot() {
    cacheElements();
    await DB.open();
    state = await loadState();
    await persistNow();
    renderAll();
    requestAnimationFrame(() => {
      els.scroller.scrollLeft = state.view.scrollX;
      els.scroller.scrollTop = state.view.scrollY;
    });
    initEventListeners();
    initZoomGestures();
    initAppShell();
    initSyncUI();
    await Sync.init();
    if (DB.isMemory) showToast('⚠️ Browser storage is blocked — changes will not be kept', null, 6000);
    else if (bootMessage) showToast(bootMessage, null, 4000);
    setTimeout(collectGarbageFiles, 4000);
    window.__stickyboard = { get state() { return state; }, version: APP_VERSION, syncNow: () => Sync.syncNow(), merge: Sync._merge }; // handy for debugging & tests
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();

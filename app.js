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

  const APP_VERSION = '2.9.0';
  const LEGACY_STORAGE_KEY = 'stickyboard_studio_v1';
  const IS_EXTENSION = location.protocol === 'chrome-extension:';
  const IS_IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const IS_STANDALONE = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

  // Board geometry (CSS px at 100% zoom)
  const COL_W = 336;
  const COL_GAP = 12;
  const COL_PAD = 16;
  const COL_HEAD_H = 52; // column header height; headers sit just above the notes' y=0 line
  const COL_HEAD_Y = -COL_HEAD_H;
  const numOr = (v, d) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? d : Number(v));
  const BG_TYPES = ['text', 'heading', 'row'];
  function normalizeBgItems(list) {
    return (Array.isArray(list) ? list : [])
      .filter((b) => b && BG_TYPES.includes(b.type))
      .map((b) => ({
        id: String(b.id || uid('bg')),
        type: b.type,
        x: Math.round(numOr(b.x, 40)),
        y: Math.round(numOr(b.y, 40)),
        w: Math.round(Math.max(40, numOr(b.w, b.type === 'row' ? 1000 : 260))),
        h: b.type === 'row' ? Math.round(Math.max(30, numOr(b.h, 160))) : 0,
        text: String(b.text ?? '').slice(0, 2000),
      }));
  }
  /** Columns are background pieces with a position and size (older boards get the classic side-by-side layout). */
  const normalizeColumns = (cols) =>
    cols.map((c, i) => ({
      id: String(c.id || uid('col')),
      symbol: String(c.symbol ?? '📌'),
      title: String(c.title ?? ''),
      x: Math.round(numOr(c.x, COL_PAD + i * (COL_W + COL_GAP))),
      y: Math.round(numOr(c.y, COL_HEAD_Y)),
      w: Math.round(clamp(numOr(c.w, COL_W), 160, 3000)),
      h: Math.round(Math.max(0, numOr(c.h, 0))), // 0 = runs to the bottom of the board
    }));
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
    more: '<svg class="w-5 h-5" fill="currentColor" viewBox="0 0 24 24"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>',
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
    const clean = stripMarkdown(text).replace(/\s+/g, ' ').trim();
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
      /** Read-modify-write one key inside a single transaction (safe against other tabs/popups). */
      update: (store, key, fn) =>
        run(store, 'readwrite', (os, m) => {
          if (m) {
            m.set(key, fn(m.get(key)));
            return undefined;
          }
          const req = os.get(key);
          req.onsuccess = () => os.put(fn(req.result), key);
          return undefined;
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
      links: [],
      deletedLinks: {},
      trash: [],
      trashPurged: {},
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

  const FT_FIELDS = ['title', 'body', 'urgency', 'color', 'pos', 'z', 'compact', 'stickers', 'unreviewed', 'due', 'bookmarks'];
  // Stamps that default to 0 when missing, so a note from an older app version never "wins" an empty value over a real one
  const FT_ZERO_DEFAULT = new Set(['bookmarks']);
  const cleanIdList = (list) => [...new Set((Array.isArray(list) ? list : []).map(String).filter(Boolean))].slice(0, 60);
  const timesMap = (obj) => {
    const out = {};
    if (obj && typeof obj === 'object') for (const [k, v] of Object.entries(obj)) if (Number(v) > 0) out[k] = Number(v);
    return out;
  };

  function normalizeAttachment(a, created) {
    return {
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
    };
  }

  function normalizeNote(n) {
    const created = Number(n.createdAt) || Number(n.updatedAt) || Date.now();
    const t0 = Number(n.updatedAt) || created;
    const ft = { ...(n.ft && typeof n.ft === 'object' ? n.ft : {}) };
    FT_FIELDS.forEach((f) => (ft[f] = Number(ft[f]) || (FT_ZERO_DEFAULT.has(f) ? 0 : t0)));
    return {
      ...n, // keep fields added by newer versions of the app
      id: String(n.id || uid('note')),
      title: String(n.title ?? ''),
      titleAuto: !!n.titleAuto,
      body: String(n.body ?? ''),
      urgency: URGENCY_CONFIG[n.urgency] ? n.urgency : 'normal',
      color: NOTE_COLORS[n.color] ? n.color : 'amber',
      x: Math.max(MIN_X, Math.round(Number(n.x) || MIN_X)),
      y: Math.max(MIN_Y, Math.round(Number(n.y) || MIN_Y)),
      zIndex: Number(n.zIndex) || 1,
      compact: !!n.compact,
      stickers: (Array.isArray(n.stickers) ? n.stickers : []).map(String).slice(0, 8),
      unreviewed: !!n.unreviewed,
      due: n.due && Number(n.due.at) > 0 ? { at: Number(n.due.at), allDay: !!n.due.allDay } : null,
      autoUrgentFor: Number(n.autoUrgentFor) || 0,
      bookmarks: cleanIdList(n.bookmarks), // ids of saved bookmarks shown in this note's Bookmarks box
      createdAt: created,
      updatedAt: t0,
      revivedAt: Number(n.revivedAt) || 0,
      ft,
      attachments: (Array.isArray(n.attachments) ? n.attachments : []).map((a) => normalizeAttachment(a, created)),
    };
  }

  const normalizeLink = (l) => ({ id: String(l.id), from: String(l.from), to: String(l.to), createdAt: Number(l.createdAt) || 0, revivedAt: Number(l.revivedAt) || 0 });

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
      columns: normalizeColumns(Array.isArray(s.columns) && s.columns.length ? s.columns : Array.isArray(s.columns) && s.bgItems && s.bgItems.length ? [] : base.columns),
      bgItems: normalizeBgItems(s.bgItems),
      columnsUpdatedAt: Number(s.columnsUpdatedAt) || 0,
      deletedNotes: timesMap(s.deletedNotes),
      deletedAtts: timesMap(s.deletedAtts),
      notes: (Array.isArray(s.notes) ? s.notes : []).filter((n) => n && typeof n === 'object').map(normalizeNote),
      links: (Array.isArray(s.links) ? s.links : []).filter((l) => l && l.id && l.from && l.to).map(normalizeLink),
      deletedLinks: timesMap(s.deletedLinks),
      trash: (Array.isArray(s.trash) ? s.trash : [])
        .filter((t) => t && t.note && t.note.id)
        .map((t) => ({ deletedAt: Number(t.deletedAt) || Date.now(), note: normalizeNote(t.note), links: (Array.isArray(t.links) ? t.links : []).filter((l) => l && l.id).map(normalizeLink) })),
      trashPurged: timesMap(s.trashPurged),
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
      saved = await DB.get('kv', boardKey(boardsIndex.activeId));
    } catch (err) {
      console.warn('Could not read board', err);
    }
    if (saved && Array.isArray(saved.notes) && Array.isArray(saved.columns)) return normalizeState(saved);
    if (boardsIndex.activeId !== 'default') return blankBoardState();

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
      await DB.put('kv', boardKey(boardsIndex.activeId), state);
      if (tabChannel) tabChannel.postMessage({ type: 'board-saved', boardId: boardsIndex.activeId, from: TAB_ID });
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
    History.record();
    scheduleSections();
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

  // ==================== UNDO (↶ button · Ctrl/⌘+Z) ====================
  /**
   * Each burst of edits (one action, or typing until a short pause) becomes one undo step: a snapshot
   * of the open board and the bookmark library before and after it. Undo puts back only what that step
   * changed and nothing has changed since, with fresh edit times, so the undo syncs like any other edit.
   */
  const History = (() => {
    const MAX_STEPS = 60;
    const BURST_MS = 900;
    // Bring-to-front (z) and the NEW badge change just by tapping a note, so they aren't undo steps.
    const GROUP_KEYS = {
      title: ['title', 'titleAuto'],
      body: ['body'],
      urgency: ['urgency', 'autoUrgentFor'],
      color: ['color'],
      pos: ['x', 'y'],
      compact: ['compact'],
      stickers: ['stickers'],
      due: ['due'],
      bookmarks: ['bookmarks'],
    };
    const VERB = { title: 'rename', body: 'edit', urgency: 'urgency of', color: 'colour of', pos: 'move', compact: 'glance view of', stickers: 'reaction on', due: 'due date of', bookmarks: 'bookmarks on' };
    let steps = [];
    let base = null;
    let burst = null;
    let quiet = 0;
    let stateRef = null;

    const sj = (v) => JSON.stringify(v === undefined ? null : v);
    const clone = (v) => (v === undefined || v === null ? v ?? null : JSON.parse(JSON.stringify(v)));
    const groupVal = (n, g) => sj(GROUP_KEYS[g].map((k) => (n[k] === undefined ? null : n[k])));
    const layoutOf = (s) => ({ columns: s.columns || [], bgItems: s.bgItems || [] });
    const bmBare = (x) => {
      const { updatedAt, ...rest } = x || {};
      return sj(rest);
    };
    const nameOf = (n) => `“${toTwentyCharSnippet(n.title || deriveTitle(n.body || '') || 'note')}”`;

    function snap(s = stateRef) {
      const notes = {};
      s.notes.forEach((n) => (notes[n.id] = clone(n)));
      return {
        boardId: boardsIndex.activeId,
        notes,
        trash: (s.trash || []).map((t) => t.note.id),
        links: clone(s.links || []),
        layout: clone(layoutOf(s)),
        globalCompact: !!s.globalCompact,
        bm: bookmarks ? clone({ folders: bookmarks.folders, marks: bookmarks.marks }) : null,
      };
    }

    /** A short name for what a step did ('' = nothing worth undoing). */
    function describe(B, A) {
      if (B.globalCompact !== A.globalCompact) return 'glance view';
      let label = '';
      let count = 0;
      for (const id of new Set([...Object.keys(B.notes), ...Object.keys(A.notes)])) {
        const b = B.notes[id];
        const a = A.notes[id];
        let what = '';
        if (!b && a) what = B.trash.includes(id) ? `restore ${nameOf(a)}` : `new note ${nameOf(a)}`;
        else if (b && !a) what = A.trash.includes(id) ? `trash ${nameOf(b)}` : `delete ${nameOf(b)}`;
        else {
          const g = Object.keys(GROUP_KEYS).find((k) => groupVal(b, k) !== groupVal(a, k));
          if (g) what = `${VERB[g]} ${nameOf(a)}`;
          else if (sj(b.attachments.map((x) => x.id).sort()) !== sj(a.attachments.map((x) => x.id).sort())) what = `files on ${nameOf(a)}`;
        }
        if (what) {
          count++;
          if (!label) label = what;
        }
      }
      if (count > 1) label = /^move /.test(label) ? `move ${count} notes` : `changes to ${count} notes`;
      const linkIds = (L) => sj(L.map((l) => l.id).sort());
      if (!label && linkIds(B.links) !== linkIds(A.links)) label = 'strings';
      if (!label && sj(B.layout) !== sj(A.layout)) label = 'board layout';
      if (!label && B.bm && A.bm && sj(B.bm) !== sj(A.bm)) label = 'bookmarks';
      return label;
    }

    function reset() {
      if (burst) close();
      stateRef = state;
      base = state ? snap(state) : null;
      paint();
    }

    function record() {
      if (quiet || !state) return;
      if (stateRef !== state || !base) return reset();
      if (!burst) burst = { before: base, timer: 0 };
      clearTimeout(burst.timer);
      burst.timer = setTimeout(close, BURST_MS);
      paint(true);
    }

    function close() {
      if (!burst) return;
      clearTimeout(burst.timer);
      const before = burst.before;
      burst = null;
      const after = snap();
      base = after;
      const label = before.boardId === after.boardId ? describe(before, after) : '';
      if (label) {
        steps.push({ before, after, label, boardId: after.boardId });
        if (steps.length > MAX_STEPS) steps.shift();
      }
      paint();
    }

    /** Changes that didn't come from you here (sync, other tabs, the Chrome bubble, due dates) aren't undo steps. */
    function pause() {
      if (burst) close();
      quiet++;
    }
    function resume() {
      quiet = Math.max(0, quiet - 1);
      if (!quiet) {
        if (stateRef === state && state) base = snap();
        else reset();
      }
    }

    // ---- putting a step back ----
    function keepFile(a, now) {
      const x = { ...clone(a), revivedAt: now + 1 };
      cancelPurge(a.id);
      if (purgedFileIds.has(a.id)) {
        // already cleaned up (more than a few minutes ago): keep the entry, but the file itself is gone
        x.hasData = false;
        x.remote = false;
        x.path = '';
      }
      return x;
    }
    function bringBack(b, now) {
      const n = normalizeNote(clone(b));
      FT_FIELDS.forEach((f) => (n.ft[f] = now));
      n.revivedAt = now + 1;
      n.updatedAt = now;
      n.attachments = n.attachments.map((x) => keepFile(x, now));
      n.zIndex = ++state.maxZ;
      delete state.deletedNotes[n.id];
      n.attachments.forEach((x) => delete state.deletedAtts[x.id]);
      state.notes.push(n);
    }
    function dropNote(id, now) {
      const i = state.notes.findIndex((n) => n.id === id);
      if (i < 0) return;
      const [n] = state.notes.splice(i, 1);
      if (activeModalNoteId === id) {
        activeModalNoteId = null;
        els.noteModal.classList.add('hidden');
        revokeModalUrls();
      }
      state.deletedNotes[id] = now;
      purgeFilesLater(n.attachments);
      state.links = (state.links || []).filter((l) => l.from !== id && l.to !== id);
    }

    function revert(step) {
      const B = step.before;
      const A = step.after;
      const now = Date.now();
      let any = false;
      let layout = false;
      let bmAny = false;

      if (sj(B.layout) !== sj(A.layout) && sj(layoutOf(state)) === sj(A.layout)) {
        state.columns = clone(B.layout.columns);
        state.bgItems = clone(B.layout.bgItems);
        touchColumns();
        layout = any = true;
      }
      if (B.globalCompact !== A.globalCompact && !!state.globalCompact === A.globalCompact) {
        state.globalCompact = B.globalCompact;
        any = true;
      }

      for (const id of new Set([...Object.keys(B.notes), ...Object.keys(A.notes)])) {
        const b = B.notes[id];
        const a = A.notes[id];
        const cur = findNote(id);
        if (!b && a) {
          // made (or restored from Trash) by this step → take it away again
          if (!cur) continue;
          if (B.trash.includes(id)) trashNote(id, { quiet: true });
          else dropNote(id, now);
          any = true;
        } else if (b && !a) {
          // trashed or deleted by this step → bring it back
          if (cur) continue;
          if ((state.trash || []).some((t) => t.note.id === id)) restoreFromTrash(id, { quiet: true });
          else bringBack(b, now);
          any = true;
        } else if (b && a && cur) {
          let hit = false;
          for (const g of Object.keys(GROUP_KEYS)) {
            if (groupVal(b, g) === groupVal(a, g) || groupVal(cur, g) !== groupVal(a, g)) continue;
            GROUP_KEYS[g].forEach((k) => (cur[k] = clone(b[k] === undefined ? null : b[k])));
            if (g === 'bookmarks') cur.bookmarks = cleanIdList(cur.bookmarks);
            touch(cur, g);
            hit = true;
          }
          const bIds = new Set(b.attachments.map((x) => x.id));
          const aIds = new Set(a.attachments.map((x) => x.id));
          a.attachments
            .filter((x) => !bIds.has(x.id))
            .forEach((x) => {
              const i = cur.attachments.findIndex((y) => y.id === x.id);
              if (i < 0) return;
              const [gone] = cur.attachments.splice(i, 1);
              state.deletedAtts[gone.id] = now;
              purgeFilesLater([gone]);
              hit = true;
            });
          b.attachments
            .filter((x) => !aIds.has(x.id) && !cur.attachments.some((y) => y.id === x.id))
            .forEach((x) => {
              cur.attachments.push(keepFile(x, now));
              delete state.deletedAtts[x.id];
              hit = true;
            });
          if (hit) {
            cur.updatedAt = now;
            any = true;
          }
        }
      }

      // strings
      const bL = new Map((B.links || []).map((l) => [l.id, l]));
      const aL = new Map((A.links || []).map((l) => [l.id, l]));
      for (const lid of aL.keys()) {
        if (bL.has(lid) || !state.links.some((l) => l.id === lid)) continue;
        state.links = state.links.filter((l) => l.id !== lid);
        state.deletedLinks[lid] = now;
        any = true;
      }
      for (const [lid, l] of bL) {
        if (aL.has(lid) || state.links.some((x) => x.id === lid) || !findNote(l.from) || !findNote(l.to)) continue;
        state.links.push({ ...clone(l), revivedAt: now + 1 });
        delete state.deletedLinks[lid];
        any = true;
      }

      // bookmark library
      if (B.bm && A.bm && bookmarks && sj(B.bm) !== sj(A.bm)) {
        for (const kind of ['marks', 'folders']) {
          const bm = new Map(B.bm[kind].map((x) => [x.id, x]));
          const am = new Map(A.bm[kind].map((x) => [x.id, x]));
          for (const [xid, ax] of am) {
            const cur = bookmarks[kind].find((x) => x.id === xid);
            const bx = bm.get(xid);
            if (!bx) {
              if (!cur || xid === BM_INBOX) continue;
              bookmarks[kind] = bookmarks[kind].filter((x) => x.id !== xid);
              bookmarks.deleted[xid] = now;
              bmAny = true;
            } else if (cur && bmBare(bx) !== bmBare(ax) && bmBare(cur) === bmBare(ax)) {
              Object.assign(cur, clone(bx), { updatedAt: now });
              bmAny = true;
            }
          }
          for (const [xid, bx] of bm) {
            if (am.has(xid) || bookmarks[kind].some((x) => x.id === xid)) continue;
            bookmarks[kind].push({ ...clone(bx), updatedAt: now + 1 });
            delete bookmarks.deleted[xid];
            bmAny = true;
          }
        }
        if (bmAny) bookmarks = normalizeBookmarks(bookmarks);
      }

      if (any) {
        state.maxZ = state.notes.reduce((m, n) => Math.max(m, n.zIndex || 0), 0);
        changed();
        if (layout) renderColumns();
        syncGlanceLabel();
        renderNotes();
        refreshOpenModal();
        updateTrashUI();
      }
      if (bmAny) bmChanged();
      return any || bmAny;
    }

    function undo() {
      if (burst) close();
      if (stateRef !== state) reset();
      let i = steps.length - 1;
      while (i >= 0 && steps[i].boardId !== boardsIndex.activeId) i--;
      if (i < 0) {
        showToast('Nothing to undo');
        return false;
      }
      const [step] = steps.splice(i, 1);
      quiet++;
      let did = false;
      try {
        did = revert(step);
      } finally {
        quiet--;
      }
      base = snap();
      paint();
      showToast(did ? `↶ Undid: ${step.label}` : `Couldn’t undo “${step.label}” — it was changed again since`);
      return did;
    }

    function available() {
      return steps.filter((s) => s.boardId === boardsIndex.activeId);
    }
    function paint(pending = false) {
      const btn = $('undoBtn');
      if (!btn) return;
      const list = available();
      const can = pending || !!burst || list.length > 0;
      btn.disabled = !can;
      btn.setAttribute('aria-disabled', String(!can));
      const last = list[list.length - 1];
      btn.title = burst ? 'Undo your last change (Ctrl/⌘+Z)' : last ? `Undo: ${last.label} (Ctrl/⌘+Z)` : 'Nothing to undo yet';
      const fab = $('fabUndo');
      if (fab) fab.classList.toggle('sb-off', !can);
    }

    return {
      record,
      reset,
      pause,
      resume,
      undo,
      paint,
      /** Run a change that shouldn't become an undo step. */
      external(fn) {
        pause();
        try {
          return fn();
        } finally {
          resume();
        }
      },
      sync() {
        if (stateRef !== state) reset();
      },
      get size() {
        return available().length + (burst ? 1 : 0);
      },
    };
  })();

  async function collectGarbageFiles() {
    try {
      const keys = await DB.keys('files');
      const live = new Set(heldFileIds);
      const addFrom = (obj) => {
        if (!obj) return;
        (obj.notes || []).forEach((n) => (n.attachments || []).forEach((a) => live.add(a.id)));
        (obj.trash || []).forEach((t) => ((t.note && t.note.attachments) || []).forEach((a) => live.add(a.id)));
      };
      addFrom(state);
      for (const b of boardsIndex.boards) if (b.id !== boardsIndex.activeId) addFrom(await DB.get('kv', boardKey(b.id)).catch(() => null));
      for (const key of keys) if (!live.has(key)) await DB.del('files', key);
    } catch (err) {
      console.warn('File cleanup skipped', err);
    }
  }

  // Removed files stay on the device for a few minutes so the Undo button can still bring them back
  const FILE_HOLD_MS = 5 * 60 * 1000;
  const pendingPurges = new Map(); // attachment id -> timer
  function purgeFilesLater(atts) {
    atts.forEach((a) => {
      heldFileIds.add(a.id);
      clearTimeout(pendingPurges.get(a.id));
      pendingPurges.set(
        a.id,
        setTimeout(() => purgeFilesNow([a]), FILE_HOLD_MS)
      );
    });
    return 0; // callers used to keep a timer; cancelPurge(id) is the way to keep a file now
  }
  /** Keep a file that was about to be removed. Returns false if it's already gone from this device. */
  function cancelPurge(attId) {
    if (!pendingPurges.has(attId)) return false;
    clearTimeout(pendingPurges.get(attId));
    pendingPurges.delete(attId);
    heldFileIds.delete(attId);
    return true;
  }
  const purgedFileIds = new Set();
  function purgeFilesNow(atts) {
    atts.forEach((a) => {
      purgedFileIds.add(a.id);
      clearTimeout(pendingPurges.get(a.id));
      pendingPurges.delete(a.id);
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
      purgeFilesLater(n.attachments.filter((a) => !nextAtts.has(a.id)));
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
    (state.links || []).forEach((l) => (state.deletedLinks[l.id] = now));
    (next.links || []).forEach((l) => {
      l.revivedAt = now + 1;
      delete state.deletedLinks[l.id];
    });
    state.links = next.links || [];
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
      'boardScroller', 'whiteboardCanvas', 'notesLayer', 'bgLayer', 'noteCountBadge',
      'toggleAllViewLabel', 'noteModal', 'modalTitleInput', 'modalBodyInput', 'modalCoordsLabel', 'modalSnippetPreview',
      'modalUrgencyBadge', 'modalColorPicker', 'modalAttachmentsList', 'boardMenuDropdown', 'zoomResetBtn',
      'toastBanner', 'toastMessage', 'toastAction', 'confirmModal', 'installAppBtn', 'themeColorMeta', 'trashCan',
    ].forEach((id) => (els[id] = $(id)));
    els.scroller = els.boardScroller;
    els.canvas = els.whiteboardCanvas;
    els.layer = els.notesLayer;
    ensureLinksLayer();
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
    // a theme pack can be light-only or dark-only; otherwise the Dark mode switch decides
    const forced = typeof themeForcedMode === 'function' ? themeForcedMode() : null;
    const dark = forced ? forced === 'dark' : state.theme === 'dark';
    document.documentElement.classList.toggle('dark', dark);
    document.documentElement.classList.toggle('light', !dark);
    const bar = activeTheme && (activeTheme.manifest.tokens.canvas || activeTheme.manifest.tokens.bar);
    if (els.themeColorMeta) els.themeColorMeta.setAttribute('content', bar && /^#/.test(bar) ? bar : dark ? '#0f172a' : '#EEF1F7');
    const sw = $('themeToggleBtn');
    if (sw) {
      sw.checked = dark;
      sw.disabled = !!forced;
      sw.title = forced ? 'Set by the theme in use' : '';
    }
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

  const matchesSearch = (n) => {
    if (!searchQuery) return true;
    const q = searchQuery;
    return (
      n.title.toLowerCase().includes(q) ||
      n.body.toLowerCase().includes(q) ||
      n.attachments.some((a) => a.name.toLowerCase().includes(q)) ||
      n.stickers.some((st) => st === q) ||
      noteMarks(n).some((m) => `${m.title} ${m.url}`.toLowerCase().includes(q))
    );
  };
  const matchesFilter = (n) => (state.filterUrgency === 'all' || n.urgency === state.filterUrgency) && matchesSearch(n);
  const findNote = (id) => state.notes.find((n) => n.id === id);

  function updateCountBadge() {
    updateBadge();
    const total = state.notes.length;
    const shown = state.notes.filter(matchesFilter).length;
    els.noteCountBadge.textContent =
      state.filterUrgency === 'all' && !searchQuery ? `${total} ${total === 1 ? 'note' : 'notes'}` : `${shown} of ${total} notes`;
  }

  // ==================== CANVAS SIZE ====================
  const canvasSize = { w: 0, h: 0 };

  function updateCanvasSize(extraRight = 0, extraBottom = 0) {
    let w = Math.max(1440, columnsWidth(), extraRight);
    let h = Math.max(1100, extraBottom, bgBottom() + 200);
    for (const n of state.notes) {
      w = Math.max(w, n.x + 420);
      h = Math.max(h, n.y + 440);
    }
    if (w !== canvasSize.w) els.canvas.style.minWidth = `${(canvasSize.w = w)}px`;
    if (h !== canvasSize.h) els.canvas.style.minHeight = `${(canvasSize.h = h)}px`;
  }

  // ==================== NOTES ====================
  const cardEls = new Map();

  function renderNotes() {
    els.layer.replaceChildren(els.linksSvg);
    cardEls.clear();
    const frag = document.createDocumentFragment();
    state.notes.filter(matchesFilter).forEach((note) => {
      const card = buildCard(note);
      cardEls.set(note.id, card);
      frag.appendChild(card);
    });
    els.layer.appendChild(frag);
    scheduleLinks();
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
      scheduleLinks();
      return;
    }
    const card = buildCard(note);
    if (old) old.replaceWith(card);
    else els.layer.appendChild(card);
    cardEls.set(noteId, card);
    updateCountBadge();
    scheduleLinks();
  }

  function buildCard(note) {
    const colorStyle = NOTE_COLORS[note.color] || NOTE_COLORS.amber;
    const urgencyInfo = URGENCY_CONFIG[note.urgency] || URGENCY_CONFIG.normal;
    const isCompact = note.compact;

    const card = el('div', `note-card absolute ${isCompact ? 'w-[245px]' : 'w-[295px] sm:w-[315px]'}`);
    card.dataset.noteId = note.id;
    card.dataset.urgency = URGENCY_CONFIG[note.urgency] ? note.urgency : 'normal';
    card.dataset.color = NOTE_COLORS[note.color] ? note.color : 'amber';
    card.style.left = `${note.x}px`;
    card.style.top = `${note.y}px`;
    card.style.zIndex = note.zIndex;
    if (connectFrom === note.id) card.classList.add('connect-source');

    const inner = el(
      'div',
      ['note-inner relative rounded-2xl border-2 transition-shadow duration-150 flex flex-col overflow-hidden', colorStyle.cardLight, colorStyle.cardDark, 'shadow-note dark:shadow-note-dark hover:shadow-note-hover'].join(' ')
    );
    card.appendChild(inner);
    inner.appendChild(el('div', `u-strip h-1.5 w-full ${urgencyInfo.stripeClass}`));

    // Drag handle header
    const header = el('div', `drag-handle flex items-center justify-between gap-1.5 px-3 py-2 cursor-grab active:cursor-grabbing ${colorStyle.headerTint}`);
    const leftMeta = el('div', 'flex items-center gap-1.5 min-w-0');
    const urgencyPill = el('button', `u-pill px-2 py-0.5 rounded-full text-[10px] font-extrabold tracking-wider flex items-center gap-1 cursor-pointer transition hover:scale-105 ${urgencyInfo.badgeClass}`);
    urgencyPill.type = 'button';
    urgencyPill.title = 'Tap to cycle urgency';
    const themed = themeUrgency(note.urgency);
    urgencyPill.innerHTML = `<span class="u-emo">${themed.markImage ? '' : bmEsc(themed.mark || urgencyInfo.emoji)}</span><span class="u-lab">${bmEsc(themed.label || urgencyInfo.label)}</span>`;
    urgencyPill.addEventListener('click', (e) => {
      e.stopPropagation();
      cycleNoteUrgency(note.id);
    });
    leftMeta.appendChild(urgencyPill);
    if (note.unreviewed) leftMeta.appendChild(el('span', 'px-1.5 py-0.5 rounded-full bg-indigo-600 text-white text-[9px] font-extrabold tracking-wider', 'NEW'));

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

    const menuBtn = el('button', 'note-more-btn w-8 h-7 flex items-center justify-center rounded-lg bg-black/5 hover:bg-black/15 dark:bg-white/10 dark:hover:bg-white/20 transition cursor-pointer');
    menuBtn.type = 'button';
    menuBtn.title = 'More: react, open, connect, trash';
    menuBtn.dataset.menuBtn = '1';
    menuBtn.setAttribute('aria-haspopup', 'menu');
    menuBtn.setAttribute('aria-label', 'More options for this note');
    menuBtn.innerHTML = SVG.more;
    menuBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (menuNoteId === note.id) closeNoteMenu();
      else openNoteMenu(note.id, menuBtn);
    });

    rightActions.append(collapseBtn, menuBtn);
    header.append(leftMeta, rightActions);
    inner.appendChild(header);

    // Content
    const content = el('div', 'note-content p-3 flex-1 flex flex-col gap-2 cursor-pointer');
    const marks = noteMarks(note);
    content.addEventListener('dblclick', (e) => {
      if (!e.target.closest('button, a')) openNoteModal(note.id);
    });
    content.addEventListener('click', (e) => {
      if (lastPointerType !== 'mouse' && !e.target.closest('button, a')) openNoteModal(note.id);
    });

    content.appendChild(el('h3', 'font-extrabold text-sm leading-snug tracking-tight break-words', note.title || 'Untitled Note'));
    const due = dueInfo(note);
    if (due) {
      const chip = el('span', `due-chip due-${due.tone} self-start inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-extrabold`, `📅 ${due.label}`);
      chip.title = `Due ${formatDueFull(note.due)}`;
      content.appendChild(chip);
    }

    if (isCompact) {
      const snippetBox = el('div', 'px-2.5 py-1.5 rounded-xl bg-black/5 dark:bg-white/10 font-mono text-xs font-semibold tracking-tight flex items-center justify-between gap-2');
      snippetBox.append(el('span', 'truncate', toTwentyCharSnippet(note.body)), el('span', 'text-[9px] uppercase opacity-60 shrink-0', '20c'));
      content.appendChild(snippetBox);
    } else {
      const bodyEl = el('div', 'note-body-scroll text-xs sm:text-[13px] leading-relaxed opacity-90 whitespace-pre-wrap break-words max-h-48 overflow-y-auto pr-1 select-text');
      if (note.body) appendRichText(bodyEl, note.body);
      else bodyEl.textContent = marks.length ? '' : 'Tap or double-click to write your note...';
      if (note.body || !marks.length) content.appendChild(bodyEl);
      if (marks.length) {
        // the note's bookmarks, as tappable links
        const list = el('div', 'nbm-card-list');
        marks.slice(0, 3).forEach((m) => {
          const d = domainOf(m.url);
          const a = el('a', 'nbm-card-link');
          a.href = m.url;
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          a.title = `${m.title}\n${m.url}`;
          const fav = el('span', 'nbm-card-fav', (d[0] || '?').toUpperCase());
          fav.style.background = bmColorFor(d);
          a.append(fav, el('span', 'nbm-card-t', m.title), el('span', 'nbm-card-d', d));
          a.addEventListener('click', (e) => e.stopPropagation());
          list.appendChild(a);
        });
        if (marks.length > 3) list.appendChild(el('span', 'nbm-card-more', `+${marks.length - 3} more bookmark${marks.length - 3 === 1 ? '' : 's'}`));
        content.appendChild(list);
      }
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
    if (marks.length) {
      const bmBtn = el('button', 'shrink-0 flex items-center gap-1 px-2 py-1 rounded-lg bg-black/5 hover:bg-black/10 dark:bg-white/10 dark:hover:bg-white/15 text-[11px] font-bold transition cursor-pointer', `🔖 ${marks.length}`);
      bmBtn.type = 'button';
      bmBtn.title = `${marks.length} bookmark${marks.length === 1 ? '' : 's'}: ${marks.map((m) => m.title).join(', ')}`;
      bmBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        openNoteModal(note.id, { focusBookmarks: true });
      });
      footer.append(bmBtn);
    }
    footer.append(folderBtn); // files: open the folder, or drop files onto the note
    content.appendChild(footer);
    inner.appendChild(content);

    // Emoji stickers stuck on the top edge
    if (note.stickers.length) {
      const wrap = el('div', 'note-stickers absolute -top-4 left-[38%] flex pointer-events-none select-none');
      const tilt = [-12, 9, -5, 14, -9, 6];
      note.stickers.forEach((st, i) => {
        const sp = el('span', 'text-[26px] leading-none -ml-1.5 first:ml-0 drop-shadow', st);
        sp.style.transform = `rotate(${tilt[i % tilt.length]}deg)`;
        wrap.appendChild(sp);
      });
      card.appendChild(wrap);
    }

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
      let overTrash = false;
      const hasStrings = (state.links || []).some((l) => l.from === note.id || l.to === note.id);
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
        card.style.transform = `translate3d(${t.x - start.x}px, ${t.y - start.y}px, 0) rotate(0.6deg) scale(${overTrash ? 0.6 : 1.025})`;
        if (hasStrings) {
          dragPreview = { id: note.id, x: t.x, y: t.y };
          renderLinks();
        }
        if (t.x + 420 > canvasSize.w || t.y + 440 > canvasSize.h) updateCanvasSize(t.x + 520, t.y + 540);
      };
      const schedulePaint = () => {
        if (!paintRaf) paintRaf = requestAnimationFrame(paint);
      };

      // Auto-scroll the board when a note is dragged near the screen edge
      const edgeScroll = () => {
        edgeRaf = 0;
        if (!currentDrag || overTrash) return;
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
          els.trashCan.classList.add('trash-armed');
        }
        const wasOver = overTrash;
        overTrash = trashHover(lastX, lastY);
        card.classList.toggle('over-trash', overTrash);
        calHover(overTrash ? null : lastX, lastY); // over a day of the open calendar? that day lights up
        if (wasOver !== overTrash) schedulePaint();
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
        card.classList.remove('note-dragging', 'over-trash');
        card.style.transform = '';
        els.trashCan.classList.remove('trash-armed');
        trashHover(null);
        dragPreview = null;
        const calDay = calHover(null) || null;
        if (moved && commit && overTrash) {
          trashNote(note.id);
          return;
        }
        if (moved && commit && calDay) {
          // dropped on a calendar day: the note gets that date and stays where it was on the board
          scheduleLinks();
          dropOnCalendar(note, calDay);
          return;
        }
        if (moved && commit) {
          const t = target();
          note.x = t.x;
          note.y = t.y;
          touch(note, 'pos');
          if (note.unreviewed) {
            note.unreviewed = false;
            touch(note, 'unreviewed');
            setTimeout(() => refreshCard(note.id), 0);
          }
          changed();
        }
        scheduleLinks();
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

  function createNewNote(customX = null, customY = null, { openEditor = true, title = '' } = {}) {
    const z = state.view.zoom;
    const x = customX ?? Math.round(els.scroller.scrollLeft / z + 40 + Math.random() * 140);
    const y = customY ?? Math.round(els.scroller.scrollTop / z + 95 + Math.random() * 90);
    state.maxZ += 1;
    const now = Date.now();
    const note = {
      id: uid('note'),
      title,
      titleAuto: !title,
      body: '',
      // While a filter is on, new notes take that urgency so they don't vanish
      urgency: state.filterUrgency !== 'all' ? state.filterUrgency : 'normal',
      color: 'amber',
      x: Math.max(MIN_X, Math.round(x)),
      y: Math.max(MIN_Y, Math.round(y)),
      zIndex: state.maxZ,
      compact: false,
      stickers: [],
      unreviewed: false,
      attachments: [],
      bookmarks: [],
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
    return trashNote(noteId);
  }
  // eslint-disable-next-line no-unused-vars
  function hardDeleteNote(noteId) {
    const idx = state.notes.findIndex((n) => n.id === noteId);
    if (idx < 0) return;
    const [note] = state.notes.splice(idx, 1);
    state.deletedNotes[noteId] = Date.now();
    refreshCard(noteId);
    changed();
    purgeFilesLater(note.attachments);
    showToast(`🗑 Deleted “${toTwentyCharSnippet(note.title)}”`, {
      label: 'Undo',
      onClick: () => {
        note.attachments.forEach((a) => cancelPurge(a.id));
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

  let modalIsNew = false;

  function openNoteModal(noteId, { isNew = false, focusBookmarks = false } = {}) {
    const note = findNote(noteId);
    if (!note) return;
    closeNoteMenu();
    cancelConnect();
    activeModalNoteId = noteId;
    modalIsNew = isNew;
    bringNoteToFront(noteId);
    if (note.unreviewed) {
      note.unreviewed = false;
      touch(note, 'unreviewed');
      changed();
      refreshCard(noteId);
    }
    els.modalTitleInput.value = note.titleAuto ? '' : note.title;
    els.modalTitleInput.placeholder = titlePlaceholder(note);
    els.modalBodyInput.value = note.body;
    els.modalCoordsLabel.textContent = `X: ${note.x}px • Y: ${note.y}px • Layer #${note.zIndex}`;
    updateModalSnippetPreview(note.body);
    renderModalPickers(note);
    renderModalDue(note);
    renderModalAttachments(note);
    $('nbmInput').value = '';
    nbmSetOpen(false);
    renderNoteBookmarks();
    els.noteModal.classList.remove('hidden');
    if (isNew) setTimeout(() => els.modalBodyInput.focus(), 60);
    if (focusBookmarks) setTimeout(() => $('modalBookmarksBox').scrollIntoView({ block: 'center', behavior: 'smooth' }), 60);
  }

  function closeNoteModal() {
    if (!activeModalNoteId) return;
    const id = activeModalNoteId;
    const note = findNote(id);
    if (note) {
      const typed = els.modalTitleInput.value.trim();
      const auto = !typed;
      const title = typed || deriveTitle(note.body);
      if (title !== note.title || auto !== !!note.titleAuto) {
        note.title = title;
        note.titleAuto = auto;
        touch(note, 'title');
        changed();
      }
    }
    activeModalNoteId = null;
    nbmSetOpen(false);
    els.noteModal.classList.add('hidden');
    revokeModalUrls();
    if (note && modalIsNew && !note.title && !note.body.trim() && !note.attachments.length && !note.stickers.length && !noteMarks(note).length) discardNote(id);
    else refreshCard(id);
    modalIsNew = false;
    persistNow(); // save straight away when the editor closes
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
    purgeFilesLater([att]);
    showToast(`Removed ${toTwentyCharSnippet(att.name)}`, {
      label: 'Undo',
      onClick: () => {
        cancelPurge(att.id);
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
      message: 'Moves every note on this board to Trash, where you can restore them for 30 days. Your columns stay.',
      okLabel: 'Clear Board',
    });
    if (!ok) return;
    [...state.notes].forEach((n) => trashNote(n.id, { quiet: true }));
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
    History.sync(); // a different board (or a fresh copy) is on screen: start its undo history
    applyTheme();
    syncFilterButtons();
    syncGlanceLabel();
    renderColumns();
    renderNotes();
    applyZoom();
    renderBoardSelector();
    updateTrashUI();
    scheduleSections();
    if (resetScroll) els.scroller.scrollTo({ left: 0, top: 0 });
  }

  // ==================== EVENTS ====================
  let lastPointerType = 'mouse';

  function initEventListeners() {
    document.addEventListener('pointerdown', (e) => (lastPointerType = e.pointerType || 'mouse'), true);

    $('addNoteBtn').addEventListener('click', () => createNewNote());
    $('undoBtn').addEventListener('click', () => History.undo());
    $('fabUndo').addEventListener('click', () => History.undo());
    // Ctrl/⌘+Z undoes the last board change (inside a text box it still undoes your typing)
    document.addEventListener('keydown', (e) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || (e.key || '').toLowerCase() !== 'z') return;
      const t = e.target;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      if (!els.confirmModal.classList.contains('hidden')) return;
      e.preventDefault();
      History.undo();
    });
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
      if (!menu.classList.contains('hidden')) placeMenu();
    });
    // Keep the menu fully on screen whichever side of the header the button ends up on
    function placeMenu() {
      menu.style.left = '';
      menu.style.right = '';
      menu.style.maxHeight = '';
      const r = menu.getBoundingClientRect();
      if (r.left < 8) {
        menu.style.right = 'auto';
        menu.style.left = '0';
      } else if (r.right > innerWidth - 8) {
        menu.style.right = '0';
      }
      menu.style.maxHeight = `${Math.max(200, innerHeight - menu.getBoundingClientRect().top - 12)}px`;
    }
    window.addEventListener('resize', () => !menu.classList.contains('hidden') && placeMenu());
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
      const v = e.target.value;
      if (v.trim()) {
        note.title = v;
        note.titleAuto = false;
      } else {
        note.titleAuto = true;
        note.title = deriveTitle(note.body);
      }
      touch(note, 'title');
      els.modalTitleInput.placeholder = titlePlaceholder(note);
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
      if (note.titleAuto) {
        note.title = deriveTitle(note.body);
        touch(note, 'title');
        els.modalTitleInput.placeholder = titlePlaceholder(note);
      }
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
        else if (connectFrom) cancelConnect();
        else if (menuNoteId) closeNoteMenu();
        else if (!$('trashModal').classList.contains('hidden')) $('trashModal').classList.add('hidden');
        else if (!$('safetyModal').classList.contains('hidden')) $('safetyModal').classList.add('hidden');
        else if (!$('syncModal').classList.contains('hidden')) closeSyncModal();
        else if (activeModalNoteId) closeNoteModal();
        else if (!els.boardMenuDropdown.classList.contains('hidden')) els.boardMenuDropdown.classList.add('hidden');
        else if (!$('boardPickMenu').classList.contains('hidden')) closeBoardPicker();
        else if (currentSection() && !document.querySelector('[role="dialog"]:not(.hidden), .bm-menu') && !(e.target.matches && e.target.matches('input, textarea, select') && e.target.value)) {
          const from = currentSection();
          closeSection();
          const tab = document.querySelector(`.sec-tabs [data-sec="${from}"]`);
          if (tab && tab.offsetParent && document.activeElement && document.activeElement.closest && document.activeElement.closest('.sec-panel')) tab.focus();
        }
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
   * Repo layout: boards.json (board list) · board.json (Main Board) · boards/<id>.json (other boards)
   * files/<attId>/<name> (attachments) · trash/<boardId>/<noteId>.json (trashed notes, kept 30 days)
   * snapshots/… (safety copies made before each app update).
   * Every device keeps its own full copy and merges per field: newest edit of each note field wins,
   * deletions travel as tombstones, attachments/strings merge by id.
   */
  const Sync = (() => {
    const POLL_MS = 30000;
    const PUSH_DELAY_MS = 3500;
    const MAX_BYTES = 95 * 1024 * 1024;
    const AUTO_DOWNLOAD_MAX = 25 * 1024 * 1024;
    const TOMBSTONE_TTL = 180 * 24 * 3600 * 1000;
    const FIELD_KEYS = {
      title: ['title', 'titleAuto'],
      body: ['body'],
      urgency: ['urgency', 'autoUrgentFor'],
      color: ['color'],
      pos: ['x', 'y'],
      z: ['zIndex'],
      compact: ['compact'],
      stickers: ['stickers'],
      unreviewed: ['unreviewed'],
      due: ['due'],
      bookmarks: ['bookmarks'],
    };

    let cfg = null;
    let status = 'off';
    let detail = '';
    let running = false;
    let rerun = false;
    let pushTimer = 0;
    let pollTimer = 0;
    let downloading = false;
    const knownCanon = new Map(); // file path -> canonical text last seen on GitHub (this session)
    let localFileIds = new Set();
    const inFlight = new Map();

    class SyncError extends Error {}
    const abort = () => Object.assign(new SyncError('switched board'), { abort: true });

    function apiBase() {
      if (cfg && cfg.apiBase) return cfg.apiBase; // test hook, only settable by this app's own storage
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
        throw Object.assign(new SyncError('Offline — will sync when you’re back online'), { offline: true });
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
    const remotePath = (boardId) => (boardId === 'default' ? 'board.json' : `boards/${boardId}.json`);

    function bytesToB64(bytes) {
      let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      return btoa(bin);
    }
    const textToB64 = (t) => bytesToB64(new TextEncoder().encode(t));
    function b64ToText(b64) {
      const bin = atob(String(b64).replace(/\s/g, ''));
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new TextDecoder().decode(bytes);
    }

    // ---------- snapshots of shared content ----------
    const byCreated = (a, b) => (a.createdAt || 0) - (b.createdAt || 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    const byAdded = (a, b) => (a.addedAt || 0) - (b.addedAt || 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    const stripNote = (n) => ({ ...n, attachments: [...n.attachments].sort(byAdded).map(({ hasData, ...a }) => a) });

    function sharedOf(s) {
      return {
        columns: s.columns,
        bgItems: s.bgItems || [],
        columnsUpdatedAt: s.columnsUpdatedAt || 0,
        notes: [...s.notes].sort(byCreated).map(stripNote),
        deletedNotes: s.deletedNotes || {},
        deletedAtts: s.deletedAtts || {},
        links: [...(s.links || [])].sort(byCreated),
        deletedLinks: s.deletedLinks || {},
        trash: [...(s.trash || [])].sort((a, b) => (a.note.id < b.note.id ? -1 : 1)).map((t) => ({ deletedAt: t.deletedAt, note: stripNote(t.note), links: [...(t.links || [])].sort(byCreated) })),
        trashPurged: s.trashPurged || {},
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

    function mergeNote(a, b, deletedAtts) {
      const n = { ...a, ft: { ...a.ft } };
      const known = new Set(Object.keys(FIELD_KEYS));
      for (const [field, keys] of Object.entries(FIELD_KEYS)) {
        if ((b.ft?.[field] || 0) > (a.ft?.[field] || 0)) {
          keys.forEach((k) => (n[k] = b[k]));
          n.ft[field] = b.ft[field];
        }
      }
      // Fields added by future versions: ft.<name> stamps the note property of the same name
      for (const [field, t] of Object.entries(b.ft || {})) {
        if (!known.has(field) && (t || 0) > (a.ft?.[field] || 0)) {
          n[field] = b[field];
          n.ft[field] = t;
        }
      }
      n.createdAt = Math.min(a.createdAt || Infinity, b.createdAt || Infinity);
      n.updatedAt = Math.max(a.updatedAt || 0, b.updatedAt || 0);
      n.revivedAt = Math.max(a.revivedAt || 0, b.revivedAt || 0);
      n.attachments = mergeAttachments(a.attachments, b.attachments, deletedAtts);
      return n;
    }

    function mergeBoards(L, R) {
      const deletedNotes = maxTimes(L.deletedNotes, R.deletedNotes);
      const deletedAtts = maxTimes(L.deletedAtts, R.deletedAtts);
      const deletedLinks = maxTimes(L.deletedLinks, R.deletedLinks);
      const trashPurged = maxTimes(L.trashPurged, R.trashPurged);
      const lm = new Map(L.notes.map((n) => [n.id, n]));
      const rm = new Map(R.notes.map((n) => [n.id, n]));
      const notes = [];
      for (const id of new Set([...lm.keys(), ...rm.keys()])) {
        const a = lm.get(id);
        const b = rm.get(id);
        const n = a && b ? mergeNote(a, b, deletedAtts) : { ...(a || b), ft: { ...(a || b).ft }, attachments: mergeAttachments((a || b).attachments, [], deletedAtts) };
        const tomb = deletedNotes[id];
        if (tomb && tomb >= liveAt(n)) continue;
        if (tomb) delete deletedNotes[id];
        n.attachments.forEach((x) => delete deletedAtts[x.id]);
        notes.push(n);
      }
      const noteIds = new Set(notes.map((n) => n.id));
      const liveById = new Map(notes.map((n) => [n.id, liveAt(n)]));

      // strings: union by id, minus cut ones and ones whose notes are gone
      const linkMap = new Map();
      for (const l of [...(L.links || []), ...(R.links || [])]) {
        const p = linkMap.get(l.id);
        linkMap.set(l.id, p ? { ...p, revivedAt: Math.max(p.revivedAt || 0, l.revivedAt || 0) } : { ...l });
      }
      const links = [...linkMap.values()]
        .filter((l) => !(deletedLinks[l.id] && deletedLinks[l.id] >= Math.max(l.createdAt || 0, l.revivedAt || 0)))
        .filter((l) => noteIds.has(l.from) && noteIds.has(l.to))
        .sort(byCreated);
      links.forEach((l) => delete deletedLinks[l.id]);

      // trash: union by note id, newest trashing wins, minus emptied or restored notes
      const trashMap = new Map();
      for (const t of [...(L.trash || []), ...(R.trash || [])]) {
        const p = trashMap.get(t.note.id);
        if (!p || t.deletedAt > p.deletedAt) trashMap.set(t.note.id, t);
      }
      const trash = [...trashMap.values()].filter((t) => !trashPurged[t.note.id] && !(liveById.has(t.note.id) && liveById.get(t.note.id) > t.deletedAt));

      const cutoff = Date.now() - TOMBSTONE_TTL;
      for (const map of [deletedNotes, deletedAtts, deletedLinks, trashPurged]) for (const [k, t] of Object.entries(map)) if (t < cutoff) delete map[k];
      const useRemoteColumns = (R.columnsUpdatedAt || 0) > (L.columnsUpdatedAt || 0);
      return {
        columns: useRemoteColumns ? R.columns : L.columns,
        bgItems: (useRemoteColumns ? R.bgItems : L.bgItems) || [], // the whole background (columns, rows, text) travels together
        columnsUpdatedAt: Math.max(L.columnsUpdatedAt || 0, R.columnsUpdatedAt || 0),
        notes: notes.sort(byCreated),
        deletedNotes,
        deletedAtts,
        links,
        deletedLinks,
        trash,
        trashPurged,
      };
    }

    function mergeIndex(L, R) {
      const deletedBoards = maxTimes(L.deletedBoards, R.deletedBoards);
      const byId = new Map();
      for (const b of [...L.boards, ...R.boards]) {
        const p = byId.get(b.id);
        if (!p) byId.set(b.id, cleanBoardEntry(b));
        else {
          const newer = (b.nameUpdatedAt || 0) > (p.nameUpdatedAt || 0) ? b : p;
          const ord = (b.orderUpdatedAt || 0) > (p.orderUpdatedAt || 0) ? b : p;
          const m = { id: b.id, name: newer.name, nameUpdatedAt: Math.max(p.nameUpdatedAt || 0, b.nameUpdatedAt || 0), createdAt: Math.min(p.createdAt || Infinity, b.createdAt || Infinity) };
          if (Number.isFinite(ord.order)) {
            m.order = ord.order;
            m.orderUpdatedAt = ord.orderUpdatedAt || 0;
          }
          byId.set(b.id, cleanBoardEntry(m));
        }
      }
      let boards = [...byId.values()].filter((b) => !(deletedBoards[b.id] && deletedBoards[b.id] >= Math.max(b.createdAt || 0, b.nameUpdatedAt || 0)));
      if (!boards.length) {
        boards = [{ id: 'default', name: 'Main Board', createdAt: 1, nameUpdatedAt: Date.now() }];
        delete deletedBoards.default;
      }
      sortBoards(boards);
      boards.forEach((b) => delete deletedBoards[b.id]);
      return { boards, deletedBoards };
    }
    const indexShared = (ix) => ({ boards: ix.boards, deletedBoards: ix.deletedBoards || {} });

    // ---------- GitHub I/O (shared by boards and the board list) ----------
    function metaFor(path) {
      cfg.files = cfg.files || {};
      return (cfg.files[path] = cfg.files[path] || {});
    }

    async function fetchJson(path) {
      const meta = metaFor(path);
      const known = knownCanon.get(path);
      const res = await api(contentsPath(path), { headers: meta.etag && known !== undefined ? { 'If-None-Match': meta.etag } : {} });
      if (res.status === 304) return { unchanged: true };
      if (res.status === 404) return { missing: true };
      if (!res.ok) throw await httpError(res, 'Download');
      const info = await res.json();
      const etag = res.headers.get('ETag');
      if (known !== undefined && info.sha === meta.sha) {
        meta.etag = etag;
        return { unchanged: true };
      }
      let text;
      if (info.encoding === 'base64' && info.content) text = b64ToText(info.content);
      else {
        const blobRes = await api(`/repos/${enc(cfg.owner)}/${enc(cfg.repo)}/git/blobs/${info.sha}`);
        if (!blobRes.ok) throw await httpError(blobRes, 'Download');
        text = b64ToText((await blobRes.json()).content);
      }
      meta.etag = etag;
      return { data: JSON.parse(text), sha: info.sha };
    }

    async function putJson(path, payload, canonText, message) {
      const meta = metaFor(path);
      const body = { message, content: textToB64(JSON.stringify(payload, null, 1)) };
      if (meta.sha) body.sha = meta.sha;
      const res = await api(contentsPath(path), { method: 'PUT', body });
      if (res.status === 409 || res.status === 422) return false;
      if (!res.ok) throw await httpError(res, 'Save');
      meta.sha = (await res.json()).content.sha;
      meta.etag = null;
      knownCanon.set(path, canonText);
      return true;
    }

    async function putNewFile(path, b64, message) {
      const res = await api(contentsPath(path), { method: 'PUT', body: { message, content: b64 } });
      if (!res.ok && res.status !== 422) throw await httpError(res, 'Upload'); // 422 = already there
    }

    async function deleteFile(path, message) {
      const info = await api(contentsPath(path));
      if (info.status === 404) return;
      if (!info.ok) throw await httpError(info, 'Cleanup');
      const { sha } = await info.json();
      const del = await api(contentsPath(path), { method: 'DELETE', body: { message, sha } });
      if (!del.ok && del.status !== 404) throw await httpError(del, 'Cleanup');
    }

    // ---------- other repo files (phone reminders) ----------
    async function repoGetText(path) {
      const res = await api(contentsPath(path));
      if (res.status === 404) return null;
      if (!res.ok) throw await httpError(res, 'Download');
      const info = await res.json();
      let text;
      if (info.encoding === 'base64' && info.content) text = b64ToText(info.content);
      else {
        const blobRes = await api(`/repos/${enc(cfg.owner)}/${enc(cfg.repo)}/git/blobs/${info.sha}`);
        if (!blobRes.ok) throw await httpError(blobRes, 'Download');
        text = b64ToText((await blobRes.json()).content);
      }
      return { text, sha: info.sha };
    }
    /** Create or replace a text file. Returns the HTTP status (200/201 = saved). */
    async function repoPutText(path, text, message) {
      for (let attempt = 0; attempt < 4; attempt++) {
        const cur = await repoGetText(path);
        if (cur && cur.text === text) return 200;
        const res = await api(contentsPath(path), { method: 'PUT', body: { message, content: textToB64(text), ...(cur ? { sha: cur.sha } : {}) } });
        if (res.status === 409) continue;
        return res.status;
      }
      return 409;
    }
    /** Read-modify-write a JSON file (fn gets the current object or null and returns the new one). */
    async function repoEditJson(path, fn, message) {
      for (let attempt = 0; attempt < 5; attempt++) {
        const cur = await repoGetText(path);
        const next = fn(cur ? JSON.parse(cur.text) : null);
        const res = await api(contentsPath(path), { method: 'PUT', body: { message, content: textToB64(JSON.stringify(next, null, 1)), ...(cur ? { sha: cur.sha } : {}) } });
        if (res.status === 409 || res.status === 422) continue;
        if (!res.ok) throw await httpError(res, 'Save');
        return next;
      }
      throw Object.assign(new SyncError('GitHub was busy — try again in a moment.'), { transient: true });
    }

    // ---------- board contexts ----------
    function liveCtx() {
      const epoch = boardEpoch;
      const id = boardsIndex.activeId;
      return { id, live: true, get: () => state, valid: () => epoch === boardEpoch, apply: (m) => applyShared(m), persist: () => saveState() };
    }

    async function storedCtx(id) {
      const raw = await DB.get('kv', boardKey(id)).catch(() => null);
      const obj = raw && Array.isArray(raw.notes) ? normalizeState(raw) : blankBoardState({ placeholder: true });
      return {
        id,
        live: false,
        placeholder: !raw,
        get: () => obj,
        valid: () => id !== boardsIndex.activeId,
        apply(m) {
          Object.assign(obj, m);
          obj.maxZ = obj.notes.reduce((mx, n) => Math.max(mx, n.zIndex || 0), 0);
          return true;
        },
        persist: () => (id !== boardsIndex.activeId ? DB.put('kv', boardKey(id), obj) : Promise.resolve()),
      };
    }

    function markLocal(notes) {
      notes.forEach((n) => n.attachments.forEach((a) => (a.hasData = !!a.hasData || localFileIds.has(a.id))));
    }

    /** Put merged content into the live board. Returns true if anything visible changed. */
    function applyShared(m) {
      const before = canon(sharedOf(state));
      if (before === canon(sharedOf(m))) {
        markLocal(state.notes);
        return false;
      }
      markLocal(m.notes);
      const columnsChanged = canon(state.columns) !== canon(m.columns);
      History.pause();
      Object.assign(state, m);
      state.maxZ = state.notes.reduce((mx, n) => Math.max(mx, n.zIndex || 0), 0);
      History.resume();
      saveState();
      setTimeout(checkDueDates, 0);
      if (columnsChanged) renderColumns();
      renderNotes();
      scheduleSections();
      refreshOpenModal();
      refreshTrashModal();
      setTimeout(collectGarbageFiles, 1500);
      return true;
    }

    async function uploadPendingFiles(obj) {
      for (const list of [obj.notes, (obj.trash || []).map((t) => t.note)]) {
        for (const n of list) {
          for (const a of n.attachments) {
            if (a.remote || a.localOnly || !a.hasData) continue;
            const blob = await DB.get('files', a.id).catch(() => null);
            if (!blob) continue;
            if (blob.size > MAX_BYTES) {
              a.localOnly = true;
              continue;
            }
            setStatus('syncing', `Uploading ${toTwentyCharSnippet(a.name)}…`);
            const path = `files/${a.id}/${safeName(a.name)}`;
            await putNewFile(path, (await blobToDataURL(blob)).split(',')[1] || '', `StickyBoard: add ${a.name} (${cfg.device})`);
            a.remote = true;
            a.path = path;
          }
        }
      }
    }

    async function syncBoard(ctx) {
      await uploadPendingFiles(ctx.get());
      if (!ctx.valid()) throw abort();
      await ctx.persist();
      purgeExpiredTrash(ctx.get());
      const path = remotePath(ctx.id);
      for (let attempt = 0; attempt < 5; attempt++) {
        const remote = await fetchJson(path);
        if (!ctx.valid()) throw abort();
        if (remote.data) {
          if (ctx.live && (currentDrag || pinch)) {
            rerun = true;
            return;
          }
          const R = normalizeState(remote.data);
          knownCanon.set(path, canon(sharedOf(R)));
          metaFor(path).sha = remote.sha;
          ctx.apply(mergeBoards(ctx.get(), R));
          await ctx.persist();
        } else if (remote.missing) {
          knownCanon.set(path, null);
          metaFor(path).sha = null;
          const o = ctx.get();
          if (ctx.placeholder && !o.notes.length) return; // board made on another device, not uploaded yet
        }
        const mine = canon(sharedOf(ctx.get()));
        if (mine === knownCanon.get(path)) break;
        const payload = { format: 'stickyboard-sync', version: 2, updatedAt: Date.now(), updatedBy: cfg.device, ...sharedOf(ctx.get()) };
        if (await putJson(path, payload, mine, `StickyBoard: update ${boardName(ctx.id)} from ${cfg.device}`)) break;
        metaFor(path).etag = null;
        if (attempt === 4) throw Object.assign(new SyncError('Another device kept saving at the same moment — will retry.'), { transient: true });
      }
      await mirrorTrash(ctx);
    }

    // Keep trash/<board>/<note>.json in the repo matching what's in Trash
    async function mirrorTrash(ctx) {
      cfg.trashMirror = cfg.trashMirror || {};
      const mirrored = new Set(cfg.trashMirror[ctx.id] || []);
      const want = new Map((ctx.get().trash || []).map((t) => [t.note.id, t]));
      for (const [id, t] of want) {
        if (mirrored.has(id)) continue;
        await putNewFile(`trash/${ctx.id}/${id}.json`, textToB64(JSON.stringify({ deletedAt: t.deletedAt, emptiesAfter: new Date(t.deletedAt + TRASH_DAYS * 864e5).toISOString(), note: stripNote(t.note), strings: t.links || [] }, null, 1)), `StickyBoard: trash “${t.note.title || 'note'}” (${cfg.device})`);
        mirrored.add(id);
      }
      for (const id of [...mirrored]) {
        if (want.has(id)) continue;
        await deleteFile(`trash/${ctx.id}/${id}.json`, `StickyBoard: remove from trash (${cfg.device})`);
        mirrored.delete(id);
      }
      cfg.trashMirror[ctx.id] = [...mirrored];
    }

    async function syncIndex() {
      const path = 'boards.json';
      for (let attempt = 0; attempt < 5; attempt++) {
        const remote = await fetchJson(path);
        if (remote.data) {
          const R = { boards: Array.isArray(remote.data.boards) ? remote.data.boards : [], deletedBoards: remote.data.deletedBoards || {} };
          knownCanon.set(path, canon(indexShared(normalizeIndex(R))));
          metaFor(path).sha = remote.sha;
          applyIndex(mergeIndex(boardsIndex, normalizeIndex(R)));
        } else if (remote.missing) {
          knownCanon.set(path, null);
          metaFor(path).sha = null;
        }
        const mine = canon(indexShared(boardsIndex));
        if (mine === knownCanon.get(path)) return;
        const payload = { format: 'stickyboard-boards', version: 1, updatedAt: Date.now(), updatedBy: cfg.device, ...indexShared(boardsIndex) };
        if (await putJson(path, payload, mine, `StickyBoard: board list from ${cfg.device}`)) return;
        metaFor(path).etag = null;
      }
    }

    async function syncBookmarks() {
      const path = 'bookmarks.json';
      for (let attempt = 0; attempt < 5; attempt++) {
        const remote = await fetchJson(path);
        if (remote.data) {
          const R = normalizeBookmarks(remote.data);
          knownCanon.set(path, canon(bmShared(R)));
          metaFor(path).sha = remote.sha;
          await applyBookmarks(mergeBookmarks(bookmarks, R));
        } else if (remote.missing) {
          knownCanon.set(path, null);
          metaFor(path).sha = null;
          if (!bookmarks.marks.length && bookmarks.folders.length <= 1 && !Object.keys(bookmarks.deleted).length) return;
        }
        const mine = canon(bmShared(bookmarks));
        if (mine === knownCanon.get(path)) return;
        const payload = { format: 'stickyboard-bookmarks', version: 1, updatedAt: Date.now(), updatedBy: cfg.device, ...bmShared(bookmarks) };
        if (await putJson(path, payload, mine, `StickyBoard: bookmarks from ${cfg.device}`)) return;
        metaFor(path).etag = null;
      }
    }

    /** settings.json (shortcuts) and templates.json: small read-merge-write files. */
    async function syncSmall(path, local, normalize, merge, shared, apply, isEmpty, format) {
      for (let attempt = 0; attempt < 5; attempt++) {
        const remote = await fetchJson(path);
        if (remote.data) {
          const R = normalize(remote.data);
          knownCanon.set(path, canon(shared(R)));
          metaFor(path).sha = remote.sha;
          await apply(merge(local(), R));
        } else if (remote.missing) {
          knownCanon.set(path, null);
          metaFor(path).sha = null;
          if (isEmpty(local())) return;
        }
        const mine = canon(shared(local()));
        if (mine === knownCanon.get(path)) return;
        if (await putJson(path, { format, version: 1, updatedAt: Date.now(), updatedBy: cfg.device, ...shared(local()) }, mine, `StickyBoard: ${path.replace('.json', '')} from ${cfg.device}`)) return;
        metaFor(path).etag = null;
      }
    }
    const syncSettingsFile = () =>
      syncSmall('settings.json', () => settings, normalizeSettings, mergeSettings, (x) => ({ shortcuts: x.shortcuts, stamps: x.stamps }), applySettingsFromSync, (x) => !Object.keys(x.stamps).length, 'stickyboard-settings');
    const syncTemplatesFile = () =>
      syncSmall('templates.json', () => templates, normalizeTemplates, mergeTemplates, templatesShared, applyTemplatesFromSync, (x) => !x.list.length && !Object.keys(x.deleted).length, 'stickyboard-templates');

    /** themes.json is the small list; each pack (pictures included) is its own file, written once per change. */
    async function syncThemes() {
      await syncSmall('themes.json', () => themeIndex, normalizeThemeIndex, mergeThemeIndex, themeShared, applyThemeIndexFromSync, (x) => !x.list.length && !Object.keys(x.deleted).length, 'stickyboard-themes');
      const known = (cfg.themeFiles = cfg.themeFiles || {});
      const remember = (id, path) => (known[id] = [...new Set([...(known[id] || []), path])]);
      for (const t of [...themeIndex.list]) {
        const path = themeFilePath(t);
        const body = await loadThemeBody(t.id);
        if (body && body.rev === t.rev) {
          if (!(known[t.id] || []).includes(path)) {
            const payload = { format: 'stickyboard-theme-body', version: 1, id: t.id, rev: t.rev, manifest: body.manifest, assets: body.assets, userImage: body.userImage || null };
            await putNewFile(path, textToB64(JSON.stringify(payload)), `StickyBoard: theme “${t.name}” (${cfg.device})`);
            remember(t.id, path);
          }
        } else if (!body || body.rev < t.rev) {
          const got = await repoGetText(path);
          if (!got) continue; // the device that added it hasn't uploaded it yet
          try {
            await receiveThemeBody(t, JSON.parse(got.text));
            remember(t.id, path);
          } catch (err) {
            console.warn('Theme pack from sync was rejected', t.id, err);
            continue;
          }
        }
        for (const old of (known[t.id] || []).filter((x) => x !== path)) {
          await deleteFile(old, `StickyBoard: replace theme “${t.name}” (${cfg.device})`);
          known[t.id] = known[t.id].filter((x) => x !== old);
        }
      }
      for (const id of Object.keys(themeIndex.deleted)) {
        for (const old of known[id] || []) await deleteFile(old, `StickyBoard: remove theme (${cfg.device})`);
        delete known[id];
      }
    }

    async function uploadSnapshots() {
      const list = (await DB.get('kv', 'snapshots').catch(() => null)) || [];
      for (const s of list) {
        if (s.uploaded) continue;
        const base = `snapshots/${s.fileBase}`;
        await putNewFile(`${base}.md`, textToB64(s.markdown), `StickyBoard: safety copy ${s.fileBase} (${cfg.device})`);
        await putNewFile(`${base}.json`, textToB64(s.json), `StickyBoard: safety copy data ${s.fileBase} (${cfg.device})`);
        await DB.update('kv', 'snapshots', (cur) => (cur || []).map((x) => (x.id === s.id ? { ...x, uploaded: true } : x)));
      }
    }

    async function processDeletes() {
      const queue = cfg.pendingDeletes || (cfg.pendingDeletes = []);
      while (queue.length) {
        await deleteFile(queue[0], `StickyBoard: remove ${queue[0].split('/').pop()} (${cfg.device})`);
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
        const all = [...state.notes, ...(state.trash || []).map((t) => t.note)];
        all.forEach((n) => n.attachments.forEach((x) => x.id === a.id && (x.hasData = true)));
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
      await syncIndex();
      await syncBookmarks();
      await syncSettingsFile();
      await syncTemplatesFile();
      await syncThemes();
      await syncBoard(liveCtx());
      for (const b of [...boardsIndex.boards]) {
        if (b.id === boardsIndex.activeId) continue;
        await syncBoard(await storedCtx(b.id));
      }
      await uploadSnapshots();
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
        if (err.abort) rerun = true;
        else {
          console.warn('Sync problem:', err);
          if (err.offline) setStatus('offline');
          else setStatus('error', err.message || String(err));
        }
        await saveCfg();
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

    const saveCfg = () => (cfg ? DB.put('kv', 'sync', cfg).catch((err) => console.warn('Could not save sync settings', err)) : Promise.resolve());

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
        files: {},
        apiBase: previous && previous.apiBase,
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

        knownCanon.clear();
        localFileIds = new Set(await DB.keys('files').catch(() => []));
        const path = remotePath(boardsIndex.activeId);
        const remote = await fetchJson(path);
        let existing = false;
        if (remote.data) {
          existing = true;
          const R = normalizeState(remote.data);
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
          if (combine) applyShared(mergeBoards(state, R));
          else {
            markLocal(R.notes);
            const { theme, view, filterUrgency, globalCompact } = state;
            for (const k of SHARED_KEYS) state[k] = R[k];
            Object.assign(state, { theme, view, filterUrgency, globalCompact });
            state.maxZ = R.maxZ;
            saveState();
            renderColumns();
            renderNotes();
            setTimeout(collectGarbageFiles, 1500);
          }
          knownCanon.set(path, canon(sharedOf(R)));
          metaFor(path).sha = remote.sha;
        }
        state.pristine = false;
        cfg.enabled = true;
        await saveCfg();
        start();
        return { owner: cfg.owner, repo: cfg.repo, existing };
      } catch (err) {
        cfg = previous && previous.enabled ? previous : null;
        throw err;
      }
    }

    async function disconnect() {
      clearInterval(pollTimer);
      clearTimeout(pushTimer);
      cfg = null;
      knownCanon.clear();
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
        cfg.files = cfg.files || {};
        if (cfg.remoteSha && !cfg.files['board.json']) cfg.files['board.json'] = { sha: cfg.remoteSha }; // from v2.1
        Object.values(cfg.files).forEach((m) => (m.etag = null));
        start();
      } else {
        setStatus('off');
      }
      document.addEventListener('visibilitychange', () => {
        if (!cfg || !cfg.enabled) return;
        if (document.visibilityState === 'visible') syncNow();
        else if (pushTimer) syncNow();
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
      _merge: mergeBoards,
      _mergeIndex: mergeIndex,
      repoGetText: (p) => repoGetText(p),
      repoPutText: (p, t, m) => repoPutText(p, t, m),
      repoEditJson: (p, f, m) => repoEditJson(p, f, m),
      _apply: (m) => applyShared(m),
    };
  })();

  // ==================== TEXT: markdown-lite rendering & editor helpers ====================
  /** Plain text of a note body with formatting marks removed (for glance snippets, titles, search). */
  function stripMarkdown(text) {
    return String(text || '')
      .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1')
      .replace(/\*\*([^*\n]+)\*\*/g, '$1')
      .replace(/\*([^*\s](?:[^*\n]*[^*\s])?)\*/g, '$1')
      .replace(/^[ \t]*(?:[•\-*]|\d+[.)])[ \t]+/gm, '')
      .replace(/^#+\s+/gm, '');
  }

  /** First ~5 words of the note (max 36 characters) — used as the title until you type one. */
  function deriveTitle(body) {
    const line = stripMarkdown(body).split('\n').map((l) => l.trim()).find(Boolean) || '';
    if (!line) return '';
    let t = line.split(/\s+/).slice(0, 5).join(' ');
    if (t.length > 36) t = t.slice(0, 35).trimEnd() + '…';
    return t;
  }

  /** **bold**, *italic*, [links](https://…) and bare URLs → DOM nodes. Never uses innerHTML. */
  function appendRichText(parent, text) {
    const re = /\*\*([^*\n]+)\*\*|\*([^*\s](?:[^*\n]*[^*\s])?)\*|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>()]+)/g;
    let last = 0;
    let m;
    while ((m = re.exec(text))) {
      if (m.index > last) parent.appendChild(document.createTextNode(text.slice(last, m.index)));
      if (m[1] != null) parent.appendChild(el('strong', 'font-extrabold', m[1]));
      else if (m[2] != null) parent.appendChild(el('em', 'italic', m[2]));
      else {
        const a = el('a', 'underline font-semibold text-indigo-700 dark:text-indigo-300 break-all', m[3] != null ? m[3] : m[5]);
        a.href = m[4] != null ? m[4] : m[5];
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        ['click', 'dblclick', 'pointerdown'].forEach((t) => a.addEventListener(t, (e) => e.stopPropagation()));
        parent.appendChild(a);
      }
      last = re.lastIndex;
    }
    if (last < text.length) parent.appendChild(document.createTextNode(text.slice(last)));
  }

  /** Replace a range of the textarea while keeping the browser's own Undo history when possible. */
  function replaceRange(ta, start, end, text, selStart, selEnd) {
    ta.focus();
    ta.setSelectionRange(start, end);
    let ok = false;
    try {
      ok = document.execCommand('insertText', false, text);
    } catch (_) {}
    if (!ok || ta.value.slice(start, start + text.length) !== text) {
      ta.setRangeText(text, start, end, 'end');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    }
    if (selStart != null) ta.setSelectionRange(selStart, selEnd != null ? selEnd : selStart);
  }

  function wrapSelection(ta, mark) {
    const s = ta.selectionStart;
    const e = ta.selectionEnd;
    const v = ta.value;
    const m = mark.length;
    const sel = v.slice(s, e);
    if (v.slice(s - m, s) === mark && v.slice(e, e + m) === mark) return replaceRange(ta, s - m, e + m, sel, s - m, e - m);
    if (sel.length >= 2 * m && sel.startsWith(mark) && sel.endsWith(mark)) return replaceRange(ta, s, e, sel.slice(m, -m), s, e - 2 * m);
    replaceRange(ta, s, e, mark + sel + mark, s + m, e + m);
  }

  function lineBlock(ta) {
    const v = ta.value;
    const s = ta.selectionStart;
    let e = ta.selectionEnd;
    if (e > s && v[e - 1] === '\n') e -= 1;
    const start = v.lastIndexOf('\n', s - 1) + 1;
    let end = v.indexOf('\n', e);
    if (end === -1) end = v.length;
    return { start, end, lines: v.slice(start, end).split('\n'), s, e: ta.selectionEnd };
  }

  function indentSelection(ta, outdent) {
    const { start, end, lines, s, e } = lineBlock(ta);
    if (!outdent && s === e) return replaceRange(ta, s, e, '  ', s + 2);
    let first = 0;
    let total = 0;
    const out = lines.map((ln, i) => {
      if (outdent) {
        const rm = ln.startsWith('  ') ? 2 : /^[ \t]/.test(ln) ? 1 : 0;
        if (i === 0) first = -rm;
        total -= rm;
        return ln.slice(rm);
      }
      if (i === 0) first = 2;
      total += 2;
      return '  ' + ln;
    });
    replaceRange(ta, start, end, out.join('\n'), Math.max(start, s + first), Math.max(start, e + total));
  }

  function toggleList(ta) {
    const { start, end, lines } = lineBlock(ta);
    const bullet = /^(\s*)(?:[•\-*])\s+/;
    const allBulleted = lines.filter((l) => l.trim()).every((l) => bullet.test(l));
    const out = lines.map((l) => {
      if (!l.trim()) return l;
      if (allBulleted) return l.replace(bullet, '$1');
      return l.replace(/^(\s*)/, '$1• ');
    });
    const text = out.join('\n');
    replaceRange(ta, start, end, text, start + text.length);
  }

  /** Enter on a bulleted / numbered line continues the list; Enter on an empty bullet ends it. */
  function continueList(ta) {
    const v = ta.value;
    const s = ta.selectionStart;
    if (s !== ta.selectionEnd) return false;
    const ls = v.lastIndexOf('\n', s - 1) + 1;
    const m = v.slice(ls, s).match(/^(\s*)([•\-*]|\d+[.)])\s+(.*)$/);
    if (!m) return false;
    let le = v.indexOf('\n', s);
    if (le === -1) le = v.length;
    if (!m[3].trim() && !v.slice(s, le).trim()) {
      replaceRange(ta, ls, le, m[1], ls + m[1].length);
      return true;
    }
    let bullet = m[2];
    if (/^\d/.test(bullet)) bullet = parseInt(bullet, 10) + 1 + bullet.slice(-1);
    const ins = '\n' + m[1] + bullet + ' ';
    replaceRange(ta, s, s, ins, s + ins.length);
    return true;
  }

  function editorKeydown(e) {
    const ta = e.target;
    const mod = e.metaKey || e.ctrlKey;
    if (e.key === 'Tab' && !mod && !e.altKey) {
      e.preventDefault();
      indentSelection(ta, e.shiftKey);
    } else if (mod && !e.shiftKey && (e.key === 'b' || e.key === 'B')) {
      e.preventDefault();
      wrapSelection(ta, '**');
    } else if (mod && !e.shiftKey && (e.key === 'i' || e.key === 'I')) {
      e.preventDefault();
      wrapSelection(ta, '*');
    } else if (e.key === 'Enter' && !e.shiftKey && !mod && !e.isComposing) {
      if (continueList(ta)) e.preventDefault();
    }
  }

  // ==================== BOARDS (several boards, one open per device) ====================
  const SHARED_KEYS = ['columns', 'bgItems', 'columnsUpdatedAt', 'notes', 'deletedNotes', 'deletedAtts', 'links', 'deletedLinks', 'trash', 'trashPurged'];
  const boardKey = (id) => (id === 'default' ? 'board' : `board:${id}`);
  let boardsIndex = null;
  let boardEpoch = 0;

  /** Sidebar order: boards you arranged by hand first (by their order), then the rest oldest-first. */
  function sortBoards(boards) {
    const has = (b) => Number.isFinite(b.order);
    return boards.sort((a, b) => (has(a) && has(b) ? a.order - b.order : has(a) ? -1 : has(b) ? 1 : 0) || a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
  }
  /** One spelling for a board entry, so devices never disagree about the same data. */
  function cleanBoardEntry(b) {
    const e = { id: String(b.id), name: String(b.name || 'Untitled board'), createdAt: Number(b.createdAt) || 1, nameUpdatedAt: Number(b.nameUpdatedAt) || 0 };
    if (Number.isFinite(Number(b.order)) && b.order !== null && b.order !== '') {
      e.order = Number(b.order);
      e.orderUpdatedAt = Number(b.orderUpdatedAt) || 0;
    }
    return e;
  }
  function normalizeIndex(ix) {
    const boards = (ix && Array.isArray(ix.boards) ? ix.boards : [])
      .filter((b) => b && b.id)
      .map(cleanBoardEntry);
    if (!boards.length) boards.push({ id: 'default', name: 'Main Board', createdAt: 1, nameUpdatedAt: 0 });
    sortBoards(boards);
    const activeId = ix && boards.some((b) => b.id === ix.activeId) ? ix.activeId : boards[0].id;
    return { activeId, boards, deletedBoards: timesMap(ix && ix.deletedBoards) };
  }

  async function loadIndex() {
    let ix = null;
    try {
      ix = await DB.get('kv', 'boards_index');
    } catch (_) {}
    boardsIndex = normalizeIndex(ix);
  }
  /** Save the board list, folding in boards another tab or the Chrome bubble added meanwhile. */
  const saveIndex = async () => {
    const before = boardsIndex.boards.length;
    try {
      await DB.update('kv', 'boards_index', (cur) => {
        if (cur && Array.isArray(cur.boards)) {
          const m = Sync._mergeIndex(boardsIndex, normalizeIndex(cur));
          boardsIndex.boards = m.boards;
          boardsIndex.deletedBoards = m.deletedBoards;
        }
        return boardsIndex;
      });
    } catch (err) {
      console.warn('Could not save board list', err);
    }
    if (boardsIndex.boards.length !== before) renderBoardSelector();
  };
  const boardName = (id) => (boardsIndex.boards.find((b) => b.id === id) || {}).name || 'board';
  const activeBoard = () => boardsIndex.boards.find((b) => b.id === boardsIndex.activeId) || boardsIndex.boards[0];

  function blankBoardState({ placeholder = false, layout = null } = {}) {
    const base = getDefaultState();
    const lay = layout || { columns: base.columns, bgItems: [] };
    const s = normalizeState({ columns: lay.columns || [], bgItems: lay.bgItems || [], notes: [], theme: state ? state.theme : base.theme, view: { zoom: 1 } });
    s.columnsUpdatedAt = placeholder ? 0 : Date.now();
    s.pristine = false;
    return s;
  }

  async function loadBoardState(id) {
    const raw = await DB.get('kv', boardKey(id)).catch(() => null);
    return raw && Array.isArray(raw.notes) ? normalizeState(raw) : blankBoardState({ placeholder: true });
  }

  function renderBoardSelector() {
    renderSidebar();
    document.title = boardsIndex.boards.length > 1 ? `${activeBoard().name} · StickyBoard` : 'StickyBoard Studio';
  }

  /** Board list merged from another device. */
  function applyIndex(merged) {
    const before = JSON.stringify(indexSharedLocal(boardsIndex));
    boardsIndex.boards = merged.boards;
    boardsIndex.deletedBoards = merged.deletedBoards;
    if (JSON.stringify(indexSharedLocal(boardsIndex)) === before) return;
    saveIndex();
    renderBoardSelector();
    if (!boardsIndex.boards.some((b) => b.id === boardsIndex.activeId)) {
      const gone = boardsIndex.activeId;
      boardsIndex.activeId = boardsIndex.boards[0].id;
      boardEpoch++;
      setTimeout(async () => {
        state = await loadBoardStateKeepingPrefs(boardsIndex.activeId);
        renderAll(true);
        showToast('That board was deleted on another device');
        DB.del('kv', boardKey(gone)).catch(() => {});
      }, 0);
    }
  }
  const indexSharedLocal = (ix) => ({ boards: ix.boards, deletedBoards: ix.deletedBoards });

  async function loadBoardStateKeepingPrefs(id) {
    const next = await loadBoardState(id);
    if (state) next.theme = state.theme;
    return next;
  }

  async function switchBoard(id) {
    if (!id || id === boardsIndex.activeId || !boardsIndex.boards.some((b) => b.id === id)) return renderBoardSelector();
    if (activeModalNoteId) closeNoteModal();
    closeNoteMenu();
    cancelConnect();
    await persistNow();
    const next = await loadBoardStateKeepingPrefs(id);
    boardEpoch++;
    boardsIndex.activeId = id;
    await saveIndex();
    state = next;
    renderAll();
    requestAnimationFrame(() => {
      els.scroller.scrollLeft = state.view.scrollX;
      els.scroller.scrollTop = state.view.scrollY;
    });
    refreshTrashModal();
    Sync.syncNow();
  }

  async function renameBoard() {
    const b = activeBoard();
    const name = await promptDialog({ title: 'Rename board', message: '', value: b.name, okLabel: 'Rename' });
    if (name == null || !name.trim() || name.trim() === b.name) return;
    b.name = name.trim();
    b.nameUpdatedAt = Date.now();
    await saveIndex();
    renderBoardSelector();
    Sync.requestSync();
  }

  async function deleteBoard() {
    if (boardsIndex.boards.length <= 1) {
      showToast('This is your only board — use Clear Board instead');
      return;
    }
    const b = activeBoard();
    const ok = await confirmDialog({
      title: `Delete “${b.name}”?`,
      message: `Deletes this board, its ${state.notes.length} note(s), its Trash and its files on every synced device. Download Markdown first if you might want them.`,
      okLabel: 'Delete Board',
    });
    if (!ok) return;
    const doomed = [...state.notes, ...(state.trash || []).map((t) => t.note)].flatMap((n) => n.attachments);
    purgeFilesNow(doomed);
    Sync.queueRemoteDelete(b.id === 'default' ? 'board.json' : `boards/${b.id}.json`);
    boardsIndex.deletedBoards[b.id] = Date.now();
    boardsIndex.boards = boardsIndex.boards.filter((x) => x.id !== b.id);
    const nextId = boardsIndex.boards[0].id;
    clearTimeout(saveTimer);
    saveTimer = null;
    await DB.del('kv', boardKey(b.id)).catch(() => {});
    boardEpoch++;
    boardsIndex.activeId = nextId;
    await saveIndex();
    state = await loadBoardStateKeepingPrefs(nextId);
    renderAll(true);
    Sync.syncNow();
    showToast(`Deleted “${b.name}”`);
  }

  // ==================== STRINGS (connect two notes) ====================
  const SVGNS = 'http://www.w3.org/2000/svg';
  let linksRaf = 0;
  let dragPreview = null;
  let connectFrom = null;
  let swallowClick = false;

  function ensureLinksLayer() {
    if (els.linksSvg) return;
    const svg = document.createElementNS(SVGNS, 'svg');
    svg.setAttribute('class', 'links-layer');
    svg.id = 'linksLayer';
    const defs = document.createElementNS(SVGNS, 'defs');
    const marker = document.createElementNS(SVGNS, 'marker');
    Object.entries({ id: 'sbArrow', viewBox: '0 0 10 10', refX: '8', refY: '5', markerWidth: '6', markerHeight: '6', orient: 'auto' }).forEach(([k, v]) => marker.setAttribute(k, v));
    const tip = document.createElementNS(SVGNS, 'path');
    tip.setAttribute('d', 'M0,0 L10,5 L0,10 z');
    tip.setAttribute('class', 'link-arrow');
    marker.appendChild(tip);
    defs.appendChild(marker);
    const g = document.createElementNS(SVGNS, 'g');
    svg.append(defs, g);
    svg.addEventListener('click', (e) => {
      const grp = e.target.closest && e.target.closest('[data-link-id]');
      if (grp) {
        e.stopPropagation();
        showLinkPopover(grp.getAttribute('data-link-id'), e.clientX, e.clientY);
      }
    });
    els.linksSvg = svg;
    els.linksG = g;
  }

  const linksOf = (id) => (state.links || []).filter((l) => l.from === id || l.to === id);

  function boxOf(id) {
    const n = findNote(id);
    const c = cardEls.get(id);
    if (!n || !c) return null;
    const p = dragPreview && dragPreview.id === id ? dragPreview : n;
    return { x: p.x, y: p.y, w: c.offsetWidth, h: c.offsetHeight };
  }

  function edgePoint(r, tx, ty) {
    const cx = r.x + r.w / 2;
    const cy = r.y + r.h / 2;
    const dx = tx - cx;
    const dy = ty - cy;
    if (!dx && !dy) return { x: cx, y: cy };
    const s = Math.min(r.w / 2 / Math.abs(dx || 1e-9), r.h / 2 / Math.abs(dy || 1e-9));
    return { x: cx + dx * s, y: cy + dy * s };
  }

  /** Pictures placed along a string (a chain, a garland…), turned to follow the curve. */
  function stringSprites(g, s, q, e, ts) {
    const P = (t) => [(1 - t) * (1 - t) * s.x + 2 * (1 - t) * t * q.x + t * t * e.x, (1 - t) * (1 - t) * s.y + 2 * (1 - t) * t * q.y + t * t * e.y];
    const pts = [];
    let len = 0;
    let prev = P(0);
    for (let i = 0; i <= 80; i++) {
      const p = P(i / 80);
      len += Math.hypot(p[0] - prev[0], p[1] - prev[1]);
      pts.push({ x: p[0], y: p[1], l: len });
      prev = p;
    }
    const size = ts.size || 18;
    let k = 0;
    for (let at = (ts.spacing || 16) / 2, j = 1; at < len && k < 400; at += ts.spacing || 16, k++) {
      while (j < pts.length - 1 && pts[j].l < at) j++;
      const a = pts[j - 1];
      const b = pts[j];
      const f = b.l > a.l ? (at - a.l) / (b.l - a.l) : 0;
      const x = a.x + (b.x - a.x) * f;
      const y = a.y + (b.y - a.y) * f;
      const ang = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI + (ts.alternate && k % 2 ? 90 : 0);
      const img = document.createElementNS(SVGNS, 'image');
      img.setAttribute('href', ts.spriteUrl);
      img.setAttributeNS('http://www.w3.org/1999/xlink', 'href', ts.spriteUrl);
      Object.entries({ x: -size / 2, y: -size / 2, width: size, height: size, class: 'link-sprite', transform: `translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${ang.toFixed(1)})` }).forEach(([key, val]) => img.setAttribute(key, val));
      g.appendChild(img);
    }
  }

  function renderLinks() {
    linksRaf = 0;
    if (!els.linksG) return;
    const ts = themeStrings();
    const frag = document.createDocumentFragment();
    for (const l of state.links || []) {
      const A = boxOf(l.from);
      const B = boxOf(l.to);
      if (!A || !B) continue;
      const s = edgePoint(A, B.x + B.w / 2, B.y + B.h / 2);
      const e = edgePoint(B, A.x + A.w / 2, A.y + A.h / 2);
      const dist = Math.hypot(e.x - s.x, e.y - s.y);
      if (dist < 6) continue;
      const qx = (s.x + e.x) / 2;
      const qy = (s.y + e.y) / 2 + Math.min(70, dist * 0.18); // a little sag, like real string
      const d = `M${s.x.toFixed(1)},${s.y.toFixed(1)} Q${qx.toFixed(1)},${qy.toFixed(1)} ${e.x.toFixed(1)},${e.y.toFixed(1)}`;
      const g = document.createElementNS(SVGNS, 'g');
      g.setAttribute('class', 'link-g');
      g.setAttribute('data-link-id', l.id);
      const hit = document.createElementNS(SVGNS, 'path');
      hit.setAttribute('d', d);
      hit.setAttribute('class', 'link-hit');
      const path = (cls) => {
        const p = document.createElementNS(SVGNS, 'path');
        p.setAttribute('d', d);
        p.setAttribute('class', cls);
        return p;
      };
      g.appendChild(hit);
      // the theme decides what a string looks like: line, dashed, glowing tube, airmail stripe, or pictures
      if (ts.style === 'glow') g.append(path('link-glow link-glow-wide'), path('link-glow'));
      if (ts.style === 'airmail') g.appendChild(path('link-base'));
      const line = path(`link-line${ts.style === 'dashed' || ts.style === 'airmail' ? ' link-dash' : ''}${ts.style === 'sprite' ? ' link-faint' : ''}${ts.style === 'glow' ? ' link-core' : ''}`);
      if (ts.arrow !== false && ts.style !== 'airmail' && ts.style !== 'sprite') line.setAttribute('marker-end', 'url(#sbArrow)');
      g.appendChild(line);
      if (ts.style === 'airmail') g.appendChild(path('link-line link-dash link-alt'));
      if (ts.style === 'sprite' && ts.spriteUrl) stringSprites(g, s, { x: qx, y: qy }, e, ts);
      const pin = document.createElementNS(SVGNS, 'circle');
      pin.setAttribute('cx', s.x.toFixed(1));
      pin.setAttribute('cy', s.y.toFixed(1));
      pin.setAttribute('r', '4.5');
      pin.setAttribute('class', 'link-pin');
      g.appendChild(pin);
      frag.appendChild(g);
    }
    els.linksG.replaceChildren(frag);
  }
  const scheduleLinks = () => {
    if (!linksRaf) linksRaf = requestAnimationFrame(renderLinks);
  };

  function startConnect(noteId) {
    connectFrom = noteId;
    document.body.classList.add('connecting');
    const c = cardEls.get(noteId);
    if (c) c.classList.add('connect-source');
    $('connectBanner').classList.remove('hidden');
  }
  function cancelConnect() {
    if (!connectFrom) return;
    const c = cardEls.get(connectFrom);
    if (c) c.classList.remove('connect-source');
    connectFrom = null;
    document.body.classList.remove('connecting');
    $('connectBanner').classList.add('hidden');
  }
  function finishConnect(targetId) {
    const from = connectFrom;
    if (targetId === from) {
      showToast('Pick a different note to connect to');
      return;
    }
    cancelConnect();
    if ((state.links || []).some((l) => (l.from === from && l.to === targetId) || (l.from === targetId && l.to === from))) {
      showToast('Those notes are already connected');
      return;
    }
    const link = { id: uid('link'), from, to: targetId, createdAt: Date.now(), revivedAt: 0 };
    state.links.push(link);
    changed();
    scheduleLinks();
    showToast('🧵 Notes connected', { label: 'Undo', onClick: () => removeLink(link.id, { quiet: true }) });
  }

  function removeLinks(ids, { quiet = false } = {}) {
    const now = Date.now();
    const removed = state.links.filter((l) => ids.includes(l.id));
    if (!removed.length) return;
    state.links = state.links.filter((l) => !ids.includes(l.id));
    removed.forEach((l) => (state.deletedLinks[l.id] = now));
    changed();
    scheduleLinks();
    if (quiet) return;
    showToast(removed.length === 1 ? '✂️ String cut' : `✂️ Cut ${removed.length} strings`, {
      label: 'Undo',
      onClick: () => {
        removed.forEach((l) => {
          delete state.deletedLinks[l.id];
          l.revivedAt = Date.now() + 1;
          state.links.push(l);
        });
        changed();
        scheduleLinks();
      },
    });
  }
  const removeLink = (id, opts) => removeLinks([id], opts);

  let popLinkId = null;
  function showLinkPopover(linkId, x, y) {
    popLinkId = linkId;
    const p = $('linkPopover');
    p.classList.remove('hidden');
    p.style.left = `${clamp(x - 60, 8, innerWidth - 130)}px`;
    p.style.top = `${clamp(y - 52, 8, innerHeight - 50)}px`;
  }
  function hideLinkPopover() {
    popLinkId = null;
    $('linkPopover').classList.add('hidden');
  }

  // ==================== NOTE MENU (edit · stickers · strings · trash) ====================
  const STICKERS = ['👀', '🔥', '✅', '👍', '👎'];
  const MAX_STICKERS = 6;
  let menuNoteId = null;

  function openNoteMenu(noteId, anchor) {
    const note = findNote(noteId);
    if (!note) return;
    menuNoteId = noteId;
    const m = $('noteMenu');
    const item = (label, fn, cls = '') => {
      const b = el('button', `w-full text-left px-3 py-2 rounded-xl text-sm font-semibold hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer ${cls}`, label);
      b.type = 'button';
      b.addEventListener('click', fn);
      return b;
    };
    // One tap reactions (plus any older stickers on this note, so they can be removed)
    const reactRow = el('div', 'flex items-center gap-1 p-1');
    const renderReactions = () => {
      const n = findNote(noteId);
      if (!n) return;
      const extra = n.stickers.filter((x) => !STICKERS.includes(x));
      reactRow.replaceChildren(
        ...[...STICKERS, ...extra].map((s) => {
          const on = n.stickers.includes(s);
          const b = el('button', `react-btn flex-1 h-11 rounded-xl text-2xl leading-none cursor-pointer transition active:scale-90 ${on ? 'bg-indigo-100 dark:bg-indigo-900/70 ring-2 ring-indigo-500' : 'hover:bg-slate-100 dark:hover:bg-slate-700'}`, s);
          b.type = 'button';
          b.title = on ? 'Remove' : 'Add to note';
          b.setAttribute('aria-pressed', String(on));
          b.addEventListener('click', () => {
            toggleSticker(noteId, s);
            renderReactions();
          });
          return b;
        })
      );
    };
    renderReactions();
    const strings = linksOf(noteId).length;
    m.replaceChildren(
      reactRow,
      el('div', 'my-1 border-t border-slate-200 dark:border-slate-700'),
      item('📝  Open note', () => {
        closeNoteMenu();
        openNoteModal(noteId);
      }),
      item('🧵  Connect to another note', () => {
        closeNoteMenu();
        startConnect(noteId);
      }),
      ...(strings
        ? [
            item(`✂️  Cut string${strings === 1 ? '' : 's'} (${strings})`, () => {
              closeNoteMenu();
              removeLinks(linksOf(noteId).map((l) => l.id));
            }),
          ]
        : []),
      item(
        '🗑  Move to Trash',
        () => {
          closeNoteMenu();
          trashNote(noteId);
        },
        'text-rose-600 dark:text-rose-400'
      )
    );
    m.classList.remove('hidden');
    const r = anchor.getBoundingClientRect();
    const w = m.offsetWidth;
    const h = m.offsetHeight;
    m.style.left = `${clamp(r.right - w, 8, innerWidth - w - 8)}px`;
    m.style.top = `${r.bottom + 6 + h > innerHeight - 8 ? Math.max(8, r.top - h - 6) : r.bottom + 6}px`;
  }
  function closeNoteMenu() {
    menuNoteId = null;
    const m = $('noteMenu');
    if (m) m.classList.add('hidden');
  }

  function toggleSticker(noteId, s) {
    const n = findNote(noteId);
    if (!n) return;
    if (n.stickers.includes(s)) n.stickers = n.stickers.filter((x) => x !== s);
    else if (n.stickers.length >= MAX_STICKERS) return showToast(`Up to ${MAX_STICKERS} stickers per note`);
    else n.stickers = [...n.stickers, s];
    touch(n, 'stickers');
    changed();
    refreshCard(noteId);
  }

  // ==================== TIDY A COLUMN ====================
  function tidyColumn(index) {
    const col = state.columns[index];
    if (!col) return;
    const x0 = col.x;
    const x1 = col.x + col.w;
    const inLane = state.notes.filter((n) => {
      const c = cardEls.get(n.id);
      if (!c) return false;
      const cx = n.x + c.offsetWidth / 2;
      return cx >= x0 && cx < x1;
    });
    if (!inLane.length) return showToast('No notes in this column');
    const rank = { urgent: 0, soon: 1, normal: 2, info: 3 };
    inLane.sort((a, b) => (b.unreviewed ? 1 : 0) - (a.unreviewed ? 1 : 0) || rank[a.urgency] - rank[b.urgency] || a.y - b.y);
    const before = inLane.map((n) => ({ id: n.id, x: n.x, y: n.y }));
    let y = Math.max(16, col.y + COL_HEAD_H + 24);
    inLane.forEach((n) => {
      const h = cardEls.get(n.id).offsetHeight;
      n.x = columnX(index);
      n.y = y;
      touch(n, 'pos');
      y += h + 14;
    });
    renderNotes();
    changed();
    showToast(`Tidied ${inLane.length} note${inLane.length === 1 ? '' : 's'}`, {
      label: 'Undo',
      onClick: () => {
        before.forEach((p) => {
          const n = findNote(p.id);
          if (n) {
            n.x = p.x;
            n.y = p.y;
            touch(n, 'pos');
          }
        });
        renderNotes();
        changed();
      },
    });
  }

  // ==================== TRASH (30-day recycle bin) ====================
  const TRASH_DAYS = 30;

  function trashNote(noteId, { quiet = false } = {}) {
    const idx = state.notes.findIndex((n) => n.id === noteId);
    if (idx < 0) return;
    if (activeModalNoteId === noteId) {
      activeModalNoteId = null;
      els.noteModal.classList.add('hidden');
      revokeModalUrls();
    }
    const [note] = state.notes.splice(idx, 1);
    const now = Date.now();
    const strings = linksOf(noteId);
    state.links = state.links.filter((l) => !strings.includes(l));
    state.deletedNotes[noteId] = now;
    state.trash = (state.trash || []).filter((t) => t.note.id !== noteId);
    state.trash.push({ deletedAt: now, note, links: strings });
    refreshCard(noteId);
    changed();
    scheduleLinks();
    updateTrashUI();
    if (!quiet) {
      showToast(`🗑 Moved “${toTwentyCharSnippet(note.title || 'note')}” to Trash`, { label: 'Undo', onClick: () => restoreFromTrash(noteId, { quiet: true }) });
    }
  }

  function restoreFromTrash(noteId, { quiet = false } = {}) {
    const t = (state.trash || []).find((x) => x.note.id === noteId);
    if (!t) return;
    state.trash = state.trash.filter((x) => x !== t);
    const now = Date.now();
    const note = t.note;
    note.revivedAt = now + 1;
    delete state.deletedNotes[noteId];
    if (!findNote(noteId)) {
      note.zIndex = ++state.maxZ;
      state.notes.push(note);
    }
    (t.links || []).forEach((l) => {
      if (findNote(l.from) && findNote(l.to) && !state.links.some((x) => x.id === l.id)) {
        delete state.deletedLinks[l.id];
        l.revivedAt = now + 1;
        state.links.push(l);
      }
    });
    changed();
    refreshCard(noteId);
    scheduleLinks();
    updateCanvasSize();
    updateTrashUI();
    if (!quiet) showToast(`↩️ Restored “${toTwentyCharSnippet(note.title || 'note')}”`);
  }

  function deleteForever(noteIds) {
    const now = Date.now();
    const gone = (state.trash || []).filter((t) => noteIds.includes(t.note.id));
    gone.forEach((t) => {
      state.trashPurged[t.note.id] = now;
      purgeFilesNow(t.note.attachments);
    });
    state.trash = state.trash.filter((t) => !noteIds.includes(t.note.id));
    changed();
    updateTrashUI();
  }

  /** Permanently remove anything that has sat in Trash for 30 days (any board object). */
  function purgeExpiredTrash(obj) {
    const cutoff = Date.now() - TRASH_DAYS * 864e5;
    const old = (obj.trash || []).filter((t) => t.deletedAt < cutoff);
    if (!old.length) return false;
    obj.trashPurged = obj.trashPurged || {};
    old.forEach((t) => {
      obj.trashPurged[t.note.id] = Date.now();
      purgeFilesNow(t.note.attachments);
    });
    obj.trash = obj.trash.filter((t) => t.deletedAt >= cutoff);
    if (obj === state) {
      saveState();
      updateTrashUI();
    }
    return true;
  }

  function trashHover(x, y) {
    const can = els.trashCan;
    if (x == null) {
      can.classList.remove('trash-hot');
      return false;
    }
    const r = can.getBoundingClientRect();
    const hot = x >= r.left - 18 && x <= r.right + 18 && y >= r.top - 18 && y <= r.bottom + 18;
    can.classList.toggle('trash-hot', hot);
    return hot;
  }

  function updateTrashUI() {
    const n = (state.trash || []).length;
    const badge = $('trashCount');
    if (badge) {
      badge.textContent = n > 99 ? '99+' : String(n);
      badge.classList.toggle('hidden', !n);
    }
    refreshTrashModal();
  }

  function refreshTrashModal() {
    const modal = $('trashModal');
    if (!modal || modal.classList.contains('hidden')) return;
    const list = $('trashList');
    const items = [...(state.trash || [])].sort((a, b) => b.deletedAt - a.deletedAt);
    $('emptyTrashBtn').disabled = !items.length;
    if (!items.length) {
      list.replaceChildren(el('div', 'text-center py-8 text-sm text-slate-400', 'Trash is empty. Drag a note onto the 🗑 can to throw it away.'));
      return;
    }
    list.replaceChildren(
      ...items.map((t) => {
        const daysLeft = Math.max(0, Math.ceil((t.deletedAt + TRASH_DAYS * 864e5 - Date.now()) / 864e5));
        const u = URGENCY_CONFIG[t.note.urgency] || URGENCY_CONFIG.normal;
        const row = el('div', 'flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700');
        const meta = el('div', 'min-w-0');
        meta.append(
          el('div', 'text-sm font-bold truncate', `${u.emoji} ${t.note.title || 'Untitled Note'}`),
          el('div', 'text-[11px] text-slate-500 dark:text-slate-400', `Trashed ${new Date(t.deletedAt).toLocaleDateString([], { month: 'short', day: 'numeric' })} · gone for good in ${daysLeft} day${daysLeft === 1 ? '' : 's'}${t.note.attachments.length ? ` · ${t.note.attachments.length} file(s)` : ''}`)
        );
        const acts = el('div', 'flex items-center gap-1.5 shrink-0');
        const restore = el('button', 'px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-bold cursor-pointer', 'Restore');
        restore.type = 'button';
        restore.addEventListener('click', () => restoreFromTrash(t.note.id));
        const kill = el('button', 'px-2.5 py-1 rounded-lg bg-slate-200 hover:bg-rose-100 dark:bg-slate-700 dark:hover:bg-rose-950 text-rose-600 dark:text-rose-400 text-[11px] font-bold cursor-pointer', 'Delete');
        kill.type = 'button';
        kill.title = 'Delete forever';
        kill.addEventListener('click', async () => {
          if (await confirmDialog({ title: 'Delete forever?', message: `“${t.note.title || 'Untitled Note'}” and its files will be gone from every device and your repo.`, okLabel: 'Delete Forever' })) deleteForever([t.note.id]);
        });
        acts.append(restore, kill);
        row.append(meta, acts);
        return row;
      })
    );
  }

  function openTrashModal() {
    els.boardMenuDropdown.classList.add('hidden');
    $('trashModal').classList.remove('hidden');
    refreshTrashModal();
  }

  // ==================== QUICK CAPTURE INBOX (Chrome toolbar bubble) ====================
  /** Boards or bookmarks added by the Chrome bubble while this tab was open. */
  async function refreshFromStorage() {
    const raw = await DB.get('kv', 'boards_index').catch(() => null);
    if (raw) applyIndex(Sync._mergeIndex(boardsIndex, normalizeIndex(raw)));
    if (bookmarks) await bookmarksFromStorage();
  }

  async function ingestQuickNotes() {
    await refreshFromStorage();
    let taken = [];
    try {
      await DB.update('kv', 'quick_queue', (q) => {
        taken = Array.isArray(q) ? q : [];
        return [];
      });
    } catch (_) {
      return;
    }
    if (!taken.length) return;
    History.pause();
    try {
      await placeQuickNotes(taken);
    } finally {
      History.resume();
    }
  }
  async function placeQuickNotes(taken) {
    let here = 0;
    const others = new Map();
    for (const item of taken) {
      if (!item || !item.note) continue;
      const bid = boardsIndex.boards.some((b) => b.id === item.boardId) ? item.boardId : boardsIndex.activeId;
      const note = normalizeState({ notes: [item.note] }).notes[0];
      if (bid === boardsIndex.activeId) {
        if (!findNote(note.id) && !(state.trash || []).some((t) => t.note.id === note.id)) {
          state.maxZ += 1;
          note.zIndex = state.maxZ;
          state.notes.push(note);
          here++;
        }
      } else {
        if (!others.has(bid)) others.set(bid, []);
        others.get(bid).push(note);
      }
    }
    for (const [bid, notes] of others) {
      const obj = await loadBoardState(bid);
      notes.forEach((n) => !obj.notes.some((x) => x.id === n.id) && obj.notes.push(n));
      await DB.put('kv', boardKey(bid), obj);
    }
    if (here) {
      changed();
      renderNotes();
      showToast(`📥 ${here} quick note${here === 1 ? '' : 's'} added to your Inbox`);
    } else {
      Sync.requestSync();
    }
  }

  function updateBadge() {
    if (!IS_EXTENSION || typeof chrome === 'undefined' || !chrome.action) return;
    const n = state.notes.filter((x) => x.unreviewed).length;
    try {
      chrome.action.setBadgeText({ text: n ? String(n) : '' });
      chrome.action.setBadgeBackgroundColor({ color: '#f97316' });
    } catch (_) {}
  }

  // ==================== MARKDOWN, ZIP & SAFETY COPIES ====================
  const fileSafe = (s) => String(s || 'untitled').replace(/[\\/:*?"<>|#%]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 60) || 'untitled';
  const stamp = (t = Date.now()) => {
    const d = new Date(t);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
  };

  function boardToMarkdown(board, name, { filePaths = null } = {}) {
    const out = [`# ${name}`, '', `_StickyBoard export · ${new Date().toLocaleString()} · ${board.notes.length} note${board.notes.length === 1 ? '' : 's'}_`, ''];
    const titleOf = (id) => (board.notes.find((n) => n.id === id) || {}).title || 'Untitled Note';
    const cols = normalizeColumns(board.columns || []);
    const lane = (n) => cols.findIndex((c) => n.x + 120 >= c.x && n.x + 120 < c.x + c.w);
    const groups = board.columns.map((c, i) => ({ heading: `${c.symbol || ''} ${c.title || `Column ${i + 1}`}`.trim(), notes: [] }));
    const other = { heading: 'Other notes', notes: [] };
    board.notes.forEach((n) => (lane(n) >= 0 ? groups[lane(n)] : other).notes.push(n));
    const writeNote = (n) => {
      const u = URGENCY_CONFIG[n.urgency] || URGENCY_CONFIG.normal;
      out.push(`### ${u.emoji} ${n.title || 'Untitled Note'}${n.stickers && n.stickers.length ? '  ' + n.stickers.join(' ') : ''}`);
      out.push(`_${u.label.charAt(0)}${u.label.slice(1).toLowerCase()} · ${(NOTE_COLORS[n.color] || {}).name || n.color} · created ${new Date(n.createdAt).toLocaleDateString()}${n.due ? ` · 📅 due ${formatDueFull(n.due)}` : ''}_`, '');
      if (n.body.trim()) out.push(n.body.trim(), '');
      const marks = bookmarks ? (n.bookmarks || []).map((id) => bmGet(id)).filter(Boolean) : [];
      if (marks.length) {
        out.push('**Bookmarks:**');
        marks.forEach((m) => out.push(`- [${m.title.replace(/[[\]]/g, '')}](${m.url})`));
        out.push('');
      }
      if (n.attachments.length) {
        out.push('**Files:**');
        n.attachments.forEach((a) => {
          const p = filePaths && filePaths.get(a.id);
          out.push(p ? `- [${a.name}](${encodeURI(p)}) (${formatSize(a.size)})` : `- ${a.name} (${formatSize(a.size)})`);
        });
        out.push('');
      }
      const to = (board.links || []).filter((l) => l.from === n.id).map((l) => titleOf(l.to));
      const from = (board.links || []).filter((l) => l.to === n.id).map((l) => titleOf(l.from));
      if (to.length) out.push(`🧵 Points to: ${to.join(', ')}`);
      if (from.length) out.push(`🧵 Pointed to by: ${from.join(', ')}`);
      if (to.length || from.length) out.push('');
      out.push('---', '');
    };
    [...groups, other].forEach((g) => {
      if (!g.notes.length) return;
      out.push(`## ${g.heading}`, '');
      g.notes.sort((a, b) => a.y - b.y).forEach(writeNote);
    });
    if ((board.trash || []).length) {
      out.push(`## 🗑 Trash (${board.trash.length})`, '');
      board.trash.forEach((t) => writeNote(t.note));
    }
    return out.join('\n');
  }

  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  /** Minimal .zip writer (stored, no compression) — no library needed. entries: [{name, data: Uint8Array}] */
  function makeZip(entries) {
    const te = new TextEncoder();
    const parts = [];
    const central = [];
    let offset = 0;
    const d = new Date();
    const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    for (const e of entries) {
      const name = te.encode(e.name);
      const data = e.data;
      const crc = crc32(data);
      const lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true);
      lh.setUint16(4, 20, true);
      lh.setUint16(6, 0x0800, true);
      lh.setUint16(10, time, true);
      lh.setUint16(12, date, true);
      lh.setUint32(14, crc, true);
      lh.setUint32(18, data.length, true);
      lh.setUint32(22, data.length, true);
      lh.setUint16(26, name.length, true);
      parts.push(lh, name, data);
      const ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, true);
      ch.setUint16(4, 20, true);
      ch.setUint16(6, 20, true);
      ch.setUint16(8, 0x0800, true);
      ch.setUint16(12, time, true);
      ch.setUint16(14, date, true);
      ch.setUint32(16, crc, true);
      ch.setUint32(20, data.length, true);
      ch.setUint32(24, data.length, true);
      ch.setUint16(28, name.length, true);
      ch.setUint32(42, offset, true);
      central.push(ch, name);
      offset += 30 + name.length + data.length;
    }
    const size = central.reduce((s, p) => s + p.byteLength, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, entries.length, true);
    end.setUint16(10, entries.length, true);
    end.setUint32(12, size, true);
    end.setUint32(16, offset, true);
    return new Blob([...parts, ...central, end], { type: 'application/zip' });
  }

  function downloadBlob(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }

  /** Save a file: the share sheet on phones (Files, Drive, email…), a normal download elsewhere. */
  async function deliverFile(blob, name, title) {
    const file = typeof File === 'function' ? new File([blob], name, { type: blob.type }) : null;
    if (file && matchMedia('(hover: none)').matches && navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title });
        return true;
      } catch (err) {
        if (err && err.name === 'AbortError') return false;
      }
    }
    downloadBlob(blob, name);
    return true;
  }

  async function exportMarkdown() {
    flushSave();
    const name = activeBoard().name;
    const files = [];
    const paths = new Map();
    for (const n of state.notes) {
      for (const a of n.attachments) {
        if (!a.hasData) continue;
        const blob = await DB.get('files', a.id).catch(() => null);
        if (!blob) continue;
        const p = `files/${fileSafe(n.title)}-${a.id.slice(-5)}/${fileSafe(a.name)}`;
        paths.set(a.id, p);
        files.push({ name: p, data: new Uint8Array(await blob.arrayBuffer()) });
      }
    }
    const md = boardToMarkdown(state, name, { filePaths: paths });
    const base = `${fileSafe(name)} ${stamp()}`;
    const done = files.length
      ? await deliverFile(makeZip([{ name: `${fileSafe(name)}.md`, data: new TextEncoder().encode(md) }, ...files]), `${base} markdown.zip`, `${name} notes`)
      : await deliverFile(new Blob([md], { type: 'text/markdown' }), `${base}.md`, `${name} notes`);
    if (done) showToast(files.length ? `📝 Downloaded notes + ${files.length} file${files.length === 1 ? '' : 's'} (.zip)` : '📝 Downloaded your notes as Markdown');
  }

  async function collectRawBoards() {
    const out = [];
    for (const b of boardsIndex.boards) {
      const raw = state && b.id === boardsIndex.activeId ? JSON.parse(JSON.stringify(state)) : await DB.get('kv', boardKey(b.id)).catch(() => null);
      if (raw) out.push({ id: b.id, name: b.name, board: raw });
    }
    return out;
  }

  async function makeSafetyCopy({ reason, fromVersion = APP_VERSION, toVersion = APP_VERSION, rawBoards = null }) {
    const boards = rawBoards || (await collectRawBoards());
    const at = Date.now();
    const parts = boards.map((b) => boardToMarkdown(normalizeState(JSON.parse(JSON.stringify(b.board))), b.name));
    const count = boards.reduce((s, b) => s + ((b.board.notes || []).length || 0), 0);
    const label = reason === 'update' ? `before update to v${toVersion} (was v${fromVersion})` : 'made by hand';
    const markdown = `<!-- StickyBoard safety copy · ${new Date(at).toLocaleString()} · ${label} -->\n\n` + parts.join('\n\n');
    const snap = {
      id: uid('snap'),
      at,
      reason,
      fromVersion,
      toVersion,
      notes: count,
      fileBase: reason === 'update' ? `${stamp(at)}_v${fromVersion}-to-v${toVersion}` : `${stamp(at)}_manual`,
      markdown,
      json: JSON.stringify({ app: 'StickyBoard Studio', format: 'safety-copy', at, fromVersion, toVersion, boards }),
      uploaded: false,
    };
    await DB.update('kv', 'snapshots', (list) => [snap, ...(Array.isArray(list) ? list : [])].slice(0, 12));
    Sync.requestSync();
    return snap;
  }

  /** On the first run of a new version: keep a copy of the notes exactly as the old version left them. */
  let pendingSafetyNotice = null;
  async function checkVersionChange() {
    let meta = null;
    try {
      meta = await DB.get('kv', 'meta');
    } catch (_) {}
    const last = meta && meta.lastVersion;
    const hadBoard = !!(await DB.get('kv', 'board').catch(() => null));
    if ((last && last !== APP_VERSION) || (!last && hadBoard)) {
      const raw = await collectRawBoards();
      if (raw.some((b) => (b.board.notes || []).length)) {
        pendingSafetyNotice = await makeSafetyCopy({ reason: 'update', fromVersion: last || '2.1 or earlier', toVersion: APP_VERSION, rawBoards: raw });
      }
    }
    if (last !== APP_VERSION) await DB.put('kv', 'meta', { ...(meta || {}), lastVersion: APP_VERSION }).catch(() => {});
  }

  function showSafetyNotice() {
    const snap = pendingSafetyNotice;
    pendingSafetyNotice = null;
    if (!snap) return;
    const blob = new Blob([snap.markdown], { type: 'text/markdown' });
    const name = `StickyBoard safety copy ${snap.fileBase}.md`;
    if (matchMedia('(hover: hover) and (pointer: fine)').matches) {
      downloadBlob(blob, name);
      showToast(`🛟 Updated to v${APP_VERSION} — saved a copy of your notes from before the update`, null, 7000);
    } else {
      showToast(`🛟 Updated — copy of your notes from before is saved`, { label: 'Save copy', onClick: () => deliverFile(blob, name, 'StickyBoard safety copy') }, 15000);
    }
  }

  async function renderSafetyModal() {
    const list = $('safetyList');
    const snaps = (await DB.get('kv', 'snapshots').catch(() => null)) || [];
    if (!snaps.length) {
      list.replaceChildren(el('div', 'text-center py-8 text-sm text-slate-400', 'No safety copies yet. One is made automatically every time the app updates.'));
      return;
    }
    list.replaceChildren(
      ...snaps.map((s) => {
        const row = el('div', 'flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700');
        const meta = el('div', 'min-w-0');
        meta.append(
          el('div', 'text-sm font-bold truncate', new Date(s.at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })),
          el('div', 'text-[11px] text-slate-500 dark:text-slate-400', `${s.reason === 'update' ? `Before v${s.toVersion} (from v${s.fromVersion})` : 'Made by hand'} · ${s.notes} notes${s.uploaded ? ' · ☁️ in your repo' : ''}`)
        );
        const acts = el('div', 'flex gap-1.5 shrink-0');
        const md = el('button', 'px-2.5 py-1 rounded-lg bg-slate-200 hover:bg-slate-300 dark:bg-slate-700 dark:hover:bg-slate-600 text-[11px] font-bold cursor-pointer', 'Markdown');
        md.type = 'button';
        md.addEventListener('click', () => deliverFile(new Blob([s.markdown], { type: 'text/markdown' }), `StickyBoard safety copy ${s.fileBase}.md`, 'StickyBoard safety copy'));
        const rs = el('button', 'px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-bold cursor-pointer', 'Restore');
        rs.type = 'button';
        rs.addEventListener('click', () => restoreSafetyCopy(s));
        acts.append(md, rs);
        row.append(meta, acts);
        return row;
      })
    );
  }

  async function restoreSafetyCopy(snap) {
    const data = JSON.parse(snap.json);
    const ok = await confirmDialog({
      title: 'Restore this safety copy?',
      message: `Puts ${snap.notes} note(s) on ${data.boards.length} board(s) back the way they were on ${new Date(snap.at).toLocaleString()}. Notes added since go to Trash, so nothing is lost for 30 days.`,
      okLabel: 'Restore',
      danger: false,
    });
    if (!ok) return;
    const local = new Set(await DB.keys('files').catch(() => []));
    for (const b of data.boards) {
      const next = normalizeState(b.board);
      next.notes.forEach((n) => n.attachments.forEach((a) => (a.hasData = local.has(a.id))));
      if (!boardsIndex.boards.some((x) => x.id === b.id)) {
        boardsIndex.boards.push({ id: b.id, name: b.name, createdAt: Date.now(), nameUpdatedAt: Date.now() });
        delete boardsIndex.deletedBoards[b.id];
      }
      if (b.id === boardsIndex.activeId) {
        restoreInto(state, next);
        changed();
      } else {
        const obj = await loadBoardState(b.id);
        restoreInto(obj, next);
        await DB.put('kv', boardKey(b.id), obj);
      }
    }
    await saveIndex();
    renderAll();
    $('safetyModal').classList.add('hidden');
    Sync.requestSync();
    showToast('🛟 Safety copy restored');
  }

  /** Make `target` look like `snapshot`; notes that aren't in the snapshot go to Trash. */
  function restoreInto(target, snapshot) {
    const now = Date.now();
    const keep = new Set(snapshot.notes.map((n) => n.id));
    target.notes.filter((n) => !keep.has(n.id)).forEach((n) => {
      target.deletedNotes[n.id] = now;
      target.trash = (target.trash || []).filter((t) => t.note.id !== n.id);
      target.trash.push({ deletedAt: now, note: n, links: [] });
    });
    (target.links || []).forEach((l) => (target.deletedLinks[l.id] = now));
    snapshot.notes.forEach((n) => {
      FT_FIELDS.forEach((f) => (n.ft[f] = now + 1));
      n.revivedAt = now + 1;
      delete target.deletedNotes[n.id];
      n.attachments.forEach((a) => {
        a.revivedAt = now + 1;
        delete target.deletedAtts[a.id];
      });
      target.trash = (target.trash || []).filter((t) => t.note.id !== n.id);
    });
    (snapshot.links || []).forEach((l) => {
      l.revivedAt = now + 1;
      delete target.deletedLinks[l.id];
    });
    target.notes = snapshot.notes;
    target.links = snapshot.links || [];
    target.columns = snapshot.columns;
    target.bgItems = snapshot.bgItems || [];
    target.columnsUpdatedAt = now;
    target.maxZ = target.notes.reduce((m, n) => Math.max(m, n.zIndex), 0);
    target.pristine = false;
  }

  // ==================== PROMPT DIALOG (re-uses the confirm dialog) ====================
  async function promptDialog({ title, message = '', value = '', placeholder = '', okLabel = 'OK' }) {
    const input = $('confirmInput');
    input.value = value;
    input.placeholder = placeholder;
    input.classList.remove('hidden');
    $('confirmMessage').classList.toggle('hidden', !message);
    setTimeout(() => {
      input.focus();
      input.select();
    }, 40);
    const ok = await confirmDialog({ title, message, okLabel, danger: false });
    input.classList.add('hidden');
    $('confirmMessage').classList.remove('hidden');
    return ok ? input.value : null;
  }

  // ==================== SEVERAL OPEN TABS / WINDOWS ====================
  const TAB_ID = uid('tab');
  const tabChannel = (() => {
    try {
      return new BroadcastChannel('stickyboard');
    } catch (_) {
      return null;
    }
  })();
  let tabMergeTimer = 0;
  /** Another tab saved this board: fold its changes into ours (same merge as device sync). */
  async function mergeFromStorage() {
    if (currentDrag || pinch) {
      clearTimeout(tabMergeTimer);
      tabMergeTimer = setTimeout(mergeFromStorage, 400);
      return;
    }
    const raw = await DB.get('kv', boardKey(boardsIndex.activeId)).catch(() => null);
    if (raw && Array.isArray(raw.notes)) Sync._apply(Sync._merge(state, normalizeState(raw)));
  }

  // ==================== WIRING FOR v2.2 CONTROLS ====================
  let searchQuery = '';
  const titlePlaceholder = (note) =>
    note.titleAuto ? (deriveTitle(note.body) ? `Auto: ${deriveTitle(note.body)}` : 'Title (optional — made from your note)') : 'Enter note title...';

  function discardNote(id) {
    const i = state.notes.findIndex((n) => n.id === id);
    if (i < 0) return;
    state.notes.splice(i, 1);
    state.deletedNotes[id] = Date.now();
    refreshCard(id);
    changed();
  }

  function initV22UI() {
    const search = $('searchNotesInput');
    let t = 0;
    search.addEventListener('input', () => {
      clearTimeout(t);
      t = setTimeout(() => {
        searchQuery = search.value.trim().toLowerCase();
        renderNotes();
      }, 120);
    });
    search.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        search.value = '';
        searchQuery = '';
        renderNotes();
        search.blur();
        e.stopPropagation();
      }
    });

    $('renameBoardBtn').addEventListener('click', renameBoard);
    $('deleteBoardBtn').addEventListener('click', deleteBoard);
    $('exportMarkdownBtn').addEventListener('click', exportMarkdown);

    const safety = $('safetyModal');
    $('safetyCopiesBtn').addEventListener('click', () => {
      safety.classList.remove('hidden');
      renderSafetyModal();
    });
    $('makeSafetyCopyBtn').addEventListener('click', async () => {
      await makeSafetyCopy({ reason: 'manual' });
      renderSafetyModal();
      showToast('🛟 Safety copy saved');
    });
    $('closeSafetyModalBtn').addEventListener('click', () => safety.classList.add('hidden'));
    safety.addEventListener('click', (e) => e.target === safety && safety.classList.add('hidden'));

    const trash = $('trashModal');
    $('trashMenuBtn').addEventListener('click', openTrashModal);
    els.trashCan.addEventListener('click', openTrashModal);
    $('closeTrashModalBtn').addEventListener('click', () => trash.classList.add('hidden'));
    trash.addEventListener('click', (e) => e.target === trash && trash.classList.add('hidden'));
    $('emptyTrashBtn').addEventListener('click', async () => {
      const n = (state.trash || []).length;
      if (!n) return;
      const ok = await confirmDialog({ title: 'Empty Trash?', message: `Permanently deletes ${n} note${n === 1 ? '' : 's'} and their files from every device and your repo.`, okLabel: 'Empty Trash' });
      if (ok) deleteForever(state.trash.map((x) => x.note.id));
    });

    els.modalBodyInput.addEventListener('keydown', editorKeydown);
    document.querySelectorAll('#editorToolbar [data-fmt]').forEach((b) => {
      b.addEventListener('pointerdown', (e) => e.preventDefault());
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => {
        const ta = els.modalBodyInput;
        const f = b.dataset.fmt;
        if (f === 'bold') wrapSelection(ta, '**');
        else if (f === 'italic') wrapSelection(ta, '*');
        else if (f === 'list') toggleList(ta);
        else indentSelection(ta, f === 'outdent');
      });
    });

    els.layer.addEventListener(
      'pointerdown',
      (e) => {
        if (!connectFrom) return;
        const c = e.target.closest('[data-note-id]');
        if (!c) return;
        e.preventDefault();
        e.stopPropagation();
        swallowClick = true;
        finishConnect(c.dataset.noteId);
      },
      true
    );
    ['click', 'dblclick'].forEach((type) =>
      els.layer.addEventListener(
        type,
        (e) => {
          if (swallowClick || connectFrom) {
            e.stopPropagation();
            e.preventDefault();
            if (type === 'click') swallowClick = false;
          }
        },
        true
      )
    );
    $('connectCancelBtn').addEventListener('click', cancelConnect);
    $('cutLinkBtn').addEventListener('click', () => {
      const id = popLinkId;
      hideLinkPopover();
      if (id) removeLink(id);
    });
    document.addEventListener(
      'pointerdown',
      (e) => {
        if (menuNoteId && !e.target.closest('#noteMenu') && !e.target.closest('[data-menu-btn]')) closeNoteMenu();
        if (popLinkId && !e.target.closest('#linkPopover')) hideLinkPopover();
      },
      true
    );
    els.scroller.addEventListener(
      'scroll',
      () => {
        if (menuNoteId) closeNoteMenu();
        if (popLinkId) hideLinkPopover();
      },
      { passive: true }
    );

    if (tabChannel) {
      tabChannel.onmessage = (e) => {
        const m = e.data || {};
        if (m.type === 'quick-note') ingestQuickNotes();
        else if (m.type === 'bookmarks-saved' && m.from !== TAB_ID) bookmarksFromStorage();
        else if (m.type === 'settings-saved' && m.from !== TAB_ID)
          (async () => {
            await applySettingsFromSync(mergeSettings(settings, normalizeSettings(await DB.get('kv', 'settings').catch(() => null))));
            await applyTemplatesFromSync(mergeTemplates(templates, normalizeTemplates(await DB.get('kv', 'templates').catch(() => null))));
            // another tab may have added a theme pack or a photo: drop cached bodies so they reload
            themeBodies.clear();
            await applyThemeIndexFromSync(mergeThemeIndex(themeIndex, normalizeThemeIndex(await DB.get('kv', 'themes').catch(() => null))));
            if (themeUi.active !== SOFT_ID) await applyActiveTheme();
            renderThemeList();
          })();
        else if (m.type === 'board-saved' && m.from !== TAB_ID && m.boardId === boardsIndex.activeId) {
          clearTimeout(tabMergeTimer);
          tabMergeTimer = setTimeout(mergeFromStorage, 150);
        }
      };
    }
    document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && ingestQuickNotes());
    window.addEventListener('focus', () => ingestQuickNotes());
  }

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
    if (document.activeElement !== els.modalTitleInput) els.modalTitleInput.value = note.titleAuto ? '' : note.title;
    els.modalTitleInput.placeholder = titlePlaceholder(note);
    if (document.activeElement !== els.modalBodyInput) {
      els.modalBodyInput.value = note.body;
      updateModalSnippetPreview(note.body);
    }
    renderModalPickers(note);
    if (document.activeElement !== $('modalDueDate') && document.activeElement !== $('modalDueTime')) renderModalDue(note);
    renderModalAttachments(note);
    renderNoteBookmarks();
  }

  // ==================== BOOKMARKS (sidebar library · synced as bookmarks.json) ====================
  const BM_COLORS = ['#0284c7', '#e11d48', '#16a34a', '#ea580c', '#7c3aed', '#0891b2', '#ca8a04', '#db2777', '#4f46e5'];
  const BM_ICONS = ['📁', '🚚', '🏠', '🌿', '🧾', '🛠️', '💡', '📚', '🛒'];
  const BM_INBOX = 'inbox';
  const BM_WHEEL_MAX = 8;
  const BM_TOMB_TTL = 180 * 864e5;
  let bookmarks = null;
  let bmUi = { open: false, view: 'folders', width: 0, height: 0, dock: 'right' };
  let bmFolder = null;
  let bmRot = 0;
  let bmSel = 0;
  let bmQuery = '';
  let bmDdOpen = true;
  let bmDrag = null;
  let bmSuppressClick = false;
  let bmMenu = null;
  let bmNoteHits = [];
  let bmSearchSeq = 0;

  const bmEsc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const safeHttpUrl = (u) => (/^https?:\/\/\S+$/i.test(String(u || '').trim()) ? String(u).trim() : '');
  const domainOf = (url) => {
    try {
      return new URL(url).hostname.replace(/^www\./, '');
    } catch (_) {
      return '';
    }
  };
  const bmColorFor = (d) => BM_COLORS[[...String(d || '?')].reduce((a, c) => a + c.charCodeAt(0), 0) % BM_COLORS.length];
  const bmTimes = (m) => {
    const out = {};
    if (m && typeof m === 'object') for (const [k, v] of Object.entries(m)) if (Number(v) > 0) out[k] = Number(v);
    return out;
  };

  function normalizeBookmarks(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const folders = (Array.isArray(r.folders) ? r.folders : [])
      .filter((f) => f && f.id)
      .map((f, i) => ({
        id: String(f.id),
        name: String(f.name || 'Folder').slice(0, 40),
        color: /^#[0-9a-f]{3,8}$/i.test(f.color || '') ? f.color : BM_COLORS[i % BM_COLORS.length],
        icon: String(f.icon || '📁').slice(0, 4),
        createdAt: Number(f.createdAt) || 1,
        updatedAt: Number(f.updatedAt) || 0,
      }));
    if (!folders.some((f) => f.id === BM_INBOX)) folders.unshift({ id: BM_INBOX, name: 'To sort', color: '#f97316', icon: '📥', createdAt: 0, updatedAt: 0 });
    folders.sort((a, b) => (a.id === BM_INBOX ? -1 : b.id === BM_INBOX ? 1 : a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1)));
    const marks = (Array.isArray(r.marks) ? r.marks : [])
      .filter((m) => m && m.id && safeHttpUrl(m.url))
      .map((m) => {
        const createdAt = Number(m.createdAt) || Date.now();
        return {
          id: String(m.id),
          title: String(m.title || m.pageTitle || domainOf(m.url)).slice(0, 300),
          url: safeHttpUrl(m.url),
          pageTitle: String(m.pageTitle || '').slice(0, 300),
          folder: String(m.folder || BM_INBOX),
          tags: Array.isArray(m.tags) ? m.tags.map(String).filter(Boolean).slice(0, 12) : [],
          note: m.note && m.note.noteId ? { boardId: String(m.note.boardId || 'default'), noteId: String(m.note.noteId), title: String(m.note.title || '') } : null,
          order: Number(m.order) || createdAt,
          createdAt,
          updatedAt: Number(m.updatedAt) || 0,
        };
      })
      .sort((a, b) => b.order - a.order || (a.id < b.id ? -1 : 1));
    return { folders, marks, deleted: bmTimes(r.deleted) };
  }

  /** Union of two bookmark libraries: newest edit of each item wins, deletions win over older edits. */
  function mergeBookmarks(L, R) {
    const deleted = { ...L.deleted };
    for (const [k, t] of Object.entries(R.deleted || {})) deleted[k] = Math.max(deleted[k] || 0, t);
    const pick = (a, b) => {
      const m = new Map();
      for (const x of [...a, ...b]) {
        const p = m.get(x.id);
        if (!p || (x.updatedAt || 0) > (p.updatedAt || 0)) m.set(x.id, x);
      }
      return [...m.values()].filter((x) => {
        if (x.id === BM_INBOX) return true;
        const t = deleted[x.id];
        if (t && t >= (x.updatedAt || 0)) return false;
        if (t) delete deleted[x.id];
        return true;
      });
    };
    const folders = pick(L.folders, R.folders);
    const marks = pick(L.marks, R.marks);
    const cutoff = Date.now() - BM_TOMB_TTL;
    for (const [k, t] of Object.entries(deleted)) if (t < cutoff) delete deleted[k];
    return normalizeBookmarks({ folders, marks, deleted });
  }
  const bmShared = (b) => ({
    folders: [...b.folders].sort((x, y) => (x.id < y.id ? -1 : 1)),
    marks: [...b.marks].sort((x, y) => (x.id < y.id ? -1 : 1)),
    deleted: b.deleted,
  });
  const bmSame = (a, b) => JSON.stringify(bmShared(a)) === JSON.stringify(bmShared(b));

  async function loadBookmarks() {
    bookmarks = normalizeBookmarks(await DB.get('kv', 'bookmarks').catch(() => null));
    const ui = await DB.get('kv', 'bookmarks_ui').catch(() => null);
    if (ui && typeof ui === 'object') bmUi = { ...bmUi, ...ui };
    if (!['folders', 'tiles', 'list'].includes(bmUi.view)) bmUi.view = 'folders';
  }
  const saveBmUi = () => DB.put('kv', 'bookmarks_ui', bmUi).catch(() => {});

  /** Write the library, folding in anything another tab or the Chrome bubble saved meanwhile. */
  async function persistBookmarks() {
    let merged = bookmarks;
    try {
      await DB.update('kv', 'bookmarks', (cur) => (merged = mergeBookmarks(bookmarks, normalizeBookmarks(cur))));
    } catch (err) {
      console.warn('Could not save bookmarks', err);
    }
    bookmarks = merged;
  }

  async function bmChanged() {
    History.record();
    renderBookmarks();
    await persistBookmarks();
    if (tabChannel) tabChannel.postMessage({ type: 'bookmarks-saved', from: TAB_ID });
    Sync.requestSync();
    renderBookmarks();
  }

  /** Merged copy from GitHub or another tab. */
  async function applyBookmarks(next) {
    if (bmSame(next, bookmarks)) return false;
    History.external(() => (bookmarks = next));
    await persistBookmarks();
    renderBookmarks();
    return true;
  }
  async function bookmarksFromStorage() {
    const raw = await DB.get('kv', 'bookmarks').catch(() => null);
    if (raw) await applyBookmarks(mergeBookmarks(bookmarks, normalizeBookmarks(raw)));
  }

  const bmF = (id) => bookmarks.folders.find((f) => f.id === id) || bookmarks.folders.find((f) => f.id === BM_INBOX);
  const bmFolderOf = (m) => bmF(m.folder).id;
  const bmIdx = (id) => bookmarks.marks.findIndex((m) => m.id === id);
  const bmGet = (id) => bookmarks.marks.find((m) => m.id === id);
  const bmMatch = (m) => !bmQuery || `${m.title} ${m.pageTitle} ${m.url} ${m.tags.join(' ')} ${(m.note && m.note.title) || ''}`.toLowerCase().includes(bmQuery);
  const bmSavedLabel = (t) => new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric', year: new Date(t).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
  const bmHl = (s) => {
    const e = bmEsc(s);
    if (!bmQuery) return e;
    const q = bmEsc(bmQuery).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return e.replace(new RegExp(q, 'gi'), (x) => `<mark>${x}</mark>`);
  };
  const bmFav = (m, cls = 'bm-fav') => {
    const d = domainOf(m.url);
    return `<span class="${cls}" style="background:${bmColorFor(d)}">${bmEsc((d[0] || '?').toUpperCase())}</span>`;
  };
  const bmMeta = (m) => `${bmEsc(domainOf(m.url))} · saved ${bmSavedLabel(m.createdAt)} · ${bmEsc(bmF(m.folder).name)}`;
  const bmPin = (m) => {
    if (!m.note) return '';
    const more = state ? state.notes.filter((n) => n.id !== m.note.noteId && (n.bookmarks || []).includes(m.id)).length : 0;
    return `<button class="bm-pin" data-bm-goto="${bmEsc(m.note.boardId)}|${bmEsc(m.note.noteId)}">📌 On “${bmEsc(m.note.title || 'a note')}”${more ? ` +${more} more` : ''}${m.note.boardId !== boardsIndex.activeId ? ` · ${bmEsc(boardName(m.note.boardId))}` : ''}</button>`;
  };
  const bmRow = (m, hl = false) => `<div class="bm-lrow" data-bm-drag="${m.id}" data-bm-drop-tile="${m.id}">${bmFav(m)}<div class="bm-min"><a class="bm-title" href="${bmEsc(m.url)}" target="_blank" rel="noopener noreferrer" data-bm-open="${m.id}">${hl ? bmHl(m.title) : bmEsc(m.title)}</a><div class="bm-meta">${bmMeta(m)}</div>
    ${m.tags.length ? `<div class="bm-tags">${m.tags.map((t) => `<span class="bm-tag">${bmEsc(t)}</span>`).join('')}</div>` : ''}${bmPin(m)}</div>
    <button class="bm-more" data-bm-more="${m.id}" aria-label="Options for ${bmEsc(m.title)}">⋯</button></div>`;
  const bmCount = (fid) => bookmarks.marks.filter((m) => bmFolderOf(m) === fid).length;

  function renderBookmarkFolders() {
    const bar = $('bmFolders');
    const chips = () =>
      bookmarks.folders.map((f) => `<button class="bm-fold" data-bm-drop-folder="${f.id}" data-bm-open-folder="${f.id}"><span class="bm-sw" style="background:${f.color}"></span>${bmEsc(f.name)} <b>${bmCount(f.id)}</b></button>`).join('');
    if (bmFolder && !bmQuery) {
      const f = bmF(bmFolder);
      bar.innerHTML =
        `<button class="bm-crumb" id="bmBack">‹ All folders</button><span class="bm-sep">/</span><span class="bm-here"><span class="bm-sw" style="background:${f.color}"></span>${f.icon} ${bmEsc(f.name)} <b>${bmCount(f.id)}</b></span>` +
        (f.id !== BM_INBOX ? `<button class="bm-folder-more" data-bm-folder-menu="${f.id}" aria-label="Folder options">⋯</button>` : '') +
        (bmDrag && bmDrag.on ? `<span class="bm-dragall">· drop on:</span>${chips()}` : '');
      bar.classList.toggle('bm-wrap', !!(bmDrag && bmDrag.on));
      return;
    }
    bar.classList.remove('bm-wrap');
    bar.innerHTML = chips() + `<button class="bm-fold" id="bmAddFolder">＋ Folder</button>`;
  }

  function bmTray() {
    const inbox = bookmarks.marks.filter((m) => bmFolderOf(m) === BM_INBOX);
    if (!inbox.length || bmFolder === BM_INBOX) return '';
    return `<div class="bm-tray">📥 <b>${inbox.length} new</b> saved from Chrome — drag each one onto a folder
      <div class="bm-strip">${inbox.map((m) => `<div class="bm-mini" data-bm-drag="${m.id}">${bmFav(m)}<span>${bmEsc(m.title)}</span></div>`).join('')}</div></div>`;
  }

  function bmWheel(items, hub, isFolders) {
    const n = items.length;
    const step = 360 / Math.max(n, 1);
    const orbs = items
      .map((it, i) => {
        const a = ((i - bmRot) * step - 90) * (Math.PI / 180);
        const x = 50 + 40 * Math.cos(a);
        const y = 50 + 40 * Math.sin(a);
        return isFolders
          ? `<button class="bm-orb bm-fold-orb" style="left:${x}%;top:${y}%" data-bm-open-folder="${it.id}" data-bm-drop-folder="${it.id}"><span class="bm-disc" style="background:${it.color}">${it.icon}</span><span class="bm-cap">${bmEsc(it.name)} (${bmCount(it.id)})</span></button>`
          : `<button class="bm-orb ${i === bmSel ? 'bm-orb-sel' : ''}" style="left:${x}%;top:${y}%" data-bm-drag="${it.id}" data-bm-pick="${i}"><span class="bm-disc" style="background:${bmColorFor(domainOf(it.url))}">${bmEsc((domainOf(it.url)[0] || '?').toUpperCase())}</span><span class="bm-cap">${bmEsc(it.title)}</span></button>`;
      })
      .join('');
    return `<div class="bm-wheel"><div class="bm-ring"></div>${hub}${orbs}</div>${n > 1 ? `<div class="bm-spin"><button data-bm-spin="-1" aria-label="Turn left">◀</button><button data-bm-spin="1" aria-label="Turn right">▶</button></div>` : ''}`;
  }

  function bmSearchView() {
    const hitB = bookmarks.marks.filter(bmMatch);
    if (!bmNoteHits.length && !hitB.length) return `<div class="bm-empty">Nothing in your notes or bookmarks matches “${bmEsc(bmQuery)}”.</div>`;
    const notes = bmNoteHits.length
      ? `<div class="bm-nlist">${bmNoteHits
          .slice(0, 40)
          .map(
            (h) => `<button class="bm-nres" data-bm-goto="${bmEsc(h.boardId)}|${bmEsc(h.id)}"><span class="bm-sq" style="background:${(NOTE_COLORS[h.color] || NOTE_COLORS.amber).swatch}">📝</span><div class="bm-min"><div class="bm-ntitle">${bmHl(h.title || deriveTitle(h.body) || 'Untitled')}</div><div class="bm-meta">${bmHl(stripMarkdown(h.body).replace(/\s+/g, ' ').slice(0, 140))}</div><div class="bm-meta">${URGENCY_CONFIG[h.urgency] ? `${URGENCY_CONFIG[h.urgency].emoji} ${URGENCY_CONFIG[h.urgency].label}` : ''}${h.boardId !== boardsIndex.activeId ? ` · on ${bmEsc(boardName(h.boardId))}` : ''}</div></div></button>`
          )
          .join('')}</div>`
      : `<p class="bm-note8">No notes match.</p>`;
    return `<div class="bm-sec">📝 Notes · ${bmNoteHits.length}</div>${notes}<div class="bm-sec">🔖 Bookmarks · ${hitB.length}</div>${hitB.length ? `<div class="bm-list">${hitB.map((m) => bmRow(m, true)).join('')}</div>` : `<p class="bm-note8">No bookmarks match.</p>`}`;
  }

  function renderBookmarks() {
    onBookmarkLibraryChange();
    const panel = $('bmPanel');
    if (!panel || !bookmarks) return;
    $('bmCount').textContent = bookmarks.marks.length;
    document.querySelectorAll('[data-bm-view]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.bmView === bmUi.view)));
    if (bmFolder && !bookmarks.folders.some((f) => f.id === bmFolder)) bmFolder = null;
    renderBookmarkFolders();
    const body = $('bmBody');
    if (bmQuery) {
      body.innerHTML = bmSearchView();
      return;
    }
    if (bmUi.view === 'folders') {
      if (!bmFolder) {
        const hub = `<div class="bm-hub" style="background:#334155"><span class="bm-ic">🔖</span><strong>All bookmarks</strong><small>${bookmarks.marks.length} saved</small></div>`;
        body.innerHTML = bmTray() + `<div class="bm-wheelhead">Tap a folder to open it · drop bookmarks on a folder to file them</div>` + bmWheel(bookmarks.folders, hub, true);
        return;
      }
      const f = bmF(bmFolder);
      const items = bookmarks.marks.filter((m) => bmFolderOf(m) === f.id);
      const head = `<div class="bm-wheelhead">${items.length} bookmark${items.length === 1 ? '' : 's'} in ${bmEsc(f.name)}</div>`;
      if (items.length > BM_WHEEL_MAX) {
        body.innerHTML =
          bmTray() +
          head +
          `<div class="bm-dd ${bmDdOpen ? 'bm-open' : ''}" data-bm-drop-folder="${f.id}"><button class="bm-ddbtn" id="bmDd"><span class="bm-sw" style="background:${f.color}"></span>${f.icon} ${bmEsc(f.name)} · ${items.length}<span class="bm-chev">▾</span></button>
          <div class="bm-ddlist">${items.map((m) => bmRow(m)).join('')}</div></div><p class="bm-note8">More than ${BM_WHEEL_MAX} bookmarks, so this folder shows as a scrolling list instead of a wheel.</p>`;
        return;
      }
      bmSel = Math.min(bmSel, Math.max(items.length - 1, 0));
      const hub = `<div class="bm-hub" data-bm-drop-folder="${f.id}" style="background:${f.color}"><span class="bm-ic">${f.icon}</span><strong>${bmEsc(f.name)}</strong><small>${items.length} bookmark${items.length === 1 ? '' : 's'}</small></div>`;
      const s = items[bmSel];
      body.innerHTML =
        bmTray() +
        head +
        (items.length
          ? bmWheel(items, hub, false) +
            `<div class="bm-card">${bmFav(s)}<div class="bm-min"><a class="bm-title" href="${bmEsc(s.url)}" target="_blank" rel="noopener noreferrer" data-bm-open="${s.id}">${bmEsc(s.title)} ↗</a><div class="bm-meta">${bmMeta(s)}</div>${bmPin(s)}</div><button class="bm-more" data-bm-more="${s.id}" aria-label="Options">⋯</button></div>`
          : `<div class="bm-wheel"><div class="bm-ring"></div>${hub}</div><div class="bm-empty">Empty folder — drag bookmarks onto the circle.</div>`);
      return;
    }
    const items = bookmarks.marks.filter((m) => !bmFolder || bmFolderOf(m) === bmFolder);
    if (!items.length) {
      body.innerHTML = bmTray() + `<div class="bm-empty">${bookmarks.marks.length ? 'No bookmarks in this folder yet.' : 'No bookmarks yet. Save one from the Chrome bubble, or tap ＋ Link.'}</div>`;
      return;
    }
    body.innerHTML =
      bmTray() +
      (bmUi.view === 'tiles'
        ? `<div class="bm-grid">${items
            .map(
              (m) =>
                `<article class="bm-tile" data-bm-drag="${m.id}" data-bm-drop-tile="${m.id}"><div class="bm-top" style="background:${bmColorFor(domainOf(m.url))}">${bmFav(m)}</div><div class="bm-bd"><a class="bm-title bm-clamp" href="${bmEsc(m.url)}" target="_blank" rel="noopener noreferrer" data-bm-open="${m.id}">${bmEsc(m.title)}</a><div class="bm-meta">${bmEsc(domainOf(m.url))}</div>${m.note ? `<div class="bm-pin-s">📌 ${bmEsc(m.note.title)}</div>` : ''}</div><button class="bm-more" data-bm-more="${m.id}" aria-label="Options">⋯</button></article>`
            )
            .join('')}</div>`
        : `<div class="bm-list">${items.map((m) => bmRow(m)).join('')}</div>`);
  }

  // ---------- actions ----------
  function bmMove(id, folderId) {
    const m = bmGet(id);
    if (!m || bmFolderOf(m) === folderId) return;
    m.folder = folderId;
    m.updatedAt = Date.now();
    bmChanged();
    showToast(`Filed in ${bmF(folderId).name}`);
  }

  function bmReorder(id, beforeId) {
    const list = bookmarks.marks;
    const m = bmGet(id);
    const ti = bmIdx(beforeId);
    if (!m || ti < 0 || id === beforeId) return;
    const target = list[ti];
    const prev = list.slice(0, ti).reverse().find((x) => x.id !== id);
    m.order = prev ? (prev.order + target.order) / 2 : target.order + 1000;
    m.updatedAt = Date.now();
    bookmarks.marks = normalizeBookmarks(bookmarks).marks;
    bmChanged();
  }

  /** Dropping a bookmark on a note (or “Attach to a note”) puts it in that note's Bookmarks box. */
  function bmAttach(id, noteId) {
    const m = bmGet(id);
    const n = findNote(noteId);
    if (!m || !n) return;
    if (noteMarks(n).some((x) => x.id === m.id)) {
      flashNote(n.id);
      return showToast('That bookmark is already on this note');
    }
    n.bookmarks = cleanIdList([...(n.bookmarks || []), m.id]);
    touch(n, 'bookmarks');
    changed();
    refreshCard(n.id);
    // the panel's 📌 keeps pointing at the first note it was put on (unless that note is gone)
    if (!m.note || (m.note.boardId === boardsIndex.activeId && !findNote(m.note.noteId))) {
      m.note = pinFor(n);
      m.updatedAt = Date.now();
      bmChanged();
    } else renderBookmarks();
    flashNote(n.id);
    showToast(`📌 Added to “${toTwentyCharSnippet(n.title || deriveTitle(n.body) || 'note')}”`);
  }

  function bmDelete(id) {
    const m = bmGet(id);
    if (!m) return;
    bookmarks.marks.splice(bmIdx(id), 1);
    bookmarks.deleted[id] = Date.now();
    bmChanged();
    showToast('Bookmark deleted', {
      label: 'Undo',
      onClick: () => {
        delete bookmarks.deleted[id];
        bookmarks.marks.push({ ...m, updatedAt: Date.now() + 1 });
        bookmarks.marks = normalizeBookmarks(bookmarks).marks;
        bmChanged();
      },
    });
  }

  async function bmAddLink() {
    const url = await promptDialog({ title: 'Add a bookmark', message: 'Paste a web address (starts with https://).', value: '', placeholder: 'https://…', okLabel: 'Next' });
    if (url == null) return;
    const clean = safeHttpUrl(/^https?:\/\//i.test(url.trim()) ? url : `https://${url.trim()}`);
    if (!clean || !domainOf(clean)) return showToast('That doesn’t look like a web address');
    const title = await promptDialog({ title: 'Name it', message: 'Optional — leave blank to use the website name.', value: '', placeholder: domainOf(clean), okLabel: 'Save Bookmark' });
    if (title == null) return;
    const now = Date.now();
    const folder = bmFolder && !bmQuery ? bmFolder : BM_INBOX;
    bookmarks.marks.unshift({ id: uid('bm'), title: title.trim() || domainOf(clean), url: clean, pageTitle: '', folder, tags: [], note: null, order: now, createdAt: now, updatedAt: now });
    bmChanged();
    showToast(`🔖 Saved to ${bmF(folder).name}`);
  }

  async function bmNewFolder(input) {
    const v = input.value.trim();
    if (!v) return renderBookmarks();
    if (bookmarks.folders.some((f) => f.name.toLowerCase() === v.toLowerCase())) {
      showToast('You already have a folder with that name');
      return renderBookmarks();
    }
    const now = Date.now();
    const i = bookmarks.folders.length;
    bookmarks.folders.push({ id: uid('fld'), name: v.slice(0, 40), color: BM_COLORS[i % BM_COLORS.length], icon: BM_ICONS[i % BM_ICONS.length], createdAt: now, updatedAt: now });
    await bmChanged();
    showToast(`Folder “${v}” added`);
  }

  async function bmFolderMenu(fid, anchor) {
    const f = bmF(fid);
    bmOpenMenu(anchor, `<button data-act="rename">✏️ Rename folder</button><div class="bm-lbl">Icon</div><div class="bm-icons">${BM_ICONS.map((ic) => `<button data-icon="${ic}">${ic}</button>`).join('')}</div><button data-act="delete" class="bm-danger">🗑 Delete folder</button>`, async (btn) => {
      if (btn.dataset.icon) {
        f.icon = btn.dataset.icon;
        f.updatedAt = Date.now();
        return bmChanged();
      }
      if (btn.dataset.act === 'rename') {
        const name = await promptDialog({ title: 'Rename folder', message: '', value: f.name, okLabel: 'Rename' });
        if (name && name.trim()) {
          f.name = name.trim().slice(0, 40);
          f.updatedAt = Date.now();
          bmChanged();
        }
      } else if (btn.dataset.act === 'delete') {
        const n = bmCount(f.id);
        const ok = await confirmDialog({ title: `Delete “${f.name}”?`, message: n ? `Its ${n} bookmark${n === 1 ? '' : 's'} move back to To sort.` : 'The folder is empty.', okLabel: 'Delete Folder' });
        if (!ok) return;
        const now = Date.now();
        bookmarks.marks.forEach((m) => {
          if (m.folder === f.id) {
            m.folder = BM_INBOX;
            m.updatedAt = now;
          }
        });
        bookmarks.folders = bookmarks.folders.filter((x) => x.id !== f.id);
        bookmarks.deleted[f.id] = now;
        bmFolder = null;
        bmChanged();
      }
    });
  }

  function bmCloseMenu() {
    if (bmMenu) bmMenu.remove();
    bmMenu = null;
  }
  function bmOpenMenu(anchor, html, onPick) {
    bmCloseMenu();
    bmMenu = el('div', 'bm-menu');
    bmMenu.innerHTML = html;
    document.body.appendChild(bmMenu);
    const r = anchor.getBoundingClientRect();
    bmMenu.style.left = `${clamp(r.right - 230, 8, innerWidth - 238)}px`;
    bmMenu.style.top = `${clamp(r.bottom + 4, 8, innerHeight - bmMenu.offsetHeight - 8)}px`;
    bmMenu.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const b = ev.target.closest('button');
      if (!b) return;
      bmCloseMenu();
      onPick(b);
    });
  }
  function bmItemMenu(id, anchor) {
    const m = bmGet(id);
    if (!m) return;
    const notes = state.notes.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, 12);
    bmOpenMenu(
      anchor,
      `<button data-act="open">↗ Open in new tab</button><button data-act="rename">✏️ Rename</button><button data-act="tags">🏷 Tags</button>
      <div class="bm-lbl">Move to folder</div>${bookmarks.folders.map((f) => `<button data-mv="${f.id}">${f.icon} ${bmEsc(f.name)}${bmFolderOf(m) === f.id ? ' ✓' : ''}</button>`).join('')}
      <div class="bm-lbl">Attach to a note on this board</div>${notes.length ? notes.map((n) => `<button data-at="${n.id}">📌 ${bmEsc(n.title || deriveTitle(n.body) || 'Untitled')}</button>`).join('') : '<div class="bm-lbl">No notes here yet</div>'}
      <div class="bm-lbl"></div><button data-act="del" class="bm-danger">🗑 Delete bookmark</button>`,
      async (b) => {
        if (b.dataset.mv) bmMove(id, b.dataset.mv);
        else if (b.dataset.at) bmAttach(id, b.dataset.at);
        else if (b.dataset.act === 'open') window.open(m.url, '_blank', 'noopener');
        else if (b.dataset.act === 'del') bmDelete(id);
        else if (b.dataset.act === 'rename') {
          const t = await promptDialog({ title: 'Rename bookmark', message: m.pageTitle ? `Page title: ${m.pageTitle}` : '', value: m.title, okLabel: 'Rename' });
          if (t && t.trim()) {
            m.title = t.trim().slice(0, 300);
            m.updatedAt = Date.now();
            bmChanged();
          }
        } else if (b.dataset.act === 'tags') {
          const t = await promptDialog({ title: 'Tags', message: 'Separate tags with commas.', value: m.tags.join(', '), placeholder: 'pricing, sod, Delray', okLabel: 'Save Tags' });
          if (t != null) {
            m.tags = t.split(',').map((x) => x.trim()).filter(Boolean).slice(0, 12);
            m.updatedAt = Date.now();
            bmChanged();
          }
        }
      }
    );
  }

  /** Scroll a note into view and flash it (opening its board first if needed). */
  async function gotoNote(boardId, noteId) {
    if (boardId && boardId !== boardsIndex.activeId) {
      if (!boardsIndex.boards.some((b) => b.id === boardId)) return showToast('That note’s board was deleted');
      await switchBoard(boardId);
    }
    if (!findNote(noteId)) return showToast('That note isn’t on the board any more');
    if (!matchesFilter(findNote(noteId))) {
      state.filterUrgency = 'all';
      if (!bmQuery) {
        searchQuery = '';
        $('searchNotesInput').value = '';
      }
      renderAll();
    }
    flashNote(noteId);
  }
  function flashNote(noteId) {
    const card = cardEls.get(noteId);
    if (!card) return;
    card.scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' });
    card.classList.remove('bm-flash');
    void card.offsetWidth;
    card.classList.add('bm-flash');
    setTimeout(() => card.classList.remove('bm-flash'), 1600);
  }

  /** Search every board's notes (the open board from memory, the rest from storage). */
  async function bmSearchNotes() {
    const seq = ++bmSearchSeq;
    const q = bmQuery;
    if (!q) {
      bmNoteHits = [];
      return;
    }
    const hits = [];
    const hit = (n) => `${n.title} ${n.body} ${n.attachments.map((a) => a.name).join(' ')}`.toLowerCase().includes(q);
    state.notes.filter(hit).forEach((n) => hits.push({ ...n, boardId: boardsIndex.activeId }));
    for (const b of boardsIndex.boards) {
      if (b.id === boardsIndex.activeId) continue;
      const raw = await DB.get('kv', boardKey(b.id)).catch(() => null);
      if (seq !== bmSearchSeq) return;
      if (raw && Array.isArray(raw.notes)) normalizeState(raw).notes.filter(hit).forEach((n) => hits.push({ ...n, boardId: b.id }));
    }
    if (seq === bmSearchSeq) bmNoteHits = hits;
  }

  // ---------- open / size / dock ----------
  const bmMobile = () => matchMedia('(max-width: 760px)').matches;
  function applyBmLayout() {
    const panel = $('bmPanel');
    const work = $('workArea');
    panel.classList.toggle('hidden', !bmUi.open);
    work.classList.toggle('bm-left', bmUi.dock === 'left');
    const maxW = Math.round(innerWidth * 0.7);
    panel.style.width = !bmMobile() && bmUi.width ? `${clamp(bmUi.width, 320, maxW)}px` : '';
    panel.style.height = bmMobile() && bmUi.height ? `${clamp(bmUi.height, 220, innerHeight - 160)}px` : '';
    // tabs, full-page state, and keeping the zoom buttons and trash can clear of the panel
    if (typeof layoutSections === 'function' && $('calPanel')) layoutSections();
  }
  function toggleBookmarks(open = !bmUi.open) {
    bmUi.open = open;
    if (open && secUi.open) {
      secUi.open = null; // one pop-up at a time
      saveSecUi();
    }
    saveBmUi();
    applyBmLayout();
    if (open) renderBookmarks();
  }

  function initBookmarks() {
    const panel = $('bmPanel');
    $('bmClose').addEventListener('click', () => toggleBookmarks(false));
    $('bmAddLink').addEventListener('click', bmAddLink);
    document.querySelectorAll('[data-bm-view]').forEach((b) =>
      b.addEventListener('click', () => {
        bmUi.view = b.dataset.bmView;
        saveBmUi();
        renderBookmarks();
      })
    );
    let st = 0;
    $('bmSearch').addEventListener('input', (e) => {
      clearTimeout(st);
      st = setTimeout(async () => {
        bmQuery = e.target.value.trim().toLowerCase();
        searchQuery = bmQuery;
        $('searchNotesInput').value = e.target.value.trim();
        renderNotes();
        await bmSearchNotes();
        renderBookmarks();
      }, 140);
    });
    $('bmSearch').addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      e.target.value = '';
      e.target.dispatchEvent(new Event('input'));
    });

    // clicks inside the panel
    panel.addEventListener('click', async (e) => {
      if (bmSuppressClick) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      const t = e.target;
      const fo = t.closest('[data-bm-open-folder]');
      if (fo) {
        bmFolder = fo.dataset.bmOpenFolder;
        bmRot = 0;
        bmSel = 0;
        if (bmQuery) {
          $('bmSearch').value = '';
          bmQuery = '';
          searchQuery = '';
          $('searchNotesInput').value = '';
          renderNotes();
        }
        return renderBookmarks();
      }
      if (t.closest('#bmBack')) {
        bmFolder = null;
        bmRot = 0;
        bmSel = 0;
        return renderBookmarks();
      }
      if (t.closest('#bmDd')) {
        bmDdOpen = !bmDdOpen;
        t.closest('.bm-dd').classList.toggle('bm-open', bmDdOpen);
        return;
      }
      const sp = t.closest('[data-bm-spin]');
      if (sp) {
        const n = bmFolder ? bookmarks.marks.filter((m) => bmFolderOf(m) === bmFolder).length : bookmarks.folders.length;
        bmRot = (bmRot + Number(sp.dataset.bmSpin) + n) % n;
        if (bmFolder) bmSel = bmRot;
        return renderBookmarks();
      }
      const pk = t.closest('[data-bm-pick]');
      if (pk) {
        bmSel = Number(pk.dataset.bmPick);
        bmRot = bmSel;
        return renderBookmarks();
      }
      const go = t.closest('[data-bm-goto]');
      if (go) {
        const [b, n] = go.dataset.bmGoto.split('|');
        return gotoNote(b, n);
      }
      const mo = t.closest('[data-bm-more]');
      if (mo) {
        e.stopPropagation();
        return bmItemMenu(mo.dataset.bmMore, mo);
      }
      const fm = t.closest('[data-bm-folder-menu]');
      if (fm) {
        e.stopPropagation();
        return bmFolderMenu(fm.dataset.bmFolderMenu, fm);
      }
      if (t.closest('#bmAddFolder')) {
        const wrap = el('span', 'bm-newf');
        wrap.innerHTML = '<input id="bmNewFolderInput" placeholder="Folder name" maxlength="40" aria-label="New folder name">';
        t.closest('#bmAddFolder').replaceWith(wrap);
        const inp = $('bmNewFolderInput');
        inp.focus({ preventScroll: true });
        let done = false;
        const finish = () => !done && ((done = true), bmNewFolder(inp));
        inp.addEventListener('keydown', (k) => {
          if (k.key === 'Enter') finish();
          if (k.key === 'Escape') ((done = true), renderBookmarks());
        });
        inp.addEventListener('blur', finish);
      }
    });
    document.addEventListener('pointerdown', (e) => bmMenu && !bmMenu.contains(e.target) && !e.target.closest('[data-bm-more],[data-bm-folder-menu]') && bmCloseMenu(), true);
    document.addEventListener('keydown', (e) => e.key === 'Escape' && bmCloseMenu());

    // ---- drag bookmarks (mouse: just drag · touch: press and hold, then drag) ----
    const clearHot = () => document.querySelectorAll('.bm-drop,.bm-note-hot').forEach((x) => x.classList.remove('bm-drop', 'bm-note-hot'));
    const targetAt = (x, y) => {
      const t = document.elementFromPoint(x, y);
      return t && (t.closest('[data-bm-drop-folder]') || t.closest('[data-note-id]') || t.closest('[data-bm-drop-tile]'));
    };
    const place = () => {
      bmDrag.ghost.style.left = `${bmDrag.x}px`;
      bmDrag.ghost.style.top = `${bmDrag.y}px`;
      clearHot();
      const t = targetAt(bmDrag.x, bmDrag.y);
      if (t && t !== bmDrag.src) t.classList.add(t.dataset.noteId ? 'bm-note-hot' : 'bm-drop');
    };
    const begin = () => {
      const m = bmGet(bmDrag.id);
      if (!m) return (bmDrag = null);
      bmDrag.on = true;
      bmDrag.src.classList.add('bm-ghosting');
      const g = el('div', 'bm-ghost');
      g.innerHTML = `${bmFav(m)}<span>${bmEsc(m.title)}</span>`;
      document.body.appendChild(g);
      bmDrag.ghost = g;
      document.body.classList.add('bm-dragging');
      if (bmFolder) renderBookmarkFolders();
      place();
      if (navigator.vibrate) navigator.vibrate(15);
    };
    panel.addEventListener('pointerdown', (e) => {
      const s = e.target.closest('[data-bm-drag]');
      if (!s || e.button > 0 || e.target.closest('[data-bm-more]')) return;
      bmDrag = { id: s.dataset.bmDrag, src: s, sx: e.clientX, sy: e.clientY, x: e.clientX, y: e.clientY, touch: e.pointerType !== 'mouse', on: false };
      if (bmDrag.touch) bmDrag.timer = setTimeout(() => bmDrag && !bmDrag.on && begin(), 280);
    });
    document.addEventListener('pointermove', (e) => {
      if (!bmDrag) return;
      bmDrag.x = e.clientX;
      bmDrag.y = e.clientY;
      const d = Math.hypot(e.clientX - bmDrag.sx, e.clientY - bmDrag.sy);
      if (!bmDrag.on) {
        if (bmDrag.touch) {
          if (d > 8) {
            clearTimeout(bmDrag.timer);
            bmDrag = null;
          }
          return;
        }
        if (d < 6) return;
        begin();
        if (!bmDrag) return;
      }
      e.preventDefault();
      place();
    });
    document.addEventListener('touchmove', (e) => bmDrag && bmDrag.on && e.preventDefault(), { passive: false });
    panel.addEventListener('dragstart', (e) => e.target.closest('[data-bm-drag]') && e.preventDefault());
    const end = () => {
      if (!bmDrag) return;
      clearTimeout(bmDrag.timer);
      const d = bmDrag;
      bmDrag = null;
      if (!d.on) return;
      bmSuppressClick = true;
      setTimeout(() => (bmSuppressClick = false), 60);
      const t = targetAt(d.x, d.y);
      d.ghost.remove();
      d.src.classList.remove('bm-ghosting');
      document.body.classList.remove('bm-dragging');
      clearHot();
      if (t && t.dataset.bmDropFolder) bmMove(d.id, t.dataset.bmDropFolder);
      else if (t && t.dataset.noteId) bmAttach(d.id, t.dataset.noteId);
      else if (t && t.dataset.bmDropTile && t.dataset.bmDropTile !== d.id) bmReorder(d.id, t.dataset.bmDropTile);
      else renderBookmarks();
    };
    document.addEventListener('pointerup', end);
    document.addEventListener('pointercancel', end);
    document.addEventListener(
      'click',
      (e) => {
        if (bmSuppressClick) {
          e.preventDefault();
          e.stopPropagation();
        }
      },
      true
    );

    // ---- resize from the inner edge, move with the ⠿ grip ----
    const rz = $('bmResize');
    let rs = null;
    rz.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      rz.setPointerCapture(e.pointerId);
      rz.classList.add('bm-on');
      rs = { x: e.clientX, y: e.clientY, w: panel.offsetWidth, h: panel.offsetHeight };
    });
    rz.addEventListener('pointermove', (e) => {
      if (!rs) return;
      if (bmMobile()) {
        bmUi.height = clamp(rs.h - (e.clientY - rs.y), 220, innerHeight - 160);
        $('bmSizeTag').textContent = `${Math.round(bmUi.height)} px tall`;
      } else {
        const dx = e.clientX - rs.x;
        bmUi.width = clamp(bmUi.dock === 'left' ? rs.w + dx : rs.w - dx, 320, Math.round(innerWidth * 0.7));
        $('bmSizeTag').textContent = `${Math.round(bmUi.width)} px wide`;
      }
      applyBmLayout();
    });
    const rsEnd = () => {
      if (!rs) return;
      rs = null;
      rz.classList.remove('bm-on');
      saveBmUi();
      scheduleLinks();
    };
    rz.addEventListener('pointerup', rsEnd);
    rz.addEventListener('pointercancel', rsEnd);
    rz.addEventListener('dblclick', () => {
      bmUi.width = 0;
      bmUi.height = 0;
      saveBmUi();
      applyBmLayout();
      showToast('Panel size reset');
    });
    rz.addEventListener('keydown', (e) => {
      const k = { ArrowLeft: 1, ArrowRight: -1 }[e.key];
      if (!k || bmMobile()) return;
      e.preventDefault();
      bmUi.width = clamp(panel.offsetWidth + (bmUi.dock === 'left' ? -k : k) * 24, 320, Math.round(innerWidth * 0.7));
      saveBmUi();
      applyBmLayout();
    });
    const grip = $('bmGrip');
    let dk = null;
    grip.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      grip.setPointerCapture(e.pointerId);
      dk = { x: e.clientX, on: false, left: bmUi.dock === 'left' };
    });
    grip.addEventListener('pointermove', (e) => {
      if (!dk) return;
      if (!dk.on && Math.abs(e.clientX - dk.x) < 8) return;
      dk.on = true;
      document.body.classList.add('bm-docking');
      dk.left = e.clientX < innerWidth / 2;
      $('bmDockL').classList.toggle('bm-hot', dk.left);
      $('bmDockR').classList.toggle('bm-hot', !dk.left);
    });
    const dkEnd = () => {
      if (!dk) return;
      const d = dk;
      dk = null;
      document.body.classList.remove('bm-docking');
      if (!d.on) return;
      const next = d.left ? 'left' : 'right';
      if (next !== bmUi.dock) showToast(d.left ? 'Bookmarks moved to the left' : 'Bookmarks moved to the right');
      bmUi.dock = next;
      saveBmUi();
      applyBmLayout();
    };
    grip.addEventListener('pointerup', dkEnd);
    grip.addEventListener('pointercancel', dkEnd);
    addEventListener('resize', applyBmLayout);
    applyBmLayout();
    renderBookmarks();
  }

  // ==================== NOTE BOOKMARKS BOX (in the note editor, between the text and the files) ====================
  /**
   * A note's bookmarks are the ids in note.bookmarks (added with the box, synced per note) plus any bookmark
   * saved "onto" the note from the Chrome bubble or the iPhone share sheet (bookmark.note points at it).
   */
  function noteMarks(note, boardId = boardsIndex.activeId) {
    if (!bookmarks || !note) return [];
    const out = [];
    const seen = new Set();
    for (const id of note.bookmarks || []) {
      const m = bmGet(id);
      if (m && !seen.has(m.id)) {
        seen.add(m.id);
        out.push(m);
      }
    }
    for (const m of bookmarks.marks) {
      if (!seen.has(m.id) && m.note && m.note.noteId === note.id && m.note.boardId === boardId) {
        seen.add(m.id);
        out.push(m);
      }
    }
    return out;
  }
  const urlKey = (u) => {
    try {
      const x = new URL(u);
      return `${x.hostname.replace(/^www\./, '').toLowerCase()}${x.pathname.replace(/\/+$/, '')}${x.search}`;
    } catch (_) {
      return String(u || '');
    }
  };
  /** "pricing sheet https://acme.com/p" → { url, title: 'pricing sheet' }. Also accepts a bare acme.com/p. */
  function parseLinkInput(text) {
    const t = String(text || '').trim();
    const m = t.match(/https?:\/\/[^\s<>"]+|(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s<>"]*)?/i);
    if (!m) return null;
    const raw = m[0].replace(/[),.;!?]+$/, '');
    const url = safeHttpUrl(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    if (!url || !domainOf(url) || /@/.test(t.slice(Math.max(0, m.index - 1), m.index + 1))) return null;
    const title = `${t.slice(0, m.index)} ${t.slice(m.index + m[0].length)}`.replace(/\s+/g, ' ').trim();
    return { url, title };
  }
  const pinFor = (note) => ({ boardId: boardsIndex.activeId, noteId: note.id, title: note.title || deriveTitle(note.body) || 'note' });

  function addMarkToNote(note, m, { quiet = false } = {}) {
    if (!note || !m) return;
    if (noteMarks(note).some((x) => x.id === m.id)) {
      if (!quiet) showToast('That bookmark is already on this note');
      return;
    }
    note.bookmarks = cleanIdList([...(note.bookmarks || []), m.id]);
    touch(note, 'bookmarks');
    changed();
    refreshCard(note.id);
    if (!m.note || (m.note.boardId === boardsIndex.activeId && !findNote(m.note.noteId))) {
      m.note = pinFor(note);
      m.updatedAt = Date.now();
      bmChanged();
    } else renderBookmarks();
    renderNoteBookmarks();
    if (!quiet) showToast(`🔖 Added “${toTwentyCharSnippet(m.title)}” to this note`);
  }

  function removeMarkFromNote(note, id) {
    const m = bmGet(id);
    let did = false;
    if ((note.bookmarks || []).includes(id)) {
      note.bookmarks = note.bookmarks.filter((x) => x !== id);
      touch(note, 'bookmarks');
      changed();
      refreshCard(note.id);
      did = true;
    }
    if (m && m.note && m.note.noteId === note.id) {
      // point the bookmark at another note it's on (on this board), or at none
      const other = state.notes.find((n) => n.id !== note.id && (n.bookmarks || []).includes(id));
      m.note = other ? pinFor(other) : null;
      m.updatedAt = Date.now();
      bmChanged();
      did = true;
    }
    renderNoteBookmarks();
    if (did) showToast(`Took “${toTwentyCharSnippet(m ? m.title : 'bookmark')}” off this note (still saved)`, { label: 'Undo', onClick: () => History.undo() });
  }

  function newMarkForNote(note, { url, title }) {
    const existing = bookmarks.marks.find((x) => urlKey(x.url) === urlKey(url));
    if (existing) {
      addMarkToNote(note, existing, { quiet: true });
      showToast(`🔖 Already saved as “${toTwentyCharSnippet(existing.title)}” — added to this note`);
      return;
    }
    const now = Date.now();
    const m = { id: uid('bm'), title: (title || domainOf(url)).slice(0, 300), url, pageTitle: '', folder: BM_INBOX, tags: [], note: pinFor(note), order: now, createdAt: now, updatedAt: now };
    bookmarks.marks.unshift(m);
    note.bookmarks = cleanIdList([...(note.bookmarks || []), m.id]);
    touch(note, 'bookmarks');
    changed();
    refreshCard(note.id);
    bmChanged();
    renderNoteBookmarks();
    showToast('🔖 Saved in To sort — pick its folder below');
  }

  async function fileMarkInFolder(id, value, select) {
    if (value !== '__new') return bmMove(id, value);
    const name = await promptDialog({ title: 'New folder', message: 'Name the folder for this bookmark.', value: '', placeholder: 'e.g. Suppliers', okLabel: 'Create Folder' });
    const v = (name || '').trim().replace(/\s+/g, ' ');
    if (!v) {
      if (select) select.value = bmFolderOf(bmGet(id) || { folder: BM_INBOX });
      return;
    }
    let f = bookmarks.folders.find((x) => x.name.toLowerCase() === v.toLowerCase());
    if (!f) {
      const now = Date.now();
      const i = bookmarks.folders.length;
      f = { id: uid('fld'), name: v.slice(0, 40), color: BM_COLORS[i % BM_COLORS.length], icon: BM_ICONS[i % BM_ICONS.length], createdAt: now, updatedAt: now };
      bookmarks.folders.push(f);
    }
    const m = bmGet(id);
    if (m) {
      m.folder = f.id;
      m.updatedAt = Date.now();
    }
    await bmChanged();
    showToast(`Filed in ${f.name}`);
  }

  // ---- the box ----
  let nbmActive = -1;
  let nbmOptions = []; // [{kind:'add'|'new', id?, link?}]

  function renderNoteBookmarks() {
    const box = $('modalBookmarksBox');
    if (!box) return;
    const note = findNote(activeModalNoteId);
    if (!note || !bookmarks) return;
    const marks = noteMarks(note);
    $('modalBmCount').textContent = marks.length;
    $('modalBmCount').classList.toggle('nbm-zero', !marks.length);
    const rows = $('nbmRows');
    if (!marks.length) {
      rows.innerHTML = `<div class="nbm-empty">No bookmarks on this note yet. Pick a saved one above, or paste a link to save a new one.</div>`;
    } else {
      const folderOpts = (cur) =>
        bookmarks.folders.map((f) => `<option value="${bmEsc(f.id)}"${f.id === cur ? ' selected' : ''}>${bmEsc(`${f.icon} ${f.name}`)}</option>`).join('') + `<option value="__new">＋ New folder…</option>`;
      rows.innerHTML = marks
        .map((m) => {
          const d = domainOf(m.url);
          const fid = bmFolderOf(m);
          return `<div class="nbm-row" data-nbm-row="${bmEsc(m.id)}">${bmFav(m, 'bm-fav nbm-fav')}<div class="nbm-min"><a class="nbm-title" href="${bmEsc(m.url)}" target="_blank" rel="noopener noreferrer" title="${bmEsc(m.url)}">${bmEsc(m.title)}</a><div class="nbm-meta">${bmEsc(d)}</div></div>
            <label class="nbm-fold" title="Folder"><span class="bm-sw" style="background:${bmF(fid).color}"></span><select data-nbm-folder="${bmEsc(m.id)}" aria-label="Folder for ${bmEsc(m.title)}">${folderOpts(fid)}</select></label>
            <button type="button" class="nbm-x" data-nbm-remove="${bmEsc(m.id)}" title="Take off this note (stays in your bookmarks)" aria-label="Take ${bmEsc(m.title)} off this note">✕</button></div>`;
        })
        .join('');
    }
    if (!$('nbmList').classList.contains('hidden')) renderNbmList();
  }

  function nbmSetOpen(open) {
    const list = $('nbmList');
    list.classList.toggle('hidden', !open);
    $('nbmInput').setAttribute('aria-expanded', String(open));
    $('nbmCombo').classList.toggle('nbm-open', open);
    if (open) renderNbmList();
    else {
      nbmActive = -1;
      $('nbmInput').removeAttribute('aria-activedescendant');
    }
  }

  function renderNbmList() {
    const note = findNote(activeModalNoteId);
    if (!note || !bookmarks) return;
    const q = $('nbmInput').value.trim();
    const ql = q.toLowerCase();
    const onNote = new Set(noteMarks(note).map((m) => m.id));
    const link = parseLinkInput(q);
    const sameUrl = link ? bookmarks.marks.find((m) => urlKey(m.url) === urlKey(link.url)) : null;
    const hit = (m) => !ql || `${m.title} ${m.pageTitle} ${m.url} ${m.tags.join(' ')} ${bmF(m.folder).name}`.toLowerCase().includes(ql) || (sameUrl && sameUrl.id === m.id);
    const avail = bookmarks.marks.filter((m) => !onNote.has(m.id) && hit(m));
    nbmOptions = [];
    let html = '';
    if (link && !sameUrl) {
      nbmOptions.push({ kind: 'new', link });
      html += `<button type="button" role="option" id="nbmOpt0" class="nbm-opt nbm-new" data-nbm-i="0"><span class="nbm-plus">＋</span><span class="nbm-min"><span class="nbm-otitle">Save as a new bookmark</span><span class="nbm-meta">${bmEsc(link.title ? `${link.title} · ` : '')}${bmEsc(domainOf(link.url) + new URL(link.url).pathname.replace(/\/$/, ''))}</span></span></button>`;
    }
    for (const f of bookmarks.folders) {
      const inF = avail.filter((m) => bmFolderOf(m) === f.id);
      if (!inF.length) continue;
      html += `<div class="nbm-grp" role="presentation"><span class="bm-sw" style="background:${f.color}"></span>${bmEsc(`${f.icon} ${f.name}`)}</div>`;
      for (const m of inF) {
        const i = nbmOptions.length;
        nbmOptions.push({ kind: 'add', id: m.id });
        html += `<button type="button" role="option" id="nbmOpt${i}" class="nbm-opt" data-nbm-i="${i}">${bmFav(m, 'bm-fav nbm-fav')}<span class="nbm-min"><span class="nbm-otitle">${bmHlIn(m.title, q)}</span><span class="nbm-meta">${bmHlIn(domainOf(m.url), q)}${m.note && m.note.noteId !== note.id ? ` · 📌 ${bmEsc(m.note.title || 'a note')}` : ''}</span></span></button>`;
      }
    }
    if (!nbmOptions.length) {
      html += `<div class="nbm-none">${
        !bookmarks.marks.length
          ? 'No saved bookmarks yet — paste a link here to save your first one.'
          : sameUrl && onNote.has(sameUrl.id)
            ? 'That link is already on this note.'
            : q
              ? `No saved bookmark matches “${bmEsc(q)}”. Paste a full link (https://…) to save a new one.`
              : 'Every saved bookmark is already on this note.'
      }</div>`;
    }
    const list = $('nbmList');
    list.innerHTML = html;
    if (nbmActive >= nbmOptions.length) nbmActive = nbmOptions.length - 1;
    if (q && nbmActive < 0 && nbmOptions.length) nbmActive = 0;
    paintNbmActive();
  }
  const bmHlIn = (s, q) => {
    const e = bmEsc(s);
    if (!q) return e;
    const k = bmEsc(q).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return e.replace(new RegExp(k, 'gi'), (x) => `<mark>${x}</mark>`);
  };
  function paintNbmActive() {
    const list = $('nbmList');
    list.querySelectorAll('.nbm-opt').forEach((b) => b.setAttribute('aria-selected', String(Number(b.dataset.nbmI) === nbmActive)));
    const cur = $(`nbmOpt${nbmActive}`);
    if (cur) {
      $('nbmInput').setAttribute('aria-activedescendant', cur.id);
      cur.scrollIntoView({ block: 'nearest' });
    } else $('nbmInput').removeAttribute('aria-activedescendant');
  }
  function pickNbm(i) {
    const note = findNote(activeModalNoteId);
    const o = nbmOptions[i];
    if (!note || !o) return;
    if (o.kind === 'new') newMarkForNote(note, o.link);
    else addMarkToNote(note, bmGet(o.id));
    $('nbmInput').value = '';
    nbmSetOpen(false);
  }

  function initNoteBookmarks() {
    const input = $('nbmInput');
    if (!input) return;
    if (window.matchMedia && matchMedia('(max-width: 640px)').matches) input.placeholder = 'Pick a bookmark or paste a link';
    input.addEventListener('focus', () => nbmSetOpen(true));
    input.addEventListener('input', () => {
      nbmActive = -1;
      nbmSetOpen(true);
    });
    input.addEventListener('keydown', (e) => {
      const open = !$('nbmList').classList.contains('hidden');
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (!open) return nbmSetOpen(true);
        if (!nbmOptions.length) return;
        nbmActive = (nbmActive + (e.key === 'ArrowDown' ? 1 : -1) + nbmOptions.length) % nbmOptions.length;
        paintNbmActive();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        if (open && nbmActive >= 0) pickNbm(nbmActive);
        else if (open && nbmOptions.length === 1) pickNbm(0);
      } else if (e.key === 'Escape') {
        if (open || input.value) {
          e.preventDefault();
          e.stopPropagation(); // don't close the note
          input.value = '';
          nbmSetOpen(false);
        }
      } else if (e.key === 'Tab') nbmSetOpen(false);
    });
    $('nbmToggle').addEventListener('click', () => {
      const open = $('nbmList').classList.contains('hidden');
      nbmSetOpen(open);
      if (open) input.focus({ preventScroll: true });
    });
    // keep focus in the input while tapping an option, then pick it
    $('nbmList').addEventListener('pointerdown', (e) => e.target.closest('.nbm-opt') && e.preventDefault());
    $('nbmList').addEventListener('click', (e) => {
      const b = e.target.closest('.nbm-opt');
      if (b) pickNbm(Number(b.dataset.nbmI));
    });
    document.addEventListener('pointerdown', (e) => {
      if (!$('nbmCombo').contains(e.target)) nbmSetOpen(false);
    });
    const rows = $('nbmRows');
    rows.addEventListener('click', (e) => {
      const x = e.target.closest('[data-nbm-remove]');
      const note = findNote(activeModalNoteId);
      if (x && note) removeMarkFromNote(note, x.dataset.nbmRemove);
    });
    rows.addEventListener('change', (e) => {
      const s = e.target.closest('[data-nbm-folder]');
      if (s) fileMarkInFolder(s.dataset.nbmFolder, s.value, s);
    });
  }

  /** The bookmark library changed: refresh the open editor's box and any card showing those bookmarks. */
  let nbmLibSig = '';
  let nbmLibNotes = new Set();
  function onBookmarkLibraryChange() {
    scheduleSections();
    if (!bookmarks || !state) return;
    const sig = JSON.stringify([boardsIndex.activeId, bookmarks.marks.map((m) => [m.id, m.title, m.url, m.folder, m.note && m.note.boardId, m.note && m.note.noteId])]);
    if (sig === nbmLibSig) return;
    nbmLibSig = sig;
    if (activeModalNoteId) renderNoteBookmarks();
    const now = new Set();
    bookmarks.marks.forEach((m) => m.note && m.note.boardId === boardsIndex.activeId && now.add(m.note.noteId));
    state.notes.forEach((n) => (n.bookmarks || []).length && now.add(n.id));
    if (!currentDrag) new Set([...nbmLibNotes, ...now]).forEach((id) => findNote(id) && refreshCard(id));
    nbmLibNotes = now;
  }

  // ==================== THEMES (theme packs: swap the whole look like a wallpaper) ====================
  /*
   * The base look (Soft) is CSS driven by --sb-* variables ("slots"). A theme pack is a .sbtheme file (a zip with
   * theme.json + its pictures) or a .json file that fills some slots; anything it leaves out falls back to Soft.
   * No code and no raw CSS are accepted: only known keys, checked colours and numbers, and image files.
   * Installed packs sync to the notes repo (themes.json + themes/<id>-<rev>.json). The active theme is per device.
   */
  const THEME_FORMAT = 'stickyboard-theme';
  const THEME_MAX_BYTES = 8 * 1024 * 1024;
  const THEME_ASSET_MAX = 5 * 1024 * 1024;
  const SOFT_ID = 'soft';
  let themeIndex = { list: [], deleted: {} }; // synced as themes.json
  let themeUi = { active: SOFT_ID }; // this device only (kv theme_ui)
  const themeBodies = new Map(); // id -> { id, rev, manifest, assets, userImage }
  let activeTheme = null; // { manifest, body } in use, or null for Soft

  const T_VAR = { canvas: 'canvas', surface: 'surface', ink: 'ink', muted: 'muted', line: 'line', accent: 'accent', accentInk: 'accent-ink', accentSoft: 'accent-soft', accentSoftInk: 'accent-soft-ink', bar: 'bar', side: 'side', panel: 'panel', chip: 'chip', cardInk: 'card-ink', cardBody: 'card-body', string: 'string', stringAlt: 'string-alt', pin: 'pin', urgent: 'urgent', soon: 'soon', normal: 'normal', info: 'info', pattern: 'pattern' };
  const isColor = (v) => typeof v === 'string' && (/^#[0-9a-f]{3,8}$/i.test(v) || /^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(,\s*(0|1|0?\.\d+)\s*)?\)$/i.test(v) || v === 'transparent');
  const isShadow = (v) => typeof v === 'string' && v.length <= 240 && /^[#\w\s.,()%-]+$/.test(v) && !/url|expression|var|attr|image/i.test(v);
  const isDataImage = (v) => typeof v === 'string' && v.length < THEME_ASSET_MAX * 1.4 && /^data:image\/(svg\+xml|png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(v);
  const tNum = (v, lo, hi, d) => (v != null && v !== '' && Number.isFinite(+v) ? clamp(+v, lo, hi) : d);
  const tPick = (v, list, d) => (list.includes(v) ? v : d);
  const tText = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, n);
  const tMark = (v) => [...tText(v, 24).replace(/["'\;{}]/g, '')].slice(0, 4).join('');
  const themeSlug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);

  /** Check a pack and keep only what the app understands. Throws a plain-English Error when something is wrong. */
  function sanitizeTheme(raw, assets = {}) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('theme.json is missing or isn’t valid');
    if (raw.format && !String(raw.format).startsWith(THEME_FORMAT)) throw new Error('That file isn’t a StickyBoard theme pack');
    const name = tText(raw.name, 40) || 'Theme';
    let id = themeSlug(raw.id) || themeSlug(name) || 'theme';
    if (id === SOFT_ID) id = 'soft-pack';
    const used = new Set();
    const asset = (ref, what) => {
      if (ref == null || ref === '') return null;
      const key = String(ref).replace(/^\.?\//, '');
      if (!isDataImage(assets[key])) throw new Error(`theme.json uses “${key}” for ${what}, but that picture isn’t in the pack`);
      used.add(key);
      return key;
    };
    const t = raw.tokens && typeof raw.tokens === 'object' ? raw.tokens : {};
    const tokens = {};
    for (const k of Object.keys(T_VAR)) if (isColor(t[k])) tokens[k] = t[k];
    if (t.radiusCard != null) tokens.radiusCard = tNum(t.radiusCard, 0, 40, 22);
    if (t.radiusControl != null) tokens.radiusControl = tNum(t.radiusControl, 0, 999, 999);
    if (isShadow(t.cardShadow)) tokens.cardShadow = t.cardShadow;
    if (t.stringWidth != null) tokens.stringWidth = tNum(t.stringWidth, 1, 10, 2.5);
    const b = raw.background && typeof raw.background === 'object' ? raw.background : {};
    const background = {
      image: b.image === 'user' ? 'user' : asset(b.image, 'the background'),
      fallback: b.image === 'user' ? asset(b.fallback, 'the background shown until a photo is picked') : null,
      size: tPick(b.size, ['cover', 'tile', 'contain'], 'cover'),
      tile: tNum(b.tile, 24, 1600, 360),
      dim: tNum(b.dim, 0, 0.85, 0),
      blur: tNum(b.blur, 0, 30, 0),
      pattern: tPick(b.pattern, ['none', 'dots', 'grid'], 'none'),
      userHint: tText(b.userHint, 80),
    };
    const n = raw.notes && typeof raw.notes === 'object' ? raw.notes : {};
    const urgency = {};
    for (const u of URGENCY_ORDER) {
      const x = (n.urgency && n.urgency[u]) || {};
      urgency[u] = { label: tText(x.label, 12).toUpperCase(), mark: tMark(x.mark), markImage: asset(x.markImage, `the ${u} mark`) };
      if (isColor(x.color)) tokens[u] = x.color;
    }
    const notes = { style: tPick(n.style, ['card', 'stamp', 'glass', 'neon'], 'card'), fill: tPick(n.fill, ['tint', 'surface'], 'tint'), glass: tNum(n.glass, 0.15, 0.95, 0.62), urgency };
    const st = raw.strings && typeof raw.strings === 'object' ? raw.strings : {};
    const strings = { style: tPick(st.style, ['line', 'dashed', 'glow', 'airmail', 'sprite'], 'line'), sprite: asset(st.sprite, 'the string picture'), size: tNum(st.size, 6, 64, 18), spacing: tNum(st.spacing, 4, 96, 16), alternate: !!st.alternate, arrow: st.arrow !== false };
    if (strings.style === 'sprite' && !strings.sprite) strings.style = 'line';
    const manifest = {
      format: `${THEME_FORMAT}@1`, id, name, version: tText(raw.version, 16) || '1.0', author: tText(raw.author, 60), description: tText(raw.description, 240),
      mode: tPick(raw.mode, ['light', 'dark', 'any'], 'any'), preview: asset(raw.preview, 'the preview picture'),
      tokens, background, notes, strings,
      columns: { style: tPick((raw.columns || {}).style, ['pill', 'line', 'plain'], 'pill') },
      surfaces: { glass: !!(raw.surfaces || {}).glass },
    };
    const kept = {};
    for (const k of used) kept[k] = assets[k];
    return { manifest, assets: kept };
  }

  // ---------- reading a pack file (.sbtheme / .zip / .json) ----------
  const ASSET_TYPES = { svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
  const bytesToDataUrl = (bytes, type) =>
    new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(r.result);
      r.onerror = () => rej(new Error('Couldn’t read a picture in the pack'));
      r.readAsDataURL(new Blob([bytes], { type }));
    });
  async function readZip(buf) {
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    let eocd = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error('That zip file looks damaged');
    const count = dv.getUint16(eocd + 10, true);
    if (count > 400) throw new Error('That pack has too many files');
    let p = dv.getUint32(eocd + 16, true);
    const out = new Map();
    for (let k = 0; k < count; k++) {
      if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('That zip file looks damaged');
      const method = dv.getUint16(p + 10, true);
      const csize = dv.getUint32(p + 20, true);
      const usize = dv.getUint32(p + 24, true);
      const nlen = dv.getUint16(p + 28, true);
      const xlen = dv.getUint16(p + 30, true);
      const clen = dv.getUint16(p + 32, true);
      const lho = dv.getUint32(p + 42, true);
      const name = new TextDecoder().decode(buf.subarray(p + 46, p + 46 + nlen)).replace(/\\/g, '/');
      p += 46 + nlen + xlen + clen;
      if (name.endsWith('/') || usize > THEME_ASSET_MAX * 2 || name.includes('__MACOSX') || /(^|\/)\./.test(name)) continue;
      const start = lho + 30 + dv.getUint16(lho + 26, true) + dv.getUint16(lho + 28, true);
      const data = buf.subarray(start, start + csize);
      if (method === 0) out.set(name, data);
      else if (method === 8) {
        if (typeof DecompressionStream === 'undefined') throw new Error('This browser can’t open zipped packs; use the .json version of the pack');
        const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
        out.set(name, new Uint8Array(await new Response(stream).arrayBuffer()));
      }
    }
    return out;
  }
  async function readThemeFile(file) {
    if (file.size > THEME_MAX_BYTES) throw new Error(`That pack is ${formatSize(file.size)}; the limit is ${formatSize(THEME_MAX_BYTES)}`);
    const buf = new Uint8Array(await file.arrayBuffer());
    if (!(buf[0] === 0x50 && buf[1] === 0x4b)) {
      let raw;
      try {
        raw = JSON.parse(new TextDecoder().decode(buf));
      } catch (_) {
        throw new Error('Pick a theme pack (.sbtheme, .zip or .json)');
      }
      const assets = {};
      for (const [k, v] of Object.entries((raw && raw.assets) || {})) if (isDataImage(v)) assets[k.replace(/^\.?\//, '')] = v;
      return sanitizeTheme(raw && raw.theme ? raw.theme : raw, assets);
    }
    const files = await readZip(buf);
    const jsonPath = [...files.keys()].filter((f) => /(^|\/)theme\.json$/i.test(f)).sort((a, b) => a.split('/').length - b.split('/').length)[0];
    if (!jsonPath) throw new Error('There’s no theme.json inside that pack');
    const root = jsonPath.slice(0, jsonPath.length - 'theme.json'.length);
    let raw;
    try {
      raw = JSON.parse(new TextDecoder().decode(files.get(jsonPath)));
    } catch (e) {
      throw new Error(`theme.json has a typo: ${e.message}`);
    }
    const assets = {};
    for (const [f, bytes] of files) {
      if (!f.startsWith(root) || f === jsonPath) continue;
      const type = ASSET_TYPES[(f.split('.').pop() || '').toLowerCase()];
      if (type && bytes.length <= THEME_ASSET_MAX) assets[f.slice(root.length)] = await bytesToDataUrl(bytes, type);
    }
    return sanitizeTheme(raw, assets);
  }

  // ---------- storage ----------
  function normalizeThemeIndex(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const list = (Array.isArray(r.list) ? r.list : [])
      .filter((t) => t && themeSlug(t.id) && t.id !== SOFT_ID)
      .map((t) => ({ id: themeSlug(t.id), name: tText(t.name, 40) || 'Theme', version: tText(t.version, 16), rev: Number(t.rev) || 0, addedAt: Number(t.addedAt) || 0, swatch: (Array.isArray(t.swatch) ? t.swatch : []).filter(isColor).slice(0, 4) }))
      .sort((a, b) => a.addedAt - b.addedAt || (a.id < b.id ? -1 : 1));
    return { list, deleted: bmTimes(r.deleted) };
  }
  function mergeThemeIndex(L, R) {
    const deleted = { ...L.deleted };
    for (const [k, t] of Object.entries(R.deleted || {})) deleted[k] = Math.max(deleted[k] || 0, t);
    const m = new Map();
    for (const t of [...L.list, ...R.list]) {
      const p = m.get(t.id);
      if (!p || t.rev > p.rev) m.set(t.id, t);
    }
    const list = [...m.values()].filter((t) => {
      const d = deleted[t.id];
      if (d && d >= t.rev) return false;
      if (d) delete deleted[t.id];
      return true;
    });
    return normalizeThemeIndex({ list, deleted });
  }
  const themeShared = (x) => ({ list: x.list, deleted: x.deleted });
  const themeFilePath = (t) => `themes/${t.id}-${t.rev}.json`;
  const swatchOf = (m) => [m.tokens.canvas || '#EEF1F7', m.tokens.accent || '#5B5BD6', m.tokens.urgent || '#F43F5E', m.tokens.surface || '#FFFFFF'];

  async function loadThemeBody(id) {
    if (themeBodies.has(id)) return themeBodies.get(id);
    const b = await DB.get('kv', `themepack:${id}`).catch(() => null);
    if (b && b.manifest) themeBodies.set(id, b);
    return b && b.manifest ? b : null;
  }
  async function saveThemeBody(body) {
    themeBodies.set(body.id, body);
    await DB.put('kv', `themepack:${body.id}`, body);
  }
  async function persistThemeIndex() {
    let merged = themeIndex;
    await DB.update('kv', 'themes', (cur) => (merged = mergeThemeIndex(themeIndex, normalizeThemeIndex(cur)))).catch(() => {});
    themeIndex = merged;
  }
  async function themesChanged() {
    await persistThemeIndex();
    if (tabChannel) tabChannel.postMessage({ type: 'settings-saved', from: TAB_ID });
    Sync.requestSync();
    renderThemeList();
  }
  async function applyThemeIndexFromSync(next) {
    if (JSON.stringify(themeShared(next)) === JSON.stringify(themeShared(themeIndex))) return false;
    themeIndex = next;
    await persistThemeIndex();
    for (const id of Object.keys(themeIndex.deleted)) {
      themeBodies.delete(id);
      DB.del('kv', `themepack:${id}`).catch(() => {});
    }
    if (themeUi.active !== SOFT_ID && !themeIndex.list.some((t) => t.id === themeUi.active)) await setActiveTheme(SOFT_ID, { quiet: true });
    renderThemeList();
    return true;
  }
  /** Called by sync with a pack body it downloaded (checked again here). */
  async function receiveThemeBody(entry, data) {
    const { manifest, assets } = sanitizeTheme(data && data.manifest, (data && data.assets) || {});
    await saveThemeBody({ id: entry.id, rev: entry.rev, manifest: { ...manifest, id: entry.id }, assets, userImage: isDataImage(data.userImage) ? data.userImage : null });
    if (themeUi.active === entry.id) await applyActiveTheme();
    renderThemeList();
  }
  async function loadThemes() {
    themeIndex = normalizeThemeIndex(await DB.get('kv', 'themes').catch(() => null));
    const ui = await DB.get('kv', 'theme_ui').catch(() => null);
    themeUi = { active: ui && typeof ui.active === 'string' ? ui.active : SOFT_ID };
    await applyActiveTheme({ render: false });
  }

  // ---------- installing, removing, photos ----------
  async function installThemePack(file) {
    const { manifest, assets } = await readThemeFile(file);
    const prev = themeIndex.list.find((t) => t.id === manifest.id);
    const old = prev ? await loadThemeBody(manifest.id) : null;
    const rev = Math.max(Date.now(), prev ? prev.rev + 1 : 0);
    await saveThemeBody({ id: manifest.id, rev, manifest, assets, userImage: old ? old.userImage : null });
    themeIndex.list = [...themeIndex.list.filter((t) => t.id !== manifest.id), { id: manifest.id, name: manifest.name, version: manifest.version, rev, addedAt: prev ? prev.addedAt : rev, swatch: swatchOf(manifest) }];
    delete themeIndex.deleted[manifest.id];
    await themesChanged();
    return { manifest, replaced: !!prev };
  }
  async function removeThemePack(id) {
    const t = themeIndex.list.find((x) => x.id === id);
    if (!t) return;
    themeIndex.list = themeIndex.list.filter((x) => x.id !== id);
    themeIndex.deleted[id] = Math.max(Date.now(), t.rev + 1);
    themeBodies.delete(id);
    await DB.del('kv', `themepack:${id}`).catch(() => {});
    if (themeUi.active === id) await setActiveTheme(SOFT_ID, { quiet: true });
    await themesChanged();
  }
  /** Shrink a photo so packs stay small enough to sync (longest side 2200 px, JPEG). */
  async function photoToDataUrl(file) {
    if (!/^image\//.test(file.type)) throw new Error('Pick a photo');
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((res, rej) => {
        const i = new Image();
        i.onload = () => res(i);
        i.onerror = () => rej(new Error('That photo couldn’t be opened'));
        i.src = url;
      });
      const s = Math.min(1, 2200 / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * s);
      c.height = Math.round(img.naturalHeight * s);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      return c.toDataURL('image/jpeg', 0.84);
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  async function setThemePhoto(id, file) {
    const body = await loadThemeBody(id);
    const t = themeIndex.list.find((x) => x.id === id);
    if (!body || !t) return;
    const userImage = file ? await photoToDataUrl(file) : null;
    const rev = Math.max(Date.now(), t.rev + 1);
    await saveThemeBody({ ...body, rev, userImage });
    t.rev = rev;
    await themesChanged();
    if (themeUi.active === id) await applyActiveTheme();
  }
  async function setActiveTheme(id, { quiet = false } = {}) {
    themeUi.active = id === SOFT_ID || themeIndex.list.some((t) => t.id === id) ? id : SOFT_ID;
    await DB.put('kv', 'theme_ui', themeUi).catch(() => {});
    await applyActiveTheme();
    renderThemeList();
    if (!quiet) showToast(`🎨 Theme: ${themeUi.active === SOFT_ID ? 'Soft' : (themeIndex.list.find((t) => t.id === themeUi.active) || {}).name}`);
  }

  // ---------- applying ----------
  const themeUrgency = (u) => (activeTheme && activeTheme.manifest.notes.urgency[u]) || {};
  const themeStrings = () => {
    if (!activeTheme) return { style: 'line', arrow: true };
    const s = activeTheme.manifest.strings;
    return { ...s, spriteUrl: s.sprite ? activeTheme.body.assets[s.sprite] : null };
  };
  const themeForcedMode = () => (activeTheme && activeTheme.manifest.mode !== 'any' ? activeTheme.manifest.mode : null);
  function themeCss(m, body) {
    const v = [];
    for (const [k, val] of Object.entries(m.tokens)) if (T_VAR[k]) v.push(`--sb-${T_VAR[k]}:${val}`);
    if (m.tokens.radiusCard != null) v.push(`--sb-r-card:${m.tokens.radiusCard}px`);
    if (m.tokens.radiusControl != null) v.push(`--sb-r-ctl:${m.tokens.radiusControl}px`);
    if (m.tokens.cardShadow) v.push(`--sb-card-shadow:${m.tokens.cardShadow}`);
    if (m.tokens.stringWidth) v.push(`--sb-string-w:${m.tokens.stringWidth}px`);
    v.push(`--sb-glass:${m.notes.glass}`, `--sb-bg-dim:${m.background.dim}`, `--sb-bg-blur:${m.background.blur}px`, `--sb-bg-tile:${m.background.tile}px`);
    const bg = m.background.image === 'user' ? body.userImage || (m.background.fallback && body.assets[m.background.fallback]) : m.background.image ? body.assets[m.background.image] : null;
    if (isDataImage(bg)) v.push(`--sb-bg-image:url("${bg}")`);
    let css = `html.th-pack{${v.join(';')}}`;
    for (const u of URGENCY_ORDER) {
      const x = m.notes.urgency[u];
      const img = x.markImage && body.assets[x.markImage];
      css += `html.th-pack .note-card[data-urgency=${u}]{--mark:"${img ? '' : x.mark || ''}";--mark-img:${isDataImage(img) ? `url("${img}")` : 'none'}}`;
    }
    return css;
  }
  async function applyActiveTheme({ render = true } = {}) {
    const root = document.documentElement;
    let next = null;
    if (themeUi.active !== SOFT_ID) {
      const body = await loadThemeBody(themeUi.active);
      if (body) next = { manifest: body.manifest, body };
    }
    activeTheme = next;
    [...root.classList].filter((c) => c.startsWith('th-')).forEach((c) => root.classList.remove(c));
    let style = $('sbThemeStyle');
    if (!next) {
      if (style) style.textContent = '';
    } else {
      const m = next.manifest;
      if (!style) {
        style = document.createElement('style');
        style.id = 'sbThemeStyle';
        document.head.appendChild(style);
      }
      style.textContent = themeCss(m, next.body);
      const hasBg = m.background.image === 'user' ? !!(next.body.userImage || m.background.fallback) : !!m.background.image;
      ['th-pack', `th-notes-${m.notes.style}`, `th-fill-${m.notes.fill}`, `th-strings-${m.strings.style}`, `th-cols-${m.columns.style}`, `th-pattern-${m.background.pattern}`, m.surfaces.glass && 'th-glass', hasBg && 'th-bg', hasBg && `th-bg-${m.background.size}`]
        .filter(Boolean)
        .forEach((c) => root.classList.add(c));
    }
    if (state) {
      applyTheme();
      if (render) {
        renderNotes();
        scheduleLinks();
      }
    }
  }

  // ---------- Settings → Themes ----------
  function themeCardHTML(id, name, swatch, sub, isActive, extra = '', picture = null) {
    const [canvas, accent, urgent, surface] = swatch;
    const bg = isDataImage(picture) ? `background-color:${canvas};background-image:url('${picture}')` : `background:${canvas}`;
    return `<div class="th-card${isActive ? ' th-on' : ''}" data-theme-card="${bmEsc(id)}">
      <button type="button" class="th-pick" data-theme-pick="${bmEsc(id)}" aria-pressed="${isActive}" aria-label="Use the ${bmEsc(name)} theme">
        <span class="th-prev" style="${bg}"><i style="background:${surface};border-color:${urgent}"></i><i style="background:${surface};border-color:${accent}"></i><b style="background:${accent}"></b></span>
        <span class="th-name">${bmEsc(name)}${isActive ? ' <em>✓ In use</em>' : ''}</span><span class="th-sub">${bmEsc(sub)}</span></button>${extra}</div>`;
  }
  const themeLoading = new Set();
  function renderThemeList() {
    const box = $('themeList');
    if (!box) return;
    const cards = [themeCardHTML(SOFT_ID, 'Soft', ['#EEF1F7', '#5B5BD6', '#F43F5E', '#FFFFFF'], 'Built in · follows your dark mode setting', themeUi.active === SOFT_ID)];
    for (const t of themeIndex.list) {
      const body = themeBodies.get(t.id);
      if (!body && !themeLoading.has(t.id)) {
        themeLoading.add(t.id);
        loadThemeBody(t.id).then((b) => b && renderThemeList()).finally(() => themeLoading.delete(t.id));
      }
      const m = body && body.manifest;
      const wantsPhoto = m && m.background.image === 'user';
      const sub = !body ? 'Downloading…' : `${m.mode === 'dark' ? 'Dark' : m.mode === 'light' ? 'Light' : 'Light or dark'}${m.author ? ' · by ' + m.author : ''}${wantsPhoto && !body.userImage ? ' · pick a photo' : ''}`;
      const extra = `<div class="th-acts">${wantsPhoto ? `<button type="button" class="th-act" data-theme-photo="${bmEsc(t.id)}">🖼 ${body.userImage ? 'Change photo' : 'Choose photo'}</button>` : ''}<button type="button" class="th-act" data-theme-remove="${bmEsc(t.id)}" aria-label="Remove the ${bmEsc(t.name)} theme">Remove</button></div>`;
      const pic = m && (m.preview ? body.assets[m.preview] : m.background.image === 'user' ? body.userImage || (m.background.fallback && body.assets[m.background.fallback]) : m.background.image && body.assets[m.background.image]);
      cards.push(themeCardHTML(t.id, t.name, t.swatch.length === 4 ? t.swatch : ['#EEF1F7', '#5B5BD6', '#F43F5E', '#FFFFFF'], sub, themeUi.active === t.id, extra, pic));
    }
    box.innerHTML = cards.join('');
    const lock = themeForcedMode();
    $('themeModeNote').textContent = lock ? `This theme is ${lock}, so the Dark mode switch is set by the theme while it’s in use.` : '';
  }
  function initThemes() {
    $('themeAddBtn').addEventListener('click', () => $('themeFileInput').click());
    $('themeFileInput').addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try {
        const { manifest, replaced } = await installThemePack(file);
        await setActiveTheme(manifest.id, { quiet: true });
        showToast(`🎨 ${replaced ? 'Updated' : 'Added'} “${manifest.name}” and switched to it`);
        if (manifest.background.image === 'user' && !(themeBodies.get(manifest.id) || {}).userImage) setTimeout(() => showToast(`🖼 Tap “Choose photo” on ${manifest.name} to set your picture`), 2600);
      } catch (err) {
        showToast(`⚠️ ${err.message}`, null, 6000);
      }
    });
    let photoFor = null;
    $('themePhotoInput').addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file || !photoFor) return;
      try {
        await setThemePhoto(photoFor, file);
        showToast('🖼 Photo set');
      } catch (err) {
        showToast(`⚠️ ${err.message}`);
      }
    });
    $('themeList').addEventListener('click', async (e) => {
      const pickBtn = e.target.closest('[data-theme-pick]');
      if (pickBtn) return setActiveTheme(pickBtn.dataset.themePick);
      const photo = e.target.closest('[data-theme-photo]');
      if (photo) {
        photoFor = photo.dataset.themePhoto;
        return $('themePhotoInput').click();
      }
      const rm = e.target.closest('[data-theme-remove]');
      if (rm) {
        const t = themeIndex.list.find((x) => x.id === rm.dataset.themeRemove);
        if (t && (await confirmDialog({ title: `Remove “${t.name}”?`, message: 'It disappears from all your devices. You can add the pack file again any time.', okLabel: 'Remove' }))) {
          await removeThemePack(t.id);
          showToast(`Removed “${t.name}”`);
        }
      }
    });
    renderThemeList();
  }

  // ==================== SECTIONS: tabs, pop-ups, Calendar, Files ====================
  /*
   * Notes is the page. Files, Bookmarks and Calendar are each a database of one kind of data (files on notes,
   * saved links, notes with a date). They open as a pop-up over the notes, or expanded to fill the page.
   * Device-only UI state lives in kv/section_ui.
   */
  const SEC_PANEL = { files: 'filesPanel', bookmarks: 'bmPanel', calendar: 'calPanel' };
  let secUi = { open: null, full: { files: false, bookmarks: false, calendar: false }, calScope: 'all', filesScope: 'all', filesView: 'grid', filesSort: 'new', filesKind: 'all' };
  let calWeekOffset = 0;
  let filesQuery = '';
  const ICON_EXPAND = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7"/></svg>';
  const ICON_SHRINK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 14h6v6M20 10h-6V4M14 10l7-7M10 14l-7 7"/></svg>';

  const currentSection = () => (bmUi && bmUi.open ? 'bookmarks' : secUi.open);
  const saveSecUi = () => DB.put('kv', 'section_ui', { ...secUi, open: secUi.open }).catch(() => {});
  async function loadSecUi() {
    const s = await DB.get('kv', 'section_ui').catch(() => null);
    if (s && typeof s === 'object') secUi = { ...secUi, ...s, full: { ...secUi.full, ...(s.full || {}) } };
    if (secUi.open && !['files', 'calendar'].includes(secUi.open)) secUi.open = null;
  }

  function openSection(name) {
    if (name === 'notes') return closeSection();
    if (currentSection() === name) return closeSection(); // tapping an open tab closes it
    if (name === 'bookmarks') {
      secUi.open = null;
      saveSecUi();
      toggleBookmarks(true); // lays everything out
      return;
    }
    if (bmUi.open) {
      bmUi.open = false;
      saveBmUi();
      applyBmLayout();
    }
    secUi.open = name;
    saveSecUi();
    layoutSections();
    renderSection(name);
  }
  function closeSection() {
    if (bmUi.open) {
      bmUi.open = false;
      saveBmUi();
      applyBmLayout();
    }
    secUi.open = null;
    saveSecUi();
    layoutSections();
  }
  function toggleSectionFull(name) {
    secUi.full[name] = !secUi.full[name];
    saveSecUi();
    if (name === 'bookmarks') applyBmLayout();
    layoutSections();
    renderSection(name);
  }

  function layoutSections() {
    const cur = currentSection();
    $('calPanel').classList.toggle('hidden', cur !== 'calendar');
    $('filesPanel').classList.toggle('hidden', cur !== 'files');
    Object.entries(SEC_PANEL).forEach(([s, id]) => $(id).classList.toggle('sec-full', cur === s && !!secUi.full[s]));
    const full = !!(cur && secUi.full[cur]);
    const phone = bmMobile();
    document.body.classList.toggle('sec-page', full);
    document.querySelectorAll('[data-sec]').forEach((b) => {
      const s = b.dataset.sec;
      // desktop: Notes stays lit under an open pop-up; phone: only the open sheet's tab is lit
      const page = full ? s === cur : s === 'notes' && !(phone && cur);
      b.classList.toggle('sec-on', page);
      b.classList.toggle('sec-open', !full && s === cur);
      if (page) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
      if (s !== 'notes') b.setAttribute('aria-expanded', String(s === cur));
    });
    document.querySelectorAll('[data-sec-expand]').forEach((b) => {
      const f = !!secUi.full[b.dataset.secExpand];
      b.innerHTML = f ? ICON_SHRINK : ICON_EXPAND;
      b.title = f ? 'Back to pop-up' : 'Expand to full page';
      b.setAttribute('aria-label', b.title);
    });
    positionFloaters();
  }

  /** Keep the zoom buttons and the trash can clear of an open pop-up (and of the phone tab bar). */
  function positionFloaters() {
    const cur = currentSection();
    const panel = cur && $(SEC_PANEL[cur]);
    const mobile = bmMobile();
    const tabH = mobile ? $('secTabBar').offsetHeight || 0 : 0;
    let right = '';
    let bottom = '';
    let trashLeft = sidebarWidth() ? `${sidebarWidth() + 12}px` : '';
    if (panel && !secUi.full[cur] && !panel.classList.contains('hidden')) {
      if (mobile) bottom = `${panel.offsetHeight + 12 + tabH}px`;
      else if (cur === 'bookmarks' && bmUi.dock === 'left') trashLeft = `${panel.offsetWidth + sidebarWidth() + 24}px`;
      else right = `${panel.offsetWidth + 24}px`;
    }
    $('bmPanel').style.left = cur === 'bookmarks' && bmUi.dock === 'left' && !mobile ? `${sidebarWidth() + 12}px` : '';
    $('zoomControls').style.right = right;
    $('zoomControls').style.bottom = bottom;
    els.trashCan.style.bottom = bottom;
    els.trashCan.style.left = trashLeft;
  }

  function renderSection(name = currentSection()) {
    if (name === 'calendar') renderCalendar();
    else if (name === 'files') renderFiles();
    else if (name === 'bookmarks') renderBookmarks();
  }
  let secTimer = 0;
  /** Something changed: refresh the open pop-up and the tab badges (debounced). */
  function scheduleSections() {
    clearTimeout(secTimer);
    secTimer = setTimeout(() => {
      updateSectionBadges();
      const cur = currentSection();
      if (cur === 'calendar' || cur === 'files') renderSection(cur);
    }, 220);
  }
  function updateSectionBadges() {
    if (!state) return;
    const set = (s, v, hot = false) =>
      document.querySelectorAll(`[data-sec-badge="${s}"]`).forEach((b) => {
        b.textContent = v ? String(v) : '';
        b.classList.toggle('sec-hot', hot && !!v);
      });
    set('files', state.notes.reduce((n, x) => n + x.attachments.length, 0));
    set('bookmarks', bookmarks ? bookmarks.marks.length : 0);
    const end = addDays(startOfDay(Date.now()), 1);
    const due = state.notes.filter((n) => n.due && n.due.at < end && !isDone(n)).length;
    set('calendar', due, true);
    $('boardPickDot').style.background = boardColor(boardsIndex.activeId);
  }

  // ---------- board picker (top bar) ----------
  function openBoardPicker() {
    const m = $('boardPickMenu');
    const counts = (id) => (id === boardsIndex.activeId ? state.notes.length : noteCounts.get(id));
    m.innerHTML =
      boardsIndex.boards
        .map((b) => {
          const on = b.id === boardsIndex.activeId;
          const c = counts(b.id);
          return `<button type="button" role="menuitemradio" aria-checked="${on}" data-pick-board="${bmEsc(b.id)}"><span class="sec-bdot" style="background:${boardColor(b.id)}"></span><span class="sec-mn">${bmEsc(b.name)}</span>${c != null ? `<span class="sec-mc">${c}</span>` : ''}${on ? '<span aria-hidden="true">✓</span>' : ''}</button>`;
        })
        .join('') + '<hr><button type="button" role="menuitem" data-pick-new>＋ New board</button><button type="button" role="menuitem" data-pick-manage>Manage boards…</button>';
    m.classList.remove('hidden');
    $('boardPickBtn').setAttribute('aria-expanded', 'true');
    const first = m.querySelector('[aria-checked="true"]') || m.querySelector('button');
    if (first) first.focus({ preventScroll: true });
  }
  function closeBoardPicker() {
    $('boardPickMenu').classList.add('hidden');
    $('boardPickBtn').setAttribute('aria-expanded', 'false');
  }

  // ---------- dates (startOfDay and fmtTime come from the due-dates code below) ----------
  const addDays = (t, n) => {
    const d = new Date(t);
    d.setDate(d.getDate() + n);
    return d.getTime();
  };
  const mondayOf = (t) => addDays(startOfDay(t), -((new Date(t).getDay() + 6) % 7));
  const isDone = (n) => (n.stickers || []).includes('✅');
  const DOW = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];
  const fmtMD = (t) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  const NOTE_BG = { amber: '#fef3c7', rose: '#ffe4e6', sky: '#e0f2fe', emerald: '#d1fae5', violet: '#ede9fe', slate: '#e2e8f0' };

  /** Notes on the open board, or on every board, read from memory and storage. */
  async function notesEverywhere(scope) {
    const out = state.notes.map((note) => ({ note, boardId: boardsIndex.activeId, active: true }));
    if (scope !== 'all') return out;
    for (const b of boardsIndex.boards) {
      if (b.id === boardsIndex.activeId) continue;
      const s = await loadBoardState(b.id);
      s.notes.forEach((note) => out.push({ note, boardId: b.id, active: false }));
    }
    return out;
  }

  // ---------- Calendar ----------
  let calToken = 0;
  async function renderCalendar() {
    const body = $('calBody');
    if (!body || !state) return;
    const token = ++calToken;
    const scope = secUi.calScope === 'board' ? 'board' : 'all';
    document.querySelectorAll('[data-cal-scope]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.calScope === scope)));
    const week0 = addDays(mondayOf(Date.now()), calWeekOffset * 7);
    const week1 = addDays(week0, 7);
    const today = startOfDay(Date.now());
    const yearOf = (t) => new Date(t).getFullYear();
    $('calRange').textContent = `${fmtMD(week0)} – ${fmtMD(addDays(week0, 6))}${yearOf(week0) !== yearOf(Date.now()) ? `, ${yearOf(addDays(week0, 6))}` : ''}`;
    const all = (await notesEverywhere(scope)).filter((x) => x.note.due && x.note.due.at);
    if (token !== calToken) return;
    const sortKey = (x) => (x.note.due.allDay ? startOfDay(x.note.due.at) : x.note.due.at);
    all.sort((a, b) => sortKey(a) - sortKey(b));
    const overdue = all.filter((x) => x.note.due.at < today && !isDone(x.note));
    const item = (x, { late = false } = {}) => {
      const n = x.note;
      const title = n.title || deriveTitle(n.body) || 'Untitled note';
      const done = isDone(n);
      const when = late ? `was due ${fmtMD(n.due.at)}` : n.due.allDay ? 'All day' : fmtTime(n.due.at);
      const where = scope === 'all' && boardsIndex.boards.length > 1 ? ` · ${boardName(x.boardId)}` : '';
      const lead = x.active
        ? `<button type="button" class="cal-tick" data-cal-tick="${bmEsc(n.id)}" aria-pressed="${done}" aria-label="${done ? 'Mark not done' : 'Mark done'}: ${bmEsc(title)}"><span>${done ? '✓' : ''}</span></button>`
        : `<span class="cal-bdot" style="background:${boardColor(x.boardId)}" title="${bmEsc(boardName(x.boardId))}"></span>`;
      return `<div class="cal-item${done ? ' cal-done' : ''}" style="--c:${NOTE_BG[n.color] || NOTE_BG.amber}">${lead}<button type="button" class="cal-open" data-cal-open="${bmEsc(x.boardId)}|${bmEsc(n.id)}"><span class="cal-t">${bmEsc(title)}</span><span class="cal-m">${bmEsc(when + where)}</span></button></div>`;
    };
    const days = [...Array(7)].map((_, i) => {
      const t0 = addDays(week0, i);
      const t1 = addDays(week0, i + 1);
      return { t0, ymd: toDateInput(t0), dow: DOW[i], num: new Date(t0).getDate(), today: t0 === today, items: all.filter((x) => x.note.due.at >= t0 && x.note.due.at < t1) };
    });
    const longDay = (t) => new Date(t).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
    const shortDay = (t) => new Date(t).toLocaleDateString(undefined, { weekday: 'short' });
    let html = '';
    if (overdue.length) html += `<div class="cal-over"><span class="cal-over-h">OVERDUE · ${overdue.length}</span>${overdue.map((x) => item(x, { late: true })).join('')}</div>`;
    const wide = secUi.full.calendar && !bmMobile() && $('calPanel').offsetWidth >= 900;
    if (wide) {
      html += `<div class="cal-grid">${days
        .map(
          (d) =>
            `<div class="cal-col${d.today ? ' cal-today' : ''}" data-cal-drop="${d.ymd}"><div class="cal-col-h"><span class="cal-dow">${d.dow}</span><b>${d.num}</b></div>${d.items.map((x) => item(x)).join('')}<button type="button" class="cal-add" data-cal-add="${d.ymd}" aria-label="New note due ${bmEsc(longDay(d.t0))}">＋ Note</button></div>`
        )
        .join('')}</div>`;
    } else {
      html += days
        .map(
          (d) =>
            `<div class="cal-day${d.today ? ' cal-today' : ''}" data-cal-drop="${d.ymd}"><div class="cal-date"><span class="cal-dow">${d.dow}</span><span class="cal-num">${d.num}</span></div><div class="cal-items">${d.items.map((x) => item(x)).join('')}${
              d.items.length
                ? `<button type="button" class="cal-add cal-add-sm" data-cal-add="${d.ymd}" aria-label="New note due ${bmEsc(longDay(d.t0))}">＋</button>`
                : `<div class="cal-empty"><span>Nothing due</span><button type="button" class="cal-add" data-cal-add="${d.ymd}" aria-label="New note due ${bmEsc(longDay(d.t0))}">＋ Note due ${bmEsc(shortDay(d.t0))}</button></div>`
            }</div></div>`
        )
        .join('');
    }
    body.innerHTML = html;
    if (!all.length && !body.querySelector('.cal-over'))
      body.insertAdjacentHTML('afterbegin', `<div class="sec-empty">No notes have a date yet. Give one a due date in its editor, drag a note onto a day, or tap ＋ on a day.</div>`);
  }
  function createDatedNote(ymd) {
    const note = createNewNote(null, null, { openEditor: false });
    setNoteDue(note, ymd, '');
    openNoteModal(note.id, { isNew: true });
  }
  async function openCalendarNote(boardId, noteId) {
    if (boardId !== boardsIndex.activeId) {
      await gotoNote(boardId, noteId);
      if (boardsIndex.activeId !== boardId) return;
    }
    if (findNote(noteId)) openNoteModal(noteId);
  }
  /** While a note is dragged: is it over a day of the open calendar? */
  let calDropEl = null;
  /** Pass a point to light up the day under it; pass null when the drag ends. Returns the day that was lit (yyyy-mm-dd). */
  function calHover(x, y) {
    const was = calDropEl ? calDropEl.dataset.calDrop : null;
    let day = null;
    if (x != null && currentSection() === 'calendar' && !secUi.full.calendar) {
      // the dragged card can sit above the pop-up, so look through everything under the pointer
      for (const at of document.elementsFromPoint(x, y)) {
        const d = at.closest && at.closest('#calPanel [data-cal-drop]');
        if (d) {
          day = d;
          break;
        }
        if (at.id === 'calPanel') break;
      }
    }
    if (calDropEl && calDropEl !== day) calDropEl.classList.remove('cal-drop-hot');
    calDropEl = day;
    if (day) day.classList.add('cal-drop-hot');
    return x == null ? was : day ? day.dataset.calDrop : null;
  }
  function dropOnCalendar(note, ymd) {
    const time = note.due && !note.due.allDay ? `${pad2(new Date(note.due.at).getHours())}:${pad2(new Date(note.due.at).getMinutes())}` : '';
    setNoteDue(note, ymd, time);
    const [y, m, d] = ymd.split('-').map(Number);
    showToast(`📅 “${toTwentyCharSnippet(note.title || deriveTitle(note.body) || 'Note')}” is due ${new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}`);
    renderCalendar();
  }

  // ---------- Files ----------
  let filesToken = 0;
  let filesUrls = [];
  const fileKindOf = (a) => {
    const t = a.type || '';
    const n = a.name || '';
    if (/^image\//.test(t) || /\.(jpe?g|png|gif|webp|heic|svg)$/i.test(n)) return 'photo';
    if (t === 'application/pdf' || /\.pdf$/i.test(n)) return 'pdf';
    if (/word|sheet|excel|presentation|powerpoint|csv|rtf|opendocument|^text\//.test(t) || /\.(docx?|xlsx?|pptx?|csv|txt|md|rtf|odt|ods|pages|numbers|key)$/i.test(n)) return 'doc';
    return 'other';
  };
  async function renderFiles() {
    const body = $('filesBody');
    if (!body || !state) return;
    const token = ++filesToken;
    const scope = secUi.filesScope === 'board' ? 'board' : 'all';
    const kind = secUi.filesKind || 'all';
    const view = secUi.filesView === 'list' ? 'list' : 'grid';
    document.querySelectorAll('[data-files-scope]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.filesScope === scope)));
    document.querySelectorAll('[data-files-kind]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.filesKind === kind)));
    document.querySelectorAll('[data-files-view]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.filesView === view)));
    $('filesSort').value = secUi.filesSort || 'new';
    const rows = [];
    (await notesEverywhere(scope)).forEach(({ note, boardId, active }) => note.attachments.forEach((att) => rows.push({ att, note, boardId, active })));
    if (token !== filesToken) return;
    const q = filesQuery.toLowerCase();
    let list = rows.filter((r) => (kind === 'all' || fileKindOf(r.att) === kind) && (!q || `${r.att.name} ${r.note.title} ${deriveTitle(r.note.body)}`.toLowerCase().includes(q)));
    const by = secUi.filesSort || 'new';
    list.sort((a, b) =>
      by === 'old' ? (a.att.addedAt || 0) - (b.att.addedAt || 0) : by === 'name' ? a.att.name.localeCompare(b.att.name) : by === 'size' ? (b.att.size || 0) - (a.att.size || 0) : (b.att.addedAt || 0) - (a.att.addedAt || 0)
    );
    // the files themselves live in this device's storage (any board); load what's here
    const shown = list.slice(0, 240);
    const blobs = await Promise.all(shown.map((r) => (r.att.hasData ? DB.get('files', r.att.id).catch(() => null) : Promise.resolve(null))));
    if (token !== filesToken) return;
    filesUrls.forEach((u) => URL.revokeObjectURL(u));
    filesUrls = [];
    const tile = (r, i) => {
      const blob = blobs[i];
      const url = blob ? URL.createObjectURL(blob) : '';
      if (url) filesUrls.push(url);
      const a = r.att;
      const noteTitle = r.note.title || deriveTitle(r.note.body) || 'Untitled note';
      const where = `${formatSize(a.size)} · ${noteTitle}${scope === 'all' && !r.active ? ` · ${boardName(r.boardId)}` : ''}`;
      const pic = url && fileKindOf(a) === 'photo' ? `<img src="${url}" alt="" loading="lazy">` : `<span aria-hidden="true">${fileIcon(a.type, a.name)}</span>`;
      const thumb = url
        ? `<a class="fl-thumb" href="${url}" target="_blank" rel="noopener" aria-label="Open ${bmEsc(a.name)}">${pic}</a>`
        : `<button type="button" class="fl-thumb" data-fl-get="${bmEsc(r.boardId)}|${bmEsc(r.note.id)}|${bmEsc(a.id)}" aria-label="Get ${bmEsc(a.name)}">${pic}</button>`;
      return `<div class="${view === 'grid' ? 'fl-tile' : 'fl-row'}">${thumb}<div class="fl-meta"><span class="fl-name" title="${bmEsc(a.name)}">${bmEsc(a.name)}</span><span class="fl-sub">${bmEsc(where)}</span></div><div class="fl-acts">${
        url ? `<a href="${url}" download="${bmEsc(a.name)}">Save</a>` : ''
      }<button type="button" data-fl-note="${bmEsc(r.boardId)}|${bmEsc(r.note.id)}">Go to note</button></div></div>`;
    };
    if (!rows.length) body.innerHTML = '<div class="sec-empty">No files yet. Tap <b>Upload file</b> to start a note with them, or drop files onto any note.</div>';
    else if (!list.length) body.innerHTML = '<div class="sec-empty">No files match.</div>';
    else body.innerHTML = `<div class="${view === 'grid' ? 'fl-grid' : 'fl-list'}">${shown.map(tile).join('')}</div>${list.length > shown.length ? `<div class="sec-empty">Showing the first ${shown.length} of ${list.length}. Search or filter to find the rest.</div>` : ''}`;
  }
  async function uploadToNewNote(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    const title = files.length === 1 ? files[0].name.replace(/\.[^.]+$/, '') : `${files.length} files`;
    const note = createNewNote(null, null, { openEditor: false, title });
    await attachFilesToNote(note.id, files);
    showToast(`📁 Uploaded to a new note “${toTwentyCharSnippet(title)}” on ${activeBoard().name}`);
    renderFiles();
  }
  async function getMissingFile(boardId, noteId, attId) {
    if (boardId !== boardsIndex.activeId) return showToast('That file is on another board. Tap Go to note, then open it there.');
    const note = findNote(noteId);
    const att = note && note.attachments.find((a) => a.id === attId);
    if (!att) return;
    if (att.remote && Sync.isOn()) {
      showToast(`Downloading ${toTwentyCharSnippet(att.name)}…`);
      try {
        await Sync.fetchFile(att);
        renderFiles();
      } catch (err) {
        showToast(`⚠️ ${err.message}`);
      }
    } else showToast(att.sample ? 'That is a sample file with nothing in it' : 'That file is still on the device that added it');
  }

  function initSections() {
    document.querySelectorAll('[data-sec]').forEach((b) => b.addEventListener('click', () => openSection(b.dataset.sec)));
    document.querySelectorAll('[data-sec-close]').forEach((b) => b.addEventListener('click', closeSection));
    document.querySelectorAll('[data-sec-expand]').forEach((b) => b.addEventListener('click', () => toggleSectionFull(b.dataset.secExpand)));
    // board picker
    $('boardPickBtn').addEventListener('click', (e) => {
      e.stopPropagation();
      if ($('boardPickMenu').classList.contains('hidden')) openBoardPicker();
      else closeBoardPicker();
    });
    $('boardPickMenu').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      closeBoardPicker();
      if (b.dataset.pickBoard) {
        if (b.dataset.pickBoard !== boardsIndex.activeId) switchBoard(b.dataset.pickBoard);
      } else if ('pickNew' in b.dataset) openNewBoard($('boardPickBtn'));
      else if ('pickManage' in b.dataset) {
        if (bmMobile()) toggleSidebar();
        else if (uiPrefs.sidebarMini) toggleSidebar();
        else showToast('Your boards are listed on the left');
      }
    });
    $('boardPickMenu').addEventListener('keydown', (e) => {
      const items = [...$('boardPickMenu').querySelectorAll('button')];
      const i = items.indexOf(document.activeElement);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
      } else if (e.key === 'Escape') {
        e.stopPropagation();
        closeBoardPicker();
        $('boardPickBtn').focus();
      }
    });
    document.addEventListener('pointerdown', (e) => !e.target.closest('.sec-pick-wrap') && closeBoardPicker());
    // Calendar
    $('calPrev').addEventListener('click', () => ((calWeekOffset -= 1), renderCalendar()));
    $('calNext').addEventListener('click', () => ((calWeekOffset += 1), renderCalendar()));
    $('calToday').addEventListener('click', () => ((calWeekOffset = 0), renderCalendar()));
    $('calNewBtn').addEventListener('click', () => {
      const w0 = addDays(mondayOf(Date.now()), calWeekOffset * 7);
      const t = calWeekOffset === 0 ? Date.now() : w0;
      createDatedNote(toDateInput(t));
    });
    document.querySelectorAll('[data-cal-scope]').forEach((b) =>
      b.addEventListener('click', () => {
        secUi.calScope = b.dataset.calScope;
        saveSecUi();
        renderCalendar();
      })
    );
    $('calBody').addEventListener('click', (e) => {
      const tick = e.target.closest('[data-cal-tick]');
      if (tick) {
        toggleSticker(tick.dataset.calTick, '✅');
        return renderCalendar();
      }
      const op = e.target.closest('[data-cal-open]');
      if (op) {
        const [bid, nid] = op.dataset.calOpen.split('|');
        return openCalendarNote(bid, nid);
      }
      const add = e.target.closest('[data-cal-add]');
      if (add) createDatedNote(add.dataset.calAdd);
    });
    // Files
    $('filesUploadBtn').addEventListener('click', () => $('filesUploadInput').click());
    $('filesUploadInput').addEventListener('change', (e) => {
      uploadToNewNote(e.target.files);
      e.target.value = '';
    });
    let ft = 0;
    $('filesSearch').addEventListener('input', (e) => {
      clearTimeout(ft);
      ft = setTimeout(() => ((filesQuery = e.target.value.trim()), renderFiles()), 140);
    });
    $('filesSearch').addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && e.target.value) {
        e.stopPropagation();
        e.target.value = '';
        filesQuery = '';
        renderFiles();
      }
    });
    $('filesSort').addEventListener('change', (e) => ((secUi.filesSort = e.target.value), saveSecUi(), renderFiles()));
    const pick = (attr, key) =>
      document.querySelectorAll(`[${attr}]`).forEach((b) =>
        b.addEventListener('click', () => {
          secUi[key] = b.getAttribute(attr);
          saveSecUi();
          renderFiles();
        })
      );
    pick('data-files-scope', 'filesScope');
    pick('data-files-kind', 'filesKind');
    pick('data-files-view', 'filesView');
    $('filesBody').addEventListener('click', (e) => {
      const go = e.target.closest('[data-fl-note]');
      if (go) {
        const [bid, nid] = go.dataset.flNote.split('|');
        if (secUi.full.files) toggleSectionFull('files');
        return gotoNote(bid, nid);
      }
      const get = e.target.closest('[data-fl-get]');
      if (get) getMissingFile(...get.dataset.flGet.split('|'));
    });
    // Bookmarks' own toolbar
    $('bmNewFolderTool').addEventListener('click', () => {
      bmFolder = null;
      renderBookmarks();
      const add = $('bmAddFolder');
      if (add) add.click();
    });
    addEventListener('resize', positionFloaters);
    layoutSections();
    updateSectionBadges();
    if (currentSection()) renderSection();
  }

  // ==================== DUE DATES (turn Urgent within 3 days · phone reminders) ====================
  const DAY_MS = 864e5;
  const DUE_URGENT_DAYS = 3;
  const ALL_DAY_HOUR = 9; // all-day due dates remind at 9:00 AM local time
  const startOfDay = (t) => {
    const d = new Date(t);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  };
  const dayDiff = (at, now = Date.now()) => Math.round((startOfDay(at) - startOfDay(now)) / DAY_MS);
  const fmtTime = (t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  function formatDueFull(due) {
    const d = new Date(due.at);
    const date = d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
    return due.allDay ? date : `${date}, ${fmtTime(due.at)}`;
  }
  /** Label + colour for a note's due date, or null. */
  function dueInfo(note, now = Date.now()) {
    if (!note.due) return null;
    const { at, allDay } = note.due;
    const dd = dayDiff(at, now);
    const late = allDay ? dd < 0 : at < now;
    const time = allDay ? '' : ` ${fmtTime(at)}`;
    let label;
    if (late) {
      const days = Math.max(1, -dd);
      label = !allDay && dd === 0 ? `Overdue (was${time})` : `Overdue ${days} day${days === 1 ? '' : 's'}`;
    } else if (dd === 0) label = `Due today${time}`;
    else if (dd === 1) label = `Due tomorrow${time}`;
    else if (dd < 7) label = `Due ${new Date(at).toLocaleDateString([], { weekday: 'short' })}${time} · ${dd} days`;
    else label = `Due ${new Date(at).toLocaleDateString([], { month: 'short', day: 'numeric' })}${time}`;
    return { label, tone: late ? 'late' : dueSoon(note, now) ? 'soon' : 'later', late };
  }
  const dueSoon = (note, now = Date.now()) => !!note.due && (note.due.allDay ? dayDiff(note.due.at, now) <= DUE_URGENT_DAYS : note.due.at - now <= DUE_URGENT_DAYS * DAY_MS);

  /** Notes due within 3 days (or overdue) turn Urgent — once per due date, so a manual change afterwards sticks. */
  function applyDueUrgency(notes = state.notes, now = Date.now()) {
    const hit = [];
    for (const n of notes) {
      if (!dueSoon(n, now) || n.autoUrgentFor === n.due.at) continue;
      n.autoUrgentFor = n.due.at;
      if (n.urgency !== 'urgent') {
        n.urgency = 'urgent';
        hit.push(n);
      }
      touch(n, 'urgency');
    }
    return hit;
  }
  function checkDueDates() {
    if (!state) return;
    const before = state.notes.filter((n) => n.urgency === 'urgent').length;
    const touched = state.notes.filter((n) => dueSoon(n) && n.autoUrgentFor !== n.due.at).map((n) => n.id);
    if (!touched.length) return;
    let hit = [];
    History.external(() => {
      hit = applyDueUrgency();
      changed(); // automatic, so not an undo step
    });
    touched.forEach(refreshCard);
    if (activeModalNoteId && touched.includes(activeModalNoteId)) renderModalPickers(findNote(activeModalNoteId));
    if (hit.length && state.notes.filter((n) => n.urgency === 'urgent').length > before)
      showToast(hit.length === 1 ? `🔴 “${hit[0].title || 'A note'}” is due soon — marked Urgent` : `🔴 ${hit.length} notes are due soon — marked Urgent`);
  }

  const pad2 = (v) => String(v).padStart(2, '0');
  const toDateInput = (t) => {
    const d = new Date(t);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  };
  function renderModalDue(note) {
    $('modalDueDate').value = note.due ? toDateInput(note.due.at) : '';
    $('modalDueTime').value = note.due && !note.due.allDay ? `${pad2(new Date(note.due.at).getHours())}:${pad2(new Date(note.due.at).getMinutes())}` : '';
    $('modalDueClear').classList.toggle('hidden', !note.due);
    $('modalDueTime').disabled = !note.due;
    const info = dueInfo(note);
    $('modalDueStatus').textContent = info ? info.label : 'No due date';
    $('modalDueStatus').className = `due-chip due-${info ? info.tone : 'none'} inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-extrabold`;
  }
  function setNoteDue(note, dateStr, timeStr) {
    let due = null;
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr || '');
    if (m) {
      const t = /^(\d{1,2}):(\d{2})$/.exec(timeStr || '');
      const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), t ? Number(t[1]) : ALL_DAY_HOUR, t ? Number(t[2]) : 0, 0, 0);
      due = { at: d.getTime(), allDay: !t };
    }
    if (JSON.stringify(due) === JSON.stringify(note.due)) return;
    note.due = due;
    touch(note, 'due');
    applyDueUrgency([note]);
    changed();
    refreshCard(note.id);
    renderModalPickers(note);
    renderModalDue(note);
  }
  function initDueDates() {
    const onChange = () => {
      const note = activeModalNoteId && findNote(activeModalNoteId);
      if (note) setNoteDue(note, $('modalDueDate').value, $('modalDueTime').value);
    };
    $('modalDueDate').addEventListener('change', onChange);
    $('modalDueTime').addEventListener('change', onChange);
    $('modalDueClear').addEventListener('click', () => {
      const note = activeModalNoteId && findNote(activeModalNoteId);
      if (note) setNoteDue(note, '', '');
    });
    document.querySelectorAll('[data-due-quick]').forEach((b) =>
      b.addEventListener('click', () => {
        const note = activeModalNoteId && findNote(activeModalNoteId);
        if (!note) return;
        const d = new Date();
        d.setDate(d.getDate() + Number(b.dataset.dueQuick));
        setNoteDue(note, toDateInput(d.getTime()), note.due && !note.due.allDay ? $('modalDueTime').value : '');
      })
    );
    checkDueDates();
    setInterval(() => {
      checkDueDates();
      // labels like "Due tomorrow" roll over at midnight
      state.notes.filter((n) => n.due).forEach((n) => refreshCard(n.id));
    }, 5 * 60 * 1000);
    document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && checkDueDates());
  }

  // ==================== PHONE REMINDERS (web push sent by your private repo) ====================
  /*
   * push.json (written here): { vapid: {publicKey, privateKey, subject}, appUrl, timeZone, subscriptions: [...], test }
   * push-sent.json (written by the GitHub Action): what was already sent + when it last ran.
   * The Action (.github/workflows/stickyboard-reminders.yml + .github/stickyboard/reminders.mjs) runs every 30 min.
   */
  const PUSH_FILE = 'push.json';
  const PUSH_SENT_FILE = 'push-sent.json';
  const WORKFLOW_FILE = '.github/workflows/stickyboard-reminders.yml';
  const SCRIPT_FILE = '.github/stickyboard/reminders.mjs';
  const pushSupported = () => !IS_EXTENSION && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const fromB64url = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
  const appUrlBase = () => `${location.origin}${location.pathname.replace(/index\.html$/, '')}`;

  async function makeVapidKeys() {
    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const jwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
    const pub = new Uint8Array(65);
    pub[0] = 4;
    pub.set(fromB64url(jwk.x), 1);
    pub.set(fromB64url(jwk.y), 33);
    return { publicKey: b64url(pub), privateKey: jwk.d, subject: appUrlBase() };
  }

  async function currentSubscription() {
    if (!pushSupported()) return null;
    const reg = await navigator.serviceWorker.getRegistration();
    return reg ? reg.pushManager.getSubscription() : null;
  }

  let remindersBusy = false;
  async function renderRemindersModal() {
    const status = $('remindersStatus');
    const help = $('remindersHelp');
    const on = $('remindersOnBtn');
    const off = $('remindersOffBtn');
    const test = $('remindersTestBtn');
    [on, off, test].forEach((b) => b.classList.add('hidden'));
    help.textContent = '';
    if (IS_EXTENSION) {
      status.textContent = 'Reminders go to the StickyBoard app on your iPhone.';
      help.textContent = 'On your iPhone, open StickyBoard from its Home Screen icon, then ⋮ → 🔔 Phone reminders → Turn on. Due dates you set here are included automatically once sync is on.';
      return;
    }
    if (IS_IOS && !IS_STANDALONE) {
      status.textContent = 'Open StickyBoard from your Home Screen icon to turn on reminders.';
      help.textContent = 'iPhone only allows notifications for apps added to the Home Screen: in Safari tap Share → Add to Home Screen, open that icon, then come back here.';
      return;
    }
    if (!pushSupported()) {
      status.textContent = 'This browser can’t receive push notifications.';
      return;
    }
    if (!Sync.isOn()) {
      status.textContent = 'Turn on sync first.';
      help.textContent = 'Reminders are sent by your private notes repo on GitHub, so this device needs to be connected (⋮ → ☁️ Sync Across Devices).';
      return;
    }
    const sub = await currentSubscription().catch(() => null);
    if (Notification.permission === 'denied') {
      status.textContent = 'Notifications are blocked for StickyBoard.';
      help.textContent = IS_IOS ? 'Turn them on in iPhone Settings → Notifications → StickyBoard, then try again.' : 'Allow notifications for this site in the browser’s site settings, then try again.';
    } else if (sub) {
      status.textContent = '✅ Reminders are on for this device.';
      off.classList.remove('hidden');
      test.classList.remove('hidden');
      help.textContent = 'You’ll get a notification 3 days before a note is due and when it’s due (9:00 AM for all-day dates). Your repo checks every 30 minutes from 6 AM to midnight, so a reminder can arrive up to about half an hour late (anything due overnight comes at about 6 AM).';
      Sync.repoGetText(PUSH_SENT_FILE)
        .then((r) => {
          const info = r && JSON.parse(r.text);
          if (info && info.lastRun) help.textContent += ` Reminder checker last ran ${new Date(info.lastRun).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}.`;
        })
        .catch(() => {});
    } else {
      status.textContent = 'Reminders are off on this device.';
      on.classList.remove('hidden');
      help.textContent = 'Get a notification 3 days before a note is due and when it’s due.';
    }
  }

  function workflowHelp(status) {
    return status === 403 || status === 404
      ? 'Almost there: your GitHub access code needs one more permission so StickyBoard can install the reminder checker in your notes repo. On github.com: your photo → Settings → Developer settings → Personal access tokens → Fine-grained tokens → your StickyBoard token → Edit → Repository permissions → Workflows: “Read and write” → Update. Then tap Turn on again. (Only needed once, from any device.)'
      : `Couldn’t install the reminder checker (GitHub said ${status}). Try again in a moment.`;
  }

  async function installReminderChecker() {
    const [yml, js] = await Promise.all(['push/reminders.yml', 'push/reminders.mjs'].map((f) => fetch(f, { cache: 'no-store' }).then((r) => (r.ok ? r.text() : Promise.reject(new Error(f))))));
    const a = await Sync.repoPutText(SCRIPT_FILE, js, 'StickyBoard: reminder checker script');
    if (a >= 300) return a;
    // Writing a workflow needs the token's Workflows permission; if one is already installed, keep it.
    if (await Sync.repoGetText(WORKFLOW_FILE).catch(() => null)) return 200;
    return Sync.repoPutText(WORKFLOW_FILE, yml, 'StickyBoard: reminder checker (runs every 30 min)');
  }

  async function turnOnReminders() {
    if (remindersBusy) return;
    remindersBusy = true;
    const status = $('remindersStatus');
    try {
      const perm = await Notification.requestPermission(); // must come straight from the tap on iPhone
      if (perm !== 'granted') return renderRemindersModal();
      status.textContent = 'Setting up…';
      const reg = await navigator.serviceWorker.ready;
      let vapid = null;
      const existing = await Sync.repoGetText(PUSH_FILE);
      if (existing) vapid = (JSON.parse(existing.text) || {}).vapid || null;
      if (!vapid) vapid = await makeVapidKeys();
      let sub = await reg.pushManager.getSubscription();
      const key = sub && sub.options && sub.options.applicationServerKey ? b64url(new Uint8Array(sub.options.applicationServerKey)) : null;
      if (sub && key && key !== vapid.publicKey) {
        await sub.unsubscribe();
        sub = null;
      }
      if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: fromB64url(vapid.publicKey) });
      const json = sub.toJSON();
      const device = (Sync.info() && Sync.info().device) || defaultDeviceName();
      await Sync.repoEditJson(
        PUSH_FILE,
        (cur) => {
          const c = cur && typeof cur === 'object' ? cur : {};
          const subs = (Array.isArray(c.subscriptions) ? c.subscriptions : []).filter((x) => x.endpoint !== json.endpoint);
          subs.push({ endpoint: json.endpoint, keys: json.keys, device, addedAt: Date.now() });
          return { format: 'stickyboard-push', version: 1, ...c, vapid: c.vapid || vapid, appUrl: appUrlBase(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, subscriptions: subs, test: { requestedAt: Date.now(), endpoint: json.endpoint } };
        },
        `StickyBoard: reminders on for ${device}`
      );
      const installed = await installReminderChecker();
      await renderRemindersModal();
      if (installed >= 300) {
        $('remindersHelp').textContent = workflowHelp(installed);
        $('remindersOnBtn').classList.remove('hidden');
        $('remindersOnBtn').textContent = 'Turn on again';
      } else showToast('🔔 Reminders on — a test notification is on its way (about a minute)', null, 5000);
    } catch (err) {
      console.warn('Reminders setup failed', err);
      status.textContent = 'Couldn’t turn on reminders.';
      $('remindersHelp').textContent = err && err.message ? err.message : String(err);
    } finally {
      remindersBusy = false;
    }
  }

  async function turnOffReminders() {
    const sub = await currentSubscription().catch(() => null);
    if (sub) {
      const endpoint = sub.endpoint;
      await sub.unsubscribe().catch(() => {});
      await Sync.repoEditJson(
        PUSH_FILE,
        (cur) => ({ ...(cur || {}), subscriptions: ((cur && cur.subscriptions) || []).filter((x) => x.endpoint !== endpoint) }),
        'StickyBoard: reminders off for a device'
      ).catch((err) => console.warn(err));
    }
    renderRemindersModal();
    showToast('Reminders turned off on this device');
  }

  async function sendTestReminder() {
    const sub = await currentSubscription().catch(() => null);
    if (!sub) return renderRemindersModal();
    await Sync.repoEditJson(PUSH_FILE, (cur) => ({ ...(cur || {}), test: { requestedAt: Date.now(), endpoint: sub.endpoint } }), 'StickyBoard: test reminder');
    showToast('🔔 Test sent — it should arrive in about a minute', null, 5000);
  }

  /** ?board=…&note=… (from a tapped notification) → open that note. */
  function openNoteFromUrl(href) {
    let u;
    try {
      u = new URL(href, location.href);
    } catch (_) {
      return;
    }
    const note = u.searchParams.get('note');
    if (!note) return;
    history.replaceState(null, '', location.pathname);
    gotoNote(u.searchParams.get('board') || boardsIndex.activeId, note).then(() => findNote(note) && openNoteModal(note));
  }

  function initReminders() {
    const modal = $('remindersModal');
    const open = () => {
      els.boardMenuDropdown.classList.add('hidden');
      modal.classList.remove('hidden');
      renderRemindersModal();
    };
    $('remindersMenuBtn').addEventListener('click', open);
    $('closeRemindersBtn').addEventListener('click', () => modal.classList.add('hidden'));
    modal.addEventListener('click', (e) => e.target === modal && modal.classList.add('hidden'));
    $('remindersOnBtn').addEventListener('click', turnOnReminders);
    $('remindersOffBtn').addEventListener('click', turnOffReminders);
    $('remindersTestBtn').addEventListener('click', sendTestReminder);
    if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', (e) => e.data && e.data.type === 'open-note' && openNoteFromUrl(e.data.url));
    if (new URLSearchParams(location.search).get('note')) setTimeout(() => openNoteFromUrl(location.href), 300);
    // Devices with reminders on keep the repo's reminder script current (once per app version).
    setTimeout(async () => {
      try {
        if (!Sync.isOn() || !(await currentSubscription())) return;
        const meta = (await DB.get('kv', 'meta').catch(() => null)) || {};
        if (meta.reminderScript === APP_VERSION) return;
        if ((await installReminderChecker()) < 300) await DB.update('kv', 'meta', (m) => ({ ...(m || {}), reminderScript: APP_VERSION }));
      } catch (err) {
        console.warn('Could not update the reminder checker', err);
      }
    }, 8000);
  }

  // ==================== BOARD BACKGROUND (columns, rows, headings, text) ====================
  /*
   * Everything behind the notes. Locked while you work; ✎ Edit board unlocks it (and locks the notes).
   * Coordinates share the notes' space: y = 0 is the top of the notes area, column headers sit at y = -52.
   */
  let bgEditing = false;
  let bgSel = null;
  let bgDrag = null;
  const bgItem = (id) => state.columns.find((c) => c.id === id) || state.bgItems.find((b) => b.id === id);
  const isColumn = (it) => state.columns.includes(it);
  const columnX = (index) => (state.columns[index] ? state.columns[index].x : COL_PAD + index * (COL_W + COL_GAP)) + 6;
  const columnsWidth = () => Math.max(0, ...state.columns.map((c) => c.x + c.w), ...state.bgItems.map((b) => b.x + b.w)) + COL_PAD;
  const bgBottom = () => Math.max(0, ...state.columns.map((c) => (c.h ? c.y + c.h : 0)), ...state.bgItems.map((b) => b.y + (b.type === 'row' ? b.h : 120)));
  function bgChanged() {
    touchColumns();
    changed();
  }

  function renderColumns() {
    const layer = els.bgLayer;
    if (!layer) return;
    const z = state.view.zoom || 1;
    layer.replaceChildren();
    els.canvas.classList.toggle('board-editing', bgEditing);
    const ctl = (id, { del = true, size = true } = {}) => {
      const out = [];
      if (del) {
        const x = el('button', 'bg-x', '×');
        x.type = 'button';
        x.dataset.bgDel = id;
        x.title = 'Delete';
        x.setAttribute('aria-label', 'Delete');
        out.push(x);
      }
      if (size) {
        const r = el('span', 'bg-rz');
        r.dataset.bgRz = id;
        r.dataset.dir = 'wh';
        r.title = 'Drag to resize';
        out.push(r);
      }
      return out;
    };
    // Columns: header + lane
    state.columns.forEach((col, index) => {
      const wrap = el('div', `bg-el bg-col ${bgSel === col.id ? 'bg-sel' : ''}`);
      wrap.dataset.bg = col.id;
      Object.assign(wrap.style, { left: `${col.x}px`, top: `${col.y}px`, width: `${col.w}px` });
      if (col.h) wrap.style.height = `${col.h}px`;
      else wrap.style.bottom = '0'; // runs to the bottom of the board
      const head = el('div', 'bg-col-head flex items-center gap-2 px-3 py-2 rounded-2xl bg-white/90 dark:bg-slate-900/90 border border-slate-200/90 dark:border-slate-700/90 shadow-xs');
      if (bgEditing) {
        const sym = el('input', 'w-9 h-9 shrink-0 text-center text-lg rounded-xl bg-slate-100 dark:bg-slate-800 border border-transparent focus:border-indigo-500 focus:outline-none');
        sym.value = col.symbol || '📌';
        sym.maxLength = 8;
        sym.title = 'Type any emoji or symbol';
        sym.setAttribute('aria-label', 'Column symbol');
        sym.addEventListener('input', (e) => {
          col.symbol = e.target.value;
          bgChanged();
        });
        const title = el('input', 'flex-1 min-w-0 bg-transparent font-extrabold text-xs sm:text-sm tracking-wide uppercase focus:outline-none focus:bg-slate-100/70 dark:focus:bg-slate-800/70 px-2 py-1.5 rounded-lg');
        title.value = col.title;
        title.placeholder = 'Column name';
        title.setAttribute('aria-label', 'Column title');
        title.addEventListener('input', (e) => {
          col.title = e.target.value;
          bgChanged();
        });
        title.addEventListener('keydown', (e) => e.key === 'Enter' && e.target.blur());
        const grip = el('span', 'bg-grip', '⠿');
        grip.title = 'Drag to move';
        head.append(grip, sym, title);
      } else {
        const sym = el('span', 'w-9 h-9 shrink-0 grid place-items-center text-lg rounded-xl bg-slate-100 dark:bg-slate-800', col.symbol || '📌');
        const title = el('span', 'bg-col-title flex-1 min-w-0 truncate font-extrabold text-xs sm:text-sm tracking-wide uppercase text-slate-800 dark:text-slate-100 px-2', col.title);
        const tidyBtn = el('button', 'bg-act p-1.5 rounded-lg text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 dark:hover:bg-indigo-950/60 transition cursor-pointer');
        tidyBtn.type = 'button';
        tidyBtn.title = 'Tidy this column (stack its notes neatly)';
        tidyBtn.innerHTML = '<svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2.4" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M4 6h16M4 12h16M4 18h10"/></svg>';
        tidyBtn.addEventListener('click', () => tidyColumn(index));
        const addHereBtn = el('button', 'bg-act p-1.5 rounded-lg text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 dark:hover:bg-indigo-950/60 transition cursor-pointer');
        addHereBtn.type = 'button';
        addHereBtn.title = 'Add a note in this column';
        addHereBtn.innerHTML = SVG.plus;
        addHereBtn.addEventListener('click', () => createNewNote(columnX(index) + Math.floor(Math.random() * 10), 30 + Math.floor(Math.random() * 45)));
        head.append(sym, title, tidyBtn, addHereBtn);
      }
      const lane = el('div', 'bg-lane');
      wrap.append(head, lane, ...(bgEditing ? ctl(col.id) : []));
      layer.appendChild(wrap);
    });
    // Rows, headings and text
    state.bgItems.forEach((it) => {
      const wrap = el('div', `bg-el bg-${it.type} ${bgSel === it.id ? 'bg-sel' : ''}`);
      wrap.dataset.bg = it.id;
      Object.assign(wrap.style, { left: `${it.x}px`, top: `${it.y}px`, width: `${it.w}px` });
      const txt = el('span', it.type === 'row' ? 'bg-row-label' : 'bg-txt');
      txt.dataset.bgTxt = it.id;
      txt.textContent = it.text;
      txt.spellcheck = false;
      if (bgEditing) {
        txt.contentEditable = 'true';
        txt.dataset.ph = it.type === 'row' ? 'Name (optional)' : it.type === 'heading' ? 'Heading' : 'Type here';
      }
      if (it.type === 'row') {
        wrap.style.height = `${it.h}px`;
        const et = el('span', 'bg-edge bg-edge-t');
        const eb = el('span', 'bg-edge bg-edge-b');
        wrap.append(et, eb, txt);
        if (bgEditing) {
          const pill = el('span', 'bg-pill');
          const mv = el('span', 'bg-pill-mv', '⠿');
          mv.title = 'Drag to move';
          const rh = el('span', 'bg-pill-h', '↕');
          rh.dataset.bgRz = it.id;
          rh.dataset.dir = 'h';
          rh.title = 'Drag up or down to make the row taller or shorter';
          const rw = el('span', 'bg-pill-w', '↔');
          rw.dataset.bgRz = it.id;
          rw.dataset.dir = 'w';
          rw.title = 'Drag sideways to make the row longer or shorter';
          const sz = el('span', 'bg-pill-sz', `${it.h} px`);
          const x = el('button', 'bg-pill-x', '×');
          x.type = 'button';
          x.dataset.bgDel = it.id;
          x.title = 'Delete row';
          pill.append(mv, rh, rw, sz, x);
          wrap.appendChild(pill);
        }
      } else {
        wrap.appendChild(txt);
        if (bgEditing) wrap.append(...ctl(it.id, { size: true }));
      }
      layer.appendChild(wrap);
    });
    updateCanvasSize();
    void z;
  }

  function addColumn() {
    const symbols = ['🎯', '📌', '🔥', '🧩', '📅', '🛠️', '✨'];
    const right = state.columns.length ? Math.max(...state.columns.map((c) => c.x + c.w)) + COL_GAP : COL_PAD;
    const col = { id: uid('col'), symbol: symbols[state.columns.length % symbols.length], title: `SUBJECT ${state.columns.length + 1}`, x: right, y: COL_HEAD_Y, w: COL_W, h: 0 };
    state.columns.push(col);
    bgChanged();
    renderColumns();
    const node = els.bgLayer.querySelector(`[data-bg="${col.id}"]`);
    if (node) node.scrollIntoView({ behavior: 'smooth', inline: 'end', block: 'nearest' });
    showToast('Added a new column');
  }

  function deleteColumn(colId) {
    const idx = state.columns.findIndex((c) => c.id === colId);
    if (idx < 0) return;
    const [removed] = state.columns.splice(idx, 1);
    bgChanged();
    renderColumns();
    showToast(`Removed “${removed.title || 'column'}”`, {
      label: 'Undo',
      onClick: () => {
        state.columns.splice(idx, 0, removed);
        bgChanged();
        renderColumns();
      },
    });
  }

  function addBgItem(type) {
    const z = state.view.zoom || 1;
    const sx = els.scroller.scrollLeft / z;
    const sy = els.scroller.scrollTop / z;
    const item =
      type === 'row'
        ? { id: uid('bg'), type, x: Math.max(COL_PAD, Math.round(sx + 20)), y: Math.round(sy + 160), w: Math.max(600, Math.round(columnsWidth() - COL_PAD * 2)), h: 160, text: '' }
        : { id: uid('bg'), type, x: Math.round(sx + 120), y: Math.round(sy + 100), w: type === 'heading' ? 320 : 260, h: 0, text: '' };
    state.bgItems.push(item);
    bgSel = item.id;
    bgChanged();
    renderColumns();
    const t = els.bgLayer.querySelector(`[data-bg-txt="${item.id}"]`);
    if (t && type !== 'row') setTimeout(() => t.focus(), 30);
  }

  function deleteBgPiece(id) {
    const it = bgItem(id);
    if (!it) return;
    if (isColumn(it)) return deleteColumn(id);
    const idx = state.bgItems.indexOf(it);
    state.bgItems.splice(idx, 1);
    bgSel = null;
    bgChanged();
    renderColumns();
    showToast(it.type === 'row' ? 'Row removed' : 'Removed', {
      label: 'Undo',
      onClick: () => {
        state.bgItems.splice(idx, 0, it);
        bgChanged();
        renderColumns();
      },
    });
  }

  function setBgEditing(on) {
    if (on === bgEditing) return;
    bgEditing = on;
    bgSel = null;
    if (on) {
      if (activeModalNoteId) closeNoteModal();
      closeNoteMenu();
      cancelConnect();
    }
    document.body.classList.toggle('board-editing-on', on);
    $('editBoardBtn').classList.toggle('bg-edit-on', on);
    $('editBoardBtn').setAttribute('aria-pressed', String(on));
    $('bgEditBar').classList.toggle('hidden', !on);
    renderColumns();
    showToast(on ? '✎ Editing the board — notes are locked' : 'Board saved · notes unlocked');
  }

  function initBoardLayer() {
    $('editBoardBtn').addEventListener('click', () => setBgEditing(!bgEditing));
    $('bgEditBar').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.bgAdd === 'column') addColumn();
      else if (b.dataset.bgAdd) addBgItem(b.dataset.bgAdd);
      else if (b.id === 'bgSaveTemplateBtn') saveBoardAsTemplate();
      else if (b.id === 'bgDoneBtn') setBgEditing(false);
    });
    const layer = els.bgLayer;
    layer.addEventListener('input', (e) => {
      const t = e.target.closest('[data-bg-txt]');
      if (!t) return;
      const it = bgItem(t.dataset.bgTxt);
      if (!it) return;
      it.text = t.innerText.replace(/\n+$/, '');
      if (!it.text.trim() && it.type === 'row') t.textContent = '';
      bgChanged();
    });
    layer.addEventListener('click', (e) => {
      const d = e.target.closest('[data-bg-del]');
      if (d && bgEditing) deleteBgPiece(d.dataset.bgDel);
    });
    layer.addEventListener('pointerdown', (e) => {
      if (!bgEditing) return;
      const node = e.target.closest('[data-bg]');
      if (!node) {
        if (bgSel) {
          bgSel = null;
          renderColumns();
        }
        return;
      }
      if (e.target.closest('[data-bg-del]')) return;
      const id = node.dataset.bg;
      if (bgSel !== id) {
        bgSel = id;
        layer.querySelectorAll('.bg-sel').forEach((n) => n.classList.remove('bg-sel'));
        node.classList.add('bg-sel');
      }
      if (e.target.closest('input,[contenteditable=true]')) return; // typing, not moving
      const it = bgItem(id);
      const rz = e.target.closest('[data-bg-rz]');
      bgDrag = { it, node, rz: rz ? rz.dataset.dir : null, sx: e.clientX, sy: e.clientY, x: it.x, y: it.y, w: it.w, h: it.h || 0, z: state.view.zoom || 1, moved: false };
      e.preventDefault();
      try {
        node.setPointerCapture(e.pointerId);
      } catch (_) {}
    });
    layer.addEventListener('pointermove', (e) => {
      const d = bgDrag;
      if (!d) return;
      const dx = (e.clientX - d.sx) / d.z;
      const dy = (e.clientY - d.sy) / d.z;
      d.moved = true;
      const it = d.it;
      if (d.rz === 'w') {
        const w = Math.max(120, d.w + 2 * dx);
        it.x = Math.round(Math.max(0, d.x - (w - d.w) / 2));
        it.w = Math.round(w);
      } else if (d.rz === 'h') {
        const h = Math.max(40, d.h + 2 * dy);
        it.y = Math.round(d.y - (h - d.h) / 2);
        it.h = Math.round(h);
        const sz = d.node.querySelector('.bg-pill-sz');
        if (sz) sz.textContent = `${it.h} px`;
      } else if (d.rz === 'wh') {
        it.w = Math.round(Math.max(isColumn(it) ? 160 : 60, d.w + dx));
        if (isColumn(it)) {
          const curH = d.h || Math.max(200, d.node.offsetHeight);
          it.h = Math.round(Math.max(COL_HEAD_H + 60, curH + dy));
        }
      } else {
        it.x = Math.round(Math.max(0, d.x + dx));
        it.y = Math.round(Math.max(isColumn(it) ? COL_HEAD_Y : -40, d.y + dy));
      }
      Object.assign(d.node.style, { left: `${it.x}px`, top: `${it.y}px`, width: `${it.w}px` });
      if (it.h && (isColumn(it) || it.type === 'row')) {
        d.node.style.height = `${it.h}px`;
        d.node.style.bottom = '';
      }
    });
    const end = () => {
      if (!bgDrag) return;
      const d = bgDrag;
      bgDrag = null;
      if (d.moved) {
        bgChanged();
        updateCanvasSize();
      }
    };
    layer.addEventListener('pointerup', end);
    layer.addEventListener('pointercancel', end);
  }

  // ==================== SETTINGS · SHORTCUTS · TEMPLATES · BOARDS SIDEBAR (v2.6) ====================
  const SHORTCUTS = [
    { id: 'note', label: 'New note', def: 'N' },
    { id: 'column', label: 'New column', def: 'C' },
    { id: 'board', label: 'New board (pick a template)', def: 'B' },
    { id: 'edit', label: 'Edit board (background)', def: 'E' },
    { id: 'search', label: 'Search', def: '/' },
    { id: 'bookmarks', label: 'Open bookmarks', def: 'K' },
    { id: 'glance', label: 'Glance / expand all', def: 'G' },
    { id: 'sidebar', label: 'Show / hide the boards sidebar', def: '' },
    { id: 'settings', label: 'Open settings', def: ',' },
  ];
  let settings = { shortcuts: {}, stamps: {} };
  let recordingKey = null;
  let recordingCancelledAt = 0;
  const shortcutOf = (id) => (Object.prototype.hasOwnProperty.call(settings.shortcuts, id) ? settings.shortcuts[id] : (SHORTCUTS.find((a) => a.id === id) || {}).def || '');

  function normalizeSettings(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const shortcuts = {};
    const stamps = {};
    for (const a of SHORTCUTS) {
      if (r.shortcuts && typeof r.shortcuts[a.id] === 'string') shortcuts[a.id] = r.shortcuts[a.id].slice(0, 40);
      if (r.stamps && Number(r.stamps[a.id]) > 0) stamps[a.id] = Number(r.stamps[a.id]);
    }
    return { shortcuts, stamps };
  }
  /** Per shortcut, the newest change wins (so two devices can each change a different one). */
  function mergeSettings(L, R) {
    const out = { shortcuts: { ...L.shortcuts }, stamps: { ...L.stamps } };
    for (const [k, t] of Object.entries(R.stamps || {})) {
      if (t > (out.stamps[k] || 0)) {
        out.stamps[k] = t;
        if (Object.prototype.hasOwnProperty.call(R.shortcuts, k)) out.shortcuts[k] = R.shortcuts[k];
        else delete out.shortcuts[k];
      }
    }
    return normalizeSettings(out);
  }
  async function loadSettings() {
    settings = normalizeSettings(await DB.get('kv', 'settings').catch(() => null));
  }
  async function persistSettings() {
    let merged = settings;
    await DB.update('kv', 'settings', (cur) => (merged = mergeSettings(settings, normalizeSettings(cur)))).catch(() => {});
    settings = merged;
  }
  async function applySettingsFromSync(next) {
    if (JSON.stringify(next) === JSON.stringify(settings)) return false;
    settings = next;
    await persistSettings();
    renderShortcutHints();
    if (!$('settingsSheet').classList.contains('hidden')) renderShortcutList();
    return true;
  }
  async function setShortcut(id, combo) {
    settings.shortcuts[id] = combo;
    settings.stamps[id] = Date.now();
    await persistSettings();
    renderShortcutHints();
    if (tabChannel) tabChannel.postMessage({ type: 'settings-saved', from: TAB_ID });
    Sync.requestSync();
  }

  // Physical keys (e.code), so Alt+Shift+6 stays “6” and Alt+W works on a Mac (where Alt changes the character).
  function keyName(e) {
    const c = e.code || '';
    if (/^Key[A-Z]$/.test(c)) return c.slice(3);
    if (/^Digit\d$/.test(c)) return c.slice(5);
    if (/^Numpad\d$/.test(c)) return `Num${c.slice(6)}`;
    const map = { Slash: '/', Comma: ',', Period: '.', Semicolon: ';', Quote: "'", BracketLeft: '[', BracketRight: ']', Backslash: '\\', Minus: '-', Equal: '=', Backquote: '`', Space: 'Space', Enter: 'Enter', Tab: 'Tab', Backspace: 'Backspace', Delete: 'Delete', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown', Insert: 'Insert' };
    if (map[c]) return map[c];
    if (/^F\d{1,2}$/.test(c)) return c;
    return e.key && e.key.length === 1 ? e.key.toUpperCase() : e.key || '';
  }
  function comboOf(e) {
    if (['Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'CapsLock', 'Fn', 'OS'].includes(e.key)) return null;
    const k = keyName(e);
    if (!k || k === 'Unidentified' || k === 'Dead') return null;
    return [e.ctrlKey && 'Ctrl', e.metaKey && 'Cmd', e.altKey && 'Alt', e.shiftKey && 'Shift', k].filter(Boolean).join('+');
  }
  const kbdHTML = (k) => (k ? k.split('+').map((p) => `<span class="sb-kbd">${bmEsc(p)}</span>`).join('+') : '<span class="sb-none">Not set</span>');

  function runShortcut(id) {
    if (id === 'note') createNewNote();
    else if (id === 'column') addColumn();
    else if (id === 'board') openNewBoard();
    else if (id === 'edit') setBgEditing(!bgEditing);
    else if (id === 'search') openSearch();
    else if (id === 'bookmarks') toggleBookmarks();
    else if (id === 'glance') $('toggleAllViewBtn').click();
    else if (id === 'sidebar') toggleSidebar();
    else if (id === 'settings') openSettings();
  }
  function openSearch() {
    if (matchMedia('(max-width: 760px)').matches || !$('searchNotesInput').offsetParent) {
      toggleBookmarks(true);
      setTimeout(() => $('bmSearch').focus(), 60);
    } else $('searchNotesInput').focus();
  }

  function renderShortcutHints() {
    document.querySelectorAll('[data-kbd-for]').forEach((s) => {
      const k = shortcutOf(s.dataset.kbdFor);
      s.textContent = k;
      s.classList.toggle('hidden', !k);
    });
  }

  function renderShortcutList() {
    const list = $('shortcutList');
    list.innerHTML =
      SHORTCUTS.map((a) => {
        const k = shortcutOf(a.id);
        const rec = recordingKey === a.id;
        return `<div class="sb-row"><div class="sb-grow">${bmEsc(a.label)}</div>
          <button type="button" class="sb-keybtn ${rec ? 'sb-rec' : ''}" data-rec="${a.id}">${rec ? 'Press keys…' : kbdHTML(k)}</button>
          <button type="button" class="sb-mini" data-clear="${a.id}" title="No shortcut" aria-label="Clear shortcut" ${k ? '' : 'disabled'}>✕</button>
          <button type="button" class="sb-mini" data-reset="${a.id}" title="Reset to ${a.def ? bmEsc(a.def) : 'none'}" aria-label="Reset shortcut">↺</button></div>`;
      }).join('') +
      `<div class="sb-row"><div class="sb-grow">Open StickyBoard from any web page<div class="sb-sub">A Chrome shortcut · now Alt+Shift+S</div></div>
        <button type="button" class="sb-keybtn" id="chromeShortcutsBtn">${IS_EXTENSION ? 'Change in Chrome ↗' : 'Set in Chrome'}</button></div>`;
  }

  function initShortcuts() {
    $('shortcutList').addEventListener('click', async (e) => {
      const r = e.target.closest('[data-rec]');
      if (r) {
        recordingKey = recordingKey === r.dataset.rec ? null : r.dataset.rec;
        $('shortcutWarn').textContent = '';
        return renderShortcutList();
      }
      const c = e.target.closest('[data-clear]');
      if (c) {
        recordingKey = null;
        await setShortcut(c.dataset.clear, '');
        renderShortcutList();
        return showToast('Shortcut cleared · synced to your other devices');
      }
      const z = e.target.closest('[data-reset]');
      if (z) {
        recordingKey = null;
        await setShortcut(z.dataset.reset, SHORTCUTS.find((a) => a.id === z.dataset.reset).def);
        renderShortcutList();
        return showToast('Shortcut reset · synced to your other devices');
      }
      if (e.target.closest('#chromeShortcutsBtn')) {
        if (IS_EXTENSION && window.chrome && chrome.tabs) chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
        else showToast('In Chrome, open chrome://extensions/shortcuts to change it');
      }
    });
    $('resetShortcutsBtn').addEventListener('click', async () => {
      for (const a of SHORTCUTS) {
        settings.shortcuts[a.id] = a.def;
        settings.stamps[a.id] = Date.now();
      }
      await persistSettings();
      renderShortcutHints();
      renderShortcutList();
      Sync.requestSync();
      showToast('All shortcuts reset');
    });
    document.addEventListener(
      'keydown',
      (e) => {
        if (recordingKey) {
          e.preventDefault();
          e.stopPropagation();
          if (e.key === 'Escape') {
            recordingKey = null;
            recordingCancelledAt = Date.now(); // this Esc only cancels the recording, it doesn't close Settings
            $('shortcutWarn').textContent = '';
            return renderShortcutList();
          }
          if ((e.key === 'Backspace' || e.key === 'Delete') && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
            const id = recordingKey;
            recordingKey = null;
            setShortcut(id, '').then(renderShortcutList);
            return;
          }
          const c = comboOf(e);
          if (!c) return;
          const clash = SHORTCUTS.find((a) => a.id !== recordingKey && shortcutOf(a.id) === c);
          if (clash) {
            $('shortcutWarn').textContent = `${c} is already “${clash.label}”. Pick another, or clear that one first.`;
            return;
          }
          const id = recordingKey;
          recordingKey = null;
          $('shortcutWarn').textContent = '';
          setShortcut(id, c).then(() => {
            renderShortcutList();
            showToast(`${SHORTCUTS.find((a) => a.id === id).label} → ${c} · synced to your other devices`);
          });
          return;
        }
        if (e.repeat || e.isComposing) return;
        if (document.querySelector('#noteModal:not(.hidden),#confirmModal:not(.hidden),#syncModal:not(.hidden),#trashModal:not(.hidden),#safetyModal:not(.hidden),#remindersModal:not(.hidden)')) return;
        const typing = e.target.closest && e.target.closest('input:not([type=checkbox]),textarea,select,[contenteditable=true]');
        const c = comboOf(e);
        if (!c || (typing && !/^(Ctrl|Cmd|Alt)\+/.test(c))) return; // plain keys type text; Alt/Ctrl combinations work anywhere
        const a = SHORTCUTS.find((x) => shortcutOf(x.id) && shortcutOf(x.id) === c);
        if (!a) return;
        e.preventDefault();
        runShortcut(a.id);
      },
      true
    );
    renderShortcutHints();
  }

  // ---------- Settings sheet ----------
  function openSettings() {
    els.boardMenuDropdown.classList.add('hidden');
    $('settingsSheet').classList.remove('hidden');
    renderShortcutList();
    renderInstructions();
    renderThemeList();
    if (matchMedia('(max-width: 760px), (hover: none)').matches) $('secHelp').classList.add('sb-open');
  }
  function closeSettings() {
    $('settingsSheet').classList.add('hidden');
    recordingKey = null;
  }
  async function renderInstructions() {
    const info = Sync.info();
    const on = Sync.isOn();
    $('syncPill').textContent = on ? 'Connected' : 'Off';
    $('syncPill').className = `sb-pill ${on ? 'sb-ok' : 'sb-off'}`;
    $('syncStatusText').textContent = on && info ? `This device saves to ${info.owner}/${info.repo} as “${info.device}”.` : 'This device only saves here. Connect it to see the same boards everywhere.';
    let rem = 'Off on this device';
    try {
      if (!IS_EXTENSION && 'serviceWorker' in navigator) {
        const reg = await navigator.serviceWorker.getRegistration();
        const sub = reg && reg.pushManager ? await reg.pushManager.getSubscription() : null;
        if (sub) rem = 'On for this device';
      } else if (IS_EXTENSION) rem = 'Set up on your iPhone';
    } catch (_) {}
    $('remPill').textContent = rem;
    $('remPill').className = `sb-pill ${rem.startsWith('On') ? 'sb-ok' : 'sb-off'}`;
    $('settingsVersion').textContent = `StickyBoard v${APP_VERSION}${IS_EXTENSION ? ' · Chrome extension' : IS_STANDALONE ? ' · installed app' : ' · website'}`;
  }
  function initSettings() {
    $('settingsMenuBtn').addEventListener('click', openSettings);
    $('themesMenuBtn').addEventListener('click', () => {
      openSettings();
      $('secThemes').classList.add('sb-open');
    });
    $('closeSettingsBtn').addEventListener('click', closeSettings);
    $('settingsSheet').addEventListener('click', (e) => {
      if (e.target === $('settingsSheet')) closeSettings();
      const st = e.target.closest('.sb-sec > .sb-head');
      if (st) st.parentElement.classList.toggle('sb-open');
      const ss = e.target.closest('.sb-sub-sec > .sb-sub-head');
      if (ss) ss.parentElement.classList.toggle('sb-open');
    });
    // the instruction buttons open the existing setup screens
    $('syncMenuBtn').addEventListener('click', closeSettings);
    $('remindersMenuBtn').addEventListener('click', closeSettings, true);
    document.addEventListener('keydown', (e) => e.key === 'Escape' && !recordingKey && Date.now() - recordingCancelledAt > 300 && !$('settingsSheet').classList.contains('hidden') && closeSettings());
    // dark mode lives in the ⋮ menu
    $('themeToggleBtn').addEventListener('change', (e) => {
      state.theme = e.target.checked ? 'dark' : 'light';
      applyTheme();
      saveState();
    });
    $('saveTemplateMenuBtn').addEventListener('click', () => {
      els.boardMenuDropdown.classList.add('hidden');
      saveBoardAsTemplate();
    });
    // phone: the top-bar tools live in the ⋮ menu
    $('mSearchBtn').addEventListener('click', () => (els.boardMenuDropdown.classList.add('hidden'), openSearch()));
    $('mEditBoardBtn').addEventListener('click', () => (els.boardMenuDropdown.classList.add('hidden'), setBgEditing(true)));
    $('mAddColumnBtn').addEventListener('click', () => (els.boardMenuDropdown.classList.add('hidden'), addColumn()));
    $('mBookmarksBtn').addEventListener('click', () => (els.boardMenuDropdown.classList.add('hidden'), toggleBookmarks(true)));
    $('fabNewNote').addEventListener('click', () => createNewNote());
  }

  // ---------- Templates (layouts for new boards, synced as templates.json) ----------
  let templates = { list: [], deleted: {} };
  const DEFAULT_TEMPLATE_ID = 'default';
  const defaultLayout = () => ({ columns: getDefaultState().columns, bgItems: [] });
  function normalizeTemplates(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const list = (Array.isArray(r.list) ? r.list : Array.isArray(r.templates) ? r.templates : [])
      .filter((t) => t && t.id && t.id !== DEFAULT_TEMPLATE_ID)
      .map((t) => ({ id: String(t.id), name: String(t.name || 'Template').slice(0, 40), columns: normalizeColumns(Array.isArray(t.columns) ? t.columns : []), bgItems: normalizeBgItems(t.bgItems), createdAt: Number(t.createdAt) || 1, updatedAt: Number(t.updatedAt) || 0 }))
      .sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
    return { list, deleted: bmTimes(r.deleted) };
  }
  function mergeTemplates(L, R) {
    const deleted = { ...L.deleted };
    for (const [k, t] of Object.entries(R.deleted || {})) deleted[k] = Math.max(deleted[k] || 0, t);
    const m = new Map();
    for (const t of [...L.list, ...R.list]) {
      const p = m.get(t.id);
      if (!p || t.updatedAt > p.updatedAt) m.set(t.id, t);
    }
    const list = [...m.values()].filter((t) => {
      const d = deleted[t.id];
      if (d && d >= t.updatedAt) return false;
      if (d) delete deleted[t.id];
      return true;
    });
    return normalizeTemplates({ list, deleted });
  }
  const templatesShared = (t) => ({ list: t.list, deleted: t.deleted });
  async function loadTemplates() {
    templates = normalizeTemplates(await DB.get('kv', 'templates').catch(() => null));
  }
  async function persistTemplates() {
    let merged = templates;
    await DB.update('kv', 'templates', (cur) => (merged = mergeTemplates(templates, normalizeTemplates(cur)))).catch(() => {});
    templates = merged;
  }
  async function templatesChanged() {
    await persistTemplates();
    if (tabChannel) tabChannel.postMessage({ type: 'settings-saved', from: TAB_ID });
    Sync.requestSync();
  }
  async function applyTemplatesFromSync(next) {
    if (JSON.stringify(templatesShared(next)) === JSON.stringify(templatesShared(templates))) return false;
    templates = next;
    await persistTemplates();
    if (!$('nbPopover').classList.contains('hidden')) renderNewBoard();
    return true;
  }
  const layoutOf = (s) => ({ columns: JSON.parse(JSON.stringify(s.columns)), bgItems: JSON.parse(JSON.stringify(s.bgItems || [])) });

  async function saveBoardAsTemplate() {
    const n = templates.list.length + 1;
    const name = await promptDialog({ title: 'Save this layout as a template', message: 'Saves the columns, rows, headings and text, not the notes. It shows up under ＋ New board on all your devices.', value: `Template ${n}`, okLabel: 'Save Template' });
    if (name == null) return;
    const now = Date.now();
    const t = { id: uid('tpl'), name: name.trim() || `Template ${n}`, ...layoutOf(state), createdAt: now, updatedAt: now };
    templates.list.push(t);
    await templatesChanged();
    showToast(`💾 Saved template “${t.name}”`);
  }

  // ---------- New board picker ----------
  let pickedTemplate = DEFAULT_TEMPLATE_ID;
  function previewHTML(layout) {
    const all = [...layout.columns.map((c) => ({ ...c, kind: 'c' })), ...layout.bgItems.map((b) => ({ ...b, kind: b.type }))];
    const maxX = Math.max(1200, ...all.map((p) => p.x + p.w));
    const k = 84 / maxX;
    const top = Math.min(0, ...all.map((p) => p.y));
    return all
      .map((p) => {
        const x = p.x * k;
        const y = (p.y - top) * k;
        if (p.kind === 'c') return `<i class="nb-c" style="left:${x}px;top:${y}px;width:${p.w * k}px;height:${p.h ? p.h * k : 54}px"></i>`;
        if (p.kind === 'row') return `<i class="nb-r" style="left:${x}px;top:${y}px;width:${p.w * k}px;height:${p.h * k}px"></i>`;
        return `<i class="nb-t" style="left:${x}px;top:${y + 2}px;width:${Math.min(30, p.w * k)}px"></i>`;
      })
      .join('');
  }
  function renderNewBoard() {
    const all = [{ id: DEFAULT_TEMPLATE_ID, name: 'Default', builtin: true, ...defaultLayout() }, ...templates.list];
    if (!all.some((t) => t.id === pickedTemplate)) pickedTemplate = DEFAULT_TEMPLATE_ID;
    $('nbTemplates').innerHTML = all
      .map(
        (t) => `<div class="nb-tpl ${pickedTemplate === t.id ? 'nb-pick' : ''}" data-tpl="${t.id}" role="menuitemradio" aria-checked="${pickedTemplate === t.id}" tabindex="0">
          <span class="nb-pv">${previewHTML(t)}</span>
          <span class="nb-nm">${bmEsc(t.name)}<small>${t.builtin ? `${t.columns.length} columns · used if you don't pick one` : `${t.columns.length} column${t.columns.length === 1 ? '' : 's'}${t.bgItems.length ? ` · ${t.bgItems.length} more` : ''}`}</small></span>
          ${t.builtin ? '' : `<button type="button" class="nb-more" data-tpl-menu="${t.id}" aria-label="Template options">⋯</button>`}</div>`
      )
      .join('');
  }
  function openNewBoard(anchor) {
    pickedTemplate = DEFAULT_TEMPLATE_ID;
    renderNewBoard();
    const pop = $('nbPopover');
    pop.classList.remove('hidden');
    $('nbNameInput').value = '';
    const a = (anchor || $('newBoardBtn')).getBoundingClientRect();
    const phone = matchMedia('(max-width: 760px)').matches;
    if (phone || !a.width) {
      pop.style.left = '';
      pop.style.top = '';
    } else {
      pop.style.left = `${Math.min(a.right + 8, innerWidth - pop.offsetWidth - 8)}px`;
      pop.style.top = `${Math.max(8, Math.min(a.bottom - pop.offsetHeight, innerHeight - pop.offsetHeight - 8))}px`;
    }
    closeDrawer();
    setTimeout(() => $('nbNameInput').focus({ preventScroll: true }), 30);
  }
  const closeNewBoard = () => $('nbPopover').classList.add('hidden');

  async function createBoardFrom(tplId, name) {
    const t = tplId === DEFAULT_TEMPLATE_ID ? { name: 'Default', builtin: true, ...defaultLayout() } : templates.list.find((x) => x.id === tplId) || { builtin: true, ...defaultLayout() };
    const id = uid('board');
    const now = Date.now();
    const boardName = (name || '').trim() || (t.builtin ? 'New board' : t.name);
    boardsIndex.boards.push({ id, name: boardName, createdAt: now, nameUpdatedAt: now });
    await DB.put('kv', boardKey(id), blankBoardState({ layout: JSON.parse(JSON.stringify({ columns: t.columns, bgItems: t.bgItems })) }));
    await saveIndex();
    await switchBoard(id);
    showToast(`Created “${boardName}”${t.builtin ? '' : ` from “${t.name}”`}`);
  }
  async function createBoard() {
    openNewBoard();
  }

  function templateMenu(id, anchor) {
    const t = templates.list.find((x) => x.id === id);
    if (!t) return;
    bmOpenMenu(anchor, '<button data-x="ren">✏️ Rename</button><button data-x="upd">🔄 Replace with this board’s layout</button><button data-x="del" class="bm-danger">🗑 Delete template</button>', async (b) => {
      if (b.dataset.x === 'ren') {
        const n = await promptDialog({ title: 'Rename template', value: t.name, okLabel: 'Rename' });
        if (n && n.trim()) {
          t.name = n.trim().slice(0, 40);
          t.updatedAt = Date.now();
        }
      } else if (b.dataset.x === 'upd') {
        Object.assign(t, layoutOf(state), { updatedAt: Date.now() });
        showToast(`“${t.name}” now matches this board`);
      } else if (b.dataset.x === 'del') {
        templates.list = templates.list.filter((x) => x !== t);
        templates.deleted[t.id] = Date.now();
        showToast('Template deleted (boards made from it stay)');
      }
      await templatesChanged();
      if (!$('nbPopover').classList.contains('hidden')) renderNewBoard();
    });
  }

  function initNewBoard() {
    const pop = $('nbPopover');
    pop.addEventListener('click', (e) => {
      e.stopPropagation();
      const m = e.target.closest('[data-tpl-menu]');
      if (m) return templateMenu(m.dataset.tplMenu, m);
      const p = e.target.closest('[data-tpl]');
      if (p) {
        pickedTemplate = p.dataset.tpl;
        renderNewBoard();
        $('nbNameInput').focus({ preventScroll: true });
        return;
      }
      if (e.target.closest('#nbCreateBtn')) {
        closeNewBoard();
        createBoardFrom(pickedTemplate, $('nbNameInput').value);
      } else if (e.target.closest('#nbSaveTplBtn')) {
        closeNewBoard();
        saveBoardAsTemplate();
      }
    });
    $('nbNameInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        closeNewBoard();
        createBoardFrom(pickedTemplate, $('nbNameInput').value);
      } else if (e.key === 'Escape') closeNewBoard();
    });
    document.addEventListener('pointerdown', (e) => !pop.classList.contains('hidden') && !e.target.closest('#nbPopover,#newBoardBtn,.bm-menu') && closeNewBoard());
    $('newBoardBtn').addEventListener('click', (e) => {
      e.stopPropagation();
      if (pop.classList.contains('hidden')) openNewBoard($('newBoardBtn'));
      else closeNewBoard();
    });
  }

  // ---------- Boards sidebar ----------
  const BOARD_COLORS = ['#4f46e5', '#16a34a', '#0284c7', '#ea580c', '#e11d48', '#7c3aed', '#ca8a04', '#0891b2'];
  const boardColor = (id) => BOARD_COLORS[[...id].reduce((a, c) => a + c.charCodeAt(0), 0) % BOARD_COLORS.length];
  let uiPrefs = { sidebarMini: false, sidebarHidden: false };
  const noteCounts = new Map();
  const sidebarWidth = () => {
    const sb = $('boardSidebar');
    return sb && !matchMedia('(max-width: 760px)').matches && !sb.classList.contains('hidden') ? sb.offsetWidth : 0;
  };
  function renderSidebar() {
    const list = $('boardList');
    if (!list || !boardsIndex) return;
    noteCounts.set(boardsIndex.activeId, state ? state.notes.length : 0);
    list.innerHTML = boardsIndex.boards
      .map((b) => {
        const cur = b.id === boardsIndex.activeId;
        const n = noteCounts.has(b.id) ? noteCounts.get(b.id) : '';
        return `<div class="sb-board ${cur ? 'sb-cur' : ''}" role="listitem" data-board="${bmEsc(b.id)}" tabindex="0" title="${bmEsc(b.name)}" ${cur ? 'aria-current="true"' : ''}>
          <span class="sb-dot" style="background:${boardColor(b.id)}">${bmEsc((b.name.trim()[0] || '?').toUpperCase())}</span>
          <span class="sb-bn">${bmEsc(b.name)}</span><span class="sb-bc">${n}</span>
          <button type="button" class="sb-bm" data-board-menu="${bmEsc(b.id)}" aria-label="Options for ${bmEsc(b.name)}">⋯</button></div>`;
      })
      .join('');
    $('boardCount').textContent = boardsIndex.boards.length;
    $('curBoardName').textContent = activeBoard().name;
    $('boardPickDot').style.background = boardColor(boardsIndex.activeId);
    $('boardPickBtn').title = `Board: ${activeBoard().name} — tap to switch`;
    // fill in note counts for the other boards
    boardsIndex.boards.forEach(async (b) => {
      if (b.id === boardsIndex.activeId) return;
      const raw = await DB.get('kv', boardKey(b.id)).catch(() => null);
      const n = raw && Array.isArray(raw.notes) ? raw.notes.length : 0;
      noteCounts.set(b.id, n);
      const cell = list.querySelector(`[data-board="${CSS.escape(b.id)}"] .sb-bc`);
      if (cell) cell.textContent = n;
    });
  }
  function closeDrawer() {
    $('boardSidebar').classList.remove('sb-drawer');
    $('sideScrim').classList.add('hidden');
  }
  function toggleSidebar() {
    if (matchMedia('(max-width: 760px)').matches) {
      const open = !$('boardSidebar').classList.contains('sb-drawer');
      $('boardSidebar').classList.toggle('sb-drawer', open);
      $('sideScrim').classList.toggle('hidden', !open);
      return;
    }
    uiPrefs.sidebarMini = !uiPrefs.sidebarMini;
    applySidebarPrefs();
    DB.put('kv', 'ui_prefs', uiPrefs).catch(() => {});
  }
  function applySidebarPrefs() {
    const sb = $('boardSidebar');
    sb.classList.toggle('sb-mini', !!uiPrefs.sidebarMini);
    $('sidebarCollapseBtn').textContent = uiPrefs.sidebarMini ? '»' : '«';
    $('sidebarCollapseBtn').title = uiPrefs.sidebarMini ? 'Expand sidebar' : 'Collapse sidebar';
    if (typeof applyBmLayout === 'function') applyBmLayout();
  }
  async function reorderBoards(id, targetId, after) {
    const list = boardsIndex.boards;
    const from = list.findIndex((b) => b.id === id);
    const [m] = list.splice(from, 1);
    const to = list.findIndex((b) => b.id === targetId) + (after ? 1 : 0);
    list.splice(to, 0, m);
    const now = Date.now();
    list.forEach((b, i) => {
      b.order = i;
      b.orderUpdatedAt = now;
    });
    await saveIndex();
    renderSidebar();
    Sync.requestSync();
  }
  async function boardMenu(id, anchor) {
    const b = boardsIndex.boards.find((x) => x.id === id);
    if (!b) return;
    bmOpenMenu(
      anchor,
      `<button data-x="open">📂 Open</button><button data-x="ren">✏️ Rename</button><button data-x="tpl">💾 Save layout as template</button><button data-x="dup">⧉ Duplicate layout</button>${boardsIndex.boards.length > 1 ? '<button data-x="del" class="bm-danger">🗑 Delete board</button>' : ''}`,
      async (btn) => {
        const x = btn.dataset.x;
        if (x === 'open') return switchBoard(id).then(closeDrawer);
        if (x === 'ren') {
          const name = await promptDialog({ title: 'Rename board', value: b.name, okLabel: 'Rename' });
          if (name && name.trim() && name.trim() !== b.name) {
            b.name = name.trim();
            b.nameUpdatedAt = Date.now();
            await saveIndex();
            renderBoardSelector();
            Sync.requestSync();
          }
          return;
        }
        if (id !== boardsIndex.activeId) await switchBoard(id);
        if (x === 'tpl') return saveBoardAsTemplate();
        if (x === 'del') return deleteBoard();
        if (x === 'dup') {
          const nid = uid('board');
          const now = Date.now();
          const idx = boardsIndex.boards.findIndex((y) => y.id === id);
          boardsIndex.boards.splice(idx + 1, 0, { id: nid, name: `${b.name} copy`, createdAt: now, nameUpdatedAt: now });
          boardsIndex.boards.forEach((y, i) => {
            y.order = i;
            y.orderUpdatedAt = now;
          });
          await DB.put('kv', boardKey(nid), blankBoardState({ layout: layoutOf(state) }));
          await saveIndex();
          await switchBoard(nid);
          showToast('Layout copied to a new board (no notes)');
        }
      }
    );
  }
  async function initSidebar() {
    const p = await DB.get('kv', 'ui_prefs').catch(() => null);
    if (p && typeof p === 'object') uiPrefs = { ...uiPrefs, ...p };
    applySidebarPrefs();
    const list = $('boardList');
    let drag = null;
    list.addEventListener('pointerdown', (e) => {
      const r = e.target.closest('[data-board]');
      if (!r || e.target.closest('[data-board-menu]') || e.button > 0) return;
      drag = { id: r.dataset.board, el: r, sy: e.clientY, on: false, t: null };
    });
    document.addEventListener('pointermove', (e) => {
      if (!drag) return;
      if (!drag.on && Math.abs(e.clientY - drag.sy) < 6) return;
      drag.on = true;
      drag.el.classList.add('sb-dragging');
      list.querySelectorAll('.sb-drop-above,.sb-drop-below').forEach((x) => x.classList.remove('sb-drop-above', 'sb-drop-below'));
      const t = document.elementFromPoint(e.clientX, e.clientY);
      const row = t && t.closest('#boardList [data-board]');
      if (row && row !== drag.el) {
        const r = row.getBoundingClientRect();
        drag.t = row.dataset.board;
        drag.after = e.clientY > r.top + r.height / 2;
        row.classList.add(drag.after ? 'sb-drop-below' : 'sb-drop-above');
      } else drag.t = null;
    });
    document.addEventListener('pointerup', () => {
      if (!drag) return;
      const d = drag;
      drag = null;
      list.querySelectorAll('.sb-drop-above,.sb-drop-below,.sb-dragging').forEach((x) => x.classList.remove('sb-drop-above', 'sb-drop-below', 'sb-dragging'));
      if (!d.on) {
        if (d.id !== boardsIndex.activeId) switchBoard(d.id);
        closeDrawer();
        return;
      }
      if (d.t) reorderBoards(d.id, d.t, d.after).then(() => showToast('Board order saved'));
    });
    list.addEventListener('keydown', (e) => {
      const r = e.target.closest('[data-board]');
      if (r && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        switchBoard(r.dataset.board).then(closeDrawer);
      }
    });
    list.addEventListener('click', (e) => {
      const m = e.target.closest('[data-board-menu]');
      if (m) {
        e.stopPropagation();
        boardMenu(m.dataset.boardMenu, m);
      }
    });
    $('sidebarCollapseBtn').addEventListener('click', toggleSidebar);
    $('drawerBtn').addEventListener('click', toggleSidebar);
    $('sideScrim').addEventListener('click', closeDrawer);
    renderSidebar();
  }

  // ==================== BOOT ====================
  async function boot() {
    cacheElements();
    await DB.open();
    await loadIndex();
    await checkVersionChange();
    state = await loadState();
    await loadBookmarks();
    await loadSettings();
    await loadTemplates();
    await loadThemes(); // before the first paint, so the board doesn't flash the default look
    purgeExpiredTrash(state);
    await saveIndex();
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
    initV22UI();
    await loadSecUi();
    initBookmarks();
    initNoteBookmarks();
    initSections();
    initThemes();
    initBoardLayer();
    initShortcuts();
    initSettings();
    initNewBoard();
    await initSidebar();
    initDueDates();
    initReminders();
    await Sync.init();
    await ingestQuickNotes();
    showSafetyNotice();
    if (DB.isMemory) showToast('⚠️ Browser storage is blocked — changes will not be kept', null, 6000);
    else if (bootMessage) showToast(bootMessage, null, 4000);
    setTimeout(collectGarbageFiles, 4000);
    window.__stickyboard = { get state() { return state; }, version: APP_VERSION, syncNow: () => Sync.syncNow(), merge: Sync._merge, get boards() { return boardsIndex; }, get bookmarks() { return bookmarks; }, get settings() { return settings; }, get templates() { return templates; }, switchBoard: (id) => switchBoard(id), gc: () => collectGarbageFiles(), undo: () => History.undo(), markdown: () => boardToMarkdown(state, boardName(boardsIndex.activeId)) }; // handy for debugging & tests
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();

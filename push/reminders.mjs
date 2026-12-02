/* StickyBoard reminder sender (runs in GitHub Actions inside your private notes repo).
 * Reads every board, finds notes with a due date, and sends a web push to each device in push.json:
 *   • 3 days before the due date ("Due in 3 days")
 *   • at the due time (all-day dates: 9:00 AM on the day)
 * push-sent.json remembers what was already sent so nothing repeats. */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const webpush = require('web-push');

const ROOT = process.env.STICKYBOARD_DIR || process.cwd();
const NOW = Number(process.env.STICKYBOARD_NOW) || Date.now();
const DAY = 864e5;
const LATE_WINDOW = 36 * 3600e3; // don't send reminders that are more than 36 h old (e.g. right after setup)

const readJson = (p, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));
  } catch (_) {
    return fallback;
  }
};

const push = readJson('push.json', null);
if (!push || !push.vapid || !Array.isArray(push.subscriptions) || !push.subscriptions.length) {
  console.log('No devices have reminders turned on.');
  process.exit(0);
}
const sentFile = readJson('push-sent.json', {});
const sentBefore = JSON.stringify({ sent: sentFile.sent || {}, gone: sentFile.gone || [], testDone: sentFile.testDone || 0 }); // snapshot before anything changes
const sent = sentFile.sent && typeof sentFile.sent === 'object' ? sentFile.sent : {};
const gone = new Set(Array.isArray(sentFile.gone) ? sentFile.gone : []);
const appUrl = push.appUrl || 'https://jonathanbrauer-source.github.io/stickyboard/';
const subject = [push.vapid.subject, appUrl].find((u) => /^(https:|mailto:)/.test(u || '')) || 'https://jonathanbrauer-source.github.io/stickyboard/';
webpush.setVapidDetails(subject, push.vapid.publicKey, push.vapid.privateKey);

// ---- collect notes from every board ----
const index = readJson('boards.json', { boards: [{ id: 'default', name: 'Main Board' }] });
const boards = (Array.isArray(index.boards) && index.boards.length ? index.boards : [{ id: 'default', name: 'Main Board' }]).filter((b) => !(index.deletedBoards || {})[b.id]);
const notes = [];
for (const b of boards) {
  const data = readJson(b.id === 'default' ? 'board.json' : `boards/${b.id}.json`, null);
  if (!data || !Array.isArray(data.notes)) continue;
  for (const n of data.notes) if (n && n.due && Number(n.due.at) > 0) notes.push({ ...n, boardId: b.id, boardName: b.name || 'Board' });
}

const clock = (t) => new Date(t).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: push.timeZone || 'America/New_York' });
const plain = (s) => String(s || '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[*_`#>]/g, '').replace(/\s+/g, ' ').trim();
const messages = [];
for (const n of notes) {
  const at = Number(n.due.at);
  const title = plain(n.title) || plain(n.body).slice(0, 60) || 'A note';
  const url = `${appUrl}?board=${encodeURIComponent(n.boardId)}&note=${encodeURIComponent(n.id)}`;
  const where = boards.length > 1 ? ` · ${n.boardName}` : '';
  const events = [
    { kind: '3day', fire: at - 3 * DAY, head: Math.round((at - NOW) / DAY) <= 1 ? '📅 Due tomorrow' : `📅 Due in ${Math.round((at - NOW) / DAY)} days`, skip: at - NOW < DAY }, // too close for a heads-up: the “due” one is coming
    { kind: 'due', fire: at, head: n.due.allDay ? '📅 Due today' : `⏰ Due now (${clock(at)})` },
  ];
  for (const ev of events) {
    const key = `${n.id}|${ev.kind}|${at}`;
    if (ev.skip || sent[key] || ev.fire > NOW || NOW - ev.fire > LATE_WINDOW) continue;
    messages.push({ key, payload: { title: ev.head, body: `${title}${where}`, url, tag: `${n.id}-${ev.kind}` } });
  }
}
if (push.test && Number(push.test.requestedAt) > Number(sentFile.testDone || 0)) {
  messages.push({ key: null, test: true, payload: { title: '🔔 StickyBoard reminders are on', body: 'This is a test. Notes with a due date will remind you here.', url: appUrl, tag: 'stickyboard-test' } });
}

// ---- send ----
let ok = 0;
let failed = 0;
for (const m of messages) {
  let delivered = false;
  for (const s of push.subscriptions) {
    if (!s || !s.endpoint || gone.has(s.endpoint)) continue;
    if (m.test && push.test.endpoint && push.test.endpoint !== s.endpoint) continue;
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: s.keys }, JSON.stringify(m.payload), { TTL: 24 * 3600, urgency: 'high' });
      delivered = true;
      ok++;
    } catch (err) {
      failed++;
      console.log(`Push to ${s.device || 'a device'} failed: ${err.statusCode || ''} ${err.body || err.message}`);
      if (err.statusCode === 404 || err.statusCode === 410) gone.add(s.endpoint); // device turned reminders off / app removed
    }
  }
  if (m.key && delivered) sent[m.key] = NOW;
  if (m.test) sentFile.testDone = Number(push.test.requestedAt);
}

// forget entries for due dates long past
for (const [k, t] of Object.entries(sent)) if (NOW - t > 90 * DAY) delete sent[k];
const out = { sent, gone: [...gone], testDone: sentFile.testDone || 0, lastRun: NOW, lastResult: { sent: ok, failed, checkedNotes: notes.length } };
const sentAfter = JSON.stringify({ sent: out.sent, gone: out.gone, testDone: out.testDone });
// only commit when something changed, or once a day so the app can show the checker is alive
if (sentBefore !== sentAfter || NOW - Number(sentFile.lastRun || 0) > DAY) fs.writeFileSync(path.join(ROOT, 'push-sent.json'), JSON.stringify(out, null, 1) + '\n');
console.log(`Checked ${notes.length} note(s) with due dates · sent ${ok} · failed ${failed}`);

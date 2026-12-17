// Browser test suite. Open tests/index.html over http (e.g. python -m http.server) and read the results.
// Uses only invented tasks.
import { createFakeGitHub } from './fake-github.js';
import { memoryDb } from '../js/localdb.js';
import { Engine, NeedPassphrase, DATA_PATH, INBOX_DIR, BACKUP_DIR } from '../js/sync.js';
import { deriveKey, kdfParams, newSalt, encryptDoc, decryptDoc, generateQuickKey, encryptInboxItem, decryptInboxItem, DecryptError } from '../js/crypto.js';
import { newDoc, newTask, parseQuick, nextDue, syncAnchor, mergeDocs, completeTask, canon, listNames, TOMBSTONE_DAYS } from '../js/model.js';
import { csvExport } from '../js/csv.js';

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
function eq(a, b, msg) { const A = JSON.stringify(a), B = JSON.stringify(b); if (A !== B) throw new Error(`${msg || 'Not equal'}: got ${A}, expected ${B}`); }
function ok(v, msg) { if (!v) throw new Error(msg || 'Expected true'); }
async function rejects(p, check, msg) { try { await p; } catch (e) { if (check && !check(e)) throw new Error(`${msg || 'Wrong error'}: ${e && e.message}`); return e; } throw new Error(msg || 'Expected an error'); }
const PASS = 'correct horse battery staple';
const DAY = 86400000;

/* ---------- Encryption ---------- */
test('Encrypt and decrypt round trip', async () => {
  const kdf = kdfParams(newSalt()); const key = await deriveKey(PASS, kdf);
  const doc = newDoc(); doc.tasks.push(newTask({ title: 'Invented task \u00E9\u4E2D' }));
  const env = await encryptDoc(doc, key, kdf);
  ok(!JSON.stringify(env).includes('Invented'), 'plaintext must not appear');
  eq((await decryptDoc(env, key)).tasks[0].title, 'Invented task \u00E9\u4E2D');
  const env2 = await encryptDoc(doc, key, kdf);
  ok(env.cipher.iv !== env2.cipher.iv, 'fresh IV each save');
});
test('Wrong passphrase is rejected', async () => {
  const kdf = kdfParams(newSalt());
  const env = await encryptDoc(newDoc(), await deriveKey(PASS, kdf), kdf);
  await rejects(decryptDoc(env, await deriveKey('wrong passphrase', kdf)), e => e instanceof DecryptError);
});
test('Tampering with the header or ciphertext is detected', async () => {
  const kdf = kdfParams(newSalt()); const key = await deriveKey(PASS, kdf);
  const env = await encryptDoc(newDoc(), key, kdf);
  await rejects(decryptDoc(Object.assign({}, env, { kdf: Object.assign({}, env.kdf, { iterations: 600001 }) }), key), e => e instanceof DecryptError);
  const ct = env.ciphertext; const flipped = (ct[5] === 'A' ? 'B' : 'A');
  await rejects(decryptDoc(Object.assign({}, env, { ciphertext: ct.slice(0, 5) + flipped + ct.slice(6) }), key), e => e instanceof DecryptError);
});
test('Quick-add items: public key encrypts, only the private key decrypts', async () => {
  const k = await generateQuickKey(), other = await generateQuickKey();
  const item = await encryptInboxItem({ v: 1, task: { title: 'Invented quick task' } }, { id: k.id, publicJwk: k.publicJwk });
  ok(!JSON.stringify(item).includes('Invented'));
  ok(!('d' in k.publicJwk), 'public key must not contain the private part');
  eq((await decryptInboxItem(item, [k])).task.title, 'Invented quick task');
  await rejects(decryptInboxItem(item, [Object.assign({}, other, { id: k.id })]), e => e instanceof DecryptError);
  await rejects(decryptInboxItem(item, [other]), e => e instanceof DecryptError);
});

/* ---------- Quick-add parsing ---------- */
test('Quick-add syntax', () => {
  const td = '2026-12-16'; // a Wednesday
  eq(parseQuick('Draft abstract #Research +Book_manuscript !high ^fri', td), { title: 'Draft abstract', category: 'Research', project: 'Book manuscript', priority: 3, due: '2026-12-18' });
  eq(parseQuick('Call ^tom !u', td).due, '2026-12-17');
  eq(parseQuick('x ^wed', td).due, '2026-12-23');
  eq(parseQuick('x ^+3d', td).due, '2026-12-19');
  eq(parseQuick('x ^+2w', td).due, '2026-12-30');
  eq(parseQuick('x ^24-12', td).due, '2026-12-24');
  eq(parseQuick('x ^01-02', td).due, '2027-02-01');
  eq(parseQuick('x ^31-02', td).due, null);
  eq(parseQuick('x ^nextweek', td).due, '2026-12-21');
  eq(parseQuick('Email re #2 and !important', td).title, 'Email re and !important');
  eq(parseQuick('Read +3d', td).project, null);
});

/* ---------- Recurrence ---------- */
const rec = (due, r) => { const t = newTask({ due, recurrence: Object.assign({ interval: 1, weekdays: [], monthlyMode: 'date', basis: 'due' }, r) }); syncAnchor(t); return t; };
test('Monthly on the 31st survives short months', () => {
  const t = rec('2027-01-31', { freq: 'monthly' });
  eq(nextDue(t, '2027-01-31'), '2027-02-28');
  t.due = '2027-02-28'; eq(nextDue(t, '2027-02-28'), '2027-03-31');
});
test('Leap day yearly falls back to 28 February', () => {
  const t = rec('2028-02-29', { freq: 'yearly' });
  eq(nextDue(t, '2028-02-29'), '2029-02-28');
});
test('Monthly nth weekday, including "last"', () => {
  eq(nextDue(rec('2027-01-12', { freq: 'monthly', monthlyMode: 'nth' }), '2027-01-12'), '2027-02-09'); // second Tuesday
  eq(nextDue(rec('2027-01-29', { freq: 'monthly', monthlyMode: 'nth' }), '2027-01-29'), '2027-02-26'); // last Friday
});
test('Weekly on several days and every 2 weeks', () => {
  eq(nextDue(rec('2027-01-04', { freq: 'weekly', weekdays: [0, 3] }), '2027-01-04'), '2027-01-07');
  eq(nextDue(rec('2027-01-07', { freq: 'weekly', weekdays: [0, 3] }), '2027-01-07'), '2027-01-11');
  eq(nextDue(rec('2027-01-04', { freq: 'weekly', weekdays: [0], interval: 2 }), '2027-01-04'), '2027-01-18');
});
test('Daily across the clock change and counted from completion', () => {
  eq(nextDue(rec('2027-03-27', { freq: 'daily' }), '2027-03-27'), '2027-03-28');
  eq(nextDue(rec('2027-03-28', { freq: 'daily' }), '2027-03-28'), '2027-03-29');
  eq(nextDue(rec('2027-10-30', { freq: 'daily', interval: 2 }), '2027-10-30'), '2027-11-01');
  eq(nextDue(rec('2027-01-01', { freq: 'daily', interval: 3, basis: 'completion' }), '2027-01-10'), '2027-01-13');
});
test('Completing a recurring task archives it and creates the next with subtasks reset', () => {
  const doc = newDoc();
  const t = rec('2027-01-04', { freq: 'weekly', weekdays: [0] }); t.subtasks = [{ id: 's1', title: 'Step', done: true }];
  doc.tasks.push(t);
  const next = completeTask(doc, t, '2027-01-04');
  eq(t.status, 'completed'); eq(next.due, '2027-01-11'); eq(next.subtasks[0].done, false); eq(doc.tasks.length, 2);
});

/* ---------- Merge ---------- */
test('Merge: newer edit wins per task; deletions survive', () => {
  const a = newDoc(), b = newDoc(), n = Date.now() - 10 * DAY;
  const t = newTask({ id: 'task-aaaa1', title: 'Original', updatedAt: n });
  a.tasks.push(Object.assign({}, t, { title: 'Edited on A', updatedAt: n + 1000 }));
  b.tasks.push(Object.assign({}, t, { title: 'Edited on B', updatedAt: n + 2000 }));
  eq(mergeDocs(a, b).tasks[0].title, 'Edited on B');
  eq(mergeDocs(b, a).tasks[0].title, 'Edited on B');
  const c = newDoc(); c.tasks.push(Object.assign({}, t, { deletedAt: n + 3000, updatedAt: n + 3000 }));
  eq(mergeDocs(b, c).tasks[0].deletedAt, n + 3000);
  eq(mergeDocs(c, b).tasks[0].deletedAt, n + 3000);
});
test('Merge: old tombstones are purged', () => {
  const now = Date.now(); const a = newDoc();
  a.tasks.push(newTask({ id: 'task-old00', deletedAt: now - (TOMBSTONE_DAYS + 1) * DAY, updatedAt: now - (TOMBSTONE_DAYS + 1) * DAY }));
  a.tasks.push(newTask({ id: 'task-new00', deletedAt: now - DAY, updatedAt: now - DAY }));
  eq(mergeDocs(a, newDoc(), { now }).tasks.map(t => t.id), ['task-new00']);
});
test('Merge: a long-unsynced device can\u2019t bring back deleted tasks', () => {
  const now = Date.now(), lastSync = now - 120 * DAY;
  const local = newDoc(); local.tasks.push(newTask({ id: 'task-gone1', title: 'Deleted elsewhere, tombstone purged', updatedAt: lastSync - DAY }));
  local.tasks.push(newTask({ id: 'task-mine1', title: 'Added on this device after last sync', updatedAt: lastSync + DAY }));
  const merged = mergeDocs(local, newDoc(), { staleSince: lastSync, now });
  eq(merged.tasks.map(t => t.id), ['task-mine1']);
});
test('Lists: case-insensitive, deletable, re-creatable', () => {
  const d = newDoc();
  eq(canon(d, 'projects', 'Journal'), 'Journal'); eq(canon(d, 'projects', 'journal'), 'Journal');
  d.lists.projects.Journal = { updatedAt: 1, deletedAt: 1 };
  eq(listNames(d, 'projects'), []); eq(canon(d, 'projects', 'JOURNAL'), 'JOURNAL');
});
test('CSV export guards against spreadsheet formulas', () => {
  const doc = newDoc(); doc.tasks.push(newTask({ title: '=HYPERLINK("x")', notes: 'a,"b"\nc' }));
  const csv = csvExport(doc.tasks);
  ok(csv.includes(`"'=HYPERLINK(""x"")"`), 'formula neutralised'); ok(csv.includes('"a,""b""\nc"'), 'quoted');
});

/* ---------- Engine with a fake GitHub ---------- */
function world() {
  const gh = createFakeGitHub();
  gh.addRepo('me', 'tasks-data', 'tok-data'); gh.addRepo('me', 'tasks-inbox', 'tok-inbox');
  const data = { owner: 'me', repo: 'tasks-data', token: 'tok-data' }, inbox = { owner: 'me', repo: 'tasks-inbox', token: 'tok-inbox' };
  const device = (opts = {}) => { let online = true; const e = new Engine(Object.assign({ db: memoryDb(), fetchImpl: gh.fetch, online: () => online }, opts)); e.setOnline = v => { online = v; }; return e; };
  return { gh, data, inbox, device };
}
async function remoteDoc(w, key) { const f = w.gh.repo('me', 'tasks-data').files.get(DATA_PATH); return decryptDoc(JSON.parse(f.content), key); }

test('Setup refuses a public repository and existing data', async () => {
  const w = world(); w.gh.repo('me', 'tasks-data').private = false;
  await rejects(w.device().createNew({ data: w.data, inbox: w.inbox, passphrase: PASS }), e => /public/.test(e.message));
  w.gh.repo('me', 'tasks-data').private = true;
  await w.device().createNew({ data: w.data, inbox: w.inbox, passphrase: PASS });
  await rejects(w.device().createNew({ data: w.data, inbox: w.inbox, passphrase: PASS }), e => /already holds/.test(e.message));
});
test('Two full devices: edits merge, conflicts retry, nothing is lost', async () => {
  const w = world();
  const pc = w.device(); await pc.load(); await pc.createNew({ data: w.data, inbox: w.inbox, passphrase: PASS });
  await pc.quickAdd({ title: 'From PC', project: 'Journal' }); await pc.flush();
  const laptop = w.device(); await laptop.load(); await laptop.connectFull({ data: w.data, inbox: w.inbox, passphrase: PASS });
  eq(laptop.doc.tasks.map(t => t.title), ['From PC']);
  eq(listNames(laptop.doc, 'projects'), ['Journal']);
  await pc.quickAdd({ title: 'PC offline edit' });
  await laptop.quickAdd({ title: 'Laptop edit' });
  await laptop.flush();           // laptop pushes first
  const r = await pc.flush();     // pc's write conflicts, re-reads, merges, retries
  ok(!r.error, r.error && r.error.message);
  const titles = (await remoteDoc(w, pc.key)).tasks.map(t => t.title).sort();
  eq(titles, ['From PC', 'Laptop edit', 'PC offline edit']);
  await laptop.flush(); eq(laptop.doc.tasks.length, 3);
});
test('Upload limit: changes save locally at once but upload later or on flush/lock', async () => {
  const w = world();
  const pc = w.device(); await pc.load(); await pc.createNew({ data: w.data, inbox: w.inbox, passphrase: PASS });
  const before = w.gh.repo('me', 'tasks-data').files.get(DATA_PATH).sha;
  await pc.quickAdd({ title: 'Waits for the upload' });
  await new Promise(r => setTimeout(r, 400));
  eq(w.gh.repo('me', 'tasks-data').files.get(DATA_PATH).sha, before, 'not uploaded yet');
  ok(pc.dirty === 1 && pc.status === 'pending');
  ok((await pc.db.get('cache')).env, 'saved on the device, encrypted');
  const { unsent } = await pc.lock();
  eq(unsent, 0);
  ok(w.gh.repo('me', 'tasks-data').files.get(DATA_PATH).sha !== before, 'uploaded on lock');
});
test('Quick-add device: offline queue, send, collect once, never readable', async () => {
  const w = world();
  const pc = w.device(); await pc.load(); await pc.createNew({ data: w.data, inbox: w.inbox, passphrase: PASS });
  const link = pc.setupLink('quick', 'https://me.github.io/tasks-app/');
  const p = Engine.parseSetupLink(link);
  ok(p && p.access === 'quick' && !p.data, 'quick link carries no data token');
  const phone = w.device(); await phone.load(); await phone.connectQuick({ inbox: p.inbox, quickKey: p.quickKey });
  await rejects(phone.unlock(PASS), e => /quick add only/.test(e.message));
  phone.setOnline(false);
  eq((await phone.quickAdd({ title: 'Buy invented paper', project: 'Admin stuff', priority: 3 })).mode, 'queued');
  eq(phone.queueCount, 1);
  phone.setOnline(true); await phone.flushQueue();
  eq(phone.queueCount, 0);
  const inboxRepo = w.gh.repo('me', 'tasks-inbox');
  const files = [...inboxRepo.files.keys()].filter(k => k.startsWith(INBOX_DIR + '/'));
  eq(files.length, 1); ok(!inboxRepo.files.get(files[0]).content.includes('paper'), 'inbox item is encrypted');
  const saved = inboxRepo.files.get(files[0]);
  const r = await pc.syncNow();
  eq(r.collected, 1);
  const t = pc.doc.tasks.find(x => x.title === 'Buy invented paper');
  ok(t && t.fromQuick && t.project === 'Admin stuff' && t.priority === 3);
  eq([...inboxRepo.files.keys()].filter(k => k.startsWith(INBOX_DIR + '/')).length, 0, 'inbox emptied');
  inboxRepo.files.set(files[0], saved); // simulate a failed delete: the same item is still there
  eq((await pc.syncNow()).collected, 0, 'not collected twice');
  eq(pc.doc.tasks.filter(x => x.title === 'Buy invented paper').length, 1);
});
test('Locked full device: quick add goes via the inbox', async () => {
  const w = world();
  const pc = w.device(); await pc.load(); await pc.createNew({ data: w.data, inbox: w.inbox, passphrase: PASS });
  await pc.lock();
  eq((await pc.quickAdd({ title: 'Added while locked' })).mode, 'sent');
  const r = await pc.unlock(PASS);
  eq(r.collected, 1); ok(pc.doc.tasks.some(t => t.title === 'Added while locked' && t.fromQuick));
});
test('Remembered key unlocks without the passphrase; forgetting it requires the passphrase', async () => {
  const w = world();
  const pc = w.device(); await pc.load(); await pc.savePrefs({ remember: true });
  await pc.createNew({ data: w.data, inbox: w.inbox, passphrase: PASS });
  await pc.lock(); ok(await pc.canUnlockWithoutPassphrase());
  await pc.unlock(null); ok(pc.isUnlocked);
  await pc.savePrefs({ remember: false }); await pc.lock();
  await rejects(pc.unlock(null), e => e instanceof NeedPassphrase);
  await rejects(pc.unlock('wrong passphrase'), e => /Wrong passphrase/.test(e.message));
});
test('Passphrase change reaches other devices, keeping their unsent changes', async () => {
  const w = world();
  const pc = w.device(); await pc.load(); await pc.createNew({ data: w.data, inbox: w.inbox, passphrase: PASS });
  const laptop = w.device(); await laptop.load(); await laptop.connectFull({ data: w.data, inbox: w.inbox, passphrase: PASS });
  laptop.setOnline(false); await laptop.quickAdd({ title: 'Laptop change made offline' }); await laptop.lock(); laptop.setOnline(true);
  await pc.changePassphrase(PASS, 'a brand new invented passphrase');
  const e = await rejects(laptop.unlock('a brand new invented passphrase'), x => x instanceof NeedPassphrase);
  eq(e.reason, 'old-cache');
  await laptop.unlock('a brand new invented passphrase', { oldPassphrase: PASS });
  ok(laptop.doc.tasks.some(t => t.title === 'Laptop change made offline'));
  await laptop.flush();
  const k2 = pc.key; ok((await remoteDoc(w, k2)).tasks.some(t => t.title === 'Laptop change made offline'));
  await rejects(pc.changePassphrase('not it', 'x'.repeat(20)), x => /current passphrase/.test(x.message));
});
test('Backups: create, list, restore by merge or replace; fallback backup when none recent', async () => {
  const w = world();
  const pc = w.device(); await pc.load(); await pc.createNew({ data: w.data, inbox: w.inbox, passphrase: PASS });
  eq(await pc.ensureRecentBackup(), true, 'creates one when none exists');
  eq(await pc.ensureRecentBackup(), false, 'not again');
  await pc.quickAdd({ title: 'Kept task' }); await pc.flush();
  await pc.backupNow('manual');
  const list = await pc.listBackups(); ok(list.length === 2 && list.some(b => b.kind === 'manual'));
  const manual = list.find(b => b.kind === 'manual');
  await pc.quickAdd({ title: 'Added after backup' }); await pc.flush();
  const kept = pc.doc.tasks.find(t => t.title === 'Kept task');
  pc.change(() => { kept.deletedAt = Date.now(); kept.updatedAt = Date.now(); });
  const b = await pc.readBackup(manual.path);
  eq(pc.applyIncoming(b, 'merge').updated, 1);
  ok(pc.doc.tasks.find(t => t.title === 'Kept task' && !t.deletedAt), 'deleted task brought back');
  ok(pc.doc.tasks.find(t => t.title === 'Added after backup' && !t.deletedAt), 'merge keeps newer tasks');
  pc.applyIncoming(b, 'replace');
  eq(pc.doc.tasks.filter(t => !t.deletedAt).map(t => t.title), ['Kept task']);
  const cfg = await pc.setBackupConfig({ retentionDays: 10 }); eq(cfg.retentionDays, 10);
  eq((await pc.getBackupConfig()).retentionDays, 10);
});
test('Import: JSON export round trip and encrypted export with a different passphrase', async () => {
  const w = world();
  const pc = w.device(); await pc.load(); await pc.createNew({ data: w.data, inbox: w.inbox, passphrase: PASS });
  await pc.quickAdd({ title: 'Exported task', category: 'Admin' });
  const json = pc.exportJSON(), enc = await pc.exportEncrypted();
  const other = world(); const d2 = other.device(); await d2.load(); await d2.createNew({ data: other.data, inbox: other.inbox, passphrase: 'another invented passphrase' });
  const inc = await d2.readImport(json); eq(d2.applyIncoming(inc, 'merge').added, 1);
  await rejects(d2.readImport(enc), e => e instanceof NeedPassphrase);
  const inc2 = await d2.readImport(enc, PASS); eq(inc2.tasks.length, 1);
  await rejects(d2.readImport('{"format":"nope"}'), e => /isn.t a task export/.test(e.message));
});
test('Compaction: refused while protected; afterwards one commit and identical data', async () => {
  const w = world();
  const pc = w.device(); await pc.load(); await pc.createNew({ data: w.data, inbox: w.inbox, passphrase: PASS });
  for (let i = 0; i < 5; i++) { await pc.quickAdd({ title: `Task ${i}` }); await pc.flush(); }
  const done = pc.doc.tasks[0]; pc.change(d => completeTask(d, done)); await pc.flush();
  await pc.backupNow('manual');
  const repo = w.gh.repo('me', 'tasks-data'); repo.protected = true;
  eq(await pc.forcePushBlocked(), true);
  await pc.setProtectionUsed(true);
  await rejects(pc.compact(), e => e.kind === 'protected');
  const before = JSON.stringify((await remoteDoc(w, pc.key)).tasks);
  ok(w.gh.historyLength(repo) > 5, 'history grew');
  repo.protected = false; eq(await pc.forcePushBlocked(), false);
  const r = await pc.compact();
  ok(r && r.verified, 'verified ' + JSON.stringify(r)); eq(r.inboxError, null);
  eq(w.gh.historyLength(repo), 2, 'one compacted commit plus the reminder update');
  eq(JSON.stringify((await remoteDoc(w, pc.key)).tasks), before, 'tasks unchanged, including the completed one');
  ok(pc.doc.meta.protection.pending, 'protection pending'); ok(!pc.compactDue(), 'not due');
  await pc.confirmProtection(); ok(!pc.doc.meta.protection.pending);
  eq((await pc.listBackups()).length, 1, 'backup kept');
});
test('Compaction without force-push protection (free plan): no protection reminder afterwards', async () => {
  const w = world();
  const pc = w.device(); await pc.load(); await pc.createNew({ data: w.data, inbox: w.inbox, passphrase: PASS });
  await pc.quickAdd({ title: 'Kept' }); await pc.flush();
  eq(await pc.forcePushBlocked(), false);
  const r = await pc.compact(); ok(r.verified);
  ok(!pc.doc.meta.protection.pending && !pc.doc.meta.protection.used);
  ok(pc.doc.tasks.some(t => t.title === 'Kept'));
});
test('Monthly reminder timing', async () => {
  const w = world(); let t = Date.now();
  const pc = w.device({ now: () => t }); await pc.load(); await pc.createNew({ data: w.data, inbox: w.inbox, passphrase: PASS });
  ok(!pc.compactDue()); t += 31 * DAY; ok(pc.compactDue());
  await pc.savePrefs({ remindAfter: t + 7 * DAY }); ok(!pc.compactDue()); t += 8 * DAY; ok(pc.compactDue());
});
test('Offline: changes stay on the device and upload when back', async () => {
  const w = world();
  const pc = w.device(); await pc.load(); await pc.createNew({ data: w.data, inbox: w.inbox, passphrase: PASS });
  pc.setOnline(false); await pc.quickAdd({ title: 'Made offline' });
  const r = await pc.flush(); ok(r.offline); eq(pc.status, 'offline'); eq(pc.dirty, 1);
  pc.setOnline(true); await pc.flush(); eq(pc.dirty, 0);
  ok((await remoteDoc(w, pc.key)).tasks.some(t => t.title === 'Made offline'));
});
test('Expired token gives a clear error', async () => {
  const w = world();
  const pc = w.device(); await pc.load(); await pc.createNew({ data: w.data, inbox: w.inbox, passphrase: PASS });
  w.gh.repo('me', 'tasks-data').token = 'rotated';
  await pc.quickAdd({ title: 'x' }); const r = await pc.flush();
  ok(r.error && r.error.kind === 'auth' && /expired or been revoked/.test(r.error.message));
});
test('Rotating the quick-add key: old items still collected, new devices get the new key', async () => {
  const w = world();
  const pc = w.device(); await pc.load(); await pc.createNew({ data: w.data, inbox: w.inbox, passphrase: PASS });
  const old = Engine.parseSetupLink(pc.setupLink('quick', 'https://x/'));
  const phone = w.device(); await phone.load(); await phone.connectQuick({ inbox: old.inbox, quickKey: old.quickKey });
  await pc.rotateQuickKey();
  const fresh = Engine.parseSetupLink(pc.setupLink('quick', 'https://x/'));
  ok(fresh.quickKey.id !== old.quickKey.id);
  await phone.quickAdd({ title: 'Sent with the old key' });
  eq((await pc.syncNow()).collected, 1);
});

/* ---------- Runner ---------- */
const out = document.getElementById('results');
const results = [];
for (const t of tests) {
  const li = document.createElement('li');
  const started = performance.now();
  try { await t.fn(); li.textContent = `PASS  ${t.name}`; li.className = 'pass'; results.push({ name: t.name, ok: true }); }
  catch (e) { li.textContent = `FAIL  ${t.name}: ${e && e.message}`; li.className = 'fail'; results.push({ name: t.name, ok: false, error: String(e && e.stack || e) }); }
  li.textContent += `  (${Math.round(performance.now() - started)} ms)`;
  out.appendChild(li);
}
const failed = results.filter(r => !r.ok).length;
document.getElementById('summary').textContent = failed ? `${failed} of ${results.length} failed` : `All ${results.length} tests passed`;
window.__results = results;

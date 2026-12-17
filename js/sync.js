// The engine: device configuration, unlocking, local encrypted cache, syncing with merge and conflict retry,
// upload limit, quick-add inbox (send and collect), backups, import/restore, passphrase change and compaction.
import { uid, clone, todayISO, pad, toISO, b64url, unb64url, utf8, fromUtf8, b64ToBytes, bytesToB64 } from './util.js';
import { newDoc, newTask, cleanTask, canon, listNames, ensureListsFromTasks, mergeDocs, sameDoc, TOMBSTONE_DAYS } from './model.js';
import { deriveKey, kdfParams, newSalt, encryptDoc, decryptDoc, parseEnvelope, DecryptError, generateQuickKey, encryptInboxItem, decryptInboxItem, FORMAT } from './crypto.js';
import { createGitHubStorage, StorageError } from './storage-github.js';

export const DATA_PATH = 'tasks.enc.json';
export const BACKUP_DIR = 'backups';
export const BACKUP_CONFIG = 'backup-config.json';
export const INBOX_DIR = 'inbox';
const DAY = 86400000;
const DEFAULT_PREFS = { autoLock: 15, remember: false, pushMinutes: 5, remindAfter: 0 };

export class NeedPassphrase extends Error {
  constructor(reason) {
    super({ locked: 'Enter your passphrase.', changed: 'Your passphrase was changed on another device. Enter the new passphrase.',
      'old-cache': 'This device has changes that hadn\u2019t uploaded, saved with your previous passphrase.', backup: 'This file was saved with a different passphrase.' }[reason] || 'Enter your passphrase.');
    this.reason = reason;
  }
}

export class Engine {
  constructor({ db, fetchImpl, now, online, storageFactory } = {}) {
    this.db = db; this.fetchImpl = fetchImpl;
    this.now = now || (() => Date.now());
    this.online = online || (() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));
    this.storageFactory = storageFactory || (cfg => createGitHubStorage(Object.assign({ fetchImpl: this.fetchImpl }, cfg)));
    this.config = null; this.prefs = Object.assign({}, DEFAULT_PREFS);
    this.doc = null; this.key = null; this.kdf = null;
    this.remoteVersion = null; this.lastSyncAt = 0; this.lastPushAt = 0;
    this.dirty = 0; this.changeCounter = 0; this.queueCount = 0;
    this.status = 'locked'; this.error = null; this.paused = false;
    this.listeners = new Set(); this._sync = null; this._queue = null; this._pushTimer = null; this._saveTimer = null;
  }

  /* ---------- Basics ---------- */
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit() { for (const fn of this.listeners) { try { fn(this); } catch (e) { /* listener errors never break sync */ } } }
  setStatus(s, err) { this.status = s; this.error = err || null; this.emit(); }
  storage(which) {
    const c = this.config && this.config[which];
    if (!c) throw new Error(which === 'data' ? 'This device has no access to the task data.' : 'Quick add isn\u2019t set up on this device.');
    return this.storageFactory(c);
  }
  get isSetUp() { return !!this.config; }
  get isUnlocked() { return !!this.doc; }
  get access() { return this.config ? this.config.access : null; }

  async load() {
    this.config = (await this.db.get('config')) || null;
    this.prefs = Object.assign({}, DEFAULT_PREFS, (await this.db.get('prefs')) || {});
    const cache = await this.db.get('cache');
    if (cache) { this.lastSyncAt = cache.lastSyncAt || 0; this.dirty = cache.dirty || 0; this.remoteVersion = cache.remoteVersion || null; }
    this.queueCount = (await this.db.queueAll()).length;
    this.emit();
  }
  async savePrefs(patch) {
    Object.assign(this.prefs, patch);
    await this.db.set('prefs', this.prefs);
    if ('remember' in patch) {
      if (patch.remember && this.key) await this.db.set('key', { salt: this.kdf.salt, key: this.key });
      if (!patch.remember) await this.db.del('key');
    }
    this.emit();
  }
  async saveConfig() { await this.db.set('config', this.config); }

  /* ---------- Setup ---------- */
  async _checkRepo(cfg, what) {
    const info = await this.storageFactory(cfg).repoInfo(true);
    if (!info.isPrivate) throw new Error(`The ${what} repository (${cfg.owner}/${cfg.repo}) is public. Make it private first: anyone could download it.`);
    return info;
  }
  /** First-time setup: creates the encrypted data file and the quick-add key pair. */
  async createNew({ data, inbox, passphrase }) {
    await this._checkRepo(data, 'data'); await this._checkRepo(inbox, 'inbox');
    const store = this.storageFactory(data);
    if (await store.readFile(DATA_PATH)) throw new Error('This repository already holds task data. Choose \u201CConnect this device\u201D instead.');
    const kdf = kdfParams(newSalt());
    const key = await deriveKey(passphrase, kdf);
    const qk = await generateQuickKey();
    const doc = newDoc(); doc.quickAddKeys = [qk];
    const env = await encryptDoc(doc, key, kdf);
    const res = await store.writeFile(DATA_PATH, JSON.stringify(env), null, 'Create task data');
    try { await store.writeFile(BACKUP_CONFIG, JSON.stringify({ enabled: true, retentionDays: 30 }, null, 2) + '\n', null, 'Backup settings'); } catch (e) { if (e.kind !== 'conflict') throw e; }
    this.config = { v: 1, deviceId: uid(), access: 'full', data, inbox, quickKey: { id: qk.id, publicJwk: qk.publicJwk } };
    await this.saveConfig();
    Object.assign(this, { doc, key, kdf, remoteVersion: res.version, lastSyncAt: this.now(), dirty: 0, lastPushAt: this.now() });
    if (this.prefs.remember) await this.db.set('key', { salt: kdf.salt, key });
    await this.saveLocal(); this.setStatus('saved');
  }
  /** Connect this device to existing data with full access. */
  async connectFull({ data, inbox, passphrase }) {
    await this._checkRepo(data, 'data'); if (inbox) await this._checkRepo(inbox, 'inbox');
    const remote = await this.storageFactory(data).readFile(DATA_PATH);
    if (!remote) throw new Error('No task data was found in that repository. Choose \u201CSet up for the first time\u201D instead.');
    const env = parseEnvelope(remote.text);
    const key = await deriveKey(passphrase, env.kdf);
    const doc = await decryptDoc(env, key);
    const active = activeKey(doc);
    this.config = { v: 1, deviceId: uid(), access: 'full', data, inbox: inbox || null, quickKey: active ? { id: active.id, publicJwk: active.publicJwk } : null };
    await this.saveConfig();
    Object.assign(this, { doc, key, kdf: env.kdf, remoteVersion: remote.version, lastSyncAt: this.now(), dirty: 0, lastPushAt: this.now() });
    ensureListsFromTasks(this.doc);
    if (this.prefs.remember) await this.db.set('key', { salt: env.kdf.salt, key });
    await this.saveLocal(); this.setStatus('saved');
    return this.syncNow();
  }
  /** Connect a quick-add-only device. It never holds the data token or any way to read tasks. */
  async connectQuick({ inbox, quickKey }) {
    if (!quickKey || !quickKey.publicJwk || !quickKey.id) throw new Error('The setup code is missing the quick-add key.');
    await this._checkRepo(inbox, 'inbox');
    this.config = { v: 1, deviceId: uid(), access: 'quick', data: null, inbox, quickKey: { id: quickKey.id, publicJwk: quickKey.publicJwk } };
    await this.saveConfig(); this.emit();
  }
  setupLink(access, appUrl) {
    const k = activeKey(this.doc);
    const payload = { v: 1, access, inbox: this.config.inbox, quickKey: k ? { id: k.id, publicJwk: k.publicJwk } : this.config.quickKey };
    if (access === 'full') payload.data = this.config.data;
    return `${appUrl.split('#')[0]}#setup=${b64url(bytesToB64(utf8(JSON.stringify(payload))))}`;
  }
  static parseSetupLink(text) {
    const m = String(text).match(/#setup=([A-Za-z0-9_-]+)/);
    if (!m) return null;
    try {
      const p = JSON.parse(fromUtf8(b64ToBytes(unb64url(m[1]))));
      const repoOk = r => r && typeof r.owner === 'string' && typeof r.repo === 'string' && typeof r.token === 'string';
      if (p.v !== 1 || !['full', 'quick'].includes(p.access) || !repoOk(p.inbox) || (p.access === 'full' && !repoOk(p.data))) return null;
      return p;
    } catch (e) { return null; }
  }

  /* ---------- Unlock and lock ---------- */
  async unlock(passphrase, opts = {}) {
    if (!this.config || this.config.access !== 'full') throw new Error('This device is set up for quick add only.');
    const cache = await this.db.get('cache');
    const rem = await this.db.get('key');
    const env = cache && cache.env;
    let doc = null, key = null, kdf = null, version = cache ? cache.remoteVersion : null;
    if (env) {
      if (rem && rem.salt === env.kdf.salt && !passphrase) key = rem.key;
      else if (passphrase) key = await deriveKey(passphrase, env.kdf);
      else throw new NeedPassphrase('locked');
      try { doc = await decryptDoc(env, key); kdf = env.kdf; }
      catch (e) {
        if (!(e instanceof DecryptError)) throw e;
        if (!passphrase) { await this.db.del('key'); throw new NeedPassphrase('changed'); }
        doc = null; // the passphrase may have been changed on another device: try the remote copy
      }
    }
    if (!doc) {
      if (!passphrase) throw new NeedPassphrase('locked');
      const remote = await this.storage('data').readFile(DATA_PATH);
      if (!remote) throw new Error('No task data was found in the data repository.');
      const renv = parseEnvelope(remote.text);
      key = await deriveKey(passphrase, renv.kdf);
      doc = await decryptDoc(renv, key); // throws "Wrong passphrase" if neither copy opens
      kdf = renv.kdf; version = remote.version;
      if (env && cache.dirty > 0 && !opts.discardOld) {
        if (!opts.oldPassphrase) throw new NeedPassphrase('old-cache');
        const oldDoc = await decryptDoc(env, await deriveKey(opts.oldPassphrase, env.kdf));
        doc = mergeDocs(oldDoc, doc);
      } else if (opts.discardOld) this.dirty = 0;
    }
    ensureListsFromTasks(doc);
    Object.assign(this, { doc, key, kdf, remoteVersion: version });
    if (this.prefs.remember) await this.db.set('key', { salt: kdf.salt, key });
    if (typeof navigator !== 'undefined' && navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    await this.saveLocal();
    this.setStatus(this.dirty ? 'pending' : 'saved');
    const r = await this.syncNow({ passphrase });
    this.flushQueue();
    return r;
  }
  async canUnlockWithoutPassphrase() {
    const cache = await this.db.get('cache'), rem = await this.db.get('key');
    return !!(cache && rem && cache.env && rem.salt === cache.env.kdf.salt);
  }
  /** Upload what's waiting, then forget the decrypted data and key. */
  async lock() {
    clearTimeout(this._pushTimer); this._pushTimer = null;
    let unsent = 0;
    if (this.doc) {
      clearTimeout(this._saveTimer); await this.saveLocal();
      if (this.dirty) { await Promise.race([this.syncNow(), new Promise(r => setTimeout(r, 10000))]); }
      unsent = this.dirty;
      await this.saveLocal();
    }
    this.doc = null; this.key = null; this.kdf = null;
    this.setStatus('locked');
    return { unsent };
  }

  /* ---------- Local changes ---------- */
  change(fn) {
    if (!this.doc) throw new Error('Locked.');
    const r = fn(this.doc);
    this.changeCounter++; this.dirty++;
    this.setStatus('pending');
    clearTimeout(this._saveTimer); this._saveTimer = setTimeout(() => this.saveLocal(), 250);
    this.schedulePush();
    return r;
  }
  async saveLocal() {
    if (!this.doc) return;
    const env = await encryptDoc(this.doc, this.key, this.kdf);
    await this.db.set('cache', { env, remoteVersion: this.remoteVersion, lastSyncAt: this.lastSyncAt, dirty: this.dirty, savedAt: this.now() });
  }
  schedulePush() {
    if (this._pushTimer || this.paused) return;
    const wait = Math.max(1000, this.lastPushAt + this.prefs.pushMinutes * 60000 - this.now());
    this._pushTimer = setTimeout(() => { this._pushTimer = null; if (this.dirty && this.doc) this.syncNow(); }, wait);
  }
  /** Upload now if anything is waiting (used for Sync now and when leaving the app). */
  async flush() {
    clearTimeout(this._pushTimer); this._pushTimer = null;
    if (this.doc) { clearTimeout(this._saveTimer); await this.saveLocal(); }
    const out = this.doc ? await this.syncNow() : null;
    await this.flushQueue();
    return out;
  }

  /* ---------- Sync ---------- */
  syncNow(opts = {}) {
    if (this._sync) return this._sync;
    this._sync = this._doSync(opts.passphrase).finally(() => { this._sync = null; });
    return this._sync;
  }
  async _doSync(passphrase) {
    if (!this.doc || this.paused) return { skipped: true };
    if (!this.online()) { this.setStatus('offline'); return { offline: true }; }
    this.setStatus('syncing');
    const data = this.storage('data');
    const startCounter = this.changeCounter;
    try {
      for (let attempt = 0; attempt < 4; attempt++) {
        const remote = await data.readFile(DATA_PATH);
        let remoteDoc = null;
        if (remote) {
          const renv = parseEnvelope(remote.text);
          if (renv.kdf.salt !== this.kdf.salt) {
            if (!passphrase) throw new NeedPassphrase('changed');
            const k2 = await deriveKey(passphrase, renv.kdf);
            try { remoteDoc = await decryptDoc(renv, k2); } catch (e) { throw new NeedPassphrase('changed'); }
            this.key = k2; this.kdf = renv.kdf;
            if (this.prefs.remember) await this.db.set('key', { salt: this.kdf.salt, key: k2 });
          } else remoteDoc = await decryptDoc(renv, this.key);
        }
        const now = this.now();
        const stale = this.lastSyncAt && now - this.lastSyncAt > TOMBSTONE_DAYS * DAY ? this.lastSyncAt : 0;
        const merged = remoteDoc ? mergeDocs(this.doc, remoteDoc, { staleSince: stale, now }) : clone(this.doc);
        const inbox = await this._collectInbox(merged);
        let version = remote ? remote.version : null;
        if (!remoteDoc || !sameDoc(merged, remoteDoc)) {
          const env = await encryptDoc(merged, this.key, this.kdf);
          try { version = (await data.writeFile(DATA_PATH, JSON.stringify(env), version, `Update tasks (${this.config.deviceId.slice(0, 8)})`)).version; }
          catch (e) { if (e.kind === 'conflict') continue; throw e; }
          this.lastPushAt = now;
        }
        const changedMeanwhile = this.changeCounter !== startCounter;
        this.doc = changedMeanwhile ? mergeDocs(this.doc, merged, { now }) : merged;
        this.dirty = changedMeanwhile ? this.changeCounter - startCounter : 0;
        this.remoteVersion = version; this.lastSyncAt = now;
        if (inbox.processed.length) {
          const ib = this.storage('inbox');
          for (const p of inbox.processed) { try { await ib.deleteFile(p.path, p.version, 'Collected into tasks'); } catch (e) { /* collected again next time, without duplicating */ } }
        }
        this._updateActiveQuickKey();
        await this.saveLocal();
        this.lastResult = { collected: inbox.added, failed: inbox.failed, at: now };
        this.setStatus(this.dirty ? 'pending' : 'saved');
        if (this.dirty) this.schedulePush();
        return { collected: inbox.added, failed: inbox.failed };
      }
      throw new Error('Too many changes arrived at once. Try again in a moment.');
    } catch (e) {
      if (e instanceof StorageError && e.kind === 'network') { this.setStatus('offline'); return { offline: true }; }
      this.setStatus('error', e);
      return { error: e };
    }
  }
  async _collectInbox(doc) {
    const out = { processed: [], added: 0, failed: 0 };
    if (!this.config.inbox) return out;
    const ib = this.storage('inbox');
    const files = (await ib.listDir(INBOX_DIR)).filter(f => /\.enc\.json$/.test(f.name)).sort((a, b) => a.name.localeCompare(b.name)).slice(0, 200);
    for (const f of files) {
      try {
        if (f.size > 65536) throw new Error('too large');
        const file = await ib.readFile(f.path);
        if (!file) continue;
        const payload = await decryptInboxItem(JSON.parse(file.text), doc.quickAddKeys || []);
        const src = payload && payload.task;
        if (!src) throw new Error('empty');
        const t = cleanTask(Object.assign({}, src, { fromQuick: true, status: 'open', completedAt: null, deletedAt: null, recurrence: null, subtasks: [], links: [], notes: '' }));
        if (!doc.tasks.some(x => x.id === t.id)) {
          t.project = canon(doc, 'projects', t.project); t.category = canon(doc, 'categories', t.category);
          t.updatedAt = Math.max(t.updatedAt, this.now());
          doc.tasks.push(t); out.added++;
        }
        out.processed.push({ path: f.path, version: file.version });
      } catch (e) {
        if (e instanceof StorageError && e.kind === 'network') throw e;
        out.failed++;
      }
    }
    return out;
  }
  _updateActiveQuickKey() {
    const k = activeKey(this.doc);
    if (k && (!this.config.quickKey || this.config.quickKey.id !== k.id)) { this.config.quickKey = { id: k.id, publicJwk: k.publicJwk }; this.saveConfig(); }
  }

  /* ---------- Quick add ---------- */
  /** Add a task. Unlocked: straight into the data. Locked: encrypted for the inbox and sent (or queued). */
  async quickAdd(parsed) {
    if (this.doc) {
      const t = this.change(d => {
        const task = newTask({ title: parsed.title, priority: parsed.priority ?? 0, due: parsed.due || null,
          project: canon(d, 'projects', parsed.project), category: canon(d, 'categories', parsed.category) });
        Object.assign(task, parsed.extra || {});
        d.tasks.push(task); return task;
      });
      return { mode: 'direct', task: t };
    }
    if (!this.config || !this.config.quickKey) throw new Error('Quick add isn\u2019t set up on this device.');
    const now = this.now();
    const task = { id: uid(), title: parsed.title, priority: parsed.priority ?? 0, due: parsed.due || null, project: parsed.project || null, category: parsed.category || null, createdAt: now, updatedAt: now };
    const item = await encryptInboxItem({ v: 1, task }, this.config.quickKey);
    const d = new Date(now);
    const stamp = `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
    const entry = { id: task.id, createdAt: now, path: `${INBOX_DIR}/${stamp}-${task.id}.enc.json`, text: JSON.stringify(item) };
    await this.db.queueAdd(entry);
    this.queueCount++; this.emit();
    await this.flushQueue();
    const left = await this.db.queueAll();
    return { mode: left.some(x => x.id === entry.id) ? 'queued' : 'sent', id: entry.id };
  }
  flushQueue() {
    if (this._queue) return this._queue;
    this._queue = (async () => {
      if (!this.config || !this.config.inbox || !this.online()) return;
      const ib = this.storage('inbox');
      for (const e of await this.db.queueAll()) {
        try { await ib.writeFile(e.path, e.text, null, 'Quick add'); }
        catch (err) { if (!(err.kind === 'conflict')) { if (err.kind !== 'network') this.queueError = err; break; } }
        await this.db.queueDel(e.id);
      }
      this.queueCount = (await this.db.queueAll()).length; this.emit();
    })().finally(() => { this._queue = null; });
    return this._queue;
  }
  async queuedIds() { return (await this.db.queueAll()).map(e => e.id); }

  /* ---------- Backups ---------- */
  async listBackups() {
    const files = await this.storage('data').listDir(BACKUP_DIR);
    return files.map(f => {
      const m = f.name.match(/^(\d{4}-\d{2}-\d{2})(?:-(\d{2})(\d{2})(\d{2})?-([a-z]+))?\.enc\.json$/);
      if (!m) return null;
      return { path: f.path, version: f.version, size: f.size, date: m[1], time: m[2] ? `${m[2]}:${m[3]}` : null, kind: m[5] || 'daily',
        sortKey: m[1] + (m[2] ? m[2] + m[3] + (m[4] || '00') : '030000') };
    }).filter(Boolean).sort((a, b) => b.sortKey.localeCompare(a.sortKey));
  }
  async backupNow(kind = 'manual') {
    if (this.doc) await this.flush();
    const data = this.storage('data');
    const remote = await data.readFile(DATA_PATH);
    if (!remote) throw new Error('There is no task data to back up yet.');
    const d = new Date(this.now());
    const name = `${toISO(d)}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-${kind}.enc.json`;
    await data.writeFile(`${BACKUP_DIR}/${name}`, remote.text, null, `Backup (${kind})`);
    return name;
  }
  async getBackupConfig() {
    const f = await this.storage('data').readFile(BACKUP_CONFIG);
    let c = {}; try { c = f ? JSON.parse(f.text) : {}; } catch (e) { c = {}; }
    return { enabled: c.enabled !== false, retentionDays: Math.min(365, Math.max(1, parseInt(c.retentionDays, 10) || 30)), version: f ? f.version : null };
  }
  async setBackupConfig(patch) {
    const data = this.storage('data');
    for (let i = 0; i < 3; i++) {
      const cur = await this.getBackupConfig();
      const next = { enabled: 'enabled' in patch ? !!patch.enabled : cur.enabled, retentionDays: Math.min(365, Math.max(1, parseInt(patch.retentionDays ?? cur.retentionDays, 10) || 30)) };
      try { await data.writeFile(BACKUP_CONFIG, JSON.stringify(next, null, 2) + '\n', cur.version, 'Backup settings'); return next; }
      catch (e) { if (e.kind !== 'conflict') throw e; }
    }
    throw new Error('Couldn\u2019t save the backup settings. Try again.');
  }
  /** If automatic backups are on but none has been made for 36 hours, make one now. Returns true if it had to. */
  async ensureRecentBackup() {
    const cfg = await this.getBackupConfig();
    if (!cfg.enabled) return false;
    const list = await this.listBackups();
    const newest = list[0];
    const ts = newest ? new Date(`${newest.date}T${newest.time || '03:00'}:00`).getTime() : 0;
    if (this.now() - ts < 36 * 3600000) return false;
    await this.backupNow('app');
    return true;
  }
  /** Open an encrypted file (backup or export). Uses the current key if it matches, otherwise needs that file's passphrase. */
  async openEncrypted(text, passphrase) {
    const env = parseEnvelope(text);
    if (this.kdf && env.kdf.salt === this.kdf.salt && !passphrase) return decryptDoc(env, this.key);
    if (!passphrase) throw new NeedPassphrase('backup');
    return decryptDoc(env, await deriveKey(passphrase, env.kdf));
  }
  async readBackup(path, passphrase) {
    const f = await this.storage('data').readFile(path);
    if (!f) throw new Error('That backup no longer exists.');
    return this.openEncrypted(f.text, passphrase);
  }
  /** Bring tasks in from a backup or import. 'merge' adds what's missing or newer; 'replace' makes the list match exactly. */
  applyIncoming(incoming, mode) {
    const now = this.now();
    const tasks = (incoming.tasks || []).map(cleanTask).filter(t => !t.deletedAt);
    return this.change(d => {
      const byId = new Map(d.tasks.map(t => [t.id, t]));
      let added = 0, updated = 0, removed = 0;
      if (mode === 'replace') {
        const keep = new Set(tasks.map(t => t.id));
        for (const t of d.tasks) if (!t.deletedAt && !keep.has(t.id)) { t.deletedAt = now; t.updatedAt = now; removed++; }
      }
      for (const t of tasks) {
        const cur = byId.get(t.id);
        if (!cur) { d.tasks.push(Object.assign(t, { updatedAt: now })); added++; }
        else if (mode === 'replace' || cur.deletedAt || t.updatedAt > cur.updatedAt) { Object.assign(cur, t, { updatedAt: now, deletedAt: null }); updated++; }
      }
      for (const n of incoming.projects || []) if (typeof n === 'string') canon(d, 'projects', n);
      for (const n of incoming.categories || []) if (typeof n === 'string') canon(d, 'categories', n);
      ensureListsFromTasks(d);
      return { added, updated, removed };
    });
  }
  /** Read an import file: an encrypted backup/export or a JSON export. */
  async readImport(text, passphrase) {
    let obj; try { obj = JSON.parse(text); } catch (e) { throw new Error('That file isn\u2019t a task export (it isn\u2019t valid JSON).'); }
    if (obj && obj.format === FORMAT) {
      const doc = await this.openEncrypted(text, passphrase);
      return { tasks: doc.tasks, projects: listNames(doc, 'projects'), categories: listNames(doc, 'categories'), exportedAt: null, encrypted: true };
    }
    if (!obj || obj.format !== 'tasks-export' || !Array.isArray(obj.tasks)) throw new Error('That file isn\u2019t a task export from this app.');
    return { tasks: obj.tasks.slice(0, 50000), projects: obj.projects || [], categories: obj.categories || [], exportedAt: obj.exportedAt || null, encrypted: false };
  }
  async exportEncrypted() { return JSON.stringify(await encryptDoc(this.doc, this.key, this.kdf)); }
  exportJSON() {
    const d = this.doc;
    return JSON.stringify({ format: 'tasks-export', version: 1, exportedAt: new Date(this.now()).toISOString(),
      projects: listNames(d, 'projects'), categories: listNames(d, 'categories'), tasks: d.tasks.filter(t => !t.deletedAt) }, null, 2);
  }

  /** Throw away this device's copy (including changes not yet uploaded) and take the copy on GitHub. */
  async replaceWithRemote() {
    clearTimeout(this._pushTimer); this._pushTimer = null;
    const remote = await this.storage('data').readFile(DATA_PATH);
    if (!remote) throw new Error('No task data was found on GitHub.');
    const env = parseEnvelope(remote.text);
    if (env.kdf.salt !== this.kdf.salt) throw new NeedPassphrase('changed');
    const doc = await decryptDoc(env, this.key);
    ensureListsFromTasks(doc);
    Object.assign(this, { doc, remoteVersion: remote.version, dirty: 0, lastSyncAt: this.now() });
    this.changeCounter++;
    await this.saveLocal(); this.setStatus('saved');
  }

  /* ---------- Passphrase ---------- */
  async changePassphrase(current, next) {
    const cache = await this.db.get('cache');
    try { await decryptDoc(cache.env, await deriveKey(current, cache.env.kdf)); } catch (e) { throw new Error('The current passphrase isn\u2019t right.'); }
    const r = await this.flush();
    if (r && (r.error || r.offline)) throw new Error('Connect to the internet and sync before changing your passphrase.');
    const kdf = kdfParams(newSalt());
    const key = await deriveKey(next, kdf);
    const env = await encryptDoc(this.doc, key, kdf);
    try {
      const res = await this.storage('data').writeFile(DATA_PATH, JSON.stringify(env), this.remoteVersion, 'Change passphrase');
      this.remoteVersion = res.version;
    } catch (e) {
      if (e.kind === 'conflict') throw new Error('Something changed on another device at the same moment. Nothing was changed; try again.');
      throw e;
    }
    this.key = key; this.kdf = kdf;
    if (this.prefs.remember) await this.db.set('key', { salt: kdf.salt, key });
    await this.saveLocal(); this.emit();
  }

  /* ---------- Devices ---------- */
  async makeQuickOnly() {
    await this.lock();
    this.config.access = 'quick'; this.config.data = null;
    await this.saveConfig(); await this.db.del('key'); await this.db.del('cache');
    this.dirty = 0; this.emit();
  }
  async rotateQuickKey() {
    const qk = await generateQuickKey();
    const now = this.now();
    this.change(d => { for (const k of d.quickAddKeys) if (!k.retiredAt) k.retiredAt = now; d.quickAddKeys.push(qk); });
    this.config.quickKey = { id: qk.id, publicJwk: qk.publicJwk };
    await this.saveConfig();
    await this.flush();
  }
  async forget() {
    clearTimeout(this._pushTimer); clearTimeout(this._saveTimer);
    this.doc = null; this.key = null; this.config = null;
    await this.db.wipe();
  }

  /* ---------- History compaction ---------- */
  compactDue() {
    if (!this.doc) return false;
    const n = this.now();
    return n - (this.doc.meta.compactedAt || 0) >= 30 * DAY && n >= (this.prefs.remindAfter || 0);
  }
  async repoSizes() {
    const out = { dataKB: (await this.storage('data').repoInfo(true)).sizeKB, inboxKB: null };
    try { if (this.config.inbox) out.inboxKB = (await this.storage('inbox').repoInfo(true)).sizeKB; } catch (e) { /* inbox optional */ }
    return out;
  }
  forcePushBlocked() { return this.storage('data').forcePushBlocked(); }
  async compact() {
    const r = await this.flush();
    if (this.dirty || (r && (r.error || r.offline))) throw new Error('Some changes haven\u2019t uploaded yet. Connect and sync first.');
    this.paused = true;
    let result;
    try {
      const data = this.storage('data');
      const before = await data.readFile(DATA_PATH);
      const preDoc = await decryptDoc(parseEnvelope(before.text), this.key);
      const preBackups = (await data.listDir(BACKUP_DIR)).map(f => f.name + f.version).sort().join('|');
      const preConfig = await data.readFile(BACKUP_CONFIG);
      await data.compactHistory('Compact history');
      let inboxError = null;
      if (this.config.inbox) { try { await this.storage('inbox').compactHistory('Compact history'); } catch (e) { inboxError = e; } }
      const after = await data.readFile(DATA_PATH);
      const postDoc = await decryptDoc(parseEnvelope(after.text), this.key);
      const postBackups = (await data.listDir(BACKUP_DIR)).map(f => f.name + f.version).sort().join('|');
      const postConfig = await data.readFile(BACKUP_CONFIG);
      const verified = sameDoc(preDoc, postDoc) && before.version === after.version && preBackups === postBackups &&
        (preConfig ? postConfig && preConfig.version === postConfig.version : !postConfig);
      result = { verified, inboxError };
    } finally { this.paused = false; }
    const now = this.now();
    const usesProtection = !!(this.doc.meta.protection && this.doc.meta.protection.used);
    this.change(d => { d.meta.compactedAt = now; d.meta.protection = { used: usesProtection, pending: usesProtection, updatedAt: now }; });
    await this.syncNow();
    return result;
  }
  /** Record whether the data repository has a ruleset blocking force pushes (rulesets on private repositories need a paid GitHub plan). */
  async setProtectionUsed(used) {
    this.change(d => { d.meta.protection = { used: !!used, pending: false, updatedAt: this.now() }; });
    await this.flush();
  }
  async confirmProtection() {
    this.change(d => { d.meta.protection = { used: true, pending: false, updatedAt: this.now() }; });
    await this.flush();
  }
}

export function activeKey(doc) {
  if (!doc || !doc.quickAddKeys) return null;
  const live = doc.quickAddKeys.filter(k => !k.retiredAt);
  return live[live.length - 1] || null;
}

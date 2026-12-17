// Task model: creation, validation, recurrence, quick-add parsing, lists and merging.
import { uid, clone, safeHref, toISO, fromISO, todayISO, addDays, daysBetween, wd, dim, WD, WDL, MONTHS, ORD } from './util.js';

export const SCHEMA = 1;
export const PRIORITIES = ['None', 'Low', 'Medium', 'High', 'Urgent'];
export const TOMBSTONE_DAYS = 90;
const DAY = 86400000;

/* ---------- Document ---------- */
export function newDoc() {
  const now = Date.now();
  return { schema: SCHEMA, tasks: [], lists: { projects: {}, categories: {} }, quickAddKeys: [],
    meta: { createdAt: now, compactedAt: now, protection: { used: false, pending: false, updatedAt: now } } };
}
export function newTask(o) {
  const now = Date.now();
  return Object.assign({ id: uid(), title: 'Untitled task', notes: '', links: [], category: null, project: null, priority: 0, due: null, dueTime: null,
    recurrence: null, subtasks: [], status: 'open', completedAt: null, createdAt: now, updatedAt: now, deletedAt: null, fromQuick: false }, o);
}

/** Validate and normalise a task from an untrusted source (imports, inbox items). */
export function cleanTask(o) {
  o = o && typeof o === 'object' ? o : {};
  const str = (v, max) => typeof v === 'string' ? v.slice(0, max) : '';
  const isoOk = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(fromISO(v)) ? v : null;
  const num = v => Number.isFinite(v) ? v : null;
  const t = newTask({
    id: typeof o.id === 'string' && /^[\w-]{8,64}$/.test(o.id) ? o.id : uid(),
    title: str(o.title, 500).trim() || 'Untitled task', notes: str(o.notes, 20000),
    links: Array.isArray(o.links) ? o.links.slice(0, 100).filter(l => l && safeHref(l.url)).map(l => ({ label: str(l.label, 200), url: str(l.url, 2000).trim() })) : [],
    category: str(o.category, 100).trim().replace(/\s+/g, ' ') || null, project: str(o.project, 100).trim().replace(/\s+/g, ' ') || null,
    priority: [0, 1, 2, 3, 4].includes(o.priority) ? o.priority : 0,
    due: isoOk(o.due), dueTime: typeof o.dueTime === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(o.dueTime) ? o.dueTime : null,
    subtasks: Array.isArray(o.subtasks) ? o.subtasks.slice(0, 200).map(s => ({ id: typeof (s && s.id) === 'string' ? s.id.slice(0, 64) : uid(), title: str(s && s.title, 500) || 'Subtask', done: !!(s && s.done) })) : [],
    status: o.status === 'completed' ? 'completed' : 'open', completedAt: num(o.completedAt),
    createdAt: num(o.createdAt) || Date.now(), updatedAt: num(o.updatedAt) || Date.now(), deletedAt: num(o.deletedAt), fromQuick: !!o.fromQuick
  });
  if (!t.due) t.dueTime = null;
  const r = o.recurrence;
  if (r && ['daily', 'weekly', 'monthly', 'yearly'].includes(r.freq)) {
    t.recurrence = { freq: r.freq, interval: Math.min(99, Math.max(1, parseInt(r.interval, 10) || 1)),
      weekdays: Array.isArray(r.weekdays) ? [...new Set(r.weekdays.filter(x => Number.isInteger(x) && x >= 0 && x < 7))] : [],
      monthlyMode: r.monthlyMode === 'nth' ? 'nth' : 'date', basis: r.basis === 'completion' ? 'completion' : 'due' };
    if (!t.due) t.due = todayISO();
    syncAnchor(t);
    if (Number.isInteger(r.anchorDay) && r.anchorDay >= 1 && r.anchorDay <= 31) t.recurrence.anchorDay = r.anchorDay;
    if (Number.isInteger(r.anchorMonth) && r.anchorMonth >= 0 && r.anchorMonth <= 11) t.recurrence.anchorMonth = r.anchorMonth;
    if ([1, 2, 3, 4, -1].includes(r.nth)) t.recurrence.nth = r.nth;
    if (Number.isInteger(r.weekday) && r.weekday >= 0 && r.weekday < 7) t.recurrence.weekday = r.weekday;
  }
  return t;
}

/* ---------- Lists (projects, categories) ---------- */
export function listNames(doc, kind) {
  return Object.entries(doc.lists[kind]).filter(([, v]) => !v.deletedAt).map(([k]) => k).sort((a, b) => a.localeCompare(b, 'en-GB'));
}
/** Return the existing spelling of a name (case-insensitive), creating it if new. */
export function canon(doc, kind, name) {
  name = (name || '').trim().replace(/\s+/g, ' ').slice(0, 100);
  if (!name) return null;
  const L = doc.lists[kind];
  const found = Object.keys(L).find(x => x.toLowerCase() === name.toLowerCase() && !L[x].deletedAt);
  if (found) return found;
  const dead = Object.keys(L).find(x => x.toLowerCase() === name.toLowerCase());
  if (dead) delete L[dead];
  L[name] = { updatedAt: Date.now(), deletedAt: null };
  return name;
}
export function removeListName(doc, kind, name) {
  if (doc.lists[kind][name]) doc.lists[kind][name] = { updatedAt: Date.now(), deletedAt: Date.now() };
}
/** Make sure every name used by a live task is in the lists. */
export function ensureListsFromTasks(doc) {
  for (const t of doc.tasks) {
    if (t.deletedAt) continue;
    if (t.project) t.project = canon(doc, 'projects', t.project);
    if (t.category) t.category = canon(doc, 'categories', t.category);
  }
}

/* ---------- Recurrence ---------- */
function nthWeekday(y, m, nth, w) {
  if (nth === -1) { for (let d = dim(y, m); d > 0; d--) if ((new Date(y, m, d).getDay() + 6) % 7 === w) return new Date(y, m, d); }
  let c = 0;
  for (let d = 1; d <= dim(y, m); d++) if ((new Date(y, m, d).getDay() + 6) % 7 === w && ++c === nth) return new Date(y, m, d);
  return new Date(y, m, dim(y, m));
}
/** Record the due date's day, month, weekday and week-of-month on the rule, so month-end dates survive short months. */
export function syncAnchor(t) {
  const r = t.recurrence; if (!r || !t.due) return;
  const d = fromISO(t.due);
  r.anchorDay = d.getDate(); r.anchorMonth = d.getMonth(); r.weekday = wd(t.due);
  const n = Math.ceil(d.getDate() / 7); r.nth = n >= 5 ? -1 : n;
}
export function nextDue(t, completedISO) {
  const r = t.recurrence; if (!r) return null;
  const base = (r.basis === 'completion' || !t.due) ? completedISO : t.due;
  const n = Math.max(1, parseInt(r.interval, 10) || 1);
  const b = fromISO(base);
  if (r.freq === 'daily') return addDays(base, n);
  if (r.freq === 'weekly') {
    const days = r.weekdays && r.weekdays.length ? r.weekdays : [wd(base)];
    const mon0 = addDays(base, -wd(base));
    for (let i = 1; i <= 7 * n + 7; i++) {
      const c = addDays(base, i);
      const weeks = Math.round(daysBetween(mon0, addDays(c, -wd(c))) / 7);
      if (weeks % n === 0 && days.includes(wd(c))) return c;
    }
    return addDays(base, 7 * n);
  }
  if (r.freq === 'monthly') {
    let y = b.getFullYear(), m = b.getMonth() + n;
    y += Math.floor(m / 12); m = ((m % 12) + 12) % 12;
    if (r.monthlyMode === 'nth') return toISO(nthWeekday(y, m, r.nth ?? 1, r.weekday ?? 0));
    return toISO(new Date(y, m, Math.min(r.anchorDay || b.getDate(), dim(y, m))));
  }
  if (r.freq === 'yearly') {
    const y = b.getFullYear() + n, m = r.anchorMonth ?? b.getMonth();
    return toISO(new Date(y, m, Math.min(r.anchorDay || b.getDate(), dim(y, m))));
  }
  return null;
}
export function recLabel(r, short) {
  if (!r) return '';
  const n = Math.max(1, parseInt(r.interval, 10) || 1);
  const unit = { daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year' }[r.freq];
  let s = n === 1 ? { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly', yearly: 'Yearly' }[r.freq] : `Every ${n} ${unit}s`;
  if (short) return s;
  if (r.freq === 'weekly' && r.weekdays && r.weekdays.length) s += ' on ' + r.weekdays.slice().sort().map(i => WD[i]).join(', ');
  if (r.freq === 'monthly') s += r.monthlyMode === 'nth' ? ` on the ${ORD[r.nth]} ${WDL[r.weekday]}` : ` on day ${r.anchorDay}`;
  if (r.freq === 'yearly' && r.anchorDay) s += ` on ${r.anchorDay} ${MONTHS[r.anchorMonth]}`;
  if (r.basis === 'completion') s += ', counted from completion';
  return s;
}

/** Complete a task. Returns the next instance for a recurring task (already added to the doc), or null. */
export function completeTask(doc, t, todayStr) {
  if (t.status !== 'open') return null;
  const now = Date.now();
  t.status = 'completed'; t.completedAt = now; t.updatedAt = now; t.fromQuick = false;
  if (!t.recurrence) return null;
  const next = newTask(Object.assign(clone(t), { id: uid(), status: 'open', completedAt: null, createdAt: now, updatedAt: now }));
  next.due = nextDue(t, todayStr || todayISO());
  next.subtasks = next.subtasks.map(s => ({ id: uid(), title: s.title, done: false }));
  doc.tasks.push(next);
  return next;
}

/* ---------- Quick add ---------- */
export function parsePrio(s) {
  const m = { none: 0, '0': 0, low: 1, l: 1, '1': 1, med: 2, medium: 2, m: 2, '2': 2, high: 3, h: 3, '3': 3, urgent: 4, u: 4, '4': 4 };
  return Object.prototype.hasOwnProperty.call(m, s.toLowerCase()) ? m[s.toLowerCase()] : null;
}
export function parseDue(s, todayStr) {
  s = s.toLowerCase(); const td = todayStr || todayISO();
  if (s === 'today' || s === 'tod') return td;
  if (s === 'tomorrow' || s === 'tom' || s === 'tmr') return addDays(td, 1);
  if (s === 'nextweek' || s === 'nw') return addDays(td, 7 - wd(td));
  let m = s.match(/^\+(\d{1,3})([dw])$/);
  if (m) return addDays(td, Number(m[1]) * (m[2] === 'w' ? 7 : 1));
  const idx = WDL.findIndex(w => w.toLowerCase() === s || w.toLowerCase().slice(0, 3) === s);
  if (idx >= 0) { let diff = (idx - wd(td) + 7) % 7; if (diff === 0) diff = 7; return addDays(td, diff); }
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})(?:[-/.](\d{2}|\d{4}))?$/);
  if (m) {
    const d = Number(m[1]), mo = Number(m[2]) - 1;
    let y = m[3] ? Number(m[3]) : fromISO(td).getFullYear(); if (y < 100) y += 2000;
    let dt = new Date(y, mo, d);
    if (dt.getDate() !== d || dt.getMonth() !== mo) return null;
    if (!m[3] && toISO(dt) < td) dt = new Date(y + 1, mo, d);
    return toISO(dt);
  }
  return null;
}
export function parseQuick(str, todayStr) {
  const out = { title: '', category: null, project: null, priority: null, due: null };
  const words = [];
  for (const tok of String(str).trim().split(/\s+/).filter(Boolean)) {
    const c = tok[0], rest = tok.slice(1);
    if (tok.length > 1 && c === '#') { out.category = rest.replace(/_/g, ' '); continue; }
    if (tok.length > 1 && c === '+' && !/^\+\d+[dw]$/.test(tok)) { out.project = rest.replace(/_/g, ' '); continue; }
    if (tok.length > 1 && c === '!') { const p = parsePrio(rest); if (p != null) { out.priority = p; continue; } }
    if (tok.length > 1 && c === '^') { const d = parseDue(rest, todayStr); if (d) { out.due = d; continue; } }
    words.push(tok);
  }
  out.title = words.join(' ').slice(0, 500);
  return out;
}

/* ---------- Merge ---------- */
/**
 * Merge two documents. Per task, the newer updatedAt wins (ties go to remote); deletions are tombstones.
 * staleSince: if this device last synced before the tombstone window, pass its last sync time. Local
 * records not changed since then are treated as out of date, so deleted tasks can't come back.
 */
export function mergeDocs(local, remote, opts = {}) {
  const now = opts.now || Date.now();
  const stale = opts.staleSince || 0;
  const out = newDoc();
  out.meta = clone(remote.meta || out.meta);
  const L = new Map((local.tasks || []).map(t => [t.id, t]));
  const R = new Map((remote.tasks || []).map(t => [t.id, t]));
  const ids = new Set([...L.keys(), ...R.keys()]);
  for (const id of ids) {
    const a = L.get(id), b = R.get(id);
    const aValid = a && !(stale && a.updatedAt <= stale);
    let pick;
    if (a && b) pick = aValid && a.updatedAt > b.updatedAt ? a : b;
    else pick = b || (aValid ? a : null);
    if (pick) out.tasks.push(clone(pick));
  }
  for (const kind of ['projects', 'categories']) {
    const la = (local.lists && local.lists[kind]) || {}, ra = (remote.lists && remote.lists[kind]) || {};
    for (const name of new Set([...Object.keys(la), ...Object.keys(ra)])) {
      const a = la[name], b = ra[name];
      const aValid = a && !(stale && a.updatedAt <= stale);
      const pick = a && b ? (aValid && a.updatedAt > b.updatedAt ? a : b) : (b || (aValid ? a : null));
      if (pick) out.lists[kind][name] = clone(pick);
    }
  }
  const keys = new Map();
  for (const k of [...(remote.quickAddKeys || []), ...(local.quickAddKeys || [])]) {
    const ex = keys.get(k.id);
    keys.set(k.id, ex ? Object.assign({}, ex, { retiredAt: Math.max(ex.retiredAt || 0, k.retiredAt || 0) || null }) : clone(k));
  }
  out.tasks.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  out.quickAddKeys = [...keys.values()].sort((a, b) => a.createdAt - b.createdAt);
  const lm = local.meta || {}, rm = remote.meta || {};
  out.meta.createdAt = Math.min(lm.createdAt || now, rm.createdAt || now);
  out.meta.compactedAt = Math.max(lm.compactedAt || 0, rm.compactedAt || 0);
  const lp = lm.protection, rp = rm.protection;
  out.meta.protection = clone(lp && rp ? (lp.updatedAt > rp.updatedAt ? lp : rp) : (lp || rp || { used: false, pending: false, updatedAt: 0 }));
  purgeTombstones(out, now);
  return out;
}
export function purgeTombstones(doc, now = Date.now()) {
  const limit = now - TOMBSTONE_DAYS * DAY;
  doc.tasks = doc.tasks.filter(t => !(t.deletedAt && t.deletedAt < limit));
  for (const kind of ['projects', 'categories'])
    for (const [k, v] of Object.entries(doc.lists[kind])) if (v.deletedAt && v.deletedAt < limit) delete doc.lists[kind][k];
  return doc;
}
/** Stable comparison of two documents' content (used to verify compaction and to skip no-op pushes). */
export function sameDoc(a, b) {
  const norm = d => Object.assign({}, d, { tasks: (d.tasks || []).slice().sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0)) });
  return canonicalJSON(norm(a)) === canonicalJSON(norm(b));
}
export function canonicalJSON(v) {
  if (Array.isArray(v)) return '[' + v.map(canonicalJSON).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonicalJSON(v[k])).join(',') + '}';
  return JSON.stringify(v === undefined ? null : v);
}

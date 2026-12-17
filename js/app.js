// The interface. All task data comes from and goes to the engine; nothing here talks to GitHub directly.
import { h, add, icon, prioIcon, clone, safeHref, todayISO, toISO, addDays, daysBetween, fmt, fmtDT, wd, WD, WDL, MONTHS, ORD, ago, pad, download } from './util.js';
import { PRIORITIES, parseQuick, nextDue, recLabel, syncAnchor, completeTask as completeInDoc, canon, listNames, removeListName } from './model.js';
import { Engine, NeedPassphrase, activeKey } from './sync.js';
import { localdb } from './localdb.js';
import { csvExport } from './csv.js';
import { qrSvg } from './qr.js';

export const APP_VERSION = '1.0.0';
const engine = new Engine({ db: localdb });
const root = document.getElementById('root');
const refs = {};
const S = {
  mode: 'boot', view: { type: 'smart', id: 'today' }, selectedId: null,
  search: '', includeArchive: false, showFilters: false,
  filters: { category: '', project: '', priority: '', due: '', recurring: '' },
  sorts: {}, menuOpen: false, session: [], setupPayload: null, shownResultAt: 0
};
let toastTimer = null, lastActivity = Date.now(), prevStatus = null;

/* ================= Data helpers ================= */
const D = () => engine.doc;
const live = () => D().tasks.filter(t => !t.deletedAt);
const byId = id => (D() ? D().tasks.find(t => t.id === id && !t.deletedAt) : null);
const projects = () => listNames(D(), 'projects');
const categories = () => listNames(D(), 'categories');
const findIn = (d, id) => d.tasks.find(x => x.id === id);
/** Change one task. Always looks the task up afresh, because a sync may have replaced the objects. */
function edit(id, fn) {
  engine.change(d => { const t = findIn(d, id); if (t) { fn(t, d); t.updatedAt = Date.now(); t.fromQuick = false; } });
}
function isNarrow() { return window.matchMedia('(max-width:900px)').matches; }

/* ================= Views, filters, sorting ================= */
const SMART = [
  { id: 'inbox', label: 'Inbox', icon: 'inbox' }, { id: 'today', label: 'Today', icon: 'sun' },
  { id: 'upcoming', label: 'Upcoming', icon: 'calendar' }, { id: 'overdue', label: 'Overdue', icon: 'alert' },
  { id: 'all', label: 'All open', icon: 'list' }, { id: 'archive', label: 'Archive', icon: 'archive' }
];
function inView(t, v) {
  const td = todayISO(), open = t.status === 'open';
  if (v.type === 'project') return open && t.project === v.id;
  if (v.type === 'category') return open && t.category === v.id;
  switch (v.id) {
    case 'inbox': return open && !t.project;
    case 'today': return open && !!t.due && t.due <= td;
    case 'upcoming': return open && !!t.due && t.due > td && t.due <= addDays(td, 7);
    case 'overdue': return open && !!t.due && t.due < td;
    case 'all': return open;
    case 'archive': return t.status === 'completed';
  }
  return false;
}
function matches(t, q) {
  const hay = [t.title, t.notes, t.category, t.project, ...t.subtasks.map(s => s.title), ...t.links.map(l => l.label + ' ' + l.url)].join(' \n ').toLowerCase();
  return q.toLowerCase().split(/\s+/).filter(Boolean).every(w => hay.includes(w));
}
function passFilters(t) {
  const f = S.filters, td = todayISO();
  if (f.category === '__none' ? t.category : (f.category && t.category !== f.category)) return false;
  if (f.project === '__none' ? t.project : (f.project && t.project !== f.project)) return false;
  if (f.priority !== '' && String(t.priority) !== f.priority) return false;
  if (f.due === 'overdue' && !(t.due && t.due < td)) return false;
  if (f.due === 'today' && t.due !== td) return false;
  if (f.due === 'week' && !(t.due && t.due >= td && t.due <= addDays(td, 6 - wd(td)))) return false;
  if (f.due === 'nodate' && t.due) return false;
  if (f.recurring === 'yes' && !t.recurrence) return false;
  if (f.recurring === 'no' && t.recurrence) return false;
  return true;
}
const activeFilterCount = () => Object.values(S.filters).filter(v => v !== '').length;
const SORT_LABELS = { due: 'Due date', priority: 'Priority', created: 'Date created', updated: 'Last updated', title: 'Title', completed: 'Date completed' };
const viewKey = () => (S.search.trim() ? 'search' : `${S.view.type}:${S.view.id}`);
function getSort() {
  const k = viewKey();
  if (S.sorts[k]) return S.sorts[k];
  return S.view.id === 'archive' && !S.search.trim() ? { key: 'completed', dir: -1, key2: 'title', dir2: 1 } : { key: 'due', dir: 1, key2: 'priority', dir2: -1 };
}
function cmp(a, b, key, dir) {
  if (key === 'due') {
    const x = a.due ? a.due + (a.dueTime || '99:99') : null, y = b.due ? b.due + (b.dueTime || '99:99') : null;
    if (!x && !y) return 0; if (!x) return 1; if (!y) return -1;
    return dir * (x < y ? -1 : x > y ? 1 : 0);
  }
  if (key === 'title') return dir * a.title.localeCompare(b.title, 'en-GB', { sensitivity: 'base' });
  const f = { priority: 'priority', created: 'createdAt', updated: 'updatedAt', completed: 'completedAt' }[key];
  return dir * ((a[f] || 0) - (b[f] || 0));
}
function visibleTasks() {
  const q = S.search.trim();
  let arr = live();
  arr = q ? arr.filter(t => (t.status === 'open' || S.includeArchive) && matches(t, q)) : arr.filter(t => inView(t, S.view));
  arr = arr.filter(passFilters);
  const s = getSort();
  return arr.sort((a, b) => cmp(a, b, s.key, s.dir) || cmp(a, b, s.key2, s.dir2) || a.title.localeCompare(b.title, 'en-GB'));
}
function viewTitle() {
  if (S.search.trim()) return 'Search results';
  if (S.view.type === 'settings') return 'Settings';
  if (S.view.type === 'smart') return SMART.find(s => s.id === S.view.id).label;
  return S.view.id;
}
function dueInfo(t) {
  if (!t.due) return null;
  const diff = daysBetween(todayISO(), t.due);
  let label;
  if (diff === 0) label = 'Today'; else if (diff === 1) label = 'Tomorrow'; else if (diff === -1) label = 'Yesterday';
  else if (diff > 1 && diff < 7) label = `${WDL[wd(t.due)]} ${fmt(t.due).slice(0, 5)}`; else label = fmt(t.due);
  if (t.dueTime) label += ` ${t.dueTime}`;
  const overdue = diff < 0 && t.status === 'open';
  return { label: overdue ? `Overdue \u00B7 ${label}` : label, overdue, today: diff === 0 && t.status === 'open' };
}

/* ================= Task actions ================= */
function completeTask(id) {
  const t = byId(id); if (!t || t.status !== 'open') return;
  const prev = clone(t);
  const next = engine.change(d => completeInDoc(d, findIn(d, id), todayISO()));
  rerender();
  toast(next ? `Completed. Next one due ${fmt(next.due)}.` : 'Task completed.', () => {
    engine.change(d => {
      const now = Date.now(), x = findIn(d, id); if (x) Object.assign(x, prev, { updatedAt: now });
      if (next) { const n = findIn(d, next.id); if (n) { n.deletedAt = now; n.updatedAt = now; } }
    });
    rerender();
  });
}
function reopenTask(id) { edit(id, t => { t.status = 'open'; t.completedAt = null; }); rerender(); toast('Task reopened.'); }
function deleteTask(id, permanent) {
  const prevSel = S.selectedId;
  edit(id, t => { t.deletedAt = Date.now(); });
  if (S.selectedId === id) S.selectedId = null;
  rerender();
  toast(permanent ? 'Deleted permanently.' : 'Task deleted.', () => { edit(id, t => { t.deletedAt = null; }); S.selectedId = prevSel; rerender(); });
}
function select(id, focusTitle) {
  S.selectedId = id; renderList(); renderDetail();
  if (focusTitle || isNarrow()) { const el = refs.detail.querySelector(focusTitle ? '[data-k=title]' : '.detail-head button'); if (el) el.focus(); }
}
function closeDetail() {
  const id = S.selectedId; S.selectedId = null; renderDetail(); renderList();
  const row = refs.list && refs.list.querySelector(`[data-id="${CSS.escape(id || '')}"] .task-main`); if (row) row.focus();
}
function rerender() { if (S.mode !== 'full') return; renderSidebar(); if (S.view.type === 'settings') renderMain(); else renderList(); renderDetail(); }

/* ================= Sync status ================= */
function statusText() {
  switch (engine.status) {
    case 'syncing': return { cls: 'syncing', short: 'Syncing\u2026', long: 'Syncing\u2026' };
    case 'pending': return { cls: 'saving', short: 'Saved here', long: 'Saved on this device \u00B7 changes not yet uploaded' };
    case 'offline': return { cls: 'saving', short: 'Offline', long: `Offline \u00B7 ${engine.dirty ? 'changes saved on this device' : 'up to date when last online'}` };
    case 'error': return { cls: 'error', short: 'Sync problem', long: 'Sync problem: select for details' };
    default: return { cls: '', short: 'Synced', long: `Synced ${ago(engine.lastSyncAt)}` };
  }
}
function renderSyncPill() {
  if (!refs.sync) return;
  const st = statusText();
  refs.sync.className = 'btn ghost sync-pill ' + st.cls;
  refs.sync.textContent = '';
  refs.sync.setAttribute('aria-label', `${st.long}. ${engine.status === 'error' ? 'Show details' : 'Sync now'}`);
  refs.sync.title = engine.status === 'error' ? 'Show details' : 'Sync now';
  add(refs.sync, h('span', { class: 'dot', 'aria-hidden': 'true', style: engine.status === 'error' ? 'background:var(--danger)' : '' }), h('span', { class: 'txt' }, st.long), icon('sync', 15));
}
async function syncClicked() {
  if (engine.status === 'error') return showSyncError();
  const r = await engine.flush();
  if (r && r.error) showSyncError(); else if (r && r.offline) toast('You\u2019re offline. Changes are saved on this device and will upload when you\u2019re back.');
}
function showSyncError() {
  const e = engine.error;
  if (e instanceof NeedPassphrase) {
    openModal({ title: 'Passphrase changed', body: [h('p', {}, e.message), h('p', { class: 'hint' }, 'Lock the app, then unlock it with the new passphrase. Changes made on this device are kept.')],
      actions: [{ label: 'Not now' }, { label: 'Lock now', kind: 'primary', onClick: () => { lockApp(); } }] });
    return;
  }
  openModal({ title: 'Sync problem', body: [h('p', {}, (e && e.message) || 'Something went wrong while syncing.'),
    h('p', { class: 'hint' }, 'Your changes are safe on this device and will upload once the problem is fixed.'),
    e && e.kind === 'auth' ? h('p', { class: 'hint' }, 'To fix this, make a new fine-grained token on GitHub (see the README), then use Settings \u2192 Connection \u2192 Update token.') : null],
    actions: [{ label: 'Close' }, { label: 'Try again', kind: 'primary', onClick: () => { engine.flush().then(r => { if (r && r.error) toast('Still not working: ' + r.error.message); else toast('Synced.'); }); } }] });
}
engine.on(() => {
  renderSyncPill(); renderQuickStatus();
  const finished = prevStatus === 'syncing' && engine.status !== 'syncing';
  prevStatus = engine.status;
  if (finished && S.mode === 'full' && D()) {
    const r = engine.lastResult;
    if (r && r.at !== S.shownResultAt) {
      S.shownResultAt = r.at;
      if (r.collected) toast(`${r.collected} ${r.collected === 1 ? 'task' : 'tasks'} collected from quick add.`);
      if (r.failed) toast(`${r.failed} quick-add ${r.failed === 1 ? 'item' : 'items'} couldn\u2019t be read and ${r.failed === 1 ? 'was' : 'were'} left in the inbox.`);
    }
    renderSidebar();
    if (S.view.type !== 'settings') renderList();
    if (S.selectedId && !byId(S.selectedId)) { S.selectedId = null; renderDetail(); }
  }
});

/* ================= Shell ================= */
function clearRefs() { for (const k of Object.keys(refs)) delete refs[k]; }
function baseLayer() { refs.toasts = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' }); refs.modalRoot = h('div'); return [refs.toasts, refs.modalRoot]; }
function renderShell() {
  S.mode = 'full'; clearRefs(); root.textContent = '';
  refs.sidebar = h('nav', { class: 'sidebar', id: 'sidebar', 'aria-label': 'Views' });
  refs.main = h('main', { class: 'main', id: 'main' });
  refs.detail = h('aside', { class: 'detail', 'aria-label': 'Task details', hidden: true });
  refs.layout = h('div', { class: 'layout' }, refs.sidebar, refs.main, refs.detail);
  refs.scrim = h('div', { class: 'scrim', onClick: () => toggleMenu(false) });
  refs.sync = h('button', { type: 'button', class: 'btn ghost sync-pill', onClick: syncClicked });
  refs.menuBtn = h('button', { type: 'button', class: 'btn ghost icon-btn menu-btn', 'aria-label': 'Open menu', 'aria-controls': 'sidebar', 'aria-expanded': 'false', onClick: () => toggleMenu(!S.menuOpen) }, icon('menu', 20));
  root.appendChild(h('div', { class: 'app' },
    refs.updateBar = h('div', { class: 'update-bar', hidden: true }),
    h('header', { class: 'topbar' },
      refs.menuBtn, h('span', { class: 'brand' }, icon('check', 20), 'Zuhanden'), refs.sync,
      h('button', { type: 'button', class: 'btn ghost icon-btn', 'aria-label': 'Switch to the quick-add view', title: 'Quick-add view', onClick: renderQuick }, icon('minimise', 18)),
      h('button', { type: 'button', class: 'btn ghost icon-btn', 'aria-label': 'Keyboard shortcuts and quick-add syntax', title: 'Shortcuts (?)', onClick: showHelp }, icon('help', 18)),
      h('button', { type: 'button', class: 'btn ghost icon-btn', 'aria-label': 'Lock', title: 'Lock', onClick: lockApp }, icon('lock', 18))),
    refs.layout, refs.scrim, baseLayer()));
  showUpdateBarIfNeeded();
  renderSyncPill(); renderSidebar(); renderMain(); renderDetail();
}
function toggleMenu(open) {
  S.menuOpen = open;
  refs.sidebar.classList.toggle('open', open); refs.scrim.classList.toggle('open', open);
  refs.menuBtn.setAttribute('aria-expanded', String(open));
  if (open) { const f = refs.sidebar.querySelector('[aria-current=page]') || refs.sidebar.querySelector('button'); if (f) f.focus(); }
}
function setView(v) {
  S.view = v; S.search = ''; S.selectedId = null;
  toggleMenu(false); renderSidebar(); renderMain(); renderDetail();
  const t = refs.main.querySelector('h1'); if (t) { t.setAttribute('tabindex', '-1'); t.focus(); }
}
function navItem(label, ic, count, current, onClick, alert) {
  return h('button', { type: 'button', class: 'nav-item', 'aria-current': current ? 'page' : null, onClick },
    icon(ic, 17), h('span', { class: 'label' }, label),
    count != null ? h('span', { class: 'n' + (alert && count ? ' alert' : '') }, h('span', { class: 'vh' }, ', '), String(count), h('span', { class: 'vh' }, ' tasks')) : null);
}
function renderSidebar() {
  if (!refs.sidebar || !D()) return;
  const L = live(), sb = refs.sidebar; sb.textContent = '';
  const isCur = (type, id) => !S.search.trim() && S.view.type === type && S.view.id === id;
  add(sb, h('div', { class: 'nav-group' }, SMART.map(s => navItem(s.label, s.icon, s.id === 'archive' ? null : L.filter(t => inView(t, { type: 'smart', id: s.id })).length,
    isCur('smart', s.id), () => setView({ type: 'smart', id: s.id }), s.id === 'overdue'))));
  const grp = (title, list, type, ic) => h('div', { class: 'nav-group' }, h('div', { class: 'nav-head' }, title),
    list.length ? list.map(name => navItem(name, ic, L.filter(t => t.status === 'open' && t[type] === name).length, isCur(type, name), () => setView({ type, id: name })))
      : h('p', { class: 'nav-empty' }, 'None yet. Type a new name on any task to create one.'));
  add(sb, grp('Projects', projects(), 'project', 'folder'), grp('Categories', categories(), 'category', 'tag'));
  add(sb, h('div', { class: 'nav-group' }, navItem('Settings', 'gear', null, S.view.type === 'settings', () => setView({ type: 'settings', id: 'settings' }))));
}

/* ================= Main list ================= */
function makeQuickForm({ id, known, big, onAdd }) {
  const qi = h('input', { type: 'text', id, autocomplete: 'off', enterkeyhint: 'done', maxlength: '600',
    placeholder: big ? 'What needs doing?' : 'Add a task, e.g. Draft abstract #Research +Book_manuscript !high ^fri', 'aria-describedby': id + '-preview' });
  const prev = h('div', { class: 'quick-preview', id: id + '-preview', 'aria-live': 'polite' });
  const isNew = (kind, name) => (known && D() && !listNames(D(), kind).some(c => c.toLowerCase() === name.toLowerCase()) ? ' (new)' : '');
  const show = () => {
    prev.textContent = '';
    const p = parseQuick(qi.value);
    if (!qi.value.trim()) { add(prev, h('span', {}, 'Shortcuts: # category, + project, ! priority, ^ due date (today, tom, fri, +3d, 24-12). Underscores become spaces.')); return; }
    const bits = [];
    if (p.category) bits.push(`Category: ${p.category}${isNew('categories', p.category)}`);
    if (p.project) bits.push(`Project: ${p.project}${isNew('projects', p.project)}`);
    if (p.priority != null) bits.push(`Priority: ${PRIORITIES[p.priority]}`);
    if (p.due) bits.push(`Due: ${WDL[wd(p.due)]} ${fmt(p.due)}`);
    add(prev, bits.map(b => h('span', {}, b)));
  };
  qi.addEventListener('input', show);
  let busy = false;
  const form = h('form', { class: big ? 'qv-form' : 'quick', onSubmit: async (e) => {
    e.preventDefault(); if (busy) return;
    const p = parseQuick(qi.value);
    if (!p.title) { prev.textContent = ''; add(prev, h('span', { class: 'err' }, 'Add a title for the task.')); qi.focus(); return; }
    busy = true;
    try { await onAdd(p); qi.value = ''; show(); }
    catch (err) { prev.textContent = ''; add(prev, h('span', { class: 'err' }, err.message || 'The task couldn\u2019t be added.')); }
    finally { busy = false; qi.focus(); }
  } }, h('label', { for: id, class: 'vh' }, 'New task'), qi, h('button', { type: 'submit', class: 'btn primary' }, icon('plus', 16), 'Add'));
  show();
  return { form, prev, input: qi };
}
function renderMain() {
  const m = refs.main; m.textContent = '';
  const inner = h('div', { class: 'main-inner' }); m.appendChild(inner);
  if (S.view.type === 'settings') { renderSettings(inner); return; }
  refs.title = h('h1', { class: 'view-title' }); refs.count = h('span', { class: 'view-count' });
  add(inner, h('div', { class: 'view-head' }, refs.title, refs.count));
  if (!(S.view.type === 'smart' && S.view.id === 'archive')) {
    const qa = makeQuickForm({ id: 'quick', known: true, onAdd: async (p) => {
      const extra = {};
      if (S.view.type === 'project' && !p.project) p.project = S.view.id;
      if (S.view.type === 'category' && !p.category) p.category = S.view.id;
      if (S.view.type === 'smart' && S.view.id === 'today' && !p.due) extra.due = todayISO();
      const { task } = await engine.quickAdd(Object.assign(p, { extra }));
      renderSidebar(); renderList();
      const shown = visibleTasks().some(t => t.id === task.id);
      toast(shown ? 'Task added.' : 'Task added (not shown in this view).', () => { edit(task.id, t => { t.deletedAt = Date.now(); }); rerender(); });
    } });
    add(inner, qa.form, qa.prev);
  }
  const si = h('input', { type: 'search', id: 'search', value: S.search, placeholder: 'Search all tasks', autocomplete: 'off',
    onInput: (e) => { S.search = e.target.value; S.selectedId = null; renderSidebar(); renderList(); renderDetail(); renderSortBox(); } });
  const inc = h('label', { class: 'inline', style: 'font-size:14px' }, h('input', { type: 'checkbox', checked: S.includeArchive, onChange: (e) => { S.includeArchive = e.target.checked; renderList(); } }), 'Include archive in search');
  refs.filterBtn = h('button', { type: 'button', class: 'btn', 'aria-expanded': String(S.showFilters), 'aria-controls': 'filters', onClick: () => { S.showFilters = !S.showFilters; renderFilters(); } });
  refs.sortBox = h('div', { class: 'sortbox' });
  add(inner, h('div', { class: 'toolbar' }, h('div', { class: 'search' }, h('label', { for: 'search', class: 'vh' }, 'Search'), icon('search', 16), si), inc, refs.filterBtn, refs.sortBox));
  refs.filters = h('div', { class: 'filters', id: 'filters' }); add(inner, refs.filters);
  refs.list = h('div', { id: 'list' }); add(inner, refs.list);
  renderFilters(); renderSortBox(); renderList();
}
function renderFilters() {
  const n = activeFilterCount();
  refs.filterBtn.textContent = ''; add(refs.filterBtn, icon('filter', 16), n ? `Filters (${n})` : 'Filters');
  refs.filterBtn.setAttribute('aria-expanded', String(S.showFilters));
  const f = refs.filters; f.textContent = ''; f.hidden = !S.showFilters;
  if (!S.showFilters) return;
  const sel = (key, label, opts) => {
    const id = 'f-' + key;
    return h('div', {}, h('label', { for: id }, label),
      h('select', { id, value: S.filters[key], onChange: (e) => { S.filters[key] = e.target.value; renderFilters(); renderList(); const el = document.getElementById(id); if (el) el.focus(); } },
        opts.map(([v, l]) => h('option', { value: v }, l))));
  };
  add(f, sel('category', 'Category', [['', 'Any'], ['__none', 'No category'], ...categories().map(c => [c, c])]),
    sel('project', 'Project', [['', 'Any'], ['__none', 'No project'], ...projects().map(c => [c, c])]),
    sel('priority', 'Priority', [['', 'Any'], ...PRIORITIES.map((p, i) => [String(i), p]).reverse()]),
    sel('due', 'Due', [['', 'Any'], ['overdue', 'Overdue'], ['today', 'Today'], ['week', 'This week'], ['nodate', 'No date']]),
    sel('recurring', 'Recurring', [['', 'Any'], ['yes', 'Recurring only'], ['no', 'One-off only']]),
    h('button', { type: 'button', class: 'btn clear', disabled: !activeFilterCount(), onClick: () => { for (const k in S.filters) S.filters[k] = ''; renderFilters(); renderList(); } }, 'Clear filters'));
}
function renderSortBox() {
  const b = refs.sortBox; if (!b) return; b.textContent = '';
  const s = getSort(), k = viewKey();
  const keys = Object.keys(SORT_LABELS).filter(x => x !== 'completed' || S.view.id === 'archive' || S.includeArchive);
  const set = (patch) => { S.sorts[k] = Object.assign({}, s, patch); renderSortBox(); renderList(); };
  const dirBtn = (dir, which) => h('button', { type: 'button', class: 'btn icon-btn', 'data-k': 'dir' + which, title: dir === 1 ? 'Ascending' : 'Descending',
    'aria-label': `${which === 1 ? 'Sort' : 'Then by'} direction: ${dir === 1 ? 'ascending' : 'descending'}. Switch`,
    onClick: () => { set(which === 1 ? { dir: -s.dir } : { dir2: -s.dir2 }); b.querySelector(`[data-k=dir${which}]`).focus(); } }, icon(dir === 1 ? 'up' : 'down', 16));
  add(b, h('label', { for: 'sort1', class: 'vh' }, 'Sort by'), icon('sort', 16),
    h('select', { id: 'sort1', value: s.key, onChange: (e) => { set({ key: e.target.value }); document.getElementById('sort1').focus(); } }, keys.map(x => h('option', { value: x }, SORT_LABELS[x]))),
    dirBtn(s.dir, 1), h('span', { class: 'lbl2 hint' }, 'then'), h('label', { for: 'sort2', class: 'vh' }, 'Then by'),
    h('select', { id: 'sort2', value: s.key2, onChange: (e) => { set({ key2: e.target.value }); document.getElementById('sort2').focus(); } }, keys.map(x => h('option', { value: x }, SORT_LABELS[x]))),
    dirBtn(s.dir2, 2));
}
function renderList() {
  if (!refs.list || S.view.type === 'settings' || !D()) return;
  const tasks = visibleTasks();
  refs.title.textContent = viewTitle();
  refs.count.textContent = `${tasks.length} ${tasks.length === 1 ? 'task' : 'tasks'}`;
  const L = refs.list; L.textContent = '';
  if (!tasks.length) {
    const msg = S.search.trim() ? 'No tasks match your search.' : activeFilterCount() ? 'No tasks match these filters.' :
      S.view.id === 'archive' ? 'Completed tasks will appear here.' : S.view.id === 'overdue' ? 'Nothing overdue.' : 'Nothing here. Add a task above.';
    add(L, h('div', { class: 'empty' }, msg)); return;
  }
  if (S.view.id === 'archive' && !S.search.trim() && getSort().key === 'completed') {
    const groups = new Map();
    for (const t of tasks) { const d = new Date(t.completedAt || 0); const k = `${MONTHS[d.getMonth()]} ${d.getFullYear()}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(t); }
    for (const [k, arr] of groups) add(L, h('h2', { class: 'group-head' }, k), h('ul', { class: 'tasks' }, arr.map(taskRow)));
  } else add(L, h('ul', { class: 'tasks' }, tasks.map(taskRow)));
}
function taskRow(t) {
  const done = t.status === 'completed', id = t.id, di = dueInfo(t), meta = [];
  if (t.priority > 0) meta.push(h('span', { class: `prio p${t.priority}` }, prioIcon(t.priority), PRIORITIES[t.priority]));
  if (di && !done) meta.push(h('span', { class: 'chip due' + (di.overdue ? ' overdue' : di.today ? ' today' : '') }, icon('calendar', 13), di.label));
  if (done) meta.push(h('span', { class: 'chip' }, icon('check', 13), `Completed ${fmt(toISO(new Date(t.completedAt)))}`));
  if (t.recurrence) meta.push(h('span', { class: 'chip', title: recLabel(t.recurrence) }, icon('repeat', 13), recLabel(t.recurrence, true)));
  if (t.project) meta.push(h('span', { class: 'chip' }, icon('folder', 13), h('span', { class: 'vh' }, 'Project: '), t.project));
  if (t.category) meta.push(h('span', { class: 'chip' }, icon('tag', 13), h('span', { class: 'vh' }, 'Category: '), t.category));
  if (t.subtasks.length) meta.push(h('span', { class: 'chip' }, icon('subtasks', 13), `${t.subtasks.filter(s => s.done).length}/${t.subtasks.length}`, h('span', { class: 'vh' }, ' subtasks done')));
  if (t.links.length) meta.push(h('span', { class: 'chip' }, icon('link', 13), String(t.links.length), h('span', { class: 'vh' }, t.links.length === 1 ? ' link' : ' links')));
  if (t.notes.trim()) meta.push(h('span', { class: 'chip' }, icon('note', 13), h('span', { class: 'vh' }, 'Has notes')));
  if (t.fromQuick) meta.push(h('span', { class: 'chip' }, icon('inbox', 13), 'From quick add'));
  const li = h('li', { class: 'task' + (id === S.selectedId ? ' selected' : '') + (done ? ' done' : ''), 'data-id': id },
    h('label', { class: 'check-wrap' }, h('input', { type: 'checkbox', checked: done, 'aria-label': (done ? 'Reopen: ' : 'Complete: ') + t.title, onChange: () => (done ? reopenTask(id) : completeTask(id)) })),
    h('button', { type: 'button', class: 'task-main', 'aria-expanded': String(id === S.selectedId), onClick: () => (S.selectedId === id ? closeDetail() : select(id)) },
      h('span', { class: 'task-title' }, t.title), meta.length ? h('span', { class: 'meta' }, meta) : null));
  if (done) add(li, h('div', { class: 'row-actions' },
    h('button', { type: 'button', class: 'btn small', onClick: () => reopenTask(id), 'aria-label': 'Restore ' + t.title }, icon('restore', 14), 'Restore'),
    h('button', { type: 'button', class: 'btn small danger icon-btn', 'aria-label': 'Delete permanently: ' + t.title, title: 'Delete permanently',
      onClick: () => confirmBox('Delete permanently?', `\u201C${t.title}\u201D will be removed from every device. You can undo straight afterwards.`, 'Delete permanently', () => deleteTask(id, true), true) }, icon('trash', 14))));
  return li;
}

/* ================= Detail panel ================= */
function renderDetail() {
  const d = refs.detail; if (!d) return;
  const ae = document.activeElement;
  const prevK = ae && d.contains(ae) ? ae.getAttribute('data-k') : null;
  const t = S.view.type === 'settings' ? null : byId(S.selectedId);
  refs.layout.classList.toggle('has-detail', !!t);
  d.textContent = ''; d.hidden = !t;
  if (!t) return;
  const id = t.id, done = t.status === 'completed';
  const listChange = () => { renderList(); renderSidebar(); };
  const cur = () => byId(id) || t;

  add(d, h('div', { class: 'detail-head' },
    h('button', { type: 'button', class: 'btn ghost', onClick: closeDetail, 'aria-label': 'Close task details' }, icon('back', 16), 'Back'),
    h('span', { class: 'grow' }),
    done ? h('button', { type: 'button', class: 'btn', onClick: () => reopenTask(id) }, icon('restore', 16), 'Reopen')
         : h('button', { type: 'button', class: 'btn primary', onClick: () => completeTask(id) }, icon('check', 16), 'Complete')));
  const body = h('div', { class: 'detail-body' }); d.appendChild(body);

  add(body, h('div', { class: 'field' }, h('label', { for: 'd-title' }, 'Title'),
    h('input', { type: 'text', id: 'd-title', class: 'title-input', value: t.title, 'data-k': 'title', maxlength: '500',
      onInput: (e) => { const v = e.target.value; if (v.trim()) { edit(id, x => { x.title = v; }); renderList(); } },
      onBlur: (e) => { if (!e.target.value.trim()) e.target.value = cur().title; } })));

  const dl = (lid, list) => h('datalist', { id: lid }, list.map(x => h('option', { value: x })));
  const pc = (key, kind, label) => h('div', { class: 'field' }, h('label', { for: 'd-' + key }, label),
    h('input', { type: 'text', id: 'd-' + key, list: 'dl-' + key, value: t[key] || '', 'data-k': key, placeholder: 'None. Type to create', autocomplete: 'off', maxlength: '100',
      onChange: (e) => { const v = e.target.value; engine.change(dd => { const x = findIn(dd, id); x[key] = canon(dd, kind, v); x.updatedAt = Date.now(); x.fromQuick = false; }); e.target.value = cur()[key] || ''; listChange(); } }));
  add(body, dl('dl-project', projects()), dl('dl-category', categories()),
    h('div', { class: 'grid2' }, pc('project', 'projects', 'Project'), pc('category', 'categories', 'Category')));

  add(body, h('div', { class: 'grid2' },
    h('div', { class: 'field' }, h('label', { for: 'd-prio' }, 'Priority'),
      h('select', { id: 'd-prio', 'data-k': 'prio', value: String(t.priority), onChange: (e) => { edit(id, x => { x.priority = Number(e.target.value); }); listChange(); } },
        PRIORITIES.map((p, i) => h('option', { value: String(i) }, p)))),
    h('div', { class: 'field' }, h('span', { class: 'lbl' }, 'Due'),
      h('div', { class: 'rowflex', style: 'flex-wrap:nowrap' },
        h('input', { type: 'date', 'aria-label': 'Due date', 'data-k': 'due', value: t.due || '', style: 'flex:1.4',
          onChange: (e) => { const v = e.target.value || null; edit(id, x => { x.due = v; if (!v) { x.dueTime = null; if (x.recurrence) x.recurrence = null; } syncAnchor(x); }); listChange(); renderDetail(); } }),
        h('input', { type: 'time', 'aria-label': 'Due time (optional)', 'data-k': 'time', value: t.dueTime || '', disabled: !t.due, style: 'flex:1',
          onChange: (e) => { const v = e.target.value || null; edit(id, x => { x.dueTime = v; }); listChange(); } })))));

  // Recurrence
  const r = t.recurrence;
  const rf = h('fieldset', {}, h('legend', {}, 'Repeat'));
  const rs = h('div', { class: 'stack' }); rf.appendChild(rs);
  const recEdit = (fn) => { edit(id, x => fn(x, x.recurrence)); listChange(); renderDetail(); };
  add(rs, h('div', { class: 'field' }, h('label', { for: 'd-freq', class: 'vh' }, 'Repeat'),
    h('select', { id: 'd-freq', 'data-k': 'freq', value: r ? r.freq : '', onChange: (e) => recEdit(x => {
      const v = e.target.value;
      if (!v) { x.recurrence = null; return; }
      if (!x.due) x.due = todayISO();
      x.recurrence = Object.assign({ interval: 1, weekdays: [wd(x.due)], monthlyMode: 'date', basis: 'due' }, x.recurrence || {}, { freq: v });
      syncAnchor(x);
    }) }, [['', 'Does not repeat'], ['daily', 'Daily'], ['weekly', 'Weekly'], ['monthly', 'Monthly'], ['yearly', 'Yearly']].map(([v, l]) => h('option', { value: v }, l)))));
  if (r) {
    const unit = { daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year' }[r.freq];
    add(rs, h('div', { class: 'rowflex' }, h('label', { for: 'd-int' }, 'Every'),
      h('input', { type: 'number', id: 'd-int', 'data-k': 'int', min: '1', max: '99', value: String(r.interval),
        onChange: (e) => recEdit((x, rr) => { rr.interval = Math.min(99, Math.max(1, parseInt(e.target.value, 10) || 1)); }) }),
      h('span', {}, Number(r.interval) === 1 ? unit : unit + 's')));
    if (r.freq === 'weekly') add(rs, h('div', { role: 'group', 'aria-label': 'On these days', class: 'weekdays' }, WD.map((w, i) =>
      h('label', {}, h('input', { type: 'checkbox', 'data-k': 'wd' + i, checked: r.weekdays.includes(i),
        onChange: (e) => recEdit((x, rr) => { rr.weekdays = e.target.checked ? [...new Set([...rr.weekdays, i])] : rr.weekdays.filter(z => z !== i); }) }), h('span', {}, w)))));
    const radio = (name, val, curVal, label, onPick) => h('label', { class: 'inline' }, h('input', { type: 'radio', name, value: val, 'data-k': name + val, checked: curVal === val, onChange: onPick }), label);
    if (r.freq === 'monthly') add(rs, h('div', { role: 'radiogroup', 'aria-label': 'Day of the month', class: 'stack', style: 'gap:6px' },
      radio('mm', 'date', r.monthlyMode, `On day ${r.anchorDay}`, () => recEdit((x, rr) => { rr.monthlyMode = 'date'; })),
      radio('mm', 'nth', r.monthlyMode, `On the ${ORD[r.nth]} ${WDL[r.weekday]}`, () => recEdit((x, rr) => { rr.monthlyMode = 'nth'; }))));
    add(rs, h('div', { role: 'radiogroup', 'aria-label': 'Count the next date from', class: 'stack', style: 'gap:6px' },
      radio('basis', 'due', r.basis, 'Count from the due date', () => recEdit((x, rr) => { rr.basis = 'due'; })),
      radio('basis', 'completion', r.basis, 'Count from when I complete it', () => recEdit((x, rr) => { rr.basis = 'completion'; }))));
    const nd = nextDue(t, todayISO());
    add(rs, h('p', { class: 'hint' }, `${recLabel(r)}. If completed today, the next one is due ${WDL[wd(nd)]} ${fmt(nd)}.`));
  }
  body.appendChild(rf);

  // Subtasks
  const sf = h('fieldset', {}, h('legend', {}, `Subtasks${t.subtasks.length ? ` (${t.subtasks.filter(s => s.done).length}/${t.subtasks.length})` : ''}`));
  const sl = h('ul', { class: 'sublist' });
  t.subtasks.forEach((s, i) => {
    const sid = s.id;
    const subEdit = fn => edit(id, x => { const k = x.subtasks.findIndex(z => z.id === sid); if (k >= 0) fn(x.subtasks, k); });
    const move = (dir) => { subEdit((arr, k) => { const j = k + dir; if (j < 0 || j >= arr.length) return; [arr[k], arr[j]] = [arr[j], arr[k]]; }); renderDetail(); const el = refs.detail.querySelector(`[data-k="s${dir < 0 ? 'up' : 'dn'}${i + dir}"]`); if (el) el.focus(); };
    add(sl, h('li', { class: s.done ? 'done' : '' },
      h('input', { type: 'checkbox', 'data-k': 'sc' + i, checked: s.done, 'aria-label': 'Done: ' + s.title, onChange: (e) => { const v = e.target.checked; subEdit((arr, k) => { arr[k].done = v; }); listChange(); renderDetail(); } }),
      h('input', { type: 'text', 'data-k': 'st' + i, value: s.title, maxlength: '500', 'aria-label': `Subtask ${i + 1}`, onInput: (e) => { const v = e.target.value; if (v.trim()) subEdit((arr, k) => { arr[k].title = v; }); }, onBlur: (e) => { if (!e.target.value.trim()) e.target.value = s.title; } }),
      h('button', { type: 'button', class: 'btn ghost icon-btn small', 'data-k': 'sup' + i, 'aria-label': `Move "${s.title}" up`, disabled: i === 0, onClick: () => move(-1) }, icon('up', 14)),
      h('button', { type: 'button', class: 'btn ghost icon-btn small', 'data-k': 'sdn' + i, 'aria-label': `Move "${s.title}" down`, disabled: i === t.subtasks.length - 1, onClick: () => move(1) }, icon('down', 14)),
      h('button', { type: 'button', class: 'btn ghost icon-btn small danger', 'aria-label': `Delete subtask "${s.title}"`, onClick: () => { subEdit((arr, k) => { arr.splice(k, 1); }); listChange(); renderDetail(); const el = refs.detail.querySelector('[data-k=snew]'); if (el) el.focus(); } }, icon('x', 14))));
  });
  const sn = h('input', { type: 'text', id: 'd-snew', 'data-k': 'snew', placeholder: 'Add a subtask', autocomplete: 'off', maxlength: '500' });
  add(sf, sl, h('form', { class: 'addrow', onSubmit: (e) => { e.preventDefault(); const v = sn.value.trim(); if (!v) return; edit(id, x => { x.subtasks.push({ id: Math.random().toString(36).slice(2, 10) + Date.now().toString(36), title: v, done: false }); }); listChange(); renderDetail(); } },
    h('label', { for: 'd-snew', class: 'vh' }, 'New subtask'), sn, h('button', { type: 'submit', class: 'btn' }, icon('plus', 15), 'Add')));
  body.appendChild(sf);

  // Links
  const lf = h('fieldset', {}, h('legend', {}, 'Links'));
  const ll = h('ul', { class: 'linklist' });
  t.links.forEach((l, i) => {
    const href = safeHref(l.url);
    add(ll, h('li', {}, href ? h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, l.label || l.url) : h('span', {}, l.label || l.url),
      h('button', { type: 'button', class: 'btn ghost icon-btn small danger', 'aria-label': `Remove link "${l.label || l.url}"`, onClick: () => { edit(id, x => { x.links.splice(i, 1); }); listChange(); renderDetail(); } }, icon('x', 14))));
  });
  const lLabel = h('input', { type: 'text', id: 'd-llabel', 'data-k': 'llabel', placeholder: 'Label (optional)', autocomplete: 'off', maxlength: '200' });
  const lUrl = h('input', { type: 'url', id: 'd-lurl', 'data-k': 'lurl', placeholder: 'https://\u2026', autocomplete: 'off', maxlength: '2000' });
  const lErr = h('p', { class: 'err', 'aria-live': 'polite' });
  add(lf, ll, h('form', { class: 'stack', style: 'gap:6px', onSubmit: (e) => {
    e.preventDefault();
    const url = lUrl.value.trim();
    if (!safeHref(url)) { lErr.textContent = 'Links must start with https:// or mailto:'; lUrl.focus(); return; }
    const label = lLabel.value.trim();
    edit(id, x => { x.links.push({ label, url }); }); listChange(); renderDetail();
    const el = refs.detail.querySelector('[data-k=lurl]'); if (el) el.focus();
  } }, h('label', { for: 'd-llabel', class: 'vh' }, 'Link label'), lLabel,
    h('div', { class: 'addrow' }, h('label', { for: 'd-lurl', class: 'vh' }, 'Link address'), lUrl, h('button', { type: 'submit', class: 'btn' }, icon('plus', 15), 'Add')), lErr));
  body.appendChild(lf);

  // Notes
  const noteLinks = h('div');
  const drawNoteLinks = (text) => {
    noteLinks.textContent = '';
    const u = [...new Set((text.match(/https:\/\/[^\s<>"')\]]+/g) || []))].slice(0, 20);
    if (!u.length) return;
    add(noteLinks, h('p', { class: 'hint', style: 'margin-top:6px' }, 'Links in notes:'), h('ul', { class: 'linklist', style: 'margin-top:4px' }, u.map(x => h('li', {}, h('a', { href: x, target: '_blank', rel: 'noopener noreferrer' }, x)))));
  };
  add(body, h('div', { class: 'field' }, h('label', { for: 'd-notes' }, 'Notes'),
    h('textarea', { id: 'd-notes', 'data-k': 'notes', value: t.notes, rows: '6', maxlength: '20000', onInput: (e) => { const v = e.target.value; edit(id, x => { x.notes = v; }); drawNoteLinks(v); renderList(); } }), noteLinks));
  drawNoteLinks(t.notes);

  add(body, h('div', { class: 'detail-foot' },
    h('span', {}, `Created ${fmtDT(t.createdAt)} \u00B7 Updated ${fmtDT(t.updatedAt)}${done ? ` \u00B7 Completed ${fmtDT(t.completedAt)}` : ''}`),
    h('div', {}, h('button', { type: 'button', class: 'btn danger', onClick: () => confirmBox('Delete this task?', `\u201C${t.title}\u201D will be deleted on all your devices. You can undo straight afterwards.`, 'Delete', () => deleteTask(id), true) }, icon('trash', 15), 'Delete task'))));

  if (prevK) { const el = d.querySelector(`[data-k="${CSS.escape(prevK)}"]`); if (el && !el.disabled) el.focus(); }
}

/* ================= Settings ================= */
function card(title, hint, ...kids) {
  const hid = 'h-' + title.replace(/\W+/g, '');
  return h('section', { class: 'card', 'aria-labelledby': hid }, h('h2', { id: hid }, title), hint ? h('p', { class: 'hint' }, hint) : null, kids);
}
function kv(pairs) { return h('dl', { class: 'kv' }, pairs.filter(Boolean).map(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])); }
function btn(label, onClick, ic, cls, attrs) { return h('button', Object.assign({ type: 'button', class: 'btn ' + (cls || ''), onClick }, attrs || {}), ic ? icon(ic, 15) : null, label); }
const loading = () => h('p', { class: 'hint' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), ' Loading from GitHub\u2026');
const failBox = (e) => h('p', { class: 'warnbox' }, (e && e.message) || 'Couldn\u2019t load this from GitHub.');
const repoLabel = r => (r ? `${r.owner}/${r.repo}` : 'Not set');

function renderSettings(inner) {
  const cfg = engine.config, doc = D();
  add(inner, h('div', { class: 'view-head' }, h('h1', { class: 'view-title' }, 'Settings')));

  const pushSel = h('select', { id: 's-push', value: String(engine.prefs.pushMinutes), style: 'width:auto', onChange: (e) => { engine.savePrefs({ pushMinutes: Number(e.target.value) }); toast('Upload timing updated.'); } },
    [2, 3, 5, 10, 15].map(n => h('option', { value: String(n) }, `${n} minutes`)));
  add(inner, card('Connection and sync', 'Your tasks are stored in one encrypted file in your private data repository on GitHub. This device keeps an encrypted copy so it opens quickly and works offline.',
    kv([['Data repository', h('code', {}, repoLabel(cfg.data))], ['Inbox repository', h('code', {}, repoLabel(cfg.inbox))],
      ['Last synced', engine.lastSyncAt ? `${fmtDT(engine.lastSyncAt)} (${ago(engine.lastSyncAt)})` : 'Not yet'],
      ['Waiting to upload', engine.dirty ? 'Yes: changes are saved on this device' : 'Nothing']]),
    h('div', { class: 'rowflex' }, h('label', { for: 's-push' }, 'Upload changes at most every'), pushSel),
    h('p', { class: 'hint', style: 'margin-top:4px' }, 'Changes are saved on this device straight away. They also upload immediately when you lock, press Sync now, or leave the app.'),
    h('div', { class: 'btn-row' },
      btn('Sync now', syncClicked, 'sync'),
      btn('Update a token', updateToken, 'lock'),
      btn('Replace this device\u2019s copy with the one on GitHub', () => confirmBox('Replace this device\u2019s copy?', 'Changes on this device that haven\u2019t uploaded will be lost. Use this if this device seems out of step with your others.', 'Replace',
        async () => { try { await engine.replaceWithRemote(); rerender(); toast('This device now matches GitHub.'); } catch (e) { toast(e.message); } }, true), 'download'),
      btn('Forget this device', confirmForget, 'x', 'danger'))));

  const lockSel = h('select', { id: 's-lock', value: String(engine.prefs.autoLock), style: 'width:auto', onChange: (e) => { engine.savePrefs({ autoLock: Number(e.target.value) }); toast('Auto-lock updated.'); } },
    [[0, 'Never'], [5, 'After 5 minutes idle'], [15, 'After 15 minutes idle'], [30, 'After 30 minutes idle'], [60, 'After 1 hour idle']].map(([v, l]) => h('option', { value: String(v) }, l)));
  add(inner, card('Security', 'Everything is encrypted on this device before it is sent. Nobody, including GitHub, can read your tasks without your passphrase.',
    h('div', { class: 'stack' },
      h('div', { class: 'rowflex' }, h('label', { for: 's-lock' }, 'Lock automatically'), lockSel),
      h('div', {}, h('label', { class: 'inline' }, h('input', { type: 'checkbox', checked: engine.prefs.remember, onChange: (e) => { engine.savePrefs({ remember: e.target.checked }); toast(e.target.checked ? 'This device will remember your key.' : 'This device has forgotten your key.'); } }), 'Remember my passphrase on this device'),
        h('p', { class: 'hint', style: 'margin:4px 0 0 26px' }, 'Convenient on your own computer. Anyone who can use this browser could then open your tasks, so leave it off on shared devices. Locking still clears the tasks from memory.'))),
    h('div', { class: 'btn-row' }, btn('Change passphrase', changePassphrase, 'lock'), btn('Lock now', lockApp, 'lock'))));

  const k = activeKey(doc);
  add(inner, card('Devices and quick add', 'The app always opens on the quick-add box. Adding never needs your passphrase: each task is encrypted on the device with a key that can lock but not unlock, then collected into your list the next time the full app unlocks.',
    kv([['This device', 'Full access: can add tasks and open the full app'], ['Quick-add key', k ? `${k.id} (made ${fmt(toISO(new Date(k.createdAt)))})` : 'None']]),
    h('div', { class: 'btn-row' }, btn('Add a device', addDevice, 'plus'),
      btn('Make this device quick add only', () => confirmBox('Make this device quick add only?', 'This removes the data token, the cached tasks and any remembered key from this device. It will still be able to add tasks, but not show them. Changes waiting to upload are uploaded first.', 'Make quick add only',
        async () => { await engine.makeQuickOnly(); renderQuick(); toast('This device is now quick add only.'); }, true)),
      btn('Rotate quick-add key', () => confirmBox('Rotate the quick-add key?', 'A new key pair is made. Quick-add-only devices keep working, but set them up again when convenient so they use the new key. To cut off a lost device, revoke its token on GitHub: rotating the key alone doesn\u2019t stop it.', 'Rotate key',
        async () => { await engine.rotateQuickKey(); renderMain(); toast('New quick-add key created.'); }), 'sync'))));

  refs.backupCard = h('div'); add(inner, refs.backupCard); renderBackups();
  refs.historyCard = h('div'); add(inner, refs.historyCard); renderHistory();

  const fileIn = h('input', { type: 'file', id: 's-import', accept: '.json,application/json', class: 'vh', onChange: (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) importFile(f); } });
  add(inner, card('Export and import', 'Download a copy to keep elsewhere, or bring tasks back in from a file.',
    h('div', { class: 'btn-row' },
      btn('Download encrypted backup', async () => { download(`zuhanden-backup-${todayISO()}.enc.json`, await engine.exportEncrypted(), 'application/json'); toast('Encrypted backup downloaded. It opens with your current passphrase.'); }, 'download'),
      btn('Export as JSON', () => { download(`zuhanden-export-${todayISO()}.json`, engine.exportJSON(), 'application/json'); toast('JSON export downloaded. It is not encrypted.'); }, 'download'),
      btn('Export as CSV', () => { download(`zuhanden-export-${todayISO()}.csv`, csvExport(D().tasks), 'text/csv'); toast('CSV export downloaded. It is not encrypted.'); }, 'download')),
    h('p', { class: 'warnbox' }, 'JSON and CSV exports are not encrypted. Anyone who gets the file can read it. Keep them somewhere safe and delete them when you\u2019re done.'),
    h('div', { class: 'btn-row' }, h('label', { for: 's-import', class: 'btn', tabindex: '0', role: 'button', onKeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileIn.click(); } } }, icon('upload', 15), 'Import from file\u2026'), fileIn),
    h('p', { class: 'hint', style: 'margin-top:8px' }, 'Accepts an encrypted backup or a JSON export. You\u2019ll see what\u2019s in the file before anything changes.')));

  const manage = (kind, key, label) => {
    const L = live(), names = listNames(doc, kind);
    return h('div', {}, h('h3', { style: 'font-size:14px;margin:14px 0 0' }, label),
      names.length ? h('ul', { class: 'mlist' }, names.map(name => {
        const n = L.filter(t => t[key] === name).length;
        return h('li', {}, h('span', { class: 'name' }, name), h('span', { class: 'hint' }, `${n} ${n === 1 ? 'task' : 'tasks'}`),
          h('button', { type: 'button', class: 'btn small', onClick: () => renameItem(kind, key, name) }, 'Rename'),
          h('button', { type: 'button', class: 'btn small danger', onClick: () => deleteItem(kind, key, name) }, 'Delete'));
      })) : h('p', { class: 'hint' }, 'None yet.'));
  };
  add(inner, card('Projects and categories', 'New ones are created as you type them on a task. Renaming to an existing name merges the two.',
    manage('projects', 'project', 'Projects'), manage('categories', 'category', 'Categories')));

  add(inner, card('About', null, h('p', { class: 'hint' }, `Zuhanden ${APP_VERSION}. No AI features and no third-party services; the app talks only to GitHub. `,
    h('a', { href: 'tests/index.html', target: '_blank', rel: 'noopener' }, 'Run the self-tests'), ' (uses invented data only).')));
}

/* ---------- Backups ---------- */
async function renderBackups() {
  const c = refs.backupCard; if (!c) return;
  c.textContent = ''; add(c, card('Backups', null, loading()));
  let cfg, list;
  try { [cfg, list] = await Promise.all([engine.getBackupConfig(), engine.listBackups()]); }
  catch (e) { c.textContent = ''; add(c, card('Backups', null, failBox(e), h('div', { class: 'btn-row' }, btn('Try again', renderBackups, 'sync')))); return; }
  if (!refs.backupCard) return;
  const cutoff = addDays(todayISO(), -(cfg.retentionDays - 1));
  const kept = list.filter(b => b.date >= cutoff), old = list.length - kept.length;
  const showAll = c.dataset.all === '1', shown = showAll ? list : list.slice(0, 7);
  const retIn = h('input', { type: 'number', id: 's-ret', min: '1', max: '365', value: String(cfg.retentionDays), style: 'width:90px',
    onChange: async (e) => { const v = parseInt(e.target.value, 10); if (!(v >= 1 && v <= 365)) { e.target.value = String(cfg.retentionDays); toast('Choose between 1 and 365 days.'); return; }
      try { await engine.setBackupConfig({ retentionDays: v }); toast('Retention updated.'); renderBackups(); } catch (err) { toast(err.message); } } });
  const label = b => (b.kind === 'daily' ? 'Daily' : b.kind === 'manual' ? 'Manual' : b.kind === 'app' ? 'Made by the app' : b.kind === 'prerestore' ? 'Before a restore' : b.kind === 'precompact' ? 'Before compacting' : b.kind);
  c.textContent = '';
  add(c, card('Backups', 'A scheduled job in your data repository copies the encrypted file once a day, even when the app is closed, and deletes backups older than the period you choose. Each backup stays encrypted with the passphrase in use when it was made.',
    h('div', { class: 'stack' },
      h('label', { class: 'inline' }, h('input', { type: 'checkbox', checked: cfg.enabled, onChange: async (e) => { try { await engine.setBackupConfig({ enabled: e.target.checked }); toast('Saved.'); renderBackups(); } catch (err) { toast(err.message); } } }), 'Back up automatically once a day'),
      h('div', { class: 'rowflex' }, h('label', { for: 's-ret' }, 'Keep backups for'), retIn, h('span', {}, 'days'))),
    !cfg.enabled ? h('p', { class: 'warnbox' }, 'Automatic backups are off. Existing backups are still deleted once they pass the retention period.') : null,
    old ? h('p', { class: 'hint', style: 'margin-top:10px' }, `${old} older ${old === 1 ? 'backup' : 'backups'} will be deleted at the next daily run.`) : null,
    kv([['Last backup', list[0] ? `${fmt(list[0].date)}${list[0].time ? ' at ' + list[0].time : ''} (${label(list[0])})` : 'None yet'], ['Backups kept', String(list.length)]]),
    h('div', { class: 'btn-row' }, btn('Back up now', async (e) => { e.currentTarget.disabled = true; try { await engine.backupNow('manual'); toast('Backup created.'); } catch (err) { toast(err.message); } renderBackups(); }, 'archive')),
    list.length ? h('div', { class: 'tablewrap' }, h('table', {}, h('caption', { class: 'vh' }, 'Backups, newest first'),
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Date'), h('th', { scope: 'col' }, 'Time'), h('th', { scope: 'col' }, 'Type'), h('th', { scope: 'col' }, 'Size'), h('th', { scope: 'col' }, h('span', { class: 'vh' }, 'Actions')))),
      h('tbody', {}, shown.map(b => h('tr', {}, h('td', {}, fmt(b.date)), h('td', { class: 'num' }, b.time || '\u2014'), h('td', {}, label(b)), h('td', { class: 'num' }, `${(b.size / 1024).toFixed(1)} KB`),
        h('td', {}, h('button', { type: 'button', class: 'btn small', 'aria-label': `Restore backup from ${fmt(b.date)} ${b.time || ''}`, onClick: () => restoreBackup(b) }, icon('restore', 14), 'Restore'))))))) : null,
    list.length > 7 ? h('div', { class: 'btn-row' }, btn(showAll ? 'Show fewer' : `Show all ${list.length}`, () => { c.dataset.all = showAll ? '0' : '1'; renderBackups(); })) : null));
}
async function withPassphrase(title, fn) {
  try { return await fn(null); }
  catch (e) {
    if (!(e instanceof NeedPassphrase)) throw e;
    return new Promise((resolve, reject) => {
      const err = h('p', { class: 'err', 'aria-live': 'polite' });
      openModal({ title, body: [h('p', {}, e.message + ' Enter the passphrase that was in use when it was saved.'), h('div', { class: 'field' }, h('label', { for: 'bp' }, 'Passphrase'), h('input', { type: 'password', id: 'bp', autocomplete: 'off' })), err],
        actions: [{ label: 'Cancel', onClick: () => reject(new Error('cancelled')) }, { label: 'Open', kind: 'primary', onClick: () => {
          const p = document.getElementById('bp').value;
          err.textContent = 'Opening\u2026';
          fn(p).then(v => { closeModal(); resolve(v); }).catch(x => { err.textContent = x.message; });
          return true;
        } }] });
    });
  }
}
async function restoreBackup(b) {
  let doc;
  try { doc = await withPassphrase('Open backup', p => engine.readBackup(b.path, p)); } catch (e) { if (e.message !== 'cancelled') toast(e.message); return; }
  const tasks = doc.tasks.filter(t => !t.deletedAt);
  previewIncoming(`Restore the backup from ${fmt(b.date)}?`, `It holds ${tasks.length} tasks (${tasks.filter(t => t.status === 'open').length} open).`,
    { tasks, projects: listNames(doc, 'projects'), categories: listNames(doc, 'categories') }, 'prerestore');
}
function previewIncoming(title, summary, incoming, backupKind) {
  openModal({ title, body: [h('p', {}, summary),
    h('p', { class: 'hint' }, 'Merge keeps your current tasks and brings back anything from the file that is missing or newer. Replace all makes your tasks exactly match it. Either way, a backup of your current tasks is made first.')],
  actions: [{ label: 'Cancel' },
    { label: 'Merge', kind: 'primary', onClick: () => { applyIncoming(incoming, 'merge', backupKind); } },
    { label: 'Replace all', kind: 'danger', onClick: () => { applyIncoming(incoming, 'replace', backupKind); } }] });
}
async function applyIncoming(incoming, mode, backupKind) {
  try { await engine.backupNow(backupKind); } catch (e) { toast('Couldn\u2019t make a safety backup first, so nothing was changed: ' + e.message); return; }
  const r = engine.applyIncoming(incoming, mode);
  rerender(); if (S.view.type === 'settings') renderMain();
  toast(mode === 'replace' ? `Done: your tasks now match the file (${r.removed} removed).` : `Done: ${r.added} added, ${r.updated} brought back or updated.`);
  engine.flush();
}

/* ---------- History ---------- */
async function renderHistory() {
  const c = refs.historyCard; if (!c) return;
  const doc = D(), now = Date.now();
  const days = Math.floor((now - (doc.meta.compactedAt || now)) / 86400000);
  const next = Math.max((doc.meta.compactedAt || now) + 30 * 86400000, engine.prefs.remindAfter || 0);
  const sizes = h('div', {}, loading());
  const prot = doc.meta.protection || {};
  c.textContent = '';
  add(c, card('History', 'Every save keeps a full encrypted copy in each repository\u2019s history, so they grow over time. Compacting keeps all your tasks (open and archived), projects, categories, settings and backups, and removes only the record of earlier versions.',
    prot.used && prot.pending ? h('div', { class: 'warnbox', style: 'margin-bottom:10px' },
      h('strong', {}, 'Force pushes may still be allowed on your data repository. '), 'Turn \u201CBlock force pushes\u201D back on so a stolen token can\u2019t erase your history. ',
      h('button', { type: 'button', class: 'btn small', style: 'margin-left:6px', onClick: confirmProtectionBack }, 'Check and confirm')) : null,
    kv([['Last compacted', `${fmt(toISO(new Date(doc.meta.compactedAt)))} (${days === 0 ? 'today' : days + ' days ago'})`],
      ['Next reminder', engine.compactDue() ? 'Due now' : fmt(toISO(new Date(next)))],
      ['Restore points afterwards', 'Daily backups within your retention period, plus any exports you\u2019ve downloaded'],
      ['Force-push protection', prot.used ? 'On: history can\u2019t be erased with a stolen token' : 'Not set up (on a private repository this needs a paid GitHub plan; see the README)']]),
    sizes, h('div', { class: 'btn-row' }, btn('Compact history\u2026', () => compactStep(1), 'archive'), btn('Check protection', checkProtection, 'lock'))));
  try {
    const r = await engine.repoSizes();
    sizes.textContent = '';
    add(sizes, kv([['Data repository size', `${(r.dataKB / 1024).toFixed(1)} MB`], r.inboxKB != null ? ['Inbox repository size', `${(r.inboxKB / 1024).toFixed(2)} MB`] : null]),
      h('p', { class: 'hint' }, 'GitHub updates these sizes with a delay, sometimes of several hours.'));
  } catch (e) { sizes.textContent = ''; add(sizes, failBox(e)); }
}
async function checkProtection() {
  let blocked = null;
  try { blocked = await engine.forcePushBlocked(); } catch (e) { toast(e.message); return; }
  if (blocked === true) { await engine.setProtectionUsed(true); toast('GitHub confirms force pushes are blocked on your data repository.'); }
  else if (blocked === false) { await engine.setProtectionUsed(false); toast('GitHub reports no force-push protection on your data repository.'); }
  else { confirmBox('Force-push protection', 'GitHub didn\u2019t say whether force pushes are blocked. Does your data repository have a ruleset that blocks them?', 'Yes, it does', async () => { await engine.setProtectionUsed(true); if (S.view.type === 'settings') renderMain(); }); return; }
  if (S.view.type === 'settings') renderMain();
}
async function confirmProtectionBack() {
  let blocked = null;
  try { blocked = await engine.forcePushBlocked(); } catch (e) { toast(e.message); return; }
  if (blocked === true) { await engine.confirmProtection(); toast('Confirmed: GitHub is blocking force pushes again.'); if (S.view.type === 'settings') renderMain(); return; }
  if (blocked === false) { infoBox('Still unprotected', 'GitHub reports that force pushes are still allowed on your data repository. Turn \u201CBlock force pushes\u201D back on in the repository\u2019s ruleset, then check again.'); return; }
  confirmBox('Confirm protection', 'GitHub didn\u2019t say whether force pushes are blocked (the token may not be allowed to read the rules). Have you turned \u201CBlock force pushes\u201D back on?', 'Yes, it\u2019s back on',
    async () => { await engine.confirmProtection(); if (S.view.type === 'settings') renderMain(); toast('Thanks. Protection confirmed.'); });
}
function compactReminder() {
  if (S.mode !== 'full' || isModalOpen() || !engine.compactDue()) return;
  const days = Math.floor((Date.now() - D().meta.compactedAt) / 86400000);
  openModal({ title: 'Monthly history check',
    body: [h('p', {}, `It\u2019s been ${days} days since you last compacted the history.`),
      h('p', { class: 'hint' }, 'You\u2019ll check your tasks first, and nothing changes until you confirm each step. Compacting never removes tasks, archived tasks or backups.')],
    actions: [
      { label: 'Skip this month', onClick: () => { engine.savePrefs({ remindAfter: Date.now() + 30 * 86400000 }); toast('Skipped. I\u2019ll remind you in 30 days.'); } },
      { label: 'Remind me in a week', onClick: () => { engine.savePrefs({ remindAfter: Date.now() + 7 * 86400000 }); toast('I\u2019ll remind you in a week.'); } },
      { label: 'Review and compact', kind: 'primary', onClick: () => { compactStep(1); return true; } }] });
}
function rulesUrl() { const d = engine.config.data; return `https://github.com/${encodeURIComponent(d.owner)}/${encodeURIComponent(d.repo)}/settings/rules`; }
function compactStep(step, info) {
  const L = live(), err = h('p', { class: 'err', 'aria-live': 'polite' });
  const tick = (cid, label) => h('label', { class: 'inline', style: 'align-items:flex-start' }, h('input', { type: 'checkbox', id: cid, style: 'margin-top:3px' }), h('span', {}, label));
  const T = (n, t) => `Step ${n} of 5: ${t}`;
  const ghLink = label => h('a', { href: rulesUrl(), target: '_blank', rel: 'noopener noreferrer', class: 'btn' }, icon('link', 15), label);
  if (step === 1) {
    const open = L.filter(t => t.status === 'open'), arch = L.filter(t => t.status === 'completed');
    const per = (key, list) => list.map(n => [n, L.filter(t => t[key] === n).length]).filter(x => x[1]);
    const recent = L.slice().sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 5);
    openModal({ title: T(1, 'Check your data'),
      body: [h('p', {}, 'This is what will be kept. Check it looks right before going on.'),
        kv([['Open tasks', String(open.length)], ['Archived tasks', String(arch.length)], ['Projects', String(projects().length)], ['Categories', String(categories().length)]]),
        h('details', {}, h('summary', {}, 'Tasks per project and category'), h('div', { class: 'tablewrap' }, h('table', {}, h('tbody', {},
          per('project', projects()).map(([n, c]) => h('tr', {}, h('td', {}, `Project: ${n}`), h('td', { class: 'num' }, String(c)))),
          per('category', categories()).map(([n, c]) => h('tr', {}, h('td', {}, `Category: ${n}`), h('td', { class: 'num' }, String(c)))))))),
        h('details', {}, h('summary', {}, 'Most recently changed'), h('ul', {}, recent.map(t => h('li', {}, `${t.title} (${fmtDT(t.updatedAt)})`)))),
        tick('c1', 'I\u2019ve checked my tasks and they\u2019re accurate.'), err],
      actions: [
        { label: 'I\u2019ll check first', onClick: () => { setView({ type: 'smart', id: 'all' }); toast('When you\u2019re ready, go to Settings \u2192 History \u2192 Compact history.'); } },
        { label: 'Continue', kind: 'primary', onClick: () => { if (!document.getElementById('c1').checked) { err.textContent = 'Tick the box once you\u2019ve checked your tasks.'; return true; } compactStep(2); return true; } }] });
  } else if (step === 2) {
    const prot = D().meta.protection || {};
    if (!prot.used && !(info && info.msg)) {
      openModal({ title: T(2, 'Allow the rewrite'), body: [h('p', { role: 'status' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), ' Checking your repository\u2019s protection\u2026')], actions: [] });
      engine.forcePushBlocked().then(async b => {
        if (b === true) { await engine.setProtectionUsed(true); compactStep(2); }
        else compactStep(3, { noProtection: true });
      }).catch(e => { openModal({ title: 'Couldn\u2019t reach GitHub', body: [h('p', {}, e.message)], actions: [{ label: 'Close', kind: 'primary' }] }); });
      return;
    }
    openModal({ title: T(2, 'Allow the rewrite'),
      body: [h('p', {}, 'Your data repository is protected so that nobody, including someone with a stolen token, can erase its history. To compact it, switch that protection off for a few minutes.'),
        h('ol', { style: 'margin:0;padding-left:20px' }, h('li', {}, 'Open your data repository\u2019s rulesets on GitHub.'), h('li', {}, 'Edit the ruleset for the default branch, untick \u201CBlock force pushes\u201D and save.')),
        h('div', {}, ghLink('Open GitHub rulesets')), info && info.msg ? h('p', { class: 'warnbox' }, info.msg) : null, err],
      actions: [{ label: 'Cancel' }, { label: 'I\u2019ve switched it off', kind: 'primary', onClick: () => {
        err.textContent = 'Checking with GitHub\u2026';
        engine.forcePushBlocked().then(b => {
          if (b === true) { err.textContent = 'GitHub still blocks force pushes on this repository. Switch it off, save, then try again.'; return; }
          compactStep(3);
        }).catch(e => { err.textContent = e.message; });
        return true;
      } }] });
  } else if (step === 3) {
    const status = h('p', { role: 'status' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), ' Making a backup in your data repository\u2026');
    const cont = { label: 'Compact now', kind: 'danger', onClick: () => { compactStep(4); return true; } };
    openModal({ title: T(3, 'Safety copy'), body: [info && info.noProtection ? h('p', { class: 'hint' }, 'Your data repository has no force-push protection, so there\u2019s nothing to switch off. (On a private repository it needs a paid GitHub plan; see the README.)') : null,
      status, h('p', {}, 'For extra safety, also download an encrypted copy to keep on this computer.'),
      h('div', {}, btn('Download encrypted backup', async () => { download(`zuhanden-backup-${todayISO()}.enc.json`, await engine.exportEncrypted(), 'application/json'); toast('Downloaded.'); }, 'download'))],
      actions: [{ label: 'Cancel' }, cont] });
    const go = document.querySelector('.modal-actions .danger'); if (go) go.disabled = true;
    engine.backupNow('precompact').then(() => { status.textContent = '\u2713 A fresh backup has been saved in your data repository.'; if (go) go.disabled = false; })
      .catch(e => { status.textContent = 'The safety backup failed, so compaction can\u2019t go ahead: ' + e.message; });
  } else if (step === 4) {
    const status = h('p', { role: 'status' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), ' Compacting and then checking everything reads back the same\u2026');
    openModal({ title: T(4, 'Compacting'), body: [status, h('p', { class: 'hint' }, 'Keep this window open. This usually takes under a minute.')], actions: [] });
    engine.compact().then(r => compactStep(5, r)).catch(e => {
      if (e.kind === 'protected') return compactStep(2, { msg: 'GitHub refused because force pushes are still blocked. Nothing was changed.' });
      let msg = e.message;
      if (e.kind === 'workflow') msg = 'GitHub refused because the repository contains the backup workflow file and the token isn\u2019t allowed to touch workflows. Nothing was changed. Use the manual steps in the README (\u201CCompacting by hand\u201D), which use your own GitHub login.';
      openModal({ title: 'Compaction didn\u2019t happen', body: [h('p', {}, msg), h('p', { class: 'hint' }, 'Your tasks and history are unchanged. Remember to turn \u201CBlock force pushes\u201D back on.')], actions: [{ label: 'Close', kind: 'primary' }] });
    });
  } else if (step === 5) {
    const used = (D().meta.protection || {}).used;
    if (!used) {
      openModal({ title: T(5, 'Finished'), body: [h('p', {}, info.verified ? '\u2713 Done. Every task, archived task, project, category, setting and backup was read back and matches.' : 'Compaction finished, but the check found a difference. Your daily and pre-compaction backups are untouched; restore from one in Settings \u2192 Backups if anything looks wrong.'),
        info.inboxError ? h('p', { class: 'warnbox' }, 'The inbox repository couldn\u2019t be compacted: ' + info.inboxError.message) : null],
        actions: [{ label: 'Done', kind: 'primary', onClick: () => { if (S.view.type === 'settings') renderMain(); } }] });
      return;
    }
    openModal({ title: T(5, 'Turn protection back on'),
      body: [h('p', {}, info.verified ? '\u2713 Done. Every task, archived task, project, category, setting and backup was read back and matches.' : 'Compaction finished, but the check found a difference. Your daily and pre-compaction backups are untouched; restore from one in Settings \u2192 Backups if anything looks wrong.'),
        info.inboxError ? h('p', { class: 'warnbox' }, 'The inbox repository couldn\u2019t be compacted: ' + info.inboxError.message) : null,
        h('p', { class: 'warnbox' }, 'Now turn \u201CBlock force pushes\u201D back on in your data repository\u2019s ruleset.'), h('div', {}, ghLink('Open GitHub rulesets'))],
      actions: [
        { label: 'I\u2019ll do it later', onClick: () => { if (S.view.type === 'settings') renderMain(); toast('Settings will remind you until protection is back on.'); } },
        { label: 'I\u2019ve turned it back on', kind: 'primary', onClick: () => { confirmProtectionBack(); } }] });
  }
}

/* ---------- Devices, tokens, passphrase ---------- */
function addDevice() {
  const r = (val, label, desc, checked) => h('label', { class: 'inline', style: 'align-items:flex-start' }, h('input', { type: 'radio', name: 'lvl', value: val, checked, style: 'margin-top:3px' }), h('span', {}, h('strong', {}, label), h('br'), h('span', { class: 'hint' }, desc)));
  openModal({ title: 'Add a device',
    body: [h('div', { role: 'radiogroup', 'aria-label': 'Access level', class: 'stack' },
      r('quick', 'Quick add only', 'Can add tasks but never read them. Safest for a phone or a work computer.', true),
      r('full', 'Full access', 'Can add tasks and, after you enter your passphrase, open the full app.', false))],
    actions: [{ label: 'Cancel' }, { label: 'Show setup code', kind: 'primary', onClick: () => {
      const lvl = document.querySelector('input[name=lvl]:checked').value;
      const link = engine.setupLink(lvl, location.href);
      const linkIn = h('input', { type: 'text', id: 'setup-link', readonly: true, value: link });
      openModal({ title: lvl === 'full' ? 'Set up a full-access device' : 'Set up a quick-add device',
        body: [h('p', {}, 'On the new device, scan this code with the camera, or open the setup link there. The app will open and finish setting up.'),
          h('div', { class: 'qrbox' }, qrSvg(link, 'Setup code for a new device')),
          h('div', { class: 'field' }, h('label', { for: 'setup-link' }, 'Setup link'), linkIn),
          h('p', { class: 'warnbox' }, `This code contains ${lvl === 'full' ? 'both access tokens' : 'the inbox token'}. Don\u2019t screenshot it, send it by email or message, or leave it on screen. Your passphrase is never included${lvl === 'full' ? '; you\u2019ll type it on the new device' : ''}.`)],
        actions: [{ label: 'Copy link', onClick: () => { navigator.clipboard.writeText(link).then(() => toast('Copied. Paste it only on the new device, then clear your clipboard.'), () => { linkIn.select(); toast('Select the link and copy it.'); }); return true; } },
          { label: 'Done', kind: 'primary' }] });
      return true;
    } }] });
}
function updateToken() {
  const err = h('p', { class: 'err', 'aria-live': 'polite' });
  const which = engine.config.access === 'full' ? ['data', 'inbox'] : ['inbox'];
  openModal({ title: 'Update a token',
    body: [h('p', {}, 'Paste a new fine-grained token from GitHub (Settings \u2192 Developer settings \u2192 Personal access tokens). It needs Contents: read and write on that repository only.'),
      h('div', { class: 'field' }, h('label', { for: 'tk-which' }, 'Repository'), h('select', { id: 'tk-which' }, which.map(w => h('option', { value: w }, `${w === 'data' ? 'Data' : 'Inbox'}: ${repoLabel(engine.config[w])}`)))),
      h('div', { class: 'field' }, h('label', { for: 'tk-new' }, 'New token'), h('input', { type: 'password', id: 'tk-new', autocomplete: 'off' })), err],
    actions: [{ label: 'Cancel' }, { label: 'Save token', kind: 'primary', onClick: () => {
      const w = document.getElementById('tk-which').value, tok = document.getElementById('tk-new').value.trim();
      if (!tok) { err.textContent = 'Paste the new token.'; return true; }
      const cfg = Object.assign({}, engine.config[w], { token: tok });
      err.textContent = 'Checking with GitHub\u2026';
      engine.storageFactory(cfg).repoInfo(true).then(async () => {
        engine.config[w] = cfg; await engine.saveConfig(); closeModal(); toast('Token updated.'); engine.flush();
      }).catch(e => { err.textContent = e.message; });
      return true;
    } }] });
}
function changePassphrase() {
  const err = h('p', { class: 'err', 'aria-live': 'polite' });
  const f = (fid, label, ac) => h('div', { class: 'field' }, h('label', { for: fid }, label), h('input', { type: 'password', id: fid, autocomplete: ac }));
  openModal({ title: 'Change passphrase',
    body: [f('pp-cur', 'Current passphrase', 'current-password'), f('pp-new', 'New passphrase', 'new-password'), f('pp-conf', 'New passphrase again', 'new-password'),
      h('p', { class: 'hint' }, 'Use at least 4 random words or 14 characters, and store it in your password manager. Existing backups keep the old passphrase, so keep a record of that too until they expire. Your other devices will ask for the new passphrase.'), err],
    actions: [{ label: 'Cancel' }, { label: 'Change passphrase', kind: 'primary', onClick: () => {
      const cur = document.getElementById('pp-cur').value, a = document.getElementById('pp-new').value, b = document.getElementById('pp-conf').value;
      if (!cur) { err.textContent = 'Enter your current passphrase.'; return true; }
      if (a.length < 14) { err.textContent = 'The new passphrase needs at least 14 characters.'; return true; }
      if (a !== b) { err.textContent = 'The two new passphrases don\u2019t match.'; return true; }
      err.textContent = 'Changing\u2026 (this takes a few seconds)';
      engine.changePassphrase(cur, a).then(() => { closeModal(); toast('Passphrase changed.'); }).catch(e => { err.textContent = e.message; });
      return true;
    } }] });
}
function confirmForget() {
  confirmBox('Forget this device?', 'This removes the access tokens, the cached tasks and any remembered key from this browser. Your tasks stay safe on GitHub. Any changes not yet uploaded, and any quick adds waiting to send, are lost. You\u2019ll need a setup code (or your tokens and passphrase) to set this device up again.',
    'Forget this device', async () => { if (engine.doc) await engine.lock(); await engine.forget(); location.reload(); }, true);
}
function renameItem(kind, key, name) {
  const err = h('p', { class: 'err', 'aria-live': 'polite' });
  openModal({ title: `Rename \u201C${name}\u201D`, body: [h('div', { class: 'field' }, h('label', { for: 'rn' }, 'New name'), h('input', { type: 'text', id: 'rn', value: name, maxlength: '100' })), err],
    actions: [{ label: 'Cancel' }, { label: 'Rename', kind: 'primary', onClick: () => {
      const v = document.getElementById('rn').value.trim().replace(/\s+/g, ' ');
      if (!v) { err.textContent = 'Enter a name.'; return true; }
      if (v === name) return;
      const existing = listNames(D(), kind).find(x => x.toLowerCase() === v.toLowerCase() && x !== name);
      engine.change(d => {
        removeListName(d, kind, name);
        const target = canon(d, kind, existing || v);
        for (const t of d.tasks) if (!t.deletedAt && t[key] === name) { t[key] = target; t.updatedAt = Date.now(); }
        if (S.view.type === key && S.view.id === name) S.view.id = target;
      });
      renderSidebar(); renderMain(); toast(existing ? `Merged into \u201C${existing}\u201D.` : 'Renamed.');
    } }] });
}
function deleteItem(kind, key, name) {
  const n = live().filter(t => t[key] === name).length;
  const sel = h('select', { id: 'mv' }, [['', key === 'project' ? 'No project' : 'No category'], ...listNames(D(), kind).filter(x => x !== name).map(x => [x, x])].map(([v, l]) => h('option', { value: v }, l)));
  openModal({ title: `Delete \u201C${name}\u201D?`,
    body: n ? [h('p', {}, `${n} ${n === 1 ? 'task uses' : 'tasks use'} it. Where should ${n === 1 ? 'it' : 'they'} go?`), h('div', { class: 'field' }, h('label', { for: 'mv' }, 'Move tasks to'), sel)] : [h('p', {}, 'No tasks use it.')],
    actions: [{ label: 'Cancel' }, { label: 'Delete', kind: 'danger', onClick: () => {
      const to = n ? (document.getElementById('mv').value || null) : null;
      engine.change(d => { removeListName(d, kind, name); for (const t of d.tasks) if (!t.deletedAt && t[key] === name) { t[key] = to; t.updatedAt = Date.now(); } });
      if (S.view.type === key && S.view.id === name) S.view = { type: 'smart', id: 'all' };
      renderSidebar(); renderMain(); toast('Deleted.');
    } }] });
}
function importFile(file) {
  if (file.size > 20 * 1024 * 1024) { toast('That file is too large to be a task export.'); return; }
  const rd = new FileReader();
  rd.onload = async () => {
    let inc;
    try { inc = await withPassphrase('Open encrypted file', p => engine.readImport(rd.result, p)); } catch (e) { if (e.message !== 'cancelled') toast(e.message); return; }
    const tasks = inc.tasks.filter(t => t && !t.deletedAt);
    const ids = new Set(D().tasks.map(t => t.id));
    const fresh = tasks.filter(t => !ids.has(t.id)).length;
    previewIncoming('Import tasks', `This ${inc.encrypted ? 'encrypted file' : 'file'}${inc.exportedAt ? `, exported ${fmtDT(Date.parse(inc.exportedAt))},` : ''} holds ${tasks.length} tasks (${tasks.filter(t => t.status === 'open').length} open). ${fresh} of them are not in your current list.`, inc, 'prerestore');
  };
  rd.readAsText(file);
}

/* ================= Modal, toast, help ================= */
let modalPrevFocus = null;
function openModal({ title, body, actions }) {
  closeModal(true);
  modalPrevFocus = document.activeElement;
  const box = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'modal-title' },
    h('h2', { id: 'modal-title' }, title), h('div', { class: 'modal-body' }, body),
    h('div', { class: 'modal-actions' }, actions.map(a => h('button', { type: 'button', class: 'btn ' + (a.kind || ''), onClick: () => { const keep = a.onClick && a.onClick(); if (keep !== true) closeModal(); } }, a.label))));
  const ov = h('div', { class: 'overlay', onMousedown: (e) => { if (e.target === ov && actions.length) closeModal(); } }, box);
  ov.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && actions.length) { e.preventDefault(); closeModal(); return; }
    if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); const p = box.querySelector('.modal-actions .primary, .modal-actions .danger'); if (p && !p.disabled) p.click(); return; }
    if (e.key !== 'Tab') return;
    const f = [...box.querySelectorAll('button,input,select,textarea,a[href],summary')].filter(x => !x.disabled);
    if (!f.length) return;
    if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
    else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
  });
  refs.modalRoot.appendChild(ov);
  const first = box.querySelector('input:not([readonly]),select,textarea') || box.querySelector('.modal-actions button');
  if (first) first.focus(); else { box.setAttribute('tabindex', '-1'); box.focus(); }
}
function closeModal(silent) {
  if (!refs.modalRoot || !refs.modalRoot.firstChild) return;
  refs.modalRoot.textContent = '';
  if (!silent && modalPrevFocus && document.contains(modalPrevFocus)) modalPrevFocus.focus();
}
const isModalOpen = () => !!(refs.modalRoot && refs.modalRoot.firstChild);
function confirmBox(title, text, okLabel, onOk, danger) { openModal({ title, body: [h('p', {}, text)], actions: [{ label: 'Cancel' }, { label: okLabel, kind: danger ? 'danger' : 'primary', onClick: onOk }] }); }
function infoBox(title, text) { openModal({ title, body: [h('p', {}, text)], actions: [{ label: 'OK', kind: 'primary' }] }); }
function toast(msg, undo) {
  if (!refs.toasts) return;
  clearTimeout(toastTimer); refs.toasts.textContent = '';
  add(refs.toasts, h('div', { class: 'toast' }, h('span', {}, msg), undo ? h('button', { type: 'button', class: 'btn small', onClick: () => { refs.toasts.textContent = ''; undo(); } }, 'Undo') : null));
  toastTimer = setTimeout(() => { if (refs.toasts) refs.toasts.textContent = ''; }, undo ? 8000 : 5000);
}
function showHelp() {
  const k = (keys, desc) => [h('span', {}, keys.map(x => h('kbd', {}, x))), h('span', {}, desc)];
  openModal({ title: 'Shortcuts',
    body: [h('div', { class: 'keys' }, k(['n'], 'New task'), k(['/'], 'Search'), k(['j'], 'Next task'), k(['k'], 'Previous task'), k(['x'], 'Complete or reopen the open task'),
      k(['e'], 'Edit the open task\u2019s title'), k(['Esc'], 'Close panel or dialog'), k(['?'], 'Show this list')),
      h('h3', { style: 'font-size:15px;margin:10px 0 0' }, 'Quick add'),
      h('div', { class: 'keys' }, k(['#'], 'Category, e.g. #Editorial'), k(['+'], 'Project, e.g. +Book_manuscript'), k(['!'], 'Priority: !low !med !high !urgent'), k(['^'], 'Due: ^today ^tom ^fri ^nextweek ^+3d ^+2w ^24-12'))],
    actions: [{ label: 'Close', kind: 'primary' }] });
}

/* ================= Quick-add view ================= */
function quickStatus() {
  if (!navigator.onLine) return { cls: 'warn', text: `Offline${engine.queueCount ? ` \u00B7 ${engine.queueCount} waiting to send` : ''}` };
  if (engine.queueCount) return { cls: 'warn', text: `${engine.queueCount} waiting to send` };
  if (engine.isUnlocked) return { cls: '', text: `Unlocked \u00B7 ${statusText().long.toLowerCase()}` };
  return { cls: 'locked', text: engine.access === 'full' ? 'Locked \u00B7 adding still works' : 'Quick add only' };
}
function renderQuickStatus() {
  if (!refs.qstatus) return;
  const st = quickStatus();
  refs.qstatus.className = 'pill-status ' + st.cls; refs.qstatus.textContent = '';
  add(refs.qstatus, !navigator.onLine ? icon('offline', 14) : h('span', { class: 'dot', 'aria-hidden': 'true' }), st.text);
  refreshSession();
}
async function refreshSession() {
  if (!refs.session) return;
  const waiting = new Set(await engine.queuedIds());
  let changed = false;
  for (const s of S.session) if (s.status === 'waiting' && !waiting.has(s.id)) { s.status = 'sent'; changed = true; }
  if (changed) drawSession();
}
function drawSession() {
  const c = refs.session; if (!c) return; c.textContent = '';
  if (!S.session.length) return;
  add(c, h('h2', {}, 'Added this session'), h('ul', { class: 'sessionlist' }, S.session.map(s => {
    const p = s.p, bits = [];
    if (p.priority) bits.push(PRIORITIES[p.priority]); if (p.due) bits.push(`Due ${fmt(p.due)}`); if (p.project) bits.push(p.project); if (p.category) bits.push(p.category);
    const st = { sent: 'Sent, encrypted', waiting: 'Waiting to send', added: 'Added to your list' }[s.status];
    return h('li', {}, h('div', {}, h('div', { style: 'font-weight:500' }, p.title), bits.length ? h('div', { class: 'meta' }, bits.join(' \u00B7 ')) : null), h('span', { class: 'status ' + s.status }, st));
  })));
}
function renderQuick() {
  S.mode = 'quick'; S.menuOpen = false; clearRefs(); root.textContent = '';
  const full = engine.access === 'full';
  refs.qstatus = h('span', { class: 'pill-status' });
  refs.session = h('div');
  const qa = makeQuickForm({ id: 'qv-input', big: true, known: engine.isUnlocked, onAdd: async (p) => {
    const r = await engine.quickAdd(p);
    S.session.unshift({ p, id: r.id || (r.task && r.task.id), status: r.mode === 'direct' ? 'added' : r.mode === 'sent' ? 'sent' : 'waiting' });
    drawSession(); renderQuickStatus();
    toast(r.mode === 'direct' ? 'Added to your list.' : r.mode === 'sent' ? 'Sent, encrypted.' : 'Saved on this device, encrypted. It will send when you\u2019re back online.');
  } });
  const hint = engine.isUnlocked ? 'This device is unlocked, so new tasks go straight into your list.'
    : 'Tasks are encrypted on this device and collected into your list the next time the full app is opened. This view can\u2019t show your existing tasks.';
  refs.openBtn = full ? h('button', { type: 'button', class: 'btn expand-btn', id: 'qv-expand', onClick: openFull }, icon('expand', 16), 'Open full app') : null;
  root.appendChild(h('div', { class: 'quickview' },
    refs.updateBar = h('div', { class: 'update-bar', hidden: true }),
    h('header', { class: 'topbar' }, h('span', { class: 'brand' }, icon('check', 20), 'Zuhanden'), refs.qstatus,
      !full ? h('button', { type: 'button', class: 'btn ghost icon-btn', 'aria-label': 'Device settings', title: 'Device settings', onClick: quickDeviceSettings }, icon('gear', 18)) : null),
    h('main', { class: 'qv-body' }, h('h1', {}, 'Add a task'), qa.form, qa.prev, h('p', { class: 'hint' }, hint), refs.session,
      full ? refs.openBtn : h('p', { class: 'hint' }, 'This device is set up for quick add only. It can add tasks but can\u2019t show them.')),
    baseLayer()));
  showUpdateBarIfNeeded();
  drawSession(); renderQuickStatus();
  qa.input.focus();
  engine.flushQueue();
}
function quickDeviceSettings() {
  openModal({ title: 'This device', body: [kv([['Access', 'Quick add only'], ['Inbox repository', h('code', {}, repoLabel(engine.config.inbox))], ['Waiting to send', String(engine.queueCount)], ['App version', APP_VERSION]]),
    h('p', { class: 'hint' }, 'To give this device full access, open a setup link for a full-access device on it. That replaces this setup.')],
  actions: [{ label: 'Close' }, { label: 'Forget this device', kind: 'danger', onClick: () => { confirmForget(); return true; } }] });
}
async function openFull() {
  if (engine.isUnlocked) { renderShell(); focusMain(); return; }
  if (await engine.canUnlockWithoutPassphrase()) {
    refs.openBtn.disabled = true; refs.openBtn.textContent = ''; add(refs.openBtn, h('span', { class: 'spinner', 'aria-hidden': 'true' }), ' Unlocking\u2026');
    try { afterUnlock(await engine.unlock(null)); } catch (e) { renderLock(e); }
    return;
  }
  renderLock();
}
function focusMain() { const t = refs.main && refs.main.querySelector('h1'); if (t) { t.setAttribute('tabindex', '-1'); t.focus(); } }
function afterUnlock(r) {
  lastActivity = Date.now();
  renderShell(); focusMain();
  if (r && r.collected) S.shownResultAt = engine.lastResult && engine.lastResult.at;
  toast(r && r.error ? `Unlocked, but syncing failed: ${r.error.message}` : r && r.offline ? 'Unlocked. You\u2019re offline, so these are the tasks saved on this device.' :
    r && r.collected ? `Unlocked and synced. ${r.collected} ${r.collected === 1 ? 'task' : 'tasks'} collected from quick add.` : 'Unlocked and synced.');
  setTimeout(() => {
    if (engine.compactDue()) compactReminder();
    if (navigator.onLine) engine.ensureRecentBackup().then(made => { if (made) toast('No backup had been made for over 36 hours, so the app made one now. Check the daily backup workflow is running (README, \u201CBackups\u201D).'); }).catch(() => {});
  }, 1200);
}
async function lockApp() {
  closeModal(true);
  const btns = root.querySelectorAll('button'); btns.forEach(b => { b.disabled = true; });
  const { unsent } = await engine.lock();
  S.selectedId = null;
  renderQuick();
  if (unsent) toast('Some changes couldn\u2019t upload. They\u2019re saved on this device and will upload next time you open the full app here.');
}

/* ================= Lock screen ================= */
function renderLock(initialError) {
  S.mode = 'lock'; clearRefs(); root.textContent = '';
  const err = h('p', { class: 'err', 'aria-live': 'polite' });
  const status = h('p', { class: 'hint', role: 'status' });
  const oldBox = h('div', { hidden: true }, h('div', { class: 'field' }, h('label', { for: 'lk-old' }, 'Previous passphrase'), h('input', { type: 'password', id: 'lk-old', autocomplete: 'off' })),
    h('label', { class: 'inline', style: 'font-size:14px;margin-top:6px' }, h('input', { type: 'checkbox', id: 'lk-discard' }), 'I don\u2019t have it: discard those changes'));
  const submit = h('button', { type: 'submit', class: 'btn primary' }, 'Unlock');
  const showErr = (e) => {
    submit.disabled = false; status.textContent = '';
    if (e instanceof NeedPassphrase && e.reason === 'old-cache') { oldBox.hidden = false; err.textContent = e.message + ' Enter your previous passphrase to keep them.'; document.getElementById('lk-old').focus(); return; }
    err.textContent = (e && e.message) || 'Couldn\u2019t unlock.';
  };
  const form = h('form', { novalidate: true, onSubmit: async (e) => {
    e.preventDefault(); err.textContent = '';
    const pass = document.getElementById('lk-pass').value;
    if (!pass) { err.textContent = 'Enter your passphrase.'; return; }
    const opts = oldBox.hidden ? {} : { oldPassphrase: document.getElementById('lk-old').value || undefined, discardOld: document.getElementById('lk-discard').checked };
    if (!oldBox.hidden && !opts.oldPassphrase && !opts.discardOld) { err.textContent = 'Enter your previous passphrase, or tick the box to discard those changes.'; return; }
    await engine.savePrefs({ remember: document.getElementById('lk-rem').checked });
    submit.disabled = true; status.textContent = 'Unlocking and syncing with GitHub\u2026';
    try { afterUnlock(await engine.unlock(pass, opts)); } catch (x) { showErr(x); }
  } },
    h('div', { class: 'field' }, h('label', { for: 'lk-pass' }, 'Passphrase'), h('input', { type: 'password', id: 'lk-pass', autocomplete: 'current-password' })),
    oldBox,
    h('label', { class: 'inline', style: 'font-size:14px' }, h('input', { type: 'checkbox', id: 'lk-rem', checked: engine.prefs.remember }), 'Remember on this device'),
    err, submit, status);
  root.appendChild(h('div', { class: 'lock' }, h('div', { class: 'lock-card' },
    h('h1', {}, icon('lock', 20), 'Zuhanden'), h('p', { class: 'hint' }, 'Enter your passphrase to open your tasks.'), form,
    h('div', { class: 'btn-row' }, h('button', { type: 'button', class: 'btn ghost small', onClick: renderQuick }, icon('back', 14), 'Back to quick add'),
      h('button', { type: 'button', class: 'btn ghost small', onClick: confirmForget }, 'Forget this device'))), baseLayer()));
  document.getElementById('lk-pass').focus();
  if (initialError && !(initialError instanceof NeedPassphrase && initialError.reason === 'locked')) showErr(initialError);
}

/* ================= Setup ================= */
function setupFrame(title, intro, ...kids) {
  S.mode = 'setup'; clearRefs(); root.textContent = '';
  root.appendChild(h('div', { class: 'setup' }, h('div', { class: 'setup-card' }, h('h1', {}, icon('check', 22), title), intro ? h('p', { class: 'hint' }, intro) : null, kids), baseLayer()));
}
function renderSetup() {
  if (S.setupPayload) return renderSetupFromLink();
  setupFrame('Zuhanden', 'A private, encrypted task list. Your tasks are stored only in your own GitHub repositories, encrypted before they leave this device.',
    h('div', { class: 'choice' },
      h('button', { type: 'button', class: 'btn', onClick: renderSetupNew }, h('span', {}, h('strong', {}, 'Set up for the first time'), h('br'), h('span', { class: 'hint' }, 'Create your encrypted task data. You need two empty private repositories and a token for each (see the README).'))),
      h('button', { type: 'button', class: 'btn', onClick: renderSetupConnect }, h('span', {}, h('strong', {}, 'Connect this device'), h('br'), h('span', { class: 'hint' }, 'Use a setup link from a device that\u2019s already set up.')))));
}
function field(fid, label, attrs, hint) {
  return h('div', { class: 'field' }, h('label', { for: fid }, label), h('input', Object.assign({ id: fid, type: 'text', autocomplete: 'off', spellcheck: 'false' }, attrs || {})), hint ? h('p', { class: 'hint', style: 'margin-top:4px' }, hint) : null);
}
const val = fid => document.getElementById(fid).value.trim();
function renderSetupNew() {
  const err = h('p', { class: 'err', 'aria-live': 'polite' }), status = h('p', { class: 'hint', role: 'status' });
  const submit = h('button', { type: 'submit', class: 'btn primary' }, 'Create my encrypted task list');
  setupFrame('Set up for the first time', 'Follow the README first: it explains how to create the repositories and tokens. Everything you type here stays on this device.',
    h('form', { novalidate: true, onSubmit: async (e) => {
      e.preventDefault(); err.textContent = '';
      const owner = val('su-owner'), pass = document.getElementById('su-pass').value, pass2 = document.getElementById('su-pass2').value;
      const data = { owner, repo: val('su-drepo'), token: val('su-dtok') }, inbox = { owner, repo: val('su-irepo'), token: val('su-itok') };
      if (!owner || !data.repo || !data.token || !inbox.repo || !inbox.token) { err.textContent = 'Fill in every field.'; return; }
      if (data.repo === inbox.repo) { err.textContent = 'The data and inbox repositories must be different.'; return; }
      if (pass.length < 14) { err.textContent = 'Your passphrase needs at least 14 characters. Four or more random words works well.'; return; }
      if (pass !== pass2) { err.textContent = 'The two passphrases don\u2019t match.'; return; }
      if (!document.getElementById('su-ack').checked) { err.textContent = 'Please confirm you understand that a forgotten passphrase can\u2019t be recovered.'; return; }
      await engine.savePrefs({ remember: document.getElementById('su-rem').checked });
      submit.disabled = true; status.textContent = 'Checking the repositories and creating your encrypted data\u2026';
      try { await engine.createNew({ data, inbox, passphrase: pass }); renderShell(); focusMain(); toast('All set. Add your first task.'); }
      catch (x) { submit.disabled = false; status.textContent = ''; err.textContent = x.message; }
    } },
      field('su-owner', 'Your GitHub username'),
      h('fieldset', {}, h('legend', {}, 'Data repository'), field('su-drepo', 'Repository name', { value: 'zuhanden-data' }), field('su-dtok', 'Access token for it', { type: 'password' }, 'Fine-grained, this repository only, Contents: read and write.')),
      h('fieldset', {}, h('legend', {}, 'Inbox repository'), field('su-irepo', 'Repository name', { value: 'zuhanden-inbox' }), field('su-itok', 'Access token for it', { type: 'password' }, 'A separate token, this repository only, Contents: read and write.')),
      h('fieldset', {}, h('legend', {}, 'Passphrase'), field('su-pass', 'Passphrase', { type: 'password', autocomplete: 'new-password' }, 'At least 14 characters. Store it in your password manager.'), field('su-pass2', 'Passphrase again', { type: 'password', autocomplete: 'new-password' })),
      h('label', { class: 'inline', style: 'align-items:flex-start' }, h('input', { type: 'checkbox', id: 'su-ack', style: 'margin-top:3px' }), h('span', {}, 'I understand that if I forget my passphrase, nobody can recover my tasks.')),
      h('label', { class: 'inline' }, h('input', { type: 'checkbox', id: 'su-rem' }), 'Remember my passphrase on this device'),
      err, submit, status, h('button', { type: 'button', class: 'btn ghost small', onClick: renderSetup }, icon('back', 14), 'Back')));
  document.getElementById('su-owner').focus();
}
function renderSetupConnect() {
  const err = h('p', { class: 'err', 'aria-live': 'polite' });
  setupFrame('Connect this device', 'On a device that\u2019s already set up, go to Settings \u2192 Devices and quick add \u2192 Add a device. Scan the code with this device\u2019s camera, or paste the setup link here.',
    h('form', { novalidate: true, onSubmit: (e) => {
      e.preventDefault();
      const p = Engine.parseSetupLink(document.getElementById('sc-link').value);
      if (!p) { err.textContent = 'That doesn\u2019t look like a setup link from this app.'; return; }
      S.setupPayload = p; renderSetupFromLink();
    } }, h('div', { class: 'field' }, h('label', { for: 'sc-link' }, 'Setup link'), h('textarea', { id: 'sc-link', rows: '3', spellcheck: 'false' })), err,
      h('button', { type: 'submit', class: 'btn primary' }, 'Continue'),
      h('button', { type: 'button', class: 'btn', onClick: renderSetupManual }, 'Enter the details yourself (full access)'),
      h('button', { type: 'button', class: 'btn ghost small', onClick: renderSetup }, icon('back', 14), 'Back')));
  document.getElementById('sc-link').focus();
}
function renderSetupManual() {
  const err = h('p', { class: 'err', 'aria-live': 'polite' }), status = h('p', { class: 'hint', role: 'status' });
  const submit = h('button', { type: 'submit', class: 'btn primary' }, 'Connect and unlock');
  setupFrame('Connect this device: full access', 'Use the same repositories, tokens and passphrase as your other devices. You can copy the tokens from your password manager.',
    h('form', { novalidate: true, onSubmit: async (e) => {
      e.preventDefault(); err.textContent = '';
      const owner = val('sm-owner'), pass = document.getElementById('sm-pass').value;
      const data = { owner, repo: val('sm-drepo'), token: val('sm-dtok') }, inbox = { owner, repo: val('sm-irepo'), token: val('sm-itok') };
      if (!owner || !data.repo || !data.token || !inbox.repo || !inbox.token || !pass) { err.textContent = 'Fill in every field.'; return; }
      await engine.savePrefs({ remember: document.getElementById('sm-rem').checked });
      submit.disabled = true; status.textContent = 'Connecting and unlocking\u2026';
      try { const r = await engine.connectFull({ data, inbox, passphrase: pass }); afterUnlock(r); }
      catch (x) { submit.disabled = false; status.textContent = ''; err.textContent = x.message; }
    } },
      field('sm-owner', 'Your GitHub username'),
      h('fieldset', {}, h('legend', {}, 'Data repository'), field('sm-drepo', 'Repository name', { value: 'zuhanden-data' }), field('sm-dtok', 'Access token for it', { type: 'password' })),
      h('fieldset', {}, h('legend', {}, 'Inbox repository'), field('sm-irepo', 'Repository name', { value: 'zuhanden-inbox' }), field('sm-itok', 'Access token for it', { type: 'password' })),
      field('sm-pass', 'Passphrase', { type: 'password', autocomplete: 'current-password' }),
      h('label', { class: 'inline' }, h('input', { type: 'checkbox', id: 'sm-rem' }), 'Remember my passphrase on this device'),
      err, submit, status, h('button', { type: 'button', class: 'btn ghost small', onClick: renderSetupConnect }, icon('back', 14), 'Back')));
  document.getElementById('sm-owner').focus();
}
function renderSetupFromLink() {
  const p = S.setupPayload, err = h('p', { class: 'err', 'aria-live': 'polite' }), status = h('p', { class: 'hint', role: 'status' });
  const full = p.access === 'full';
  const submit = h('button', { type: 'submit', class: 'btn primary' }, full ? 'Connect and unlock' : 'Set up quick add');
  const cancel = () => { S.setupPayload = null; engine.isSetUp ? renderQuick() : renderSetup(); };
  setupFrame(full ? 'Set up this device: full access' : 'Set up this device: quick add only',
    full ? 'This device will be able to add tasks and, with your passphrase, open the full app.' : 'This device will be able to add tasks but never read them. It won\u2019t need your passphrase.',
    kv([full ? ['Data repository', h('code', {}, repoLabel(p.data))] : null, ['Inbox repository', h('code', {}, repoLabel(p.inbox))]]),
    engine.isSetUp ? h('p', { class: 'warnbox' }, 'This device is already set up. Continuing replaces its setup; anything not yet uploaded from it will be lost.') : null,
    h('form', { novalidate: true, onSubmit: async (e) => {
      e.preventDefault(); err.textContent = '';
      const pass = full ? document.getElementById('sl-pass').value : null;
      if (full && !pass) { err.textContent = 'Enter your passphrase.'; return; }
      submit.disabled = true; status.textContent = full ? 'Connecting and unlocking\u2026' : 'Checking the inbox repository\u2026';
      try {
        if (engine.isSetUp) { await engine.forget(); await engine.load(); }
        if (full) { await engine.savePrefs({ remember: document.getElementById('sl-rem').checked }); const r = await engine.connectFull({ data: p.data, inbox: p.inbox, passphrase: pass }); S.setupPayload = null; afterUnlock(r); }
        else { await engine.connectQuick({ inbox: p.inbox, quickKey: p.quickKey }); S.setupPayload = null; renderQuick(); toast('This device is ready for quick add.'); }
      } catch (x) { submit.disabled = false; status.textContent = ''; err.textContent = x.message; }
    } },
      full ? field('sl-pass', 'Passphrase', { type: 'password', autocomplete: 'current-password' }) : null,
      full ? h('label', { class: 'inline' }, h('input', { type: 'checkbox', id: 'sl-rem' }), 'Remember my passphrase on this device') : null,
      err, submit, status, h('button', { type: 'button', class: 'btn ghost small', onClick: cancel }, 'Cancel')));
  const f = document.getElementById('sl-pass') || submit; f.focus();
}

/* ================= Keyboard, idle lock, lifecycle ================= */
document.addEventListener('keydown', (e) => {
  lastActivity = Date.now();
  if (S.mode !== 'full' || e.ctrlKey || e.metaKey || e.altKey || isModalOpen()) return;
  const tag = e.target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target.isContentEditable) {
    if (e.key === 'Escape' && refs.detail && refs.detail.contains(e.target)) { e.preventDefault(); closeDetail(); }
    else if (e.key === 'Escape') e.target.blur();
    return;
  }
  if (e.key === 'Escape') { if (S.menuOpen) { toggleMenu(false); refs.menuBtn.focus(); return; } if (S.selectedId) { e.preventDefault(); closeDetail(); } return; }
  if (S.view.type === 'settings' && e.key !== '?') return;
  const t = byId(S.selectedId);
  switch (e.key) {
    case 'n': { const q = document.getElementById('quick'); if (q) { e.preventDefault(); q.focus(); } break; }
    case '/': { const s = document.getElementById('search'); if (s) { e.preventDefault(); s.focus(); } break; }
    case '?': e.preventDefault(); showHelp(); break;
    case 'x': if (t) { e.preventDefault(); t.status === 'open' ? completeTask(t.id) : reopenTask(t.id); } break;
    case 'e': if (t) { e.preventDefault(); select(t.id, true); } break;
    case 'j': case 'k': {
      const ids = visibleTasks().map(x => x.id); if (!ids.length) break;
      e.preventDefault();
      let i = ids.indexOf(S.selectedId);
      i = i < 0 ? 0 : Math.min(ids.length - 1, Math.max(0, i + (e.key === 'j' ? 1 : -1)));
      S.selectedId = ids[i]; renderList(); renderDetail();
      const row = refs.list.querySelector(`[data-id="${CSS.escape(ids[i])}"] .task-main`); if (row) { row.focus(); row.scrollIntoView({ block: 'nearest' }); }
      break;
    }
  }
});
['pointerdown', 'pointermove', 'wheel', 'touchstart', 'input'].forEach(ev => document.addEventListener(ev, () => { lastActivity = Date.now(); }, { passive: true }));
setInterval(() => {
  if (engine.isUnlocked && engine.prefs.autoLock && Date.now() - lastActivity > engine.prefs.autoLock * 60000) lockApp();
  if (S.mode === 'full') renderSyncPill();
}, 20000);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') engine.flush();
  else if (engine.isUnlocked) { engine.syncNow(); engine.flushQueue(); } else engine.flushQueue();
});
window.addEventListener('pagehide', () => { engine.flush(); });
window.addEventListener('online', () => { renderQuickStatus(); engine.flushQueue().then(renderQuickStatus); if (engine.isUnlocked) engine.flush(); });
window.addEventListener('offline', () => { renderQuickStatus(); });

/* ================= Service worker (offline loading and updates) ================= */
let waitingWorker = null;
function showUpdateBarIfNeeded() {
  if (!waitingWorker || !refs.updateBar) return;
  refs.updateBar.hidden = false; refs.updateBar.textContent = '';
  add(refs.updateBar, 'A new version of the app is ready.', h('button', { type: 'button', class: 'btn small', onClick: async () => { if (engine.isUnlocked) await engine.flush(); waitingWorker.postMessage('skipWaiting'); } }, 'Reload now'));
}
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').then(reg => {
    const track = w => { if (!w) return; w.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) { waitingWorker = w; showUpdateBarIfNeeded(); } }); };
    if (reg.waiting && navigator.serviceWorker.controller) { waitingWorker = reg.waiting; showUpdateBarIfNeeded(); }
    reg.addEventListener('updatefound', () => track(reg.installing));
  }).catch(() => {});
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (!reloaded) { reloaded = true; location.reload(); } });
}

/* ================= Start ================= */
(async () => {
  try { await engine.load(); }
  catch (e) { root.textContent = ''; root.appendChild(h('p', { style: 'padding:20px' }, 'This browser won\u2019t let the app store data (private browsing in some browsers blocks it). Open the app in a normal window.')); return; }
  const p = Engine.parseSetupLink(location.hash);
  if (location.hash.startsWith('#setup=')) history.replaceState(null, '', location.pathname + location.search);
  if (p) S.setupPayload = p;
  if (!engine.isSetUp || S.setupPayload) renderSetup(); else renderQuick();
})();

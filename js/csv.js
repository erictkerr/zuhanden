// CSV export. Cells that a spreadsheet would treat as a formula are prefixed with an apostrophe.
import { fmt, fmtDT } from './util.js';
import { PRIORITIES, recLabel } from './model.js';

const esc = v => {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export function csvExport(tasks) {
  const cols = ['Title', 'Status', 'Project', 'Category', 'Priority', 'Due', 'Due time', 'Repeats', 'Subtasks', 'Links', 'Notes', 'Created', 'Updated', 'Completed'];
  const rows = tasks.filter(t => !t.deletedAt).map(t => [t.title, t.status, t.project, t.category, PRIORITIES[t.priority], fmt(t.due), t.dueTime, recLabel(t.recurrence),
    t.subtasks.map(s => `[${s.done ? 'x' : ' '}] ${s.title}`).join('; '), t.links.map(l => (l.label ? `${l.label} <${l.url}>` : l.url)).join('; '), t.notes,
    fmtDT(t.createdAt), fmtDT(t.updatedAt), t.completedAt ? fmtDT(t.completedAt) : ''].map(esc).join(','));
  return '\uFEFF' + [cols.join(','), ...rows].join('\r\n');
}

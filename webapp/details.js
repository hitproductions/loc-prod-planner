// Project details that are tracked but never scheduled (Tara, 2026-12-15): milestones
// (kick off, deliveries, billing), the dub director, the production status, and leave and
// holidays. They mirror the Loc Prod Tracker's 2027 OVERVIEW and show only in the
// Schedule's Overview view. Nothing here is read by the planning engine, so none of it
// can change who is booked.
//
// Milestones are stored in one Projects cell, one per line, readable in the sheet:
//   Delivery | 2026-11-02 | DUB | Eps 7-8
// Leave and holidays live on their own tab, "Time off".

const TYPES = ['Kick off', 'Delivery', 'Bill', 'Collect', 'Urgent'];
const KINDS = ['', 'SUB', 'DUB'];
// The tracker's own status list (its Drafts rows), in its order.
const STATUSES = ['', 'In-Production', 'In-Production Dub & Sub', 'VO Dub', 'Confidential', 'Confidential D&S',
  'High Security', 'High Security D&S', 'High Security (Premium)', 'High Security (Premium) D&S'];
const TIMEOFF_TYPES = ['Leave', 'Holiday'];
const MAX_MILESTONES = 60, MAX_TIMEOFF = 300, NOTE_MAX = 80;

const isoOk = s => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s || ''))) return false;
  const [y, m, d] = s.split('-').map(Number), t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
};
// A note is one line of plain text: no separators that would break the stored line.
const tidy = (s, max) => String(s == null ? '' : s).replace(/[\r\n|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const pick = (v, list) => list.find(x => x.toLowerCase() === String(v == null ? '' : v).trim().toLowerCase());

// Checks a list sent by the page. Returns { list, errors } with the list sorted by date.
function cleanMilestones(input) {
  const errors = [], list = [];
  (Array.isArray(input) ? input : []).forEach((m, i) => {
    const row = `Milestone ${i + 1}`;
    if (!m || (!m.type && !m.date && !m.note)) return;          // an empty row is ignored
    const type = pick(m.type, TYPES);
    if (!type) { errors.push(`${row}: choose what it is (${TYPES.join(', ')}).`); return; }
    if (!isoOk(m.date)) { errors.push(`${row} (${type}): the date is missing or not a real date.`); return; }
    const kind = pick(m.kind || '', KINDS);
    if (kind === undefined) { errors.push(`${row} (${type}): SUB or DUB only.`); return; }
    list.push({ type, date: m.date, kind: type === 'Delivery' ? kind : '', note: tidy(m.note, NOTE_MAX) });
  });
  if (list.length > MAX_MILESTONES) errors.push(`At most ${MAX_MILESTONES} milestones per project.`);
  list.sort((a, b) => a.date.localeCompare(b.date) || TYPES.indexOf(a.type) - TYPES.indexOf(b.type));
  return { list, errors };
}

function serializeMilestones(list) {
  return (list || []).map(m => [m.type, m.date, m.kind || '', m.note || ''].join(' | ').replace(/( \| )+$/, '')).join('\n');
}

// Reads the cell back. A line it cannot read is kept out rather than guessed at.
function parseMilestones(text) {
  const out = [];
  String(text || '').split(/\r?\n/).forEach(line => {
    const [t, d, k, ...rest] = line.split('|').map(x => x.trim());
    const type = pick(t, TYPES);
    if (!type || !isoOk(d)) return;
    const kind = pick(k || '', KINDS) || '';
    out.push({ type, date: d, kind: type === 'Delivery' ? kind : '', note: tidy(rest.join(' '), NOTE_MAX) });
  });
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

// Leave and holidays: { type: Leave|Holiday, who, from, to, note }. A holiday has no "who".
function cleanTimeOff(input) {
  const errors = [], list = [];
  (Array.isArray(input) ? input : []).forEach((r, i) => {
    if (!r || (!r.who && !r.from && !r.to && !r.note)) return;
    const row = `Row ${i + 1}`;
    const type = pick(r.type || (r.who ? 'Leave' : 'Holiday'), TIMEOFF_TYPES);
    if (!type) { errors.push(`${row}: Leave or Holiday.`); return; }
    const who = type === 'Holiday' ? '' : tidy(r.who, 40);
    if (type === 'Leave' && !who) { errors.push(`${row}: whose leave is it?`); return; }
    if (!isoOk(r.from)) { errors.push(`${row}: the start date is missing or not a real date.`); return; }
    const to = r.to ? r.to : r.from;
    if (!isoOk(to)) { errors.push(`${row}: the end date is not a real date.`); return; }
    if (to < r.from) { errors.push(`${row}: it ends before it starts.`); return; }
    list.push({ type, who, from: r.from, to, note: tidy(r.note, NOTE_MAX) });
  });
  if (list.length > MAX_TIMEOFF) errors.push(`At most ${MAX_TIMEOFF} rows.`);
  list.sort((a, b) => a.from.localeCompare(b.from) || a.who.localeCompare(b.who));
  return { list, errors };
}

module.exports = { TYPES, KINDS, STATUSES, TIMEOFF_TYPES, cleanMilestones, serializeMilestones, parseMilestones,
  cleanTimeOff, isoOk };

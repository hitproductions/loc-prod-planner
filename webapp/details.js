// What the Overview Calendar, Creative Leads and Weekly Due Dates pages add to a project
// (the Localization Prod Planner blueprint, Dec 2026): its category, pre-production dates,
// creative team, other deliverables, production status, and the leave and holidays shown on
// the calendar. None of it is read by the planning engine, so none of it can change who is
// booked.
//
// Lists are kept in one Projects cell each, one entry per line, readable in the sheet:
//   Deliverables    2026-12-22 | Trailer | Eps 1-4
//   Dub linguist    1-4: Name       (or just the name, when one person does all of it)
// Leave and holidays live on their own tab, "Time off".

// From the tracker's WEEKLY DEADLINE tab (Tara, 2026-12-22).
const CATEGORIES = ['Live Action · Series', 'Live Action · Feature', 'Animated · Series', 'Animated · Feature',
  'Anime · Series', 'Anime · Feature'];
// The tracker's own status list (its Drafts rows), in its order.
const STATUSES = ['', 'In-Production', 'In-Production Dub & Sub', 'VO Dub', 'Confidential', 'Confidential D&S',
  'High Security', 'High Security D&S', 'High Security (Premium)', 'High Security (Premium) D&S'];
// Suggested while typing, never enforced: what a client asks for varies per project.
const DELIVERABLES = ['Trailer', 'Enhanced clip', 'ARS', 'Secondary audio', 'Lip sync', 'Dub card image', 'Credit',
  'Sub delivery', 'Dub delivery', 'Pre-prod kick off', 'Bill', 'Collect', 'Urgent'];
const TIMEOFF_TYPES = ['Leave', 'Holiday'];
const MAX_DELIVERABLES = 200, MAX_TIMEOFF = 300, MAX_LINGUISTS = 60, NOTE_MAX = 80, NAME_MAX = 120, MAX_EPISODE = 999;
// The fields these pages own on a project. A Technical Team save carries them over untouched.
const FIELDS = ['category', 'prod_status', 'pre_from', 'pre_to', 'director', 'episodes', 'dub_linguist', 'sub_linguist',
  'vocal_director', 'lyricist', 'deliverables'];
const CREATIVE = ['director', 'episodes', 'dub_linguist', 'sub_linguist', 'vocal_director', 'lyricist'];

const isoOk = s => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s || ''))) return false;
  const [y, m, d] = s.split('-').map(Number), t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
};
// One line of plain text: no separators that would break the stored line.
const tidy = (s, max) => String(s == null ? '' : s).replace(/[\r\n|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const pick = (v, list) => list.find(x => x.toLowerCase() === String(v == null ? '' : v).trim().toLowerCase());

// ---- deliverables: { date, name, note }
const byDate = (a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name);
function cleanDeliverable(x) {
  const name = tidy(x && x.name, NOTE_MAX), date = String((x && x.date) || '').trim();
  if (!name) return { error: 'Name the deliverable.' };
  if (!isoOk(date)) return { error: 'The due date is missing or not a real date.' };
  return { item: { date, name, note: tidy(x.note, NOTE_MAX) } };
}
const serializeDeliverables = list => (list || [])
  .map(x => [x.date, x.name].concat(x.note ? [x.note] : []).join(' | ')).join('\n');
// Reads the cell back. A line it cannot read is left out rather than guessed at.
function parseDeliverables(text) {
  return String(text || '').split(/\r?\n/).map(line => {
    const [date, name, ...rest] = line.split('|').map(x => x.trim());
    return cleanDeliverable({ date, name, note: rest.join(' ') }).item;
  }).filter(Boolean).sort(byDate);
}

// ---- linguists: [{ name }] for one person, or [{ from, to, name }] per episode
function cleanLinguists(input, label, episodes) {
  const errors = [], list = [];
  (Array.isArray(input) ? input : []).forEach(x => {
    const name = tidy(x && x.name, NAME_MAX);
    if (!name) return;
    if (x.from == null && x.to == null) { list.push({ name }); return; }
    const from = Number(x.from), to = x.to == null || x.to === '' ? from : Number(x.to);
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to > MAX_EPISODE) {
      errors.push(`${label}: ${name} needs whole episode numbers.`); return;
    }
    if (to < from) { errors.push(`${label}: ${name}'s episodes end before they start.`); return; }
    if (episodes && to > episodes) { errors.push(`${label}: ${name} goes to episode ${to}, but there are ${episodes}.`); return; }
    list.push({ from, to, name });
  });
  if (list.length > MAX_LINGUISTS) errors.push(`${label}: at most ${MAX_LINGUISTS} lines.`);
  list.sort((a, b) => (a.from || 0) - (b.from || 0) || (a.to || 0) - (b.to || 0));
  return { list, errors };
}
const serializeLinguists = list => (list || [])
  .map(x => x.from ? `${x.from === x.to ? x.from : x.from + '-' + x.to}: ${x.name}` : x.name).join('\n');
function parseLinguists(text) {
  return String(text == null ? '' : text).split(/\r?\n/).map(line => {
    const m = /^\s*(\d{1,3})(?:\s*[-\u2013]\s*(\d{1,3}))?\s*:\s*(.+)$/.exec(line);
    const name = tidy(m ? m[3] : line, NAME_MAX);
    if (!name) return null;
    return m ? { from: +m[1], to: +(m[2] || m[1]), name } : { name };
  }).filter(Boolean);
}

// ---- the creative team as one form
function cleanCreative(p) {
  const errors = [];
  const raw = String(p.episodes == null ? '' : p.episodes).trim();
  const episodes = raw === '' ? 0 : Number(raw);
  if (!Number.isInteger(episodes) || episodes < 0 || episodes > MAX_EPISODE) errors.push('Number of episodes must be a whole number.');
  const dub = cleanLinguists(p.dub_linguist, 'Dub Linguist', episodes), sub = cleanLinguists(p.sub_linguist, 'Sub Linguist', episodes);
  return { errors: errors.concat(dub.errors, sub.errors),
    value: { director: tidy(p.director, NAME_MAX), episodes: episodes || '', dub_linguist: dub.list, sub_linguist: sub.list,
      vocal_director: tidy(p.vocal_director, NAME_MAX), lyricist: tidy(p.lyricist, NAME_MAX) } };
}

// ---- leave and holidays: { type: Leave|Holiday, who, from, to, note }. A holiday has no "who".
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

// How a field is written to its cell.
const toCell = (field, v) => field === 'deliverables' ? serializeDeliverables(v)
  : field === 'dub_linguist' || field === 'sub_linguist' ? serializeLinguists(v)
  : v == null ? '' : v;
// These pages' fields from any project object, blank where it has none.
const carry = p => FIELDS.reduce((o, f) => {
  const v = p && p[f];
  o[f] = v == null ? (/linguist|deliverables/.test(f) ? [] : '') : v;
  return o;
}, {});

module.exports = { CATEGORIES, STATUSES, DELIVERABLES, TIMEOFF_TYPES, FIELDS, CREATIVE, MAX_DELIVERABLES, isoOk, tidy, byDate,
  cleanDeliverable, serializeDeliverables, parseDeliverables, cleanLinguists, serializeLinguists, parseLinguists,
  cleanCreative, cleanTimeOff, toCell, carry };

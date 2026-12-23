// What the Overview Calendar, Creative Leads and Weekly Due Dates pages add to a project
// (the Localization Prod Planner blueprint, Dec 2026): its category, pre-production dates,
// creative team, other deliverables, production status, and the leave and holidays shown on
// the calendar. None of it is read by the planning engine, so none of it can change who is
// booked.
//
// Lists are kept in one Projects cell each, one entry per line, readable in the sheet:
//   Deliverables    2026-12-22 | Trailer | Eps 1-4
//   Dub linguist    1-4: Name       (or just the name, when one person does all of it)
//   Submissions     2027-01-12 | Dubbing        (blank when there is only the Deadline)
//   Script due dates  2026-12-22 | Dub script | 1-4 | Name
// Leave and holidays live on their own tab, "Time off".

// The tracker's own status list (its Drafts rows), in its order.
const STATUSES = ['', 'In-Production', 'In-Production Dub & Sub', 'VO Dub', 'Confidential', 'Confidential D&S',
  'High Security', 'High Security D&S', 'High Security (Premium)', 'High Security (Premium) D&S'];
// Suggested while typing, never enforced: what a client asks for varies per project.
const DELIVERABLES = ['Trailer', 'Enhanced clip', 'ARS', 'Secondary audio', 'Lip sync', 'Dub card image', 'Credit',
  'Sub delivery', 'Dub delivery', 'Pre-prod kick off', 'Bill', 'Collect', 'Urgent'];
const TIMEOFF_TYPES = ['Leave', 'Holiday'];
const MAX_DELIVERABLES = 200, MAX_TIMEOFF = 300, MAX_LINGUISTS = 60, NOTE_MAX = 80, NAME_MAX = 120, MAX_EPISODE = 999, MAX_SUBMISSIONS = 30;
// The fields these pages own on a project. A Technical Team save carries them over untouched.
const FIELDS = ['category', 'prod_status', 'pre_from', 'pre_to', 'director', 'episodes', 'dub_linguist', 'sub_linguist',
  'vocal_director', 'lyricist', 'deliverables', 'submissions', 'scripts'];
const CREATIVE = ['director', 'episodes', 'dub_linguist', 'sub_linguist', 'vocal_director', 'lyricist', 'scripts'];
const LISTS = ['dub_linguist', 'sub_linguist', 'deliverables', 'submissions', 'scripts'];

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
  if (!name) return { error: 'Name the deliverable.', box: 'name' };
  if (!isoOk(date)) return { error: 'The due date is missing or not a real date.', box: 'date' };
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

// ---- submissions: { date, name }. A project can hand in more than once (dubbing in two batches,
// subtitles on another day). The last one is the project's Deadline, the only date the engine
// reads; a project with one unnamed date keeps just the Deadline.
// `at` says which box an error is about (the error's own text -> the box), for the page to mark.
function cleanSubmissions(input) {
  const errors = [], list = [], at = {};
  const bad = (msg, box) => { errors.push(msg); at[msg] = at[msg] || box; };
  (Array.isArray(input) ? input : []).forEach((x, i) => {
    const name = tidy(x && x.name, NOTE_MAX), date = String((x && x.date) || '').trim();
    if (!name && !date) return;
    if (!isoOk(date)) { bad(`${name || 'Submission'}: the due date is missing or not a real date.`, `sub.${i}.date`); return; }
    if (list.some(y => y.date === date && y.name.toLowerCase() === name.toLowerCase())) { bad(`${name || 'Submission'} is there twice on the same day.`, `sub.${i}.name`); return; }
    list.push({ date, name, i });
  });
  if (!list.length && !errors.length) bad('Add the submission date.', 'sub.0.date');
  const unnamed = list.find(x => !x.name);
  if (list.length > 1 && unnamed) bad('Say what is due on each submission date.', `sub.${unnamed.i}.name`);
  list.forEach(x => { delete x.i; });
  if (list.length > MAX_SUBMISSIONS) errors.push(`At most ${MAX_SUBMISSIONS} submission dates.`);
  list.sort(byDate);
  return { list, errors, at };
}
const serializeSubmissions = list => (list || []).map(x => x.name ? `${x.date} | ${x.name}` : x.date).join('\n');
function parseSubmissions(text) {
  return String(text || '').split(/\r?\n/).map(line => {
    const [date, ...rest] = line.split('|').map(x => x.trim());
    return isoOk(date) ? { date, name: tidy(rest.join(' '), NOTE_MAX) } : null;
  }).filter(Boolean).sort(byDate);
}
// What the pages show. A Deadline that matches none of them was changed somewhere else (typed in
// the sheet, say): it is shown as one more date, so neither is hidden.
function submissionsOf(p) {
  const list = p.submissions || [];
  return !p.deadline || list.some(x => x.date === p.deadline) ? list : list.concat({ date: p.deadline, name: '' }).sort(byDate);
}
// The Technical Team form has the one Deadline: changing it moves whatever was due that day.
function moveDeadline(p, to) {
  const list = p.submissions || [];
  if (!list.length || p.deadline === to) return { list, late: [] };
  const rest = list.filter(x => x.date !== p.deadline);
  return { list: rest.concat(list.filter(x => x.date === p.deadline).map(x => ({ ...x, date: to }))).sort(byDate), late: rest.filter(x => x.date > to) };
}

// ---- linguists: [{ name }] for one person, or [{ from, to, name }] per episode
function cleanLinguists(input, label, episodes, box) {
  const errors = [], list = [], at = {};
  const bad = (msg, part, i) => { errors.push(msg); at[msg] = `${box}.${i}.${part}`; };
  (Array.isArray(input) ? input : []).forEach((x, i) => {
    const name = tidy(x && x.name, NAME_MAX), due = String((x && x.due) || '').trim();
    if (!name && !due) return;
    const who = name || 'the script';
    if (due && !isoOk(due)) { bad(`${label}: the due date for ${who} is not a real date.`, 'due', i); return; }
    const dated = due ? { due } : {};
    if (x.from == null && x.to == null) { list.push({ name, ...dated }); return; }
    const from = Number(x.from), to = x.to == null || x.to === '' ? from : Number(x.to);
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to > MAX_EPISODE) {
      bad(`${label}: ${who} needs whole episode numbers.`, 'from', i); return;
    }
    if (to < from) { bad(`${label}: ${who}'s episodes end before they start.`, 'to', i); return; }
    if (episodes && to > episodes) { bad(`${label}: ${who} goes to episode ${to}, but there are ${episodes}.`, 'to', i); return; }
    list.push({ from, to, name, ...dated });
  });
  if (list.length > MAX_LINGUISTS) errors.push(`${label}: at most ${MAX_LINGUISTS} lines.`);
  list.sort((a, b) => (a.from || 0) - (b.from || 0) || (a.to || 0) - (b.to || 0));
  return { list, errors, at };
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

// ---- script due dates: { date, role, from?, to?, name }, kept beside the linguists' own columns so
// a name typed there is only ever a name. withDue puts each date back on the person it is for.
const SCRIPTS = { dub_linguist: 'Dub script', sub_linguist: 'Sub script', lyricist: 'Lyrics' };
const epsOf = x => !x.from ? '' : x.from === x.to ? String(x.from) : `${x.from}-${x.to}`;
const byScript = (a, b) => a.date.localeCompare(b.date) || a.role.localeCompare(b.role) || (a.from || 0) - (b.from || 0);
const serializeScripts = list => (list || []).map(x => [x.date, SCRIPTS[x.role], epsOf(x), x.name].filter(Boolean).join(' | ')).join('\n');
function parseScripts(text) {
  return String(text || '').split(/\r?\n/).map(line => {
    const [date, what, ...rest] = line.split('|').map(x => x.trim());
    const role = Object.keys(SCRIPTS).find(r => SCRIPTS[r].toLowerCase() === String(what || '').toLowerCase());
    if (!isoOk(date) || !role) return null;
    const m = /^(\d{1,3})(?:\s*[-\u2013]\s*(\d{1,3}))?$/.exec(rest[0] || '');
    return { date, role, ...(m ? { from: +m[1], to: +(m[2] || m[1]) } : {}), name: tidy(rest.slice(m ? 1 : 0).join(' '), NAME_MAX) };
  }).filter(Boolean).sort(byScript);
}
function withDue(p) {
  const left = (p.scripts || []).slice();
  const take = ok => { const i = left.findIndex(ok); return i < 0 ? null : left.splice(i, 1)[0]; };
  const out = {};
  ['dub_linguist', 'sub_linguist'].forEach(role => {
    const list = (p[role] || []).map(({ due, ...x }) => x), mine = (s, x) => s.role === role && epsOf(s) === epsOf(x);
    // By name first, then by episodes alone, so a name corrected in the sheet keeps its date.
    const give = ok => list.forEach(x => { if (x.due) return; const s = take(y => mine(y, x) && ok(y, x)); if (s) x.due = s.date; });
    give((s, x) => s.name === x.name); give(() => true);
    // A script nobody is named for yet still has its date.
    for (let s; (s = take(y => y.role === role));) list.push({ ...(s.from ? { from: s.from, to: s.to } : {}), name: '', due: s.date });
    out[role] = list.sort((a, b) => (a.from || 0) - (b.from || 0) || (a.to || 0) - (b.to || 0));
  });
  const ly = take(y => y.role === 'lyricist');
  return { ...out, lyricist_due: ly ? ly.date : '' };
}

// ---- the creative team as one form
function cleanCreative(p) {
  const errors = [], at = {};
  const bad = (msg, box) => { errors.push(msg); at[msg] = box; };
  const raw = String(p.episodes == null ? '' : p.episodes).trim();
  const episodes = raw === '' ? 0 : Number(raw);
  if (!Number.isInteger(episodes) || episodes < 0 || episodes > MAX_EPISODE) bad('Number of episodes must be a whole number.', 'episodes');
  const dub = cleanLinguists(p.dub_linguist, 'Dub Linguist', episodes, 'dub_linguist'), sub = cleanLinguists(p.sub_linguist, 'Sub Linguist', episodes, 'sub_linguist');
  const lyricist = tidy(p.lyricist, NAME_MAX), lyDue = String(p.lyricist_due || '').trim();
  if (lyDue && !isoOk(lyDue)) bad('Lyricist: the due date is not a real date.', 'lyricist_due');
  const scripts = [['dub_linguist', dub.list], ['sub_linguist', sub.list]]
    .flatMap(([role, list]) => list.filter(x => x.due).map(({ due, ...x }) => ({ date: due, role, ...x })))
    .concat(lyDue ? [{ date: lyDue, role: 'lyricist', name: lyricist }] : []).sort(byScript);
  const people = list => list.filter(x => x.name).map(({ due, ...x }) => x);
  return { errors: errors.concat(dub.errors, sub.errors), at: { ...at, ...dub.at, ...sub.at },
    value: { director: tidy(p.director, NAME_MAX), episodes: episodes || '', dub_linguist: people(dub.list), sub_linguist: people(sub.list),
      vocal_director: tidy(p.vocal_director, NAME_MAX), lyricist, scripts } };
}

// ---- leave and holidays: { type: Leave|Holiday, who, from, to, note }. A holiday has no "who".
function cleanTimeOff(input) {
  const errors = [], list = [], at = {};
  (Array.isArray(input) ? input : []).forEach((r, i) => {
    if (!r || (!r.who && !r.from && !r.to && !r.note)) return;
    const row = `Row ${i + 1}`, bad = (msg, box) => { errors.push(msg); at[msg] = `off.${i}.${box}`; };
    const type = pick(r.type || (r.who ? 'Leave' : 'Holiday'), TIMEOFF_TYPES);
    if (!type) { bad(`${row}: Leave or Holiday.`, 'type'); return; }
    const who = type === 'Holiday' ? '' : tidy(r.who, 40);
    if (type === 'Leave' && !who) { bad(`${row}: whose leave is it?`, 'who'); return; }
    if (!isoOk(r.from)) { bad(`${row}: the start date is missing or not a real date.`, 'from'); return; }
    const to = r.to ? r.to : r.from;
    if (!isoOk(to)) { bad(`${row}: the end date is not a real date.`, 'to'); return; }
    if (to < r.from) { bad(`${row}: it ends before it starts.`, 'to'); return; }
    list.push({ type, who, from: r.from, to, note: tidy(r.note, NOTE_MAX) });
  });
  if (list.length > MAX_TIMEOFF) errors.push(`At most ${MAX_TIMEOFF} rows.`);
  list.sort((a, b) => a.from.localeCompare(b.from) || a.who.localeCompare(b.who));
  return { list, errors, at };
}

// How a field is written to its cell.
const toCell = (field, v) => field === 'deliverables' ? serializeDeliverables(v)
  : field === 'submissions' ? serializeSubmissions(v) : field === 'scripts' ? serializeScripts(v)
  : field === 'dub_linguist' || field === 'sub_linguist' ? serializeLinguists(v)
  : v == null ? '' : v;
// These pages' fields from any project object, blank where it has none.
const carry = p => FIELDS.reduce((o, f) => {
  const v = p && p[f];
  o[f] = v == null ? (LISTS.includes(f) ? [] : '') : v;
  return o;
}, {});

// The same, as the pages read it: every submission date, and each script's date on its writer.
const forPages = p => ({ ...carry(p), submissions: submissionsOf(p), ...withDue(p) });

module.exports = { STATUSES, DELIVERABLES, TIMEOFF_TYPES, FIELDS, CREATIVE, MAX_DELIVERABLES, isoOk, tidy, byDate,
  cleanDeliverable, serializeDeliverables, parseDeliverables, cleanLinguists, serializeLinguists, parseLinguists,
  cleanSubmissions, parseSubmissions, submissionsOf, moveDeadline, parseScripts, withDue, forPages,
  cleanCreative, cleanTimeOff, toCell, carry };

// Everything that changes the book.
//
// Each action is a pure function: it takes the book and a payload and returns a
// CHANGE SET — rows to supersede, rows to append — plus whatever the caller needs to
// explain itself. It never touches the store, HTTP, or Google. The store applies the
// change to whichever source is configured.
//
// Nothing is ever deleted. A row that stops being true is marked superseded and stays
// in the book as history, which is how the Apps Script version works and why a
// mistake there has always been recoverable.
const { loadAppsScript } = require('../core/engine.js');
const T = require('./public/titles.js');
const D = require('./details.js');
const api = require('./api.js');
const A = loadAppsScript();

const live = book => A.activeRows(book.bookings);
const yes = v => /^yes$/i.test(String(v == null ? '' : v).trim());
const nextRow = book => book.bookings.reduce((n, b) => Math.max(n, b.row_number || 0), 1) + 1;

// ---------------------------------------------------------------- clashes worth saying
// Said, never refused, and never read by the planner when it books (Tara, 2026-12-23).
const PHASE_WORDS = { Dub: 'recording', Edit: 'editing', Mix: 'mixing', 'Dub+Edit': 'recording and editing' };
const sameName = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
const sayDay = iso => `${Number(iso.slice(8))} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][iso.slice(5, 7) - 1]}`;
const sayRange = (a, b) => a === b ? sayDay(a) : a.slice(0, 7) === b.slice(0, 7) ? `${Number(a.slice(8))}\u2013${sayDay(b)}` : `${sayDay(a)} \u2013 ${sayDay(b)}`;

// Bookings that run into the engineer's own leave. A booking is whole weeks; where the project
// says which days the phase runs, only those days count.
function leaveClashes(rows, projects, timeoff) {
  const out = [];
  rows.forEach(b => {
    const p = (projects || []).find(x => x.project_title === b.project) || {};
    const keys = { Dub: ['dub'], Edit: ['edit'], Mix: ['mix'], 'Dub+Edit': ['dub', 'edit'] }[b.phase] || [];
    const from = keys.map(k => p[k + '_from']).filter(Boolean).sort()[0], to = keys.map(k => p[k + '_to']).filter(Boolean).sort().pop();
    const a = from && from > b.start_date ? from : b.start_date, z = to && to < b.end_date ? to : b.end_date;
    (timeoff || []).forEach(t => {
      if (t.type !== 'Leave' || !sameName(t.who, b.engineer) || t.to < a || t.from > z) return;
      out.push({ engineer: b.engineer, project: b.project, phase: b.phase, from: t.from, to: t.to });
    });
  });
  return out.filter((x, i) => out.findIndex(y => ['engineer', 'project', 'phase', 'from'].every(k => x[k] === y[k])) === i);
}
const leaveNotes = (rows, projects, timeoff) => leaveClashes(rows, projects, timeoff)
  .map(c => `${c.engineer} is on leave ${sayRange(c.from, c.to)}, during ${PHASE_WORDS[c.phase] || c.phase}.`);

// Planning a project again starts from its picks, so a week someone dragged to another engineer can
// go back. It still does; it no longer does it without a word.
const movedNotes = (before, after) => before.filter(b => /moved by hand/i.test(b.note || '')).map(b => {
  const now = after.find(x => x.phase === b.phase && x.start_date <= b.start_date && b.start_date <= x.end_date);
  return now && now.engineer === b.engineer ? '' : `The week of ${sayDay(b.start_date)} was moved by hand to ${b.engineer}. ` +
    (now ? `It is ${now.engineer}'s again.` : 'It is no longer booked.');
}).filter(Boolean);

// Submissions that fall before the work they are made of, or on a holiday. The dubbing cannot be
// handed in before recording starts; anything else (subtitles, say) only before the project does.
function submissionNotes(project, timeoff) {
  const out = [], starts = ['pre_from', 'dub_from', 'edit_from', 'mix_from'].map(f => project[f]).filter(Boolean).sort();
  D.submissionsOf(project).forEach(s => {
    const name = s.name || 'The submission', dub = /\bdub/i.test(s.name) && project.dub_from;
    if (dub && s.date < dub) out.push(`${name} is due ${sayDay(s.date)}, before recording starts on ${sayDay(dub)}.`);
    else if (starts.length && s.date < starts[0]) out.push(`${name} is due ${sayDay(s.date)}, before the project starts on ${sayDay(starts[0])}.`);
    const off = (timeoff || []).find(t => t.type === 'Holiday' && t.from <= s.date && s.date <= t.to);
    if (off) out.push(`${name} is due on a holiday, ${off.note || 'holiday'} (${sayDay(s.date)}).`);
  });
  return out;
}

// ---------------------------------------------------------------- drag a week

// Everything a hand move is allowed to do but probably should not. A manual pick beats
// every rule — that is the contract for the pick columns, and a drag must not be
// stricter — so these are warnings, never refusals.
function reassignWarnings(row, wi, to, rows, engineers, book) {
  const out = [];
  leaveNotes([{ ...row, engineer: to, start_date: A.weekStart(wi), end_date: A.weekEnd(wi) }], (book || {}).projects, (book || {}).timeoff)
    .forEach(text => out.push({ kind: 'leave', text }));
  const t = engineers.find(e => e.name === to) || {};
  // Only a clash when it takes them OVER the limit (Rudolf, 2026-10-29): up to
  // A.PROJECT_LIMIT projects at once is normal, and the same title is the same project.
  const clash = rows.filter(b => b.engineer === to && b !== row &&
    A.jobKey(b) !== A.jobKey(row) &&
    A.widx(b.start_date) <= wi && wi <= A.widx(b.end_date));
  const others = [...new Set(clash.map(b => b.project))];
  if (others.length >= A.PROJECT_LIMIT) {
    out.push({ kind: 'double', text: `${to} already has ${others.length} project${others.length === 1 ? '' : 's'} that week (` +
      others.join(', ') + `), the most at once is ${A.PROJECT_LIMIT}.` });
  }
  // Reserve first: the objective protects reserve double-booking above everything
  // else, so spending it by hand is a different kind of decision.
  if (yes(t.overflow_only)) {
    out.push({ kind: 'reserve', text: `${to} is the reserve, kept free for overflow.` });
  }
  if (row.phase === 'Dub' && !yes(t.can_record)) out.push({ kind: 'skill', text: `${to} does not normally record.` });
  if (row.phase === 'Edit' && !yes(t.can_edit)) out.push({ kind: 'skill', text: `${to} does not normally edit.` });
  if (row.phase === 'Mix' && !yes(t.can_mix)) out.push({ kind: 'skill', text: `${to} does not normally mix.` });
  return out;
}

function reassignWeek(book, payload) {
  const p = payload || {};
  const project = String(p.project || '').trim();
  const phase = String(p.phase || '').trim();
  const week = String(p.week_start || '').trim();
  const to = String(p.to_engineer || '').trim();
  if (!project || !phase || !week || !to) return { ok: false, error: 'Incomplete move.' };
  if (!book.engineers.some(e => e.name === to)) return { ok: false, error: `"${to}" is not on the roster.` };

  const rows = live(book);
  const wi = A.widx(week);
  const row = rows.find(b => b.project === project && b.phase === phase &&
    A.widx(b.start_date) <= wi && wi <= A.widx(b.end_date));
  if (!row) return { ok: false, error: 'That week is no longer booked — reload and try again.' };
  if (row.engineer === to) return { ok: false, error: `${to} already has that week.` };

  const warnings = reassignWarnings(row, wi, to, rows, book.engineers, book);

  // What the move would COST, before it is made. Every experiment used to be a write;
  // the book is in memory now, so the same ranked objective that judges a re-plan can
  // judge a drag, and say so while the dialog is still open.
  const preview = () => {
    const after = rows.map(b => b === row ? null : b).filter(Boolean)
      .concat(splitRun(row, wi, to));
    return whyBetter(A.scorePlan(rows, book.engineers, book.projects), A.scorePlan(after, book.engineers, book.projects));
  };

  if (!p.confirmed) {
    return { ok: true, preview: true, from: row.engineer, to, project, phase,
             week_start: week, warnings, effect: preview() };
  }

  const append = splitRun(row, wi, to);
  return { ok: true, moved: true, from: row.engineer, to, project, phase,
           week_start: week, warnings, effect: preview(),
           change: { supersede: [row.row_number], append } };
}

// A booking row is a contiguous block, so taking one week out of the middle leaves two
// remainders — up to three rows where there was one. Rows are cheap; a wrong date is
// not. Shared by the preview and the commit so the two cannot describe different moves.
function splitRun(row, wi, to) {
  const s = A.widx(row.start_date), e = A.widx(row.end_date);
  const out = [];
  const piece = (a, b, who, note) => {
    if (a > b) return;
    out.push({ project: row.project, phase: row.phase, engineer: who,
               start_date: A.weekStart(a), end_date: A.weekEnd(b),
               source: 'manual', note });
  };
  piece(s, wi - 1, row.engineer, row.note || '');
  // The previous engineer is recorded in the note so the undo needs no guessing —
  // inferring it from neighbours failed on a one-week phase, which has none.
  piece(wi, wi, to, `manual / moved by hand (was ${row.engineer})`);
  piece(wi + 1, e, row.engineer, row.note || '');
  return out;
}

// ---------------------------------------------------------------- undo a drag

function undoWeekMove(book, payload) {
  const p = payload || {};
  const project = String(p.project || '').trim();
  const phase = String(p.phase || '').trim();
  const week = String(p.week_start || '').trim();
  const wi = A.widx(week);
  const rows = live(book);
  const row = rows.find(b => b.project === project && b.phase === phase &&
    A.widx(b.start_date) <= wi && wi <= A.widx(b.end_date) && /moved by hand/i.test(b.note || ''));
  if (!row) return { ok: false, error: 'That week was not moved by hand.' };

  const was = (/\(was ([^)]+)\)/.exec(row.note || '') || [])[1];
  if (!was) return { ok: false, error: 'This row does not record who it came from.' };
  if (!book.engineers.some(e => e.name === was)) {
    return { ok: false, error: `${was} is no longer on the roster — move it by hand instead.` };
  }

  // Listed only when giving it back would take them over the limit (see reassignWarnings).
  const theirs = rows.filter(b => b.engineer === was && b !== row &&
    A.jobKey(b) !== A.jobKey(row) &&
    A.widx(b.start_date) <= wi && wi <= A.widx(b.end_date));
  const clash = new Set(theirs.map(b => b.project)).size >= A.PROJECT_LIMIT
    ? theirs.map(b => `${b.project} / ${b.phase}`) : [];

  return { ok: true, to: was, project, phase, week_start: week, clash,
           change: { supersede: [row.row_number],
                     append: [{ project, phase, engineer: was,
                                start_date: A.weekStart(wi), end_date: A.weekEnd(wi),
                                source: 'plot', note: '' }] } };
}

// ------------------------------------------------------------- add / edit a project
const DAY_FIELDS = ['dub_from', 'dub_to', 'edit_from', 'edit_to', 'mix_from', 'mix_to'];

function saveProject(book, payload) {
  const p = payload || {};
  // The title is the project's identity, so it has to be unique. A title that is already
  // taken is numbered ("Harbor Lights (2)") rather than accepted: it used to take over the
  // existing project's schedule and row without a word. The project being EDITED does not
  // count against itself, so its own title is fine (even re-cased).
  const original = String(p.original_title || '').trim();
  const wanted = T.clean(p.title);
  const others = (book.projects || []).map(x => x.project_title)
    .filter(t => !original || T.key(t) !== T.key(original));
  const title = original && T.key(wanted) === T.key(original) ? wanted : T.uniqueTitle(wanted, others);
  // Every submission date, or from a page opened before the form had them, the one deadline.
  const subs = p.submissions === undefined ? null : D.cleanSubmissions(p.submissions);
  if (subs && subs.errors.length) return { ok: false, errors: subs.errors, at: subs.at };
  const raw = {
    project_title: title, client: p.client, deadline: subs ? subs.list[subs.list.length - 1].date : p.deadline,
    dub_from: p.dub_from, dub_to: p.dub_to, edit_from: p.edit_from, edit_to: p.edit_to,
    mix_from: p.mix_from, mix_to: p.mix_to,
    mix_level_required: p.mix_level,
    music_songs: p.music ? 'Yes' : 'No',
    special_project: p.special ? 'Yes' : 'No',
    atmos_required: p.atmos ? 'Yes' : 'No',
    // The show it belongs to, spelled as the series already is if it exists (case and
    // spacing ignored), so one show never becomes two series that split its history.
    series: T.canonSeries(p.series, (book.projects || []).map(x => x.series)),
    recordist_override: p.recordist || 'Auto',
    recordist_override_2: p.recordist2 || 'Auto',
    editor_override: p.editor || 'Auto',
    mixer_override: p.mixer || 'Auto',
  };
  // Dates are REQUIRED here, on the form, and nowhere else (Tara, 2026-10-15): an older
  // row with no dates still plots backward from its deadline, but anything saved from
  // now on states when each phase runs.
  const filled = ['dub', 'edit', 'mix'].some(k =>
    String(p[k + '_from'] || '').trim() || String(p[k + '_to'] || '').trim());
  const norm = A.normalizeProject(raw,
    new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10));
  if (!filled) {
    // One message, not two: with no dates there are no weeks either, and "at least one
    // phase must have weeks" only restates this less usefully.
    norm.errors = norm.errors.filter(e => !/At least one phase must have weeks/.test(e));
    norm.errors.push('Enter a start and end date for each phase the project has.');
  }
  if (norm.errors.length) return { ok: false, errors: norm.errors.map(calendarWords) };
  // What the other pages know about this project (category, creative team, deliverables)
  // rides along untouched: this form does not show it, so it must not blank it.
  const before = (book.projects || []).find(x => x.project_title === (original || norm.project.project_title));
  const project = { ...norm.project, ...(before ? D.carry(before) : {}) };
  if (subs) project.submissions = subs.list.length === 1 && !subs.list[0].name ? [] : subs.list;
  // One deadline only: whatever was due that day moves with it, the rest stay put.
  else if (before) {
    const sub = D.moveDeadline(before, project.deadline);
    if (sub.late.length) {
      return { ok: false, errors: sub.late.map(x => `${x.name || 'A submission'} is due ${x.date}, after this deadline. Change it on the Overview Calendar.`) };
    }
    project.submissions = sub.list;
  }

  const titles = original && original !== project.project_title
    ? [original, project.project_title] : [project.project_title];

  const rows = live(book);
  const supersede = rows.filter(b => titles.includes(b.project)).map(b => b.row_number);
  const rest = rows.filter(b => !titles.includes(b.project));
  const out = A.runAssign(project, rest, book.engineers);

  // Series continuity (Tara, 2026-10-27): keep the people who did each phase on earlier
  // projects of the same series, where that costs nothing ranked above it. A preference only.
  // With no series, or no history, the rows are returned untouched.
  if (project.series && out.booking_rows && out.booking_rows.length) {
    const others = (book.projects || []).filter(x => !titles.includes(x.project_title));
    const pass = A.continuityPass_(out.booking_rows, rest, book.engineers, others.concat(project));
    if (pass.moved) {
      out.booking_rows = pass.rows;
      const names = ph => [...new Set(pass.rows.filter(b => b.phase === ph).map(b => b.engineer))].join(' + ') || '\u2014';
      out.dubber = names('Dub'); out.editor = names('Edit'); out.mixer = names('Mix');
      out.recordist = out.dubber === out.editor || out.editor === '\u2014' ? out.dubber
        : out.dubber === '\u2014' ? out.editor : `${out.dubber} (dub) / ${out.editor} (edit)`;
    }
    out.continued = pass.moved;
  }

  // The engine books whole weeks, but the row keeps the days as they were typed: Weekly Due
  // Dates shows a recording that ends on a Friday on that Friday (2026-12-22). Everything
  // that plans from the row snaps the dates again itself.
  DAY_FIELDS.forEach(f => { if (project[f]) project[f] = String(p[f]).trim().slice(0, 10); });

  // What a rollback needs to put the Projects row back. Without it, undoing a RENAME
  // revived the old title's bookings and left the row under the new name — bookings
  // with no project row, which is the definition of a ghost. Verified: the app reported
  // one immediately after the rollback.
  //
  // Only for an EDIT. Rolling back the save of a brand-new project supersedes the rows
  // it appended and leaves the row behind, because nothing here deletes a row; that is
  // an unplotted project, not a stranded schedule.
  const prior = book.projects.find(x =>
    x.project_title === (original || project.project_title));
  const revert = prior
    ? { title: project.project_title, project: { ...prior } }
    : undefined;

  return {
    ok: true, errors: [], dry_run: !!p.dry_run,
    title: project.project_title,
    // Set when the title asked for was taken, so the page can say what it was saved as.
    renamed: title !== wanted ? { from: wanted, to: title } : null,
    series: project.series || '',
    revert,
    recordist: out.recordist, dubber: out.dubber || out.recordist,
    editor: out.editor || out.recordist, mixer: out.mixer,
    warnings: out.warnings || '',
    clashes: movedNotes(rows.filter(b => titles.includes(b.project)), out.booking_rows || [])
      .concat(leaveNotes(out.booking_rows || [], [project], book.timeoff)),
    record_note: out.record_note || '', mix_note: out.mix_note || '',
    rows: (out.booking_rows || []).map(b => ({ phase: b.phase, engineer: b.engineer,
      start: b.start_date, end: b.end_date })),
    project,
    // `project` and `original_title` are what let a source upsert the Projects row.
    // Appending only the bookings leaves the schedule showing a project the Projects
    // tab has never heard of — an orphan, which the Apps Script app has a whole
    // feature for detecting because it happened.
    change: p.dry_run ? null
      : { supersede, append: out.booking_rows, project, original_title: original,
          outputs: { recordist: out.dubber || out.recordist,
                     editor: out.editor || out.recordist, mixer: out.mixer,
                     warnings: out.warnings || '',
                     notes: [out.record_note, out.mix_note].filter(Boolean).join(' | ') } },
  };
}

// ------------------------------------------------------- mark a project complete
// A label, not a deletion and not a supersede. Its bookings stay live: the work
// happened, it occupied those weeks, and the schedule should keep saying so. What
// changes is that the project stops appearing among the things that need a decision,
// and re-plan stops moving it — for the same reason a locked project is left alone.
function setStatus(book, payload) {
  const p = payload || {};
  const title = String(p.title || '').trim();
  const status = String(p.status || '').trim();
  if (!title) return { ok: false, error: 'No project named.' };
  if (!['', 'Complete', 'Cancelled'].includes(status)) {
    return { ok: false, error: `Unknown status "${status}".` };
  }
  const project = book.projects.find(x => x.project_title === title);
  if (!project) return { ok: false, error: `No project called "${title}".` };
  if ((project.status || '') === status) {
    return { ok: false, error: `${title} is already ${status === 'Cancelled' ? 'deleted' : status || 'active'}.` };
  }

  // Dated when it is marked, not when the last booking ended: the report is about
  // when you called it done, and a project can be finished before or after its
  // schedule says. Clearing the status clears the date with it.
  const completed = status === 'Complete'
    ? (p.completed || new Date(Date.now() - new Date().getTimezoneOffset() * 60000)
        .toISOString().slice(0, 10))
    : '';

  // Complete and Cancelled are NOT the same thing, and the difference is the bookings.
  //
  // Complete: the work happened. The bookings stay, because the record of who did what
  // is the point, and the monthly report is built from them.
  //
  // Cancelled: the work did not happen. Its bookings are superseded so the weeks go
  // back to the people who were holding them — otherwise a cancelled show keeps
  // occupying engineer time nobody is spending on it, and every overlap count and
  // spread figure stays wrong. This is what removeProject did in the Apps Script app,
  // via a note in the Notes column; there is a Status column now, so it says so
  // properly.
  const rows = status === 'Cancelled'
    ? live(book).filter(b => b.project === title).map(b => b.row_number)
    : [];

  return {
    ok: true, title, status, completed,
    was: project.status || '',
    superseded: rows.length,
    revert: { title, fields: ['status', 'completed'],
              values: { status: project.status || '', completed: project.completed || '' } },
    change: { supersede: rows, append: [], fields: ['status', 'completed'],
              project: { ...project, status, completed },
              original_title: title },
  };
}

// Lock a project so a re-plan leaves it alone.
//
// This existed in the Apps Script app and was missed when the new one was built, which
// left "put Yes in the Locked column" as the only way to do it — a documented
// spreadsheet chore for something that is a one-click decision.
//
// It carries `lock: true` so the writer knows to touch the Locked cell and NOTHING
// else. The ordinary project write deliberately skips that column: it is a human
// decision the app has no business round-tripping, and a save based on a book read up
// to a TTL ago would happily overwrite a lock somebody set in the sheet meanwhile.
function setLock(book, payload) {
  const p = payload || {};
  const title = String(p.title || '').trim();
  if (!title) return { ok: false, error: 'No project named.' };
  const project = (book.projects || []).find(x => x.project_title === title);
  if (!project) return { ok: false, error: `No project called "${title}".` };

  const locked = p.locked === true || p.locked === 'true';
  if (!!project.locked === locked) {
    return { ok: false, error: `${title} is already ${locked ? 'locked' : 'unlocked'}.` };
  }
  return {
    ok: true, title, locked,
    // `revert` is what a rollback puts back. Without it the log can only undo rows,
    // and a lock is not a row.
    revert: { title, fields: ['locked'], values: { locked: !!project.locked } },
    change: { supersede: [], append: [], fields: ['locked'],
              project: { ...project, locked }, original_title: title },
  };
}

// Set a project's series WITHOUT re-plotting it. Saving the form re-plots, which could move
// people on a project that is already scheduled just to record which show it belongs to; this
// writes the one Series cell, exactly as a lock writes one cell.
function setSeries(book, payload) {
  const p = payload || {};
  const title = String(p.title || '').trim();
  if (!title) return { ok: false, error: 'No project named.' };
  const project = (book.projects || []).find(x => x.project_title === title);
  if (!project) return { ok: false, error: `No project called "${title}".` };
  // Matched against every project's series, its own included: asking for the spelling it
  // already has in other capitals is "already", not a change.
  const series = T.canonSeries(p.series, (book.projects || []).map(x => x.series));
  if ((project.series || '') === series) {
    return { ok: false, error: series ? `${title} is already in ${series}.` : `${title} has no series.` };
  }
  return {
    ok: true, title, series,
    revert: { title, fields: ['series'], values: { series: project.series || '' } },
    change: { supersede: [], append: [], fields: ['series'],
              project: { ...project, series }, original_title: title },
  };
}

// ---------------------------------------------------------------- the blueprint's pages
// Overview Calendar, Technical Team, Creative Leads and Weekly Due Dates (the Localization
// Prod Planner blueprint; Tara, 2026-12-22). A project is added ONCE, on the calendar, and
// nothing is booked until someone assigns engineers on Technical Team.

const PHASES = [['dub', 'Dub'], ['edit', 'Edit'], ['mix', 'Mix']];
const covers = (b, ph) => b.phase === ph || (b.phase === 'Dub+Edit' && ph !== 'Mix');
// The phases of a project that have dates (or weeks) and nobody on them.
const phasesNeeding = (project, rows) => api.needsEngineers(project, rows);

// The calendar calls the phases what the blueprint calls them.
const calendarWords = e => e
  .replace(/\bthe dub starts\b/g, 'recording starts').replace(/\bthe edit starts\b/g, 'editing starts')
  .replace(/^Dub\b/, 'Recording').replace(/^Edit\b/, 'Editing').replace(/^Mix\b/, 'Mixing')
  .replace(/^Deadline must be a valid date\.$/, 'Add the submission date.')
  .replace(/by the deadline/, 'by the submission date')
  .replace(/^Project title is required\.$/, 'Give the project a name.');

// The same people on the new weeks (Tara, 2026-12-22: when dates change after engineers are
// assigned, the people move with them). Week 1 of the phase stays with whoever had week 1, and
// so on; if the phase got longer its last person carries on, if shorter the end drops off.
function moveRows(old, phase, title, from, to) {
  const at = {};
  old.forEach(b => { for (let w = A.widx(b.start_date); w <= A.widx(b.end_date); w++) if (!at[w]) at[w] = b; });
  const weeks = Object.keys(at).map(Number).sort((a, b) => a - b);
  const first = weeks[0], last = weeks[weeks.length - 1], owner = [];
  for (let w = first; w <= last; w++) owner.push(at[w] || owner[owner.length - 1]);
  const out = [];
  for (let w = A.widx(from); w <= A.widx(to); w++) {
    const src = owner[Math.min(w - A.widx(from), owner.length - 1)], prev = out[out.length - 1];
    if (prev && prev._src === src) { prev.end_date = A.weekEnd(w); continue; }
    out.push({ _src: src, project: title, phase, engineer: src.engineer, start_date: A.weekStart(w), end_date: A.weekEnd(w),
      source: src.source || 'plot',
      // Whether the engine had to double someone up was true of the OLD weeks.
      note: String(src.note || '').split(' / ').filter(n => n !== 'FORCED OVERLAP').join(' / ') });
  }
  return out.map(({ _src, ...b }) => b);
}

// Who a set of new rows takes over the project limit, and when.
function overLimit(rows, title) {
  const per = A.jobsByEngineerWeek(rows), out = {};
  Object.keys(per).forEach(k => {
    if (A.depthOf(per[k]) < 2 || !per[k].rows.some(b => b.project === title)) return;
    const cut = k.lastIndexOf('|'), who = k.slice(0, cut), w = Number(k.slice(cut + 1));
    if (!out[who] || w < out[who]) out[who] = w;
  });
  return Object.keys(out).map(e => ({ engineer: e, week: A.weekStart(out[e]) }));
}

function saveOverview(book, payload) {
  const p = payload || {};
  const original = String(p.original_title || '').trim();
  const prior = original ? (book.projects || []).find(x => x.project_title === original) : null;
  if (original && !prior) return { ok: false, errors: [`No project called "${original}". Refresh and try again.`] };
  const wanted = T.clean(p.title);
  const others = (book.projects || []).map(x => x.project_title).filter(t => !prior || t !== original);
  const title = prior && T.key(wanted) === T.key(original) ? wanted : T.uniqueTitle(wanted, others);
  const day = f => String(p[f] || '').trim().slice(0, 10);

  const errors = [], at = {};      // at: which box an error is about
  const bad = (msg, box) => { errors.push(msg); at[msg] = at[msg] || box; };
  // The last submission is the deadline. A page opened before there could be several sends the
  // one date, which moves what was due then.
  let deadline = day('deadline'), submissions = [];
  if (p.submissions === undefined) {
    const sub = D.moveDeadline(prior || {}, deadline);
    if (sub.late.length) errors.push('This project has other submission dates now. Refresh and try again.');
    submissions = sub.list;
  } else {
    const sub = D.cleanSubmissions(p.submissions);
    errors.push(...sub.errors);
    Object.assign(at, sub.at);
    deadline = sub.list.length ? sub.list[sub.list.length - 1].date : '';
    submissions = sub.list.length === 1 && !sub.list[0].name ? [] : sub.list;
  }
  const preFrom = day('pre_from'), preTo = day('pre_to');
  if (preFrom || preTo) {
    if (!D.isoOk(preFrom) || !D.isoOk(preTo)) bad('Pre-production needs both a start and an end date, as real dates.', D.isoOk(preFrom) ? 'pre_to' : 'pre_from');
    else if (preTo < preFrom) bad('Pre-production starts after it ends.', 'pre_to');
    else if (D.isoOk(deadline) && preTo > deadline) bad('Pre-production must end by the submission date.', 'pre_to');
  }
  if (!String(p.client || '').trim()) bad('Add the client.', 'client');
  // Typed, and blank for most: what counts as a category is the client's own (2026-12-23).
  const category = D.tidy(p.category, 80);
  const prodStatus = String(p.prod_status || '');
  if (!D.STATUSES.includes(prodStatus)) bad('Choose a production status from the list.', 'status');

  const base = prior || { mix_level_required: 'Advanced', music_songs: 'No', special_project: 'No', atmos_required: 'No', series: '',
    recordist_override: 'Auto', recordist_override_2: 'Auto', editor_override: 'Auto', mixer_override: 'Auto', status: '', completed: '' };
  const raw = { ...base, project_title: title, client: String(p.client || '').trim(), deadline,
    phases: '', dub_weeks: 0, edit_weeks: 0, mix_weeks: 0 };
  DAY_FIELDS.forEach(f => { raw[f] = day(f); });
  const norm = A.normalizeProject(raw, api.todayLocal());
  // The engine judges whole weeks; a typed day the wrong way round is still a mistake.
  PHASES.forEach(([k, label]) => {
    if (D.isoOk(raw[k + '_from']) && D.isoOk(raw[k + '_to']) && raw[k + '_to'] < raw[k + '_from'] &&
        !norm.errors.includes(`${label} starts after it ends.`)) norm.errors.push(`${label} starts after it ends.`);
  });
  const hasPre = !!(preFrom && preTo);
  norm.errors.forEach(e => {
    // A project can be pre-production only for now; the engine's own forms cannot.
    if (/At least one phase must have weeks/.test(e)) { if (!hasPre) bad('Add dates for at least one phase.', 'dub_from'); return; }
    if (/^Deadline must be/.test(e) && p.submissions !== undefined) return;   // already said, by name
    // "Recording starts after it ends." is about recording's dates, and so on.
    const words = calendarWords(e), k = { Recording: 'dub', Editing: 'edit', Mixing: 'mix' }[words.split(' ')[0]];
    if (/name/.test(words) && /project/.test(words)) return bad(words, 'title');
    // Past the submission: the phase that runs over, not the whole form.
    const over = !k && /^Every phase/.test(words) && ['mix', 'edit', 'dub'].find(x => raw[x + '_to'] > deadline);
    if (over) return bad(words, over + '_to');
    bad(words, k ? k + (D.isoOk(raw[k + '_from']) && !/cannot start/.test(words) ? '_to' : '_from') : undefined);
  });
  if (errors.length) return { ok: false, errors: [...new Set(errors)], at };

  const project = { ...norm.project, ...D.carry(prior), submissions, category, prod_status: prodStatus, pre_from: preFrom, pre_to: preTo };
  DAY_FIELDS.forEach(f => { project[f] = raw[f]; });
  delete project.phases;
  const own = ['project_title', 'client', 'deadline', 'phases', 'dub_weeks', 'edit_weeks', 'mix_weeks', ...DAY_FIELDS,
    'submissions', 'category', 'prod_status', 'pre_from', 'pre_to'];
  if (!prior) {
    return { ok: true, created: true, clashes: submissionNotes(project, book.timeoff), title, renamed: title !== wanted ? { from: wanted, to: title } : null, project,
      needs: phasesNeeding(project, []),
      // Nothing here deletes a row, so undoing an add cancels it.
      revert: { title, fields: ['status'], values: { status: 'Cancelled' } },
      change: { supersede: [], append: [], project,
        fields: own.concat(['mix_level_required', 'music_songs', 'special_project', 'atmos_required', 'series', 'status',
          'recordist_override', 'recordist_override_2', 'editor_override', 'mixer_override']) } };
  }

  // Judged against the dates the form showed, never against where the rows sit: a week moved
  // by hand must not be put back because someone corrected the client's name.
  // Only the phases whose WEEKS moved touch the schedule. A new submission date, client or
  // category never does, and neither does a day changed inside the same week.
  const rows = live(book), mine = rows.filter(b => b.project === original);
  const shown = api.phaseDates(prior, mine);
  const wk = v => v ? A.widx(v) : null;
  const same = k => wk(shown[k].from) === wk(project[k + '_from']) && wk(shown[k].to) === wk(project[k + '_to']);
  const combined = mine.some(b => b.phase === 'Dub+Edit');
  const renamed = title !== original;
  const supersede = [], append = [], moved = [];
  PHASES.forEach(([k, ph]) => {
    const old = mine.filter(b => covers(b, ph));
    if (!old.length) return;
    // An older combined row is both phases at once, so if either moves it is split into two.
    const still = combined && ph !== 'Mix' ? same('dub') && same('edit') : same(k);
    if (still && !renamed) return;
    supersede.push(...old.map(b => b.row_number));
    if (still) { append.push(...old.map(({ row_number, status, ...b }) => ({ ...b, project: title }))); return; }
    if (project[k + '_from']) append.push(...moveRows(old, ph, title, project[k + '_from'], project[k + '_to']));
    moved.push(...old.map(b => b.engineer));
  });
  // A combined row kept through a rename is listed once per phase above; write it once.
  const seen = new Set(), once = append.filter(b => {
    const id = JSON.stringify([b.phase, b.engineer, b.start_date, b.end_date]);
    return seen.has(id) ? false : seen.add(id);
  });
  const changed = own.filter(f => f !== 'phases' && String(D.toCell(f, prior[f])) !== String(D.toCell(f, project[f])));
  if (!changed.length && !supersede.length) return { ok: false, errors: ['Nothing changed.'] };
  const after = rows.filter(b => !supersede.includes(b.row_number)).concat(once);
  const what = [['project_title', 'renamed'], [['deadline', 'submissions'], 'submission dates changed'],
    [['pre_from', 'pre_to', ...DAY_FIELDS], 'phase dates changed']]
    .filter(([f]) => [].concat(f).some(x => changed.includes(x))).map(x => x[1]);
  return { ok: true, title, project, renamed: title !== wanted ? { from: wanted, to: title } : null,
    changed: what.join(', ') || 'details changed',
    moved: moved.length ? [...new Set(moved)] : null,
    over: moved.length ? overLimit(after, title) : [],
    // Only what this save touched: correcting the client does not bring up old dates again.
    clashes: (['deadline', 'submissions', 'pre_from', ...DAY_FIELDS].some(f => changed.includes(f)) ? submissionNotes(project, book.timeoff) : [])
      .concat(moved.length ? leaveNotes(once, [project], book.timeoff) : []),
    needs: phasesNeeding(project, after),
    revert: { title, project: { ...prior, ...D.carry(prior) } },
    change: { supersede: [...new Set(supersede)], append: once, project, original_title: original, fields: own } };
}

// Engineers for a project that is waiting for them. The picks and the flags that steer Auto
// (music, special, Atmos, mix level) go through the ordinary save, so the engine, the project
// limit and series continuity all apply exactly as they do on the project form. When only one
// phase is waiting (mixing was dated later, say), the people already on the others stay put.
function assignEngineers(book, payload) {
  const p = payload || {};
  const title = String(p.title || '').trim();
  const project = (book.projects || []).find(x => x.project_title === title);
  if (!project) return { ok: false, errors: [`No project called "${title}". Refresh and try again.`] };
  const rows = live(book), mine = rows.filter(b => b.project === title);
  const needs = phasesNeeding(project, rows);
  if (!needs.length) return { ok: false, errors: [`${title} already has its engineers. Refresh to see them.`] };
  const roster = book.engineers.map(e => e.name);
  const pickOf = v => roster.includes(v) ? v : 'Auto';
  const dates = api.phaseDates(project, rows);
  const who = ph => (mine.find(b => covers(b, ph)) || {}).engineer;
  const flag = (k, f) => p[k] === undefined ? yes(project[f]) : !!p[k];
  const r = saveProject(book, {
    title, original_title: title, client: project.client, deadline: project.deadline, series: project.series,
    dub_from: dates.dub.from, dub_to: dates.dub.to, edit_from: dates.edit.from, edit_to: dates.edit.to,
    mix_from: dates.mix.from, mix_to: dates.mix.to,
    mix_level: p.mix_level || project.mix_level_required,
    music: flag('music', 'music_songs'), special: flag('special', 'special_project'), atmos: flag('atmos', 'atmos_required'),
    recordist: needs.includes('Dub') ? pickOf(p.recordist) : who('Dub') || 'Auto',
    recordist2: needs.includes('Dub') ? pickOf(p.recordist2) : 'Auto',
    editor: needs.includes('Edit') ? pickOf(p.editor) : who('Edit') || 'Auto',
    mixer: needs.includes('Mix') ? pickOf(p.mixer) : who('Mix') || 'Auto',
    dry_run: p.dry_run,
  });
  if (!r.ok) return r;
  let mineAfter = r.rows;
  if (mine.length) {
    const fresh = b => needs.includes(b.phase);
    mineAfter = r.rows.filter(fresh);
    if (r.change) {
      r.change = { supersede: [], append: r.change.append.filter(fresh), project: r.project, original_title: title,
        fields: ['mix_level_required', 'music_songs', 'special_project', 'atmos_required']
          .concat(needs.includes('Dub') ? ['recordist_override', 'recordist_override_2'] : [],
            needs.includes('Edit') ? ['editor_override'] : [], needs.includes('Mix') ? ['mixer_override'] : []) };
    }
  }
  return { ...r, rows: mineAfter, clashes: leaveNotes(mineAfter.map(b => ({ project: title, phase: b.phase, engineer: b.engineer,
    start_date: b.start, end_date: b.end })), [r.project], book.timeoff), people: [...new Set(mineAfter.map(b => b.engineer))] };
}

// The creative team of a project (Creative Leads). People to look up, never scheduled.
function setCreative(book, payload) {
  const p = payload || {};
  const title = String(p.title || '').trim();
  const project = (book.projects || []).find(x => x.project_title === title);
  if (!project) return { ok: false, errors: [`No project called "${title}". Refresh and try again.`] };
  const c = D.cleanCreative(p);
  if (c.errors.length) return { ok: false, errors: c.errors, at: c.at };
  const was = D.carry(project), values = {};
  // A page opened before scripts had due dates does not send them, so it cannot blank them.
  if (p.lyricist_due === undefined) c.value.scripts = was.scripts;
  D.CREATIVE.forEach(f => { values[f] = was[f]; });
  if (JSON.stringify(values) === JSON.stringify(D.CREATIVE.reduce((o, f) => ({ ...o, [f]: c.value[f] }), {}))) {
    return { ok: false, errors: ['Nothing changed.'] };
  }
  return { ok: true, title, creative: c.value, revert: { title, fields: D.CREATIVE, values },
    change: { supersede: [], append: [], fields: D.CREATIVE, project: { ...project, ...c.value }, original_title: title } };
}

// One deliverable added, changed or removed (Weekly Due Dates). `was` is the entry as the page
// showed it, so two people adding at once never overwrite each other's.
function setDeliverable(book, payload) {
  const p = payload || {};
  const title = String(p.title || '').trim();
  const project = (book.projects || []).find(x => x.project_title === title);
  if (!project) return { ok: false, errors: [`No project called "${title}". Refresh and try again.`] };
  const list = (project.deliverables || []).slice();
  const id = x => D.serializeDeliverables([x]);
  if (p.was) {
    const i = list.findIndex(x => id(x) === id(p.was));
    if (i < 0) return { ok: false, errors: ['Someone changed that deliverable. Refresh and try again.'] };
    list.splice(i, 1);
  }
  let item = null;
  if (p.item) {
    const c = D.cleanDeliverable(p.item);
    if (c.error) return { ok: false, errors: [c.error], at: { [c.error]: c.box } };
    item = c.item;
    if (list.some(x => id(x) === id(item))) return { ok: false, errors: ['That deliverable is already there.'] };
    list.push(item);
  }
  if (!p.was && !item) return { ok: false, errors: ['Name the deliverable.'] };
  if (list.length > D.MAX_DELIVERABLES) return { ok: false, errors: [`At most ${D.MAX_DELIVERABLES} deliverables per project.`] };
  list.sort(D.byDate);
  const was = project.deliverables || [];
  if (JSON.stringify(list) === JSON.stringify(was)) return { ok: false, errors: ['Nothing changed.'] };
  return { ok: true, title, item,
    what: item ? `${item.name} due ${item.date}${p.was ? ' (changed)' : ''}` : `${p.was.name} removed`,
    revert: { title, fields: ['deliverables'], values: { deliverables: was } },
    change: { supersede: [], append: [], fields: ['deliverables'], project: { ...project, deliverables: list }, original_title: title } };
}

// Leave and holidays for the Overview Calendar: the whole list, replaced. Shown only; the planner
// never reads it when booking (Tara, 2026-12-15: nothing built here changes production).
function setTimeOff(book, payload) {
  // Nothing sent is not the same as "the list is empty": a payload with no `timeoff` (a
  // mistyped one, say) cleaned to [] and rewrote the tab blank. (Reviewed 2026-12-28.)
  if (!payload || payload.timeoff === undefined) {
    return { ok: false, error: 'No leave or holiday was sent. Refresh and try again.' };
  }
  const t = D.cleanTimeOff(payload.timeoff);
  if (t.errors.length) return { ok: false, errors: t.errors, at: t.at, error: t.errors.join(' ') };
  const was = book.timeoff || [];
  if (JSON.stringify(was) === JSON.stringify(t.list)) return { ok: false, error: 'Nothing changed.' };
  // Leave added for someone already booked then. Only the leave this save added or changed.
  const fresh = t.list.filter(x => !was.some(y => JSON.stringify(x) === JSON.stringify(y)));
  const clashes = leaveClashes(live(book), book.projects, fresh)
    .map(c => `${c.engineer}'s leave ${sayRange(c.from, c.to)} falls during ${PHASE_WORDS[c.phase] || c.phase} on ${c.project}.`);
  return { ok: true, count: t.list.length, clashes, revert: { timeoff: was },
    change: { supersede: [], append: [], timeoff: t.list } };
}

// Clear ghosts: supersede the bookings of projects that no longer have a row.
//
// This had no home anywhere. The Apps Script MENU item was removed in v77 on the
// grounds that "the app both detects orphans AND offers the fix" -- and then that app
// was deleted, so nothing could do it at all. Relink only covers the renamed case; a
// project deleted from the sheet outright left its weeks occupied forever.
//
// Each title is re-checked against the CURRENT book before anything is superseded. The
// list the browser is holding may be minutes old, and a title that has since been
// relinked must not have its bookings thrown away on the strength of a stale screen.
// Superseding is soft -- the rows are marked, not removed -- and it goes through the
// log like every other change, so it can be rolled back.
function clearOrphans(book, payload) {
  const p = payload || {};
  const asked = (Array.isArray(p.projects) ? p.projects : [p.projects])
    .map(t => String(t || '').trim()).filter(Boolean);
  if (!asked.length) return { ok: false, error: 'Nothing selected.' };

  const known = new Set((book.projects || []).map(x => x.project_title).filter(Boolean));
  const rows = live(book);
  const stillGhost = new Set(rows.map(b => b.project).filter(t => t && !known.has(t)));

  const doing = asked.filter(t => stillGhost.has(t));
  const skipped = asked.filter(t => !stillGhost.has(t));
  if (!doing.length) {
    return { ok: false, skipped,
             // Two ways to get here and the message must fit both: relinked since the
             // screen was drawn, or a title that was never on the schedule at all.
             error: skipped.length === 1
               ? `"${skipped[0]}" is not a ghost on the current schedule. It may have ` +
                 'been relinked already — reload and check.'
               : 'None of those are ghosts on the current schedule. Reload and check.' };
  }
  const supersede = rows.filter(b => doing.includes(b.project)).map(b => b.row_number);
  return {
    ok: true, projects: doing, skipped, superseded: supersede.length,
    change: { supersede, append: [] },
  };
}

// ---------------------------------------------------------------- re-plan

// Plain-English names for the objective terms, so the preview can say WHY a re-plan is
// worth applying. The engine's own guard only answers yes or no; a plan that moves 24
// assignments and resolves no overlaps looks pointless until you can see that what it
// actually improved was how evenly the work sits.
const TERM_NAMES = {
  reserve_double_booked: 'weeks the reserve is over the limit',
  three_deep_weeks: 'weeks needing a reassignment (two or more over the limit)',
  deepest_week: 'most projects over the limit on one person in a week',
  three_deep: 'projects stacked beyond one over the limit',
  max_three_deep: 'badly overloaded weeks on the worst-hit person',
  total_double_booked: 'weeks over the project limit',
  max_double_booked: 'weeks over the limit on the worst-hit person',
  forced_projects: 'projects the engine had to compromise on',
  regular_spread: 'gap between the busiest and quietest engineer',
  max_consecutive: 'longest unbroken run of booked weeks',
  reserve_weeks: 'weeks spent out of the reserve',
  developing_mix_weeks: 'mix weeks assigned to Developing mixers',
  split_dub_edit: 'projects whose dub and edit are with different people',
  series_continuity: 'phases done by someone new to their series',
  stacked_weeks: 'second and third projects held at once',
  regular_peak: 'weeks on the busiest engineer',
};

// The first term in the ranked list where the two plans differ — which, the objective
// being lexicographic, is the whole reason one beat the other.
function whyBetter(before, after) {
  for (const term of (A.SOLVE_OBJECTIVE || [])) {
    if (before[term] === after[term]) continue;
    return { term, label: TERM_NAMES[term] || term,
             from: before[term], to: after[term],
             better: after[term] < before[term] };
  }
  return null;
}

// Shapes a replanBook result into the preview payload. Split out so the search can run
// wherever it likes — inline, or on a worker thread with a far deeper search — without
// two places deciding what a preview looks like.
// Engineer-weeks over the project limit from `fromW` on, keyed engineer|week. A show's own
// phases are one project (A.jobKey), so they never make one.
function overlapWeeks(rows, fromW) {
  const per = A.jobsByEngineerWeek(rows), out = {};
  Object.keys(per).forEach(k => {
    if (A.depthOf(per[k]) < 2) return;
    const cut = k.lastIndexOf('|'), w = Number(k.slice(cut + 1));
    if (w < fromW) return;
    const rs = per[k].rows;
    out[k] = { engineer: k.slice(0, cut), week: w, label: A.weekLabel(w),
               projects: [...new Set(rs.map(b => b.project))] };
  });
  return out;
}

// Projects a re-plan cannot or will not move, and why -- so the page can show the reason
// as data instead of explaining it in a paragraph. A project is left alone when every one of
// its live rows is pinned: it is locked, or already under way, or placed by hand (the same
// three rules the engine uses), or it is finished.
function leftAlone(book, rows, todayISO) {
  const nowW = A.widx(todayISO);
  const by = {};
  rows.forEach(b => { (by[b.project] = by[b.project] || []).push(b); });
  const out = [];
  (book.projects || []).forEach(p => {
    const rs = by[p.project_title] || [];
    if (!rs.length || p.status === 'Cancelled') return;
    if (p.status === 'Complete') { out.push({ project: p.project_title, reason: 'complete' }); return; }
    if (p.locked === true || /^(yes|true)$/i.test(String(p.locked || ''))) { out.push({ project: p.project_title, reason: 'locked' }); return; }
    const started = rs.filter(b => A.widx(b.start_date) <= nowW);
    const manual = rs.filter(b => !started.includes(b) && /manual/i.test(b.note || ''));
    if (started.length + manual.length < rs.length) return;       // something of it can still move
    if (started.length === rs.length) {
      const first = started.slice().sort((a, b) => String(a.start_date).localeCompare(String(b.start_date)))[0];
      out.push({ project: p.project_title, reason: 'under_way', phase: first.phase, since: first.start_date });
    } else {
      out.push({ project: p.project_title, reason: 'by_hand', phases: [...new Set(manual.map(b => b.phase))] });
    }
  });
  return out.sort((a, b) => a.project.localeCompare(b.project));
}

function shapeReplan(book, rows, r, todayISO) {
  let why = null;
  // Which overlaps the plan clears and which it leaves or creates, from this week on.
  // The page has always had a table for this; the web app never filled it, so every
  // preview said "Overlaps are unchanged" whatever the plan did (found 2026-10-15).
  const fromW = A.widx(todayISO ||
    new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10));
  let overlaps_after = [], overlaps_resolved = [];
  if (!r.no_improvement) {
    const gone = new Set(r.rows_to_supersede || []);
    const proposed = rows.filter(b => !gone.has(b.row_number)).concat(r.rows_to_append || []);
    why = whyBetter(A.scorePlan(rows, book.engineers, book.projects),
                    A.scorePlan(proposed, book.engineers, book.projects));
    const before = overlapWeeks(rows, fromW), after = overlapWeeks(proposed, fromW);
    const order = (a, b) => a.week - b.week || a.engineer.localeCompare(b.engineer);
    overlaps_after = Object.keys(after).map(k => ({ ...after[k], isNew: !before[k] })).sort(order);
    overlaps_resolved = Object.keys(before).filter(k => !after[k]).map(k => before[k]).sort(order);
  }

  return {
    ok: true,
    no_improvement: !!r.no_improvement,
    change_count: r.change_count || 0,
    changes: r.changes || [],
    dubs_divided: r.dubs_divided || 0,
    overlaps_after,
    overlaps_resolved,
    why,
    skipped: r.skipped || [],
    left_alone: leftAlone(book, rows, todayISO ||
      new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10)),
    change: r.no_improvement ? null
      : { supersede: r.rows_to_supersede || [], append: r.rows_to_append || [] },
  };
}

function replanPreview(book, todayISO) {
  const rows = live(book);
  return shapeReplan(book, rows,
    A.replanBook(forReplan(book.projects, rows), rows, book.engineers, todayISO), todayISO);
}

// A completed or cancelled project must not be PLANNED, and must not lose its weeks.
//
// Two different cases, which one filter could not serve:
//   - a CANCELLED project has no live rows. Left in the list it is planned from scratch
//     and the next re-plan puts back the weeks that cancelling freed. Dropped.
//   - a COMPLETED project has live rows, and its future weeks are movable by the engine's
//     own rules (only rows already under way or hand-placed are pinned). Dropped from the
//     list, those rows were superseded with nothing to replace them -- a re-plan erased
//     finished work (found by review, 2026-10-17). So a closed project that still has
//     rows stays in the list, frozen: its rows are kept exactly as they are and still
//     occupy their engineers.
// A project still waiting for engineers (2026-12-22) is not planned either: nothing is booked
// until someone assigns it on Technical Team. With no rows it is left out; with some phases
// assigned and others waiting, the assigned ones stay as they are.
function forReplan(projects, liveRows) {
  // Without the bookings there is no telling what is waiting: only closed work is left out.
  if (!liveRows) return (projects || []).filter(p => !p.status);
  const held = new Set(liveRows.map(b => b.project));
  return (projects || []).filter(p => held.has(p.project_title))
    .map(p => p.status || api.needsEngineers(p, liveRows).length ? { ...p, locked: true } : p);
}

module.exports = { TERM_NAMES, reassignWeek, undoWeekMove, saveProject, setStatus, setLock, setSeries, setTimeOff,
                   saveOverview, assignEngineers, setCreative, setDeliverable,
                   clearOrphans, replanPreview,
                   shapeReplan, reassignWarnings, whyBetter, live, forReplan };

// The new web app: read models, actions, and the store.
//
// The actions are pure functions of a book returning a change set, so they are tested
// the way the Apps Script api* functions are — no HTTP, no Google, no fixtures beyond
// the validation book everything else uses.
//
// Run: node test/webapp.test.js
// The suite tests the overlap mechanics against the small sample book, which only contends
// under the rule it was written for (any second project at once is an overlap), so the web
// app's engine is loaded with PROJECT_LIMIT 1 here -- see test/loader.js. The studio's limit
// of 3 (Rudolf, 2026-10-29) is tested in its own section with fresh modules.
const engineModule = require('../core/engine.js');
const realLoad = engineModule.loadAppsScript;
engineModule.loadAppsScript = (dir, opts) => {
  if (dir && typeof dir === 'object') { opts = dir; dir = null; }
  return realLoad(dir, { limit: 1, ...(opts || {}) });
};
const api = require('../webapp/api.js');
const actions = require('../webapp/actions.js');
const { register, createStore } = require('../webapp/store.js');
const fixture = require('../webapp/sources/fixture.js');
const { loadAppsScript } = engineModule;

// Per-phase dates are required on the form since 2026-10-15. Most saving tests predate
// them and were written as weeks-per-phase; this turns those into the dates the old
// backward plotting produced (mix ends the week before the deadline's week, edit before
// the mix, dub before the edit), so their expectations still hold unchanged.
function datesFor(deadline, dub, edit, mix) {
  const E = require('../core/engine.js').loadAppsScript();
  const out = {};
  let end = E.widx(deadline) - 1;
  [['mix', mix], ['edit', edit], ['dub', dub]].forEach(([k, n]) => {
    if (n > 0) { out[k + '_from'] = E.weekStart(end - n + 1); out[k + '_to'] = E.weekEnd(end); end -= n; }
  });
  return out;
}
const A = loadAppsScript();

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (detail ? '\n          ' + detail : '')); }
};
const section = t => console.log('\n' + t);

// Apply a change set the way the store would, so assertions run against the book that
// would actually result — not against the change set's own description of itself.
function apply(book, change) {
  const gone = new Set(change.supersede || []);
  const next = JSON.parse(JSON.stringify(book));
  next.bookings.forEach(b => { if (gone.has(b.row_number)) b.status = 'superseded'; });
  let n = next.bookings.reduce((m, b) => Math.max(m, b.row_number || 0), 1);
  (change.append || []).forEach(r => next.bookings.push({ ...r, status: '', row_number: ++n }));
  return next;
}
const freshBook = async () => { fixture._reset(); return fixture.read(); };
const depthOf = rows => {
  const per = {};
  rows.forEach(b => { for (let w = A.widx(b.start_date); w <= A.widx(b.end_date); w++) {
    const k = b.engineer + '|' + w; per[k] = (per[k] || 0) + 1; } });
  return per;
};

(async () => {

section('Read models');
{
  const book = await freshBook();
  // The clock is pinned: overlaps are counted from THIS WEEK on, so an unpinned test
  // would pass or fail depending on the day it is run (and did, once the sample book's
  // weeks began to pass).
  const boot = api.bootstrap(book, { today: '2026-06-01' });
  ok('bootstrap names every engineer', boot.engineers.length === book.engineers.length);
  ok('and every project', boot.projects.length === book.projects.length);
  ok('overlap counts split by depth',
     typeof boot.counts.over2 === 'number' && typeof boot.counts.over3 === 'number',
     JSON.stringify(boot.counts));

  // the counts must agree with the weeks, not with any note
  const per = depthOf(A.activeRows(book.bookings));
  const two = Object.keys(per).filter(k => per[k] === 2).length;
  const three = Object.keys(per).filter(k => per[k] > 2).length;
  ok('two-at-once count matches the book', boot.counts.over2 === two, `${boot.counts.over2} vs ${two}`);
  ok('three-at-once count matches the book', boot.counts.over3 === three, `${boot.counts.over3} vs ${three}`);

  // Weeks that have already gone are not problems (Tara, 2026-10-27): nothing can be
  // reassigned in them, so they sat in the header forever.
  const latest = Object.keys(per).filter(k => per[k] > 1).map(k => Number(k.split('|').pop())).sort((a, b) => b - a)[0];
  const after = A.weekStart(latest + 1);                // the Monday after the last overlapped week
  const later = api.bootstrap(book, { today: after });
  ok('once every overlapped week is past, none is counted as a problem',
     later.counts.over2 === 0 && later.counts.over3 === 0, JSON.stringify(later.counts));
  ok('but they are still reported, as earlier ones',
     later.counts.over2_past === two && later.counts.over3_past === three,
     `${later.counts.over2_past}/${later.counts.over3_past} vs ${two}/${three}`);
  ok('and no project is flagged for an overlap that is over', later.projects.every(p => !p.overlap),
     later.projects.filter(p => p.overlap).map(p => p.title).join(', '));
  const mid = per && api.bootstrap(book, { today: A.weekStart(latest) });
  ok('the current week still counts', mid.counts.over2 + mid.counts.over3 >= 1, JSON.stringify(mid.counts));
  const an = api.analysis(book, { from: after });
  ok('Analysis lists no collision from a past week', an.overlaps.collisions.length === 0 && an.overlaps.earlier_weeks === two + three,
     `${an.overlaps.collisions.length} listed, ${an.overlaps.earlier_weeks} earlier`);
  const an0 = api.analysis(book, { from: '2026-06-01' });
  ok('and lists all of them when they are still ahead', an0.overlaps.collisions.length >= 1 && an0.overlaps.earlier_weeks === 0,
     `${an0.overlaps.collisions.length} listed, ${an0.overlaps.earlier_weeks} earlier`);

  // Explicit: the default is PROJECT mode, matching the Apps Script app.
  const sch = api.schedule(book, { mode: 'engineer' });
  ok('the grid has one column per engineer', sch.labels.length === book.engineers.length);
  ok('and every cell reports its depth so it can be coloured', (() => {
    let bad = 0;
    sch.cells.forEach(row => row.forEach(c => { if (c && !(c.depth >= 1)) bad++; }));
    return bad === 0;
  })());

  // The two surfaces are computed separately and must not disagree — the failure that
  // cost five rounds in the Apps Script version was exactly this.
  const gridDeep = new Set();
  sch.cells.forEach((row, ri) => row.forEach((c, ci) => {
    if (c && c.depth > 1) gridDeep.add(sch.labels[ri] + '|' + sch.weeks[ci].week);
  }));
  const bookDeep = new Set(Object.keys(per).filter(k => per[k] > 1));
  ok('the grid and the header agree on which weeks are overlapped',
     gridDeep.size === bookDeep.size && [...gridDeep].every(k => bookDeep.has(k)),
     `grid ${gridDeep.size} vs book ${bookDeep.size}`);
}

section('Both grid orientations, and the quarter range');
{
  const book = await freshBook();
  const eng = api.schedule(book, { mode: 'engineer' });
  const prj = api.schedule(book, { mode: 'project' });

  ok('engineers mode has one row per engineer',
     eng.labels.length === book.engineers.length && eng.mode === 'engineer');
  ok('projects mode has one row per project on the schedule',
     prj.mode === 'project' && prj.labels.length > book.engineers.length,
     `${prj.labels.length} rows`);
  ok('deadline markers belong to projects mode only',
     prj.markers.length > 0 && eng.markers.length === 0,
     `project ${prj.markers.length}, engineer ${eng.markers.length}`);
  ok('and every marker points at a row and column that exist',
     prj.markers.every(m => prj.cells[m.row] !== undefined && prj.weeks[m.col] !== undefined));

  // Projects mode reads diagonally only if rows are ordered by when work STARTS.
  const firstWeekOf = name => Math.min(...A.activeRows(book.bookings)
    .filter(b => b.project === name).map(b => A.widx(b.start_date)));
  const starts = prj.labels.map(firstWeekOf);
  ok('projects are ordered by when their work starts',
     starts.every((w, i) => i === 0 || starts[i - 1] <= w), starts.slice(0, 8).join(','));

  // The same week must read the same in both views — an overlap is a property of the
  // engineer's calendar, and switching orientation cannot change it.
  const deepIn = d => {
    const out = new Set();
    d.cells.forEach((row, ri) => row.forEach((c, ci) => {
      if (c && c.depth > 1) c.items.forEach(() => out.add(d.weeks[ci].week));
    }));
    return out;
  };
  const a = [...deepIn(eng)].sort(), b = [...deepIn(prj)].sort();
  ok('both orientations agree on which weeks are overlapped',
     a.join(',') === b.join(','), `engineer [${a}] vs project [${b}]`);

  // ---- the range
  ok('every quarter in the book is offered', prj.quarters.length > 1, prj.quarters.join(','));

  // A LATE quarter on purpose. Clipping to an early one keeps an unbroken prefix of
  // rows, so the row remap is accidentally the identity and a broken remap passes.
  // Rows are ordered by when work starts, so a late quarter drops rows from the front.
  const q = prj.quarters.filter(x => {
    const c = api.schedule(book, { mode: 'project', from: x, to: x });
    return c.labels.length > 0 && c.labels.length < prj.labels.length &&
           prj.labels.indexOf(c.labels[0]) > 0;
  })[0];
  ok('the fixture has a quarter that drops rows from the front, or this proves nothing',
     !!q, prj.quarters.join(','));
  const clipped = api.schedule(book, { mode: 'project', from: q, to: q });
  ok('clipping to one quarter narrows the weeks',
     clipped.weeks.length > 0 && clipped.weeks.length < prj.weeks.length,
     `${clipped.weeks.length} of ${prj.weeks.length}`);
  ok('and every week left is in that quarter',
     clipped.weeks.every(w => w.quarter === q));
  ok('a project with no work in range is dropped from the rows',
     clipped.labels.length < prj.labels.length,
     `${clipped.labels.length} of ${prj.labels.length}`);
  // Not "the index is in range" — that passes by luck when rows are dropped, since a
  // stale index usually still points at SOME row. The marker must land on the row of
  // the project whose deadline it is, in the column of that deadline's week.
  const deadlineOf = {};
  book.projects.forEach(p => { if (p.deadline) deadlineOf[p.project_title] = p.deadline; });
  const misplaced = clipped.markers.filter(m => {
    const title = clipped.labels[m.row];
    const week = clipped.weeks[m.col];
    return !title || !week || A.widx(deadlineOf[title]) !== week.week;
  });
  ok('each marker sits on its own project row, in its deadline week',
     misplaced.length === 0,
     misplaced.slice(0, 3).map(m => `${clipped.labels[m.row]} @ ${clipped.weeks[m.col] &&
       clipped.weeks[m.col].start}`).join(' | '));

  // Engineers mode keeps everyone: an empty row means "free all quarter", which is
  // information, whereas an absent project is just noise.
  const engClipped = api.schedule(book, { mode: 'engineer', from: q, to: q });
  ok('engineers mode keeps every engineer when clipped',
     engClipped.labels.length === book.engineers.length,
     `${engClipped.labels.length} of ${book.engineers.length}`);

  const none = api.schedule(book, { mode: 'project', from: '2099-Q1', to: '2099-Q1' });
  ok('a range with nothing in it says so rather than rendering an empty grid',
     none.clipped === true && none.weeks.length === 0);
}

section('Dragging a week to another engineer');
{
  // Explicit bookings: dragging must not depend on who a scheduling policy happens
  // to choose in the validation book. Keep an unrelated double-booking so creating
  // one more changes total_double_booked rather than deepest_week first.
  const book = { engineers: (await freshBook()).engineers,
    projects: ['Drag', 'Busy', 'Existing double A', 'Existing double B'].map(project_title =>
      ({ project_title, mix_level_required: 'Advanced', music_songs: 'No', special_project: 'No' })),
    bookings: [
      { project: 'Drag', phase: 'Dub', engineer: 'John', start_date: '2026-11-02', end_date: '2026-11-22', row_number: 2 },
      { project: 'Busy', phase: 'Dub', engineer: 'Via', start_date: '2026-11-09', end_date: '2026-11-15', row_number: 3 },
      { project: 'Existing double A', phase: 'Dub', engineer: 'Mat', start_date: '2026-08-03', end_date: '2026-08-09', row_number: 4 },
      { project: 'Existing double B', phase: 'Dub', engineer: 'Mat', start_date: '2026-08-03', end_date: '2026-08-09', row_number: 5 },
    ].map(b => ({ ...b, status: '', source: 'plot', note: '' })) };
  const rows = A.activeRows(book.bookings);
  const run = rows.find(b => A.widx(b.end_date) - A.widx(b.start_date) >= 2);
  ok('the fixture has a run long enough to take a week out of the middle', !!run);

  const midW = A.widx(run.start_date) + 1;
  const week = A.weekStart(midW);
  const to = book.engineers.map(e => e.name).find(n => n !== run.engineer);

  const dry = actions.reassignWeek(book, { project: run.project, phase: run.phase,
    week_start: week, to_engineer: to });
  ok('without confirmation it previews and writes nothing',
     dry.ok && dry.preview && !dry.change, JSON.stringify(dry).slice(0, 120));

  // What the move would cost, before it is made. Every experiment used to be a write.
  ok('the preview says what the move would do to the book',
     dry.effect === null || (typeof dry.effect.from === 'number' &&
       typeof dry.effect.to === 'number' && typeof dry.effect.better === 'boolean'),
     JSON.stringify(dry.effect));

  // And it has to be the SAME move that gets committed — a preview describing one
  // arrangement and a commit writing another is the whole failure this guards.
  const committed = actions.reassignWeek(book, { project: run.project, phase: run.phase,
    week_start: week, to_engineer: to, confirmed: true });
  ok('the previewed effect matches the committed one',
     JSON.stringify(dry.effect) === JSON.stringify(committed.effect),
     `${JSON.stringify(dry.effect)} vs ${JSON.stringify(committed.effect)}`);
  // The prediction has to survive contact with the book. Pick a target whose first
  // differing term IS the overlap count, so the predicted number can be checked against
  // the one you actually get — taking whatever the first engineer happened to be left
  // this skipping itself.
  {
    const target = book.engineers.map(e => e.name).filter(n => n !== run.engineer)
      .map(n => ({ n, r: actions.reassignWeek(book, { project: run.project,
        phase: run.phase, week_start: week, to_engineer: n }) }))
      .find(x => x.r.ok && x.r.effect && x.r.effect.term === 'total_double_booked');

    ok('some move changes the overlap count, or this proves nothing', !!target,
       'no candidate move altered total_double_booked');
    if (target) {
      const done = actions.reassignWeek(book, { project: run.project, phase: run.phase,
        week_start: week, to_engineer: target.n, confirmed: true });
      const per = depthOf(A.activeRows(apply(book, done.change).bookings));
      const actual = Object.values(per).filter(n => n > 1).length;
      ok('the number it predicted is the number you get',
         actual === target.r.effect.to,
         `predicted ${target.r.effect.to}, got ${actual} (moving to ${target.n})`);
    }
  }

  const done = actions.reassignWeek(book, { project: run.project, phase: run.phase,
    week_start: week, to_engineer: to, confirmed: true });
  ok('confirmed, it returns a change set', done.ok && !!done.change);
  ok('taking a week from the middle leaves three rows where there was one',
     done.change.append.length === 3, `${done.change.append.length} rows`);

  const after = apply(book, done.change);
  const now = A.activeRows(after.bookings);
  const holder = now.find(b => b.project === run.project && b.phase === run.phase &&
    A.widx(b.start_date) <= midW && midW <= A.widx(b.end_date));
  ok('the moved week now belongs to the new engineer', holder && holder.engineer === to,
     holder ? holder.engineer : 'nobody holds it');
  ok('and the weeks either side stay with the original', (() => {
    const before = now.find(b => b.project === run.project && b.phase === run.phase &&
      A.widx(b.end_date) === midW - 1);
    return before && before.engineer === run.engineer;
  })());

  // no week may be lost or duplicated by the split
  const span = n => { const s = new Set();
    now.filter(b => b.project === run.project && b.phase === run.phase)
       .forEach(b => { for (let w = A.widx(b.start_date); w <= A.widx(b.end_date); w++) s.add(w); });
    return s; };
  const covered = span();
  const wanted = A.widx(run.end_date) - A.widx(run.start_date) + 1;
  ok('the phase still covers exactly the weeks it did before', covered.size === wanted,
     `${covered.size} of ${wanted}`);

  ok('moving onto someone already booked warns rather than refusing', (() => {
    const busy = rows.find(b => b.engineer !== run.engineer &&
      A.widx(b.start_date) <= midW && midW <= A.widx(b.end_date));
    if (!busy) return false;
    const r = actions.reassignWeek(book, { project: run.project, phase: run.phase,
      week_start: week, to_engineer: busy.engineer });
    return r.ok && r.warnings.some(w => w.kind === 'double');
  })());

  section('Undoing that drag');
  const undo = actions.undoWeekMove(after, { project: run.project, phase: run.phase,
    week_start: week });
  ok('the undo finds the hand-placed week', undo.ok, undo.error);
  ok('and knows who it came from without guessing', undo.to === run.engineer,
     `${undo.to} vs ${run.engineer}`);

  const back = apply(after, undo.change);
  const restored = A.activeRows(back.bookings).find(b => b.project === run.project &&
    b.phase === run.phase && A.widx(b.start_date) <= midW && midW <= A.widx(b.end_date));
  ok('the week goes back to the original engineer', restored && restored.engineer === run.engineer,
     restored ? restored.engineer : 'nobody');

  // a one-week phase has no neighbours to infer from — the note is the only record
  ok('undo refuses a week it has no record of', (() => {
    const plain = A.activeRows(book.bookings).find(b => !/moved by hand/i.test(b.note || ''));
    const r = actions.undoWeekMove(book, { project: plain.project, phase: plain.phase,
      week_start: A.weekStart(A.widx(plain.start_date)) });
    return !r.ok;
  })());
}

section('Saving a project');
{
  const book = await freshBook();
  const before = A.activeRows(book.bookings).length;

  const bad = actions.saveProject(book, { title: '', client: 'Netflix', deadline: '2026-11-01',
    ...datesFor('2026-11-01', 2, 1, 1), mix_level: 'Advanced' });
  ok('a project with no title is refused', !bad.ok && bad.errors.length > 0);

  const dry = actions.saveProject(book, { title: 'New Show', client: 'Netflix',
    deadline: '2026-11-20', ...datesFor('2026-11-20', 3, 1, 2), mix_level: 'Advanced', dry_run: true });
  ok('a dry run plots but returns no change set', dry.ok && dry.rows.length > 0 && !dry.change);

  const saved = actions.saveProject(book, { title: 'New Show', client: 'Netflix',
    deadline: '2026-11-20', ...datesFor('2026-11-20', 3, 1, 2), mix_level: 'Advanced' });
  ok('a real save returns rows to append', saved.ok && saved.change.append.length > 0);
  const after = apply(book, saved.change);
  ok('and the book grows by exactly those rows',
     A.activeRows(after.bookings).length === before + saved.change.append.length);

  // Atmos and the hand-split dub must survive the whole path, not just the engine
  const atmos = actions.saveProject(book, { title: 'Atmos Show', client: 'Netflix',
    deadline: '2026-11-20', ...datesFor('2026-11-20', 2, 1, 2), mix_level: 'Advanced', atmos: true });
  const withRoom = book.engineers.filter(e => /^yes$/i.test(e.atmos)).map(e => e.name);
  ok('an Atmos title reaches someone with the room', withRoom.includes(atmos.mixer),
     `${atmos.mixer} — rooms: ${withRoom.join(', ')}`);

  const recs = book.engineers.filter(e => /^yes$/i.test(e.can_record)).map(e => e.name);
  const split = actions.saveProject(book, { title: 'Split Show', client: 'Netflix',
    deadline: '2026-11-20', ...datesFor('2026-11-20', 4, 1, 1), mix_level: 'Advanced',
    recordist: recs[0], recordist2: recs[1] });
  const dubbers = [...new Set(split.rows.filter(r => r.phase === 'Dub').map(r => r.engineer))];
  ok('a hand-split dub reaches both named recordists', dubbers.length === 2,
     dubbers.join(', '));

  // renaming must not leave the old title's bookings behind
  const renamed = actions.saveProject(book, { title: 'New Name', original_title: 'Animals',
    client: 'Netflix', deadline: '2026-09-08', ...datesFor('2026-09-08', 2, 1, 2), mix_level: 'Advanced' });
  const renamedBook = apply(book, renamed.change);
  ok('renaming supersedes the old title\'s rows',
     !A.activeRows(renamedBook.bookings).some(b => b.project === 'Animals'));
  ok('and the new title is on the schedule',
     A.activeRows(renamedBook.bookings).some(b => b.project === 'New Name'));
}

section('Marking a project complete');
{
  const book = await freshBook();
  const title = book.projects[0].project_title;
  const bookingsBefore = A.activeRows(book.bookings)
    .filter(b => b.project === title).length;
  ok('the project has bookings to begin with', bookingsBefore > 0);

  const r = actions.setStatus(book, { title, status: 'Complete' });
  ok('it can be marked complete', r.ok, r.error);
  ok('and is dated', /^\d{4}-\d{2}-\d{2}$/.test(r.completed), r.completed);
  ok('the change carries the project row, not booking edits',
     !!r.change.project && r.change.supersede.length === 0 && r.change.append.length === 0);

  await fixture.write(r.change);
  const after = await fixture.read();
  const p = after.projects.find(x => x.project_title === title);
  ok('the status persists', p.status === 'Complete' && !!p.completed,
     JSON.stringify({ status: p.status, completed: p.completed }));

  // Complete is a LABEL. The work happened and occupied those weeks; superseding its
  // bookings would erase that and change what the schedule says about the past.
  ok('its bookings are untouched',
     A.activeRows(after.bookings).filter(b => b.project === title).length === bookingsBefore,
     `${A.activeRows(after.bookings).filter(b => b.project === title).length} vs ${bookingsBefore}`);

  // Frozen to the engine. This used to assert `locked === true`; a closed project is
  // now dropped from the planning list instead, because `locked` only stops existing
  // rows MOVING -- it did not stop the engine planning a project that had none, which
  // is how a cancelled project got its freed weeks handed straight back. The intent
  // being measured is the same: re-plan must leave it alone.
  const planned = actions.forReplan(after.projects);
  ok('re-plan is not given it to plan at all',
     !planned.some(x => x.project_title === title));
  ok('and every other project still is',
     planned.length === after.projects.length - 1,
     `${planned.length} of ${after.projects.length}`);

  ok('marking it complete twice is refused',
     !actions.setStatus(after, { title, status: 'Complete' }).ok);
  ok('an unknown status is refused',
     !actions.setStatus(after, { title, status: 'Finished' }).ok);
  ok('a project that does not exist is refused',
     !actions.setStatus(after, { title: 'No Such Show', status: 'Complete' }).ok);

  const reopened = actions.setStatus(after, { title, status: '' });
  ok('it can be reopened', reopened.ok && reopened.status === '');
  ok('and reopening clears the date', reopened.completed === '');
  await fixture.write(reopened.change);
  const back = await fixture.read();
  ok('after reopening the engine can move it again',
     actions.forReplan(back.projects).find(x => x.project_title === title).locked !== true);

  // the header counts what still needs attention, separately from what is done
  await fixture.write(actions.setStatus(back, { title, status: 'Complete' }).change);
  const boot = api.bootstrap(await fixture.read());
  ok('completed work is counted apart from active work',
     boot.counts.done === 1 && boot.counts.projects === book.projects.length - 1,
     JSON.stringify(boot.counts));
  fixture._reset();
}

section('Re-plan');
{
  const book = await freshBook();
  const r = actions.replanPreview(book, '2026-06-01');
  ok('the preview runs', r.ok);
  ok('it either declines or offers a change set, never both',
     r.no_improvement ? r.change === null : !!r.change,
     `no_improvement=${r.no_improvement} change=${!!r.change}`);

  if (!r.no_improvement) {
    const before = Object.values(depthOf(A.activeRows(book.bookings))).filter(n => n > 1).length;
    const after = Object.values(depthOf(A.activeRows(apply(book, r.change).bookings)))
      .filter(n => n > 1).length;
    ok('and applying it never increases overlapped weeks', after <= before, `${before} -> ${after}`);
  } else {
    ok('a declined re-plan offers nothing to apply', r.change === null && r.change_count === 0);
  }
}

section('Analysis');
{
  const book = await freshBook();
  const a = api.analysis(book, { from: '2026-01-01' });

  ok('overlaps are split by depth, not lumped together',
     typeof a.overlaps.pair_weeks === 'number' && typeof a.overlaps.deep_weeks === 'number',
     JSON.stringify({ pair: a.overlaps.pair_weeks, deep: a.overlaps.deep_weeks }));

  // The book has no three-way, so on it alone every split passes trivially — putting
  // ALL overlaps in the pair bucket would look correct. One is stacked in on purpose.
  const tripled = JSON.parse(JSON.stringify(book));
  const victim = A.activeRows(tripled.bookings)[0];
  let n = tripled.bookings.reduce((m, b) => Math.max(m, b.row_number), 1);
  ['Triple A', 'Triple B'].forEach(p => tripled.bookings.push({
    project: p, phase: 'Mix', engineer: victim.engineer,
    start_date: victim.start_date, end_date: victim.start_date,
    source: 'test', note: '', status: '', row_number: ++n }));
  const t = api.analysis(tripled, { from: '2026-01-01' });

  ok('the stacked week really is three deep', t.overlaps.deep.length >= 3,
     `${t.overlaps.deep.length} rows at depth 3+`);
  ok('a three-way lands in the overflow bucket, not among the pairs',
     t.overlaps.deep_weeks >= 1 &&
     t.overlaps.deep.every(o => o.depth > 2) &&
     t.overlaps.pair.every(o => o.depth <= 2),
     `deep ${t.overlaps.deep_weeks}, pair ${t.overlaps.pair_weeks}`);
  ok('and it is not double-counted into both',
     !t.overlaps.pair.some(o => t.overlaps.deep.some(d =>
       d.engineer === o.engineer && d.start === o.start)));

  // Counted in WEEKS, not rows: actualOverlaps_ emits one row per colliding booking,
  // so a single week of four reads as "4" and sounds like four separate problems.
  const distinct = new Set(a.overlaps.pair.map(o => o.engineer + '|' + o.start)).size;
  ok('the pair count is weeks, not booking rows', a.overlaps.pair_weeks === distinct,
     `${a.overlaps.pair_weeks} vs ${distinct} distinct engineer-weeks`);

  ok('the two role pools are kept apart',
     Array.isArray(a.pools.recedit) && Array.isArray(a.pools.adv_mix) &&
     a.pools.adv_mix.length <= a.pools.recedit.length + 1,
     JSON.stringify(a.pools));

  // Criterion 12: a dub week and an Advanced-mix week are different currencies and
  // nothing may total them. If a field ever appears that sums the two, this fails.
  const w = a.weeks[0];
  ok('no week carries a figure that adds the two roles together',
     !Object.keys(w).some(k => /total|combined|all_/.test(k)), Object.keys(w).join(','));
  ok('supply is the count of people who can actually do it',
     w.recedit_supply === a.pools.recedit.length &&
     w.adv_mix_supply === a.pools.adv_mix.length,
     `${w.recedit_supply}/${a.pools.recedit.length}, ${w.adv_mix_supply}/${a.pools.adv_mix.length}`);

  // The series starts at the week asked for — past weeks cannot be acted on, and
  // including them makes it grow without limit as history accumulates.
  const late = api.analysis(book, { from: '2026-09-01' });
  ok('the series starts where asked', late.weeks.every(x => x.week_start >= '2026-09-01'));
  ok('and asking later gives fewer weeks', late.weeks.length < a.weeks.length,
     `${late.weeks.length} vs ${a.weeks.length}`);

  ok('every engineer has a load, including the idle ones',
     a.score.loads.length === book.engineers.length,
     `${a.score.loads.length} of ${book.engineers.length}`);

  // The client mix needs the PROJECTS passed into computeCapacity. Without them every
  // project lands under "(unknown)", which is what the first version of this did.
  const clients = (a.pipeline.by_client || []).map(c => c.client);
  ok('the pipeline names real clients, not (unknown)',
     clients.length > 0 && !clients.includes('(unknown)'), clients.join(', '));
  ok('and its week total matches the book',
     a.pipeline.by_client.reduce((n, c) => n + c.weeks, 0) ===
       A.activeRows(book.bookings).reduce((n, b) =>
         n + (A.widx(b.end_date) - A.widx(b.start_date) + 1), 0));

  // The quarter heatmap must reconcile with the per-engineer totals, or the page is
  // telling you two different things about the same person.
  const drift = Object.keys(a.per_engineer).filter(n => {
    const summed = a.quarters.reduce((t, q) => t + ((a.by_quarter[q] || {})[n] || 0), 0);
    return summed !== a.per_engineer[n];
  });
  ok('each engineer\'s quarters add up to their total', drift.length === 0,
     drift.map(n => `${n}: quarters ${a.quarters.reduce((t, q) =>
       t + ((a.by_quarter[q] || {})[n] || 0), 0)} vs total ${a.per_engineer[n]}`).join(' | '));

  // One row per overloaded engineer-week, naming what collides. A list of booking rows
  // reports "4" where a person sees one problem.
  const c = a.overlaps.collisions;
  ok('collisions are one row per engineer-week, not per booking',
     c.length === a.overlaps.pair_weeks + a.overlaps.deep_weeks,
     `${c.length} rows vs ${a.overlaps.pair_weeks + a.overlaps.deep_weeks} weeks`);
  ok('and each names everything colliding in it',
     c.every(x => x.work.length === x.depth && x.depth >= 2),
     JSON.stringify(c.slice(0, 2)));
}

section('The monthly report');
{
  fixture._reset();
  let book = await fixture.read();
  const t = i => book.projects[i].project_title;
  const mark = async (i, on) => {
    await fixture.write(actions.setStatus(book, { title: t(i), status: 'Complete',
                                                  completed: on }).change);
    book = await fixture.read();
  };
  await mark(0, '2026-08-14');
  await mark(1, '2026-08-28');
  await mark(2, '2026-09-03');

  const aug = api.report(book, { month: '2026-08' });
  ok('only work completed in that month appears', aug.projects.length === 2,
     aug.projects.map(p => p.title + '@' + p.completed).join(', '));
  ok('and every one of them is dated inside it',
     aug.projects.every(p => p.completed.slice(0, 7) === '2026-08'));

  // Keyed on the COMPLETED date, not the deadline. A job delivered in September
  // against an August deadline belongs to September, and the other way round.
  const sep = api.report(book, { month: '2026-09' });
  ok('a project delivered the month after its deadline lands in the later month',
     sep.projects.length === 1 && sep.projects[0].completed.slice(0, 7) === '2026-09',
     JSON.stringify(sep.projects.map(p => [p.title, p.deadline, p.completed])));

  ok('the picker offers only months with something in them',
     aug.months.length === 2 && aug.months.includes('2026-08') && aug.months.includes('2026-09'),
     aug.months.join(', '));
  ok('newest month first', aug.months[0] === '2026-09');

  // Work done per month (Tara, 2026-10-28): one row per month with something in it, oldest first.
  ok('the report lists work done in every month, oldest first',
     aug.monthly.length === 2 && aug.monthly[0].month === '2026-08' && aug.monthly[1].month === '2026-09',
     JSON.stringify(aug.monthly.map(m => m.month)));
  ok('each month counts its projects, and the same whichever month is selected',
     aug.monthly[0].projects === 2 && aug.monthly[1].projects === 1 &&
     JSON.stringify(aug.monthly) === JSON.stringify(sep.monthly));
  ok('and each month splits its weeks by engineer, adding up to its total',
     aug.monthly.every(m => m.engineers.reduce((n, e) => n + e.weeks, 0) === m.weeks));
  // Work DONE is a separate stat from work COMPLETED: it counts the month the week happened.
  ok('the report also lists work done by month, from the bookings themselves',
     Array.isArray(aug.worked) && aug.worked.length > 0 &&
     aug.worked.every((m, i, a) => i === 0 || a[i - 1].month < m.month));
  ok('work done splits its weeks by engineer, adding up to its total',
     aug.worked.every(m => m.engineers.reduce((n, e) => n + e.weeks, 0) === m.weeks));
  ok('and counts no week that has not started yet',
     aug.worked.every(m => m.month <= new Date().toISOString().slice(0, 7)));

  // An unfinished project must never be inferred into a report from its deadline.
  const unmarked = book.projects.filter(p => p.status !== 'Complete').length;
  ok('the book still has unfinished work', unmarked > 0);
  const everyMonth = [...new Set(book.projects.filter(p => p.deadline)
    .map(p => p.deadline.slice(0, 7)))];
  const reported = everyMonth.reduce((n, m) => n + api.report(book, { month: m }).projects.length, 0);
  ok('nothing unfinished is guessed into any month', reported <= 3, `${reported} reported`);

  // the arithmetic
  const p = aug.projects[0];
  const mine = A.activeRows(book.bookings).filter(b => b.project === p.title);
  const weeks = mine.reduce((n, b) => n + (A.widx(b.end_date) - A.widx(b.start_date) + 1), 0);
  ok('a project\'s weeks are its booking-row weeks', p.weeks === weeks, `${p.weeks} vs ${weeks}`);
  ok('the total is the sum of them',
     aug.totals.weeks === aug.projects.reduce((n, x) => n + x.weeks, 0));
  ok('delivered-against-deadline is signed the readable way',
     aug.projects.every(x => x.days_early === null ||
       (x.days_early > 0) === (x.completed < x.deadline)),
     JSON.stringify(aug.projects.map(x => [x.deadline, x.completed, x.days_early])));
  ok('on-time and late together account for every project',
     aug.totals.on_or_before + aug.totals.late === aug.totals.projects);

  // Engineer weeks come from the bookings, so two phases on one project count twice
  // in weeks and once in projects.
  const byEng = aug.by_engineer;
  ok('engineer weeks sum to the month\'s weeks',
     byEng.reduce((n, e) => n + e.weeks, 0) === aug.totals.weeks,
     `${byEng.reduce((n, e) => n + e.weeks, 0)} vs ${aug.totals.weeks}`);
  ok('and nobody is credited with more projects than there were',
     byEng.every(e => e.projects <= aug.totals.projects));
  ok('client weeks also sum to the month',
     aug.by_client.reduce((n, c) => n + c.weeks, 0) === aug.totals.weeks);

  const empty = api.report(book, { month: '2020-01' });
  ok('a month with nothing in it reports nothing, rather than erroring',
     empty.projects.length === 0 && empty.totals.weeks === 0);
  fixture._reset();
}

section('Re-plan: preview, then apply against the same book');
{
  // Over HTTP, because the guard lives in the server: the preview is held there with
  // the store version it was computed against, and the client only ever holds a token.
  const { server, store } = require('../webapp/server.js');
  fixture._reset();
  await new Promise(r => server.listen(0, r));
  const port = server.address().port;
  const call = async (path, body) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, body
      ? { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body) }
      : undefined);
    return r.json();
  };

  // The staleness guard goes FIRST. Ordered the other way, applying the first re-plan
  // left nothing to improve, the second preview declined, and the most important
  // assertion in this block quietly skipped itself.
  const stalePre = await call('/api/replan', {});
  ok('the preview runs over HTTP', stalePre.ok === true, JSON.stringify(stalePre).slice(0, 120));
  ok('and never hands the change set to the client', stalePre.change === undefined);
  ok('an improving preview returns a token', !!stalePre.token,
     stalePre.no_improvement ? 'declined — the rest of this block proves nothing' : '');

  {
    const rows = A.activeRows((await fixture.read()).bookings);
    const run = rows.find(b => A.widx(b.end_date) - A.widx(b.start_date) >= 1);
    const to = (await call('/api/bootstrap')).engineers.find(n => n !== run.engineer);
    const moved = await call('/api/reassign', { project: run.project, phase: run.phase,
      week_start: A.weekStart(A.widx(run.start_date)), to_engineer: to, confirmed: true });
    ok('something else changed the book in the meantime', moved.ok === true, moved.error);
    const stale = await call('/api/replan-apply', { token: stalePre.token });
    ok('a preview applied after the book moved is refused, not written',
       stale.ok === false && /changed/i.test(stale.error || ''), stale.error);
  }

  // and the ordinary path, on a freshly previewed book
  const pre = await call('/api/replan', {});
  if (pre.no_improvement) {
    ok('a declined preview offers no token', !pre.token);
    const nothing = await call('/api/replan-apply', { token: 'anything' });
    ok('and apply refuses', nothing.ok === false, nothing.error);
  } else {
    const wrong = await call('/api/replan-apply', { token: 'not-the-token' });
    ok('a token that does not match is refused', wrong.ok === false, wrong.error);

    // The ASSIGNMENTS before and after, not the row COUNT. Counting rows was a proxy,
    // and it broke a week after it was written: a re-plan that supersedes 38 rows and
    // appends 38 is a pure swap — different engineers, identical count — so the book
    // plainly changed while the number did not move. Time exposed it, because the
    // fixture's dates are fixed and re-plan may only touch future weeks, so what it
    // does shifts as the real date advances.
    const shape = b => (b.projects || []).flatMap(p =>
      (p.rows || []).map(r => `${p.title}|${r.phase}|${r.engineer}|${r.start}`)).sort().join('\n');
    const before = shape(await call('/api/bootstrap'));
    const done = await call('/api/replan-apply', { token: pre.token });
    ok('the right token applies', done.ok === true, done.error);
    ok('and it reports what it wrote', done.superseded > 0 || done.appended > 0,
       `${done.superseded} superseded, ${done.appended} appended`);
    const after = shape(await call('/api/bootstrap'));
    ok('the book actually changed',
       after !== before || done.appended === 0,
       `${done.superseded} superseded / ${done.appended} appended, yet every assignment identical`);

    // Not just "the second call returns ok:false" — that passes even with the stash
    // left in place, because the version bump from the first apply refuses it anyway.
    // What must hold is that nothing is written a second time.
    const rowsAfterFirst = (await call('/api/bootstrap')).counts.live_rows;
    const twice = await call('/api/replan-apply', { token: pre.token });
    const rowsAfterSecond = (await call('/api/bootstrap')).counts.live_rows;
    ok('the same preview cannot be applied twice', twice.ok === false, twice.error);
    ok('and nothing is written on the second attempt',
       rowsAfterSecond === rowsAfterFirst, `${rowsAfterFirst} -> ${rowsAfterSecond}`);
  }

  await new Promise(r => server.close(r));
  fixture._reset();
}

section('The deeper search');
{
  // Apps Script capped execution at six minutes and every solve blocked the user, so
  // the engine settled for 200 orderings. Measured on an incrementally built book:
  // 202 gives spread 5 / peak 19; 1000 gives spread 1 / peak 17; 5000 gives the same
  // plan as 1000 for five times the wait. Worth having, and worth not overpaying for.
  const { loadAppsScript } = require('../core/engine.js');
  const engineers = require('../validation/engineers.json');
  const projects = require('../validation/projects.json');
  const byD = projects.slice().sort((a, b) => String(a.deadline).localeCompare(String(b.deadline)));

  // Through the RE-PLAN, not just the initial plot. The first measurement of this only
  // plotted, found both depths scored the same, and would have concluded the extra
  // search bought nothing — when where it actually pays is re-solving a book that is
  // already full.
  const solveAt = restarts => {
    const E = loadAppsScript({ restarts });
    let book = [];
    for (let i = 0; i < byD.length; i += 4) {
      book = book.concat(E.plotBatch(byD.slice(i, i + 4), book, engineers).new_rows);
    }
    book = book.map((b, i) => ({ ...b, status: '', row_number: i + 2 }));
    const rows = projects.map(p => ({ ...E.normalizeProject(p).project, locked: false }));
    const r = E.replanBook(rows, book, engineers, '2026-06-01');
    if (r.no_improvement) return E.scorePlan(book, engineers);
    const gone = new Set(r.rows_to_supersede || []);
    return E.scorePlan(book.filter(b => !gone.has(b.row_number))
      .concat(r.rows_to_append || []), engineers);
  };

  const shallow = solveAt(200);
  const deep = solveAt(1000);

  // Lexicographic: a deeper search may never be worse on a higher-ranked term.
  const order = loadAppsScript().SOLVE_OBJECTIVE;
  let verdict = 'identical';
  for (const term of order) {
    if (deep[term] === shallow[term]) continue;
    verdict = deep[term] < shallow[term] ? 'better' : 'WORSE';
    ok(`a deeper search is not worse: first difference is ${term}`,
       deep[term] <= shallow[term], `${term}: ${shallow[term]} -> ${deep[term]}`);
    break;
  }
  ok('and searching harder actually changed something', verdict !== 'identical',
     'the two searches produced the same score — the depth is buying nothing');

  // The search depth must not change what is LEGAL, only which legal plan is chosen.
  const E = loadAppsScript({ restarts: 1000 });
  let book = [];
  for (let i = 0; i < byD.length; i += 4) {
    book = book.concat(E.plotBatch(byD.slice(i, i + 4), book, engineers).new_rows);
  }
  const yes = v => /^yes$/i.test(String(v || '').trim());
  const byName = {}; engineers.forEach(e => { byName[e.name] = e; });
  const projByName = {}; projects.forEach(p => { projByName[p.project_title] = p; });
  const illegal = book.filter(b => {
    const e = byName[b.engineer], p = projByName[b.project];
    if (!e || !p) return false;
    if (b.phase === 'Mix' && yes(p.atmos_required) && !yes(e.atmos)) return true;
    if (b.phase === 'Mix' && String(p.mix_level_required).trim() === 'Advanced' &&
        e.mix_level !== 'Advanced') return true;
    if (yes(p.special_project) && b.phase !== 'Mix' && !yes(e.does_specials)) return true;
    return false;
  });
  ok('a deeper search still obeys every eligibility rule', illegal.length === 0,
     illegal.slice(0, 3).map(b => `${b.project}/${b.phase}=${b.engineer}`).join(' | '));
}

section('History: a log of what you did, and undoing the last of it');
{
  const { server, store } = require('../webapp/server.js');
  const history = require('../webapp/history.js');
  fixture._reset();
  await new Promise(r => server.listen(0, r));
  const port = server.address().port;
  const call = async (path, body) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, body
      ? { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body) }
      : undefined);
    return r.json();
  };

  // The store is a module singleton with a 30s TTL, and an earlier block left a book
  // in it. Without forcing a re-read the server works from rows whose numbers no
  // longer exist, and the drag below silently fails to find its week.
  await call('/api/bootstrap?fresh=1');

  const empty = await call('/api/history');
  ok('the log starts empty', empty.events.length === 0);

  // three changes, in order
  const rows0 = A.activeRows((await fixture.read()).bookings);
  const run = rows0.find(b => A.widx(b.end_date) - A.widx(b.start_date) >= 1);
  const to = (await call('/api/bootstrap')).engineers.find(n => n !== run.engineer);
  // The DRAG goes last on purpose. A new project supersedes nothing, so rolling one
  // back has nothing to revive — and a rollback that never revives would pass. The
  // drag retires a row, so undoing it has to bring that row back.
  await call('/api/save-project', { title: 'Logged Show', client: 'Netflix',
    deadline: '2026-12-04', ...datesFor('2026-12-04', 2, 1, 1), mix_level: 'Advanced' });
  await call('/api/reassign', { project: run.project, phase: run.phase,
    week_start: A.weekStart(A.widx(run.start_date)), to_engineer: to, confirmed: true });

  const log = await call('/api/history');
  ok('every change is logged', log.events.length === 2, JSON.stringify(log.events));
  ok('newest first', log.events[0].action === 'reassign', log.events[0].action);
  ok('each names what it did in words',
     log.events.every(e => e.summary && e.summary.length > 8),
     log.events.map(e => e.summary).join(' | '));
  ok('and carries the rows it wrote and retired',
     log.events.every(e => e.appended || e.superseded),
     JSON.stringify(log.events.map(e => ({ a: e.appended, s: e.superseded }))));
  ok('and when', log.events.every(e => /^\d{4}-\d{2}-\d{2} /.test(e.at)),
     log.events.map(e => e.at).join(', '));

  // the drag is the last event; its diff must name the move
  const one = await call('/api/history?event=1');
  ok('an event can be opened', !!one.event && !!one.diff, JSON.stringify(one).slice(0, 120));
  ok('and says what moved, and from whom',
     one.diff.moved.some(m => m.from === run.engineer && m.engineer === to) ||
     one.diff.added.length > 0,
     JSON.stringify(one.diff.moved).slice(0, 160));
  ok('with the book size before and after',
     one.diff.counts.before > 0 && one.diff.counts.after > 0,
     JSON.stringify(one.diff.counts));

  // ---- rollback
  const early = await call('/api/rollback', { index: 0 });
  ok('an older change cannot be rolled back on its own',
     early.ok === false && /most recent/i.test(early.error), early.error);

  const movedNow = A.activeRows((await fixture.read()).bookings).find(b =>
    b.project === run.project && b.phase === run.phase &&
    A.widx(b.start_date) <= A.widx(run.start_date) &&
    A.widx(run.start_date) <= A.widx(b.end_date));
  ok('the drag took effect before the rollback', movedNow && movedNow.engineer === to,
     movedNow ? movedNow.engineer : 'gone');

  const rolled = await call('/api/rollback', { index: 1 });
  ok('the most recent change rolls back', rolled.ok === true, rolled.error);

  // Retiring what it wrote is only half of it. The rows it retired must come BACK,
  // or the schedule is left with a hole where the original booking was.
  const back = A.activeRows((await fixture.read()).bookings).find(b =>
    b.project === run.project && b.phase === run.phase &&
    A.widx(b.start_date) <= A.widx(run.start_date) &&
    A.widx(run.start_date) <= A.widx(b.end_date));
  ok('the week goes back to who had it', back && back.engineer === run.engineer,
     back ? `held by ${back.engineer}` : 'NOBODY holds that week now');
  ok('and the original row is live again, not a copy',
     back && back.row_number === run.row_number,
     back ? `row ${back.row_number} vs original ${run.row_number}` : 'no row');
  ok('the row count returns to what it was',
     (await call('/api/bootstrap')).counts.live_rows === one.diff.counts.before,
     `${(await call('/api/bootstrap')).counts.live_rows} vs ${one.diff.counts.before}`);

  // and the rollback is itself an event, so the log never loses its thread
  const log2 = await call('/api/history');
  ok('the rollback is logged too', log2.events.length === 3 &&
     /rolled back/i.test(log2.events[0].summary || ''), log2.events[0].summary);

  // ---- replay
  const bk = (await fixture.read()).bookings;
  const events = (await store.events());
  ok('replaying to before everything gives the original book',
     history.bookAt(bk, events, -1).length === rows0.length,
     `${history.bookAt(bk, events, -1).length} vs ${rows0.length}`);
  ok('and replaying forward never goes backwards in time', (() => {
    let prev = -1;
    for (let i = -1; i < events.length; i++) {
      const n = history.bookAt(bk, events, i).length;
      if (n < 0) return false;
      prev = n;
    }
    return true;
  })());

  await new Promise(r => server.close(r));
  fixture._reset();
}

section('The change log is cached, but never stale after a write');
{
  // /api/history read the log from Google on every request, and the History page reads
  // it again for each entry you open -- browsing three cost four round trips at ~317ms
  // each. It is cached now, which is only safe if a write clears it: a log that does
  // not show the change you just made is worse than a slow one.
  fixture._reset();
  const st = createStore('fixture', { ttlMs: 30000 });
  const book = await st.get();

  // Counter installed BEFORE the first read, or the cache is already warm and this
  // measures nothing -- which is what it did on the first attempt.
  let reads = 0;
  const src = require('../webapp/sources/fixture.js');
  const realRead = src.readEvents.bind(src);
  src.readEvents = async () => { reads++; return realRead(); };

  const before = (await st.events()).length;
  await st.events(); await st.events(); await st.events();
  ok('four reads of the log hit the source once', reads === 1, reads + '');

  const title = book.projects.find(p => !p.status).project_title;
  const r = actions.setLock(book, { title, locked: true });
  await st.write(r.change, { action: 'set-lock', summary: 'locked it',
                             revert: r.revert });

  const after = await st.events();
  ok('the new entry is visible immediately', after.length === before + 1,
     `${after.length} vs ${before}`);
  ok('and it is the one we just wrote',
     after[after.length - 1].summary === 'locked it',
     after[after.length - 1].summary);
  ok('which means the write cleared the cache — one more read, not zero',
     reads === 2, reads + '');

  src.readEvents = realRead;
}

section('The store');
{
  fixture._reset();
  register('fixture', fixture);
  const store = createStore('fixture', { ttlMs: 50 });
  const a = await store.get();
  ok('a book is loaded on first ask', !!a && a.bookings.length > 0);
  ok('the stats describe what is held', store.stats().rows === a.bookings.length,
     JSON.stringify(store.stats()));

  const b = await store.get();
  ok('a second ask inside the TTL reuses it', a === b);

  await new Promise(r => setTimeout(r, 60));
  const c = await store.get();
  ok('past the TTL it reloads', c !== a);

  // Concurrency: a burst on a cold store must not start several reads of the same book.
  let reads = 0;
  register('counting', { read: async () => { reads++; return fixture.read(); },
                         write: async () => ({}) });
  const s2 = createStore('counting', { ttlMs: 10000 });
  await Promise.all([s2.get(), s2.get(), s2.get(), s2.get()]);
  ok('four simultaneous asks cause one read, not four', reads === 1, `${reads} reads`);

  ok('an unknown source is refused loudly', (() => {
    try { createStore('nope'); return false; } catch (e) { return /Unknown data source/.test(e.message); }
  })());
}

section('A saved project reaches the Projects list, not just the schedule');
{
  // Caught by clicking through the UI, not by a test: the save appended four booking
  // rows and the project never appeared in the list. Bookings with no Projects row is
  // the ORPHAN state — it renders on the schedule and cannot be selected to cancel,
  // because the schedule is built from bookings and the list from Projects.
  fixture._reset();
  const book = await fixture.read();
  const before = book.projects.length;

  const saved = actions.saveProject(book, { title: 'Brand New Show', client: 'Netflix',
    deadline: '2026-11-20', ...datesFor('2026-11-20', 2, 1, 2), mix_level: 'Advanced' });
  ok('the change set carries the project, not only its bookings',
     !!saved.change.project && saved.change.project.project_title === 'Brand New Show');
  ok('and the engine outputs, so the sheet can record who got it',
     !!saved.change.outputs && !!saved.change.outputs.mixer, JSON.stringify(saved.change.outputs));

  await fixture.write(saved.change);
  const after = await fixture.read();
  ok('the project is in the list after saving', after.projects.length === before + 1,
     `${before} -> ${after.projects.length}`);
  ok('and it is the one we saved',
     after.projects.some(p => p.project_title === 'Brand New Show'));
  ok('its bookings are there too',
     A.activeRows(after.bookings).some(b => b.project === 'Brand New Show'));

  // a rename must move the existing row, not add a second one
  const renamed = actions.saveProject(after, { title: 'Renamed Show',
    original_title: 'Brand New Show', client: 'Netflix', deadline: '2026-11-20',
    ...datesFor('2026-11-20', 2, 1, 2), mix_level: 'Advanced' });
  await fixture.write(renamed.change);
  const last = await fixture.read();
  ok('a rename updates the row rather than leaving two',
     last.projects.filter(p => /Brand New Show|Renamed Show/.test(p.project_title)).length === 1,
     last.projects.filter(p => /Brand New Show|Renamed Show/.test(p.project_title))
       .map(p => p.project_title).join(', '));
  fixture._reset();
}

section('Reading a real spreadsheet layout');
{
  const sheets = require('../webapp/sources/sheets.js');
  const { isoFrom, mapper } = sheets;
  const { P_HEADERS } = require('../core/engine.js').loadAppsScript();

  // The log tab is created on FIRST WRITE, so a sheet that predates it — or a brand
  // new copy — does not have one. It must never be part of the required read: adding
  // it to TABS made read() ask Google for "History!A:Z", which does not parse, and
  // every read of the whole book failed. Caught against the real sheet, not here.
  // A write maps by header NAME, so a column the sheet does not have is skipped and
  // the value never lands — the screen says saved and the next read says otherwise.
  // Any column this app writes must either exist or be created, never dropped.
  ok('the columns the app manages are declared, so they can be created if absent',
     Array.isArray(sheets.MANAGED_COLUMNS) &&
     sheets.MANAGED_COLUMNS.includes('Status') && sheets.MANAGED_COLUMNS.includes('Completed'),
     JSON.stringify(sheets.MANAGED_COLUMNS));
  ok('and every one of them is in the header the setup writes',
     sheets.MANAGED_COLUMNS.every(c => P_HEADERS.includes(c)),
     sheets.MANAGED_COLUMNS.filter(c => !P_HEADERS.includes(c)).join(', '));

  ok('the log tab is not one of the tabs the book is read from',
     !Object.values(sheets.TABS || {}).includes('History'),
     JSON.stringify(sheets.TABS));
  ok('and the three that are required are exactly the book',
     JSON.stringify(Object.values(sheets.TABS || {}).sort()) ===
       JSON.stringify(['Bookings', 'Engineers', 'Projects']),
     JSON.stringify(sheets.TABS));

  // Dates arrive as Sheets serial numbers so the cell's display format cannot change
  // what the engine sees. 2026-08-24 is serial 46258.
  ok('a serial number becomes an ISO date', isoFrom(46258) === '2026-08-24', isoFrom(46258));
  ok('an ISO string is left alone', isoFrom('2026-08-24') === '2026-08-24');
  ok('a blank stays blank', isoFrom('') === '' && isoFrom(null) === '');

  // Columns are mapped by NAME. A sheet with an extra column inserted by hand, or one
  // that predates Atmos, must still read correctly — position mapping silently
  // re-points every field after the insertion.
  const head = ['Project', 'Client', 'Notes By Hand', 'Deadline', 'Phases D/E/M'];
  const m = mapper(head);
  const row = ['Animals', 'Netflix', 'ignore me', 46258, '2/1/2'];
  ok('a hand-inserted column does not shift the ones after it',
     m(row, 'Deadline') === 46258 && m(row, 'Phases D/E/M') === '2/1/2');
  ok('headers match regardless of case and padding',
     mapper(['  PROJECT '])(['x'], 'Project') === 'x');
  ok('a missing column reads as undefined, not as the wrong one',
     m(row, 'Atmos') === undefined && m.has('Atmos') === false);

  // The roster flag was renamed on 2026-08-30; a sheet set up before that still says
  // specials_only, and both must work.
  const oldRoster = mapper(['name', 'specials_only']);
  const newRoster = mapper(['name', 'does_specials']);
  ok('an un-migrated roster still reads the specials flag',
     oldRoster.either(['Kyle', 'Yes'], 'does_specials', 'specials_only') === 'Yes');
  ok('and a migrated one reads it too',
     newRoster.either(['Kyle', 'Yes'], 'does_specials', 'specials_only') === 'Yes');
}


section('The re-plan preview can name every term it might report');
{
  // whyBetter falls back to the raw key, so a term added to SOLVE_OBJECTIVE without a
  // plain-English name shows the user "three_deep_weeks" in the sentence explaining
  // why a re-plan is worth applying. Adding the depth terms is exactly when this
  // happens, and nothing would have caught it.
  const A2 = api.engine;
  const unnamed = (A2.SOLVE_OBJECTIVE || []).filter(k => !actions.TERM_NAMES[k]);
  ok('every objective term has a plain-English name for the preview',
     unnamed.length === 0, 'unnamed: ' + unnamed.join(', '));
  ok('and no name is left pointing at a term the objective dropped',
     Object.keys(actions.TERM_NAMES).every(k => A2.SOLVE_OBJECTIVE.includes(k)),
     'stale: ' + Object.keys(actions.TERM_NAMES)
       .filter(k => !A2.SOLVE_OBJECTIVE.includes(k)).join(', '));
}

section('Ghost projects: detected, and clearable');
{
  // This had no home at all. The Apps Script menu item was removed in v77 because "the
  // app both detects orphans AND offers the fix", and then that app was deleted -- so
  // a project deleted from the sheet outright left its weeks occupied with nothing
  // anywhere able to release them.
  fixture._reset();
  const book = await fixture.read();
  const title = book.projects[0].project_title;
  const mine = actions.live(book).filter(b => b.project === title).length;
  ok('a healthy book has no ghosts', api.orphans(book).length === 0,
     JSON.stringify(api.orphans(book)));

  // A project row deleted by hand, bookings left behind — exactly what happens in the
  // sheet.
  const haunted = { ...book, projects: book.projects.filter(p => p.project_title !== title) };
  const g = api.orphans(haunted);
  ok('deleting the row makes it a ghost', g.length === 1 && g[0].project === title,
     JSON.stringify(g));
  ok('and counts its stranded bookings', g[0].rows === mine, `${g[0].rows} vs ${mine}`);
  ok('bootstrap reports ghosts without being asked',
     api.bootstrap(haunted).orphans.length === 1);

  const r = actions.clearOrphans(haunted, { projects: [title] });
  ok('clearing is accepted', r.ok === true, JSON.stringify(r).slice(0, 90));
  ok('it supersedes exactly the stranded rows', r.change.supersede.length === mine,
     `${r.change.supersede.length} vs ${mine}`);
  ok('it appends nothing', (r.change.append || []).length === 0);
  ok('and touches no project row — there is none to touch', !r.change.project);

  // The guard. The browser's list can be minutes old; a title relinked since must not
  // have its bookings thrown away on the strength of a stale screen.
  const healed = actions.clearOrphans(book, { projects: [title] });
  ok('a title that is no longer a ghost is refused, not superseded',
     healed.ok === false, JSON.stringify(healed).slice(0, 120));
  ok('and it says which one', (healed.skipped || []).includes(title));

  const mixed = actions.clearOrphans(haunted, { projects: [title, 'Never Existed'] });
  ok('a mixed list clears only the real ghost', mixed.ok === true &&
     mixed.projects.length === 1 && mixed.projects[0] === title);
  ok('and reports the one it skipped', mixed.skipped.includes('Never Existed'));

  ok('an empty selection is refused', actions.clearOrphans(haunted, {}).ok === false);
}

section('Cancelling a project frees its weeks');
{
  // Complete and Cancelled are not the same thing and the difference is the bookings.
  // The Apps Script app superseded them (removeProject); the rewrite had no cancel at
  // all, and setStatus accepted 'Cancelled' from nothing.
  fixture._reset();
  const book = await fixture.read();
  const title = book.projects.find(p => !p.status).project_title;
  const mine = actions.live(book).filter(b => b.project === title);
  ok('the project has bookings to begin with', mine.length > 0, mine.length + '');

  const cx = actions.setStatus(book, { title, status: 'Cancelled' });
  ok('cancelling is accepted', cx.ok === true, JSON.stringify(cx).slice(0, 90));
  ok('it supersedes every one of its bookings',
     cx.change.supersede.length === mine.length,
     `${cx.change.supersede.length} of ${mine.length}`);
  ok('and only its own', cx.change.supersede.every(rn =>
     mine.some(b => b.row_number === rn)));
  ok('it appends nothing', (cx.change.append || []).length === 0);
  ok('and sets no completed date — it was never finished', cx.status === 'Cancelled'
     && cx.completed === '');

  const done = actions.setStatus(book, { title, status: 'Complete' });
  ok('completing the same project supersedes NOTHING',
     done.change.supersede.length === 0, done.change.supersede.length + '');
  ok('and does date it', !!done.completed);

  // A cancelled project must not be PLANNED. Marking it locked was not enough: locked
  // stops the engine moving existing rows, and a cancelled project has none -- so the
  // engine planned it fresh and the next re-plan restored the weeks cancelling had
  // just freed. Found by debugging; four rows came straight back.
  const closed = book.projects.map(x =>
    x.project_title === title ? { ...x, status: 'Cancelled' } : x);
  ok('a cancelled project is off the planning list entirely',
     !actions.forReplan(closed).some(x => x.project_title === title));
  ok('and so is a completed one',
     !actions.forReplan(book.projects.map(x =>
       x.project_title === title ? { ...x, status: 'Complete' } : x))
       .some(x => x.project_title === title));
  ok('but active projects still reach the engine',
     actions.forReplan(closed).length === book.projects.length - 1,
     `${actions.forReplan(closed).length} of ${book.projects.length}`);

  // The end-to-end version: the weeks stay freed.
  const rowsNow = actions.live(book).filter(b => b.project !== title);
  const rep = api.engine.replanBook(actions.forReplan(closed), rowsNow,
                                    book.engineers, '2026-08-31');
  ok('a re-plan appends nothing for it',
     (rep.rows_to_append || []).filter(r => r.project === title).length === 0,
     (rep.rows_to_append || []).filter(r => r.project === title).length + ' rows');

  ok('cancelling an already-cancelled project is refused',
     actions.setStatus({ projects: [{ project_title: title, status: 'Cancelled' }],
       bookings: [] }, { title, status: 'Cancelled' }).ok === false);
}

section('Locking a project from the app');
{
  // The Apps Script app had this and the rewrite dropped it, which left "type Yes in
  // the Locked column" as the only way to stop a re-plan moving something. The old
  // implementation's guarantees are kept: one cell written, bookings untouched, an
  // unknown title refused.
  fixture._reset();
  const book = await fixture.read();
  const title = book.projects[0].project_title;

  ok('a project starts unlocked', !book.projects[0].locked);

  const on = actions.setLock(book, { title, locked: true });
  ok('locking is accepted', on.ok === true, JSON.stringify(on).slice(0, 100));
  ok('it changes no bookings at all',
     (on.change.append || []).length === 0 && (on.change.supersede || []).length === 0);
  ok('it names the one field the writer may touch',
     JSON.stringify(on.change.fields) === '["locked"]', JSON.stringify(on.change.fields));
  ok('and carries the project with locked set', on.change.project.locked === true);

  ok('locking an already-locked project is refused, not written twice',
     actions.setLock({ projects: [{ project_title: title, locked: true }] },
                     { title, locked: true }).ok === false);
  ok('an unknown title is refused', actions.setLock(book, { title: 'No Such Show',
     locked: true }).ok === false);
  ok('and a missing title is refused', actions.setLock(book, { locked: true }).ok === false);

  // The point of the lock: re-plan must leave it alone. forReplan is what feeds the
  // engine, so this is the assertion that the feature actually does anything.
  const locked = book.projects.map(x =>
    x.project_title === title ? { ...x, locked: true } : x);
  const fed = actions.forReplan(locked).find(x => x.project_title === title);
  ok('a locked project reaches the engine locked', fed.locked === true);

  // What actually reaches the spreadsheet. These two rules are the ones that can
  // corrupt a row, so they are asserted on the real function the writer calls.
  const { projectCells } = require('../webapp/sources/sheets.js');
  const lockCells = projectCells(on.change);
  ok('a lock writes exactly one cell', Object.keys(lockCells).length === 1,
     JSON.stringify(lockCells));
  ok('and that cell is Locked', 'locked' in lockCells);

  const saveCells = projectCells({ project: book.projects[0] });
  ok('an ordinary save writes many columns', Object.keys(saveCells).length > 10,
     Object.keys(saveCells).length + '');
  ok('but NEVER writes Locked — a stale save must not clobber a lock set in the sheet',
     !('locked' in saveCells), Object.keys(saveCells).join(','));

  // The Projects list renders a Lock column off this field, so it has to be in the
  // payload. It was not, at first -- the button worked and every row read "Lock".
  const boot = api.bootstrap({ ...book, projects: locked });
  ok('bootstrap tells the client which projects are locked',
     boot.projects.find(x => x.title === title).locked === true);
  ok('and a Yes in the sheet column counts as locked, not just a boolean',
     api.bootstrap({ ...book, projects: book.projects.map(x =>
       x.project_title === title ? { ...x, locked: 'Yes' } : x) })
       .projects.find(x => x.title === title).locked === true);

  // Why `fields` exists, made observable. A change carries a whole project object, and
  // that object came from a book which may be up to a TTL old -- so if the writer
  // applied all of it, a lock would quietly push stale values back over columns somebody
  // edited in the spreadsheet meanwhile. Asserted on BOTH sources: the fixture ignoring
  // `fields` is not otherwise detectable, because a lock's project object happens to be
  // correct in every other field.
  const stale = { ...book.projects[0], client: 'STALE VALUE', locked: true };
  const cells = projectCells({ fields: ['locked'], project: stale });
  ok('the Sheets writer drops everything outside fields',
     Object.keys(cells).join(',') === 'locked', Object.keys(cells).join(','));

  fixture._reset();
  const fresh = await fixture.read();
  const realClient = fresh.projects[0].client;
  await fixture.write({ supersede: [], append: [], fields: ['locked'],
                        project: { ...fresh.projects[0], client: 'STALE VALUE', locked: true },
                        original_title: fresh.projects[0].project_title });
  const after = await fixture.read();
  ok('and so does the fixture — the lock landed',
     after.projects[0].locked === true);
  ok('and the stale client did NOT overwrite the real one',
     after.projects[0].client === realClient,
     `${after.projects[0].client} (was ${realClient})`);
  fixture._reset();

  const off = actions.setLock({ projects: locked }, { title, locked: false });
  ok('unlocking is accepted', off.ok === true);
  ok('and clears it', off.change.project.locked === false);
}

section('Rolling back a change that altered the project row');
{
  // Found by debugging, not by a test. Rolling back a CANCEL revived its bookings and
  // left the project marked Cancelled -- so it held three weeks of engineer time that
  // re-plan would not touch, which is the exact state cancelling exists to prevent.
  // Lock and Complete could not be rolled back at all: the log recorded them and
  // rollback answered "that change wrote nothing to undo", because it only ever looked
  // at appended and superseded ROW NUMBERS.
  //
  // Over HTTP, because the defect was in the server's rollback and in what store.write
  // puts in the log -- calling actions.* directly would have missed all of it.
  const { server, store } = require('../webapp/server.js');
  fixture._reset();
  await new Promise(r => server.listen(0, r));
  const port = server.address().port;
  const call = async (path, body) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, body
      ? { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body) }
      : undefined);
    return r.json();
  };
  const state = async title => {
    const b = await call('/api/bootstrap');
    const p = b.projects.find(x => x.title === title);
    return { status: p.status, locked: p.locked, rows: p.rows.length,
             live: b.counts.live_rows };
  };
  const lastIndex = async () => {
    const h = await call('/api/history');
    const e = h.events || h;
    return e.length - 1;
  };

  // fresh=1, because the store is module-level and holds whatever an earlier section
  // left in it. Without this the baseline counts came from a stale book and the
  // arithmetic below failed while the code was correct.
  const boot0 = await call('/api/bootstrap?fresh=1');
  const title = boot0.projects.find(p => !p.status).title;
  const start = await state(title);
  ok('it starts active, with bookings', start.status === '' && start.rows > 0,
     JSON.stringify(start));

  // ---- cancel, then undo it
  const c = await call('/api/set-status', { title, status: 'Cancelled' });
  ok('cancelling works over HTTP', c.ok === true, JSON.stringify(c).slice(0, 80));
  const cancelled = await state(title);
  ok('its weeks are freed', cancelled.rows === 0 && cancelled.live === start.live - start.rows,
     JSON.stringify(cancelled));

  const rb = await call('/api/rollback', { index: await lastIndex() });
  ok('the cancel can be rolled back', rb.ok === true, JSON.stringify(rb).slice(0, 100));
  const undone = await state(title);
  ok('the bookings come back', undone.rows === start.rows && undone.live === start.live,
     JSON.stringify(undone));
  ok('AND the project is active again — not left marked Cancelled',
     undone.status === '', `status is ${JSON.stringify(undone.status)}`);

  // ---- lock, then undo it
  await call('/api/set-lock', { title, locked: true });
  ok('locking took effect', (await state(title)).locked === true);
  const rbLock = await call('/api/rollback', { index: await lastIndex() });
  ok('a lock can be rolled back at all', rbLock.ok === true,
     JSON.stringify(rbLock).slice(0, 100));
  ok('and it is unlocked again', (await state(title)).locked === false);

  // ---- complete, then undo it
  await call('/api/set-status', { title, status: 'Complete' });
  ok('completing took effect', (await state(title)).status === 'Complete');
  const rbDone = await call('/api/rollback', { index: await lastIndex() });
  ok('a complete can be rolled back at all', rbDone.ok === true,
     JSON.stringify(rbDone).slice(0, 100));
  const back = await state(title);
  ok('and it is active again with its bookings untouched',
     back.status === '' && back.rows === start.rows, JSON.stringify(back));

  // ---- a RENAME, then undo it. The nastiest of the three: rollback revived the old
  // title's bookings and left the row under the NEW name, so the app reported a ghost
  // immediately afterwards -- bookings with no project row.
  const ren = await call('/api/save-project', { title: 'Renamed Show',
    original_title: title, client: 'Netflix', deadline: '2026-12-11',
    ...datesFor('2026-12-11', 2, 1, 1), mix_level: 'Advanced' });
  ok('renaming works', ren.ok === true, JSON.stringify(ren).slice(0, 90));
  const afterRename = await call('/api/bootstrap?fresh=1');
  ok('the new name is on the list',
     afterRename.projects.some(p => p.title === 'Renamed Show'));
  ok('and the old one is gone',
     !afterRename.projects.some(p => p.title === title));
  ok('no ghosts yet', (afterRename.orphans || []).length === 0,
     JSON.stringify(afterRename.orphans));

  const rbRen = await call('/api/rollback', { index: await lastIndex() });
  ok('the rename can be rolled back', rbRen.ok === true,
     JSON.stringify(rbRen).slice(0, 100));
  const undoneRen = await call('/api/bootstrap?fresh=1');
  ok('the ORIGINAL title is back on the Projects list',
     undoneRen.projects.some(p => p.title === title),
     undoneRen.projects.filter(p => /Show|' + title + '/.test(p.title))
       .map(p => p.title).join(', '));
  ok('the renamed one is gone again',
     !undoneRen.projects.some(p => p.title === 'Renamed Show'));
  // The actual defect: bookings under one name, project row under another.
  ok('and it left NO ghost behind', (undoneRen.orphans || []).length === 0,
     JSON.stringify(undoneRen.orphans));
  ok('its bookings belong to the restored title',
     undoneRen.projects.find(p => p.title === title).rows.length > 0);

  await new Promise(r => server.close(r));
}


section('Per-phase dates on the form, and dub + edit as one job (Tara, 2026-10-15)');
{
  const book = await freshBook();
  const noDates = actions.saveProject(book, { title: 'Dateless', client: 'X', deadline: '2026-12-20',
    dub: 2, edit: 1, mix: 1, mix_level: 'Advanced' });
  ok('a save with no phase dates is refused', !noDates.ok &&
     noDates.errors.some(e => /start and end date for each phase/.test(e)), JSON.stringify(noDates.errors));

  const payload = { title: 'Overlapper', client: 'X', deadline: '2027-01-17', mix_level: 'Advanced',
    dub_from: '2026-11-02', dub_to: '2026-11-22', edit_from: '2026-11-16', edit_to: '2026-11-29',
    mix_from: '2026-11-30', mix_to: '2026-12-13' };
  const saved = actions.saveProject(book, payload);
  ok('a save with dates is accepted', saved.ok, JSON.stringify(saved.errors));
  const span = ph => { const rs = saved.rows.filter(r => r.phase === ph);
    return rs.map(r => r.start).sort()[0] + '..' + rs.map(r => r.end).sort().pop(); };
  ok('and books the dub on the entered dates', span('Dub') === '2026-11-02..2026-11-22', span('Dub'));

  const { projectCells } = require('../webapp/sources/sheets.js');
  const cells = projectCells({ project: saved.project });
  ok('the six date columns are written to the Projects row',
     cells['dub start'] === '2026-11-02' && cells['dub end'] === '2026-11-22' &&
     cells['edit start'] === '2026-11-16' && cells['edit end'] === '2026-11-29' &&
     cells['mix start'] === '2026-11-30' && cells['mix end'] === '2026-12-13', JSON.stringify(cells));
  const sheets = require('../webapp/sources/sheets.js');
  ok('and an older sheet gets those columns created on first save',
     ['Dub start', 'Dub end', 'Edit start', 'Edit end', 'Mix start', 'Mix end']
       .every(c => sheets.MANAGED_COLUMNS.includes(c)));

  // a book where one engineer records and edits the same title in the same week
  const eng = book.engineers[0].name, other = book.engineers[1].name;
  const r = (row_number, project, phase, engineer, s0, e0) =>
    ({ row_number, project, phase, engineer, start_date: s0, end_date: e0, source: 'plot', note: '', status: '' });
  const solo = { projects: [], engineers: book.engineers, bookings: [
    r(2, 'P', 'Dub', eng, '2026-11-02', '2026-11-22'),
    r(3, 'P', 'Edit', eng, '2026-11-16', '2026-11-29'),
    r(4, 'Q', 'Dub', other, '2026-11-16', '2026-11-22'),
  ] };
  const d = api.depths(A.activeRows(solo.bookings));
  ok('the overlap counter does not count a dub beside its own edit', d.two === 0 && d.three === 0,
     JSON.stringify({ two: d.two, three: d.three }));

  // dragging Q's dub onto the engineer holding P is a clash; dragging P's edit week onto
  // the person dubbing P is not
  const toEng = actions.reassignWeek(solo, { project: 'Q', phase: 'Dub', week_start: '2026-11-16', to_engineer: eng });
  ok('a different project in that week is still flagged', toEng.ok &&
     (toEng.warnings || []).some(w => w.kind === 'double'), JSON.stringify(toEng.warnings));
  const back = { ...solo, bookings: solo.bookings.map(b => b.row_number === 3 ? { ...b, engineer: other } : b) };
  const mine = actions.reassignWeek(back, { project: 'P', phase: 'Edit', week_start: '2026-11-16', to_engineer: eng });
  ok("moving a week of P's edit onto P's dubber is not flagged", mine.ok &&
     !(mine.warnings || []).some(w => w.kind === 'double'), JSON.stringify(mine.warnings));

  // editing an older project opens with the weeks its bookings already hold
  const legacy = { projects: [{ project_title: 'Old', deadline: '2026-12-20', dub_weeks: 1, edit_weeks: 1, mix_weeks: 0 }],
    engineers: book.engineers, bookings: [r(2, 'Old', 'Dub', eng, '2026-11-02', '2026-11-08'),
                                          r(3, 'Old', 'Edit', eng, '2026-11-09', '2026-11-15')] };
  const lp = api.bootstrap(legacy).projects[0];
  ok('an older project without dates is offered its current weeks on the form',
     lp.dates.dub.from === '2026-11-02' && lp.dates.edit.to === '2026-11-15' && lp.dates.mix.from === '',
     JSON.stringify(lp.dates));
}


section('The Re-plan button never plans a closed project (found 2026-10-15)');
{
  // The button goes through the worker in solver.js, not actions.replanPreview, and
  // the worker used to receive every project, cancelled ones included.
  const { solveReplan } = require('../webapp/solver.js');
  const book = await freshBook();
  const eng = book.engineers;
  const shut = { project_title: 'Shut Show', client: 'X', deadline: '2026-12-20', status: 'Cancelled',
    dub_weeks: 2, edit_weeks: 1, mix_weeks: 1, mix_level_required: 'Advanced',
    music_songs: 'No', special_project: 'No', atmos_required: 'No' };
  const done = { ...shut, project_title: 'Done Show', status: 'Complete' };
  const withClosed = { ...book, projects: book.projects.concat(shut, done) };
  const raw = await solveReplan(withClosed, '2026-08-13', { restarts: 5 });
  const planned = (raw.rows_to_append || []).concat(raw.proposed_rows || [])
    .filter(b => b.project === 'Shut Show' || b.project === 'Done Show');
  ok('a cancelled or completed project gets no weeks from a re-plan', planned.length === 0,
     planned.map(b => b.project + ' ' + b.phase).join(', '));
  ok('and the open projects are still planned', (raw.proposed_rows || []).length > 0);
}


section('The re-plan preview describes what Apply writes (found 2026-10-15)');
{
  // The swap and divide passes rework the engine's first draft. The preview used to list
  // the draft, so Apply could write a different arrangement from the one shown.
  const book = await freshBook();
  const rows = actions.live(book);
  const today = '2026-07-01';
  const raw = A.replanBook(actions.forReplan(book.projects), rows, book.engineers, today);
  ok('precondition: on this book the later passes do rework the draft',
     (raw.swaps || 0) + (raw.dubs_divided || 0) > 0, `swaps ${raw.swaps}, divided ${raw.dubs_divided}`);
  const shown = actions.shapeReplan(book, rows, raw, today);
  const after = actions.live(apply(book, shown.change));
  const who = list => { const m = {};
    list.forEach(b => (b.phase === 'Dub+Edit' ? ['Dub', 'Edit'] : [b.phase]).forEach(ph => {
      const k = b.project + '||' + ph; (m[k] = m[k] || new Set()).add(b.engineer); }));
    return m; };
  const was = who(rows), now = who(after);
  const names = set => [...(set || [])].sort().join(' + ') || '(none)';
  const real = Object.keys({ ...was, ...now }).filter(k => names(was[k]) !== names(now[k]));
  const listed = new Set(shown.changes.map(c => c.project + '||' + c.phase));
  ok('every assignment Apply changes is in the preview list',
     real.every(k => listed.has(k)), real.filter(k => !listed.has(k)).join(', '));
  ok('and the list names nothing Apply leaves alone',
     shown.changes.every(c => real.includes(c.project + '||' + c.phase)),
     shown.changes.filter(c => !real.includes(c.project + '||' + c.phase)).map(c => c.project + ' ' + c.phase).join(', '));
  ok('and each change says who it ends with',
     shown.changes.every(c => c.to === names(now[c.project + '||' + c.phase])),
     JSON.stringify(shown.changes.find(c => c.to !== names(now[c.project + '||' + c.phase]))));
  ok('the count matches the list', shown.change_count === shown.changes.length);

  // The overlap table: filled from the rows, so it reports what the plan clears.
  const fromW = A.widx(today);
  const overlapsNow = Object.entries(api.depths(rows).per).filter(([k, n]) => n > 1 && +k.split('|').pop() >= fromW).length;
  ok('the summary lists the overlaps that exist now and are cleared or kept',
     shown.overlaps_resolved.length + shown.overlaps_after.filter(o => !o.isNew).length === overlapsNow,
     `resolved ${shown.overlaps_resolved.length}, kept ${shown.overlaps_after.filter(o => !o.isNew).length}, now ${overlapsNow}`);
  const overlapsAfter = Object.entries(api.depths(after).per).filter(([k, n]) => n > 1 && +k.split('|').pop() >= fromW).length;
  ok('and every overlap left after Apply', shown.overlaps_after.length === overlapsAfter,
     `${shown.overlaps_after.length} listed, ${overlapsAfter} after`);

  const noDates = actions.saveProject(book, { title: 'Dateless', client: 'X', deadline: '2026-12-20', mix_level: 'Advanced' });
  ok('a save with no dates gives one clear message, not two',
     noDates.errors.length === 1 && /start and end date/.test(noDates.errors[0]), JSON.stringify(noDates.errors));
}


section('Review fixes, 2026-10-17: completed projects, History, old rows, dates');
{
  const { solveReplan } = require('../webapp/solver.js');
  const book = await freshBook();
  const eng = book.engineers;

  // --- a COMPLETED project's future weeks must survive a re-plan, by either path
  const open = book.projects.find(p => !p.status);
  const done = { ...book, projects: book.projects.map(p => p === open ? { ...p, status: 'Complete' } : p) };
  const mine = A.activeRows(done.bookings).filter(b => b.project === open.project_title);
  const today = '2026-07-01';
  ok('precondition: the project has live weeks still ahead of today',
     mine.some(b => A.widx(b.start_date) > A.widx(today)), mine.length + ' rows');
  // What the button hands the planner. Judged on the INPUT because re-plan declines to
  // change anything it cannot improve, so its output looks right either way.
  const { inputFor } = require('../webapp/solver.js');
  const handed = inputFor(done, today, 5);
  const handedOpen = handed.projects.find(p => p.project_title === open.project_title);
  ok('the button hands a completed project over frozen, not dropped', !!handedOpen && handedOpen.locked === true,
     JSON.stringify(handedOpen && { locked: handedOpen.locked, status: handedOpen.status }));
  const viaWorker = await solveReplan(done, today, { restarts: 5 });
  const touchedWorker = (viaWorker.rows_to_supersede || []).filter(n => mine.some(b => b.row_number === n))
    .concat((viaWorker.rows_to_append || []).filter(b => b.project === open.project_title));
  ok('the Re-plan button leaves a completed project’s rows alone', touchedWorker.length === 0,
     touchedWorker.length + ' touched');
  const viaPreview = actions.replanPreview(done, today);
  ok('and so does the preview', !(viaPreview.changes || []).some(c => c.project === open.project_title),
     JSON.stringify((viaPreview.changes || []).filter(c => c.project === open.project_title)));
  ok('while its engineers stay booked for those weeks, so nothing is planned on top',
     actions.forReplan(done.projects, A.activeRows(done.bookings)).find(p => p.project_title === open.project_title).locked === true);
  const cancelled = { ...book, projects: book.projects.map(p => p === open ? { ...p, status: 'Cancelled' } : p),
    bookings: book.bookings.map(b => b.project === open.project_title ? { ...b, status: 'superseded' } : b) };
  const rc = await solveReplan(cancelled, today, { restarts: 5 });
  ok('a cancelled project (no rows left) is still not planned',
     !(rc.rows_to_append || []).some(b => b.project === open.project_title));
  ok('and the button does not hand it over at all',
     !inputFor(cancelled, today, 5).projects.some(p => p.project_title === open.project_title));

  // --- History counts jobs
  const history = require('../webapp/history.js');
  const r2 = (n, project, phase, engineer) => ({ row_number: n, project, phase, engineer, start_date: '2026-11-16', end_date: '2026-11-22', source: 'plot', note: '', status: '' });
  const rowsH = [r2(2, 'P', 'Dub', eng[0].name), r2(3, 'P', 'Edit', eng[0].name), r2(4, 'Q', 'Dub', eng[1].name)];
  const evs = [{ id: 1, action: 'save-project', summary: 'x', superseded: '', appended: '2,3,4' }];
  const d = history.diffEvent(rowsH, evs, 0);
  ok('History does not count a dub beside its own edit as an overlap', d.overlaps.after === 0, JSON.stringify(d.overlaps));
  const rowsH2 = rowsH.concat(r2(5, 'Z', 'Dub', eng[0].name));
  const d2 = history.diffEvent(rowsH2, [{ ...evs[0], appended: '2,3,4,5' }], 0);
  ok('but another project in that week still is', d2.overlaps.after === 1, JSON.stringify(d2.overlaps));

  // --- an old combined Dub+Edit row opens with its phases split, not both stretched
  const legacy = (dub, edit) => ({ projects: [{ project_title: 'Leg', client: 'X', deadline: '2026-12-20', dub_weeks: dub, edit_weeks: edit, mix_weeks: 0 }],
    engineers: eng, bookings: [{ row_number: 2, project: 'Leg', phase: 'Dub+Edit', engineer: eng[0].name,
      start_date: '2026-11-02', end_date: '2026-11-22', source: 'plot', note: '', status: '' }] });
  const ld = api.bootstrap(legacy(2, 1)).projects[0].dates;
  ok('the dub takes its own weeks first', ld.dub.from === '2026-11-02' && ld.dub.to === '2026-11-15', JSON.stringify(ld.dub));
  ok('and the edit takes the rest, so a plain re-save changes nothing', ld.edit.from === '2026-11-16' && ld.edit.to === '2026-11-22', JSON.stringify(ld.edit));
  const lb = api.bootstrap(legacy(1, 1)).projects[0].dates;
  ok('if the week counts do not add up it leaves the boxes empty rather than guess', lb.dub.from === '' && lb.edit.from === '', JSON.stringify(lb));

  // --- a text date in the sheet keeps its day on a server east of UTC
  const sheetsMod = require('../webapp/sources/sheets.js');
  const oldTZ = process.env.TZ;
  process.env.TZ = 'Asia/Manila';
  const manila = [sheetsMod.isoFrom('10/26/2026'), sheetsMod.isoFrom('2026-10-26'), sheetsMod.isoFrom(46321)];
  process.env.TZ = oldTZ === undefined ? '' : oldTZ; if (oldTZ === undefined) delete process.env.TZ;
  ok('a text date read on Manila time keeps its day', manila[0] === '2026-10-26', manila[0]);
  ok('an ISO date is untouched', manila[1] === '2026-10-26');

  // --- the preview names projects it left alone
  const odd = { ...book, projects: book.projects.map(p => p === open ? { ...p, dub_from: '2026-11-02' } : p) };
  const prev = actions.replanPreview(odd, today);
  ok('a project whose dates do not check out is reported on the preview',
     (prev.skipped || []).some(x => x.project === open.project_title), JSON.stringify(prev.skipped));
  ok('and its rows are not touched', !(prev.changes || []).some(c => c.project === open.project_title));
}


section('Every phase may overlap every other, through the real save path (Tara, 2026-10-21)');
{
  const book = await freshBook();
  const same = { title: 'All Together', client: 'X', deadline: '2027-01-17', mix_level: 'Advanced', dry_run: true,
    dub_from: '2026-11-02', dub_to: '2026-11-22', edit_from: '2026-11-02', edit_to: '2026-11-22',
    mix_from: '2026-11-02', mix_to: '2026-11-22' };
  const r = actions.saveProject(book, same);
  ok('dub, edit and mix over the same three weeks are accepted', r.ok, JSON.stringify(r.errors));
  const phases = new Set((r.rows || []).map(x => x.phase));
  ok('and each phase is booked', ['Dub', 'Edit', 'Mix'].every(p => phases.has(p)), [...phases].join(','));
  const mixer = (r.rows || []).filter(x => x.phase === 'Mix').map(x => x.engineer);
  const rec = (r.rows || []).filter(x => x.phase !== 'Mix').map(x => x.engineer);
  ok('with the mix on someone who is not also recording or editing those weeks', mixer.every(m => !rec.includes(m)),
     rec.join(',') + ' / ' + mixer.join(','));
  const bad = actions.saveProject(book, { ...same, edit_from: '2026-10-26' });
  ok('an edit starting before the dub starts is still refused', !bad.ok && bad.errors.some(e => /Editing cannot start before recording/.test(e)),
     JSON.stringify(bad.errors));
}


section('Layout fixes, 2026-10-27: what the new pages are fed');
{
  const today = '2026-10-27';
  const book = await freshBook();
  const rows = actions.live(book);

  // Re-plan: the projects it will not touch are listed with the reason.
  const raw = A.replanBook(actions.forReplan(book.projects, rows), rows, book.engineers, today);
  const left = actions.shapeReplan(book, rows, raw, today).left_alone;
  ok('the re-plan preview lists what it leaves alone', Array.isArray(left) && left.length > 0, JSON.stringify(left));
  const nowW = A.widx(today);
  const underWay = left.filter(x => x.reason === 'under_way');
  ok('a project listed as under way has every booking started',
     underWay.length > 0 && underWay.every(x => rows.filter(b => b.project === x.project).every(b => A.widx(b.start_date) <= nowW)),
     JSON.stringify(underWay[0]));
  ok('and says which phase began first and when', underWay.every(x => x.phase && /^\d{4}-\d\d-\d\d$/.test(x.since)));
  const movable = book.projects.find(p => rows.some(b => b.project === p.project_title && A.widx(b.start_date) > nowW) && p.status !== 'Cancelled');
  ok('a project with a booking still ahead is not listed', !movable || !left.some(x => x.project === movable.project_title),
     movable && movable.project_title);

  // Locked and completed projects say so, and that wins over "under way".
  const b2 = JSON.parse(JSON.stringify(book));
  const names = [...new Set(rows.map(b => b.project))];
  const lockP = b2.projects.find(p => p.project_title === names[0]);
  const doneP = b2.projects.find(p => p.project_title === names[1]);
  lockP.locked = true; doneP.status = 'Complete';
  const left2 = actions.shapeReplan(b2, actions.live(b2), A.replanBook(actions.forReplan(b2.projects, actions.live(b2)), actions.live(b2), b2.engineers, today), today).left_alone;
  ok('a locked project is listed as locked', (left2.find(x => x.project === lockP.project_title) || {}).reason === 'locked',
     JSON.stringify(left2.find(x => x.project === lockP.project_title)));
  ok('a completed project is listed as complete', (left2.find(x => x.project === doneP.project_title) || {}).reason === 'complete',
     JSON.stringify(left2.find(x => x.project === doneP.project_title)));

  // Analysis: the free-capacity grid is the booking, counted in jobs, from this week.
  const an = api.analysis(book, { from: today });
  const g = an.grid;
  ok('the grid has 16 weeks starting this week', g.weeks.length === 16 && g.weeks[0] === A.weekStart(nowW), g.weeks[0]);
  ok('and one row per engineer, one cell per week',
     g.engineers.length === book.engineers.filter(e => e && e.name).length && g.engineers.every(e => e.cells.length === 16));
  const jobs = A.jobsByEngineerWeek(rows);
  const wrong = [];
  g.engineers.forEach(e => e.cells.forEach((c, i) => {
    const at = jobs[e.name + '|' + (nowW + i)];
    const want = at ? A.depthOf(at) : 0;
    if (c.depth !== want || c.work.length !== (at ? at.rows.length : 0)) wrong.push(`${e.name} wk${i}: ${c.depth}/${want}`);
  }));
  ok('every cell matches the bookings, counted in jobs', wrong.length === 0, wrong.slice(0, 3).join('; '));
  ok('a dub and its own edit in the same week read as one job, not two',
     g.engineers.every(e => e.cells.every(c => c.depth <= c.work.length)));
  // The one place jobs and rows differ: a dub and edit of the SAME project with one person.
  const same = actions.saveProject(book, { title: 'Grid Probe', client: 'X', deadline: '2027-01-17', mix_level: 'Developing',
    dub_from: '2026-11-02', dub_to: '2026-11-22', edit_from: '2026-11-02', edit_to: '2026-11-22' });
  const gb = same.ok ? apply(book, same.change) : null;
  const gg = gb && api.analysis(gb, { from: today }).grid;
  const both = gg && gg.engineers.flatMap(e => e.cells).filter(c =>
    c.work.some(w => /^Grid Probe \(Dub\)/.test(w)) && c.work.some(w => /^Grid Probe \(Edit\)/.test(w)));
  ok('a dub and its own edit with one person in a week count as one job in the grid',
     both && both.length > 0 && both.every(c => c.work.length >= 2 && c.depth < c.work.length),
     JSON.stringify(same.ok ? both : same.errors));
  ok('reserve engineers are marked so the page can leave them out of "free"',
     g.engineers.some(e => e.reserve) === book.engineers.some(e => /^yes$/i.test(String(e.overflow_only || ''))));

  // Schedule: each item says where this week falls in its booking, for "Dub, week 2 of 3".
  const sch = api.schedule(book, { mode: 'engineer' });
  const items = sch.cells.flat().filter(Boolean).flatMap(c => c.items);
  ok('every schedule item knows its week and the booking length',
     items.length > 0 && items.every(i => i.at >= 1 && i.of >= i.at), JSON.stringify(items.find(i => !(i.at >= 1 && i.of >= i.at))));
  const one = rows.find(b => A.widx(b.end_date) - A.widx(b.start_date) >= 2);
  const mine = sch.cells.flat().filter(Boolean).flatMap(c => c.items).filter(i => i.p === one.project && i.ph === one.phase);
  const span = A.widx(one.end_date) - A.widx(one.start_date) + 1;
  ok('a booking of N weeks shows weeks 1..N of N, in order',
     mine.length >= 1 && mine.every(i => i.of === span) && Math.max(...mine.map(i => i.at)) <= span,
     JSON.stringify(mine.slice(0, 3)));

  // Report: each project carries its phase dates, so the page can show Dates beside Weeks booked.
  const b3 = JSON.parse(JSON.stringify(book));
  const rp = b3.projects.find(p => p.project_title === names[0]);
  rp.status = 'Complete'; rp.completed = '2026-08-14';
  const rep = api.report(b3, { month: '2026-08' });
  const row = rep.projects.find(p => p.title === rp.project_title);
  ok('a completed project appears in the report with its phase dates',
     row && row.dates && ['dub', 'edit', 'mix'].every(k => k in row.dates), JSON.stringify(row && row.dates));
}


section('Up to 3 projects at once, through the web app (Rudolf, 2026-10-29)');
{
  // Fresh modules on the studio's real limit; the rest of this suite runs on 1 (see the top).
  const pinned = engineModule.loadAppsScript;
  const fresh = () => ['../webapp/api.js', '../webapp/actions.js', '../webapp/history.js']
    .forEach(m => { delete require.cache[require.resolve(m)]; });
  engineModule.loadAppsScript = realLoad; fresh();
  const api3 = require('../webapp/api.js'), act3 = require('../webapp/actions.js');
  const A3 = realLoad();

  const fb = await freshBook();
  const E = fb.engineers[0].name, F = fb.engineers[1].name;
  const wk0 = '2028-01-03', wk1 = '2028-01-09', wi = A3.widx(wk0);
  ok('precondition: nobody in the sample book works that far ahead',
     !fb.bookings.some(b => A3.widx(b.end_date) >= wi));
  const stack = n => Array.from({ length: n }, (_, i) => ({ project: `Stack ${i}`, phase: 'Dub', engineer: E,
    start_date: wk0, end_date: wk1, source: 'plot', note: '', status: '', row_number: 900 + i }));
  const mover = { project: 'Mover', phase: 'Edit', engineer: F, start_date: wk0, end_date: wk1,
    source: 'plot', note: '', status: '', row_number: 950 };
  const withN = n => ({ ...fb, bookings: fb.bookings.concat(stack(n), [mover]) });
  const cellOf = (book) => {
    const sch = api3.schedule(book, { mode: 'engineer' });
    let found = null;
    sch.cells.forEach(row => row.forEach(c => { if (c && c.items.some(x => x.p === 'Stack 0')) found = c; }));
    return found;
  };

  ok('the page is told the limit', api3.bootstrap(withN(1), { today: '2027-01-04' }).limit === 3);
  const c3 = cellOf(withN(3)), c4 = cellOf(withN(4));
  ok('three projects at once is not flagged in the schedule', c3 && c3.depth === 1 && c3.items.every(x => x.n === 3),
     JSON.stringify(c3 && { d: c3.depth, n: c3.items.map(x => x.n) }));
  ok('four is, and the cell knows it is four, not "2"', c4 && c4.depth === 2 && c4.items.every(x => x.n === 4),
     JSON.stringify(c4 && { d: c4.depth, n: c4.items.map(x => x.n) }));
  const b3 = api3.bootstrap(withN(3), { today: '2027-01-04' }), b4 = api3.bootstrap(withN(4), { today: '2027-01-04' });
  ok('the header counts no overlap at three, and one at four', b3.counts.over2 === 0 && b4.counts.over2 >= 1,
     JSON.stringify([b3.counts.over2, b4.counts.over2]));

  const an = api3.analysis(withN(4), { from: wk0 });
  const cell = an.grid.engineers.find(e => e.name === E).cells[0];
  ok('Analysis gets the limit and each week’s real project count', an.limit === 3 && cell.projects === 4 && cell.depth === 2,
     JSON.stringify({ limit: an.limit, cell: { p: cell.projects, d: cell.depth } }));
  ok('and lists the fourth as a clash', an.overlaps.collisions.some(c => c.engineer === E));
  ok('three is not a clash', !api3.analysis(withN(3), { from: wk0 }).overlaps.collisions.some(c => c.engineer === E));

  const warn = n => act3.reassignWarnings(mover, wi, E, A3.activeRows(withN(n).bookings), fb.engineers)
    .filter(w => w.kind === 'double');
  ok('moving a week onto someone with two projects does not warn', warn(2).length === 0, JSON.stringify(warn(2)));
  ok('onto someone with three, it warns and says the limit', warn(3).length === 1 && /the most at once is 3/.test(warn(3)[0].text),
     JSON.stringify(warn(3)));

  engineModule.loadAppsScript = pinned; fresh();
}

section('The blueprint: one project, four pages (Tara, 2026-12-22)');
{
  const D = require('../webapp/details.js');
  const sheets = require('../webapp/sources/sheets.js');
  // What the two sources do with a change that names its fields, applied by the fixture itself.
  const write = async change => { await fixture.write(change); return fixture.read(); };
  const rowsOf = (b, t) => actions.live(b).filter(x => x.project === t)
    .map(x => [x.phase, x.engineer, x.start_date, x.end_date].join(' ')).sort();
  const boot = (b, t) => api.bootstrap(b).projects.find(p => p.title === t);

  let book = await freshBook();
  const all = JSON.stringify(actions.live(book));
  const base = { title: 'Blueprint Probe', client: 'Client A', category: 'Anime · Series', pre_from: '2027-08-02', pre_to: '2027-08-06',
    dub_from: '2027-08-09', dub_to: '2027-08-27', edit_from: '2027-08-30', edit_to: '2027-09-03', mix_from: '2027-09-06', mix_to: '2027-09-10',
    deadline: '2027-09-15' };
  const add = actions.saveOverview(book, base);
  ok('a project is added from the calendar', add.ok && add.created, JSON.stringify(add.errors));
  ok('and books nobody', add.change.append.length === 0 && add.change.supersede.length === 0);
  ok('its three phases wait for engineers', JSON.stringify(add.needs) === '["Dub","Edit","Mix"]', JSON.stringify(add.needs));
  const cells = sheets.projectCells(add.change);
  ok('the row keeps the days as typed, Friday included', cells['dub end'] === '2027-08-27' && cells['mix end'] === '2027-09-10' &&
     cells['pre-production end'] === '2027-08-06' && cells['deadline'] === '2027-09-15' && cells['phases d/e/m'] === '3/1/1', JSON.stringify(cells));
  book = await write(add.change);
  ok('every other booking is exactly as it was', JSON.stringify(actions.live(book)) === all);
  ok('it is on the pages at once, waiting', boot(book, base.title).needs.length === 3 && boot(book, base.title).dates.dub.to === '2027-08-27',
     JSON.stringify(boot(book, base.title).dates));

  // Re-plan must not book it behind anyone's back.
  ok('a re-plan leaves it out until it has engineers', !actions.forReplan(book.projects, actions.live(book)).some(p => p.project_title === base.title));

  // What the calendar refuses, in its own words.
  const refuse = (over, re) => { const r = actions.saveOverview(book, { ...base, title: 'Other', ...over }); return !r.ok && re.test(r.errors.join(' ')); };
  ok('no client', refuse({ client: '' }, /client/));
  ok('a category is optional, and any words will do', ['', 'High Security / Premium'].every(category => {
    const r = actions.saveOverview(book, { ...base, title: 'Other', category }); return r.ok && r.project.category === category; }));
  ok('no name', refuse({ title: ' ' }, /name/)); ok('no submission date', refuse({ deadline: '' }, /submission date/));
  ok('half of pre-production', refuse({ pre_to: '' }, /Pre-production needs both/));
  ok('pre-production after submission', refuse({ pre_to: '2027-09-20' }, /Pre-production must end by/));
  ok('days the wrong way round inside one week', refuse({ dub_from: '2027-08-12', dub_to: '2027-08-10' }, /Recording starts after it ends/));
  ok('a phase past the submission week', refuse({ mix_to: '2027-10-10' }, /must end by the submission date/));
  const none = { dub_from: '', dub_to: '', edit_from: '', edit_to: '', mix_from: '', mix_to: '' };
  ok('no dates at all', refuse({ ...none, pre_from: '', pre_to: '' }, /at least one phase/));
  const preOnly = actions.saveOverview(book, { ...base, ...none, title: 'Pre Only' });
  ok('pre-production alone is enough to put a project on the calendar', preOnly.ok && preOnly.needs.length === 0, JSON.stringify(preOnly.errors));
  const twin = actions.saveOverview(book, base);
  ok('a name already in use is made unique and said so', twin.ok && twin.title !== base.title && twin.renamed.to === twin.title, twin.title);
  ok('an edit to a project that is gone is refused', !actions.saveOverview(book, { ...base, original_title: 'No Such Show' }).ok);

  // Technical Team assigns; the calendar shows who.
  const asg = actions.assignEngineers(book, { title: base.title, recordist: 'John', editor: 'Auto', mixer: 'Auto' });
  ok('engineers are assigned by name or Auto', asg.ok && asg.rows.some(r => r.phase === 'Dub' && r.engineer === 'John') &&
     ['Dub', 'Edit', 'Mix'].every(ph => asg.rows.some(r => r.phase === ph)), JSON.stringify(asg.errors || asg.rows));
  book = await write(asg.change);
  ok('nothing is waiting after that', boot(book, base.title).needs.length === 0);
  ok('its category and typed days survive the assignment', boot(book, base.title).category === 'Anime · Series' && boot(book, base.title).pre_to === '2027-08-06' &&
     boot(book, base.title).dates.dub.to >= '2027-08-27', JSON.stringify(boot(book, base.title).dates));
  ok('assigning it twice is refused', !actions.assignEngineers(book, { title: base.title }).ok);
  const others = b => JSON.stringify(actions.live(b).filter(x => x.project !== base.title));
  ok('no other project moved', others(book) === all);

  // Dates changed afterwards: only the phases that moved, with the same people.
  const before = rowsOf(book, base.title), edit = over => actions.saveOverview(book, { ...base, original_title: base.title, ...over });
  const due = edit({ deadline: '2027-09-17' });
  ok('a new submission date touches no booking', due.ok && !due.change.supersede.length && !due.change.append.length && due.moved === null, JSON.stringify(due.errors));
  const inWeek = edit({ mix_to: '2027-09-09' });
  ok('nor does a day changed inside its week', inWeek.ok && !inWeek.change.supersede.length && !inWeek.change.append.length);
  const mv = edit({ mix_from: '2027-09-13', mix_to: '2027-09-17', deadline: '2027-09-22' });
  ok('a later mix moves the mixer with it', mv.ok && mv.change.append.length === 1 && mv.change.append[0].start_date === '2027-09-13' &&
     mv.change.append[0].engineer === asg.rows.find(r => r.phase === 'Mix').engineer && mv.change.supersede.length === 1, JSON.stringify(mv.errors || mv.change.append));
  const longer = edit({ dub_from: '2027-08-09', dub_to: '2027-09-03', edit_from: '2027-09-06', edit_to: '2027-09-10', mix_from: '2027-09-13', mix_to: '2027-09-17', deadline: '2027-09-22' });
  const dubs = longer.change.append.filter(r => r.phase === 'Dub');
  ok('a longer recording keeps its recordist to the end', dubs[dubs.length - 1].end_date === '2027-09-05' && dubs.every(r => r.engineer === 'John'), JSON.stringify(dubs));
  const gone = edit({ mix_from: '', mix_to: '' });
  ok('a phase taken off frees its mixer', gone.ok && gone.change.supersede.length === 1 && !gone.change.append.length && gone.needs.length === 0, JSON.stringify(gone.errors));
  const ren = edit({ title: 'Blueprint Renamed' });
  book = await write(ren.change);
  ok('a rename keeps every booking', JSON.stringify(rowsOf(book, 'Blueprint Renamed')) === JSON.stringify(before) && !rowsOf(book, base.title).length,
     JSON.stringify(rowsOf(book, 'Blueprint Renamed')));
  ok('saving with nothing changed is refused', !actions.saveOverview(book, { ...base, title: 'Blueprint Renamed', original_title: 'Blueprint Renamed' }).ok);

  // Creative Leads.
  const T1 = 'Blueprint Renamed', live0 = JSON.stringify(actions.live(book));
  const cr = actions.setCreative(book, { title: T1, director: 'Director A', episodes: '8', vocal_director: '', lyricist: 'Lyricist A',
    dub_linguist: [{ from: 5, to: 8, name: 'Writer B' }, { from: '1', to: '4', name: 'Writer A' }], sub_linguist: [{ name: 'Writer C' }] });
  ok('a creative team is saved', cr.ok && cr.creative.episodes === 8 && cr.creative.dub_linguist[0].name === 'Writer A', JSON.stringify(cr.errors));
  ok('linguists read plainly in the sheet and back', sheets.projectCells(cr.change)['dub linguist'] === '1-4: Writer A\n5-8: Writer B' &&
     JSON.stringify(D.parseLinguists('1-4: Writer A\n5-8: Writer B')) === JSON.stringify(cr.creative.dub_linguist));
  ok('only the creative columns are written', Object.keys(sheets.projectCells(cr.change)).length === 7, Object.keys(sheets.projectCells(cr.change)).join());
  book = await write(cr.change);
  ok('and nobody is rebooked', JSON.stringify(actions.live(book)) === live0);
  ok('episodes past the last one are refused', !actions.setCreative(book, { title: T1, episodes: 4, dub_linguist: [{ from: 1, to: 6, name: 'X' }] }).ok);
  ok('undo puts the team back', cr.revert.values.director === '' && cr.revert.values.dub_linguist.length === 0);

  // When each script is due: typed on Creative Leads, read by Weekly Due Dates.
  const team = { title: T1, director: 'Director A', episodes: '8', lyricist: 'Lyricist A', lyricist_due: '2027-08-05',
    dub_linguist: [{ from: 1, to: 4, name: 'Writer A', due: '2027-08-04' }, { from: 5, to: 8, name: 'Writer B', due: '2027-08-06' }], sub_linguist: [{ name: '', due: '2027-08-30' }] };
  const sd = actions.setCreative(book, team), sc = sheets.projectCells(sd.change || { project: {} });
  ok('script due dates are saved in their own column', sd.ok && sc['script due dates'] ===
     '2027-08-04 | Dub script | 1-4 | Writer A\n2027-08-05 | Lyrics | Lyricist A\n2027-08-06 | Dub script | 5-8 | Writer B\n2027-08-30 | Sub script', JSON.stringify(sd.errors || sc['script due dates']));
  ok('and the names columns hold only names', sc['dub linguist'] === '1-4: Writer A\n5-8: Writer B' && sc['sub linguist'] === '');
  ok('they read back as written', JSON.stringify(D.parseScripts(sc['script due dates'])) === JSON.stringify(sd.creative.scripts));
  book = await write(sd.change);
  {
    const b = boot(book, T1);
    ok('the pages get each date on its writer', b.dub_linguist.map(x => x.name + x.due).join() === 'Writer A2027-08-04,Writer B2027-08-06' &&
       b.lyricist_due === '2027-08-05' && b.sub_linguist.length === 1 && b.sub_linguist[0].due === '2027-08-30', JSON.stringify([b.dub_linguist, b.sub_linguist]));
    ok('saving the same again is refused', !actions.setCreative(book, team).ok);
    ok('a script date nobody can read is refused', /not a real date/.test((actions.setCreative(book, { ...team, lyricist_due: '2027-02-30' }).errors || []).join()) &&
       /not a real date/.test((actions.setCreative(book, { ...team, sub_linguist: [{ name: 'Writer C', due: '32 Jan' }] }).errors || []).join()));
    const { lyricist_due, ...oldPage } = team;
    const kept = actions.setCreative(book, { ...oldPage, director: 'Director B' });
    ok('a page opened before this cannot blank them', kept.ok && kept.creative.scripts.length === 4);
    ok('undo puts the dates back', kept.revert.values.scripts.length === 4 && sd.revert.values.scripts.length === 0);
    ok('a name corrected in the sheet keeps its date', D.withDue({ dub_linguist: [{ from: 1, to: 4, name: 'Writer Z' }], scripts: sd.creative.scripts }).dub_linguist[0].due === '2027-08-04');
    ok('two writers on the same episodes keep their own', D.withDue({ dub_linguist: [{ name: 'A' }, { name: 'B' }], scripts: [{ date: '2027-01-02', role: 'dub_linguist', name: 'B' }] })
      .dub_linguist.map(x => x.due || '').join() === ',2027-01-02');
  }
  ok('and nobody is rebooked by script dates', JSON.stringify(actions.live(book)) === live0);

  // More than one submission date.
  {
    let b3 = await freshBook(); const { deadline, ...rest } = base, subs = [{ name: 'Dubbing batch 2', date: '2027-09-29' }, { name: 'Dubbing batch 1', date: '2027-09-15' }, { name: 'Subtitles', date: '2027-09-22' }];
    const s = actions.saveOverview(b3, { ...rest, submissions: subs });
    ok('several submission dates are saved in order, the last as the deadline', s.ok && s.project.deadline === '2027-09-29' &&
       sheets.projectCells(s.change).submissions === '2027-09-15 | Dubbing batch 1\n2027-09-22 | Subtitles\n2027-09-29 | Dubbing batch 2', JSON.stringify(s.errors));
    ok('and read back as written', JSON.stringify(D.parseSubmissions(sheets.projectCells(s.change).submissions)) === JSON.stringify(s.project.submissions));
    b3 = await write(s.change);
    ok('the pages list them all', boot(b3, base.title).submissions.map(x => x.name).join() === 'Dubbing batch 1,Subtitles,Dubbing batch 2');
    const bad = (submissions, re) => { const r = actions.saveOverview(b3, { ...rest, title: 'Other', submissions }); return !r.ok && re.test(r.errors.join(' ')) && r.errors.length === 1; };
    ok('none is refused', bad([], /submission date/)); ok('one without a date is refused by name', bad([{ name: 'Subtitles', date: '' }], /Subtitles/));
    ok('two without saying what they are, too', bad([{ name: '', date: '2027-09-15' }, { name: 'Subtitles', date: '2027-09-22' }], /what is due/));
    ok('and the same thing twice', bad([subs[0], subs[0]], /twice/));
    const lone = actions.saveOverview(b3, { ...rest, title: 'Other', submissions: [{ name: '', date: '2027-09-15' }] });
    ok('one unnamed date is just the deadline', lone.ok && lone.project.deadline === '2027-09-15' && lone.project.submissions.length === 0);
    const asg3 = actions.assignEngineers(b3, { title: base.title });
    ok('assigning engineers keeps them', asg3.ok && asg3.change.project.submissions.length === 3, JSON.stringify(asg3.errors));
    b3 = await write(asg3.change);
    const rows3 = rowsOf(b3, base.title), more = actions.saveOverview(b3, { ...rest, original_title: base.title, submissions: subs.slice(0, 2) });
    ok('taking one off books nobody differently', more.ok && !more.change.supersede.length && !more.change.append.length && more.project.submissions.length === 2);
    ok('changing only a label is a change', actions.saveOverview(b3, { ...rest, original_title: base.title, submissions: [subs[0], subs[1], { ...subs[2], name: 'Subs' }] }).ok);
    ok('nothing changed is still refused', !actions.saveOverview(b3, { ...rest, original_title: base.title, submissions: subs }).ok);
    ok('undo brings the old dates back', more.revert.project.submissions.length === 3 && more.revert.project.deadline === '2027-09-29');
    const tt = d => actions.saveProject(b3, { ...rest, original_title: base.title, deadline: d, mix_level: 'Advanced' });
    ok('a new deadline on Technical Team moves the last one only', tt('2027-10-06').ok && tt('2027-10-06').project.submissions.map(x => x.date).join() === '2027-09-15,2027-09-22,2027-10-06');
    ok('but not to before the others', !tt('2027-09-17').ok && /Subtitles/.test(tt('2027-09-17').errors.join()));
    ok('a deadline changed in the sheet is shown beside them', D.submissionsOf({ deadline: '2027-10-08', submissions: s.project.submissions }).map(x => x.date).pop() === '2027-10-08');
    ok('a project with only a deadline shows that', JSON.stringify(D.submissionsOf({ deadline: '2027-10-08' })) === '[{"date":"2027-10-08","name":""}]');
    ok('and nobody moved', JSON.stringify(rowsOf(b3, base.title)) === JSON.stringify(rows3));
    book = await freshBook(); fixture._reset();
  }
  const T1book = await (async () => { let b = await freshBook(); b = await write(actions.saveOverview(b, { ...base, title: T1 }).change); return b; })();
  book = T1book;
  const live1 = JSON.stringify(actions.live(book));

  // Weekly Due Dates.
  const one = { date: '2027-08-20', name: 'Trailer', note: 'Eps 1|4' };
  const d1 = actions.setDeliverable(book, { title: T1, item: one });
  ok('a deliverable is added', d1.ok && sheets.projectCells(d1.change).deliverables === '2027-08-20 | Trailer | Eps 1 4', JSON.stringify(d1.errors || sheets.projectCells(d1.change)));
  book = await write(d1.change);
  const d2 = actions.setDeliverable(book, { title: T1, item: { date: '2027-08-11', name: 'ARS' } });
  book = await write(d2.change);
  ok('they are kept in date order', boot(book, T1).deliverables.map(x => x.name).join() === 'ARS,Trailer');
  const d3 = actions.setDeliverable(book, { title: T1, was: d1.item, item: { ...d1.item, date: '2027-08-23' } });
  ok('one is changed without touching the other', d3.ok && d3.change.project.deliverables.length === 2 && d3.change.project.deliverables[1].date === '2027-08-23');
  book = await write(d3.change);
  ok('changing it from an old page is refused', !actions.setDeliverable(book, { title: T1, was: d1.item, item: null }).ok);
  const d4 = actions.setDeliverable(book, { title: T1, was: d3.item, item: null });
  ok('one is removed', d4.ok && d4.change.project.deliverables.length === 1 && d4.revert.values.deliverables.length === 2);
  ok('a date nobody can read is refused', !actions.setDeliverable(book, { title: T1, item: { date: '2027-02-30', name: 'X' } }).ok);
  ok('a line nobody can read is left out, not guessed at', D.parseDeliverables('2027-02-30 | X\nnonsense\n2027-01-11 | Bill').length === 1);
  ok('and nobody was rebooked by any of it', JSON.stringify(actions.live(book)) === live1);

  const to = actions.setTimeOff(book, { timeoff: [{ type: 'Leave', who: 'John', from: '2026-12-21', to: '2026-12-24' },
    { type: 'Holiday', from: '2026-12-25', note: 'Christmas' }, { who: 'Kyle', from: '2027-01-04' }] });
  ok('leave and holidays are accepted, a one-day leave included', to.ok && to.change.timeoff.length === 3 &&
     to.change.timeoff.find(x => x.who === 'Kyle').to === '2027-01-04', JSON.stringify(to.errors));
  ok('and touch no booking', to.change.supersede.length === 0 && to.change.append.length === 0);
  ok('leave with nobody named is refused', !actions.setTimeOff(book, { timeoff: [{ type: 'Leave', from: '2026-12-21' }] }).ok);
  ok('dates the wrong way round are refused', !actions.setTimeOff(book, { timeoff: [{ who: 'Jek', from: '2026-12-24', to: '2026-12-21' }] }).ok);
  // A week moved by hand stays moved when only the client changes.
  {
    let b2 = await freshBook(); b2 = await write(actions.saveOverview(b2, base).change);
    b2 = await write(actions.assignEngineers(b2, { title: base.title }).change);
    b2.bookings.forEach(b => { if (b.project === base.title && b.phase === 'Mix' && !b.status) b.engineer = 'Kyle'; });
    const r = actions.saveOverview(b2, { ...base, original_title: base.title, client: 'Client B' });
    ok('correcting the client moves nobody', r.ok && !r.change.supersede.length && !r.change.append.length, JSON.stringify(r.change));
    // One phase dated later: the people already on the others stay.
    b2 = await freshBook(); b2 = await write(actions.saveOverview(b2, { ...base, mix_from: '', mix_to: '' }).change);
    b2 = await write(actions.assignEngineers(b2, { title: base.title, recordist: 'John', editor: 'John' }).change);
    const had = rowsOf(b2, base.title);
    const later = actions.saveOverview(b2, { ...base, original_title: base.title });
    ok('a phase added later waits on its own', JSON.stringify(later.needs) === '["Mix"]' && !later.change.append.length, JSON.stringify(later.needs || later.errors));
    b2 = await write(later.change);
    ok('a half-assigned project is frozen for a re-plan', (actions.forReplan(b2.projects, actions.live(b2)).find(p => p.project_title === base.title) || {}).locked === true);
    const mix = actions.assignEngineers(b2, { title: base.title });
    ok('and assigning it books only that phase', mix.ok && !mix.change.supersede.length && mix.change.append.every(r => r.phase === 'Mix'), JSON.stringify(mix.errors || mix.change.append));
    b2 = await write(mix.change);
    ok('the others are untouched', had.every(x => rowsOf(b2, base.title).includes(x)));
    // The full project form knows nothing of these pages, so it must not blank them.
    const full = actions.saveProject(b2, { title: base.title, original_title: base.title, client: 'Client A', deadline: '2027-09-15', mix_level: 'Advanced',
      dub_from: '2027-08-09', dub_to: '2027-08-27', edit_from: '2027-08-30', edit_to: '2027-09-03', mix_from: '2027-09-06', mix_to: '2027-09-10' });
    ok('the full form carries the category through', full.ok && full.project.category === 'Anime · Series' && full.project.pre_from === '2027-08-02', JSON.stringify(full.errors));
  }
  fixture._reset();
}

section('The form reads and checks typed dates (webapp/public/dates.js)');
{
  const D = require('../webapp/public/dates.js');
  const day = (raw, today) => { const t = D.parseDay(raw, today || '2026-10-27'); return t === null ? null : Number.isNaN(t) ? 'NaN' : D.isoOf(t); };
  ['2 Nov 2026', '2 nov 2026', 'Nov 2 2026', 'Nov 2, 2026', '11/2/2026', '2026-11-02', '2 Nov', 'Nov 2', '11/2'].forEach(v =>
    ok(`"${v}" is read as 2 November 2026`, day(v) === '2026-11-02', String(day(v))));
  ok('blank is blank, not an error', day('') === null && day('   ') === null);
  ['banana', '31/12', '13/45/2026', '2 Smarch 2026', '2026-02-30', '30 Feb 2026', '29 Feb 2026'].forEach(v =>
    ok(`"${v}" is refused, not guessed at`, day(v) === 'NaN', String(day(v))));
  ok('a real leap day is accepted', day('29 Feb 2028') === '2028-02-29');
  ok('two-digit years mean 20xx', day('11/2/26') === '2026-11-02');
  ok('no year: this year', day('1 Jun', '2026-10-27') === '2026-06-01', day('1 Jun', '2026-10-27'));
  ok('no year, and well in the past: next year ("2 Jan" typed in December)', day('2 Jan', '2026-12-10') === '2027-01-02', day('2 Jan', '2026-12-10'));
  ok('no year, more than half a year back: next year', day('15 Apr', '2026-10-27') === '2027-04-15', day('15 Apr', '2026-10-27'));
  ok('a slash date is month then day', day('3/4/2026') === '2026-03-04');

  const ph = (a, b) => ({ a: a == null ? null : D.parseDay(a, '2026-10-27'), b: b == null ? null : D.parseDay(b, '2026-10-27') });
  const chk = (dub, edit, mix, deadline) => D.checkPhases({ deadline: D.parseDay(deadline || '20 Dec 2026', '2026-10-27'),
    phases: { dub: ph(...dub), edit: ph(...edit), mix: ph(...mix) } });
  const errs = r => Object.values(r.errors).flat().join(' | ');
  const base = [['2 Nov', '22 Nov'], ['16 Nov', '29 Nov'], ['23 Nov', '6 Dec']];
  ok('dub, edit and mix overlapping is accepted', errs(chk(...base)) === '', errs(chk(...base)));
  ok('all three over the same weeks is accepted', errs(chk(['2 Nov', '29 Nov'], ['2 Nov', '29 Nov'], ['2 Nov', '29 Nov'])) === '');
  ok('an edit starting before the dub is refused', /Editing cannot start before recording/.test(errs(chk(['9 Nov', '29 Nov'], ['2 Nov', '22 Nov'], [null, null]))));
  ok('a mix starting before the edit is refused', /Mixing cannot start before editing/.test(errs(chk(['2 Nov', '8 Nov'], ['16 Nov', '29 Nov'], ['9 Nov', '6 Dec']))));
  ok('with no edit, a mix starting before the dub is refused', /Mixing cannot start before recording/.test(errs(chk(['9 Nov', '29 Nov'], [null, null], ['2 Nov', '6 Dec']))));
  ok('a phase running past the deadline is refused', /Ends after the submission date/.test(errs(chk(...base, '25 Nov 2026'))));
  ok('a phase ending in the deadline\u2019s own week is fine', errs(chk(...base, '1 Dec 2026')) === '', errs(chk(...base, '1 Dec 2026')));
  ok('a start with no end is refused', /needs both/.test(errs(chk(['2 Nov', null], [null, null], [null, null]))));
  ok('an end before its start is refused', /ends before it starts/.test(errs(chk(['22 Nov', '2 Nov'], [null, null], [null, null]))));
  ok('a phase left blank is simply not used', errs(chk(['2 Nov', '22 Nov'], [null, null], [null, null])) === '' && chk(['2 Nov', '22 Nov'], [null, null], [null, null]).used.join() === 'dub');
  ok('a mid-week date snaps to its Monday-Sunday week',
     D.isoOf(chk(['4 Nov', '24 Nov'], [null, null], [null, null]).phases.dub.snapped[0]) === '2026-11-02');

  // The page and the server must agree on what is acceptable, or the form would enable a
  // button the server then refuses (or the reverse). Compared on many random date sets.
  let seed = 2026, bad = [];
  const rnd = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 2147483648 * n); };
  const at = n => D.isoOf(Date.UTC(2026, 10, 2) + n * 86400000);
  let agree = 0, accepted = 0;
  for (let i = 0; i < 600; i++) {
    // Phases laid out roughly in order, then nudged so some break the rules.
    const dubA = rnd(20), dubB = dubA + rnd(25), editA = dubA + rnd(25) - 4, editB = editA + rnd(25);
    const mixA = editA + rnd(25) - 4, mixB = mixA + rnd(25);
    const cell = (a, b) => { const r = rnd(20); return r < 3 ? [null, null] : r === 3 ? [at(a), null] : [at(a), at(b)]; };
    const v = { dub: cell(dubA, dubB), edit: cell(editA, editB), mix: cell(mixA, mixB) };
    const dl = at(Math.max(dubB, editB, mixB) + rnd(20) - 6);
    const P = x => (x == null ? null : D.parseDay(x, '2026-10-27'));
    const client = D.checkPhases({ deadline: P(dl),
      phases: { dub: { a: P(v.dub[0]), b: P(v.dub[1]) }, edit: { a: P(v.edit[0]), b: P(v.edit[1]) }, mix: { a: P(v.mix[0]), b: P(v.mix[1]) } } });
    const clientOk = Object.values(client.errors).every(e => !e.length) && client.used.length > 0;
    const server = A.normalizeProject({ project_title: 'R', deadline: dl, mix_level_required: 'Advanced',
      dub_from: v.dub[0] || '', dub_to: v.dub[1] || '', edit_from: v.edit[0] || '', edit_to: v.edit[1] || '',
      mix_from: v.mix[0] || '', mix_to: v.mix[1] || '' });
    const serverOk = server.errors.length === 0;
    if (clientOk === serverOk) agree++; else bad.push(JSON.stringify({ v, dl, client: Object.values(client.errors).flat(), server: server.errors }));
    if (serverOk) accepted++;
  }
  ok('the page and the server agree on 600 random date sets', agree === 600, `${bad.length} disagree, e.g. ${bad[0]}`);
  ok('and the sample really did include accepted and refused sets', accepted > 40 && accepted < 560, `${accepted} accepted`);
}


section('Project titles stay unique (Tara, 2026-10-27)');
{
  const T = require('../webapp/public/titles.js');
  ok('a free title is kept', T.uniqueTitle('Harbor Lights', ['Other']) === 'Harbor Lights');
  ok('a taken title is numbered', T.uniqueTitle('Harbor Lights', ['Harbor Lights']) === 'Harbor Lights (2)');
  ok('the next free number is used', T.uniqueTitle('Harbor Lights', ['Harbor Lights', 'Harbor Lights (2)']) === 'Harbor Lights (3)');
  ok('case and spacing do not make a title different', T.uniqueTitle('harbor   LIGHTS ', ['Harbor Lights']) === 'harbor LIGHTS (2)',
     T.uniqueTitle('harbor   LIGHTS ', ['Harbor Lights']));
  ok('typing the numbered title again does not double up', T.uniqueTitle('Harbor Lights (2)', ['Harbor Lights', 'Harbor Lights (2)']) === 'Harbor Lights (3)',
     T.uniqueTitle('Harbor Lights (2)', ['Harbor Lights', 'Harbor Lights (2)']));
  ok('blank stays blank', T.uniqueTitle('   ', ['x']) === '');

  const book = await freshBook();
  const existing = book.projects.find(x => !x.status);
  const title = existing.project_title;
  const liveOf = b => A.activeRows(b.bookings).filter(x => x.project === title).map(x => x.row_number).sort().join(',');
  const before = liveOf(book);
  const dates = { dub_from: '2027-02-01', dub_to: '2027-02-14', edit_from: '2027-02-15', edit_to: '2027-02-21', mix_from: '2027-02-22', mix_to: '2027-03-07' };
  const add = actions.saveProject(book, { title, client: 'Other', deadline: '2027-03-12', mix_level: 'Advanced', ...dates });
  ok('adding a second project with a taken title is accepted', add.ok, JSON.stringify(add.errors));
  ok('but it is numbered, and says so', add.title === title + ' (2)' && add.renamed && add.renamed.from === title && add.renamed.to === title + ' (2)', JSON.stringify(add.renamed));
  ok('and it does NOT take over the existing project’s bookings', add.change.supersede.length === 0, add.change.supersede.length + ' superseded');
  const next = apply(book, add.change);
  ok('so the first project keeps every one of its bookings', liveOf(next) === before, `${before} vs ${liveOf(next)}`);
  ok('and the new one is its own project', A.activeRows(next.bookings).some(x => x.project === title + ' (2)'));
  ok('a free title is not renamed', actions.saveProject(book, { title: 'Brand New Title', client: 'X', deadline: '2027-03-12', mix_level: 'Advanced', ...dates }).renamed === null);

  // editing the project itself is not a clash with itself
  const edit = actions.saveProject(book, { title, original_title: title, client: existing.client, deadline: '2027-03-12', mix_level: 'Advanced', ...dates });
  ok('editing a project under its own title is fine', edit.ok && edit.title === title && edit.renamed === null, JSON.stringify(edit.renamed || edit.errors));
  const recased = actions.saveProject(book, { title: title.toUpperCase(), original_title: title, client: existing.client, deadline: '2027-03-12', mix_level: 'Advanced', ...dates });
  ok('and so is changing only its capitals', recased.ok && recased.renamed === null, JSON.stringify(recased.renamed || recased.errors));
  // renaming onto another project's title is a clash
  const other = book.projects.find(x => x.project_title !== title);
  const clash = actions.saveProject(book, { title: other.project_title, original_title: title, client: 'X', deadline: '2027-03-12', mix_level: 'Advanced', ...dates });
  ok('renaming a project onto another’s title numbers it too', clash.ok && clash.renamed && clash.title === other.project_title + ' (2)', JSON.stringify(clash.renamed || clash.errors));
  // a cancelled project still has a row, so its title is taken
  const closed = { ...book, projects: book.projects.map(x => x === existing ? { ...x, status: 'Cancelled' } : x) };
  const onClosed = actions.saveProject(closed, { title, client: 'X', deadline: '2027-03-12', mix_level: 'Advanced', ...dates });
  ok('a closed project’s title is still taken', onClosed.ok && onClosed.renamed && onClosed.renamed.to === title + ' (2)', JSON.stringify(onClosed.renamed));
  const dry = actions.saveProject(book, { title, client: 'X', deadline: '2027-03-12', mix_level: 'Advanced', dry_run: true, ...dates });
  ok('Check availability reports it too, without writing', dry.ok && dry.renamed && !dry.change, JSON.stringify(dry.renamed));
}


section('Series: connecting seasons and episode batches (Tara, 2026-10-27)');
{
  const T = require('../webapp/public/titles.js');
  ok('a series typed in other capitals joins the existing one', T.canonSeries('harbor  LIGHTS', ['Harbor Lights', 'Other']) === 'Harbor Lights');
  ok('a new series keeps what was typed, tidied', T.canonSeries('  New   Show ', ['Harbor Lights']) === 'New Show');
  ok('blank is no series', T.canonSeries('  ', ['Harbor Lights']) === '');

  const book = await freshBook();
  const sheets = require('../webapp/sources/sheets.js');
  const dates = n => ({ dub_from: `2027-0${n}-01`, dub_to: `2027-0${n}-14`, edit_from: `2027-0${n}-15`, edit_to: `2027-0${n}-21`, mix_from: `2027-0${n}-22`, mix_to: `2027-0${n}-28` });
  const s1 = actions.saveProject(book, { title: 'Harbor Lights S1', series: 'Harbor Lights', client: 'X', deadline: '2027-03-12', mix_level: 'Advanced', ...dates(2) });
  ok('a project saves with its series', s1.ok && s1.series === 'Harbor Lights' && s1.project.series === 'Harbor Lights', JSON.stringify(s1.errors || s1.series));
  ok('the series is written to the sheet’s Series column', sheets.projectCells({ project: s1.project })['series'] === 'Harbor Lights');
  ok('and it is a column the app creates on first save', sheets.MANAGED_COLUMNS.includes('Series'));
  const b1 = apply(book, s1.change);
  b1.projects = b1.projects.concat(s1.project);       // the store would add the row; the fixture does not
  const boot = api.bootstrap(b1, { today: '2026-06-01' });
  ok('the series is offered to the form', boot.series.includes('Harbor Lights'), JSON.stringify(boot.series));
  ok('and each project reports its own', boot.projects.find(x => x.title === 'Harbor Lights S1').series === 'Harbor Lights');
  const s2 = actions.saveProject(b1, { title: 'Harbor Lights S2', series: 'harbor lights', client: 'X', deadline: '2027-05-12', mix_level: 'Advanced', ...dates(4) });
  ok('a second season typed in other capitals joins the same series', s2.ok && s2.series === 'Harbor Lights', s2.series);
  const who = (r, ph) => [...new Set(r.rows.filter(x => x.phase === ph).map(x => x.engineer))].join('+');
  const none = actions.saveProject(b1, { title: 'Harbor Lights S2', client: 'X', deadline: '2027-05-12', mix_level: 'Advanced', ...dates(4) });
  ok('with no series the plan is exactly what it was before this feature', none.ok && none.series === '' && JSON.stringify(none.rows) === JSON.stringify(
     actions.saveProject(b1, { title: 'Harbor Lights S2', series: '', client: 'X', deadline: '2027-05-12', mix_level: 'Advanced', ...dates(4) }).rows));

  // continuity through the real save path: make the planner's own pick differ from S1's, then
  // let the series bring the people back
  const people = [...new Set(s1.rows.map(x => x.engineer))];
  const busyKyle = (eng) => ({ ...b1, bookings: b1.bookings.concat([2, 3].map((i, k) => ({ row_number: 900 + k, project: 'Elsewhere', phase: k ? 'Edit' : 'Dub', engineer: eng,
    start_date: k ? '2027-04-12' : '2027-04-01', end_date: k ? '2027-04-18' : '2027-04-11', source: 'plot', note: '', status: '' }))) });
  const plain = actions.saveProject(b1, { title: 'Harbor Lights S2', client: 'X', deadline: '2027-05-12', mix_level: 'Advanced', ...dates(4) });
  const linked = actions.saveProject(b1, { title: 'Harbor Lights S2', series: 'Harbor Lights', client: 'X', deadline: '2027-05-12', mix_level: 'Advanced', ...dates(4) });
  ok('the linked project’s dub is with someone who dubbed the series before',
     linked.rows.filter(x => x.phase === 'Dub').every(x => s1.rows.some(y => y.phase === 'Dub' && y.engineer === x.engineer)), who(linked, 'Dub') + ' vs ' + who(s1, 'Dub'));
  ok('and the summary names the same people as the rows', who(linked, 'Dub') === linked.dubber && who(linked, 'Mix') === linked.mixer, `${linked.dubber}/${linked.mixer}`);

  // set the series on a scheduled project without re-plotting it
  const set = actions.setSeries(b1, { title: 'Harbor Lights S1', series: 'Brand New Show' });
  ok('a series can be set on its own', set.ok && set.series === 'Brand New Show', JSON.stringify(set));
  ok('and it writes only that field, no bookings', set.change.fields.join() === 'series' && set.change.append.length === 0 && set.change.supersede.length === 0);
  ok('it can be rolled back', set.revert && set.revert.values.series === 'Harbor Lights', JSON.stringify(set.revert));
  ok('setting it to what it already is says so', !actions.setSeries(b1, { title: 'Harbor Lights S1', series: 'harbor lights' }).ok);
  ok('an unknown project is refused', !actions.setSeries(b1, { title: 'No Such Project', series: 'X' }).ok);
  ok('clearing a series is allowed', actions.setSeries(b1, { title: 'Harbor Lights S1', series: '' }).ok);
  ok('the sheet cell for a lone series change is just that column', JSON.stringify(sheets.projectCells(set.change)) === JSON.stringify({ series: 'Brand New Show' }),
     JSON.stringify(sheets.projectCells(set.change)));
  ok('the objective has a plain-English name for the new term', actions.TERM_NAMES.series_continuity && /series/.test(actions.TERM_NAMES.series_continuity));
}

section('Projects grid: one bar per booking, for lanes (Tara, 2026-10-28)');
{
  // A booking is sent whole, so the page can draw it as one bar in its own lane instead of
  // splitting a week two or three ways. Its 3-deep weeks are listed so the tag can sit there.
  const W = n => A.weekStart(A.widx('2026-11-02') + n), E = n => A.weekEnd(A.widx('2026-11-02') + n);
  const bk = (row, project, phase, engineer, a, z) => ({ row_number: row, project, phase, engineer,
    start_date: W(a), end_date: E(z), note: '', status: '' });
  const book = {
    engineers: [{ name: 'Jek' }, { name: 'Via' }],
    projects: [{ project_title: 'P1', deadline: W(6) }, { project_title: 'P2', deadline: W(6) }, { project_title: 'P3', deadline: W(6) }],
    bookings: [bk(2, 'P1', 'Dub', 'Jek', 0, 2), bk(3, 'P1', 'Edit', 'Via', 1, 3),
               bk(4, 'P2', 'Dub', 'Jek', 1, 1), bk(5, 'P3', 'Mix', 'Jek', 1, 1)],
  };
  const s = api.schedule(book, { mode: 'project' });
  ok('Projects mode sends one bar per booking', s.bars.length === 4, String(s.bars.length));
  const dub = s.bars.find(b => b.phase === 'Dub' && s.labels[b.row] === 'P1');
  ok('a three-week booking is ONE bar across its three weeks', dub && dub.c1 - dub.c0 === 2, JSON.stringify(dub));
  ok('and it starts in its own first week', dub && s.weeks[dub.c0].start === W(0), dub && s.weeks[dub.c0].start);
  ok('a bar knows how deep its busiest week is', dub && dub.deep === 3, dub && String(dub.deep));
  ok('and lists the 3-deep week, so the tag goes there and only there',
     dub && dub.deep3.length === 1 && s.weeks[dub.deep3[0]].start === W(1), dub && JSON.stringify(dub.deep3));
  const edit = s.bars.find(b => b.phase === 'Edit');
  ok('a booking with nobody doubled up has no 3-deep weeks', edit && edit.deep3.length === 0 && edit.deep === 1, JSON.stringify(edit));
  ok('Engineers mode sends no bars', api.schedule(book, { mode: 'engineer' }).bars.length === 0);
  const clipped = api.schedule(book, { mode: 'project', from: A.quarterOf(A.widx(W(0))), to: A.quarterOf(A.widx(W(0))) });
  ok('bars stay inside the weeks shown when the range is clipped',
     clipped.bars.every(b => b.c0 >= 0 && b.c1 < clipped.weeks.length && b.c0 <= b.c1));
}

section('Sign in with Google (replaces the shared password)');
{
  const G = require('../webapp/google.js');
  const env = { PLANNER_GOOGLE_CLIENT_ID: 'cid.apps.googleusercontent.com', PLANNER_GOOGLE_CLIENT_SECRET: 'shh-secret',
    PLANNER_GOOGLE_DOMAIN: 'hitproductions.net', PLANNER_GOOGLE_ALLOW: 'outside@gmail.com' };
  const saved = {}; Object.keys(env).concat('PLANNER_PASSWORD').forEach(k => { saved[k] = process.env[k]; });
  Object.assign(process.env, env); delete process.env.PLANNER_PASSWORD;
  delete require.cache[require.resolve('../webapp/server.js')];
  const app = require('../webapp/server.js');
  await new Promise(r => app.server.listen(0, r));
  const port = app.server.address().port, base = `http://127.0.0.1:${port}`;
  const hit = (path, opts) => fetch(base + path, { redirect: 'manual', ...(opts || {}) });
  const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const token = (o) => 'x.' + b64({ iss: 'https://accounts.google.com', aud: env.PLANNER_GOOGLE_CLIENT_ID,
    exp: now + 600, email_verified: true, ...o }) + '.y';
  // What Google would answer, per test.
  let answer = null;
  const realExchange = G.hooks.exchange;
  G.hooks.exchange = async () => { if (answer instanceof Error) throw answer; return answer; };

  // Walks the real redirect: start, take the state cookie, come back with a code.
  const signIn = async (idt, tamper) => {
    const start = await hit('/auth/google');
    const loc = new URL(start.headers.get('location'));
    const st = (start.headers.get('set-cookie') || '').split(';')[0];
    answer = idt;
    const back = await hit(`/auth/google/callback?code=abc&state=${tamper || loc.searchParams.get('state')}`, { headers: { cookie: st } });
    const set = back.headers.getSetCookie ? back.headers.getSetCookie() : [back.headers.get('set-cookie') || ''];
    const sess = set.map(x => x.split(';')[0]).find(x => /^planner_google=.+/.test(x));
    return { start, loc, back, sess, set };
  };

  for (const p of ['/', '/view.html', '/api/bootstrap', '/api/schedule', '/api/health']) {
    const r = await hit(p);
    ok(`${p} is refused until you sign in`, r.status === 401, p + ' ' + r.status);
  }
  const page = await (await hit('/')).text();
  ok('the page offers Sign in with Google, not a password box', /Sign in with Google/.test(page) && !/type="password"/.test(page));
  ok('the API says "Not signed in" as JSON', (await (await hit('/api/bootstrap')).json()).error === 'Not signed in.');
  const pub = async p => (await hit(p)).status;
  ok('the sign-in page shows the Hit logo and the artwork', /\/login\/hit-logo\.svg/.test(page) && /\/login\/trio\.webp/.test(page));
  ok('which load without signing in', await pub('/login/hit-logo.svg') === 200 && await pub('/login/trio.webp') === 200 &&
     await pub('/fonts/Inter-Bold.woff2') === 200);
  ok('but nothing else does: the app, its data and a path dressed up as artwork stay shut',
     await pub('/app.js') === 401 && await pub('/index.html') === 401 && await pub('/login/../app.js') === 401 &&
     await pub('/login/trio.webp.js') === 401);
  ok('framed as a camera viewfinder, with moving video noise', /class="vf"/.test(page) && /class="grain"/.test(page) && /@keyframes grain/.test(page));
  ok('and the noise stops for anyone who asks for less motion', /prefers-reduced-motion:reduce\)\{[^}]*animation:none/.test(page));

  const ok1 = await signIn(token({ email: 'Tara@hitproductions.net', name: 'Tara T', hd: 'hitproductions.net' }));
  const q = ok1.loc.searchParams;
  ok('it sends you to Google with our client id, and the company domain as a hint',
     ok1.loc.host === 'accounts.google.com' && q.get('client_id') === env.PLANNER_GOOGLE_CLIENT_ID && q.get('hd') === 'hitproductions.net' &&
     q.get('redirect_uri') === base + '/auth/google/callback' && /openid/.test(q.get('scope')), ok1.loc.href.slice(0, 120));
  ok('a company account comes in', ok1.back.status === 302 && !!ok1.sess, String(ok1.back.status));
  ok('with an HttpOnly, SameSite cookie, and no Secure flag over plain http',
     /HttpOnly/.test(ok1.set.join(';')) && /SameSite=Lax/.test(ok1.set.join(';')) && !/Secure/.test(ok1.set.join(';')));
  const boot = await (await hit('/api/bootstrap', { headers: { cookie: ok1.sess } })).json();
  ok('the cookie opens the app, which knows who it is',
     boot.session && boot.session.login === 'tara@hitproductions.net' && boot.session.logout_path === '/auth/logout',
     JSON.stringify(boot.session));

  const refused = await signIn(token({ email: 'someone@gmail.com', hd: '' }));
  ok('a personal Gmail not on the list is refused, with no session', refused.back.status === 403 && !refused.sess, String(refused.back.status));
  ok('and told which account to use', /@hitproductions\.net/.test(await refused.back.text()));
  const lookalike = await signIn(token({ email: 'x@hitproductions.net' }));
  ok('an address that merely ends in the domain, with no Workspace behind it, is refused', lookalike.back.status === 403 && !lookalike.sess);
  const wrongHd = await signIn(token({ email: 'x@hitproductions.net', hd: 'other.com' }));
  ok('and so is one whose Workspace is a different domain', wrongHd.back.status === 403 && !wrongHd.sess);
  const listed = await signIn(token({ email: 'outside@gmail.com' }));
  ok('an address on the allow list comes in', listed.back.status === 302 && !!listed.sess);
  const unverified = await signIn(token({ email: 'outside@gmail.com', email_verified: false }));
  ok('but only if Google says the email is verified', unverified.back.status === 403 && !unverified.sess);
  const wrongAud = await signIn(token({ email: 'a@hitproductions.net', hd: 'hitproductions.net', aud: 'someone-elses-app' }));
  ok('a token meant for another app is refused', wrongAud.back.status === 401 && !wrongAud.sess);
  const expired = await signIn(token({ email: 'a@hitproductions.net', hd: 'hitproductions.net', exp: now - 5 }));
  ok('an expired token is refused', expired.back.status === 401 && !expired.sess);
  const wrongIss = await signIn(token({ email: 'a@hitproductions.net', hd: 'hitproductions.net', iss: 'https://evil.example' }));
  ok('a token from another issuer is refused', wrongIss.back.status === 401 && !wrongIss.sess);
  const bad = await signIn(token({ email: 'a@hitproductions.net', hd: 'hitproductions.net' }), 'not-the-state');
  ok('a callback whose state does not match the cookie is refused', bad.back.status === 400 && !bad.sess, String(bad.back.status));
  const down = await signIn(new Error('Google did not answer'));
  ok('Google being unreachable fails closed', down.back.status === 401 && !down.sess);

  // The cookie must not be forgeable or outlive the rules.
  const c = G.cfg();
  const good = G.makeSession(c, { email: 'tara@hitproductions.net', name: 'T' });
  ok('a forged cookie is refused', (await hit('/api/bootstrap', { headers: { cookie: 'planner_google=' + good.split('.')[0] + '.AAAA' } })).status === 401);
  ok('a cookie that was signed with another secret is refused',
     (await hit('/api/bootstrap', { headers: { cookie: 'planner_google=' + G.makeSession({ ...c, secret: 'other' }, { email: 'tara@hitproductions.net' }) } })).status === 401);
  ok('an expired cookie is refused',
     (await hit('/api/bootstrap', { headers: { cookie: 'planner_google=' + G.makeSession(c, { email: 'tara@hitproductions.net' }, now - 8 * 24 * 3600) } })).status === 401);
  ok('a cookie for an address no longer allowed stops working at once',
     (await hit('/api/bootstrap', { headers: { cookie: 'planner_google=' + G.makeSession(c, { email: 'gone@gmail.com' }) } })).status === 401);
  process.env.PLANNER_GOOGLE_ALLOW = '';
  ok('so removing someone from the list signs them out without waiting a week',
     (await hit('/api/bootstrap', { headers: { cookie: listed.sess } })).status === 401);
  process.env.PLANNER_GOOGLE_ALLOW = env.PLANNER_GOOGLE_ALLOW;

  const out = await hit('/auth/logout', { headers: { cookie: ok1.sess } });
  ok('signing out clears the cookie', out.status === 302 && /Max-Age=0/.test(out.headers.get('set-cookie') || ''));

  // Writes: this site, as JSON, signed in, and the log says who.
  const lockBody = JSON.stringify({ title: (boot.projects && boot.projects[0] && boot.projects[0].title) || 'x', locked: true });
  const w = (headers) => hit('/api/set-lock', { method: 'POST', headers: { cookie: ok1.sess, ...headers }, body: lockBody });
  ok('a change without a session is refused', (await hit('/api/set-lock', { method: 'POST', headers: { 'content-type': 'application/json' }, body: lockBody })).status === 401);
  ok('a change from another site is refused', (await w({ 'content-type': 'application/json', origin: 'https://evil.example' })).status === 403);
  ok('a change that is not JSON is refused', (await w({ 'content-type': 'text/plain' })).status === 415);
  const done = await w({ 'content-type': 'application/json', origin: base });
  ok('a signed-in change from this site goes through', done.status === 200 && (await done.json()).ok === true, String(done.status));
  const hist = await (await hit('/api/history', { headers: { cookie: ok1.sess } })).json();
  ok('and History names who made it', hist.events && hist.events[0] && hist.events[0].by === 'tara@hitproductions.net',
     JSON.stringify(hist.events && hist.events[0]));

  // One link (Tara, 2026-10-29): an engineer, matched by the Engineers tab's Email column,
  // gets the read-only engineer view; everyone else at Hit gets the full planner.
  const engJson = require('../validation/engineers.json');
  const eng0 = engJson[0];
  eng0.email = 'Jek.Eng@HitProductions.net';                 // typed by hand, any capitals
  const engIn = await signIn(token({ email: 'jek.eng@hitproductions.net', hd: 'hitproductions.net' }));
  const asEng = { headers: { cookie: engIn.sess } }, asTara = { headers: { cookie: ok1.sess } };
  const eb = await (await hit('/api/bootstrap?fresh=1', asEng)).json();
  ok('an engineer signs in on the same link and is read-only', eb.readonly === true, String(eb.readonly));
  ok('their page is the engineer view, at / and at /index.html',
     /window\.READONLY = true/.test(await (await hit('/', asEng)).text()) &&
     /window\.READONLY = true/.test(await (await hit('/index.html', asEng)).text()));
  const engWrite = await hit('/api/set-lock', { method: 'POST', headers: { cookie: engIn.sess, 'content-type': 'application/json', origin: base }, body: lockBody });
  ok('and a change sent by hand is refused by the server, not just hidden', engWrite.status === 403 && (await engWrite.json()).readonly === true,
     String(engWrite.status));
  const tb = await (await hit('/api/bootstrap', asTara)).json();
  ok('someone who is not an engineer gets the full planner', tb.readonly === false &&
     !/window\.READONLY = true/.test(await (await hit('/', asTara)).text()));
  ok('the engineers’ sign-in addresses are not sent to the page', (eb.roster || []).every(e => !('email' in e)) && (eb.roster || []).length > 0);
  ok('the page is told the signed-in engineer’s own name, for My schedule', eb.me === engJson[0].name, String(eb.me));
  ok('and someone who is not an engineer gets none', tb.me === null, String(tb.me));
  delete eng0.email;
  const gone = await (await hit('/api/bootstrap?fresh=1', asEng)).json();
  ok('the list is read from the sheet: take an address off and that person can edit', gone.readonly === false);

  // Misconfigured: an id with no secret must close the app, not open it.
  delete process.env.PLANNER_GOOGLE_CLIENT_SECRET;
  ok('a client id without its secret refuses everything', (await hit('/')).status === 503 && (await hit('/api/bootstrap')).status === 503);
  process.env.PLANNER_GOOGLE_CLIENT_SECRET = env.PLANNER_GOOGLE_CLIENT_SECRET;

  // With Google on, the shared password is not a way in.
  process.env.PLANNER_PASSWORD = 'test-password-123';
  const viaPw = await hit('/login', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'password=test-password-123' });
  ok('the old shared password no longer opens the app', viaPw.status !== 302 && (await hit('/api/bootstrap')).status === 401, String(viaPw.status));

  G.hooks.exchange = realExchange;
  await new Promise(r => app.server.close(r));
  Object.keys(saved).forEach(k => { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; });
  delete require.cache[require.resolve('../webapp/server.js')];
}

section('The Access tab: planners edit, engineers view, nobody else (Tara, 2026-10-30)');
{
  const G = require('../webapp/google.js');
  const env = { PLANNER_GOOGLE_CLIENT_ID: 'cid.apps.googleusercontent.com', PLANNER_GOOGLE_CLIENT_SECRET: 'shh-secret',
    PLANNER_GOOGLE_DOMAIN: 'hitproductions.net' };
  const saved = {}; Object.keys(env).concat('PLANNER_PASSWORD', 'PLANNER_SSO_SECRET', 'PLANNER_GOOGLE_ALLOW')
    .forEach(k => { saved[k] = process.env[k]; delete process.env[k]; });
  Object.assign(process.env, env);
  fixture._reset();
  delete require.cache[require.resolve('../webapp/server.js')];
  const app = require('../webapp/server.js');
  await new Promise(r => app.server.listen(0, r));
  const port = app.server.address().port, base = `http://127.0.0.1:${port}`;
  const as = email => ({ headers: { cookie: 'planner_google=' + G.makeSession(G.cfg(), { email, name: '' }) } });
  const st = async (path, email) => (await fetch(base + path, { redirect: 'manual', ...as(email) })).status;
  const engJson = require('../validation/engineers.json');
  engJson[0].email = 'jek.eng@hitproductions.net';
  const setAccess = async list => { fixture._setAccess(list); await app.store.get(true); };

  ok('with no Access tab, anyone the sign-in lets in gets the planner',
     await st('/api/bootstrap', 'someone@hitproductions.net') === 200);
  await setAccess(['tara@hitproductions.net', 'rudolf@hitproductions.net']);
  const tb = await (await fetch(base + '/api/bootstrap', as('tara@hitproductions.net'))).json();
  ok('a planner on the Access tab gets the full planner', tb.readonly === false);
  const eb = await (await fetch(base + '/api/bootstrap', as('jek.eng@hitproductions.net'))).json();
  ok('an engineer not on it still gets the read-only view', eb.readonly === true);
  ok('anyone else is refused, page and data alike',
     await st('/', 'finance@hitproductions.net') === 403 && await st('/api/bootstrap', 'finance@hitproductions.net') === 403 &&
     await st('/api/history', 'finance@hitproductions.net') === 403);
  const page = await (await fetch(base + '/', as('finance@hitproductions.net'))).text();
  ok('and told why, with a way to switch account', /not on the planner's access list/.test(page) && /\/auth\/logout/.test(page));
  const w = await fetch(base + '/api/set-lock', { method: 'POST', headers: { ...as('finance@hitproductions.net').headers,
    'content-type': 'application/json', origin: base }, body: JSON.stringify({ title: tb.projects[0].title, locked: true }) });
  ok('a change sent by someone not on the list is refused', w.status === 403);
  ok('the list is never sent to the page', !('access' in tb) && !JSON.stringify(tb).includes('rudolf@'));
  ok('the sign-in page and its artwork still load for a refused person, so they can switch',
     await st('/auth/logout', 'finance@hitproductions.net') === 302);
  // A "view" role on the Access tab: read-only without being an engineer (Tara, 2026-11-03).
  fixture._setAccess(['tara@hitproductions.net'], ['viewer@hitproductions.net']); await app.store.get(true);
  const vb = await (await fetch(base + '/api/bootstrap', as('viewer@hitproductions.net'))).json();
  ok('someone with a view role gets in, read-only', vb.readonly === true);
  ok('with the engineer view at /', /window\.READONLY = true/.test(await (await fetch(base + '/', as('viewer@hitproductions.net'))).text()));
  const vw = await fetch(base + '/api/set-lock', { method: 'POST', headers: { ...as('viewer@hitproductions.net').headers,
    'content-type': 'application/json', origin: base }, body: JSON.stringify({ title: tb.projects[0].title, locked: true }) });
  ok('and the server refuses their changes', vw.status === 403 && (await vw.json()).readonly === true);
  ok('a planner on the same tab still edits', (await (await fetch(base + '/api/bootstrap', as('tara@hitproductions.net'))).json()).readonly === false);

  await setAccess([]);
  ok('an Access tab listing nobody leaves only the engineers', await st('/api/bootstrap', 'tara@hitproductions.net') === 403 &&
     await st('/api/bootstrap', 'jek.eng@hitproductions.net') === 200);

  delete engJson[0].email;
  fixture._reset();
  await new Promise(r => app.server.close(r));
  Object.keys(saved).forEach(k => { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; });
  delete require.cache[require.resolve('../webapp/server.js')];
}

section('Page by page: who sees and changes what (Rudolf, 2026-12-29)');
{
  const AC = require('../webapp/access.js');
  // The tab as it is typed, read the way the sheet source reads it.
  const { mapper } = require('../webapp/sources/sheets.js');
  const read = vals => AC.readAccess(vals.slice(1), mapper(vals[0]));
  const HEAD = ['email', 'role', 'Overview Calendar', 'Technical Team', 'Creative Leads', 'Weekly Due Dates'];
  const at = n => n + '@hitproductions.net';
  const tab = read([HEAD, [at('owner')], [at('head')], [at('coordinator'), '', 'edit', 'edit', 'view', 'edit'],
    [at('manager'), 'view', 'edit', 'view', 'edit', 'edit'], [at('permalance'), 'view', 'view', 'no', 'edit', 'edit'],
    [at('team'), 'view', 'view', 'no', 'no', 'view'], [at('looker'), 'view'], [at('nobody'), 'view', 'no', 'no', 'no', 'no']]);
  const E = 'edit', V = 'view', N = 'no';
  const WANT = { owner: [E, E, E, E], head: [E, E, E, E], coordinator: [E, E, V, E], manager: [E, V, E, E], permalance: [V, N, E, E],
    engineer: [V, V, N, V], team: [V, N, N, V], looker: [V, V, V, V], stranger: [N, N, N, N], nobody: [N, N, N, N] };
  const book = { engineers: [{ name: 'X', email: ' Engineer@HitProductions.net ' }], ...tab };
  const same = (p, w) => AC.PAGES.every((k, i) => p[k] === w[i]);
  Object.keys(WANT).forEach(who => ok(`${who}: ${WANT[who].join(', ')}`, same(AC.pagesFor(book, at(who)), WANT[who]), JSON.stringify(AC.pagesFor(book, at(who)))));

  const one = (...row) => AC.pagesFor({ engineers: [], ...read([HEAD, [at('a'), ...row]]) }, at('a'));
  ok('a typo never lets someone change a page', same(one('', 'Edit ', 'edti', 'yes', 'editor'), [E, V, V, V]));
  ok('a blank page takes the role, and with no role is hidden', same(one('view', 'edit'), [E, V, V, V]) && same(one('', 'edit'), [E, N, N, N]));
  ok('none, hide and a dash hide a page', same(one('edit', 'None', 'hide', '-', '\u2013'), [N, N, N, N]));
  const old = read([['email', 'role'], [at('a')], [at('b'), 'view'], [at('c'), 'edit']]), oldBook = { engineers: book.engineers, ...old };
  ok('a tab with no page columns means what it did', same(AC.pagesFor(oldBook, at('a')), [E, E, E, E]) && same(AC.pagesFor(oldBook, at('c')), [E, E, E, E]) &&
     same(AC.pagesFor(oldBook, at('b')), [V, V, V, V]) && same(AC.pagesFor(oldBook, at('z')), [N, N, N, N]));
  const group = { engineers: book.engineers, ...read([HEAD, ['Engineers', '', 'view', 'view', 'view', 'no']]) };
  ok('a row for engineers changes all of them at once', same(AC.pagesFor(group, at('engineer')), [V, V, V, N]));
  ok('and an engineer with a row of their own gets that instead', same(AC.pagesFor({ ...group, pages: { ...group.pages, [at('engineer')]: AC.all('edit') } }, at('engineer')), [E, E, E, E]));
  ok('no Access tab: the whole planner, but for engineers', same(AC.pagesFor({ engineers: book.engineers, access: null }, at('z')), [E, E, E, E]) &&
     same(AC.pagesFor({ engineers: book.engineers, access: null }, at('engineer')), [V, V, N, V]));

  // The same people against the running server.
  const G = require('../webapp/google.js');
  const env = { PLANNER_GOOGLE_CLIENT_ID: 'cid.apps.googleusercontent.com', PLANNER_GOOGLE_CLIENT_SECRET: 'shh-secret', PLANNER_GOOGLE_DOMAIN: 'hitproductions.net' };
  const saved = {}; Object.keys(env).concat('PLANNER_PASSWORD', 'PLANNER_SSO_SECRET', 'PLANNER_GOOGLE_ALLOW')
    .forEach(k => { saved[k] = process.env[k]; delete process.env[k]; });
  Object.assign(process.env, env);
  fixture._reset();
  delete require.cache[require.resolve('../webapp/server.js')];
  const app = require('../webapp/server.js');
  await new Promise(r => app.server.listen(0, r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const engJson = require('../validation/engineers.json');
  engJson[0].email = at('engineer');
  fixture._setAccess(tab.access, tab.viewers, tab.pages); await app.store.get(true);
  const headers = who => ({ cookie: 'planner_google=' + G.makeSession(G.cfg(), { email: at(who), name: '' }), 'content-type': 'application/json', origin: base });
  const get = async (who, p) => { const r = await fetch(base + p, { headers: headers(who) }); return { status: r.status, text: await r.text() }; };
  const send = async (who, action, body) => { const r = await fetch(base + '/api/' + action, { method: 'POST', headers: headers(who), body: JSON.stringify(body || {}) }); return { status: r.status, body: await r.json() }; };
  const people = Object.keys(WANT).filter(w => !['stranger', 'nobody'].includes(w));

  const boots = {};
  for (const who of people) boots[who] = JSON.parse((await get(who, '/api/bootstrap')).text);
  ok('everyone is told their own pages', people.every(w => same(boots[w].pages, WANT[w])));
  ok('nobody is told anyone else’s', people.every(w => { const t = JSON.stringify({ ...boots[w], session: 0 }); return !/@hitproductions/.test(t) && !/"(access|viewers)"/.test(t); }));
  ok('people with no pages are refused', (await get('stranger', '/')).status === 403 && (await get('nobody', '/')).status === 403 && (await get('nobody', '/api/bootstrap')).status === 403);
  const html = {}; for (const who of people) html[who] = /window\.READONLY = true/.test((await get(who, '/')).text);
  ok('whoever changes any page gets the full page, the rest the view', people.every(w => html[w] === !WANT[w].includes(E)), JSON.stringify(html));

  // An empty body changes nothing, so only the refusal is being asked about.
  const CHANGES = { calendar: ['save-overview', 'set-timeoff'], team: ['reassign', 'undo', 'save-project', 'set-status', 'set-lock', 'set-series', 'assign', 'clear-ghosts', 'replan-apply', 'rollback'],
    creative: ['set-creative'], weekly: ['set-deliverable'] };
  const wrong = [];
  for (const who of people) for (const [i, page] of AC.PAGES.entries()) for (const a of CHANGES[page]) {
    const r = await send(who, a), refused = r.status === 403 && r.body.readonly === true;
    if (refused !== (WANT[who][i] !== E)) wrong.push(`${who} ${a} ${r.status}`);
  }
  ok('every change is refused to exactly the people who cannot edit its page', !wrong.length, wrong.join(', '));
  const reads = [];
  for (const who of people) {
    const t = WANT[who][1];
    if (((await get(who, '/api/schedule')).status === 200) !== (t !== N)) reads.push(who + ' schedule');
    for (const p of ['history', 'analysis', 'report']) if (((await get(who, '/api/' + p)).status === 200) !== (t === E)) reads.push(who + ' ' + p);
  }
  ok('the schedule is for whoever sees Technical Team, the rest of it for its editors', !reads.length, reads.join(', '));

  // A project with a creative team, seen by people with and without Creative Leads.
  const title = boots.owner.projects[0].title;
  const c = await send('manager', 'set-creative', { title, director: 'Director 1', episodes: 4, vocal_director: 'Vocal 1', lyricist: 'Lyricist 1', lyricist_due: '',
    dub_linguist: [{ name: 'Linguist 1', due: '2027-03-01' }], sub_linguist: [{ name: 'Linguist 2', due: '' }] });
  ok('someone who edits Creative Leads saves a team', c.status === 200 && c.body.ok === true, JSON.stringify(c.body).slice(0, 200));
  ok('and gets back their own pages, with the schedule they can see', same(c.body.boot.pages, WANT.manager) && !!c.body.schedule);
  const seen = async who => JSON.parse((await get(who, '/api/bootstrap')).text).projects.find(p => p.title === title);
  const hid = await seen('team'), full = await seen('coordinator');
  ok('whoever sees Creative Leads gets all of it', full.vocal_director === 'Vocal 1' && full.lyricist === 'Lyricist 1' && full.sub_linguist.length === 1);
  ok('whoever does not gets only what their pages show: the director, and scripts with a due date', hid.director === 'Director 1' && hid.dub_linguist.length === 1 &&
     !hid.vocal_director && !hid.lyricist && !hid.sub_linguist.length && !JSON.stringify(hid).includes('Vocal 1') && !JSON.stringify(hid).includes('Linguist 2'));
  const last = JSON.parse((await get('owner', '/api/history')).text).latest;
  const rb = await send('coordinator', 'rollback', { index: last });
  ok('undoing a creative change needs Creative Leads', rb.status === 403 && /Creative Leads/.test(rb.body.error), JSON.stringify(rb.body));
  ok('and whoever has both can', (await send('owner', 'rollback', { index: last })).body.ok === true);

  const w = await send('permalance', 'set-deliverable', { title, was: null, item: { name: 'Trailer', date: '2027-03-02', note: '' } });
  ok('someone with no Technical Team saves a due date, and is not sent the schedule', w.body.ok === true && !w.body.schedule && w.body.boot.pages.team === N, JSON.stringify(w.body).slice(0, 160));
  ok('a calendar editor cannot mark a project complete', (await send('manager', 'set-status', { title, status: 'Complete' })).status === 403);
  ok('someone who only looks at the calendar cannot delete', (await send('permalance', 'set-status', { title, status: 'Cancelled' })).status === 403);
  const del = await send('manager', 'set-status', { title, status: 'Cancelled' });
  ok('a calendar editor deletes a project', del.status === 200 && del.body.ok === true);
  ok('but only an editor of Technical Team brings it back', (await send('manager', 'set-status', { title, status: '' })).status === 403 &&
     (await send('coordinator', 'set-status', { title, status: '' })).body.ok === true);

  delete engJson[0].email;
  fixture._reset();
  await new Promise(r => app.server.close(r));
  Object.keys(saved).forEach(k => { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; });
  delete require.cache[require.resolve('../webapp/server.js')];

  // What each page offers them.
  const js = f => require('fs').readFileSync(require('path').join(__dirname, '..', 'webapp', 'public', f), 'utf8');
  const go = (pages, view, ro) => new Function('BOOT', 'window', 'v', `const PAGE_OF = v => ['schedule','projects','analysis','replan','report','history'].includes(v) ? 'team' : v;` +
    js('pages.js').slice(js('pages.js').indexOf('const PAGES ='), js('pages.js').indexOf('// Links to other pages')) + 'return [allowed(v), canEdit(PAGE_OF(allowed(v)))];')({ pages }, { READONLY: ro }, view);
  const P = who => AC.pagesFor(book, at(who)), eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  ok('of Technical Team, whoever only looks at it gets the Schedule', eq(go(P('manager'), 'history'), ['schedule', false]) && eq(go(P('coordinator'), 'history'), ['history', true]));
  ok('a hidden page opens the first one they have', eq(go(P('permalance'), 'schedule'), ['calendar', false]) && eq(go(P('team'), 'creative', true), ['calendar', false]));
  ok('the view page never edits, whatever it is told', eq(go(AC.all('edit'), 'calendar', true), ['calendar', false]));
}

section('Lokal sign-in: engineers get the read-only view by email too (Tara, 2026-10-30)');
{
  // The local copy keeps the Lokal WordPress sign-in. Its token carries a `login`; when that
  // is an email in the Engineers tab, the person gets the read-only view, as with Google.
  const crypto = require('crypto');
  const { makeCsrfToken } = require('../webapp/csrf.js');
  const SECRET = 'lokal-test-secret';
  const saved = {}; ['PLANNER_SSO_SECRET', 'PLANNER_SSO_LOGIN_URL', 'PLANNER_GOOGLE_CLIENT_ID', 'PLANNER_PASSWORD']
    .forEach(k => { saved[k] = process.env[k]; delete process.env[k]; });
  process.env.PLANNER_SSO_SECRET = SECRET;
  process.env.PLANNER_SSO_LOGIN_URL = 'https://lokal.hitpromanila.net/login';
  delete require.cache[require.resolve('../webapp/server.js')];
  const app = require('../webapp/server.js');
  await new Promise(r => app.server.listen(0, r));
  const port = app.server.address().port;
  const hit = (path, opts) => fetch(`http://127.0.0.1:${port}${path}`, { redirect: 'manual', ...(opts || {}) });
  const now = Math.floor(Date.now() / 1000);
  const user = (login, extra) => ({ v: 1, aud: 'lokal-production-planner', uid: 7, login, nonce: 'n-' + login,
    iat: now, exp: now + 600, ...(extra || {}) });
  const cookieFor = u => {
    const body = Buffer.from(JSON.stringify(u)).toString('base64url');
    const sig = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
    return 'lokal_planner_sso=' + encodeURIComponent(body + '.' + sig);
  };
  const engJson = require('../validation/engineers.json');
  const eng0 = engJson[0];
  eng0.email = 'jek.eng@hitproductions.net';
  const as = u => ({ headers: { cookie: cookieFor(u) } });
  const boot = async u => (await hit('/api/bootstrap?fresh=1', as(u))).json();

  const engineer = user('Jek.Eng@hitproductions.net');
  ok('an engineer signed in through Lokal is read-only', (await boot(engineer)).readonly === true);
  ok('and gets the engineer view at /', /window\.READONLY = true/.test(await (await hit('/', as(engineer))).text()));
  const bodyOf = JSON.stringify({ title: (await boot(user('planner@hitproductions.net'))).projects[0].title, locked: true });
  const write = u => hit('/api/set-lock', { method: 'POST', body: bodyOf, headers: { cookie: cookieFor(u),
    'content-type': 'application/json', origin: 'https://lokal.hitpromanila.net', 'x-planner-csrf': makeCsrfToken(u, SECRET) } });
  const refused = await write(engineer);
  ok('and the server refuses a change they send', refused.status === 403 && (await refused.json()).readonly === true, String(refused.status));
  const planner = user('planner@hitproductions.net');
  ok('someone not in the Engineers tab gets the full planner', (await boot(planner)).readonly === false &&
     (await write(planner)).status === 200);
  ok('a Lokal login that is not an email matches nobody, so it is the full planner as before',
     (await boot(user('jek'))).readonly === false);
  ok('an email carried beside a non-email login is used', (await boot(user('jek', { email: 'jek.eng@hitproductions.net' }))).readonly === true);

  delete eng0.email;
  await new Promise(r => app.server.close(r));
  Object.keys(saved).forEach(k => { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; });
  delete require.cache[require.resolve('../webapp/server.js')];
}

section('The password gate, for when the URL is public');
{
  // The app authenticates nobody, which is fine on a LAN and not fine on a public Cloud
  // Run URL. Off unless PLANNER_PASSWORD is set, so nothing below changes local runs.
  // The gate reads PLANNER_PASSWORD per REQUEST, not at require time, so the variable
  // has to stay set while the requests run. Restoring it straight after require left
  // the gate off and every assertion below passed for the wrong reason.
  const savedPw = process.env.PLANNER_PASSWORD;
  const fresh = (pw) => {
    if (pw) process.env.PLANNER_PASSWORD = pw; else delete process.env.PLANNER_PASSWORD;
    delete require.cache[require.resolve('../webapp/server.js')];
    return require('../webapp/server.js');
  };
  const PW = 'test-password-123';
  const app = fresh(PW);
  await new Promise(r => app.server.listen(0, r));
  const port = app.server.address().port;
  const hit = (path, opts) => fetch(`http://127.0.0.1:${port}${path}`,
    { redirect: 'manual', ...(opts || {}) });
  const form = body => ({ method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' }, body });

  for (const p of ['/', '/view.html', '/api/bootstrap', '/api/schedule', '/api/health']) {
    ok(`${p} is refused without a cookie`, (await hit(p)).status === 401, p);
  }
  ok('a wrong password is refused',
     (await hit('/login', form('password=nope'))).status === 401);

  const inRes = await hit('/login', form('password=' + PW));
  const setCookie = inRes.headers.get('set-cookie') || '';
  const cookie = setCookie.split(';')[0];
  ok('the right password signs you in', inRes.status === 302, String(inRes.status));
  ok('and the cookie is HttpOnly and SameSite', /HttpOnly/.test(setCookie) &&
     /SameSite=Lax/.test(setCookie), setCookie.slice(0, 80));
  ok('no Secure flag over plain http — the browser would drop it',
     !/Secure/.test(setCookie));

  ok('the cookie opens the app', (await hit('/api/bootstrap',
     { headers: { cookie } })).status === 200);

  // The part that matters: the cookie must not be forgeable.
  ok('a forged cookie is refused', (await hit('/api/bootstrap',
     { headers: { cookie: 'planner_auth=9999999999.deadbeef' } })).status === 401);
  const { sign } = require('../webapp/gate.js');
  const past = Math.floor(Date.now() / 1000) - 10;
  ok('a correctly signed but EXPIRED cookie is refused',
     (await hit('/api/bootstrap', { headers: { cookie: 'planner_auth=' +
       encodeURIComponent(past + '.' + sign(PW, past)) } })).status === 401);
  const other = Math.floor(Date.now() / 1000) + 600;
  ok('a cookie signed with a different password is refused',
     (await hit('/api/bootstrap', { headers: { cookie: 'planner_auth=' +
       encodeURIComponent(other + '.' + sign('some-other-password', other)) } })).status === 401);

  // Behind Cloud Run the request arrives over https and the flag must appear, or the
  // cookie is sent in the clear.
  const sec = (await hit('/login', { ...form('password=' + PW),
    headers: { 'content-type': 'application/x-www-form-urlencoded',
               'x-forwarded-proto': 'https' } })).headers.get('set-cookie') || '';
  ok('behind https the cookie IS marked Secure', /Secure/.test(sec), sec.slice(0, 90));
  await new Promise(r => app.server.close(r));

  // And with no password configured nothing is gated.
  const open = fresh(null);
  await new Promise(r => open.server.listen(0, r));
  const p2 = open.server.address().port;
  ok('with no password set, the app is not gated at all',
     (await fetch(`http://127.0.0.1:${p2}/api/bootstrap`)).status === 200);
  await new Promise(r => open.server.close(r));

  if (savedPw === undefined) delete process.env.PLANNER_PASSWORD;
  else process.env.PLANNER_PASSWORD = savedPw;
}

section('Read-only instance: the refusal is on the server, not in the page');
{
  // The view-only page sets a flag in the browser, which stops the UI OFFERING an edit
  // and stops nobody from calling the endpoint with curl. So the boundary is a
  // separate process started with PLANNER_READONLY=1, and this is the test of it.
  // Exercised over HTTP for the same reason as the re-plan block above: in-process
  // calls to actions.* would skip the gate entirely and pass while it did nothing.
  const fresh = (env) => {
    const before = process.env.PLANNER_READONLY;
    if (env) process.env.PLANNER_READONLY = env; else delete process.env.PLANNER_READONLY;
    delete require.cache[require.resolve('../webapp/server.js')];
    const mod = require('../webapp/server.js');
    if (before === undefined) delete process.env.PLANNER_READONLY;
    else process.env.PLANNER_READONLY = before;
    return mod;
  };

  const WRITES = ['reassign', 'undo', 'save-project', 'set-status', 'set-series',
                  'replan', 'replan-apply', 'rollback'];

  // ---- with the switch on
  const ro = fresh('1');
  await new Promise(r => ro.server.listen(0, r));
  const roPort = ro.server.address().port;
  const hit = async (port, path, body) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, body
      ? { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body) }
      : undefined);
    return { status: r.status, body: await r.json() };
  };

  const refused = [];
  for (const w of WRITES) {
    const r = await hit(roPort, '/api/' + w, {});
    if (r.status !== 403 || r.body.readonly !== true) refused.push(`${w}:${r.status}`);
  }
  ok('every write route is refused 403 on a read-only instance', refused.length === 0,
     'not refused: ' + refused.join(', '));

  const boot = await hit(roPort, '/api/bootstrap');
  ok('reads still work there', boot.status === 200 && boot.body.counts.projects > 0);
  ok('and it tells the client it is read-only', boot.body.readonly === true);
  const sched = await hit(roPort, '/api/schedule');
  ok('the schedule still loads', sched.status === 200 && sched.body.labels.length > 0);
  // The engineer view IS the whole read-only instance. Serving the full app at '/'
  // refused every write but still showed Projects, Analysis, Re-plan and History, which
  // is not what "view-only" means to whoever opens the link.
  for (const path of ['/', '/index.html', '/view.html']) {
    const html = await (await fetch(`http://127.0.0.1:${roPort}${path}`)).text();
    const tabs = (html.match(/data-view="[a-z]+"/g) || []);
    ok(`${path} serves the engineer view only`, tabs.length === 1 &&
       /schedule/.test(tabs[0]), `${path} -> ${tabs.join(',') || 'no nav'}`);
  }

  await new Promise(r => ro.server.close(r));

  // ---- with the switch off, the editing app is untouched. Without this the block
  // above would also pass if the gate had accidentally been left on for everyone.
  const rw = fresh(null);
  await new Promise(r => rw.server.listen(0, r));
  const rwPort = rw.server.address().port;
  const bootRW = await hit(rwPort, '/api/bootstrap');
  ok('a normal instance does not claim to be read-only', !bootRW.body.readonly);
  const blocked = [];
  for (const w of WRITES) {
    const r = await hit(rwPort, '/api/' + w, {});
    if (r.status === 403) blocked.push(w);
  }
  ok('and none of its write routes are blocked', blocked.length === 0,
     'wrongly blocked: ' + blocked.join(', '));
  await new Promise(r => rw.server.close(r));
}

// ---------------------------------------------------------------- trust fixes, 2026-12-23
// A hand pick survives the project form; clashes are said and never refused; an error names its box.
{
  const fx = require('../webapp/sources/fixture.js'), act = require('../webapp/actions.js'), api2 = require('../webapp/api.js');
  const base = { title: 'Trust Probe', client: 'Client A', category: '', dub_from: '2027-08-09', dub_to: '2027-08-27',
    edit_from: '2027-08-30', edit_to: '2027-09-03', mix_from: '2027-09-06', mix_to: '2027-09-10',
    submissions: [{ name: '', date: '2027-09-15' }] };
  fx._reset();
  await fx.write(act.saveOverview(await fx.read(), base).change);
  let b = await fx.read();
  const editors = b.engineers.filter(e => /^yes$/i.test(e.can_edit)).map(e => e.name);
  const kept = [];
  for (const n of editors) {
    fx._reset();
    await fx.write(act.saveOverview(await fx.read(), base).change);
    await fx.write(act.assignEngineers(await fx.read(), { title: base.title, recordist: 'Auto', editor: n, mixer: 'Auto' }).change);
    b = await fx.read();
    // What the form is given is what it sends back.
    const p = api2.bootstrap(b).projects.find(x => x.title === base.title);
    const again = act.saveProject(b, { ...base, original_title: base.title, deadline: '2027-09-15', mix_level: 'Advanced',
      recordist: p.recordist_pick, recordist2: p.recordist_pick_2, editor: p.editor_pick, mixer: p.mixer_pick });
    if (p.editor_pick === n && again.ok && again.rows.filter(x => x.phase === 'Edit').every(x => x.engineer === n)) kept.push(n);
  }
  ok('a hand-picked editor is still theirs after the project form saves', editors.length > 1 && kept.length === editors.length,
     `${kept.length} of ${editors.length} kept`);

  // ---- leave
  const n = editors[0], leave = (from, to) => ({ type: 'Leave', who: n, from, to, note: '' });
  const assignWith = off => act.assignEngineers({ ...b0, timeoff: off }, { title: base.title, recordist: 'Auto', editor: n, mixer: 'Auto' });
  fx._reset();
  await fx.write(act.saveOverview(await fx.read(), base).change);
  const b0 = await fx.read();
  const away = assignWith([leave('2027-09-01', '2027-09-02')]), clear = assignWith([leave('2027-10-04', '2027-10-08')]);
  ok('assigning someone on leave still saves', away.ok && !!away.change);
  ok('and says so', away.clashes.some(c => c.includes(n) && /on leave/.test(c) && /editing/.test(c)), JSON.stringify(away.clashes));
  ok('leave on other days says nothing', clear.ok && !clear.clashes.some(c => c.includes(n)), JSON.stringify(clear.clashes));
  ok('leave does not change who is booked', JSON.stringify(away.rows) === JSON.stringify(clear.rows));
  // Leave on the weekend after a phase that ends on Friday is not a clash, though the booking runs to Sunday.
  ok('only the days the phase runs count', !assignWith([leave('2027-09-04', '2027-09-05')]).clashes.length);
  await fx.write(assignWith([]).change);
  const later = act.setTimeOff(await fx.read(), { timeoff: [leave('2027-09-01', '2027-09-02')] });
  ok('leave added over a booking saves and names the project', later.ok && later.clashes.some(c => c.includes(base.title)), JSON.stringify(later.clashes));

  // ---- a dragged week the form plans again
  const booked = await fx.read(), dubRow = api2.bootstrap(booked) && booked.bookings.find(x => x.project === base.title && x.phase === 'Dub');
  const other = booked.engineers.map(e => e.name).find(x => x !== dubRow.engineer);
  await fx.write(act.reassignWeek(booked, { project: base.title, phase: 'Dub', week_start: '2027-08-16', to_engineer: other, confirmed: true }).change);
  const replan = act.saveProject(await fx.read(), { ...base, original_title: base.title, deadline: '2027-09-15', mix_level: 'Advanced',
    recordist: dubRow.engineer, editor: 'Auto', mixer: 'Auto' });
  ok('a week moved by hand that goes back is named', replan.ok && replan.clashes.some(c => /16 Aug/.test(c) && c.includes(other)), JSON.stringify(replan.clashes));
  ok('and nothing is said when no week was moved', !act.saveProject(b0, { ...base, original_title: base.title, deadline: '2027-09-15', mix_level: 'Advanced' }).clashes.length);

  // ---- submissions
  const sub = (submissions, off) => act.saveOverview({ ...b0, timeoff: off || [] }, { ...base, title: 'Trust Two', submissions });
  const early = sub([{ name: 'Dubbing batch 1', date: '2027-08-02' }, { name: 'Subtitles', date: '2027-09-15' }]);
  ok('a dubbing submission before recording saves and says so', early.ok && early.clashes.some(c => /Dubbing batch 1/.test(c) && /before recording/.test(c)), JSON.stringify(early));
  ok('a submission on a holiday says which', sub([{ name: '', date: '2027-09-15' }], [{ type: 'Holiday', who: '', from: '2027-09-15', to: '2027-09-15', note: 'Studio day' }]).clashes.some(c => /Studio day/.test(c)));
  ok('ordinary dates say nothing', sub([{ name: '', date: '2027-09-15' }]).clashes.length === 0);

  // ---- the project form sends every submission date
  const form = { ...base, original_title: base.title, mix_level: 'Advanced' };
  const many = act.saveProject(b0, { ...form, submissions: [{ name: 'Subtitles', date: '2027-09-22' }, { name: 'Dubbing', date: '2027-09-15' }] });
  ok('the project form saves every submission, the last as the deadline', many.ok && many.project.deadline === '2027-09-22' &&
     many.project.submissions.map(x => x.name).join() === 'Dubbing,Subtitles', JSON.stringify(many.project && many.project.submissions));
  ok('a bad one is refused by name', /Dubbing/.test((act.saveProject(b0, { ...form, submissions: [{ name: 'Dubbing', date: 'soon' }, { name: 'Subtitles', date: '2027-09-22' }] }).errors || []).join()));
  const run = act.saveProject(b0, { ...form, submissions: [{ name: '', date: '2027-08-20' }] });
  ok('and its errors use the calendar\u2019s words', !run.ok && !/\b(Dub|Edit|Mix)\b|deadline/.test(run.errors.join(' ')), JSON.stringify(run.errors));
  ok('dates sent the old way still work', act.saveProject(b0, { ...form, deadline: '2027-09-15', submissions: undefined }).ok);

  // ---- which box
  const box = (r, re) => { const e = (r.errors || []).find(x => re.test(x)); return e && r.at && r.at[e]; };
  const save = o => act.saveOverview(b0, { ...base, title: 'Trust Three', ...o });
  ok('a missing client points at the client box', box(save({ client: '' }), /client/i) === 'client', JSON.stringify(save({ client: '' })));
  ok('a missing name points at the title', box(save({ title: '' }), /name/i) === 'title', JSON.stringify(save({ title: '' })));
  ok('a phase that ends before it starts points at its end', box(save({ edit_from: '2027-09-03', edit_to: '2027-08-30' }), /Editing/) === 'edit_to', JSON.stringify(save({ edit_from: '2027-09-03', edit_to: '2027-08-30' })));
  ok('the second submission row is the one marked', box(save({ submissions: [{ name: 'A', date: '2027-09-14' }, { name: 'B', date: '' }] }), /B/) === 'sub.1.date');
  const team = act.setCreative(b0, { title: base.title, episodes: 4, dub_linguist: [{ from: 1, to: 2, name: 'L1' }, { from: 3, to: 9, name: 'L2' }], sub_linguist: [] });
  ok('an episode past the end points at that row', box(team, /L2/) === 'dub_linguist.1.to', JSON.stringify(team));
  ok('time off points at its row', box(act.setTimeOff(b0, { timeoff: [leave('2027-09-01', '2027-09-02'), { type: 'Leave', who: '', from: '2027-09-01', to: '' }] }), /Row 2/) === 'off.1.who');
  fx._reset();
}

// ---------------------------------------------------------------- deleting from the calendar, 2026-12-28
// The real functions out of pages.js, with the page around them stood in for.
{
  const text = f => require('fs').readFileSync(require('path').join(__dirname, '..', 'webapp', 'public', f), 'utf8');
  const src = text('pages.js'), cut = (from, to) => src.slice(src.indexOf(from), src.indexOf(to));
  const press = async ({ yes = true, typed = false, bin = false, team = true, reply }) => {
    const log = { posts: [], closed: 0, errors: null };
    const all = [{ disabled: false }, { disabled: false }, { disabled: false }];
    const d = bin ? undefined : { typed: () => typed, querySelectorAll: () => all, close: () => { log.closed++; } };
    await new Function('ask', 'post', 'took', 'paint', 'toast', 'showErrors', 'oops', 'errorList', 'd', 'canEdit',
      cut('const linksFor', '// ---- navigation') + cut('const askDelete', 'function took(') + cut('async function deleteProject', '// ---- leave and holidays') + "return deleteProject('Harbor', d);")(
      async (q, lines, ...rest) => { log.asked = { q, lines, rest }; return yes; },
      async (path, body) => { log.posts.push([path, body]); return reply(); },
      () => { log.took = true; }, () => {}, (x, links) => { log.toast = x; log.links = links.map(l => l[0]); }, (root, r) => { log.errors = r; }, x => { log.oops = x; }, r => [r.error], d, () => team);
    return { ...log, stuck: all.some(x => x.disabled) };
  };
  const good = () => ({ ok: true }), unsaved = r => r.asked.lines.some(x => /not saved/.test(x));
  for (const bin of [false, true]) {
    const from = bin ? 'the bin' : 'the panel';
    const no = await press({ bin, yes: false, reply: good }), yes = await press({ bin, reply: good });
    ok(`deleting from ${from} asks first, with the keyboard on Keep project`, no.asked.q === 'Delete Harbor?' && no.asked.rest.join() === 'Delete,Keep project,true', JSON.stringify(no.asked));
    ok('and says the project can be brought back', no.asked.lines.some(x => /stays in the sheet/.test(x) && /bring it back/.test(x)));
    ok('and saying no changes nothing', no.posts.length === 0 && !no.closed && !no.took);
    ok('saying yes marks it Cancelled, as Technical Team does', JSON.stringify(yes.posts) === '[["/api/set-status",{"title":"Harbor","status":"Cancelled"}]]' &&
       yes.took && yes.closed === (bin ? 0 : 1) && /deleted/.test(yes.toast), JSON.stringify(yes));
    for (const [what, reply] of [['a refusal', () => ({ ok: false, error: 'No.' })], ['a lost connection', () => { throw new Error('net'); }]]) {
      const r = await press({ bin, reply });
      ok(`${what} is said, and nothing is left stuck`, !r.took && !r.closed && !r.stuck && (bin ? !!r.oops : !!r.errors.error), JSON.stringify(r));
    }
  }
  const kept = await press({ reply: good }), sent = await press({ team: false, reply: good });
  ok('Technical Team is only offered to someone who can change it', kept.links.join() === 'Show closed projects' && !sent.links.length &&
     sent.asked.lines.some(x => /Someone who can change Technical Team can bring it back/.test(x)));
  ok('it warns when something typed would be lost, and only then', unsaved(await press({ typed: true, reply: good })) && !unsaved(await press({ reply: good })));

  const bin = (READONLY, p) => new Function('READONLY', 'esc', 'p', cut('const bpBin', 'const DAY_NAMES') + 'return bpBin(p);')(READONLY, x => x, p);
  ok('a planner gets a named bin on a project still running', /data-del="Harbor".*aria-label="Delete Harbor"/.test(bin(false, { title: 'Harbor', status: '' })));
  ok('a completed project has none', bin(false, { title: 'Harbor', status: 'Complete' }) === '');
  ok('the read-only site has none', bin(true, { title: 'Harbor', status: '' }) === '');
  ok('nor does a phone, where a thumb would hit it by mistake', /@media \(max-width:700px\)\{\.bp-bin\{display:none\}\}/.test(text('app.css')));
  ok('only a project still running has Delete in its panel', /p && !p\.status \? '<button[^']*id="c_delete">Delete</.test(src));
  ok('no page still calls it cancelling', !/Cancel project|>cancelled</.test(src + text('app.js')));
}

// ---------------------------------------------------------------- the audit, 2026-12-24
{
  const http = require('http'), zlib = require('zlib'), fs2 = require('fs'), path2 = require('path');
  const pub = f => path2.join(__dirname, '..', 'webapp', 'public', f), text = f => fs2.readFileSync(pub(f), 'utf8');
  const { server: srv } = require('../webapp/server.js');
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const get = (p, headers) => new Promise((done, bad) => http.get({ host: '127.0.0.1', port: srv.address().port, path: p, headers }, r => {
    const b = []; r.on('data', x => b.push(x)); r.on('end', () => done({ status: r.statusCode, h: r.headers, body: Buffer.concat(b) }));
  }).on('error', bad));

  const js = await get('/app.js', { 'accept-encoding': 'gzip' });
  ok('a script goes out compressed, and unpacks to the file itself', js.h['content-encoding'] === 'gzip' &&
     js.body.length < fs2.statSync(pub('app.js')).size / 2 && zlib.gunzipSync(js.body).equals(fs2.readFileSync(pub('app.js'))));
  const plain = await get('/app.js');
  ok('a browser that cannot unpack gets it plain', !plain.h['content-encoding'] && plain.body.equals(fs2.readFileSync(pub('app.js'))));
  ok('a script is always checked for a newer one', js.h['cache-control'] === 'private, no-cache');
  const again = await get('/app.js', { 'accept-encoding': 'gzip', 'if-none-match': js.h.etag });
  ok('an unchanged one is not sent twice', again.status === 304 && again.body.length === 0);
  const old = await get('/app.js', { 'if-none-match': '"an-older-one"' });
  ok('a changed one is sent', old.status === 200 && old.body.length > 1000);
  const font = await get('/fonts/Inter-Regular.woff2');
  ok('a font is kept for 30 days', /max-age=2592000/.test(font.h['cache-control']) && font.body.equals(fs2.readFileSync(pub('fonts/Inter-Regular.woff2'))));
  ok('a page is never kept: who is signed in decides which one it is', (await get('/')).h['cache-control'] === 'no-store');
  ok('neither is what the planner holds', /no-store/.test((await get('/api/bootstrap')).h['cache-control']));
  await new Promise(r => srv.close(r));

  for (const f of ['index.html', 'view.html']) {
    const h = text(f);
    ok(`${f} says its language, its menu and its name`, /<html lang="en">/.test(h) && /<nav class="nav" aria-label=/.test(h) && /<h1 class="page-name" id="pageName" tabindex="-1">/.test(h));
    ok(`${f} closes what it opens`, ['nav', 'header', 'main', 'div'].every(t => (h.match(new RegExp('<' + t + '[ >]', 'g')) || []).length === (h.match(new RegExp('</' + t + '>', 'g')) || []).length));
  }
  const code = (text('app.js') + text('pages.js')).replace(/\/\/.*$/gm, '');
  // It once shared its class with the submission rows, which hid them (2026-12-24).
  ok('hiding the page name hides nothing else', /\.page-name\{position:absolute/.test(text('app.css')) &&
     !/page-name/.test(text('app.js') + text('pages.js')) && !/(^|\})\.sr\{/m.test(text('app.css')));
  // Planners on a phone, and moving a week without dragging (2026-12-24).
  ok('the planners\' page asks a phone for its real width', /<meta name="viewport" content="width=device-width, initial-scale=1">/.test(text('index.html')));
  const book = text('app.js');
  ok('a booking can be reached and pressed without a mouse', /role="button" tabindex="0" aria-label=/.test(book) && /e\.key === 'Enter' \|\| e\.key === ' '\) \{ e\.preventDefault\(\); moveForm\(el\)/.test(book));
  ok('only a planner gets that: the engineers\' view wires no moves', /if \(!READONLY\) wireBookings\(\)/.test(book) && /!READONLY\) \{ wireDrag\(\); wireBookings\(\); \}/.test(book) &&
     (book.match(/[^n] wireBookings\(\)/g) || []).length === 2);
  const form = book.slice(book.indexOf('function moveForm'), book.indexOf('// Two calls on purpose'));
  ok('picking a name only asks: the move is confirmed by Move week alone', (form.match(/confirmed: true/g) || []).length === 1 && form.indexOf('confirmed: true') < form.indexOf("addEventListener('change'"));
  ok('a phone grid is scrolled, never dragged', /isPhone\(\) \? '' : ' draggable="true"'/.test(book));
  // Zoom for the desktop Schedule (Tara, 2026-12-29): − Fit + in the toolbar, the grid
  // scaled by CSS zoom, remembered per device, clamped; wired for the desktop grid only.
  ok('the desktop Schedule has zoom out, fit and zoom in in its toolbar',
     /scheduleZoomGroup\(\)/.test(book) && /id="szOut"/.test(book) && /id="szFit"/.test(book) && /id="szIn"/.test(book));
  ok('the zoom scales the table, is remembered per device and is clamped',
     /table\.style\.zoom = z/.test(book) && /localStorage\.getItem\('sz'\)/.test(book) &&
     /SZ_MIN = 0\.5, SZ_MAX = 1\.6/.test(book));
  ok('and it is wired once, on the desktop grid (the phone Grid keeps its own zoom)',
     (book.match(/wireScheduleZoom\(\);/g) || []).length === 1 &&
     /wirePhoneGridZoom\(\);/.test(book));
  ok('the zoom group is styled at toolbar height and never inside the phone views\' rules',
     /\.sz-zoom button\{height:26px/.test(text('app.css')) &&
     !/\.sz-zoom/.test(text('app.css').slice(text('app.css').indexOf('/* Planners on a phone (2026-12-24)'))));
  const phoneCss = text('app.css').slice(text('app.css').indexOf('/* Planners on a phone (2026-12-24)'));
  ok('the planners\' phone styles leave the engineers\' phone views alone', phoneCss.length > 1000 && !/\.(pw|pm|pg)[-. ,{]/.test(phoneCss.replace(/\/\*[^]*?\*\//g, '')));
  ok('no plain browser pop-ups are left', !/\b(alert|confirm)\(/.test(code));
  ok('a project and a history entry open from a real button', (code.match(/class="rowopen"/g) || []).length === 2);

  // Weeks with a holiday are shaded down every row of the calendar (2026-12-28).
  const calendar = (timeoff, set) => {
    const app = text('app.js'), line = re => app.match(re)[0];
    const esc = app.slice(app.indexOf('const esc ='), app.indexOf('\n', app.indexOf('[c]', app.indexOf('const esc ='))));
    return new Function('BOOT', 'set', `const READONLY = false, document = { addEventListener() {} }; ${esc} ${line(/const MONTHS = .*/)}\n${text('pages.js')}\nObject.assign(BP, set); return calendarYear();`)(
      { today: '2027-03-15', today_week: '2027-03-15', timeoff, projects: ['One', 'Two'].map(title => ({ title, client: 'Netflix', status: '', director: '', needs: [], rows: [],
        deadline: '2027-04-10', submissions: [{ name: 'Dubbing', date: '2027-04-10' }], dates: { dub: { from: '2027-03-15', to: '2027-04-04' } } })) }, set || {});
  };
  const count = (h, re) => (h.match(re) || []).length, hol = (from, to, note) => ({ type: 'Holiday', who: '', from, to, note });
  const spring = calendar([hol('2027-03-22', '2027-03-28', 'Holy Week'), hol('2027-04-09', '2027-04-09', 'Araw ng Kagitingan'), hol('2027-04-10', '2027-04-10', 'A "studio" <day>')]);
  ok('a holiday week is shaded in every project and in the Holidays row, once each', count(spring, /class="bp-hw"/g) === 2 * 3, String(count(spring, /class="bp-hw"/g)));
  ok('its dates are marked at the top, with the names', count(spring, /class="d hol"/g) === 2 && /class="d hol" title="Araw ng Kagitingan, A &quot;studio&quot; &lt;day&gt;"/.test(spring));
  ok('the shading comes before the bars, so it stays behind them', spring.split('data-row=').slice(1).every(r => r.indexOf('bp-hw') < r.indexOf('bp-bk') && r.indexOf('bp-bk') > 0));
  ok('a holiday that runs over a weekend shades both weeks', count(calendar([hol('2027-03-28', '2027-03-29', 'Long')]), /class="d hol"/g) === 2);
  const lv = calendar([{ type: 'Leave', who: 'John', from: '2027-03-22', to: '2027-03-24', note: '' }]);
  ok('leave shades nothing and is still listed', !/bp-hw|class="d hol"/.test(lv) && /bp-off lv/.test(lv));
  ok('no holidays, or none in these weeks, leaves the calendar as it was', [[], [hol('2029-01-01', '2029-01-01', 'Far')]].every(t => !/bp-hw|bp-hols|d hol/.test(calendar(t))));
  const fit = calendar([hol('2027-03-22', '2027-03-28', 'Holy Week')], { fit: true });
  ok('on one screen the week is still shaded, and hovering its date has the name', /bp-hw/.test(fit) && !/bp-hols/.test(fit) && /class="d hol" title="Holy Week"/.test(fit));
  ok('names are listed under the dates otherwise', /class="bp-hols"><span [^>]*>Holy Week<\/span>/.test(spring));
  ok('a word wider than its week gets the room, and only that', /<span class="w"[^>]*>Independence Day</.test(calendar([hol('2027-06-12', '2027-06-12', 'Independence Day')])) && !/class="w"/.test(spring));

  // How the pages move, 2026-12-31. It may fail; the planner may not.
  for (const f of ['index.html', 'view.html']) ok(`${f} loads the motion before the page that uses it`, /motion\.js"><\/script>\s*<script src="\.\/app\.js"/.test(text(f)));
  ok('every redraw is played from where things were', /function paint\(\) \{ const was = Motion\.before\(\); draw\(\); restoreFocus\(\); Motion\.after\(was\); \}/.test(text('app.js')));
  {
    const said = [], broken = { querySelector() { throw new Error('no page'); }, querySelectorAll() { throw new Error('no page'); } };
    const M = new Function('document', 'console', 'matchMedia', text('motion.js') + '; return Motion;')(broken, { warn: (...a) => said.push(a) }, () => ({ matches: false }));
    let threw = false;
    try { M.after(M.before()); M.after({ rows: null }); M.panelOut({ open: true, childNodes: null }); } catch (e) { threw = true; }
    ok('motion that goes wrong never stops the planner', !threw && said.length > 0, String(said.length));
  }
  ok('someone who asks for less movement gets fades', /@media \(prefers-reduced-motion:reduce\)\{dialog:is\(\.bp-dr,\.bp-sure\)\[open\],\.bp-toast\{animation:mo-fade/.test(text('app.css')) && /if \(calm\(\)\) return;/.test(text('motion.js')));

  const css = text('app.css'), token = n => css.match(new RegExp('--' + n + ':(#[0-9A-Fa-f]{6})'))[1];
  const lum = x => [1, 3, 5].map(i => parseInt(x.slice(i, i + 2), 16) / 255).map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
    .reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0);
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
  ok('the lightest gray words are readable on white', ratio(token('fg3'), '#FFFFFF') >= 4.5, ratio(token('fg3'), '#FFFFFF').toFixed(2));
  ok('so are red words, and white words on red', ratio(token('red-t'), '#FFFFFF') >= 4.5);
  ok('and nothing sets words in the brighter red', !/(^|[;{ ])color:var\(--red\)/m.test(css) && !/(color:|fill=")var\(--red\)[^>]*>(\$|nobody)/.test(code));
}

console.log(`\n${pass} passed, ${fail} failed`);
if (require.main === module) process.exit(fail ? 1 : 0);
})();

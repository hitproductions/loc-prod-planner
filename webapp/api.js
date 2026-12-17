// The read models and actions, as plain functions of a book.
//
// Deliberately free of HTTP and of Google: every one of these takes a book and returns
// a value, so they can be tested directly the way the Apps Script api* functions are.
// The engine itself is never reimplemented here — that is core/engine.js, the same
// source the Apps Script app runs.
const { loadAppsScript } = require('../core/engine.js');
const A = loadAppsScript();

const yes = v => /^yes$/i.test(String(v == null ? '' : v).trim());
const live = book => A.activeRows(book.bookings);
const D = require('./details.js');
const todayLocal = () =>
  new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);

// Overlapped engineer-weeks by DEPTH. Up to A.PROJECT_LIMIT projects at once is normal work
// (Rudolf, 2026-10-29); A.depthOf reads 2 for one project over the limit and 3+ for more, so
// `two` is "one over" and `three` is "two or more over".
// (Before 2026-10-29 the limit was 1: two at once was "ordinary", three was overflow.)
// Counted from the weeks, never from a FORCED note: the note records what the engine
// decided at the time, and misses any overlap a later project created on top of it.
//
// Depth counts JOBS, not rows: one person recording and editing the same project in the
// same week is one job (A.jobKey), so a dub beside its own edit is never an overlap.
//
// two/three count FROM `fromW` ON when it is given (an integer week index): a week that
// has already gone cannot be fixed, so counting it kept the warning above zero forever
// and taught people to ignore it. twoPast/threePast are the weeks before it, so the page
// can still say they exist. `per` always covers every week, because the grid draws them.
function depths(rows, fromW) {
  const jobs = A.jobsByEngineerWeek(rows);
  const per = {};
  Object.keys(jobs).forEach(k => { per[k] = A.depthOf(jobs[k]); });
  let two = 0, three = 0, twoPast = 0, threePast = 0;
  Object.keys(per).forEach(k => {
    const n = per[k]; if (n < 2) return;
    const past = fromW != null && Number(k.slice(k.lastIndexOf('|') + 1)) < fromW;
    if (n === 2) { if (past) twoPast++; else two++; } else if (past) threePast++; else three++;
  });
  return { two, three, twoPast, threePast, per };
}

function projectDepth(rows, fromW) {
  const per = A.jobsByEngineerWeek(rows);
  const out = {};
  Object.keys(per).forEach(k => {
    const n = A.depthOf(per[k]);
    if (fromW != null && Number(k.slice(k.lastIndexOf('|') + 1)) < fromW) return;   // already past
    if (n > 1) per[k].rows.forEach(b => { if (n > (out[b.project] || 0)) out[b.project] = n; });
  });
  return out;
}

// Bookings whose project has no row on the Projects tab.
//
// Two causes with OPPOSITE fixes, which is why this reports rather than repairs: a
// project renamed in the sheet wants relinking (the old title's bookings belong to the
// new name), and a project deleted outright wants its bookings superseded. They look
// identical from here, so the person decides.
function orphans(book) {
  const known = new Set((book.projects || [])
    .map(p => p.project_title).filter(Boolean));
  const counts = {};
  live(book).forEach(b => {
    if (b.project && !known.has(b.project)) {
      counts[b.project] = (counts[b.project] || 0) + 1;
    }
  });
  return Object.keys(counts).sort().map(t => ({ project: t, rows: counts[t] }));
}

// Each phase's first and last day, for the form. The project's own dates when it has
// them; otherwise -- an older row -- where its live bookings actually sit, so editing
// it opens with the weeks it already has rather than blank boxes.
function phaseDates(p, rows) {
  const out = {};
  [['dub', 'Dub'], ['edit', 'Edit'], ['mix', 'Mix']].forEach(([k, ph]) => {
    if (p.dub_from || p.edit_from || p.mix_from) {
      out[k] = { from: p[k + '_from'] || '', to: p[k + '_to'] || '' };
      return;
    }
    const mine = rows.filter(b => b.project === p.project_title && b.phase === ph);
    // An older combined Dub+Edit row covers BOTH phases in one range. Filling both boxes
    // with that whole range made a plain re-save stretch each phase across the other's
    // weeks (found by review, 2026-10-17), so split it by the project's own week counts,
    // dub first. If those do not add up to the range, leave the boxes for a person to fill.
    if (!mine.length && ph !== 'Mix') {
      const combo = rows.filter(b => b.project === p.project_title && b.phase === 'Dub+Edit');
      if (combo.length) {
        const first = A.widx(combo.map(b => b.start_date).sort()[0]);
        const last = A.widx(combo.map(b => b.end_date).sort().pop());
        const d = Number(p.dub_weeks) || 0, e = Number(p.edit_weeks) || 0;
        if (d + e === last - first + 1) {
          out[k] = ph === 'Dub'
            ? (d ? { from: A.weekStart(first), to: A.weekEnd(first + d - 1) } : { from: '', to: '' })
            : (e ? { from: A.weekStart(first + d), to: A.weekEnd(last) } : { from: '', to: '' });
          return;
        }
      }
    }
    out[k] = mine.length
      ? { from: mine.map(b => b.start_date).sort()[0], to: mine.map(b => b.end_date).sort().pop() }
      : { from: '', to: '' };
  });
  return out;
}

function bootstrap(book, opts) {
  const rows = live(book);
  // `opts.today` lets a test pin the clock; the server never passes it.
  const today = (opts && opts.today) || todayLocal();
  const fromW = A.widx(today);
  const d = depths(rows, fromW);
  const deep = projectDepth(rows, fromW);
  return {
    engineers: book.engineers.map(e => e.name),
    // Without the sign-in addresses: the page has no use for them.
    roster: book.engineers.map(({ email, ...e }) => e),
    // Offered as suggestions on the form, not a closed list — a new client should not
    // need a code change to be typed in.
    // The choices for the Overview details on the form (2026-12-15).
    detail_lists: { types: D.TYPES, kinds: D.KINDS, statuses: D.STATUSES, timeoff_types: D.TIMEOFF_TYPES },
    clients: [...new Set(book.projects.map(p => String(p.client || '').trim())
      .filter(Boolean))].sort(),
    projects: book.projects.map(p => ({
      title: p.project_title, client: p.client, deadline: p.deadline,
      series: p.series || '',
      director: p.director || '', prod_status: p.prod_status || '', milestones: p.milestones || [],
      dub: p.dub_weeks, edit: p.edit_weeks, mix: p.mix_weeks,
      dates: phaseDates(p, rows),
      mix_level: p.mix_level_required,
      music: yes(p.music_songs), special: yes(p.special_project), atmos: yes(p.atmos_required),
      status: p.status || '', completed: p.completed || '',
      locked: p.locked === true || /^(yes|true)$/i.test(String(p.locked || '')),
      overlap: deep[p.project_title] || 0,
      rows: rows.filter(b => b.project === p.project_title).map(b => ({
        phase: b.phase, engineer: b.engineer, start: b.start_date, end: b.end_date, note: b.note || '',
      })),
    })),
    // The Monday of the current week, so the grid can bold today's row.
    // LOCAL date, not UTC. toISOString() is UTC, and Manila is UTC+8, so between
    // midnight and 8am it returns yesterday — which put the bold on last week's row
    // for the whole of every early morning. The Apps Script app reads the
    // spreadsheet's own timezone for the same reason.
    // Ghosts: bookings on the schedule with no project row. Surfaced without being
    // asked, because nothing else in the app can show them -- they are absent from the
    // Projects list by definition.
    orphans: orphans(book),
    // Every series in use, spelled as first written, for the form to suggest.
    series: [...new Map(book.projects.map(p => String(p.series || '').trim().replace(/\s+/g, ' '))
      .filter(Boolean).map(x => [x.toLowerCase(), x])).values()].sort((a, b) => a.localeCompare(b)),
    today_week: A.weekStart(fromW),
    limit: A.PROJECT_LIMIT,
    counts: { projects: book.projects.filter(p => !p.status).length,
              done: book.projects.filter(p => p.status === 'Complete').length,
              live_rows: rows.length,
              over2: d.two, over3: d.three,
              // Overlaps in weeks that have already gone, so the header can say so
              // without counting them as problems.
              over2_past: d.twoPast, over3_past: d.threePast },
  };
}

// The grid, in either orientation.
//
// Returns cells[labelIndex][weekIndex] for BOTH modes — Projects renders that directly
// (projects down, weeks across) and Engineers transposes it at render time. One shape,
// one set of rules about depth and hand-placement, so the two views cannot disagree.
function schedule(book, opts) {
  const o = opts || {};
  const byProject = o.mode !== 'engineer';
  const rows = live(book);
  if (!rows.length) return { empty: true, mode: byProject ? 'project' : 'engineer',
                             weeks: [], labels: [], cells: [], markers: [], quarters: [] };

  let min = Infinity, max = -Infinity;
  rows.forEach(b => {
    const a = A.widx(b.start_date), z = A.widx(b.end_date);
    if (a < min) min = a; if (z > max) max = z;
  });
  book.projects.forEach(p => {
    if (!p.deadline) return;
    const w = A.widx(p.deadline);
    if (w > max) max = w; if (w < min) min = w;
  });

  let weeks = [];
  for (let w = min; w <= max; w++) {
    weeks.push({ week: w, start: A.weekStart(w), label: A.weekLabel(w),
                 quarter: A.quarterOf(w),
                 // Projects mode groups columns under a month band and labels each week
                 // by day range; Engineers mode uses neither.
                 month: A.monthLabel(w), day_range: A.weekDayRange(w) });
  }
  // Every quarter present, so the picker can only offer ranges that exist.
  const quarters = [...new Set(weeks.map(w => w.quarter))].sort();

  // Quarter ids sort lexically ('2026-Q3'), so a string comparison is the whole test.
  const from = o.from || null, to = o.to || null;
  if (from || to) {
    weeks = weeks.filter(w => (!from || w.quarter >= from) && (!to || w.quarter <= to));
    if (!weeks.length) {
      return { empty: false, mode: byProject ? 'project' : 'engineer', weeks: [], labels: [],
               cells: [], markers: [], quarters, range: { from, to }, clipped: true };
    }
  }
  // By week NUMBER, not an offset from min: once the range can be clipped, w - min no
  // longer points at the right column.
  const col = {}; weeks.forEach((w, i) => { col[w.week] = i; });

  let labels;
  if (byProject) {
    // Ordered by WHEN THE WORK STARTS, which is what makes a schedule read diagonally.
    // Deadline is only a tiebreak, and the title breaks ties after that.
    const firstWeek = {}, deadlineOf = {};
    book.projects.forEach(p => { if (p.deadline) deadlineOf[p.project_title] = p.deadline; });
    rows.forEach(b => {
      const w = A.widx(b.start_date);
      if (firstWeek[b.project] === undefined || w < firstWeek[b.project]) firstWeek[b.project] = w;
    });
    labels = Object.keys(firstWeek).sort((a, b) =>
      (firstWeek[a] - firstWeek[b]) ||
      String(deadlineOf[a] || '9999-12-31').localeCompare(String(deadlineOf[b] || '9999-12-31')) ||
      a.localeCompare(b));
  } else {
    labels = book.engineers.map(e => e.name);
  }
  const idx = {}; labels.forEach((n, i) => { idx[n] = i; });
  let cells = labels.map(() => weeks.map(() => null));

  // An overlap is a WEEK one engineer holds two bookings in — a property of the
  // engineer's calendar, not of the project. In Projects mode the cell still reports
  // the depth of whoever is in it, so the same week reads the same in both views.
  const per = depths(rows).per;
  const jobs = A.jobsByEngineerWeek(rows);
  rows.forEach(b => {
    const key = byProject ? b.project : b.engineer;
    const ri = idx[key];
    if (ri === undefined) return;
    for (let w = A.widx(b.start_date); w <= A.widx(b.end_date); w++) {
      const ci = col[w];
      if (ci === undefined) continue;        // outside the range: skip the WEEK, not the booking
      const deep = per[b.engineer + '|' + w] || 1;
      // How many projects this person has on that week, for "4 at once" -- depth says how far
      // over the limit that is, which is not a number anyone counts in.
      const n = A.projectsOf(jobs[b.engineer + '|' + w]) || 1;
      const text = byProject ? b.engineer : b.project;
      // Where this week falls in its booking, so a cell can say "Dub, week 2 of 3".
      const item = { p: b.project, e: b.engineer, deep, n, ph: b.phase, hand: /moved by hand/i.test(b.note || ''),
                     at: w - A.widx(b.start_date) + 1, of: A.widx(b.end_date) - A.widx(b.start_date) + 1 };
      const cur = cells[ri][ci];
      if (!cur) cells[ri][ci] = { phase: b.phase, text, depth: deep, count: 1, items: [item] };
      else {
        cur.text += ' / ' + text; cur.count++;
        if (deep > cur.depth) cur.depth = deep;
        cur.items.push(item);
      }
    }
  });

  // Deadline markers belong to projects.
  let markers = [];
  if (byProject) {
    book.projects.forEach(p => {
      if (!p.deadline || idx[p.project_title] === undefined) return;
      const ci = col[A.widx(p.deadline)];
      if (ci !== undefined) markers.push({ row: idx[p.project_title], col: ci });
    });
  }

  // Clipping the columns is half the job: a project with no work in the chosen
  // quarters still rendered as an empty row. Dropped only in PROJECT mode — in
  // Engineers mode an empty row is information ("free all quarter").
  if ((from || to) && byProject) {
    const keep = [];
    cells.forEach((row, ri) => { if (row.some(c => c)) keep.push(ri); });
    const remap = {}; keep.forEach((ri, i) => { remap[ri] = i; });
    labels = keep.map(ri => labels[ri]);
    cells = keep.map(ri => cells[ri]);
    markers = markers.filter(m => remap[m.row] !== undefined)
      .map(m => ({ row: remap[m.row], col: m.col }));
  }

  // Projects mode draws each booking as one bar in its own lane (Tara, 2026-10-28): the
  // week-by-week cells split a week two or three ways and crushed the names. So each booking
  // is also sent whole, clipped to the visible weeks, with the deepest week it hits.
  let bars = [];
  if (byProject) {
    const rowOf = {}; labels.forEach((n, i) => { rowOf[n] = i; });
    rows.forEach(b => {
      const ri = rowOf[b.project];
      if (ri === undefined) return;
      let c0 = null, c1 = null, deep = 1;
      const deepCols = [];
      for (let w = A.widx(b.start_date); w <= A.widx(b.end_date); w++) {
        const ci = col[w];
        if (ci === undefined) continue;
        if (c0 === null) c0 = ci;
        c1 = ci;
        const d = per[b.engineer + '|' + w] || 1;
        if (d > deep) deep = d;
        if (d > 2) deepCols.push(ci);
      }
      if (c0 === null) return;
      bars.push({ row: ri, c0, c1, phase: b.phase, engineer: b.engineer,
                  hand: /moved by hand/i.test(b.note || ''), deep, deep3: deepCols,
                  start: b.start_date, end: b.end_date });
    });
  }

  return { empty: false, mode: byProject ? 'project' : 'engineer',
           weeks, labels, cells, markers, bars, quarters, range: { from, to } };
}

function analysis(book, opts) {
  const rows = live(book);
  const from = (opts && opts.from) || todayLocal();
  // Projects are passed so the pipeline can name the client. Without them every
  // project lands under "(unknown)", which is what the first version of this did.
  const cap = A.computeCapacity(rows, book.engineers, book.projects, from);
  const st = A.stats(rows, book.engineers, from);

  // Everything starts at THIS WEEK. Past weeks cannot be acted on — you cannot hire
  // retroactively — and including them makes the series grow without limit as history
  // accumulates.
  const weeks = cap.weeks.filter(w => w.week_start >= from);
  const ahead = weeks.length ? weeks : cap.weeks;

  // Overlaps from THIS WEEK on. The same reasoning as the series above: a week that has
  // gone cannot be reassigned, so listing it as a problem is noise. They are counted
  // separately (`earlier`) so the page can say they exist.
  const thisWeek = A.weekStart(A.widx(from));
  const allOverlaps = A.actualOverlaps_(rows);
  const overlaps = allOverlaps.filter(o => o.start >= thisWeek);
  const earlierOverlaps = allOverlaps.filter(o => o.start < thisWeek);
  const weeksOf = list => {
    const seen = {};
    list.forEach(o => { seen[o.engineer + '|' + o.start] = 1; });
    return Object.keys(seen).length;
  };
  const deep = overlaps.filter(o => (o.depth || 2) > 2);
  const pair = overlaps.filter(o => (o.depth || 2) <= 2);

  // One row per overloaded engineer-week, naming what actually collides. A list of
  // booking rows says "4" where a person sees one problem.
  const byWeek = {};
  overlaps.forEach(o => {
    const k = o.engineer + '|' + o.start;
    (byWeek[k] = byWeek[k] || { engineer: o.engineer, start: o.start, work: [], depth: o.depth })
      .work.push(`${o.project} (${o.phase})`);
  });
  // depth is the JOB count from actualOverlaps_, not the number of rows listed: a dub
  // and its own edit are two rows but one job.
  const collisions = Object.values(byWeek)
    .sort((a, b) => a.start.localeCompare(b.start) || a.engineer.localeCompare(b.engineer));

  // Who is booked in each of the next GRID_WEEKS weeks, for the free-capacity grid and the
  // "can we take it?" answer. Counted in JOBS (a project's dub beside its own edit is one),
  // and only as far ahead as work has actually been booked: beyond that everyone is simply free
  // because nothing has been entered yet, which says nothing about capacity.
  const GRID_WEEKS = 16, startW = A.widx(from);
  const jobsAll = A.jobsByEngineerWeek(rows);
  const grid = {
    weeks: Array.from({ length: GRID_WEEKS }, (_, i) => A.weekStart(startW + i)),
    engineers: book.engineers.filter(e => e && e.name).map(e => ({
      name: e.name,
      reserve: /^yes$/i.test(String(e.overflow_only || '')),
      recedit: (cap.pools.recedit || []).includes(e.name),
      adv_mix: (cap.pools.adv_mix || []).includes(e.name),
      cells: Array.from({ length: GRID_WEEKS }, (_, i) => {
        const at = jobsAll[e.name + '|' + (startW + i)];
        return at ? { work: at.rows.map(b => `${b.project} (${b.phase})`), depth: A.depthOf(at), projects: A.projectsOf(at) }
          : { work: [], depth: 0, projects: 0 };
      }),
    })),
  };

  return {
    today: from,
    limit: A.PROJECT_LIMIT,
    grid,
    horizon: cap.horizon,
    pools: cap.pools,
    weeks: ahead,
    score: A.scorePlan(rows, book.engineers),
    by_quarter: st.by_quarter,
    quarters: [...new Set(cap.weeks.map(w => w.quarter))].sort(),
    per_engineer: cap.weeks_per_engineer,
    pipeline: cap.pipeline,
    overlaps: {
      deep, pair,
      deep_weeks: weeksOf(deep), pair_weeks: weeksOf(pair),
      earlier_weeks: weeksOf(earlierOverlaps),
      collisions,
      by_engineer: cap.bottleneck.forced_by_engineer,
    },
  };
}

// ---------------------------------------------------------------- the report
// What was delivered in a month, and by whom.
//
// Keyed on the COMPLETED date, not the deadline: a project can be delivered early or
// late, and the report is about the month the work was signed off in, not the month it
// was due. A project with no completed date has not been marked done and does not
// appear at all — the report never guesses.
function report(book, opts) {
  const month = (opts && opts.month) || todayLocal().slice(0, 7);
  const rows = live(book);

  // Every month that has something in it, so the picker only offers real answers.
  const months = [...new Set(book.projects
    .filter(p => p.status === 'Complete' && p.completed)
    .map(p => String(p.completed).slice(0, 7)))].sort().reverse();

  const done = book.projects.filter(p =>
    p.status === 'Complete' && String(p.completed || '').slice(0, 7) === month);

  const weeksOf = b => A.widx(b.end_date) - A.widx(b.start_date) + 1;
  const projects = done.map(p => {
    const mine = rows.filter(b => b.project === p.project_title);
    const who = phase => [...new Set(mine.filter(b => b.phase === phase)
      .map(b => b.engineer))].sort();
    const weeks = mine.reduce((n, b) => n + weeksOf(b), 0);
    return {
      title: p.project_title, client: p.client, deadline: p.deadline,
      completed: p.completed,
      // Delivered against the deadline, which is the number a producer actually wants.
      days_early: p.deadline
        ? Math.round((Date.parse(p.deadline + 'T00:00:00Z') -
                      Date.parse(p.completed + 'T00:00:00Z')) / 86400000) : null,
      phases: `${p.dub_weeks}/${p.edit_weeks}/${p.mix_weeks}`,
      dates: phaseDates(p, rows),
      dub: who('Dub'), edit: who('Edit'), mix: who('Mix'),
      weeks,
      music: /^yes$/i.test(String(p.music_songs || '')),
      special: /^yes$/i.test(String(p.special_project || '')),
      atmos: /^yes$/i.test(String(p.atmos_required || '')),
    };
  }).sort((a, b) => String(a.completed).localeCompare(String(b.completed)) ||
                    a.title.localeCompare(b.title));

  const tally = (key) => {
    const m = {};
    projects.forEach(p => {
      const names = Array.isArray(p[key]) ? p[key] : [p[key]];
      names.filter(Boolean).forEach(n => {
        m[n] = m[n] || { name: n, projects: 0, weeks: 0 };
        m[n].projects++;
      });
    });
    return Object.values(m).sort((a, b) => b.projects - a.projects || a.name.localeCompare(b.name));
  };

  // Engineer weeks are counted from the BOOKINGS, so a person who did two phases on
  // one project is credited for both — the tally above only counts projects touched.
  const byEngineer = {};
  done.forEach(p => {
    rows.filter(b => b.project === p.project_title).forEach(b => {
      const e = byEngineer[b.engineer] = byEngineer[b.engineer] ||
        { name: b.engineer, weeks: 0, projects: new Set(), phases: {} };
      e.weeks += weeksOf(b);
      e.projects.add(b.project);
      e.phases[b.phase] = (e.phases[b.phase] || 0) + weeksOf(b);
    });
  });

  const byClient = {};
  projects.forEach(p => {
    const c = byClient[p.client] = byClient[p.client] || { name: p.client, projects: 0, weeks: 0 };
    c.projects++; c.weeks += p.weeks;
  });

  // Work done in every month, for the month-by-month table: what was signed off in it, the
  // booked weeks behind that, how many were late, and each engineer's weeks.
  const monthly = months.slice().reverse().map(m => {
    const ps = book.projects.filter(p => p.status === 'Complete' && String(p.completed || '').slice(0, 7) === m);
    const eng = {};
    let weeks = 0, late = 0;
    ps.forEach(p => {
      if (p.deadline && Date.parse(p.completed + 'T00:00:00Z') > Date.parse(p.deadline + 'T00:00:00Z')) late++;
      rows.filter(b => b.project === p.project_title).forEach(b => {
        weeks += weeksOf(b);
        eng[b.engineer] = (eng[b.engineer] || 0) + weeksOf(b);
      });
    });
    return { month: m, projects: ps.length, weeks, late,
      engineers: Object.keys(eng).map(n => ({ name: n, weeks: eng[n] }))
        .sort((a, b) => b.weeks - a.weeks || a.name.localeCompare(b.name)) };
  });

  // WORK DONE per month: a separate stat from completed work. Every booked week is counted in
  // the month it actually fell in (the month its Monday is in), whether or not the project is
  // finished, and only weeks that have started count: a future booking is not work done yet.
  const todayW = A.widx(todayLocal());
  const wm = {};
  rows.forEach(b => {
    for (let w = A.widx(b.start_date); w <= A.widx(b.end_date) && w <= todayW; w++) {
      const m = A.weekStart(w).slice(0, 7);
      const e = wm[m] = wm[m] || { month: m, weeks: 0, projects: new Set(), eng: {} };
      e.weeks++; e.projects.add(b.project);
      e.eng[b.engineer] = (e.eng[b.engineer] || 0) + 1;
    }
  });
  const worked = Object.values(wm).sort((a, b) => a.month.localeCompare(b.month)).map(e => ({
    month: e.month, weeks: e.weeks, projects: e.projects.size,
    engineers: Object.keys(e.eng).map(n => ({ name: n, weeks: e.eng[n] }))
      .sort((a, b) => b.weeks - a.weeks || a.name.localeCompare(b.name)) }));

  return {
    month, months, monthly, worked,
    projects,
    totals: {
      projects: projects.length,
      weeks: projects.reduce((n, p) => n + p.weeks, 0),
      on_or_before: projects.filter(p => p.days_early !== null && p.days_early >= 0).length,
      late: projects.filter(p => p.days_early !== null && p.days_early < 0).length,
    },
    by_client: Object.values(byClient).sort((a, b) => b.weeks - a.weeks),
    by_engineer: Object.values(byEngineer)
      .map(e => ({ ...e, projects: e.projects.size }))
      .sort((a, b) => b.weeks - a.weeks || a.name.localeCompare(b.name)),
  };
}

// The Schedule's Overview (Tara, 2026-12-15), laid out like the Loc Prod Tracker's 2027
// OVERVIEW: leave and holidays on top, then each project as two rows, its work (who, week by
// week, by phase, with the dub director) and its milestones. Read-only: it reports what the
// book holds and changes nothing.
//
// Weeks run from `opts.from` (default: four weeks before this one) to the last week anything
// in range happens. Cancelled projects are left out; a completed one appears while it still
// has something in range (its billing and collection often come after delivery).
function overview(book, opts) {
  const today = (opts && opts.today) || todayLocal();
  const first = A.widx(opts && opts.from ? opts.from : A.weekStart(A.widx(today) - 4));
  const rows = live(book);
  const pick = p => p.status !== 'Cancelled';
  const projects = book.projects.filter(p => p.project_title && pick(p));
  const titles = new Set(projects.map(p => p.project_title));

  let last = first;
  const touch = w => { if (w > last) last = w; };
  rows.forEach(b => { if (titles.has(b.project) && A.widx(b.end_date) >= first) touch(A.widx(b.end_date)); });
  projects.forEach(p => (p.milestones || []).forEach(m => { if (A.widx(m.date) >= first) touch(A.widx(m.date)); }));
  (book.timeoff || []).forEach(t => { if (A.widx(t.to) >= first) touch(A.widx(t.to)); });
  last = Math.min(last, first + 156);                     // three years is enough for anyone
  const weeks = [];
  for (let w = first; w <= last; w++) weeks.push({ start: A.weekStart(w), end: A.weekEnd(w) });
  const col = w => (w >= first && w <= last ? w - first : -1);

  const out = projects.map(p => {
    const work = {}, ms = {};
    rows.filter(b => b.project === p.project_title).forEach(b => {
      for (let w = A.widx(b.start_date); w <= A.widx(b.end_date); w++) {
        const c = col(w); if (c < 0) continue;
        const cell = work[c] = work[c] || {};
        (cell[b.phase] = cell[b.phase] || new Set()).add(b.engineer);
      }
    });
    (p.milestones || []).forEach(m => { const c = col(A.widx(m.date)); if (c >= 0) (ms[c] = ms[c] || []).push(m); });
    const cells = {};
    Object.keys(work).forEach(c => {
      cells[c] = ['Dub', 'Edit', 'Mix'].filter(ph => work[c][ph]).map(ph => ({ ph, who: [...work[c][ph]] }));
    });
    return { title: p.project_title, client: p.client || '', series: p.series || '', status: p.status || '',
      prod_status: p.prod_status || '', director: p.director || '', deadline: p.deadline || '',
      urgent: (p.milestones || []).some(m => m.type === 'Urgent' && A.widx(m.date) >= A.widx(today)),
      work: cells, milestones: ms,
      first: Math.min(...[].concat(Object.keys(cells).map(Number), Object.keys(ms).map(Number), [9999])) };
  }).filter(r => r.first !== 9999);
  // Batches of one show sit together, as the tracker keeps them on one row: grouped by series
  // (the earliest member first), then by when their work starts, then by deadline.
  const groupStart = {};
  out.forEach(r => { const k = r.series || r.title; groupStart[k] = Math.min(groupStart[k] ?? 9999, r.first); });
  out.sort((a, b) => groupStart[a.series || a.title] - groupStart[b.series || b.title] ||
    String(a.series || a.title).localeCompare(String(b.series || b.title)) ||
    a.first - b.first || String(a.deadline).localeCompare(String(b.deadline)) || a.title.localeCompare(b.title));

  const leave = {}, holidays = {};
  (book.timeoff || []).forEach(t => {
    for (let w = A.widx(t.from); w <= A.widx(t.to); w++) {
      const c = col(w); if (c < 0) continue;
      const into = t.type === 'Holiday' ? holidays : leave;
      (into[c] = into[c] || []).push({ who: t.who, from: t.from, to: t.to, note: t.note || '' });
    }
  });
  return { today_week: A.weekStart(A.widx(today)), weeks, projects: out, leave, holidays, timeoff: book.timeoff || [] };
}

module.exports = { bootstrap, schedule, analysis, report, overview, depths, projectDepth,
                   orphans, todayLocal, engine: A };

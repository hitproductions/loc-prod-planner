// The real spreadsheet as a data source.
//
// Columns are mapped BY HEADER NAME, never by position. The Apps Script app addresses
// them through P_COL constants and that is fine there, because it owns the layout —
// here we are a guest in someone else's sheet, and a column inserted by hand would
// silently re-point every field after it. Header mapping also means this works on a
// sheet that predates the Atmos and Recordist-pick-2 columns.
//
// Dates come back as SERIAL NUMBERS and are converted here, so the sheet's display
// format cannot change what the engine sees. Reading them as formatted strings made
// the Apps Script version's date handling depend on a cell's number format.
const { createAuth } = require('./google-auth.js');

// The three tabs the book is read from. The log tab is deliberately NOT in here: it
// is created on first write, so requiring it made read() ask Google for a range that
// does not exist yet and the whole read failed with "Unable to parse range".
const TABS = { projects: 'Projects', bookings: 'Bookings', engineers: 'Engineers' };
const EVENTS_TAB = 'History';
// Who may use the planner (Tara, 2026-10-30). Optional: no tab, no lock.
const ACCESS_TAB = 'Access';
// Leave and holidays, shown on the Overview Calendar (Tara, 2026-12-15). Optional: no tab,
// nothing shown. The whole tab is rewritten on each change; it is a short list.
const TIMEOFF_TAB = 'Time off';
const TIMEOFF_HEADERS = ['type', 'who', 'from', 'to', 'note'];
const D = require('../details.js');
const { readAccess } = require('../access.js');
// `revert` carries what a rollback needs to put a PROJECT ROW back — the row numbers
// alone cannot express "and it was not cancelled before this". Added 2026-08-31 after
// rolling back a cancel revived its bookings and left the project marked Cancelled,
// which is the exact state cancelling exists to prevent.
const EVENT_HEADERS = ['at', 'action', 'summary', 'superseded', 'appended', 'revert', 'by'];
// Columns this app writes that an older sheet may not have. Created on demand.
const MANAGED_COLUMNS = ['Status', 'Completed',
  // Per-phase dates (2026-10-15). Created on the first save, like the two above.
  'Dub start', 'Dub end', 'Edit start', 'Edit end', 'Mix start', 'Mix end',
  // The show a project belongs to (2026-10-27).
  'Series',
  // The Overview Calendar, Creative Leads and Weekly Due Dates pages; never scheduled (2026-12-22).
  'Director', 'Production status', 'Category', 'Pre-production start', 'Pre-production end', 'Episodes',
  'Dub linguist', 'Sub linguist', 'Vocal director', 'Lyricist', 'Deliverables',
  // More than one submission date, and when each script is due (2026-12-23).
  'Submissions', 'Script due dates',
  // Everything else setup creates on a new sheet (reviewed 2026-12-28). A sheet that
  // predates one of these had its value dropped silently on save — a Lock, an Atmos flag,
  // a second recordist pick — because the write is mapped by header name and a missing
  // header simply skipped the value. appsscript/20_Config.gs P_HEADERS is the list; the
  // test that keeps this inside it still holds.
  'Project', 'Client', 'Deadline', 'Phases D/E/M', 'Mix level', 'Music', 'Special', 'Atmos',
  'Recordist pick', 'Recordist pick 2', 'Editor pick', 'Mixer pick',
  'Dub wks', 'Edit wks', 'Mix wks', 'Recordist', 'Editor', 'Mixer', 'Warnings', 'Notes',
  'Plotted', 'Locked'];
// Row 1 of Projects is a banner, not headers. The other two start at row 1.
const HEADER_ROW = { Projects: 2, Bookings: 1, Engineers: 1 };

const EPOCH = Date.UTC(1899, 11, 30);
function isoFrom(v) {
  if (v === '' || v == null) return '';
  if (typeof v === 'number') return new Date(EPOCH + v * 86400000).toISOString().slice(0, 10);
  const s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(s);
  if (isNaN(d.getTime())) return s;
  // Local calendar day, not UTC: a text date like "10/26/2026" parses as local midnight,
  // and toISOString() on that is the PREVIOUS day anywhere east of UTC -- Manila, now that
  // the server runs on Manila time. A Monday start then snapped to the week before.
  const pad = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
}

const norm = h => String(h == null ? '' : h).trim().toLowerCase();
const colName = n => {
  let out = '';
  for (n += 1; n > 0; n = Math.floor((n - 1) / 26)) out = String.fromCharCode(65 + (n - 1) % 26) + out;
  return out;
};

// Returns a getter: pick(row, 'Deadline') — and null for a header that is not there,
// so a caller can decide whether absence is fatal or just an older sheet.
function mapper(headers) {
  const at = {};
  headers.forEach((h, i) => { if (norm(h)) at[norm(h)] = i; });
  const get = (row, name) => {
    const i = at[norm(name)];
    return i === undefined ? undefined : row[i];
  };
  get.has = name => at[norm(name)] !== undefined;
  // Tolerates either name, for a sheet migrated at a different time from the code.
  get.either = (row, ...names) => {
    for (const n of names) if (get.has(n)) return get(row, n);
    return undefined;
  };
  get.eitherHas = (...names) => names.some(n => get.has(n));
  return get;
}

// Which Projects columns a change writes, by header name.
//
// Pulled out of the writer so it can be tested: the two rules here are the ones that
// can quietly corrupt a row. A LOCK writes exactly one cell -- writing the usual map
// would rewrite every column from a book that may be a TTL old. An ordinary save
// writes everything EXCEPT Locked, because that is a human decision this code has no
// business round-tripping, and a save based on a stale read would overwrite a lock
// somebody set in the spreadsheet meanwhile.
// Field name -> Projects column header, for the changes that write only part of a row.
const FIELD_COLUMN = { locked: 'locked', status: 'status', completed: 'completed', series: 'series',
  director: 'director', prod_status: 'production status', category: 'category',
  pre_from: 'pre-production start', pre_to: 'pre-production end', episodes: 'episodes',
  dub_linguist: 'dub linguist', sub_linguist: 'sub linguist', vocal_director: 'vocal director', lyricist: 'lyricist',
  deliverables: 'deliverables', submissions: 'submissions', scripts: 'script due dates',
  // What the Overview Calendar writes: the project itself, without the engine's own columns,
  // because adding or moving a project there does not plot it (2026-12-22).
  project_title: 'project', client: 'client', deadline: 'deadline', phases: 'phases d/e/m',
  dub_weeks: 'dub wks', edit_weeks: 'edit wks', mix_weeks: 'mix wks',
  dub_from: 'dub start', dub_to: 'dub end', edit_from: 'edit start', edit_to: 'edit end', mix_from: 'mix start', mix_to: 'mix end',
  mix_level_required: 'mix level', music_songs: 'music', special_project: 'special', atmos_required: 'atmos',
  recordist_override: 'recordist pick', recordist_override_2: 'recordist pick 2', editor_override: 'editor pick',
  mixer_override: 'mixer pick' };
const phasesCell = p => `${p.dub_weeks || 0}/${p.edit_weeks || 0}/${p.mix_weeks || 0}`;

function projectCells(change) {
  const p = change.project;
  const o = change.outputs || {};
  // A change may name exactly which fields it is allowed to write. Everything that
  // touches part of a row uses this -- a lock, a status, and a rollback restoring
  // either -- so the row is never rewritten wholesale from a book that may be a TTL
  // old. Was a single `change.lock` flag; a rollback needs the same mechanism for
  // status, so it is a list now.
  if (change.fields && change.fields.length) {
    const out = {};
    change.fields.forEach(f => {
      const col = FIELD_COLUMN[f];
      if (col) out[col] = f === 'phases' ? phasesCell(p) : D.FIELDS.includes(f) ? D.toCell(f, p[f]) : p[f];
    });
    return out;
  }
  return {
    'project': p.project_title, 'client': p.client, 'deadline': p.deadline,
    'phases d/e/m': phasesCell(p),
    'mix level': p.mix_level_required,
    'music': p.music_songs, 'special': p.special_project, 'atmos': p.atmos_required,
    'recordist pick': p.recordist_override, 'recordist pick 2': p.recordist_override_2,
    'editor pick': p.editor_override, 'mixer pick': p.mixer_override,
    'dub wks': p.dub_weeks, 'edit wks': p.edit_weeks, 'mix wks': p.mix_weeks,
    'recordist': o.recordist, 'editor': o.editor, 'mixer': o.mixer,
    'warnings': o.warnings, 'notes': o.notes,
    'status': p.status, 'completed': p.completed,
    'series': p.series || '',
    // Only what the change carries: undefined is skipped, so a save that knows nothing of
    // these pages cannot blank them.
    ...D.FIELDS.reduce((o, f) => { if (p[f] !== undefined) o[FIELD_COLUMN[f]] = D.toCell(f, p[f]); return o; }, {}),
    'dub start': p.dub_from || '', 'dub end': p.dub_to || '',
    'edit start': p.edit_from || '', 'edit end': p.edit_to || '',
    'mix start': p.mix_from || '', 'mix end': p.mix_to || '',
    'plotted': new Date(Date.now() - new Date().getTimezoneOffset() * 60000)
      .toISOString().slice(0, 10),
  };
}

function createSheetsSource(opts) {
  const o = opts || {};
  const sheetId = o.sheetId || process.env.PLANNER_SHEET_ID;
  if (!sheetId) throw new Error('Set PLANNER_SHEET_ID to the id in the spreadsheet URL.');
  const auth = createAuth(o.keyPath);
  const id = encodeURIComponent(sheetId);

  // Where each booking actually lives, so a supersede writes to the right cell.
  let bookingsMeta = null;
  let projectsMeta = null;

  async function read() {
    // A:AZ, not A:Z. The six phase-date columns (2026-10-15) take the Projects tab to
    // 30 columns, and A:Z silently cut off the last four: their headers read as
    // missing, so every save re-added them, and the dates written there never came back.
    const ranges = Object.values(TABS).map(t => `ranges=${encodeURIComponent(t + '!A:AZ')}`).join('&');
    const res = await auth.api(`spreadsheets/${id}/values:batchGet?${ranges}` +
      '&valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER');

    const byTab = {};
    (res.valueRanges || []).forEach(vr => {
      const tab = String(vr.range || '').split('!')[0].replace(/^'|'$/g, '');
      byTab[tab] = vr.values || [];
    });

    for (const t of Object.values(TABS)) {
      if (!byTab[t]) throw new Error(`The spreadsheet has no "${t}" tab.`);
    }

    // ---- Engineers
    const eRows = byTab[TABS.engineers];
    const e = mapper(eRows[HEADER_ROW.Engineers - 1] || []);
    if (!e.has('name')) throw new Error('The Engineers tab has no "name" column.');
    const engineers = eRows.slice(HEADER_ROW.Engineers)
      .filter(r => String(r[0] || '').trim())
      .map(r => ({
        name: String(e(r, 'name')).trim(),
        can_record: e(r, 'can_record'), can_edit: e(r, 'can_edit'), can_mix: e(r, 'can_mix'),
        mix_level: e(r, 'mix_level'),
        music_specialist: e(r, 'music_specialist'),
        overflow_only: e(r, 'overflow_only'),
        // renamed 2026-08-30; a sheet set up before that still says specials_only
        does_specials: e.either(r, 'does_specials', 'specials_only'),
        atmos: e(r, 'atmos'),          // undefined on a sheet without the column = No
        // Their Google sign-in. An engineer who signs in gets the read-only view; anyone else
        // at Hit gets the full planner (Tara, 2026-10-29). Optional column, typed by hand.
        email: String(e(r, 'email') || '').trim().toLowerCase(),
      }));
    if (!engineers.length) throw new Error('The Engineers tab is empty.');

    // ---- Projects
    const pRows = byTab[TABS.projects];
    const p = mapper(pRows[HEADER_ROW.Projects - 1] || []);
    if (!p.has('Project')) {
      throw new Error('The Projects tab has no "Project" column in row 2. Row 1 is the ' +
        'banner; the headers belong on row 2.');
    }
    // The sheet row is taken BEFORE blank rows are dropped. Counting after the filter put
    // every project below a blank row one row too high, so a save overwrote its neighbour
    // (Bookings already did this the right way round). (Reviewed 2027-01-02.)
    const projects = pRows.slice(HEADER_ROW.Projects)
      .map((r, i) => [r, HEADER_ROW.Projects + 1 + i])
      .filter(([r]) => String(r[0] || '').trim())
      .map(([r, sheetRow]) => {
        const phases = String(p(r, 'Phases D/E/M') || '').split('/');
        return {
          project_title: String(p(r, 'Project')).trim(),
          client: String(p(r, 'Client') || '').trim(),
          deadline: isoFrom(p(r, 'Deadline')),
          dub_weeks: Number(phases[0] || p(r, 'Dub wks') || 0),
          edit_weeks: Number(phases[1] || p(r, 'Edit wks') || 0),
          mix_weeks: Number(phases[2] || p(r, 'Mix wks') || 0),
          mix_level_required: String(p(r, 'Mix level') || 'Advanced').trim(),
          music_songs: p(r, 'Music'),
          special_project: p(r, 'Special'),
          atmos_required: p(r, 'Atmos'),
          recordist_override: p(r, 'Recordist pick') || 'Auto',
          recordist_override_2: p(r, 'Recordist pick 2') || 'Auto',
          editor_override: p(r, 'Editor pick') || 'Auto',
          mixer_override: p(r, 'Mixer pick') || 'Auto',
          notes: String(p(r, 'Notes') || '').trim(),
          // The show this belongs to. Blank on an older row, which simply has no series.
          series: String(p(r, 'Series') || '').trim().replace(/\s+/g, ' '),
          // The Overview Calendar, Creative Leads and Weekly Due Dates pages; never scheduled.
          director: String(p(r, 'Director') || '').trim(),
          prod_status: String(p(r, 'Production status') || '').trim(),
          category: String(p(r, 'Category') || '').trim(),
          pre_from: isoFrom(p(r, 'Pre-production start')), pre_to: isoFrom(p(r, 'Pre-production end')),
          episodes: Number(p(r, 'Episodes')) || '',
          dub_linguist: D.parseLinguists(p(r, 'Dub linguist')), sub_linguist: D.parseLinguists(p(r, 'Sub linguist')),
          vocal_director: String(p(r, 'Vocal director') || '').trim(), lyricist: String(p(r, 'Lyricist') || '').trim(),
          deliverables: D.parseDeliverables(p(r, 'Deliverables')),
          submissions: D.parseSubmissions(p(r, 'Submissions')), scripts: D.parseScripts(p(r, 'Script due dates')),
          // Per-phase dates. Blank on an older row, which then plots backward from its
          // deadline as it always did.
          dub_from: isoFrom(p(r, 'Dub start')), dub_to: isoFrom(p(r, 'Dub end')),
          edit_from: isoFrom(p(r, 'Edit start')), edit_to: isoFrom(p(r, 'Edit end')),
          mix_from: isoFrom(p(r, 'Mix start')), mix_to: isoFrom(p(r, 'Mix end')),
          // Complete is a LABEL, not a supersede. The bookings stay live, because the
          // work genuinely happened and still occupies those weeks — what changes is
          // that the project stops asking for attention and stops being re-planned.
          status: String(p(r, 'Status') || '').trim(),
          completed: isoFrom(p(r, 'Completed')),
          locked: /^(yes|true)$/i.test(String(p(r, 'Locked') || '').trim()) || p(r, 'Locked') === true,
          _row: sheetRow,
        };
      });

    // ---- Bookings
    const bRows = byTab[TABS.bookings];
    const bHead = bRows[HEADER_ROW.Bookings - 1] || [];
    const b = mapper(bHead);
    ['project', 'phase', 'engineer', 'start_date', 'end_date', 'status'].forEach(c => {
      if (!b.has(c)) throw new Error(`The Bookings tab has no "${c}" column.`);
    });
    const statusCol = bHead.findIndex(h => norm(h) === 'status');
    const bookings = bRows.slice(HEADER_ROW.Bookings)
      .map((r, i) => ({
        project: String(b(r, 'project') || '').trim(),
        phase: String(b(r, 'phase') || '').trim(),
        engineer: String(b(r, 'engineer') || '').trim(),
        start_date: isoFrom(b(r, 'start_date')),
        end_date: isoFrom(b(r, 'end_date')),
        source: String(b(r, 'source') || '').trim(),
        note: String(b(r, 'note') || '').trim(),
        status: String(b(r, 'status') || '').trim(),
        row_number: HEADER_ROW.Bookings + 1 + i,
      }))
      .filter(x => x.project && x.start_date && x.end_date);

    bookingsMeta = { header: bHead, statusCol, width: Math.max(bHead.length, 8) };
    projectsMeta = {
      header: pRows[HEADER_ROW.Projects - 1] || [],
      rowOf: projects.reduce((m, p) => { m[p.project_title] = p._row; return m; }, {}),
      // After the last row Google returned (it trims trailing empty rows), never over one.
      // A blank row in the middle is left blank rather than reused: it may be deliberate.
      nextRow: Math.max(pRows.length + 1, HEADER_ROW.Projects + 1),
    };

    // ---- Access (optional). With the tab, only its emails get the planner and engineers get
    // the read-only view; anyone else signed in is refused. Without it nothing is locked. Read
    // on its own, because a batch read fails whole when one of its tabs does not exist.
    // Its rows, and the column for each page, are explained in access.js.
    let access = null, viewers = [], pages = {};
    try {
      const r = await auth.api(`spreadsheets/${id}/values/` + encodeURIComponent(`${ACCESS_TAB}!A:Z`));
      const vals = r.values || [];
      const a = mapper(vals[0] || []);
      ({ access, viewers, pages } = readAccess(vals.slice(1), a));
      if (!access.length && !viewers.length && !Object.keys(pages).length)
        console.warn('The Access tab lists nobody (it needs an "email" column): only engineers can sign in.');
    } catch (e) {
      if (!(e && e.status === 400 && /unable to parse range/i.test(e.message))) throw e;
    }
    // ---- Time off (optional): leave and holidays for the Overview Calendar.
    let timeoff = [];
    try {
      const r = await auth.api(`spreadsheets/${id}/values/` + encodeURIComponent(`${TIMEOFF_TAB}!A:E`) +
        '?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER');
      const vals = r.values || [], t = mapper(vals[0] || []);
      timeoff = D.cleanTimeOff(vals.slice(1).map(row => ({ type: t(row, 'type'), who: t(row, 'who'),
        from: isoFrom(t(row, 'from')), to: isoFrom(t(row, 'to')), note: t(row, 'note') }))).list;
    } catch (e) {
      if (!(e && e.status === 400 && /unable to parse range/i.test(e.message))) throw e;
    }
    return { engineers, projects, bookings, access, viewers, pages, timeoff };
  }

  // Rewrites the Time off tab from a cleaned list, creating the tab the first time.
  async function writeTimeOff(list) {
    const meta = await auth.api(`spreadsheets/${id}?fields=sheets.properties.title`);
    if (!(meta.sheets || []).some(x => x.properties.title === TIMEOFF_TAB)) {
      await auth.api(`spreadsheets/${id}:batchUpdate`, { method: 'POST',
        body: JSON.stringify({ requests: [{ addSheet: { properties: { title: TIMEOFF_TAB } } }] }) });
    }
    const values = [TIMEOFF_HEADERS].concat(list.map(r => [r.type, r.who, r.from, r.to, r.note]));
    await auth.api(`spreadsheets/${id}/values/` + encodeURIComponent(`${TIMEOFF_TAB}!A1:E${values.length}`) +
      '?valueInputOption=RAW', { method: 'PUT', body: JSON.stringify({ values }) });
    await auth.api(`spreadsheets/${id}/values/` + encodeURIComponent(`${TIMEOFF_TAB}!A${values.length + 1}:E`) +
      ':clear', { method: 'POST', body: '{}' });
  }

  // Nothing is ever deleted. A row that stops being true has its status set to
  // "superseded" and stays in the tab as history — the property that has made every
  // mistake in the Apps Script version recoverable.
  async function write(change) {
    if (change.timeoff && !change.project && !(change.supersede || []).length && !(change.append || []).length) {
      await writeTimeOff(change.timeoff);
      return { superseded: 0, appended: 0, appended_rows: [], project: null };
    }
    if (!bookingsMeta) await read();
    const { statusCol, header, width } = bookingsMeta;
    if (statusCol < 0) throw new Error('The Bookings tab has no "status" column to mark.');
    const colLetter = n => {
      let out = '';
      for (n += 1; n > 0; n = Math.floor((n - 1) / 26)) out = String.fromCharCode(65 + (n - 1) % 26) + out;
      return out;
    };
    // Retiring and reviving are the same write with a different value, so they go in
    // one batch — a rollback that retired its new rows but failed to revive the old
    // ones would leave the schedule with a hole in it.
    const supersede = change.supersede || [];
    const revive = change.revive || [];
    if (supersede.length || revive.length) {
      await auth.api(`spreadsheets/${id}/values:batchUpdate`, {
        method: 'POST',
        body: JSON.stringify({
          valueInputOption: 'RAW',
          data: supersede.map(rowNumber => ({
            range: `${TABS.bookings}!${colLetter(statusCol)}${rowNumber}`,
            values: [['superseded']],
          })).concat(revive.map(rowNumber => ({
            range: `${TABS.bookings}!${colLetter(statusCol)}${rowNumber}`,
            values: [['']],
          }))),
        }),
      });
    }

    const appendedRows = [];
    let skipped = [];
    const append = change.append || [];
    if (append.length) {
      // Built against the header, so a tab with columns in a different order still
      // gets each value in the right place.
      const order = header.map(norm);
      const rows = append.map(r => {
        const src = { project: r.project, phase: r.phase, engineer: r.engineer,
                      start_date: r.start_date, end_date: r.end_date,
                      source: r.source || 'plot', note: r.note || '', status: '' };
        const out = new Array(width).fill('');
        order.forEach((h, i) => { if (h in src) out[i] = src[h]; });
        return out;
      });
      const res = await auth.api(`spreadsheets/${id}/values/${encodeURIComponent(TABS.bookings + '!A:A')}` +
        ':append?valueInputOption=RAW&insertDataOption=INSERT_ROWS', {
        method: 'POST',
        body: JSON.stringify({ values: rows }),
      });
      // Google reports where it put them; the log needs those row numbers to be able
      // to undo the write later.
      const m = /![A-Z]+(\d+):/.exec((res.updates && res.updates.updatedRange) || '');
      if (m) {
        const first = Number(m[1]);
        for (let i = 0; i < rows.length; i++) appendedRows.push(first + i);
      }
    }

    // The Projects row, not just the bookings. A project whose bookings exist but whose
    // row does not is an orphan: it renders on the schedule and cannot be selected to
    // cancel, because the schedule is built from bookings and the list from Projects.
    if (change.project) {
      const added = await ensureProjectColumns();
      if (added.length) console.log('Added missing Projects column(s): ' + added.join(', '));
      const p = change.project;
      const o = change.outputs || {};
      const was = String(change.original_title || '').trim() || p.project_title;
      const rowNumber = projectsMeta.rowOf[was] || projectsMeta.nextRow;
      const cell = projectCells(change);
      // ONE RANGE PER COLUMN, not one write of the whole row. Writing the row would
      // blank every column we have no value for — Locked above all, which is a user
      // decision this code knows nothing about. It also leaves a sheet without the
      // Atmos column untouched instead of writing past its last header.
      const data = [];
      const have = projectsMeta.header.map(norm);
      projectsMeta.header.forEach((h, i) => {
        const v = cell[norm(h)];
        if (v === undefined) return;
        data.push({ range: `${TABS.projects}!${colLetter(i)}${rowNumber}`, values: [[v]] });
      });
      // Loud, not silent. A value with nowhere to go means the sheet is missing a
      // column, and the caller should hear about it rather than discover it later.
      skipped = Object.keys(cell).filter(k => cell[k] !== undefined && !have.includes(k));
      if (data.length) {
        await auth.api(`spreadsheets/${id}/values:batchUpdate`, {
          method: 'POST',
          body: JSON.stringify({ valueInputOption: 'RAW', data }),
        });
      }
    }

    bookingsMeta = null;   // row numbers have moved
    projectsMeta = null;
    return { superseded: supersede.length, appended: append.length,
             appended_rows: appendedRows, skipped_columns: skipped,
             project: change.project ? change.project.project_title : null };
  }

  // Columns this app writes that a sheet may not have yet. Set up sheets creates them,
  // but a book built before they existed will not, and the write maps by header name —
  // so a missing column is silently skipped and the value never lands. That is the
  // worst kind of failure: the screen says saved and the next read says otherwise.
  // Appending to the header row moves nothing.
  const MANAGED = MANAGED_COLUMNS;
  async function ensureProjectColumns() {
    if (!projectsMeta) await read();
    const have = projectsMeta.header.map(norm);
    const missing = MANAGED.filter(h => !have.includes(norm(h)));
    if (!missing.length) return [];
    const at = projectsMeta.header.length;
    await widenProjectsTab(at + missing.length);
    await auth.api(`spreadsheets/${id}/values/` +
      encodeURIComponent(`${TABS.projects}!${colName(at)}${HEADER_ROW.Projects}`) +
      '?valueInputOption=RAW', {
      method: 'PUT', body: JSON.stringify({ values: [missing] }),
    });
    await formatProjectColumns(at, missing);
    // The header changed, so the cached map of it is wrong. Re-read straight away
    // rather than just invalidating: the caller writes on the very next line, and
    // clearing the map without refilling it left it reading rowOf off null.
    projectsMeta = null;
    bookingsMeta = null;
    await read();
    return missing;
  }

  // A tab has a fixed number of columns, and Google refuses any write past the last one
  // ("Range (Projects!AE2) exceeds grid limits ... max columns: 30"). The six phase-date
  // columns took the Projects tab to exactly 30, so the Series column, the 31st, could
  // never be created and every save failed (Tara, 2026-10-27). Add the columns first.
  async function widenProjectsTab(needed) {
    const meta = await auth.api(`spreadsheets/${id}?fields=sheets.properties`);
    const sheet = (meta.sheets || []).find(x => x.properties.title === TABS.projects);
    if (!sheet) return;
    const have = (sheet.properties.gridProperties || {}).columnCount || 0;
    if (have >= needed) return;
    await auth.api(`spreadsheets/${id}:batchUpdate`, {
      method: 'POST',
      body: JSON.stringify({ requests: [{ appendDimension: {
        sheetId: sheet.properties.sheetId, dimension: 'COLUMNS', length: needed - have } }] }),
    });
  }

  // A column written as bare text sits outside everything the setup formatted — no
  // header band, no banding, no width — and reads as bolted on, because it is. These
  // match what setupProjectsTab does, so a created column is indistinguishable from
  // one that was always there.
  const BANNER_ROW = 1, DATA_ROW = HEADER_ROW.Projects;   // header row 2, data from 3
  const HEADER_BG = { red: 0x1F / 255, green: 0x2A / 255, blue: 0x37 / 255 };
  const WHITE = { red: 1, green: 1, blue: 1 };
  const OUTPUT_BG = { red: 0xF7 / 255, green: 0xF7 / 255, blue: 0xF5 / 255 };
  const P_ROWS = 300;

  async function formatProjectColumns(startIndex, names) {
    const count = names.length;
    const meta = await auth.api(`spreadsheets/${id}?fields=sheets.properties`);
    const sheet = (meta.sheets || []).find(x => x.properties.title === TABS.projects);
    if (!sheet) return;
    const sheetId = sheet.properties.sheetId;
    const span = { sheetId, startColumnIndex: startIndex, endColumnIndex: startIndex + count };

    await auth.api(`spreadsheets/${id}:batchUpdate`, {
      method: 'POST',
      body: JSON.stringify({ requests: [
        // the banner strip, so row 1 does not stop short of the new columns
        { repeatCell: {
          range: { ...span, startRowIndex: 0, endRowIndex: BANNER_ROW },
          cell: { userEnteredFormat: { backgroundColor: HEADER_BG } },
          fields: 'userEnteredFormat.backgroundColor' } },
        // the dark header band
        { repeatCell: {
          range: { ...span, startRowIndex: DATA_ROW - 1, endRowIndex: DATA_ROW },
          cell: { userEnteredFormat: {
            backgroundColor: HEADER_BG,
            textFormat: { foregroundColor: WHITE, bold: true, fontSize: 9 },
            wrapStrategy: 'WRAP', verticalAlignment: 'MIDDLE' } },
          fields: 'userEnteredFormat(backgroundColor,textFormat,wrapStrategy,verticalAlignment)' } },
        // Set by the app, not typed — so they read like the engine's own columns.
        { repeatCell: {
          range: { ...span, startRowIndex: DATA_ROW, endRowIndex: DATA_ROW + P_ROWS },
          cell: { userEnteredFormat: {
            backgroundColor: OUTPUT_BG, verticalAlignment: 'MIDDLE' } },
          fields: 'userEnteredFormat(backgroundColor,verticalAlignment)' } },
        { updateDimensionProperties: {
          range: { sheetId, dimension: 'COLUMNS',
                   startIndex, endIndex: startIndex + count },
          properties: { pixelSize: 96 }, fields: 'pixelSize' } },
      ].concat(
        // Every other choice column on this tab has a dropdown; a free-text Status
        // would accept "complete", "done", "COMPLETE" and mean none of them to the
        // code, which matches on the exact word.
        names.indexOf('Status') === -1 ? [] : [{ setDataValidation: {
          range: { sheetId, startColumnIndex: startIndex + names.indexOf('Status'),
                   endColumnIndex: startIndex + names.indexOf('Status') + 1,
                   startRowIndex: DATA_ROW, endRowIndex: DATA_ROW + P_ROWS },
          rule: { condition: { type: 'ONE_OF_LIST',
                    values: [{ userEnteredValue: 'Complete' },
                             { userEnteredValue: 'Cancelled' }] },
                  showCustomUi: true, strict: false } } }],
      ).concat(
        // Dates as dates, so sorting and the report do not depend on how they look.
        names.indexOf('Completed') === -1 ? [] : [{ repeatCell: {
          range: { sheetId, startColumnIndex: startIndex + names.indexOf('Completed'),
                   endColumnIndex: startIndex + names.indexOf('Completed') + 1,
                   startRowIndex: DATA_ROW, endRowIndex: DATA_ROW + P_ROWS },
          cell: { userEnteredFormat: { numberFormat: { type: 'DATE', pattern: 'yyyy-mm-dd' },
                                       horizontalAlignment: 'CENTER' } },
          fields: 'userEnteredFormat(numberFormat,horizontalAlignment)' } }],
      ) }),
    });
  }

  // The log lives in its own tab, created the first time something is written. Not
  // part of setup: a sheet that predates this must keep working, and an empty log is
  // the correct state for one.
  let eventsTabReady = false;
  async function ensureEventsTab() {
    if (eventsTabReady) return;
    const meta = await auth.api(`spreadsheets/${id}?fields=sheets.properties.title`);
    const has = (meta.sheets || []).some(x => x.properties.title === EVENTS_TAB);
    if (!has) {
      await auth.api(`spreadsheets/${id}:batchUpdate`, {
        method: 'POST',
        body: JSON.stringify({ requests: [{ addSheet: { properties: { title: EVENTS_TAB } } }] }),
      });
      await auth.api(`spreadsheets/${id}/values/` +
        encodeURIComponent(`${EVENTS_TAB}!A1`) + '?valueInputOption=RAW', {
        method: 'PUT', body: JSON.stringify({ values: [EVENT_HEADERS] }),
      });
    } else {
      // A tab created before a header existed keeps its old width, and readEvents maps
      // by header NAME — so the new column would read back blank for ever while
      // appendEvent cheerfully wrote values into it. Same silent-skip shape as the
      // Projects columns; healed the same way.
      const cur = await auth.api(`spreadsheets/${id}/values/` +
        encodeURIComponent(`${EVENTS_TAB}!A1:Z1`));
      const have = ((cur.values && cur.values[0]) || []).map(norm);
      const missing = EVENT_HEADERS.filter(h => !have.includes(norm(h)));
      if (missing.length) {
        await auth.api(`spreadsheets/${id}/values/` +
          encodeURIComponent(`${EVENTS_TAB}!${colName(have.length)}1`) +
          '?valueInputOption=RAW', {
          method: 'PUT', body: JSON.stringify({ values: [missing] }),
        });
        console.log('Added missing History column(s): ' + missing.join(', '));
      }
    }
    eventsTabReady = true;
  }

  async function readEvents() {
    // ONE round trip, not two. This used to ask for the spreadsheet's metadata purely
    // to find out whether the tab existed, then read it — 290ms of pure overhead on
    // every History load, measured. A missing tab is a 400 "Unable to parse range",
    // which is a perfectly good answer to the same question.
    //
    // Only that one error is swallowed. Anything else — no access, a bad id, Google
    // being down — still propagates, because an empty log and a broken connection must
    // not look the same.
    let res;
    try {
      res = await auth.api(`spreadsheets/${id}/values/` +
        encodeURIComponent(`${EVENTS_TAB}!A:Z`));
    } catch (e) {
      if (e && e.status === 400 && /unable to parse range/i.test(e.message)) return [];
      throw e;
    }
    const vals = res.values || [];
    const head = (vals[0] || []).map(norm);
    return vals.slice(1).filter(r => r.length).map((r, i) => {
      const o = { id: i + 1 };
      EVENT_HEADERS.forEach(h => { o[h] = String(r[head.indexOf(h)] || ''); });
      return o;
    });
  }

  async function appendEvent(e) {
    await ensureEventsTab();
    await auth.api(`spreadsheets/${id}/values/` + encodeURIComponent(`${EVENTS_TAB}!A:A`) +
      ':append?valueInputOption=RAW&insertDataOption=INSERT_ROWS', {
      method: 'POST',
      body: JSON.stringify({ values: [EVENT_HEADERS.map(h => e[h] == null ? '' : String(e[h]))] }),
    });
    return e;
  }

  // ensureEventsTab is exposed so the log's schema can be brought up to date without
  // writing a spurious entry to do it. appendEvent calls it anyway on the next real
  // change; this just lets that happen deliberately.
  return { read, write, readEvents, appendEvent, ensureEventsTab,
           email: auth.email, whoAmI: auth.whoAmI };
}

module.exports = { createSheetsSource, isoFrom, mapper, projectCells,
                   TABS, EVENTS_TAB, MANAGED_COLUMNS, TIMEOFF_TAB };

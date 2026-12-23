// Google refuses any write past a tab's last column. The live Projects tab was exactly 30
// wide after the six phase-date columns, so creating Series (the 31st, AE) failed every
// save: "Range (Projects!AE2) exceeds grid limits ... max columns: 30" (Tara, 2026-10-27).
// This runs the real Sheets source against a stand-in API that enforces that limit.
//
// Run: node test/sheets_grid.test.js
const Module = require('module');
let pass = 0, fail = 0;
const ok = (n, c, d) => { if (c) { pass++; console.log('  PASS  ' + n); }
  else { fail++; console.log('  FAIL  ' + n + (d ? '\n          ' + d : '')); } };
const colIndex = s => [...s].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
const HEADER = ['Project', 'Client', 'Deadline', 'Phases D/E/M', 'Mix level', 'Music/Songs',
  'Special', 'Atmos', 'Recordist pick', 'Recordist pick 2', 'Editor pick', 'Mixer pick',
  'Dub wks', 'Edit wks', 'Mix wks', 'Recordist', 'Editor', 'Mixer', 'Warnings', 'Notes',
  'Plotted', 'Locked', 'Status', 'Completed', 'Dub start', 'Dub end', 'Edit start',
  'Edit end', 'Mix start', 'Mix end'];

function fakeSheet(width) {
  const tabs = {
    Projects: { sheetId: 1, cols: width, grid: [['banner'], HEADER.slice(), ['Existing', 'Netflix', 46300]] },
    Bookings: { sheetId: 2, cols: 26, grid: [['project', 'phase', 'engineer', 'start_date', 'end_date', 'source', 'note', 'status']] },
    Engineers: { sheetId: 3, cols: 26, grid: [['name'], ['Kyle']] },
  };
  const calls = [];
  const byId = sid => Object.values(tabs).find(t => t.sheetId === sid);
  const limit = (t, end) => { if (end > t.cols) throw Object.assign(new Error('exceeds grid limits'), { status: 400 }); };
  async function api(path, init) {
    const method = (init && init.method) || 'GET', body = init && init.body ? JSON.parse(init.body) : null;
    calls.push({ method, path: decodeURIComponent(path), body });
    const u = new URL('https://x/' + path);
    if (u.pathname.endsWith('values:batchGet'))
      return { valueRanges: u.searchParams.getAll('ranges').map(r => ({ range: r, values: tabs[r.split('!')[0]].grid })) };
    if (u.pathname.endsWith('values:batchUpdate')) {
      body.data.forEach(d => { const [tab, a1] = d.range.split('!'); const m = /^([A-Z]+)(\d+)$/.exec(a1);
        limit(tabs[tab], colIndex(m[1]) + 1);
        (tabs[tab].grid[m[2] - 1] = tabs[tab].grid[m[2] - 1] || [])[colIndex(m[1])] = d.values[0][0]; });
      return {};
    }
    if (u.pathname.endsWith(':batchUpdate')) {
      for (const rq of body.requests) {
        if (rq.appendDimension) byId(rq.appendDimension.sheetId).cols += rq.appendDimension.length;
        const r = (rq.repeatCell || rq.setDataValidation || {}).range;
        if (r) limit(byId(r.sheetId), r.endColumnIndex);
        if (rq.updateDimensionProperties) { const d = rq.updateDimensionProperties.range; limit(byId(d.sheetId), d.endIndex); }
      }
      return {};
    }
    if (u.pathname.includes('/values/') && method === 'PUT') {
      const [tab, a1] = decodeURIComponent(u.pathname.split('/values/')[1]).split('!');
      const m = /^([A-Z]+)(\d+)$/.exec(a1), c0 = colIndex(m[1]), t = tabs[tab];
      body.values[0].forEach((v, i) => {
        if (c0 + i >= t.cols) throw Object.assign(new Error(`Range (${tab}!${a1}) exceeds grid limits. Max rows: 1001, max columns: ${t.cols}`), { status: 400 });
        t.grid[m[2] - 1][c0 + i] = v;
      });
      return {};
    }
    return { sheets: Object.entries(tabs).map(([title, t]) => ({ properties: { title, sheetId: t.sheetId,
      gridProperties: { columnCount: t.cols, rowCount: 1001 } } })) };
  }
  return { tabs, calls, api };
}

function sourceOn(sheet) {
  const real = Module._load;
  Module._load = function (req) {
    if (/google-auth\.js$/.test(req)) return { createAuth: () => ({ api: sheet.api, email: 't@x' }) };
    return real.apply(this, arguments);
  };
  try {
    delete require.cache[require.resolve('../webapp/sources/sheets.js')];
    return require('../webapp/sources/sheets.js').createSheetsSource({ sheetId: 'S' });
  } finally { Module._load = real; }
}

(async () => {
  console.log('\nSaving a project when the Projects tab is exactly 30 columns wide');
  const s = fakeSheet(30), src = sourceOn(s);
  const b = await src.read();
  let err = null;
  try { await src.write({ supersede: [], append: [], project: { ...b.projects[0], series: 'Blue Box' },
                          original_title: 'Existing' }); } catch (e) { err = e; }
  ok('the save does not fail with a grid-limit error', !err, err && err.message);
  ok('the tab is widened to hold Series', s.tabs.Projects.cols >= 31, 'cols ' + s.tabs.Projects.cols);
  const widen = s.calls.findIndex(c => c.body && c.body.requests && c.body.requests.some(r => r.appendDimension));
  const head = s.calls.findIndex(c => c.method === 'PUT' && /Projects!AE2/.test(c.path));
  ok('columns are added BEFORE the header is written', widen !== -1 && head !== -1 && widen < head, `widen ${widen}, header ${head}`);
  ok('Series is a header now', s.tabs.Projects.grid[1].includes('Series'));
  ok('and the series value is read back', (await src.read()).projects[0].series === 'Blue Box');

  console.log('\nA tab that already has room is left as it is');
  const r = fakeSheet(50), src2 = sourceOn(r);
  const b2 = await src2.read();
  await src2.write({ supersede: [], append: [], project: { ...b2.projects[0], series: 'X' }, original_title: 'Existing' });
  ok('no columns are appended', !r.calls.some(c => c.body && c.body.requests && c.body.requests.some(q => q.appendDimension)));
  ok('its width is unchanged', r.tabs.Projects.cols === 50, String(r.tabs.Projects.cols));

  console.log('\nThe blueprint pages written to and read back from the sheet (2026-12-22)');
  const actions = require('../webapp/actions.js');
  const q = fakeSheet(30), src3 = sourceOn(q);
  let bk = await src3.read();
  const step = async x => { if (x.ok) { await src3.write(x.change); bk = await src3.read(); } return x; };
  const find = t => bk.projects.find(x => x.project_title === t);
  const was = JSON.stringify(q.tabs.Projects.grid[2].slice(0, 30));
  const n = await step(actions.saveOverview(bk, { title: 'Calendar Probe', client: 'Client A', category: 'Anime \u00b7 Series', prod_status: 'VO Dub',
    deadline: '2027-09-15', pre_from: '2027-08-02', pre_to: '2027-08-06', dub_from: '2027-08-09', dub_to: '2027-08-27' }));
  const m = find('Calendar Probe') || {};
  ok('a project added on the calendar is read back whole', n.ok && m.dub_to === '2027-08-27' && m.pre_to === '2027-08-06' && m.deadline === '2027-09-15' &&
     m.category === 'Anime \u00b7 Series' && m.prod_status === 'VO Dub' && Number(m.dub_weeks) === 3 && m.client === 'Client A', JSON.stringify(n.errors || m));
  ok('with no bookings', !bk.bookings.some(x => x.project === 'Calendar Probe'));
  const c = await step(actions.setCreative(bk, { title: 'Calendar Probe', director: 'Director A', episodes: 8,
    dub_linguist: [{ from: 1, to: 4, name: 'Writer A' }, { from: 5, to: 8, name: 'Writer B' }], sub_linguist: [{ name: 'Writer C' }] }));
  const d = await step(actions.setDeliverable(bk, { title: 'Calendar Probe', item: { date: '2027-08-20', name: 'Trailer', note: 'Eps 1-4' } }));
  const g = find('Calendar Probe') || {};
  ok('so are the creative team and deliverables', c.ok && d.ok && g.director === 'Director A' && Number(g.episodes) === 8 &&
     JSON.stringify(g.dub_linguist) === JSON.stringify(c.creative.dub_linguist) && g.sub_linguist[0].name === 'Writer C' &&
     JSON.stringify(g.deliverables) === JSON.stringify([d.item]), JSON.stringify(g));
  ok('and nothing written since blanked the calendar dates', g.dub_to === '2027-08-27' && g.category === 'Anime \u00b7 Series');
  await step(actions.setCreative(bk, { title: 'Calendar Probe', director: 'Director A', episodes: 8, lyricist: '', lyricist_due: '',
    dub_linguist: [{ from: 1, to: 4, name: 'Writer A', due: '2027-08-04' }, { from: 5, to: 8, name: 'Writer B' }], sub_linguist: [{ name: 'Writer C' }] }));
  const v = await step(actions.saveOverview(bk, { original_title: 'Calendar Probe', title: 'Calendar Probe', client: 'Client A', category: 'Premium', prod_status: 'VO Dub',
    submissions: [{ name: 'Dubbing', date: '2027-09-15' }, { name: 'Subtitles', date: '2027-09-22' }], pre_from: '2027-08-02', pre_to: '2027-08-06', dub_from: '2027-08-09', dub_to: '2027-08-27' }));
  const z = find('Calendar Probe') || {};
  ok('several submission dates and a script date are read back from the sheet', v.ok && z.deadline === '2027-09-22' && z.category === 'Premium' &&
     z.submissions.map(x => x.name + x.date).join() === 'Dubbing2027-09-15,Subtitles2027-09-22' && z.scripts.length === 1 && z.scripts[0].name === 'Writer A', JSON.stringify(v.errors || z));
  ok('the other project\u2019s row is untouched', JSON.stringify(q.tabs.Projects.grid[2].slice(0, 30)) === was);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

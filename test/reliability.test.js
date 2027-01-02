// The five fixes from the 2 Jan 2027 review: a blank row in Projects, two saves at once,
// a Google call that never answers, a solve that never ends, and guessing the password.
//
// Run: node test/reliability.test.js
process.env.PLANNER_GOOGLE_TIMEOUT_MS = '200';
const Module = require('module');
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
let pass = 0, fail = 0;
const ok = (n, c, d) => { if (c) { pass++; console.log('  PASS  ' + n); }
  else { fail++; console.log('  FAIL  ' + n + (d ? '\n          ' + d : '')); } };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---- A stand-in Sheets API, just enough to read the book and write a project row.
const colIndex = s => [...s].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
const HEADER = ['Project', 'Client', 'Deadline', 'Phases D/E/M', 'Mix level', 'Music/Songs',
  'Special', 'Atmos', 'Recordist pick', 'Recordist pick 2', 'Editor pick', 'Mixer pick',
  'Dub wks', 'Edit wks', 'Mix wks', 'Recordist', 'Editor', 'Mixer', 'Warnings', 'Notes',
  'Plotted', 'Locked', 'Status', 'Completed', 'Dub start', 'Dub end', 'Edit start',
  'Edit end', 'Mix start', 'Mix end', 'Series'];
function fakeSheet(projectRows) {
  const tabs = {
    Projects: { sheetId: 1, cols: 60, grid: [['banner'], HEADER.slice(), ...projectRows] },
    Bookings: { sheetId: 2, cols: 26, grid: [['project', 'phase', 'engineer', 'start_date', 'end_date', 'source', 'note', 'status']] },
    Engineers: { sheetId: 3, cols: 26, grid: [['name'], ['Kyle']] },
  };
  async function api(p, init) {
    const method = (init && init.method) || 'GET', body = init && init.body ? JSON.parse(init.body) : null;
    const u = new URL('https://x/' + p);
    if (u.pathname.endsWith('values:batchGet'))
      return { valueRanges: u.searchParams.getAll('ranges').map(r => ({ range: r,
        values: JSON.parse(JSON.stringify(tabs[r.split('!')[0]].grid)) })) };
    if (u.pathname.endsWith('values:batchUpdate')) {
      body.data.forEach(d => { const [tab, a1] = d.range.split('!'); const m = /^([A-Z]+)(\d+)$/.exec(a1);
        (tabs[tab].grid[m[2] - 1] = tabs[tab].grid[m[2] - 1] || [])[colIndex(m[1])] = d.values[0][0]; });
      return {};
    }
    if (u.pathname.endsWith(':batchUpdate')) return {};
    if (u.pathname.includes('/values/') && method === 'PUT') {
      const [tab, a1] = decodeURIComponent(u.pathname.split('/values/')[1]).split('!');
      const m = /^([A-Z]+)(\d+)$/.exec(a1), c0 = colIndex(m[1]);
      const row = (tabs[tab].grid[m[2] - 1] = tabs[tab].grid[m[2] - 1] || []);
      body.values[0].forEach((v, i) => { row[c0 + i] = v; });
      return {};
    }
    return { sheets: Object.entries(tabs).map(([title, t]) => ({ properties: { title, sheetId: t.sheetId,
      gridProperties: { columnCount: t.cols, rowCount: 1001 } } })) };
  }
  return { tabs, api };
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
  // ---------------------------------------------------------------- 1. blank rows
  console.log('\nA blank row in the Projects tab');
  const s = fakeSheet([['Alpha', 'C'], [], ['Bravo', 'C'], ['', ''], ['Charlie', 'C']]);
  const src = sourceOn(s);
  let b = await src.read();
  const rowOf = t => (b.projects.find(p => p.project_title === t) || {})._row;
  ok('each project keeps its own sheet row', rowOf('Alpha') === 3 && rowOf('Bravo') === 5 && rowOf('Charlie') === 7,
     JSON.stringify(b.projects.map(p => [p.project_title, p._row])));
  await src.write({ supersede: [], append: [], project: { ...b.projects.find(p => p.project_title === 'Bravo'), client: 'edited' },
                    original_title: 'Bravo' });
  ok('saving Bravo writes Bravo\'s row', s.tabs.Projects.grid[4][0] === 'Bravo' && s.tabs.Projects.grid[4].includes('edited'),
     JSON.stringify(s.tabs.Projects.grid[4]));
  ok('and leaves Charlie alone', s.tabs.Projects.grid[6][0] === 'Charlie' && !s.tabs.Projects.grid[6].includes('edited'));
  b = await src.read();
  await src.write({ supersede: [], append: [], project: { ...b.projects[0], project_title: 'Delta', notes: '' }, original_title: 'Delta' });
  ok('a new project goes below the last row, not over it', s.tabs.Projects.grid[6][0] === 'Charlie' && s.tabs.Projects.grid[7][0] === 'Delta',
     JSON.stringify(s.tabs.Projects.grid.slice(6).map(r => r && r[0])));

  // ---------------------------------------------------------------- 2. two saves at once
  console.log('\nTwo saves at the same moment');
  const { register, createStore } = require('../webapp/store.js');
  const rows = [];
  register('slow', {
    async read() { await sleep(20); return { engineers: [], projects: [], bookings: rows.map(r => ({ ...r })) }; },
    async write(c) { await sleep(20); rows.push(...c.append); return { appended_rows: [] }; },
  });
  const store = createStore('slow', { ttlMs: 0 });
  // Each save takes "the next row" from what it read, exactly as a new project does.
  const save = who => store.lock(async () => {
    const book = await store.get();
    await store.write({ append: [{ row: book.bookings.length + 1, who }] });
    return true;
  });
  await Promise.all([save('A'), save('B'), save('C')]);
  ok('each save gets its own row', JSON.stringify(rows.map(r => r.row)) === '[1,2,3]', JSON.stringify(rows));
  const bad = store.lock(async () => { throw new Error('boom'); }).catch(e => e);
  const after = save('D');
  ok('a failed save does not block the next one', (await bad).message === 'boom' && (await after) === true);

  console.log('\nA read that was already running when a save landed');
  let reads = 0, data = 'old';
  register('racy', {
    async read() { reads++; const v = data; await sleep(30); return { engineers: [], projects: [], bookings: [], v }; },
    async write() { data = 'new'; return {}; },
  });
  const rs = createStore('racy', { ttlMs: 0 });
  const early = rs.get(true);              // starts reading 'old'
  await sleep(5);
  await rs.write({});                      // the sheet is now 'new'
  const fresh = await rs.get(true);
  await early;
  ok('the next read does not hand back the book from before the save', fresh.v === 'new', 'got ' + fresh.v + ' after ' + reads + ' reads');

  // ---------------------------------------------------------------- 3. Google timeouts
  console.log('\nGoogle does not answer');
  const keyFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'planner-')), 'test-sa.json');
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  fs.writeFileSync(keyFile, JSON.stringify({ client_email: 'test@example.iam', private_key:
    privateKey.export({ type: 'pkcs8', format: 'pem' }) }));
  const realFetch = global.fetch;
  let hang = 'token', calls = 0;
  global.fetch = (url, init) => {
    calls++;
    if (hang === 'token' || (hang === 'sheets' && String(url).includes('sheets.googleapis'))) {
      return new Promise((_, reject) => {
        if (!init || !init.signal) return;          // no timeout: hangs for ever
        init.signal.addEventListener('abort', () => reject(init.signal.reason));
      });
    }
    return Promise.resolve(new Response(JSON.stringify({ access_token: 't', expires_in: 3600 }), { status: 200 }));
  };
  const { createAuth } = require('../webapp/sources/google-auth.js');
  const within = (p, ms) => Promise.race([p.then(() => 'answered', e => e), sleep(ms).then(() => 'hung')]);
  let r = await within(createAuth(keyFile).api('spreadsheets/S'), 3000);
  ok('a token request that hangs gives up with an error', r instanceof Error, String(r));
  hang = 'sheets'; calls = 0;
  r = await within(createAuth(keyFile).api('spreadsheets/S'), 3000);
  ok('a Sheets read that hangs gives up, after trying again', r instanceof Error && /did not answer/.test(r.message) && calls >= 4,
     String(r) + ' calls ' + calls);
  calls = 0;
  r = await within(createAuth(keyFile).api('spreadsheets/S/values:batchUpdate', { method: 'POST', body: '{}' }), 3000);
  ok('a write that hangs is not retried, and says it may have landed',
     r instanceof Error && /may or may not have been saved/.test(r.message) && calls === 2, String(r) + ' calls ' + calls);
  global.fetch = realFetch;

  // ---------------------------------------------------------------- 4. solver time limit
  console.log('\nA re-plan that runs too long');
  const fixture = require('../webapp/sources/fixture.js');
  const { solveReplan } = require('../webapp/solver.js');
  const book = await fixture.read();
  const t0 = Date.now();
  r = await solveReplan(book, '2026-06-01', { timeoutMs: 50, restarts: 100000 }).then(() => 'finished', e => e);
  ok('is stopped with an error instead of running on', r instanceof Error && /longer than/.test(r.message) && Date.now() - t0 < 5000,
     String(r) + ' after ' + (Date.now() - t0) + ' ms');

  // ---------------------------------------------------------------- 5. password guessing
  console.log('\nGuessing the shared password');
  process.env.PLANNER_PASSWORD = 'right';
  const { gate, _fails } = require('../webapp/gate.js');
  const attempt = async (password, ip) => {
    const req = { method: 'POST', headers: { 'x-forwarded-for': `1.2.3.4, ${ip}` }, socket: {} };
    const res = { status: 0, writeHead(s) { this.status = s; }, end() {} };
    await gate(req, res, new URL('http://x/login'), async () => 'password=' + password);
    return res.status;
  };
  const codes = [];
  for (let i = 0; i < 10; i++) codes.push(await attempt('wrong', '9.9.9.9'));
  ok('ten wrong passwords are each refused as wrong', codes.every(c => c === 401), codes.join(','));
  ok('the eleventh try is held off', (await attempt('wrong', '9.9.9.9')) === 429);
  ok('even with the right password', (await attempt('right', '9.9.9.9')) === 429);
  ok('another address is not affected', (await attempt('right', '8.8.8.8')) === 302);
  ok('a spoofed first x-forwarded-for entry does not dodge it', _fails.has('9.9.9.9') && !_fails.has('1.2.3.4'));
  delete process.env.PLANNER_PASSWORD;

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

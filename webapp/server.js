// The new app's server. No dependencies — Node's own http, and the shared engine.
//
// Every route answers from the in-memory book, so a request costs single-digit
// milliseconds instead of the ~1s the Apps Script version spends on RPC plus three or
// four SpreadsheetApp reads before any of our code runs.
const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { register, createStore } = require('./store.js');
const api = require('./api.js');
const actions = require('./actions.js');
const { solveReplan, DEFAULT_RESTARTS } = require('./solver.js');
const history = require('./history.js');
const { gate } = require('./gate.js');
const { ssoGate } = require('./sso.js');
const google = require('./google.js');
const { makeCsrfToken, writeGate } = require('./csrf.js');

register('fixture', require('./sources/fixture.js'));

// Registered only when asked for, so the app still starts with no credentials on the
// machine — which is what keeps the fixture path usable for development and tests.
const SOURCE = process.env.PLANNER_SOURCE || 'fixture';
if (SOURCE === 'sheets') {
  try {
    const { createSheetsSource } = require('./sources/sheets.js');
    const src = createSheetsSource();
    register('sheets', src);
    console.log(`Sheets source : ${process.env.PLANNER_SHEET_ID}`);
    // With no key file the identity comes from the metadata server, so it is only
    // known asynchronously. Never block startup on it.
    if (src.email) console.log(`  acting as   : ${src.email}`);
    else if (src.whoAmI) src.whoAmI()
      .then(w => console.log(`  acting as   : ${w} (no key file — using the platform's own identity)`))
      .catch(() => {});
  } catch (e) {
    // A missing env var is a setup mistake, not a crash. A stack trace here buries the
    // one line that says what to do.
    console.error('\nCannot use the spreadsheet:\n  ' + e.message +
      '\n\nCheck it first with:\n' +
      '  GOOGLE_APPLICATION_CREDENTIALS=<key.json> PLANNER_SHEET_ID=<id> \\\n' +
      '    node tools/check_sheets_access.js\n');
    process.exit(1);
  }
}

// A read-only instance. This is the actual boundary for the view-only page: a flag in
// the browser stops the UI offering an edit, but anyone can POST to /api/reassign with
// curl, so the refusal has to live here. Start a second process with PLANNER_READONLY=1
// on another port and give engineers THAT link.
//
// Two instances against one sheet is safe in this direction only: the read-only one
// holds no re-plan stash and never writes, so the single-instance rule (§ store.js)
// still holds for the editing instance. Its cached book can trail the editor's by up
// to the TTL, which is why the page says how old the read is.
const READONLY = process.env.PLANNER_READONLY === '1';

// One link for everyone (Tara, 2026-10-29). Signed in with Google, an engineer -- an address
// in the Email column of the Engineers tab -- gets the read-only engineer view, enforced here
// exactly as PLANNER_READONLY is. Everyone else at Hit gets the full planner. Read from the
// book, so a change on the sheet applies within the cache's few minutes, no redeploy.
const isEngineer = (book, email) => !!email &&
  (book.engineers || []).some(e => String(e.email || '').trim().toLowerCase() === email);
// Who is signed in, as an email: Google's address, or the Lokal WordPress sign-in's (Tara,
// 2026-10-30: the local copy keeps Lokal). Lokal sends a `login`; it counts when it is an
// email address, or when the token also carries an `email`. Anything else matches nobody, so
// that person gets the full planner, as before.
function signedInEmail(req) {
  if (req.googleUser) return req.googleUser.email;
  const u = req.plannerUser;
  const v = u ? String(u.email || u.login || '').trim().toLowerCase() : '';
  return /^[^@\s]+@[^@\s]+$/.test(v) ? v : '';
}
// The Access tab (Tara, 2026-10-30): when the sheet has one, only its emails get the planner,
// engineers get the read-only view, and anyone else the sign-in let through is refused here.
// Applies to whoever the sign-in names by email (Google always; Lokal when its login is one).
const DENIED = logout => `<!doctype html><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Loc Prod Planner</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#fff;
color:#000;font:15px/1.5 Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}main{width:320px}
h1{font-size:22px;margin:0 0 8px}p{color:#646667;margin:0 0 20px}a{color:#000;font-weight:700}</style>
<main><h1>No access to the planner</h1><p>Your account is signed in, but it is not on the planner's access list. Ask Tara to add you.</p>
${logout ? '<a href="/auth/logout">Sign in with another account</a>' : ''}</main>`;
// Read-only: an engineer, or someone the Access tab lists with a "view" role.
const isViewer = (book, email) => isEngineer(book, email) ||
  (!!email && (book.viewers || []).includes(email));
async function accessGate(req, res) {
  const email = signedInEmail(req);
  if (!email) return true;
  const book = await store.get();
  if (!Array.isArray(book.access)) return true;
  if (book.access.includes(email) || isViewer(book, email)) return true;
  res.writeHead(403, { 'content-type': req.url.startsWith('/api/') ? 'application/json' : 'text/html; charset=utf-8',
                       'cache-control': 'no-store' });
  res.end(req.url.startsWith('/api/') ? '{"ok":false,"error":"Not on the planner access list."}' : DENIED(!!req.googleUser));
  return false;
}
async function readOnlyFor(req) {
  if (READONLY) return true;
  const email = signedInEmail(req);
  if (!email) return false;
  return isViewer(await store.get(), email);
}
const PORT = Number(process.env.PORT || 8127);
const HOST = process.env.HOST || undefined;
const store = createStore(SOURCE, { ttlMs: Number(process.env.PLANNER_TTL_MS || 30000) });

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
                '.js': 'text/javascript; charset=utf-8', '.json': 'application/json',
                '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
                '.svg': 'image/svg+xml', '.webp': 'image/webp' };

function send(res, code, body, type) {
  res.writeHead(code, { 'content-type': type || 'application/json; charset=utf-8',
                        'cache-control': 'no-store' });
  res.end(body);
}

// The client's own files. Text goes out compressed, and the browser may keep a copy but must ask
// whether it is still current, so a deploy shows on the next load. Fonts and pictures never
// change under the same name, so those are not asked about for 30 days. Pages stay uncached:
// who is signed in decides which one '/' is.
const FILES = new Map();
function sendFile(req, res, file) {
  const ext = path.extname(file), at = fs.statSync(file).mtimeMs, type = TYPES[ext] || 'application/octet-stream';
  if (ext === '.html') return send(res, 200, fs.readFileSync(file), type);
  let f = FILES.get(file);
  if (!f || f.at !== at) {
    const body = fs.readFileSync(file);
    f = { at, body, tag: '"' + crypto.createHash('sha1').update(body).digest('base64url').slice(0, 20) + '"',
          gz: /^\.(js|css|json|svg|txt)$/.test(ext) ? zlib.gzipSync(body, { level: 9 }) : null };
    FILES.set(file, f);
  }
  const zip = f.gz && /\bgzip\b/.test(req.headers['accept-encoding'] || '');
  const head = { 'cache-control': /^\.(woff2|webp|svg)$/.test(ext) ? 'private, max-age=2592000' : 'private, no-cache',
                 etag: f.tag, vary: 'accept-encoding' };
  if (String(req.headers['if-none-match'] || '').replace(/W\//g, '').split(/,\s*/).includes(f.tag)) {
    res.writeHead(304, head);
    return res.end();
  }
  if (zip) head['content-encoding'] = 'gzip';
  res.writeHead(200, { ...head, 'content-type': type });
  res.end(zip ? f.gz : f.body);
}

// Read models are pure functions of the book, so a route is: get the book, call one.
const ROUTES = {
  '/api/history':   async (b, q) => {
    const events = await store.events();
    const at = q.get('event');
    if (at === null || at === '') {
      return { events: events.map((e, i) => ({ ...e, index: i })).reverse(),
               latest: events.length - 1 };
    }
    const i = Number(at);
    if (!Number.isInteger(i) || i < 0 || i >= events.length) return { error: 'No such event.' };
    return { event: { ...events[i], index: i },
             latest: events.length - 1,
             diff: history.diffEvent(b.bookings, events, i) };
  },
  '/api/bootstrap': b => Object.assign(api.bootstrap(b), { readonly: READONLY }),
  '/api/schedule':  (b, q) => api.schedule(b, { mode: q.get('mode'), from: q.get('from'), to: q.get('to') }),
  '/api/analysis':  (b, q) => api.analysis(b, { from: q.get('from') }),
  '/api/report':    (b, q) => api.report(b, { month: q.get('month') }),
};

// Actions are pure too: book + payload -> a change set. The route applies it and hands
// back fresh state in the same response, so the client never has to ask again — the
// second round trip is exactly what made the Apps Script version feel slow, and a
// separate re-read is also how that version kept showing the previous plan.
// The LOCAL date. toISOString() is UTC and Manila is UTC+8, so between midnight and
// 8am it returns yesterday -- a re-plan run early in the morning would treat the
// current week as already past. Same bug that once bolded last week's row in the grid;
// there is now one implementation of "today" and both callers use it.
const TODAY = api.todayLocal;
const ACTIONS = {
  '/api/reassign':      (b, p) => actions.reassignWeek(b, p),
  '/api/undo':          (b, p) => actions.undoWeekMove(b, p),
  '/api/save-project':  (b, p) => actions.saveProject(b, p),
  '/api/set-status':    (b, p) => actions.setStatus(b, p),
  '/api/set-lock':      (b, p) => actions.setLock(b, p),
  '/api/set-series':    (b, p) => actions.setSeries(b, p),
  '/api/save-overview': (b, p) => actions.saveOverview(b, p),
  '/api/assign':        (b, p) => actions.assignEngineers(b, p),
  '/api/set-creative':  (b, p) => actions.setCreative(b, p),
  '/api/set-deliverable': (b, p) => actions.setDeliverable(b, p),
  '/api/set-timeoff':   (b, p) => actions.setTimeOff(b, p),
  '/api/clear-ghosts':  (b, p) => actions.clearOrphans(b, p),
  '/api/replan':        (b, p) => previewReplan(b, p),      // async
  '/api/replan-apply':  (b, p) => applyReplan(b, p),
  '/api/rollback':      (b, p) => rollback(b, p),
};

// Undo one event by putting its rows back the way they were: retire what it wrote,
// revive what it retired.
//
// The MOST RECENT event only. Rolling back an earlier one would revive rows that later
// changes have since moved on from, producing a book that never existed — and no
// warning could make that safe. Roll back in order or not at all.
async function rollback(book, p) {
  const events = await store.events();
  if (!events.length) return { ok: false, error: 'Nothing in the log yet.' };
  const i = Number(p.index);
  if (i !== events.length - 1) {
    return { ok: false, error: 'Only the most recent change can be rolled back. ' +
      'Undoing an earlier one would revive rows that later changes have moved past.' };
  }
  const e = events[i];
  const undoAppended = history.nums(e.appended);
  const revive = history.nums(e.superseded);

  // A change may have altered the PROJECT ROW as well as the rows — cancelling does
  // both. Reviving the bookings without restoring the status left the project marked
  // Cancelled while holding the weeks back, which is the exact state cancelling exists
  // to prevent. `revert` is written into the log for precisely this.
  let restore = null;
  if (e.revert) {
    try { restore = JSON.parse(e.revert); } catch (err) { restore = null; }
  }
  if (!undoAppended.length && !revive.length && !restore) {
    return { ok: false, error: 'That change wrote nothing to undo.' };
  }

  const change = { supersede: undoAppended, revive };
  // Leave and holidays are one list, so undoing a change puts the whole previous list back.
  if (restore && Array.isArray(restore.timeoff)) change.timeoff = restore.timeoff;
  if (restore && restore.title) {
    if (restore.project) {
      // A whole row, including its title — this is how undoing a rename puts the name
      // back. No `fields`, because every column is being restored to what it was.
      change.project = restore.project;
      change.original_title = restore.title;
    } else if (restore.fields && restore.values) {
      const project = book.projects.find(x => x.project_title === restore.title);
      if (project) {
        change.project = { ...project, ...restore.values };
        change.fields = restore.fields;
        change.original_title = restore.title;
      }
    }
  }
  return { ok: true, rolled_back: true, index: i,
           summary: `Rolled back: ${e.summary || e.action}`, change };
}

// One line naming what happened, written into the log. Composed here rather than in
// the client so the record says what the server actually did, not what a screen said.
function describe(path, r) {
  if (path === '/api/reassign') {
    return `${r.project} · ${r.phase}, week of ${r.week_start}: ${r.from} → ${r.to}`;
  }
  if (path === '/api/undo') {
    return `${r.project} · ${r.phase}, week of ${r.week_start}: back to ${r.to}, automatic again`;
  }
  if (path === '/api/save-project') return `Saved ${r.title}`;
  if (path === '/api/clear-ghosts') {
    return `Cleared ${r.superseded} booking(s) from ${r.projects.join(', ')}`;
  }
  if (path === '/api/set-lock') {
    return `${r.locked ? 'Locked' : 'Unlocked'} ${r.title}`;
  }
  if (path === '/api/save-overview') {
    return r.created ? `Added ${r.title}` : `${r.title}: ${r.changed}` + (r.moved ? `, ${r.moved.join(' and ')} moved with the dates` : '');
  }
  if (path === '/api/assign') return `Engineers assigned to ${r.title}: ${r.people.join(', ')}`;
  if (path === '/api/set-creative') return `Creative team updated for ${r.title}`;
  if (path === '/api/set-deliverable') return `${r.title}: ${r.what}`;
  if (path === '/api/set-timeoff') return `Leave and holidays updated (${r.count} ${r.count === 1 ? 'entry' : 'entries'})`;
  if (path === '/api/set-series') {
    return r.series ? `${r.title} put in the series ${r.series}` : `${r.title} taken out of its series`;
  }
  if (path === '/api/set-status') {
    return r.status === 'Cancelled' ? `${r.title} deleted` : r.status ? `${r.title} marked ${r.status.toLowerCase()}`
                    : `${r.title} reopened`;
  }
  if (path === '/api/replan-apply') {
    return `Re-plan applied: ${r.appended} row(s) added, ${r.superseded} superseded`;
  }
  if (path === '/api/rollback') return r.summary || 'Rolled back';
  return 'Change';
}

// A re-plan is agreed to in two steps, and the book can move between them — someone
// else drags a week, or a project is saved. The preview is held server-side with the
// store version it was computed against; apply refuses if that has changed rather than
// writing a plan nobody was shown. The client never sends the change set back: it
// holds the token only.
let STASH = null;

async function previewReplan(book, p) {
  // Off the main thread: a deep search takes seconds, and the grid must still load for
  // anyone else looking at it while this one is thinking.
  const rows = actions.live(book);
  const raw = await solveReplan(book, p.today || TODAY());
  const r = actions.shapeReplan(book, rows, raw, p.today || TODAY());
  if (r.change) {
    STASH = { version: store.version(), change: r.change, at: Date.now() };
    r.token = String(STASH.version);
  }
  delete r.change;          // the plan is the server's to hold, not the client's to keep
  return r;
}

function applyReplan(book, p) {
  if (!STASH) return { ok: false, error: 'Nothing to apply — run the preview first.' };
  if (String(p.token) !== String(STASH.version)) {
    return { ok: false, error: 'That preview is out of date.' };
  }
  if (store.version() !== STASH.version) {
    STASH = null;
    return { ok: false, error: 'The book changed since the preview. Run it again to see ' +
      'what a re-plan would do now.' };
  }
  const change = STASH.change;
  STASH = null;
  return { ok: true, applied: true,
           superseded: (change.supersede || []).length,
           appended: (change.append || []).length,
           change };
}

function readBody(req, raw) {
  return new Promise((resolve, reject) => {
    let n = 0; const parts = [];
    req.on('data', c => {
      n += c.length;
      if (n > 1e6) { reject(new Error('Payload too large')); req.destroy(); return; }
      parts.push(c);
    });
    req.on('end', () => {
      const text = Buffer.concat(parts).toString('utf8');
      if (raw) return resolve(text);
      try { resolve(text ? JSON.parse(text) : {}); }
      catch (e) { reject(new Error('Body is not JSON')); }
    });
    req.on('error', reject);
  });
}
function withPlannerSession(payload, req) {
  // Signed in with Google: say who, so the page can show it and offer Sign out.
  if (payload && req.googleUser) {
    return { ...payload, session: { login: req.googleUser.email, name: req.googleUser.name,
                                    logout_path: '/auth/logout', csrf_token: '' } };
  }
  if (!payload || !req.plannerUser) {
    return payload;
  }

  const logoutPath =
    typeof req.plannerUser.logout_path === 'string' &&
    req.plannerUser.logout_path.startsWith(
      '/?lokal_planner_logout=1'
    )
      ? req.plannerUser.logout_path
      : '';

  return {
    ...payload,
    session: {
      login:
        typeof req.plannerUser.login === 'string'
          ? req.plannerUser.login
          : '',
      logout_path: logoutPath,

      csrf_token: makeCsrfToken(
        req.plannerUser,
        process.env.PLANNER_SSO_SECRET
      ),
    },
  };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const started = process.hrtime.bigint();
  try {
    // Before anything else, health included: an endpoint that answered without a cookie
    // would leak the book's size and prove the service exists. Off unless
    // PLANNER_PASSWORD is set, so local runs and a LAN box are unaffected.
    if (!(await ssoGate(req, res, url))) return;
    if (!(await google.googleGate(req, res, url))) return;
    // Google sign-in replaces the shared password wherever it is configured.
    if (!google.enabled() && !(await gate(req, res, url, readBody))) return;
    if (!(await accessGate(req, res))) return;

    if (url.pathname === '/api/health') {
      // A real readiness probe, not a liveness ping. It loads the book if that has not
      // happened yet, so `ok` means "this instance can reach the spreadsheet and parse
      // it" — which is what a container healthcheck needs to know. Returning ok:true
      // unconditionally would have reported healthy before the app could serve anything.
      try {
        await store.get();
        return send(res, 200, JSON.stringify({ ok: true, store: store.stats() }));
      } catch (e) {
        return send(res, 503, JSON.stringify({ ok: false,
          error: String((e && e.message) || e) }));
      }
    }
    const route = ROUTES[url.pathname];
    if (route) {
      const book = await store.get(url.searchParams.get('fresh') === '1');
      // await, because a read route may be async too — /api/history reads the log.
      // Without this the handler's Promise was JSON.stringify'd, which is "{}".
      let payload = await route(book, url.searchParams);
      if (url.pathname === '/api/bootstrap') {
      payload.readonly = READONLY || isViewer(book, signedInEmail(req));
      // The signed-in engineer's own name, for the phone's My schedule view (Tara, 2026-12-14).
      // Only the name: the addresses themselves never go to the page.
      const mine = signedInEmail(req) && (book.engineers || []).find(e =>
        String(e.email || '').trim().toLowerCase() === signedInEmail(req));
      payload.me = mine ? mine.name : null;
      payload = withPlannerSession(
      payload,
      req
     );

     res.setHeader(
       'Cache-Control',
       'private, no-store'
     );
    }
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      res.setHeader('server-timing', `app;dur=${ms.toFixed(1)}`);
      return send(res, 200, JSON.stringify(payload));
    }

    const action = ACTIONS[url.pathname];
    if (action) {
      if (req.method !== 'POST')
         return send(res, 405, '{"error":"POST only"}');

      res.setHeader(
        'Cache-Control',
        'private, no-store'
      );

      if (!google.writeCheck(req, res)) return;
      if (!writeGate(req, res)) return;
      if (READONLY) {
        return send(res, 403, JSON.stringify({ ok: false, readonly: true,
          error: 'This is a read-only copy of the planner. Changes are made in the ' +
                 'editing app.' }));
      }
      if (await readOnlyFor(req)) {
        return send(res, 403, JSON.stringify({ ok: false, readonly: true,
          error: 'Engineers have the read-only view. Ask a planner to make this change.' }));
      }
      const body = await readBody(req);
      const book = await store.get();
      const result = await action(book, body);
      // A change is written to the source before anything is reported as done, so a
      // failed write can never leave the app showing a state the sheet does not have.
      if (result.ok && result.change) {
        await store.write(result.change, { action: url.pathname.replace('/api/', ''),
                                           summary: describe(url.pathname, result),
                                           by: req.googleUser ? req.googleUser.email
                                             : (req.plannerUser && req.plannerUser.login) || '',
                                           revert: result.revert });
const next = await store.get(true);

result.boot = withPlannerSession(
  api.bootstrap(next),
  req
);

result.schedule = api.schedule(
  next,
  {
    mode: body.mode,
    from: body.from,
    to: body.to
  }
);
      }
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      res.setHeader('server-timing', `app;dur=${ms.toFixed(1)}`);
      return send(res, 200, JSON.stringify(result));
    }
    // static client
    // A read-only instance IS the engineer view, so it serves that page at every path.
    // Otherwise '/' handed back the full app — writes refused, but Projects, Analysis,
    // Re-plan and History all still on screen, which is not what "view-only" means to
    // the person opening the link.
    let p = url.pathname === '/' ? '/index.html' : url.pathname;
    if ((p === '/index.html' || p === '/view.html') && await readOnlyFor(req)) p = '/view.html';
    if (p.includes('..')) return send(res, 400, '{"error":"bad path"}');
    const file = path.join(__dirname, 'public', p);
    if (!fs.existsSync(file)) return send(res, 404, '{"error":"not found"}');
    sendFile(req, res, file);
  } catch (e) {
    send(res, 500, JSON.stringify({ error: String((e && e.message) || e) }));
  }
});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    const displayHost = HOST || '0.0.0.0';
    console.log(`Loc Prod Planner (new) on http://${displayHost}:${PORT}  source=${SOURCE}` +
      `  search=${DEFAULT_RESTARTS}` + (READONLY ? '  READ-ONLY' : ''));
  });
}
module.exports = { server, store, api };

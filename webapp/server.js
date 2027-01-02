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
const access = require('./access.js');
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
// curl, so the refusal has to live here. Set PLANNER_READONLY=1 to make a whole process
// read-only — handy for looking at the live book locally. The separate engineer SITE is
// gone (Tara, 2026-12-22): one link, and the sign-in decides (see access.js).
//
// Two instances against one sheet is safe in this direction only: the read-only one
// holds no re-plan stash and never writes, so the single-instance rule (§ store.js)
// still holds for the editing instance. Its cached book can trail the editor's by up
// to the TTL, which is why the page says how old the read is.
const READONLY = process.env.PLANNER_READONLY === '1';

// One link for everyone (Tara, 2026-10-29): the sign-in decides who sees and changes what, page
// by page, and it is enforced here (access.js). Read from the book, so a change on the sheet
// applies within the cache's few minutes, no redeploy.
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
// The Access tab (Tara, 2026-10-30): when the sheet has one, only the people on it and the
// engineers get in, and anyone else the sign-in let through is refused here.
// Applies to whoever the sign-in names by email (Google always; Lokal when its login is one).
const DENIED = logout => `<!doctype html><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Loc Prod Planner</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#fff;
color:#000;font:15px/1.5 Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}main{width:320px}
h1{font-size:22px;margin:0 0 8px}p{color:#646667;margin:0 0 20px}a{color:#000;font-weight:700}</style>
<main><h1>No access to the planner</h1><p>Your account is signed in, but it is not on the planner's access list. Ask Tara to add you.</p>
${logout ? '<a href="/auth/logout">Sign in with another account</a>' : ''}</main>`;
const pagesOf = (book, req) => READONLY ? access.all('view') : access.pagesFor(book, signedInEmail(req));
// The same without a book in hand, which is only read when the answer depends on it.
const pagesNow = async req => pagesOf(READONLY || !signedInEmail(req) ? {} : await store.get(), req);
const canEditAny = pages => access.any(pages, access.edits);
async function accessGate(req, res) {
  if (access.any(await pagesNow(req), access.sees)) return true;
  res.writeHead(403, { 'content-type': req.url.startsWith('/api/') ? 'application/json' : 'text/html; charset=utf-8',
                       'cache-control': 'no-store' });
  res.end(req.url.startsWith('/api/') ? '{"ok":false,"error":"Not on the planner access list."}' : DENIED(!!req.googleUser));
  return false;
}
const PORT = Number(process.env.PORT || 8127);
const HOST = process.env.HOST || undefined;
const store = createStore(SOURCE, { ttlMs: Number(process.env.PLANNER_TTL_MS || 30000) });

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
                '.js': 'text/javascript; charset=utf-8', '.json': 'application/json',
                '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
                '.svg': 'image/svg+xml', '.webp': 'image/webp' };

// Sent on EVERY answer — the sign-in page, the refusals, the API and the static files alike.
//
// frame-ancestors 'none' is the one that matters: the session cookie is SameSite=Lax, so
// another site cannot call the API with it, but it CAN put '/' in an iframe — and inside
// that frame the page is same-origin and its own fetch carries the cookie, so a
// click-jacked button would make a real change. (Reviewed 2026-12-28.)
//
// Scripts and styles stay 'unsafe-inline' on purpose: the pages use inline styles
// throughout and index.html/view.html set window.READONLY inline. The protection against
// bad HTML is the escaping in app.js/pages.js, not this line.
const SECURITY_HEADERS = {
  'content-security-policy':
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
    "img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; " +
    "base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'same-origin',
};
function securityHeaders(req, res) {
  for (const k in SECURITY_HEADERS) res.setHeader(k, SECURITY_HEADERS[k]);
  // HSTS only when the request arrived over HTTPS (Cloud Run terminates TLS and says so).
  // On a plain-http LAN box the header is meaningless and must not pin anything.
  if ((req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https')
    res.setHeader('strict-transport-security', 'max-age=31536000; includeSubDomains');
}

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
  '/api/bootstrap': (b, q, req) => bootFor(b, req),
  '/api/schedule':  (b, q) => api.schedule(b, { mode: q.get('mode'), from: q.get('from'), to: q.get('to') }),
  '/api/analysis':  (b, q) => api.analysis(b, { from: q.get('from') }),
  '/api/report':    (b, q) => api.report(b, { month: q.get('month') }),
};

// What a page may be asked for, besides the bootstrap: the schedule by whoever sees Technical
// Team, the rest of that page by whoever edits it ("Viewing only of SCHEDULE", Rudolf).
const mayRead = (pages, route) => route === '/api/bootstrap' ? true
  : route === '/api/schedule' ? access.sees(pages, 'team') : READONLY || access.edits(pages, 'team');

// Everything the pages are drawn from, for the person asking: what they may do, their own name if
// they are an engineer (for the phone's My schedule), and no creative details beyond the ones
// their other pages show. Addresses never go to the page.
function bootFor(book, req) {
  const pages = pagesOf(book, req), email = signedInEmail(req), boot = api.bootstrap(book);
  const mine = email && (book.engineers || []).find(e => String(e.email || '').trim().toLowerCase() === email);
  if (!access.sees(pages, 'creative')) {
    // Weekly Due Dates shows a script by its due date, with whose it is; the calendar shows the director.
    const due = l => access.sees(pages, 'weekly') ? (l || []).filter(x => x.due) : [];
    boot.projects = boot.projects.map(p => {
      const lyrics = access.sees(pages, 'weekly') && p.lyricist_due;
      return { ...p, episodes: '', vocal_director: '', dub_linguist: due(p.dub_linguist), sub_linguist: due(p.sub_linguist),
               lyricist: lyrics ? p.lyricist : '', lyricist_due: lyrics ? p.lyricist_due : '',
               scripts: access.sees(pages, 'weekly') ? p.scripts : [] };
    });
  }
  return withPlannerSession({ ...boot, pages, readonly: !canEditAny(pages), me: mine ? mine.name : null }, req);
}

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
  // Both take the request as a third argument: the preview stash is per signed-in person.
  '/api/replan':        previewReplan,      // async
  '/api/replan-apply':  applyReplan,
  '/api/rollback':      (b, p, req) => rollback(b, p, req),
};

const noEdit = page => `You can't change ${access.COLUMNS[page]}. Ask someone who can.`;

// Undo one event by putting its rows back the way they were: retire what it wrote,
// revive what it retired.
//
// The MOST RECENT event only. Rolling back an earlier one would revive rows that later
// changes have since moved on from, producing a book that never existed — and no
// warning could make that safe. Roll back in order or not at all.
async function rollback(book, p, req) {
  const events = await store.events();
  if (!events.length) return { ok: false, error: 'Nothing in the log yet.' };
  const i = Number(p.index);
  if (i !== events.length - 1) {
    return { ok: false, error: 'Only the most recent change can be rolled back. ' +
      'Undoing an earlier one would revive rows that later changes have moved past.' };
  }
  const e = events[i];
  // Undoing a change is making one, on the page it was made on.
  const page = access.pageOf(e.action);
  if (!access.edits(pagesOf(book, req), page)) return { ok: false, denied: true, readonly: true, error: noEdit(page) };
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
//
// One entry PER PERSON, keyed by a random token: it used to be a single slot for the
// whole process, so a second planner's preview silently replaced the first's and either
// could apply the other's plan. (Reviewed 2026-12-28.)
const STASH = new Map();            // token -> { version, change, at, by }
const STASH_MAX = 8, STASH_TTL_MS = 60 * 60 * 1000;
function pruneStash() {
  const now = Date.now();
  for (const [t, e] of STASH) if (now - e.at > STASH_TTL_MS) STASH.delete(t);
  while (STASH.size > STASH_MAX) STASH.delete(STASH.keys().next().value);
}

// One solve at a time. A re-plan peaks near 184 MB and the instance has 512 Mi, so two at
// once can take the service down for everybody — and --max-instances 1 means there is no
// second instance to fall back to. A second caller on the SAME book version (the same day
// and the same store version) waits on the solve already in flight and gets its answer;
// the inputs are identical, so that is the same plan, not a different one. A caller on a
// different version waits its turn and solves its own, so the shared result is never
// shaped against a book it was not computed from. (Reviewed 2026-12-28.)
let SOLVING = null;                 // { key, promise }
function solveShared(book, today) {
  const key = `${today}|${store.version()}`;
  if (SOLVING && SOLVING.key === key) return SOLVING.promise;
  const prev = SOLVING ? SOLVING.promise.catch(() => {}) : Promise.resolve();
  const promise = prev.then(() => solveReplan(book, today));
  const entry = { key, promise };
  SOLVING = entry;
  const settle = () => { if (SOLVING === entry) SOLVING = null; };
  promise.then(settle, settle);
  return promise;
}

async function previewReplan(book, p, req) {
  // Off the main thread: a deep search takes seconds, and the grid must still load for
  // anyone else looking at it while this one is thinking.
  const today = p.today || TODAY();
  const rows = actions.live(book);
  const raw = await solveShared(book, today);
  const r = actions.shapeReplan(book, rows, raw, today);
  if (r.change) {
    pruneStash();
    const by = signedInEmail(req) || '';
    for (const [t, e] of STASH) if (e.by === by) STASH.delete(t);   // one live preview each
    const token = `${store.version()}.${crypto.randomBytes(6).toString('hex')}`;
    STASH.set(token, { version: store.version(), change: r.change, at: Date.now(), by });
    r.token = token;
  }
  delete r.change;          // the plan is the server's to hold, not the client's to keep
  return r;
}

function applyReplan(book, p, req) {
  const token = String(p.token == null ? '' : p.token);
  const entry = STASH.get(token);
  if (!entry) return { ok: false, error: 'Nothing to apply — run the preview first.' };
  if (entry.by !== (signedInEmail(req) || '')) {
    return { ok: false, error: 'That preview was run by someone else. Run your own preview.' };
  }
  if (store.version() !== entry.version) {
    STASH.delete(token);
    return { ok: false, error: 'The book changed since the preview. Run it again to see ' +
      'what a re-plan would do now.' };
  }
  STASH.delete(token);
  const change = entry.change;
  return { ok: true, applied: true,
           superseded: (change.supersede || []).length,
           appended: (change.append || []).length,
           change };
}

function readBody(req, raw) {
  // A bad body is the caller's mistake: 400, not 500. The status rides on the error so the
  // one catch in the handler can tell them apart.
  const bad = msg => { const e = new Error(msg); e.status = 400; return e; };
  return new Promise((resolve, reject) => {
    let n = 0; const parts = [];
    req.on('data', c => {
      n += c.length;
      if (n > 1e6) { reject(bad('Payload too large')); req.destroy(); return; }
      parts.push(c);
    });
    req.on('end', () => {
      const text = Buffer.concat(parts).toString('utf8');
      if (raw) return resolve(text);
      let parsed;
      try { parsed = text ? JSON.parse(text) : {}; }
      catch (e) { return reject(bad('Body is not JSON')); }
      // An action takes a payload of named fields. A JSON array, string, number or null is
      // not one — it used to reach the actions as-is, where a missing `timeoff` read as an
      // empty list and blanked the tab. (Reviewed 2026-12-28.)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
        return reject(bad('Body must be a JSON object'));
      resolve(parsed);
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
  securityHeaders(req, res);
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
      if (req.method !== 'GET' && req.method !== 'HEAD')
        return send(res, 405, '{"error":"GET only"}');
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
      if (!mayRead(pagesOf(book, req), url.pathname)) return send(res, 403, JSON.stringify({ ok: false, error: 'Not one of your pages.' }));
      // await, because a read route may be async too — /api/history reads the log.
      // Without this the handler's Promise was JSON.stringify'd, which is "{}".
      const payload = await route(book, url.searchParams, req);
      if (url.pathname === '/api/bootstrap') res.setHeader('Cache-Control', 'private, no-store');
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
      const body = await readBody(req);
      // Read, decide and write under one lock, so a second save waits for the first and
      // works from the book the first one left. The re-plan PREVIEW stays outside it: it
      // writes nothing, and holding every save behind a seven-second solve would be worse
      // than the race. Its Apply is checked against the book's version instead.
      const locked = url.pathname === '/api/replan' ? fn => fn() : store.lock;
      const out = await locked(async () => {
        const book = await store.get();
        const pages = pagesOf(book, req), lacking = access.lacks(pages, url.pathname.replace('/api/', ''), body);
        if (lacking) return { status: 403, body: { ok: false, readonly: true, error: noEdit(lacking) } };
        // req too: the re-plan stash is kept per signed-in person, so both halves of the
        // preview/apply pair know whose preview it is. Every other action ignores it.
        const result = await action(book, body, req);
        // A change is written to the source before anything is reported as done, so a
        // failed write can never leave the app showing a state the sheet does not have.
        if (result.ok && result.change) {
          await store.write(result.change, { action: url.pathname.replace('/api/', ''),
                                             summary: describe(url.pathname, result),
                                             by: req.googleUser ? req.googleUser.email
                                               : (req.plannerUser && req.plannerUser.login) || '',
                                             revert: result.revert });
          const next = await store.get(true);
          result.boot = bootFor(next, req);
          if (access.sees(pagesOf(next, req), 'team'))
            result.schedule = api.schedule(next, { mode: body.mode, from: body.from, to: body.to });
        }
        return { status: result.denied ? 403 : 200, body: result };
      });
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      res.setHeader('server-timing', `app;dur=${ms.toFixed(1)}`);
      return send(res, out.status, JSON.stringify(out.body));
    }
    // static client
    // A read-only instance IS the engineer view, so it serves that page at every path.
    // Otherwise '/' handed back the full app — writes refused, but Projects, Analysis,
    // Re-plan and History all still on screen, which is not what "view-only" means to
    // the person opening the link.
    let p = url.pathname === '/' ? '/index.html' : url.pathname;
    if ((p === '/index.html' || p === '/view.html') && !canEditAny(await pagesNow(req))) p = '/view.html';
    if (p.includes('..')) return send(res, 400, '{"error":"bad path"}');
    const file = path.join(__dirname, 'public', p);
    // isFile(), not existsSync(): a directory (/fonts/, /login/) exists and then failed in
    // readFileSync with EISDIR — a 500 for what is simply a path with nothing at it.
    let st = null;
    try { st = fs.statSync(file); } catch (e) { st = null; }
    if (!st || !st.isFile()) return send(res, 404, '{"error":"not found"}');
    sendFile(req, res, file);
  } catch (e) {
    send(res, (e && e.status) || 500, JSON.stringify({ error: String((e && e.message) || e) }));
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

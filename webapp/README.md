# Loc Prod Planner — web app (new)

The second app. The Apps Script version stays live and untouched; this exists so the
lead can compare, and because Apps Script has a floor of about a second per
interaction that no amount of tuning gets under.

## Why it is fast

Measured on the validation book, warm:

| | Apps Script | here |
|---|---|---|
| bootstrap | ~1 s | 0.2 ms server, 0.6 ms round trip |
| schedule | ~1 s | 0.9 ms |
| analysis | ~1 s | 1.6 ms |
| switching views | a round trip | no request at all |

Not because the code is cleverer — it is the same engine. The Apps Script version
spends ~300 ms on the sandboxed-iframe RPC and 150-250 ms on each of three or four
`SpreadsheetApp` reads before any of our code runs. Here the book is already in memory.

## Shape

    core/engine.js        the scheduler — ONE copy, shared with the Apps Script app
    webapp/store.js       in-memory book, TTL refresh, invalidated on write
    webapp/sources/       where the book comes from: fixture today, sheets next
    webapp/api.js         read models — pure functions of a book, no HTTP, no Google
    webapp/server.js      routes + static files, no npm dependencies
    webapp/public/        the client

Sheets stays the system of record. It is not our cache — it is the thing the team can
open and repair by hand, which has rescued this project more than once (HANDOFF §8).
We read it, write back to it, and never become the only place the truth lives.

The engine is NOT copied. `core/engine.js` evaluates the same `.gs` sources the Apps
Script app runs, so the two cannot give different answers. Every drift bug in this
project came from a second copy of something.

## Running it

    node webapp/server.js            # http://localhost:8127, fixture data
    PLANNER_SEARCH=5000 node webapp/server.js    # deeper re-plan search

Against the real spreadsheet:

    GOOGLE_APPLICATION_CREDENTIALS=~/.config/loc-prod-planner/key.json \
    PLANNER_SHEET_ID=<the long id in the sheet URL> \
    PLANNER_SOURCE=sheets \
    node webapp/server.js

### Who sees and changes what: by permission, page by page

Everyone uses one instance and one link. The server looks up the signed-in person on the sheet
(`pagesFor` in `access.js`) and gives them `edit`, `view` or `no` on each of the four pages, from
their row on the Access tab or, for an engineer (the Engineers tab's `email` column), the
engineers' own set. What goes in the cells is in `deploy/GOOGLE-LOGIN.md`.

**The server enforces it**, and the page only follows: a change is refused unless the person edits
the page it belongs to, data for a hidden page is not sent, and someone who only looks at
Technical Team gets its Schedule alone. Deleting a project needs Overview Calendar or Technical
Team; undoing a change in History needs Technical Team and the page the change was made on.

Whoever edits at least one page is served `index.html`, everyone else `view.html`. It is the same
`app.js` and `pages.js` with editing off where it is not theirs, not a second hand-written page,
because a second page drifts from the first.

This needs a sign-in in front (Google, or Lokal on the local copy). With none, the app cannot tell
who anyone is and lets them edit.

The separate read-only instance is no longer used (Tara, 2026-12-22). `PLANNER_READONLY=1` still
exists and is handy for looking at the live book locally with every write route answering 403.

### Running the write-path tests

These WRITE, so they use a throwaway spreadsheet of their own and refuse to run against
the production one:

    GOOGLE_APPLICATION_CREDENTIALS=~/.config/loc-prod-planner/key.json \
    PLANNER_TEST_SHEET_ID=14Pl-qbFUPNKrlWjl9nTCF_0oFwPEgRuUu_5zh_A92v8 \
    node test/sheets_write.test.js

`node tools/seed_test_sheet.js` resets that sheet. Without `PLANNER_TEST_SHEET_ID` the
suite skips, so `for t in test/*.test.js; do node "$t"; done` still works anywhere.

Check the credentials first — this reads only, so it is safe on a live sheet:

    GOOGLE_APPLICATION_CREDENTIALS=... PLANNER_SHEET_ID=... \
    node tools/check_sheets_access.js

The service account needs Editor on the spreadsheet to write. Point it at a COPY
while the Apps Script app is still in use: two apps writing one sheet will fight.

Columns are mapped by HEADER NAME, not position, so a sheet that predates the Atmos
and Recordist-pick-2 columns still reads, and a column inserted by hand does not
silently re-point every field after it.

## Actions

Each is a pure function of the book returning a CHANGE SET — rows to supersede, rows
to append. The store applies it to whichever source is configured, so they test
without HTTP or Google (`test/webapp.test.js`).

    POST /api/reassign      drag a week; omit `confirmed` for a preview + warnings
    POST /api/undo          give a hand-placed week back to the tool
    POST /api/save-project  add or edit; `dry_run` for availability only
    POST /api/set-status    mark a project Complete, or reopen it
    POST /api/replan        preview a re-solve; returns a token, never the plan
    POST /api/replan-apply  apply the previewed plan, by token
    POST /api/rollback      undo the most recent change
    GET  /api/history       the log; ?event=N for what one change did
    GET  /api/report        completed work; ?month=YYYY-MM

Nothing is deleted. A row that stops being true is superseded and stays as history.

Every change writes an entry to a `History` tab — when, what, and the row numbers it
wrote and retired. The superseded rows alone say WHAT changed but not when, and 44
rows retired by one re-plan are indistinguishable from 44 unrelated edits; the event
ties them together. The tab is created on first write, so a sheet that predates this
keeps working and simply has an empty log.

Rollback undoes the MOST RECENT entry only: it retires what that change wrote and
revives what it retired. Undoing an earlier one would bring back rows that later
changes have moved past, producing a schedule that never existed.

A write returns fresh `boot` and `schedule` in the SAME response. Re-asking after a
write is what made the old app feel slow, and a separate re-read is also how it kept
showing the previous plan three times over.

## The search

Apps Script capped execution at six minutes and every solve blocked the user, so the
engine settled for 200 shuffled orderings. Measured through a re-plan on an
incrementally built book:

| restarts | time | overlapped | spread | peak |
|---|---|---|---|---|
| 202 | 1.4s | 2 | 5 | 19 |
| 1000 | 7.0s | 2 | **1** | **17** |
| 5000 | 34.5s | 2 | 1 | 17 |

A thousand is worth having; five thousand is the same plan for five times the wait. So
the default is 1000, set by `PLANNER_SEARCH`, and it runs on a worker thread — a grid
request measured 0.9ms while a 3.5s search was in flight.

## Complete

Marking a project complete is a LABEL, not a deletion and not a supersede. Its bookings
stay live — the work happened and occupied those weeks, and the schedule should keep
saying so. What changes is that it drops out of the Projects list, is counted apart in
the header, and re-plan leaves it alone via the `locked` mechanism that already exists.

Two columns on the Projects tab, `Status` and `Completed`, appended AFTER `Locked` so
the Apps Script app's positional columns are undisturbed. That app creates them and
ignores them; only the web app reads them.

## The monthly report

Keyed on the COMPLETED date, never the deadline. A job can be delivered early or late,
and the report is about the month it was signed off in. A project with no completion
date does not appear at all — nothing is inferred from a deadline having passed.

Weeks are booked-row weeks, the same unit the schedule and Analysis use, so the three
reconcile. An engineer who did two phases on one project counts once under Projects and
for both phases under Weeks.

Built to be printed: the nav and controls drop out, and it lays out as a document.

## Done since this was written

- `sources/sheets.js` — reads and writes the real spreadsheet through a service account
  (a key file locally, the platform's own identity on Cloud Run).
- Sign-in. Google on the Cloud Run copy, Lokal on the local one, one link for everyone;
  the sheet's Access and Engineers tabs decide who edits and who sees the read-only view
  (`deploy/GOOGLE-LOGIN.md`, `deploy/ACCESS-AND-LIMITS-UPDATE.md`).
- The separate read-only site is gone: who can edit is decided by permission.

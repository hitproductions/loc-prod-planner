# Which sheet is which

Decided 2026-08-31: **the copy is the real book.**

| | id | holds |
|---|---|---|
| `Loc Prod Planner Base for webapp` | `1_9A1gzFlr8xOkmmzRdH75JBS5KmkqEoS0lLO3GWOGiQ` | THE BOOK |
| its bound script | `1VuzPgXblusJLEhygMDkoT7VPt1H3j8X9KlCCRh6-jSRA5fG0KRfL09Km` | the sheet menu only |
| `Loc Prod Planner Base` (original) | script `1b5RDT0UhuHkvmUnlICT3lOpVhwgvBUmX_6KvWbnwbNSeHoZjVAkqIgwu` | **retired — do not push** |
| `Loc Prod Planner — TEST SHEET (safe to delete)` | `14Pl-qbFUPNKrlWjl9nTCF_0oFwPEgRuUu_5zh_A92v8` | throwaway, for `test/sheets_write.test.js` |

## How this happened

Duplicating a sheet duplicates its bound Apps Script. So the copy, made as a sandbox
for the web app, quietly became a second full installation of the Apps Script app
pointing at different data. Every deploy from v73 to v77 went to the ORIGINAL's script
(`1b5RDT0UhuHkvmUnlICT3lOpVhwgvBUmX_6KvWbnwbNSeHoZjVAkqIgwu`), while the copy — the
one actually in use — kept an older build with the untrimmed menu.

The hazard was not the stale menu. It was that running **Set up sheets** from that old
build rebuilds the tabs from ITS `P_HEADERS`, which would have wiped the `Status` and
`Completed` columns the web app had just created.

## The test sheet

`test/sheets_write.test.js` writes, so it has a spreadsheet of its own — created
2026-08-31, owned by Tara, shared with `planner-app@loc-prod-planner.iam.gserviceaccount.com`
as writer. `tools/seed_test_sheet.js` resets it, and the suite reseeds before and after
so a failed run cannot leave it half-written.

The suite compares its id against the production one and **exits 1 rather than run**, so
a mistyped environment variable cannot point a writing test at the real book.

It is disposable. If it is deleted, make another, share it with the service account,
seed it, and set `PLANNER_TEST_SHEET_ID`.

## Tabs the app maintains itself

`Projects` gains `Status` and `Completed` on demand (`ensureProjectColumns`), and the
`History` tab is created and widened by `ensureEventsTab`. Both work by HEADER NAME, so
a missing column is not an error — it is a value written into a column nothing reads,
which is the worst kind of failure. Hence the on-demand creation.

`History` headers, as of 2026-08-31: `at`, `action`, `summary`, `superseded`,
`appended`, `revert`. The `revert` column was added to the live sheet on 2026-08-31
with Tara's approval; the 13 entries that predate it have it blank and roll back the way
they always did (rows only, no project-row restore).

## The rule

One book, one script. If a sheet is ever copied again, delete the copy's bound script
immediately unless it is deliberately becoming the new home — a live second copy of the
app pointing at different data is the same shape as the old `lean-rule-wip` folder (now the `lean-rule-wip-archive` tag), but worse, because
that one at least could not run.

## Deploying — and why there is no deployment

The Apps Script project on the copy exists for the SHEET MENU, not for a web app. Menu
functions are container-bound and run from the latest PUSHED code, so `clasp push` is
the whole deployment story:

    cd appsscript && npx clasp push --force

`doGet` and the HTML views are still in the project but are never reached, because no
web app deployment exists — the Node app replaced that UI. Creating one would publish a
second, slower interface onto the same book, which is what the new app was built to get
away from.

The original sheet's deployment is still live at its old URL, still served by the
Apps Script UI, and now reads a book nobody updates. Anyone holding that bookmark is
looking at an abandoned schedule.

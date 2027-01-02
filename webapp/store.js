// The read model, and the only thing that knows where the data lives.
//
// The whole point of the new app is that a request does NOT go to Google. The book is
// held in memory, served from there, and refreshed on a timer or when we write. That
// is what buys the speed: the Apps Script app spends ~150-250ms per SpreadsheetApp
// read and makes three or four of them per request, before any of our code runs.
//
// Sheets stays the system of record. It is not a cache of ours — it is the thing the
// team can open and repair by hand when something goes wrong, which has rescued this
// project more than once (HANDOFF §8). We read it, we write back to it, and we never
// become the only place the truth lives.

const SOURCES = {};

// A source supplies { engineers, projects, bookings } and accepts writes. Two exist:
// `fixture` (the validation book, no credentials, used for development and tests) and
// `sheets` (the real spreadsheet). Registering rather than importing keeps the server
// from depending on Google at all until it is actually pointed at a sheet.
function register(name, source) { SOURCES[name] = source; }

function createStore(sourceName, opts) {
  const source = SOURCES[sourceName];
  if (!source) throw new Error(`Unknown data source "${sourceName}". Registered: ${Object.keys(SOURCES).join(', ') || 'none'}`);
  const ttlMs = (opts && opts.ttlMs) != null ? opts.ttlMs : 30000;

  let book = null;

  let events = null, eventsAt = 0;
  let loadedAt = 0;
  let inflight = null;
  let writes = 0;          // bumped by every write, so a read that straddles one is thrown away
  // Bumped on every load and every write. A re-plan is previewed against one book and
  // applied against whatever the book is by then — if those differ, the plan the user
  // agreed to is not the plan that would land, and applying it anyway is how you get a
  // schedule nobody chose.
  let version = 0;

  // Saves one at a time. Each save reads the book, works out a change and writes it; two
  // running side by side both read the same book, so two new projects took the same row
  // and two rollbacks both undid "the last change". The app runs as one instance
  // (deploy/cloudrun.sh --max-instances 1), so a lock in memory covers every writer.
  // (Reviewed 2027-01-02.)
  let tail = Promise.resolve();
  function lock(fn) {
    const run = tail.then(() => fn());
    tail = run.catch(() => {});      // one failed save must not block the next
    return run;
  }

  // One refresh at a time. Without this a burst of requests on a cold store each start
  // their own read of the same spreadsheet.
  async function load() {
    if (inflight) return inflight;
    const mine = (async () => {
      const gen = writes;
      const fresh = await source.read();
      // A write landed while this read was in flight, so what it read is already old.
      // Read again rather than hand the next save the book from before the last one.
      if (gen !== writes) { if (inflight === mine) inflight = null; return load(); }
      book = fresh;
      loadedAt = Date.now();
      version++;
      if (inflight === mine) inflight = null;
      return book;
    })().catch(e => { if (inflight === mine) inflight = null; throw e; });
    inflight = mine;
    return inflight;
  }

  return {
    name: sourceName,
    lock,
    // `force` skips the TTL — used after a write, and by an explicit Refresh.
    async get(force) {
      if (force || !book || Date.now() - loadedAt > ttlMs) await load();
      return book;
    },
    // Writes go to the source first and only then invalidate, so a failed write can
    // never leave the app showing a change the spreadsheet does not have.
    //
    // The event is recorded AFTER the write succeeds and never blocks it: a log that
    // could fail a real change would be worse than no log. If the log write throws, the
    // schedule is still correct and one entry is missing, which is the right way round.
    async write(change, meta) {
      const result = await source.write(change);
      // A value with nowhere to go means the sheet is missing a column. The source reports
      // it; nobody showed it. Logged here so a silent skip can be seen in the container log
      // (the heal list in sheets.js MANAGED_COLUMNS is what stops it happening at all).
      if (result && Array.isArray(result.skipped_columns) && result.skipped_columns.length) {
        console.warn('the sheet has no column for: ' + result.skipped_columns.join(', ') +
                     ' — those values were not written');
      }
      book = null;
      writes++;
      inflight = null;    // a read started before this write must not become the book
      events = null;      // an entry is about to be appended
      version++;
      if (meta && source.appendEvent) {
        try {
          await source.appendEvent({
            at: new Date(Date.now() - new Date().getTimezoneOffset() * 60000)
              .toISOString().slice(0, 19).replace('T', ' '),
            action: meta.action || 'change',
            summary: meta.summary || '',
            by: meta.by || '',
            superseded: (change.supersede || []).join(','),
            appended: (result.appended_rows || []).join(','),
            // What a rollback needs to put a project row back. Row numbers alone
            // cannot say "and it was not cancelled before this".
            revert: meta.revert ? JSON.stringify(meta.revert) : '',
          });
        } catch (e) {
          console.error('change applied, log entry failed: ' + (e && e.message));
        }
      }
      return result;
    },
    // Cached on the same terms as the book. Every /api/history request used to read
    // the log from Google -- and the History page reads it again for each event you
    // open, so browsing three entries cost four round trips. The log only grows when
    // we append, and write() clears this straight after doing so; a change made by
    // somebody else shows up within the TTL, exactly like a change to the book.
    async events(force) {
      if (!source.readEvents) return [];
      if (!force && events && Date.now() - eventsAt <= ttlMs) return events;
      events = await source.readEvents();
      eventsAt = Date.now();
      return events;
    },
    version() { return version; },
    stats() {
      return { source: sourceName, version, loaded_at: loadedAt || null,
               age_ms: loadedAt ? Date.now() - loadedAt : null,
               ttl_ms: ttlMs, rows: book ? book.bookings.length : 0 };
    },
  };
}

module.exports = { register, createStore };

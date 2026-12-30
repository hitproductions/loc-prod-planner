// Who may see and change which page (Rudolf's list, 2026-12-29).
//
// The Access tab has one row per person: `email`, `role`, and one column per page, headed as
// the page is. In a page column, `edit` lets them change it, `no` hides it, and anything else
// they can only look at -- so a typo can never let someone change something. A blank page column
// takes the row's role. A row with no page column filled is what it always was: blank or `edit`
// is the whole planner, anything else is all of it to look at.
//
// `engineers` in the email column is a row for every engineer. Without one they get what Rudolf
// listed: the calendar, the schedule and the weekly dates to look at, and no Creative Leads.
const COLUMNS = { calendar: 'Overview Calendar', team: 'Technical Team', creative: 'Creative Leads', weekly: 'Weekly Due Dates' };
const PAGES = Object.keys(COLUMNS);
const all = level => Object.fromEntries(PAGES.map(k => [k, level]));
const ENGINEERS = { calendar: 'view', team: 'view', creative: 'no', weekly: 'view' };
const level = v => v === 'edit' ? 'edit' : /^(no|none|hide|hidden|-|\u2013|\u2014)$/.test(v) ? 'no' : 'view';

// The tab's rows, given a reader that finds a cell by its column's heading. `access` and
// `viewers` are the rows with a role only; `pages` holds the rows that name pages.
function readAccess(rows, cell) {
  const access = [], viewers = [], pages = {};
  const text = (row, name) => String(cell(row, name) == null ? '' : cell(row, name)).trim().toLowerCase();
  rows.forEach(row => {
    const email = text(row, 'email'), role = text(row, 'role');
    if (!email) return;
    const cells = PAGES.map(k => [k, text(row, COLUMNS[k])]);
    if (cells.some(([, v]) => v)) pages[email] = Object.fromEntries(cells.map(([k, v]) => [k, v ? level(v) : role ? level(role) : 'no']));
    else if (email !== 'engineers') (!role || role === 'edit' ? access : viewers).push(email);
  });
  return { access, viewers, pages };
}

const isEngineer = (book, email) => !!email &&
  (book.engineers || []).some(e => String(e.email || '').trim().toLowerCase() === email);

// What one person may do, as { calendar, team, creative, weekly } of 'edit', 'view' or 'no'.
// Their own row of pages comes first, then being an engineer, then their role. With no Access
// tab, and for a sign-in that carries no email, everyone but an engineer has the whole planner.
function pagesFor(book, email) {
  if (!email) return all('edit');
  const own = book.pages || {};
  if (own[email]) return own[email];
  if (isEngineer(book, email)) return own.engineers || ENGINEERS;
  if ((book.viewers || []).includes(email)) return all('view');
  return !Array.isArray(book.access) || book.access.includes(email) ? all('edit') : all('no');
}

const sees = (pages, k) => pages[k] !== 'no', edits = (pages, k) => pages[k] === 'edit';
const any = (pages, test) => PAGES.some(k => test(pages, k));

// The page each change belongs to. Whatever is not named here is Technical Team's.
const PAGE_OF = { 'save-overview': 'calendar', 'set-timeoff': 'calendar', 'set-creative': 'creative', 'set-deliverable': 'weekly' };
const pageOf = action => PAGE_OF[action] || 'team';
// The page someone lacks for a change, or null. Deleting a project is on the calendar too, so
// either page will do for that; every other change of status is Technical Team's.
function lacks(pages, action, body) {
  const page = pageOf(action);
  if (edits(pages, page)) return null;
  if (action === 'set-status' && body && body.status === 'Cancelled' && edits(pages, 'calendar')) return null;
  return page;
}

module.exports = { COLUMNS, PAGES, all, readAccess, isEngineer, pagesFor, sees, edits, any, pageOf, lacks };

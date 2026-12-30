// The Localization Prod Planner blueprint's pages (Tara, 2026-12-22): Overview Calendar,
// Creative Leads and Weekly Due Dates, plus the "Needs engineers" list at the top of
// Technical Team, which is the planner as it was. A project is added once, on the calendar,
// and is on every page from then on because every page draws from the same BOOT.projects.
//
// Loaded before app.js, whose helpers (esc, $, post, dateBox, paint...) it uses at run time.

const TEAM_VIEWS = ['schedule', 'projects', 'analysis', 'replan', 'report', 'history'];
const PAGE_OF = v => TEAM_VIEWS.includes(v) ? 'team' : v;
const BP_PH = [['pre', 'Pre-production', null], ['dub', 'Recording', 'Dub'], ['edit', 'Editing', 'Edit'], ['mix', 'Mixing', 'Mix']];
const BP_WEEKS = 52, BP_DAY = 86400000;
const bpT = iso => Date.parse(iso + 'T00:00:00Z'), bpI = t => new Date(t).toISOString().slice(0, 10);
const bpMon = t => t - ((new Date(t).getUTCDay() + 6) % 7) * BP_DAY;
const bpDm = iso => { const d = new Date(bpT(iso)); return d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()]; };
const bpRange = (a, b) => a === b ? bpDm(a) : a.slice(0, 7) === b.slice(0, 7) ? `${+a.slice(8)}\u2013${bpDm(b)}` : `${bpDm(a)} \u2013 ${bpDm(b)}`;
const BP_X = '<svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true"><path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" stroke-width="1.6"/></svg>';
const bpArrow = d => `<svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true"><path d="${d < 0 ? 'M8 1L3 6l5 5' : 'M4 1l5 5-5 5'}" fill="none" stroke="currentColor" stroke-width="1.7"/></svg>`;
// The bin beside a project's name on the calendar: only a planner, and only a project still running.
const bpBin = p => READONLY || p.status ? '' : `<button type="button" class="bp-bin noprint" data-del="${esc(p.title)}" title="Delete" aria-label="Delete ${esc(p.title)}">` +
  '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M2 4h12M6 4V2h4v2M3.5 4l.7 10h7.6l.7-10M6.5 6.5v5M9.5 6.5v5" fill="none" stroke="currentColor" stroke-width="1.3"/></svg></button>';
const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTH_FULL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const BP = { view: 'year', fit: false, from: null, month: null, hot: null, scroll: null,
  past: false, open: null, draft: null, base: '', rows: {}, errs: null, wd: 'week', week: null, allQueue: false };

// ---- what a project looks like to these pages
const bpToday = () => BOOT.today;
const bpDates = (p, k) => k === 'pre' ? { from: p.pre_from, to: p.pre_to } : (p.dates && p.dates[k]) || { from: '', to: '' };
const bpPhases = p => BP_PH.map(([k, label, ph]) => ({ k, label, ph, ...bpDates(p, k) })).filter(x => x.from && x.to);
// Who is on a phase, in the order they work on it. An older combined row counts for both.
function bpWho(p, ph) {
  if (!ph) return [];
  return [...new Set(p.rows.filter(r => r.phase.split('+').includes(ph))
    .sort((a, b) => a.start.localeCompare(b.start)).map(r => r.engineer))];
}
const byDue = (a, b) => String(a.deadline || '9999').localeCompare(String(b.deadline || '9999')) || a.title.localeCompare(b.title);
const bpCurrent = p => !p.status && (!p.deadline || p.deadline >= BOOT.today_week);
// Every date the project hands something in, in order; the last is its deadline.
const bpSubs = p => p.submissions || [];
const subName = s => s.name || 'Submission';
const epsText = x => !x.from ? '' : String(x.from) === String(x.to) ? 'Ep ' + x.from : `Eps ${x.from}\u2013${x.to}`;
// Script due dates, kept on Creative Leads and shown on Weekly Due Dates.
const scriptDue = p => [['dub_linguist', 'Dub script'], ['sub_linguist', 'Sub script']].flatMap(([k, name]) =>
  p[k].filter(x => x.due).map(x => ({ date: x.due, name, note: [epsText(x), x.name].filter(Boolean).join(' \u00b7 ') })))
  .concat(p.lyricist_due ? [{ date: p.lyricist_due, name: 'Lyrics', note: p.lyricist }] : []).sort((a, b) => a.date.localeCompare(b.date));
const bpWaiting = () => BOOT.projects.filter(p => p.needs.length && bpCurrent(p)).sort(byDue);
const bpFind = title => BOOT.projects.find(p => p.title === title);

// ---- who may do what: 'edit', 'view' or 'no' for each page, from the server, which enforces it
const PAGES = ['calendar', 'team', 'creative', 'weekly'];
const canSee = page => !BOOT.pages || BOOT.pages[page] !== 'no';
const canEdit = page => !window.READONLY && (!BOOT.pages || BOOT.pages[page] === 'edit');
// Of Technical Team, someone who cannot change it is only shown the Schedule.
function allowed(view) {
  const page = PAGE_OF(view);
  if (canSee(page)) return page === 'team' && !canEdit('team') ? 'schedule' : view;
  const first = PAGES.find(canSee) || 'calendar';
  return first === 'team' ? 'schedule' : first;
}
// Links to other pages, without the ones this person could do nothing with.
const linksFor = (...links) => links.filter(([ok]) => ok).map(([, ...link]) => link);

// ---- navigation
function goTo(view) {
  if ($('toast')) $('toast').innerHTML = '';
  VIEW = view;
  paint();
}
function paintNav() {
  const page = PAGE_OF(VIEW);
  const counts = { team: canEdit('team') ? bpWaiting().length : 0, creative: canEdit('creative') ? BOOT.projects.filter(p => bpCurrent(p) && !p.director).length : 0 };
  document.querySelectorAll('.nav button').forEach(b => {
    b.hidden = !canSee(b.dataset.page);
    b.classList.toggle('on', b.dataset.page === page);
    if (b.dataset.page === page) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    const n = counts[b.dataset.page] || 0;
    b.innerHTML = esc(b.dataset.label) + (n ? `<span class="n" title="${b.dataset.page === 'team' ? 'Waiting for engineers' : 'Waiting for a director'}">${n}</span>` : '');
  });
  const nav = document.querySelector('.nav'), cur = nav && nav.querySelector('.on');   // on a phone the tabs scroll
  if (cur && nav.scrollWidth > nav.clientWidth) nav.scrollLeft = cur.offsetLeft - nav.offsetLeft - 20;
  const sub = $('subnav');
  if (sub) {
    sub.hidden = page !== 'team' || !canEdit('team');
    sub.querySelectorAll('button').forEach(b => {
      b.classList.toggle('on', b.dataset.view === VIEW);
      if (b.dataset.view === VIEW) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
  }
  // The page's name, for a screen reader and the browser tab.
  const on = document.querySelector('.nav [aria-current]'), at = sub && sub.querySelector('[aria-current]');
  const name = [on && on.dataset.label, page === 'team' && at && at.textContent].filter(Boolean).join(': ');
  $('pageName').textContent = name;
  document.title = name + ' \u2014 Loc Prod Planner';
}

// ---- where the keyboard was
// Every change redraws the page, which throws away the button that was just pressed. Someone using
// the keyboard is put back on the same button in the new page; a mouse needs none of this.
let KEYED = false, FOCUS = null;
const focusSig = el => {
  const data = [...el.attributes].filter(a => a.name.startsWith('data-') && a.name !== 'data-now').map(a => a.name + '=' + a.value).sort().join('&');
  return el.tagName + '|' + (el.id || data || el.textContent.trim());      // the words can change with the press, so they come last
};
const focusHome = el => ['view', 'topright'].find(id => $(id) && $(id).contains(el));
const focusPeers = (home, sig) => [...$(home).querySelectorAll('button,a[href],input,select,[tabindex]')].filter(x => focusSig(x) === sig);
document.addEventListener('keydown', () => { KEYED = true; }, true);
document.addEventListener('pointerdown', () => { KEYED = false; }, true);
document.addEventListener('focusin', e => {
  if (e.target.closest('dialog, #formHost, #toast')) return;      // where it came from is still the place to go back to
  const home = focusHome(e.target);
  if (!home) { FOCUS = null; return; }
  const sig = focusSig(e.target);
  FOCUS = { home, sig, n: focusPeers(home, sig).indexOf(e.target), view: VIEW };
});
function restoreFocus() {
  if (!KEYED || !FOCUS || (document.activeElement && document.activeElement !== document.body)) return;
  const peers = focusPeers(FOCUS.home, FOCUS.sig), el = peers[FOCUS.n] || peers[0];
  if (el && !el.disabled) el.focus({ preventScroll: true });
  // The button is gone, or this is another page: start from the top of this one.
  else if (FOCUS.view !== VIEW || !el) $('pageName').focus({ preventScroll: true });
}
function wireNav() {
  document.querySelectorAll('.nav button').forEach(b => b.addEventListener('click', () => leaveForm(() => goTo(b.dataset.page === 'team' ? 'schedule' : b.dataset.page))));
  document.querySelectorAll('#subnav button').forEach(b => b.addEventListener('click', () => leaveForm(() => goTo(b.dataset.view))));
}

// ---- a short message with somewhere to go next
let BP_TOAST = null;
// `notes` are clashes the planner saved anyway: they stay up until someone closes them.
function toast(text, links, notes, bad) {
  let el = $('toast');
  if (!el) { el = document.createElement('div'); el.id = 'toast'; document.body.appendChild(el); }
  clearTimeout(BP_TOAST);
  el.setAttribute('role', bad ? 'alert' : 'status');
  const warn = bad || (notes || []).length;
  el.innerHTML = `<div class="bp-toast${warn ? ' warn' : ''}"><span>${esc(text)}${(notes || []).map(n => `<b>${esc(n)}</b>`).join('')}</span>${(links || []).map((l, i) => `<button type="button" data-i="${i}">${esc(l[0])}</button>`).join('')}${warn ? `<button type="button" class="tx" aria-label="Close">${BP_X}</button>` : ''}</div>`;
  el.querySelectorAll('button').forEach(b => b.addEventListener('click', () => { el.innerHTML = ''; if (b.dataset.i) links[+b.dataset.i][1](); }));
  if (!warn) BP_TOAST = setTimeout(() => { el.innerHTML = ''; }, 9000);
}
// Something did not save: it stays up until it is closed.
function oops(text) { toast(text || 'That did not save. Try again.', null, null, true); }
// A yes-or-no question. The first line is the question, the rest say what follows from it.
// `careful` puts the keyboard on the answer that changes nothing.
function ask(question, lines, yes, no, careful) {
  return new Promise(done => {
    const d = document.createElement('dialog');
    d.className = 'bp-sure';
    d.setAttribute('aria-labelledby', 'sureQ');
    d.innerHTML = `<form method="dialog"><h2 id="sureQ">${esc(question)}</h2>${lines.map(x => `<p>${esc(x)}</p>`).join('')}` +
      `<footer><button class="btn primary" value="yes">${esc(yes)}</button><button class="btn" value="no">${esc(no || 'Cancel')}</button></footer></form>`;
    document.body.appendChild(d);
    d.addEventListener('close', () => { d.remove(); done(d.returnValue === 'yes'); });
    d.returnValue = 'no';
    d.showModal();
    d.querySelector(careful ? '[value=no]' : '[value=yes]').focus();
  });
}
// Deleting is offered in three places, and says the same thing in all of them. No row is ever
// removed: the project is marked Cancelled in the sheet, and can be brought back.
const askDelete = (title, typed) => ask(`Delete ${title}?`,
  [...(typed ? ['What you changed in this form is not saved.'] : []),
    'Its weeks go back to the engineers holding them and it leaves every page.',
    canEdit('team') ? 'It stays in the sheet, marked Cancelled. To bring it back: Technical Team, Projects, Show closed. Its engineers are then assigned again.'
      : 'It stays in the sheet, marked Cancelled. Someone who can change Technical Team can bring it back, and its engineers are then assigned again.'],
  'Delete', 'Keep project', true);
function took(r) {
  if (r.boot) BOOT = r.boot;
  if (r.schedule) SCHED = r.schedule;
  ANALYSIS = null; REPORT = null; HISTORY = null; OPENED = null;
}
// Puts each error beside the box it is about, marks the box, and moves to the first. `find` turns
// the server's name for a box into the box; what has no box is listed at the bottom.
function showErrors(root, r, find) {
  clearErrors(root);
  const rest = [], hit = [];
  errorList(r).forEach(text => {
    const key = r.at && r.at[text], el = key && find(key);
    if (!el) { rest.push(text); return; }
    const row = el.closest('.sr,.bp-to,.er,.e1,.f') || el, id = 'err' + hit.length;
    let after = row;
    // The phase rows are one grid of three columns: the message goes under the whole row.
    const grid = el.closest('.bp-ph');
    if (grid) { const kids = [...grid.children].filter(x => !x.classList.contains('bp-fe')), i = kids.indexOf(el.closest('.dbox')); after = kids[i - i % 3 + 2]; }
    while (after.nextElementSibling && after.nextElementSibling.classList.contains('bp-fe')) after = after.nextElementSibling;
    if (row.classList.contains('f')) row.insertAdjacentHTML('beforeend', `<div class="bp-fe" id="${id}">${esc(text)}</div>`);
    else after.insertAdjacentHTML('afterend', `<div class="bp-fe" id="${id}">${esc(text)}</div>`);
    el.classList.add('bad'); el.setAttribute('aria-invalid', 'true'); el.setAttribute('aria-describedby', id);
    hit.push(el);
    // Gone as soon as the box is corrected.
    el.addEventListener('input', () => { el.classList.remove('bad'); el.removeAttribute('aria-invalid'); el.removeAttribute('aria-describedby'); const m = root.querySelector('#' + id); if (m) m.remove(); }, { once: true });
  });
  root.querySelector('.bp-errs').innerHTML = rest.map(x => `<div>${esc(x)}</div>`).join('');
  const first = hit.sort((a, b) => a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1)[0];
  if (first) first.focus(); else root.querySelector('.bp-errs').scrollIntoView({ block: 'nearest' });
}
function clearErrors(root) {
  root.querySelectorAll('.bp-fe').forEach(x => x.remove());
  root.querySelectorAll('[aria-invalid]').forEach(x => { x.classList.remove('bad'); x.removeAttribute('aria-invalid'); x.removeAttribute('aria-describedby'); });
  root.querySelector('.bp-errs').innerHTML = '';
}
const errorList = r => (r.errors && r.errors.length ? r.errors : [r.error || 'That did not save. Try again.']);

// ---------------------------------------------------------------- Overview Calendar

const bpFrom = () => BP.from == null ? bpMon(bpT(bpToday())) - 4 * 7 * BP_DAY : BP.from;

function renderCalendar() {
  const seg = (v, t) => `<button class="btn small${BP.view === v ? ' on' : ''}" data-cal="${v}" aria-pressed="${BP.view === v}">${t}</button>`;
  let h = `<div class="bp-bar"><div class="bp-seg">${seg('year', '1 Year')}${seg('month', 'Monthly')}</div>`;
  if (BP.view === 'year') {
    h += `<button class="btn small" data-shift="-13" aria-label="Earlier weeks">${bpArrow(-1)}</button>` +
      '<button class="btn small" data-shift="0">This week</button>' +
      `<button class="btn small" data-shift="13" aria-label="Later weeks">${bpArrow(1)}</button>` +
      `<button class="btn small${BP.fit ? ' on' : ''}" data-fit aria-pressed="${BP.fit}">Fit whole year</button>`;
  } else {
    const [y, m] = bpMonth();
    h += `<button class="btn small" data-month="-1" aria-label="Previous month">${bpArrow(-1)}</button><b class="bp-when">${MONTH_FULL[m]} ${y}</b>` +
      `<button class="btn small" data-month="1" aria-label="Next month">${bpArrow(1)}</button>`;
  }
  h += '<div class="bp-key">' + BP_PH.map(([k, t]) => `<span><i class="bp-${k}"></i>${t}</span>`).join('') + '<span><i class="bp-duek"></i>Submission</span></div><div class="spacer"></div>';
  if (!READONLY) h += '<button class="btn small" id="calOff">Leave &amp; holidays</button><button class="btn small primary" id="calAdd">+ Add project</button>';
  return h + '</div>' + (BP.view === 'year' ? calendarYear() : calendarMonth());
}

// Bars sit in whole weeks, as the tracker's cells do. Two phases sharing a week stack.
function lanes(items) {
  const ends = [];
  items.forEach(x => {
    let i = ends.findIndex(e => e <= x.a + 1e-6);
    if (i < 0) { i = ends.length; ends.push(0); }
    ends[i] = x.z; x.lane = i;
  });
  return Math.max(1, ends.length);
}

function calendarYear() {
  const w0 = bpFrom(), end = w0 + BP_WEEKS * 7 * BP_DAY, nowW = bpMon(bpT(bpToday()));
  const col = t => (t - w0) / (7 * BP_DAY);                       // weeks from the left edge
  const pc = n => (n / BP_WEEKS * 100).toFixed(3) + '%';
  let lift = 0;                                                  // room for the director above the bars
  const topOf = x => lift + (BP.fit ? 6 : 7) + x.lane * (BP.fit ? 24 : 38);
  const at = x => `left:${pc(x.a)};width:${pc(x.z - x.a)};top:${topOf(x)}px`;
  const clip = (from, to) => {
    const a = col(bpMon(bpT(from))), z = col(bpMon(bpT(to))) + 1;
    return z <= 0 || a >= BP_WEEKS ? null : { a: Math.max(0, a), z: Math.min(BP_WEEKS, z) };
  };
  const off = BOOT.timeoff || [], hols = off.filter(t => t.type === 'Holiday').map(t => ({ t, ...clip(t.from, t.to) })).filter(x => x.z);
  // Any week with a holiday in it is shaded top to bottom, behind the bars (2026-12-28).
  const holOf = i => hols.filter(x => x.a <= i && i < x.z).map(x => x.t.note || 'Holiday');
  let months = '', days = '', shade = '', said = false;
  for (let i = 0; i < BP_WEEKS;) {
    const d = new Date(w0 + i * 7 * BP_DAY); let j = i;
    while (j < BP_WEEKS && new Date(w0 + j * 7 * BP_DAY).getUTCMonth() === d.getUTCMonth()) j++;
    const year = j - i > 2 && (!BP.fit || (j - i > 3 && (!said || !d.getUTCMonth())));
    said = said || year;
    months += `<div class="m" style="left:${pc(i)};width:${pc(j - i)}">${MONTHS[d.getUTCMonth()]}${year ? ' ' + d.getUTCFullYear() : ''}</div>`;
    i = j;
  }
  for (let i = 0; i < BP_WEEKS; i++) {
    const a = w0 + i * 7 * BP_DAY, hol = holOf(i);
    if (hol.length) shade += `<div class="bp-hw" style="left:${pc(i)};width:${pc(1)}"></div>`;
    days += `<div class="d${a === nowW ? ' now' : ''}${hol.length ? ' hol' : ''}"${hol.length ? ` title="${esc(hol.join(', '))}"` : ''} style="left:${pc(i)};width:${pc(1)}">${new Date(a).getUTCDate()}\u2013${new Date(a + 6 * BP_DAY).getUTCDate()}</div>`;
  }
  const now = shade + (nowW >= w0 && nowW < end ? `<div class="bp-now" style="left:${pc(col(nowW))};width:${pc(1)}"></div>` : '');
  // Words that may not fit: the first one that does is kept (fitWords).
  const words = list => `data-w="${esc(JSON.stringify(list.filter(Boolean)))}"`;

  const leave = off.filter(t => t.type !== 'Holiday').map(t => ({ t, ...clip(t.from, t.to) })).filter(x => x.z);
  const leaveLanes = lanes(leave);
  const leaveRow = !leave.length ? '' : `<div class="bp-row thin"><div class="pin"><small>Leave</small></div><div class="trk" style="height:${leaveLanes * 22 + 4}px">${now}` +
    leave.map(x => {
      const when = bpRange(x.t.from, x.t.to), name = x.t.who;
      return `<div class="bp-off lv" style="left:${pc(x.a)};width:${pc(x.z - x.a)};top:${2 + x.lane * 22}px" ` +
        `title="${esc(name + ', ' + when + (x.t.note ? ', ' + x.t.note : ''))}"><span ${words([`${name} ${when}`, name])}>${esc(name)}</span></div>`;
    }).join('') + '</div></div>';
  // Holiday names wrap under their week's date. A grid, because how tall a wrapped name is cannot
  // be known here. With the whole year on one screen they do not fit: hovering the date has them.
  const holRow = !hols.length || BP.fit ? '' : `<div class="bp-row bp-holrow"><div class="pin"><small>Holidays</small></div><div class="trk">${now}<div class="bp-hols">` +
    hols.map(x => {
      const name = x.t.note || 'Holiday';                         // "Independence" is wider than a week
      return `<span${/\S{12}/.test(name) ? ' class="w"' : ''} style="grid-column:${x.a + 1} / span ${x.z - x.a}" title="${esc(name + ', ' + bpRange(x.t.from, x.t.to))}">${esc(name)}</span>`;
    }).join('') + '</div></div></div>';

  const rows = BOOT.projects.filter(p => p.status !== 'Cancelled').sort(byDue).map(p => {
    const items = bpPhases(p).map(x => ({ ...x, ...clip(x.from, x.to) })).filter(x => x.z);
    const dues = bpSubs(p).filter(s => bpT(s.date) >= w0 && bpT(s.date) < end);
    if (!items.length && !dues.length) return '';
    items.sort((a, b) => a.a - b.a);
    dues.forEach(s => { const a = col(bpT(s.date)); items.push({ due: s, a, z: a + (BP.fit ? 0.6 : s.name ? Math.max(1.35, Math.min(190, s.name.length * 7 + 26) / 68) : 1.35) }); });
    const n = lanes(items);
    // The director stands at the very beginning of the timeline, above whatever shows first, so
    // the name is never cut to the width of a one-week bar or lost when an earlier phase has gone.
    lift = p.director ? 16 : 0;
    const lead = p.director ? `<b class="bp-dir" title="Director / Project Lead" style="${items[0].a > BP_WEEKS * 0.8 ? `right:${pc(BP_WEEKS - items[0].z)}` : `left:${pc(items[0].a)}`}">${esc(p.director)}</b>` : '';
    const bars = items.map(x => {
      if (x.due) {
        return `<div class="bp-due" style="left:${pc(x.a)};top:${topOf(x)}px" title="${esc(subName(x.due))}, due ${bpDm(x.due.date)}">` +
          (x.due.name ? `<span>${esc(x.due.name)}</span><small>due ${bpDm(x.due.date)}</small>` : `<span>Due ${bpDm(x.due.date)}</span>`) + `</div>`;
      }
      const who = bpWho(p, x.ph).join(' + '), open = x.ph && p.needs.includes(x.ph);
      const name = who ? esc(who) : open ? (canEdit('team') ? 'Assign' : 'Unassigned') : x.k === 'pre' ? 'Pre-prod' : esc(x.label);
      const tip = [x.label + ' ' + bpRange(x.from, x.to), who || (open && 'nobody assigned yet')].filter(Boolean).join(', ');
      const tag = open && canEdit('team') ? 'button' : 'div';
      return `<${tag}${tag === 'button' ? ` type="button" data-assign="${esc(p.title)}"` : ''} class="bp-bk bp-${x.k}${open ? ' un' : ''}" style="${at(x)}" title="${esc(tip)}">` +
        `<span>${name}</span><small ${words([bpRange(x.from, x.to), 'to ' + bpDm(x.to)])}></small></${tag}>`;
    }).join('');
    const sub = [p.client, p.category].filter(Boolean).join(' \u00b7 ');
    const pin = `<b>${esc(p.title)}</b><small>${esc(sub)}</small>${p.prod_status ? `<small>${esc(p.prod_status)}</small>` : ''}`;
    return `<div class="bp-row${p.status ? ' done' : ''}" data-row="${esc(p.title)}">` +
      (READONLY ? `<div class="pin">${pin}</div>` : `<div class="pin ed"><button type="button" class="pe" data-edit="${esc(p.title)}">${pin}</button>${bpBin(p)}</div>`) +
      `<div class="trk" style="min-height:${lift + n * (BP.fit ? 24 : 38) + 10}px">${now}${lead}${bars}</div></div>`;
  }).join('');

  return `<div class="bp-yr${BP.fit ? ' fit' : ''}" style="--n:${BP_WEEKS}" tabindex="0" role="region" aria-label="Project timelines by week"><div class="in">` +
    `<div class="bp-hd"><div class="pin">Project</div><div class="trk">${months}${days}</div></div>` +
    leaveRow + holRow +
    (rows || '<div class="bp-none">No projects in these weeks</div>') + '</div></div>';
}

// Keeps the longest wording that fits its bar, and none when none does. Hovering always has it.
function fitWords() {
  document.querySelectorAll('.bp-yr [data-w]').forEach(el => {
    for (const t of JSON.parse(el.dataset.w).concat('')) { el.textContent = t; if (el.scrollWidth <= el.clientWidth + 1) break; }
  });
  if (BP.fit) document.querySelectorAll('.bp-yr.fit .bp-bk > span').forEach(el => { if (el.scrollWidth > el.clientWidth + 1) el.textContent = ''; });
}

function bpMonth() {
  if (BP.month) return BP.month;
  return [+bpToday().slice(0, 4), +bpToday().slice(5, 7) - 1];
}
function calendarMonth() {
  const [y, m] = bpMonth(), key = `${y}-${String(m + 1).padStart(2, '0')}`, today = bpT(bpToday());
  const first = p => bpSubs(p).find(s => s.date.startsWith(key)).date;
  const list = BOOT.projects.filter(p => p.status !== 'Cancelled' && bpSubs(p).some(s => s.date.startsWith(key)))
    .sort((a, b) => first(a).localeCompare(first(b)) || byDue(a, b));
  if (!list.length) return '<div class="bp-none box">No submissions due this month</div>';
  const dash = '<span class="bp-dim">\u2013</span>';
  return '<div class="bp-tw"><table class="bp-t"><thead><tr><th>Due</th><th>Project</th><th>Director</th><th>Pre-production</th><th>Recording</th><th>Editing</th><th>Mixing</th><th class="tl">Timeline</th></tr></thead><tbody>' +
    list.map(p => {
      const ph = bpPhases(p);
      const cell = k => {
        const x = ph.find(q => q.k === k); if (!x) return dash;
        const who = bpWho(p, x.ph).join(' + ');
        return (k === 'pre' ? '' : (who ? esc(who) : p.needs.includes(x.ph) ? '<span class="bp-dim">Unassigned</span>' : dash) + '<br>') + `<small>${bpRange(x.from, x.to)}</small>`;
      };
      let mini = '';
      if (ph.length) {
        const a = Math.min(...ph.map(x => bpT(x.from))), z = Math.max(bpT(p.deadline), ...ph.map(x => bpT(x.to))) + BP_DAY, q = t => ((t - a) / (z - a) * 100).toFixed(2);
        mini = '<div class="bp-mini">' + ph.map(x => `<i class="bp-${x.k}" style="left:${q(bpT(x.from))}%;width:${(q(bpT(x.to) + BP_DAY) - q(bpT(x.from))).toFixed(2)}%"></i>`).join('') +
          (today >= a && today < z ? `<i class="t" title="Today" style="left:${q(today)}%"></i>` : '') + '</div>';
      }
      const when = iso => { const left = Math.round((bpT(iso) - today) / BP_DAY); return p.status === 'Complete' ? 'complete' : left < 0 ? `${-left} day${left === -1 ? '' : 's'} ago` : left === 0 ? 'today' : `in ${left} day${left === 1 ? '' : 's'}`; };
      return `<tr data-row="${esc(p.title)}"><td class="due">${bpSubs(p).filter(s => s.date.startsWith(key)).map(s => `<div class="sb">${bpDm(s.date)}${s.name ? `<b>${esc(s.name)}</b>` : ''}<small>${DAY_NAMES[(new Date(bpT(s.date)).getUTCDay() + 6) % 7]}, ${when(s.date)}</small></div>`).join('')}</td>` +
        `<td><div class="bp-nm"><div>${READONLY ? `<b>${esc(p.title)}</b>` : `<button type="button" class="bp-link" data-edit="${esc(p.title)}">${esc(p.title)}</button>`}<br><small>${esc([p.client, p.category].filter(Boolean).join(' \u00b7 '))}</small></div>${bpBin(p)}</div></td>` +
        `<td>${esc(p.director) || dash}</td><td>${cell('pre')}</td><td>${cell('dub')}</td><td>${cell('edit')}</td><td>${cell('mix')}</td><td>${mini}</td></tr>`;
    }).join('') + '</tbody></table></div>';
}

function wireCalendar() {
  const on = (sel, fn) => document.querySelectorAll('#view ' + sel).forEach(b => b.addEventListener('click', () => fn(b)));
  on('[data-cal]', b => { BP.view = b.dataset.cal; paint(); });
  on('[data-fit]', () => { BP.fit = !BP.fit; paint(); });
  on('[data-shift]', b => {
    const n = +b.dataset.shift;
    BP.from = n ? bpFrom() + n * 7 * BP_DAY : null; BP.scroll = null; paint();
  });
  on('[data-month]', b => { const [y, m] = bpMonth(), d = new Date(Date.UTC(y, m + +b.dataset.month, 1)); BP.month = [d.getUTCFullYear(), d.getUTCMonth()]; paint(); });
  on('[data-edit]', b => projectForm(b.dataset.edit));
  on('[data-del]', b => deleteProject(b.dataset.del));
  on('[data-assign]', b => { BP.hot = b.dataset.assign; BP.allQueue = true; PV = 'week'; goTo('schedule'); });
  if ($('calAdd')) $('calAdd').addEventListener('click', () => projectForm(null));
  if ($('calOff')) $('calOff').addEventListener('click', timeOffForm);
  const y = document.querySelector('.bp-yr');
  if (y) {
    fitWords();
    if (BP.scroll) { y.scrollLeft = BP.scroll[0]; y.scrollTop = BP.scroll[1]; }
    y.addEventListener('scroll', () => { BP.scroll = [y.scrollLeft, y.scrollTop]; });
  }
  bpFlash();
}
// Points at what was just saved, or what was just asked for from another page.
function bpFlash() {
  if (!BP.hot) return;
  const el = [...document.querySelectorAll('#view [data-row]')].find(x => x.dataset.row === BP.hot);
  BP.hot = null;
  if (!el) return;
  el.classList.add('bp-flash'); el.scrollIntoView({ block: 'nearest' });
  const y = document.querySelector('.bp-yr:not(.fit)'), bar = el.querySelector('.bp-bk, .bp-due');
  if (y && bar) {
    const pin = el.querySelector('.pin').offsetWidth, x = bar.offsetLeft;
    if (x < y.scrollLeft || x > y.scrollLeft + y.clientWidth - pin - 150) y.scrollLeft = Math.max(0, x - 120);
  }
}

// ---- the side panel every form on these pages opens in
// `find` names its boxes for showErrors. Typed work is never dropped without asking.
// `far` is a button kept away from the others.
function panel(title, body, foot, onSubmit, find, far) {
  closeCal();
  document.querySelectorAll('dialog.bp-dr').forEach(d => d.remove());
  const d = document.createElement('dialog');
  d.className = 'bp-dr';
  d.setAttribute('aria-label', title);
  d.innerHTML = `<form method="dialog" novalidate><header><h2>${esc(title)}</h2><button type="button" class="bp-x" data-close aria-label="Close">${BP_X}</button></header>` +
    `<div class="bd">${body}<div class="bp-errs" role="alert"></div></div><footer>${foot}<button type="button" class="btn" data-close>Cancel</button>${far || ''}</footer></form>`;
  d.close = () => { Motion.panelOut(d); HTMLDialogElement.prototype.close.call(d); };
  document.body.appendChild(d);
  const state = () => JSON.stringify([...d.querySelectorAll('.bd input,.bd select')].map(x => x.value));
  let was = '';
  const leave = () => { if (state() === was) d.close(); else askDiscard(d.querySelector('footer'), () => d.close()); };
  d.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', leave));
  // Escape on the key itself: a browser lets a page hold back the dialog's own cancel only once.
  d.addEventListener('keydown', e => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); leave(); } });
  d.addEventListener('cancel', e => { e.preventDefault(); if (CAL) closeCal(); });
  d.addEventListener('mousedown', e => { if (e.target === d && state() === was) d.close(); });
  d.addEventListener('close', () => { if (CAL) closeCal(); d.remove(); restoreFocus(); });
  d.querySelector('form').addEventListener('submit', async e => {
    e.preventDefault();
    const btn = d.querySelector('footer .primary'), was = btn.textContent;
    btn.disabled = true; btn.textContent = 'Saving\u2026';
    let errs;
    try { errs = await onSubmit(d); } catch (x) { errs = { errors: ['That did not save. Check the connection and try again.'] }; }
    if (!errs) { d.close(); return; }
    btn.disabled = false; btn.textContent = was;
    showErrors(d, errs, find || (() => null));
  });
  wireBoxes(d);
  d.showModal();
  was = state();
  d.typed = () => state() !== was;
  return d;
}
// The buttons under a form become the question, so nothing opens on top of what was typed.
function askDiscard(bar, go) {
  if (bar.querySelector('.bp-ask')) { bar.querySelector('.bp-ask button').focus(); return; }
  const kept = [...bar.children].filter(x => !x.classList.contains('bp-errs'));
  kept.forEach(x => { x.hidden = true; });
  bar.insertAdjacentHTML('afterbegin', '<div class="bp-ask" role="alertdialog" aria-label="Discard changes?"><b>Discard changes?</b><button type="button" class="btn">Keep editing</button><button type="button" class="btn primary">Discard</button></div>');
  const ask = bar.querySelector('.bp-ask'), [keep, drop] = ask.querySelectorAll('button');
  keep.addEventListener('click', () => { ask.remove(); kept.forEach(x => { x.hidden = false; }); });
  drop.addEventListener('click', go);
  keep.focus();
}
function wireBoxes(root) {
  root.querySelectorAll('.dbox input').forEach(el => el.addEventListener('blur', () => {
    const t = parseDay(el.value);
    // A real date can still be the wrong one: what the last save said stays marked until it changes.
    el.classList.toggle('bad', (t != null && Number.isNaN(t)) || el.hasAttribute('aria-invalid'));
    if (t != null && !Number.isNaN(t)) el.value = dayLabel(t);
  }));
  root.querySelectorAll('.dbox .cal').forEach(btn => btn.addEventListener('click', ev => {
    ev.stopPropagation();
    const box = root.querySelector('#' + btn.dataset.for);
    if (CAL && CAL.box === box) return closeCal();
    openCal(box, btn.parentNode, () => { box.classList.remove('bad'); box.dispatchEvent(new Event('input', { bubbles: true })); });
  }));
}
// What the server is sent for a date box: the ISO day, blank, or the text itself so it is refused.
const boxDay = id => { const v = $(id).value.trim(), t = parseDay(v); return t == null ? '' : Number.isNaN(t) ? v : isoOf(t); };

// ---- add or edit a project
// One line per thing handed in. A project with a single date need not say what it is.
let SUBN = 0;
const subRow = s => { const i = SUBN++; return `<div class="sr"><input type="text" list="c_subs" aria-label="What is due" value="${esc(s.name)}" placeholder="e.g. Dubbing" autocomplete="off">${dateBox('c_s' + i, 'Due date', s.date, 'e.g. 20 Jan')}<button type="button" class="bp-x" aria-label="Remove">${BP_X}</button></div>`; };
function projectForm(title) {
  const p = title ? bpFind(title) : null, L = BOOT.lists;
  let sent = [];
  const opt = (list, cur, blank) => `<option value="">${blank}</option>` + list.filter(Boolean).map(x => `<option${x === cur ? ' selected' : ''}>${esc(x)}</option>`).join('');
  const body = `<div class="f"><label for="c_title">Project name</label><input type="text" id="c_title" value="${p ? esc(p.title) : ''}" autocomplete="off"></div>` +
    `<div class="g2"><div class="f"><label for="c_client">Client</label><input type="text" id="c_client" list="c_clients" value="${p ? esc(p.client) : ''}" autocomplete="off"><datalist id="c_clients">${(BOOT.clients || []).map(c => `<option>${esc(c)}</option>`).join('')}</datalist></div>` +
    `<div class="f"><label for="c_cat">Project category</label><input type="text" id="c_cat" value="${p ? esc(p.category) : ''}" placeholder="optional" autocomplete="off"></div></div>` +
    '<div class="bp-ph"><span></span><span class="hd">Start</span><span class="hd">End</span>' +
    BP_PH.map(([k, t]) => { const d = p ? bpDates(p, k) : { from: '', to: '' };
      return `<span><i class="bp-${k}"></i>${t}</span>${dateBox('c_' + k + '_from', t + ' start', d.from, 'e.g. 4 Jan')}${dateBox('c_' + k + '_to', t + ' end', d.to, 'e.g. 15 Jan')}`; }).join('') + '</div>' +
    '<datalist id="c_subs"><option>Dubbing</option><option>Subtitles</option><option>Dubbing batch 1</option><option>Dubbing batch 2</option></datalist>' +
    `<div class="bp-sub"><div class="h"><span><i class="bp-duek"></i>Submission</span><span>Due date</span></div><div id="c_rows">${(p && bpSubs(p).length ? bpSubs(p) : [{ name: '', date: '' }]).map(subRow).join('')}</div><button type="button" class="bp-add" id="c_more">+ Add due date</button></div>` +
    `<div class="f"><label for="c_status">Production status</label><select id="c_status">${opt(L.statuses, p && p.prod_status, 'None')}</select></div>`;
  const d = panel(p ? 'Edit project' : 'Add project', body, `<button class="btn primary">${p ? 'Save' : 'Add project'}</button>`, async () => {
    const v = { original_title: p ? p.title : '', title: $('c_title').value.trim(), client: $('c_client').value.trim(),
      category: $('c_cat').value.trim(), prod_status: $('c_status').value,
      submissions: [] };
    sent = [...d.querySelectorAll('.sr')].filter(r => [...r.querySelectorAll('input')].some(x => x.value.trim()));
    v.submissions = sent.map(r => { const [n, w] = r.querySelectorAll('input'); return { name: n.value.trim(), date: boxDay(w.id) }; });
    BP_PH.forEach(([k]) => { v[k + '_from'] = boxDay('c_' + k + '_from'); v[k + '_to'] = boxDay('c_' + k + '_to'); });
    const r = await post('/api/save-overview', v);
    if (!r.ok) return r;
    took(r);
    BP.hot = r.title;
    const due = r.project.deadline;
    if (BP.view === 'month') BP.month = [+due.slice(0, 4), +due.slice(5, 7) - 1];
    else if (bpT(due) < bpFrom() || bpT(due) >= bpFrom() + BP_WEEKS * 7 * BP_DAY) { BP.from = bpMon(bpT(due)) - 12 * 7 * BP_DAY; BP.scroll = null; }
    if (!TEAM_VIEWS.includes(VIEW) || r.created) VIEW = 'calendar';
    paint();
    const named = r.renamed ? ` as \u201c${r.title}\u201d, because that name is taken` : '';
    const toTeam = () => { BP.hot = r.title; BP.allQueue = true; goTo('schedule'); }, team = canEdit('team');
    if (r.created) toast(`Added to every page${named}.`, linksFor([r.needs.length && team, 'Assign engineers', toTeam], [canEdit('creative'), 'Assign creative team', () => openCreative(r.title)]), r.clashes);
    else if (r.over && r.over.length) toast(`${r.moved.join(', ')} moved with the dates.`, linksFor([canSee('team'), 'Technical Team', toTeam]), r.over.map(o => `${o.engineer} is now over ${BOOT.limit} projects at once, week of ${bpDm(o.week)}.`).concat(r.clashes || []));
    else toast(r.moved ? `Saved. ${r.moved.join(', ')} moved with the dates.` : `Saved${named}.`, linksFor([r.needs.length && r.moved && team, 'Assign engineers', toTeam]), r.clashes);
    return null;
  }, key => {
    const [k, i, part] = key.split('.');
    // A row left blank is not sent, so the server's count skips it.
    if (k === 'sub') { const row = (sent[i] || d.querySelector('.sr')); return row && row.querySelectorAll('input')[part === 'date' ? 1 : 0]; }
    return $('c_' + k);
  }, p && !p.status ? '<button type="button" class="btn danger far" id="c_delete">Delete</button>' : '');
  if ($('c_delete')) $('c_delete').addEventListener('click', () => deleteProject(p.title, d));
  const lone = () => d.querySelector('#c_rows').classList.toggle('one', d.querySelectorAll('.sr').length === 1);
  d.querySelector('#c_more').addEventListener('click', () => { $('c_rows').insertAdjacentHTML('beforeend', subRow({ name: '', date: '' })); const el = $('c_rows').lastElementChild; wireBoxes(el); lone(); el.querySelector('input').focus(); });
  d.querySelector('#c_rows').addEventListener('click', e => { const x = e.target.closest('.bp-x'); if (x) { x.closest('.sr').remove(); lone(); } });
  lone();
  d.querySelector('#c_title').focus();
}

// The same delete as the project form on Technical Team: from the edit panel (`d`), or from the
// bin beside a project's name.
async function deleteProject(title, d) {
  if (!await askDelete(title, d && d.typed())) return;
  const btns = d ? [...d.querySelectorAll('footer .btn')] : [];
  btns.forEach(x => { x.disabled = true; });
  let r;
  try { r = await post('/api/set-status', { title, status: 'Cancelled' }); }
  catch (x) { r = { ok: false, error: 'That did not save. Check the connection and try again.' }; }
  if (!r.ok) {
    btns.forEach(x => { x.disabled = false; });
    if (d) showErrors(d, r, () => null); else oops(errorList(r).join(' '));
    return;
  }
  took(r); paint(); if (d) d.close();
  toast(`${title} is deleted.`, linksFor([canEdit('team'), 'Show closed projects', () => { SHOW_DONE = true; goTo('projects'); }]));
}

// ---- leave and holidays
function timeOffForm() {
  let n = 0;
  const row = t => { const i = n++; return `<div class="bp-to"><select aria-label="Leave or holiday"><option>Leave</option><option${t.type === 'Holiday' ? ' selected' : ''}>Holiday</option></select>` +
    `<input type="text" class="nm" list="to_who" aria-label="Who, or the holiday's name" placeholder="Name" value="${esc(t.type === 'Holiday' ? t.note : t.who)}" autocomplete="off">` +
    dateBox('to_a' + i, 'From', t.from, 'From') + dateBox('to_b' + i, 'To', t.to && t.to !== t.from ? t.to : '', 'To') +
    `<button type="button" class="bp-x" aria-label="Remove">${BP_X}</button></div>`; };
  const list = BOOT.timeoff || [];
  const d = panel('Leave & holidays', `<datalist id="to_who">${BOOT.engineers.map(e => `<option>${esc(e)}</option>`).join('')}</datalist>` +
    `<div id="to_rows">${(list.length ? list : [{}]).map(row).join('')}</div><div><button type="button" class="bp-add" id="to_add">+ Add row</button></div>`,
    '<button class="btn primary">Save</button>', async () => {
      const rows = [...d.querySelectorAll('.bp-to')].map((r, i) => {
        const type = r.querySelector('select').value, name = r.querySelector('.nm').value.trim(), [a, b] = r.querySelectorAll('.dbox input');
        const was = r._was || {};
        return { type, who: type === 'Leave' ? name : '', note: type === 'Leave' ? was.note || '' : name, from: boxDay(a.id), to: boxDay(b.id) };
      });
      const r = await post('/api/set-timeoff', { timeoff: rows });
      if (!r.ok) return r;
      took(r); paint(); toast('Leave and holidays saved.', [], r.clashes);
      return null;
    }, key => {
      const [, i, part] = key.split('.'), row = d.querySelectorAll('.bp-to')[i];
      return row && (part === 'type' ? row.querySelector('select') : part === 'who' ? row.querySelector('.nm') : row.querySelectorAll('.dbox input')[part === 'from' ? 0 : 1]);
    });
  // A leave's note, typed in the sheet, survives a save here.
  d.querySelectorAll('.bp-to').forEach((r, i) => { r._was = list[i]; });
  d.addEventListener('click', e => { const x = e.target.closest('.bp-to .bp-x'); if (x) x.closest('.bp-to').remove(); });
  $('to_add').addEventListener('click', () => { $('to_rows').insertAdjacentHTML('beforeend', row({})); const el = $('to_rows').lastElementChild; wireBoxes(el); el.querySelector('.nm').focus(); });
}

// ---------------------------------------------------------------- Technical Team: needs engineers

// " · leave 25–29 Jan" beside someone who is away during those days.
const leaveIn = (who, d) => (BOOT.timeoff || []).filter(t => t.type === 'Leave' && d.from && t.who.trim().toLowerCase() === who.toLowerCase() && t.from <= d.to && t.to >= d.from)
  .map(t => ` \u00b7 leave ${bpRange(t.from, t.to)}`).join('');
function teamQueue() {
  if (READONLY) return '';
  const all = bpWaiting();
  if (!all.length) return '';
  const list = BP.allQueue ? all : all.slice(0, 5);
  const picks = [['Dub', 'dub', 'Recordist'], ['Edit', 'edit', 'Editor'], ['Mix', 'mix', 'Mixer']];
  // On a phone it folds to one line, so the week underneath is still the first thing seen. Coming
  // from a project's Assign, it is open.
  const fold = isPhone(), open = BP.queueOpen || BP.hot;
  return (fold ? `<details class="bp-q qfold" id="qFold"${open ? ' open' : ''}><summary><h2>Needs engineers</h2><b class="n">${all.length}</b></summary>`
    : '<div class="bp-q"><h2>Needs engineers</h2>') + list.map((p, i) => `<form class="qr" data-row="${esc(p.title)}">` +
    `<div class="t"><b>${esc(p.title)}</b><small>${esc(p.client)} \u00b7 due ${bpDm(p.deadline)}</small></div>` +
    picks.map(([ph, k, label]) => {
      const d = bpDates(p, k), when = d.from ? bpRange(d.from, d.to) : '';
      if (!p.needs.includes(ph)) { const who = bpWho(p, ph).join(' + '); return `<div class="f"><label>${who ? label : ''}</label><div class="have">${esc(who)}</div></div>`; }
      return `<div class="f"><label for="q${i}${k}"><i class="bp-${k}"></i>${label}, ${when}</label><select id="q${i}${k}" data-k="${k}"><option>Auto</option>${BOOT.engineers.map(e => `<option value="${esc(e)}">${esc(e + leaveIn(e, d))}</option>`).join('')}</select></div>`;
    }).join('') +
    `<div class="fl"><label><input type="checkbox" data-f="music"${p.music ? ' checked' : ''}> Music</label><label><input type="checkbox" data-f="special"${p.special ? ' checked' : ''}> Special</label><label><input type="checkbox" data-f="atmos"${p.atmos ? ' checked' : ''}> Atmos</label></div>` +
    `<div class="ac"><button class="btn small primary">Assign</button><button type="button" class="bp-add" data-more="${esc(p.title)}">More options</button></div><div class="bp-errs" role="alert"></div></form>`).join('') +
    (all.length > list.length ? `<div class="mo"><button type="button" class="bp-add" id="qAll">Show all ${all.length}</button></div>` : '') + (fold ? '</details>' : '</div>');
}
function wireTeamQueue() {
  if ($('qFold')) $('qFold').addEventListener('toggle', e => { BP.queueOpen = e.target.open; });
  document.querySelectorAll('.bp-q .qr').forEach(f => f.addEventListener('submit', async e => {
    e.preventDefault();
    const b = f.querySelector('.btn'), v = k => { const s = f.querySelector(`[data-k="${k}"]`); return s ? s.value : 'Auto'; };
    b.disabled = true; b.textContent = 'Assigning\u2026';
    const body = { title: f.dataset.row, recordist: v('dub'), editor: v('edit'), mixer: v('mix') };
    f.querySelectorAll('[data-f]').forEach(c => { body[c.dataset.f] = c.checked; });
    let r;
    try { r = await post('/api/assign', body); } catch (x) { r = { ok: false, error: 'That did not save. Check the connection and try again.' }; }
    if (!r.ok) { b.disabled = false; b.textContent = 'Assign'; f.querySelector('.bp-errs').innerHTML = errorList(r).map(x => `<div>${esc(x)}</div>`).join(''); return; }
    took(r); paint();
    toast(`${r.title}: ${r.rows.map(x => `${{ Dub: 'recording', Edit: 'editing', Mix: 'mixing' }[x.phase] || x.phase} ${x.engineer}`).join(', ')}.${r.warnings ? ' ' + r.warnings : ''}`,
      linksFor([canSee('calendar'), 'See it in the calendar', () => { BP.view = 'year'; BP.hot = r.title; goTo('calendar'); }]), r.clashes);
  }));
  document.querySelectorAll('.bp-q [data-more]').forEach(b => b.addEventListener('click', () => { goTo('projects'); openForm(b.dataset.more); }));
  if ($('qAll')) $('qAll').addEventListener('click', () => { BP.allQueue = true; paint(); });
  bpFlash();
}

// ---------------------------------------------------------------- Creative Leads

// What the form would save, so an open one can tell whether anything was typed in it.
const teamState = c => JSON.stringify([c.director, String(c.episodes || ''), c.vocal_director, c.lyricist, c.lyricist_due || '',
  ...['dub_linguist', 'sub_linguist'].map(k => c[k].filter(x => x.name || x.due).map(x => [String(x.from || ''), String(x.to || ''), x.name || '', x.due || '']))]);
const teamDirty = () => !!(BP.open && BP.draft && bpFind(BP.open) && teamState(BP.draft) !== BP.base);
// Leaving a creative team with something typed in it asks first, on that form.
function leaveCreative(go) {
  if (!teamDirty()) { go(); return; }
  if (VIEW !== 'creative' || !$('clForm')) goTo('creative');
  $('clForm').scrollIntoView({ block: 'nearest' });
  askDiscard($('clForm').querySelector('.ac'), () => { BP.open = null; BP.draft = null; go(); });
}
function openCreative(title) {
  if (BP.open === title && teamDirty()) { goTo('creative'); return; }     // still being typed: back to it
  leaveCreative(() => startCreative(title));
}
function startCreative(title) {
  const p = bpFind(title);
  BP.open = title; BP.errs = null; BP.rows = {};
  BP.draft = JSON.parse(JSON.stringify({ director: p.director, episodes: p.episodes, vocal_director: p.vocal_director, lyricist: p.lyricist, lyricist_due: p.lyricist_due || '', dub_linguist: p.dub_linguist, sub_linguist: p.sub_linguist }));
  BP.base = teamState(BP.draft);
  if (!bpCurrent(p)) BP.past = true;
  BP.hot = title;
  goTo('creative');
  const f = $('q_director'); if (f) f.focus();
}
// A script's due date, under the name it is for.
const dueText = d => d ? `<small class="du">due ${bpDm(d)}</small>` : '';
const lingText = l => !l.length ? '' : l[0].from ? '<div class="bp-ep">' + l.map(x => `<span>${epsText(x)}</span><span>${esc(x.name)}${dueText(x.due)}</span>`).join('') + '</div>' : esc(l.map(x => x.name).filter(Boolean).join(', ')) + dueText(l[0].due);

// The projects a list page shows: what is still ahead, or everything.
function bpList() {
  const all = BOOT.projects.filter(p => p.status !== 'Cancelled').sort(byDue), now = all.filter(bpCurrent);
  return { list: BP.past ? all : now, more: all.length - now.length };
}
const pastButton = more => more ? `<button class="btn small${BP.past ? ' on' : ''}" id="bpPast" aria-pressed="${BP.past}">${BP.past ? 'Hide' : 'Show'} ${more} past</button>` : '';

function renderCreative() {
  const { list, more } = bpList(), dash = '<span class="bp-dim">\u2013</span>';
  let h = `<div class="bp-bar">${pastButton(more)}</div>`;
  if (!list.length) return h + '<div class="bp-none box">No projects yet</div>';
  h += `<div class="bp-tw"><table class="bp-t cl"><thead><tr><th>Project</th><th>Episodes</th><th>Director / Project Lead</th><th>Dub Linguist</th><th>Sub Linguist</th><th>Vocal Director</th><th>Lyricist</th>${READONLY ? '' : '<th></th>'}</tr></thead><tbody>`;
  list.forEach(p => {
    const open = BP.open === p.title && !READONLY;
    h += `<tr data-row="${esc(p.title)}"${open ? ' class="op"' : ''}><td><b>${esc(p.title)}</b><br><small>${esc(p.client)}</small></td><td>${p.episodes || dash}</td>` +
      `<td>${p.director ? `<b>${esc(p.director)}</b>` : READONLY ? dash : `<button type="button" class="bp-add" data-cl="${esc(p.title)}">Assign</button>`}</td>` +
      `<td>${lingText(p.dub_linguist) || dash}</td><td>${lingText(p.sub_linguist) || dash}</td><td>${esc(p.vocal_director) || dash}</td><td>${p.lyricist || p.lyricist_due ? esc(p.lyricist) + dueText(p.lyricist_due) : dash}</td>` +
      (READONLY ? '' : `<td class="r"><button type="button" class="btn small" data-cl="${esc(p.title)}" aria-expanded="${open}">${open ? 'Close' : 'Edit'}</button></td>`) + '</tr>';
    if (open) h += `<tr class="ed"><td colspan="8">${creativeForm()}</td></tr>`;
  });
  return h + '</tbody></table></div>';
}
function creativeForm() {
  const c = BP.draft;
  const text = (k, label, x) => `<div class="f"><label for="q_${k}">${label}</label><input type="text" id="q_${k}" data-c="${k}" value="${esc(c[k])}" autocomplete="off"${x || ''}></div>`;
  let dn = 0;
  const due = (path, v, label) => { const id = 'q_due' + dn++;
    // A date it could not read stays in the box to be corrected.
    const bad = v && !/^\d{4}-\d{2}-\d{2}$/.test(v);
    return dateBox(id, label + ' script due', bad ? '' : v, 'Script due').replace('<input ', () => `<input data-due="${path}" ${bad ? 'class="bad" ' : ''}`)
      .replace('value=""', () => `value="${bad ? esc(v) : ''}"`); };
  const ling = (k, label) => {
    const l = c[k], per = !!(l[0] && l[0].from !== undefined);
    return `<div class="wide" role="group" aria-label="${label}"><div class="lh"><span>${label}, script due</span><span class="bp-seg"><button type="button" class="btn small${per ? '' : ' on'}" data-per="${k}" data-v="0">One</button><button type="button" class="btn small${per ? ' on' : ''}" data-per="${k}" data-v="1">Per episode</button></span></div>` +
      (per ? l.map((x, i) => `<div class="er"><input type="text" inputmode="numeric" aria-label="From episode" data-l="${k}.${i}.from" value="${esc(x.from)}"><span>to</span><input type="text" inputmode="numeric" aria-label="To episode" data-l="${k}.${i}.to" value="${esc(x.to)}"><input type="text" aria-label="Name" data-l="${k}.${i}.name" value="${esc(x.name)}" autocomplete="off">${due(`${k}.${i}`, x.due, label)}<button type="button" class="bp-x" data-rm="${k}.${i}" aria-label="Remove">${BP_X}</button></div>`).join('') + `<button type="button" class="bp-add" data-more="${k}">+ Add episodes</button>`
        : `<div class="e1"><input type="text" aria-label="${label}" data-l="${k}.0.name" value="${esc(l.map(x => x.name).join(', '))}" autocomplete="off">${due(k + '.0', (l[0] || {}).due, label)}</div>`) + '</div>';
  };
  return `<form class="bp-ced" id="clForm">${text('director', 'Director / Project Lead')}${text('episodes', 'Number of episodes', ' inputmode="numeric"')}${text('vocal_director', 'Vocal Director')}<div class="f"><label for="q_lyricist">Lyricist, script due</label><div class="e1"><input type="text" id="q_lyricist" data-c="lyricist" value="${esc(c.lyricist)}" autocomplete="off">${due('lyricist', c.lyricist_due, 'Lyrics')}</div></div>` +
    `${ling('dub_linguist', 'Dub Linguist')}${ling('sub_linguist', 'Sub Linguist')}<div class="ac"><button class="btn small primary">Save</button><button type="button" class="btn small" data-cl="${esc(BP.open)}">Cancel</button><div class="bp-errs" role="alert"></div></div></form>`;
}
function wireCreative() {
  if ($('bpPast')) $('bpPast').addEventListener('click', () => { BP.past = !BP.past; paint(); });
  document.querySelectorAll('#view [data-cl]').forEach(b => b.addEventListener('click', () => {
    if (BP.open === b.dataset.cl) leaveCreative(() => { BP.open = null; paint(); }); else openCreative(b.dataset.cl);
  }));
  const f = $('clForm');
  if (f) {
    const c = BP.draft;
    wireBoxes(f);
    const syncDue = () => f.querySelectorAll('[data-due]').forEach(el => { const [k, i] = el.dataset.due.split('.'), v = boxDay(el.id); if (i === undefined) c.lyricist_due = v; else if (c[k][i] || v) (c[k][i] = c[k][i] || { name: '' }).due = v; });
    f.addEventListener('input', e => {
      const t = e.target;
      if (t.dataset.due) { syncDue(); return; }
      if (t.dataset.c) c[t.dataset.c] = t.value;
      if (t.dataset.l) { const [k, i, key] = t.dataset.l.split('.'); (c[k][i] = c[k][i] || { name: '' })[key] = t.value; if (c[k][0].from === undefined) c[k].length = 1; }
    });
    if (BP.errs) {
      const r = BP.errs; BP.errs = null;
      showErrors(f, r, key => key === 'episodes' ? $('q_episodes') : key === 'lyricist_due' ? f.querySelector('[data-due="lyricist"]')
        : f.querySelector(key.endsWith('.due') ? `[data-due="${key.slice(0, -4)}"]` : `[data-l="${key}"]`));
    }
    f.addEventListener('click', e => {
      const per = e.target.closest('[data-per]'), more = e.target.closest('[data-more]'), rm = e.target.closest('[data-rm]');
      if (!per && !more && !rm) return;
      syncDue();
      const eps = parseInt(c.episodes, 10) || 1;
      if (per) {
        const k = per.dataset.per, name = (c[k][0] || {}).name || '', due = (c[k][0] || {}).due || '';
        const per1 = c[k][0] && c[k][0].from !== undefined;
        if (per.dataset.v === '1') {
          // Back to the episodes as they were, with whatever the one box now says on the first.
          const kept = BP.rows[k];
          if (!per1) c[k] = kept ? [{ ...kept[0], name, due }, ...kept.slice(1)] : [{ from: 1, to: eps, name, due }];
        } else if (per1) { BP.rows[k] = c[k]; c[k] = [{ name, due }]; }
      } else if (more) {
        const l = c[more.dataset.more], s = (parseInt((l[l.length - 1] || {}).to, 10) || 0) + 1;
        l.push({ from: s, to: Math.max(s, eps), name: '' });
      } else {
        const [k, i] = rm.dataset.rm.split('.'); c[k].splice(+i, 1);
        if (!c[k].length) c[k].push({ from: 1, to: eps, name: '' });
      }
      paint();
    });
    f.addEventListener('submit', async e => {
      e.preventDefault(); syncDue();
      const b = f.querySelector('.primary'); b.disabled = true; b.textContent = 'Saving\u2026';
      let r;
      try { r = await post('/api/set-creative', { title: BP.open, ...c }); } catch (x) { r = { ok: false }; }
      if (!r.ok) { BP.errs = r; paint(); return; }
      took(r); BP.open = null; BP.draft = null; BP.errs = null; BP.hot = r.title; paint();
      const due = scriptDue(bpFind(r.title)), next = due.find(x => x.date >= bpToday()) || due[0];
      toast(`${r.title}: creative team saved.`, linksFor([next && canSee('weekly'), 'Weekly Due Dates', () => { BP.hot = r.title; BP.wd = 'week'; BP.week = bpMon(bpT(next.date)); goTo('weekly'); }],
        [r.creative.director && canSee('calendar'), 'See it in the calendar', () => { BP.view = 'year'; BP.hot = r.title; goTo('calendar'); }]));
    });
  }
  bpFlash();
}

// ---------------------------------------------------------------- Weekly Due Dates

// The due dates every project brings with it, from its own dates.
const ownDue = p => BP_PH.slice(1).map(([k, label]) => ({ k, date: bpDates(p, k).to, name: label + ' ends' })).filter(x => x.date)
  .concat(bpSubs(p).map(s => ({ k: 'due', date: s.date, name: esc(subName(s)) + ' due' })));

const holiday = d => (BOOT.timeoff || []).filter(t => t.type === 'Holiday' && t.from <= d && d <= t.to).map(t => t.note || 'Holiday').join(', ');

function renderWeekly() {
  const seg = (v, t) => `<button class="btn small${BP.wd === v ? ' on' : ''}" data-wd="${v}" aria-pressed="${BP.wd === v}">${t}</button>`;
  const w = BP.week == null ? bpMon(bpT(bpToday())) : BP.week, ds = DAY_NAMES.map((_, i) => bpI(w + i * BP_DAY));
  const { list, more } = bpList();
  let h = `<div class="bp-bar"><div class="bp-seg">${seg('week', 'By week')}${seg('all', 'All projects')}</div>`;
  if (BP.wd === 'week') h += `<button class="btn small" data-week="-1" aria-label="Previous week">${bpArrow(-1)}</button><b class="bp-when">${bpRange(ds[0], ds[6])} ${ds[6].slice(0, 4)}</b>` +
    `<button class="btn small" data-week="1" aria-label="Next week">${bpArrow(1)}</button><button class="btn small" data-week="0">This week</button>`;
  else h += pastButton(more);
  h += '<div class="spacer"></div>' + (READONLY ? '' : '<button class="btn small primary" id="wdAdd">+ Add deliverable</button>') + '</div>';
  const item = (p, x) => { const i = p.deliverables.indexOf(x), t = `${esc(x.name)}${x.note ? `<small>${esc(x.note)}</small>` : ''}`;
    return READONLY ? `<div class="dv man">${t}</div>` : `<button type="button" class="dv man" data-dv="${esc(p.title)}" data-i="${i}">${t}</button>`; };

  const scr = (p, x) => { const t = `${x.name}${x.note ? `<small>${esc(x.note)}</small>` : ''}`;
    return !canEdit('creative') ? `<div class="dv scr">${t}</div>` : `<button type="button" class="dv scr" data-scr="${esc(p.title)}">${t}</button>`; };

  if (BP.wd === 'all') {
    if (!list.length) return h + '<div class="bp-none box">No projects yet</div>';
    const day = d => d ? `${DAY_NAMES[(new Date(bpT(d)).getUTCDay() + 6) % 7]} ${bpDm(d)}` : '<span class="bp-dim">\u2013</span>';
    return h + '<div class="bp-tw"><table class="bp-t"><thead><tr><th>Project</th><th>Recording ends</th><th>Editing ends</th><th>Mixing ends</th><th>Submission due</th><th>Scripts due</th><th class="wide">Other deliverables</th></tr></thead><tbody>' +
      list.map(p => `<tr data-row="${esc(p.title)}"><td><b>${esc(p.title)}</b><br><small>${esc(p.client)}</small></td>${['dub', 'edit', 'mix'].map(k => `<td class="nw">${day(bpDates(p, k).to)}</td>`).join('')}<td><div class="dl">${bpSubs(p).map(s => `<b class="nw">${day(s.date)}</b><span>${esc(s.name)}</span>`).join('') || day('')}</div></td><td><div class="dl">${scriptDue(p).map(x => `<span class="nw">${day(x.date)}</span>${scr(p, x)}`).join('')}</div>${scriptDue(p).length ? '' : day('')}</td>` +
        `<td><div class="dl">${p.deliverables.map(x => `<span class="nw">${day(x.date)}</span>${item(p, x)}`).join('')}</div>${READONLY ? (p.deliverables.length ? '' : '<span class="bp-dim">\u2013</span>') : `<button type="button" class="bp-add" data-new="${esc(p.title)}">+ Add</button>`}</td></tr>`).join('') + '</tbody></table></div>';
  }
  const inWeek = d => d >= ds[0] && d <= ds[6];
  const rows = BOOT.projects.filter(p => p.status !== 'Cancelled' && ownDue(p).concat(scriptDue(p), p.deliverables).some(x => inWeek(x.date))).sort(byDue);
  if (!rows.length) return h + '<div class="bp-none box">Nothing due this week</div>';
  return h + `<div class="bp-tw"><table class="bp-t wk"><thead><tr><th>Project</th>${ds.map((d, i) => `<th class="${d === bpToday() ? 'now' : ''}">${DAY_NAMES[i]} ${bpDm(d)}${holiday(d) ? `<small>${esc(holiday(d))}</small>` : ''}</th>`).join('')}</tr></thead><tbody>` +
    rows.map(p => `<tr data-row="${esc(p.title)}"><td><b>${esc(p.title)}</b><br><small>${esc(p.client)}</small></td>${ds.map((d, i) => `<td class="${holiday(d) ? 'hol' : i > 4 ? 'we' : ''}">` +
      ownDue(p).filter(x => x.date === d).map(x => `<div class="dv bp-${x.k}">${x.name}</div>`).join('') + scriptDue(p).filter(x => x.date === d).map(x => scr(p, x)).join('') + p.deliverables.filter(x => x.date === d).map(x => item(p, x)).join('') +
      (READONLY ? '' : `<button type="button" class="plus" data-new="${esc(p.title)}" data-d="${d}" aria-label="Add a deliverable for ${esc(p.title)}, ${bpDm(d)}">+ Add</button>`) + '</td>').join('')}</tr>`).join('') + '</tbody></table></div>';
}
function wireWeekly() {
  const on = (sel, fn) => document.querySelectorAll('#view ' + sel).forEach(b => b.addEventListener('click', () => fn(b)));
  on('[data-wd]', b => { BP.wd = b.dataset.wd; paint(); });
  on('[data-week]', b => { const n = +b.dataset.week; BP.week = n ? (BP.week == null ? bpMon(bpT(bpToday())) : BP.week) + n * 7 * BP_DAY : null; paint(); });
  on('[data-scr]', b => openCreative(b.dataset.scr));
  on('[data-new]', b => deliverableForm(b.dataset.new, null, b.dataset.d));
  on('[data-dv]', b => deliverableForm(b.dataset.dv, bpFind(b.dataset.dv).deliverables[+b.dataset.i]));
  if ($('wdAdd')) $('wdAdd').addEventListener('click', () => deliverableForm(null, null, ''));
  if ($('bpPast')) $('bpPast').addEventListener('click', () => { BP.past = !BP.past; paint(); });
  bpFlash();
}
function deliverableForm(title, was, date) {
  const projects = BOOT.projects.filter(p => p.title === title || bpCurrent(p)).sort(byDue), x = was || { name: '', date: date || '', note: '' };
  const send = async item => {
    const r = await post('/api/set-deliverable', { title: $('d_p').value, was: was || null, item });
    if (!r.ok) return r;
    took(r);
    BP.hot = r.title;
    if (item && BP.wd === 'week') BP.week = bpMon(bpT(r.item.date));
    paint();
    return null;
  };
  const d = panel(was ? 'Edit deliverable' : 'Add deliverable',
    `<div class="f"><label for="d_p">Project</label><select id="d_p"${was ? ' disabled' : ''}>${title ? '' : '<option value="">Choose</option>'}${projects.map(p => `<option${p.title === title ? ' selected' : ''}>${esc(p.title)}</option>`).join('')}</select></div>` +
    `<div class="f"><label for="d_n">Deliverable</label><input type="text" id="d_n" list="d_l" value="${esc(x.name)}" autocomplete="off"><datalist id="d_l">${BOOT.lists.deliverables.map(o => `<option>${esc(o)}</option>`).join('')}</datalist></div>` +
    `<div class="g2"><div class="f"><label for="d_d">Due date</label>${dateBox('d_d', 'Due date', x.date, 'e.g. 20 Jan')}</div><div class="f"><label for="d_t">Note</label><input type="text" id="d_t" value="${esc(x.note)}" placeholder="e.g. Eps 1\u20134" autocomplete="off"></div></div>`,
    `<button class="btn primary">${was ? 'Save' : 'Add'}</button>${was ? '<button type="button" class="btn" id="d_rm">Remove</button>' : ''}`,
    async () => $('d_p').value ? send({ name: $('d_n').value, date: boxDay('d_d'), note: $('d_t').value }) : { errors: ['Choose the project.'], at: { 'Choose the project.': 'project' } },
    key => $({ name: 'd_n', date: 'd_d', project: 'd_p' }[key]));
  $(title ? 'd_n' : 'd_p').focus();
  if (was) $('d_rm').addEventListener('click', async () => {
    const errs = await send(null);
    if (errs) showErrors(d, errs, () => null); else { d.close(); toast(`${was.name} removed.`); }
  });
}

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
const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTH_FULL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// Calendar A is the blueprint's; Calendar B is laid out like the Loc Prod Tracker sheet. Each
// person's choice is remembered on their own browser (Tara, 2026-12-22).
const calChoice = v => { try { if (v) localStorage.setItem('planner.calendar', v); return localStorage.getItem('planner.calendar') === 'B' ? 'B' : 'A'; } catch (e) { return v || 'A'; } };

const BP = { cal: calChoice(), view: 'year', fit: false, from: null, month: null, hot: null, scroll: null,
  past: false, open: null, draft: null, errs: [], wd: 'week', week: null, allQueue: false };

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
const bpWaiting = () => BOOT.projects.filter(p => p.needs.length && bpCurrent(p)).sort(byDue);
const bpFind = title => BOOT.projects.find(p => p.title === title);

// ---- navigation
function goTo(view) {
  if ($('toast')) $('toast').innerHTML = '';
  VIEW = view;
  paint();
}
function paintNav() {
  const page = PAGE_OF(VIEW);
  const counts = READONLY ? {} : { team: bpWaiting().length, creative: BOOT.projects.filter(p => bpCurrent(p) && !p.director).length };
  document.querySelectorAll('.nav button').forEach(b => {
    b.classList.toggle('on', b.dataset.page === page);
    const n = counts[b.dataset.page] || 0;
    b.innerHTML = esc(b.dataset.label) + (n ? `<span class="n" title="${b.dataset.page === 'team' ? 'Waiting for engineers' : 'Waiting for a director'}">${n}</span>` : '');
  });
  const nav = document.querySelector('.nav'), cur = nav && nav.querySelector('.on');   // on a phone the tabs scroll
  if (cur && nav.scrollWidth > nav.clientWidth) nav.scrollLeft = cur.offsetLeft - nav.offsetLeft - 20;
  const sub = $('subnav');
  if (sub) {
    sub.hidden = page !== 'team';
    sub.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.view === VIEW));
  }
}
function wireNav() {
  document.querySelectorAll('.nav button').forEach(b => b.addEventListener('click', () => goTo(b.dataset.page === 'team' ? 'schedule' : b.dataset.page)));
  document.querySelectorAll('#subnav button').forEach(b => b.addEventListener('click', () => goTo(b.dataset.view)));
}

// ---- a short message with somewhere to go next
let BP_TOAST = null;
function toast(text, links) {
  let el = $('toast');
  if (!el) { el = document.createElement('div'); el.id = 'toast'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
  clearTimeout(BP_TOAST);
  el.innerHTML = `<div class="bp-toast"><span>${esc(text)}</span>${(links || []).map((l, i) => `<button type="button" data-i="${i}">${esc(l[0])}</button>`).join('')}</div>`;
  el.querySelectorAll('button').forEach(b => b.addEventListener('click', () => { el.innerHTML = ''; links[+b.dataset.i][1](); }));
  BP_TOAST = setTimeout(() => { el.innerHTML = ''; }, 9000);
}
function took(r) {
  if (r.boot) BOOT = r.boot;
  if (r.schedule) SCHED = r.schedule;
  ANALYSIS = null; REPORT = null; HISTORY = null; OPENED = null;
}
const errorList = r => (r.errors && r.errors.length ? r.errors : [r.error || 'That did not save. Try again.']);

// ---------------------------------------------------------------- Overview Calendar

const bpFrom = () => BP.from == null ? bpMon(bpT(bpToday())) - 4 * 7 * BP_DAY : BP.from;

function renderCalendar() {
  const seg = (v, t) => `<button class="btn small${BP.view === v ? ' on' : ''}" data-cal="${v}" aria-pressed="${BP.view === v}">${t}</button>`;
  const B = BP.cal === 'B', pick = v => `<button class="btn small${BP.cal === v ? ' on' : ''}" data-choose="${v}" aria-pressed="${BP.cal === v}">Calendar ${v}</button>`;
  let h = `<div class="bp-bar"><div class="bp-seg">${pick('A')}${pick('B')}</div><span class="bp-gap"></span>`;
  if (!B) h += `<div class="bp-seg">${seg('year', '1 Year')}${seg('month', 'Monthly')}</div>`;
  if (B || BP.view === 'year') {
    h += `<button class="btn small" data-shift="-13" aria-label="Earlier weeks">${bpArrow(-1)}</button>` +
      '<button class="btn small" data-shift="0">This week</button>' +
      `<button class="btn small" data-shift="13" aria-label="Later weeks">${bpArrow(1)}</button>` +
      (B ? '' : `<button class="btn small${BP.fit ? ' on' : ''}" data-fit aria-pressed="${BP.fit}">Fit whole year</button>`);
  } else {
    const [y, m] = bpMonth();
    h += `<button class="btn small" data-month="-1" aria-label="Previous month">${bpArrow(-1)}</button><b class="bp-when">${MONTH_FULL[m]} ${y}</b>` +
      `<button class="btn small" data-month="1" aria-label="Next month">${bpArrow(1)}</button>`;
  }
  h += `<div class="bp-key${B ? ' all' : ''}">` + BP_PH.map(([k, t]) => `<span><i class="bp-${k}"></i>${t}</span>`).join('') + '<span><i class="bp-duek"></i>Submission</span>' +
    (B ? [['del', 'Delivery'], ['ko', 'Kick off'], ['bill', 'Bill'], ['col', 'Collect'], ['urg', 'Urgent']].map(([k, t]) => `<span><i class="due-${k}"></i>${t}</span>`).join('') : '') + '</div><div class="spacer"></div>';
  if (!READONLY) h += '<button class="btn small" id="calOff">Leave &amp; holidays</button><button class="btn small primary" id="calAdd">+ Add project</button>';
  return h + '</div>' + (B ? calendarSheet() : BP.view === 'year' ? calendarYear() : calendarMonth());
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
  let months = '', days = '', said = false;
  for (let i = 0; i < BP_WEEKS;) {
    const d = new Date(w0 + i * 7 * BP_DAY); let j = i;
    while (j < BP_WEEKS && new Date(w0 + j * 7 * BP_DAY).getUTCMonth() === d.getUTCMonth()) j++;
    const year = j - i > 2 && (!BP.fit || (j - i > 3 && (!said || !d.getUTCMonth())));
    said = said || year;
    months += `<div class="m" style="left:${pc(i)};width:${pc(j - i)}">${MONTHS[d.getUTCMonth()]}${year ? ' ' + d.getUTCFullYear() : ''}</div>`;
    i = j;
  }
  for (let i = 0; i < BP_WEEKS; i++) {
    const a = w0 + i * 7 * BP_DAY;
    days += `<div class="d${a === nowW ? ' now' : ''}" style="left:${pc(i)};width:${pc(1)}">${new Date(a).getUTCDate()}\u2013${new Date(a + 6 * BP_DAY).getUTCDate()}</div>`;
  }
  const now = nowW >= w0 && nowW < end ? `<div class="bp-now" style="left:${pc(col(nowW))};width:${pc(1)}"></div>` : '';
  const clip = (from, to) => {
    const a = col(bpMon(bpT(from))), z = col(bpMon(bpT(to))) + 1;
    return z <= 0 || a >= BP_WEEKS ? null : { a: Math.max(0, a), z: Math.min(BP_WEEKS, z) };
  };
  // Words that may not fit: the first one that does is kept (fitWords).
  const words = list => `data-w="${esc(JSON.stringify(list.filter(Boolean)))}"`;

  const strip = (label, list, cls) => {
    const items = list.map(t => ({ t, ...clip(t.from, t.to) })).filter(x => x.z);
    if (!items.length) return '';
    const n = lanes(items);
    return `<div class="bp-row thin"><div class="pin"><small>${label}</small></div><div class="trk" style="height:${n * 22 + 4}px">${now}` +
      items.map(x => {
        const when = bpRange(x.t.from, x.t.to), name = x.t.who || x.t.note || 'Holiday';
        return `<div class="bp-off ${cls}" style="left:${pc(x.a)};width:${pc(x.z - x.a)};top:${2 + x.lane * 22}px" ` +
          `title="${esc(name + ', ' + when + (x.t.who && x.t.note ? ', ' + x.t.note : ''))}"><span ${words([`${name} ${when}`, name])}>${esc(name)}</span></div>`;
      }).join('') + '</div></div>';
  };
  const off = BOOT.timeoff || [];

  const rows = BOOT.projects.filter(p => p.status !== 'Cancelled').sort(byDue).map(p => {
    const items = bpPhases(p).map(x => ({ ...x, ...clip(x.from, x.to) })).filter(x => x.z);
    const due = p.deadline && bpT(p.deadline) >= w0 && bpT(p.deadline) < end ? p.deadline : null;
    if (!items.length && !due) return '';
    items.sort((a, b) => a.a - b.a);
    if (due) { const a = col(bpT(due)); items.push({ due, a, z: a + (BP.fit ? 0.6 : 1.35) }); }
    const n = lanes(items);
    // The director stands at the very beginning of the timeline, above whatever shows first, so
    // the name is never cut to the width of a one-week bar or lost when an earlier phase has gone.
    lift = p.director ? 16 : 0;
    const lead = p.director ? `<b class="bp-dir" title="Director / Project Lead" style="${items[0].a > BP_WEEKS * 0.8 ? `right:${pc(BP_WEEKS - items[0].z)}` : `left:${pc(items[0].a)}`}">${esc(p.director)}</b>` : '';
    const bars = items.map(x => {
      if (x.due) {
        return `<div class="bp-due" style="left:${pc(x.a)};top:${topOf(x)}px" title="Submission ${bpDm(due)}">` +
          `<span>Due ${bpDm(due)}</span></div>`;
      }
      const who = bpWho(p, x.ph).join(' + '), open = x.ph && p.needs.includes(x.ph);
      const name = who ? esc(who) : open ? (READONLY ? 'Unassigned' : 'Assign') : x.k === 'pre' ? 'Pre-prod' : esc(x.label);
      const tip = [x.label + ' ' + bpRange(x.from, x.to), who || (open && 'nobody assigned yet')].filter(Boolean).join(', ');
      const tag = open && !READONLY ? 'button' : 'div';
      return `<${tag}${tag === 'button' ? ` type="button" data-assign="${esc(p.title)}"` : ''} class="bp-bk bp-${x.k}${open ? ' un' : ''}" style="${at(x)}" title="${esc(tip)}">` +
        `<span>${name}</span><small ${words([bpRange(x.from, x.to), 'to ' + bpDm(x.to)])}></small></${tag}>`;
    }).join('');
    const sub = [p.client, p.category].filter(Boolean).join(' \u00b7 ');
    const pin = `<b>${esc(p.title)}</b><small>${esc(sub)}</small>${p.prod_status ? `<small>${esc(p.prod_status)}</small>` : ''}`;
    return `<div class="bp-row${p.status ? ' done' : ''}" data-row="${esc(p.title)}">` +
      (READONLY ? `<div class="pin">${pin}</div>` : `<button type="button" class="pin" data-edit="${esc(p.title)}">${pin}</button>`) +
      `<div class="trk" style="min-height:${lift + n * (BP.fit ? 24 : 38) + 10}px">${now}${lead}${bars}</div></div>`;
  }).join('');

  return `<div class="bp-yr${BP.fit ? ' fit' : ''}" style="--n:${BP_WEEKS}" tabindex="0" role="region" aria-label="Project timelines by week"><div class="in">` +
    `<div class="bp-hd"><div class="pin">Project</div><div class="trk">${months}${days}</div></div>` +
    strip('Leave', off.filter(t => t.type !== 'Holiday'), 'lv') + strip('Holidays', off.filter(t => t.type === 'Holiday'), 'hol') +
    (rows || '<div class="bp-none">No projects in these weeks</div>') + '</div></div>';
}

// ---- Calendar B: the Loc Prod Tracker's OVERVIEW tab. One column per week; each project is two
// rows, who works on it and what is due. Batches of one series sit together.
const dueClass = name => /urgent/i.test(name) ? 'urg' : /kick ?off/i.test(name) ? 'ko' : /^bill/i.test(name) ? 'bill' : /^collect/i.test(name) ? 'col' : /deliver/i.test(name) ? 'del' : 'oth';

function calendarSheet() {
  const w0 = bpFrom(), nowW = bpMon(bpT(bpToday())), W = 7 * BP_DAY;
  const weeks = Array.from({ length: BP_WEEKS }, (_, i) => w0 + i * W);
  const cls = weeks.map(w => w === nowW ? 'now' : w < nowW ? 'past' : '');
  const span = (from, to) => { const out = []; for (let w = bpMon(bpT(from)); w <= bpT(to); w += W) { const c = (w - w0) / W; if (c >= 0 && c < BP_WEEKS) out.push(c); } return out; };
  let mon = '';
  for (let i = 0; i < BP_WEEKS;) {
    const d = new Date(weeks[i]); let j = i;
    while (j < BP_WEEKS && new Date(weeks[j]).getUTCMonth() === d.getUTCMonth()) j++;
    mon += `<th colspan="${j - i}">${MONTHS[d.getUTCMonth()]}${j - i > 1 ? ' ' + d.getUTCFullYear() : ''}</th>`; i = j;
  }
  const days = weeks.map((w, c) => `<th class="${cls[c]}">${new Date(w).getUTCDate()}\u2013${new Date(w + 6 * BP_DAY).getUTCDate()}</th>`).join('');

  const band = (label, list, k) => {
    const at = {};
    list.forEach(t => span(t.from, t.to).forEach(c => (at[c] = at[c] || []).push(t)));
    if (!Object.keys(at).length) return '';
    return `<tr class="bp-off-row"><td class="c">${label}</td><td class="p"><span class="ph">${label}</span></td>` + weeks.map((w, c) => {
      const text = (at[c] || []).map(t => k === 'hol' ? t.note || bpRange(t.from, t.to) : `${t.who} ${bpRange(t.from, t.to)}`);
      return `<td class="${cls[c]}${text.length ? ' ' + k : ''}">${text.map(esc).join('<br>')}</td>`;
    }).join('') + '</tr>';
  };
  const off = BOOT.timeoff || [];

  const rows = BOOT.projects.filter(p => p.status !== 'Cancelled').map(p => {
    const work = {}, due = {}, put = (c, k, who, open) => {
      const x = (work[c] = work[c] || {})[k] = (work[c] || {})[k] || { who: new Set(), open };
      if (who) x.who.add(who);
    };
    if (p.pre_from && p.pre_to) span(p.pre_from, p.pre_to).forEach(c => put(c, 'pre'));
    p.rows.forEach(r => span(r.start, r.end).forEach(c => r.phase.split('+').forEach(ph => put(c, ph.toLowerCase(), r.engineer))));
    BP_PH.slice(1).forEach(([k, , ph]) => { const d = bpDates(p, k); if (p.needs.includes(ph) && d.from && d.to) span(d.from, d.to).forEach(c => put(c, k, '', true)); });
    if (p.deadline) span(p.deadline, p.deadline).forEach(c => (due[c] = due[c] || []).push({ k: 'sub', name: 'Submission', date: p.deadline }));
    p.deliverables.forEach((x, i) => span(x.date, x.date).forEach(c => (due[c] = due[c] || []).push({ ...x, i, k: dueClass(x.name) })));
    return { p, work, due, first: Math.min(...Object.keys(work).concat(Object.keys(due)).map(Number), 9999) };
  }).filter(r => r.first !== 9999);
  const group = r => r.p.series || r.p.title, start = {};
  rows.forEach(r => { start[group(r)] = Math.min(start[group(r)] === undefined ? 9999 : start[group(r)], r.first); });
  rows.sort((a, b) => start[group(a)] - start[group(b)] || group(a).localeCompare(group(b)) || a.first - b.first || byDue(a.p, b.p));

  let body = band('Leave', off.filter(t => t.type !== 'Holiday'), 'lv') + band('Holidays', off.filter(t => t.type === 'Holiday'), 'hol'), last = null;
  rows.forEach(({ p, work, due }, i) => {
    body += `<tr class="gap${last === group(rows[i]) ? ' same' : ''}"><td colspan="${BP_WEEKS + 2}"></td></tr>`;
    last = group(rows[i]);
    // The tracker writes the director beside the recordist; with no recording, beside the first phase.
    const lead = (bpPhases(p).find(x => x.k === 'dub') || bpPhases(p)[0] || {}).k;
    const cells = weeks.map((w, c) => `<td class="${cls[c]}">` + BP_PH.filter(([k]) => work[c] && work[c][k]).map(([k, label]) => {
      const x = work[c][k], who = x.who.size ? [...x.who].join(' & ') : x.open ? (READONLY ? 'Unassigned' : 'Assign') : 'Pre-prod';
      const dir = k === lead ? p.director : '', tag = x.open && !READONLY ? 'button' : 'div';
      return `<${tag}${tag === 'button' ? ` type="button" data-assign="${esc(p.title)}"` : ''} class="bk bp-${k}${x.open ? ' un' : ''}" title="${esc(label + ': ' + (dir ? dir + ' / ' : '') + who)}">${dir ? `<b>${esc(dir)}</b>` : ''}<span>${esc(who)}</span></${tag}>`;
    }).join('') + '</td>').join('');
    // Flagged beside the name until the urgent date has passed.
    const urgent = p.deliverables.some(x => dueClass(x.name) === 'urg' && x.date >= bpToday());
    const name = `<b>${esc(p.title)}</b>${urgent ? '<span class="urg-t">Urgent</span>' : ''}`;
    body += `<tr class="work" data-row="${esc(p.title)}"><td class="c">${esc(p.client)}</td><td class="p">` +
      (READONLY ? name : `<button type="button" class="nm" data-edit="${esc(p.title)}">${name}</button>`) + (p.prod_status ? `<small>${esc(p.prod_status)}</small>` : '') + `</td>${cells}</tr>`;
    if (Object.keys(due).length) body += '<tr class="ms"><td class="c"></td><td class="p">Due dates</td>' + weeks.map((w, c) => `<td class="${cls[c]}">` + (due[c] || []).sort((a, b) => a.date.localeCompare(b.date)).map(x => {
      const sub = [x.note, bpDm(x.date)].filter(Boolean).join(' \u00b7 '), tag = x.i !== undefined && !READONLY ? 'button' : 'div';
      return `<${tag}${tag === 'button' ? ` type="button" data-dv="${esc(p.title)}" data-i="${x.i}"` : ''} class="due ${x.k}" title="${esc(x.name + ', ' + sub)}"><b>${esc(x.name)}</b><small>${x.note ? esc(x.note) + ' \u00b7 ' : ''}<span class="nw">${bpDm(x.date)}</span></small></${tag}>`;
    }).join('') + '</td>').join('') + '</tr>';
  });
  if (!rows.length) body += `<tr><td class="p none" colspan="${BP_WEEKS + 2}">No projects in these weeks</td></tr>`;
  return '<div class="bp-sh" tabindex="0" role="region" aria-label="Project timelines by week, tracker layout"><table><thead>' +
    `<tr class="mon"><th class="c"></th><th class="p"></th>${mon}</tr><tr class="days"><th class="c">Client</th><th class="p">Project</th>${days}</tr></thead><tbody>${body}</tbody></table></div>`;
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
  const list = BOOT.projects.filter(p => p.status !== 'Cancelled' && String(p.deadline || '').startsWith(key)).sort(byDue);
  if (!list.length) return '<div class="bp-none box">No submissions due this month</div>';
  const dash = '<span class="bp-dim">\u2013</span>';
  return '<div class="bp-tw"><table class="bp-t"><thead><tr><th>Due</th><th>Project</th><th>Director</th><th>Pre-production</th><th>Recording</th><th>Editing</th><th>Mixing</th><th class="tl">Timeline</th></tr></thead><tbody>' +
    list.map(p => {
      const ph = bpPhases(p), left = Math.round((bpT(p.deadline) - today) / BP_DAY);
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
      const when = p.status === 'Complete' ? 'complete' : left < 0 ? `${-left} day${left === -1 ? '' : 's'} ago` : left === 0 ? 'today' : `in ${left} day${left === 1 ? '' : 's'}`;
      return `<tr data-row="${esc(p.title)}"><td class="due">${bpDm(p.deadline)}<small>${DAY_NAMES[(new Date(bpT(p.deadline)).getUTCDay() + 6) % 7]}, ${when}</small></td>` +
        `<td>${READONLY ? `<b>${esc(p.title)}</b>` : `<button type="button" class="bp-link" data-edit="${esc(p.title)}">${esc(p.title)}</button>`}<br><small>${esc([p.client, p.category].filter(Boolean).join(' \u00b7 '))}</small></td>` +
        `<td>${esc(p.director) || dash}</td><td>${cell('pre')}</td><td>${cell('dub')}</td><td>${cell('edit')}</td><td>${cell('mix')}</td><td>${mini}</td></tr>`;
    }).join('') + '</tbody></table></div>';
}

function wireCalendar() {
  const on = (sel, fn) => document.querySelectorAll('#view ' + sel).forEach(b => b.addEventListener('click', () => fn(b)));
  on('[data-choose]', b => { BP.cal = calChoice(b.dataset.choose); BP.scroll = null; paint(); });
  on('[data-dv]', b => deliverableForm(b.dataset.dv, bpFind(b.dataset.dv).deliverables[+b.dataset.i]));
  on('[data-cal]', b => { BP.view = b.dataset.cal; paint(); });
  on('[data-fit]', () => { BP.fit = !BP.fit; paint(); });
  on('[data-shift]', b => {
    const n = +b.dataset.shift;
    BP.from = n ? bpFrom() + n * 7 * BP_DAY : null; BP.scroll = null; paint();
  });
  on('[data-month]', b => { const [y, m] = bpMonth(), d = new Date(Date.UTC(y, m + +b.dataset.month, 1)); BP.month = [d.getUTCFullYear(), d.getUTCMonth()]; paint(); });
  on('[data-edit]', b => projectForm(b.dataset.edit));
  on('[data-assign]', b => { BP.hot = b.dataset.assign; BP.allQueue = true; goTo('schedule'); });
  if ($('calAdd')) $('calAdd').addEventListener('click', () => projectForm(null));
  if ($('calOff')) $('calOff').addEventListener('click', timeOffForm);
  const y = document.querySelector('.bp-yr, .bp-sh');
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
  const y = document.querySelector('.bp-yr:not(.fit), .bp-sh'), bar = el.querySelector('.bp-bk, .bp-due, .bk');
  if (y && bar) {
    const sheet = y.matches('.bp-sh');
    const pin = sheet ? 0 : el.querySelector('.pin').offsetWidth;
    const x = sheet ? bar.closest('td').offsetLeft - el.querySelector('.p').offsetWidth - el.querySelector('.c').offsetWidth : bar.offsetLeft;
    if (x < y.scrollLeft || x > y.scrollLeft + y.clientWidth - pin - 150) y.scrollLeft = Math.max(0, x - 120);
  }
}

// ---- the side panel every form on these pages opens in
function panel(title, body, foot, onSubmit) {
  closeCal();
  document.querySelectorAll('dialog.bp-dr').forEach(d => d.remove());
  const d = document.createElement('dialog');
  d.className = 'bp-dr';
  d.setAttribute('aria-label', title);
  d.innerHTML = `<form method="dialog" novalidate><header><h2>${esc(title)}</h2><button type="button" class="bp-x" data-close aria-label="Close">${BP_X}</button></header>` +
    `<div class="bd">${body}<div class="bp-errs" role="alert"></div></div><footer>${foot}<button type="button" class="btn" data-close>Cancel</button></footer></form>`;
  document.body.appendChild(d);
  d.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => d.close()));
  d.addEventListener('cancel', e => { if (CAL) { e.preventDefault(); closeCal(); } });
  d.addEventListener('mousedown', e => { if (e.target === d) d.close(); });
  d.addEventListener('close', () => { if (CAL) closeCal(); d.remove(); });
  d.querySelector('form').addEventListener('submit', async e => {
    e.preventDefault();
    const btn = d.querySelector('footer .primary'), was = btn.textContent;
    btn.disabled = true; btn.textContent = 'Saving\u2026';
    let errs;
    try { errs = await onSubmit(d); } catch (x) { errs = ['That did not save. Check the connection and try again.']; }
    if (!errs) { d.close(); return; }
    btn.disabled = false; btn.textContent = was;
    d.querySelector('.bp-errs').innerHTML = errs.map(x => `<div>${esc(x)}</div>`).join('');
    d.querySelector('.bp-errs').scrollIntoView({ block: 'nearest' });
  });
  wireBoxes(d);
  d.showModal();
  return d;
}
function wireBoxes(root) {
  root.querySelectorAll('.dbox input').forEach(el => el.addEventListener('blur', () => {
    const t = parseDay(el.value);
    el.classList.toggle('bad', t != null && Number.isNaN(t));
    if (t != null && !Number.isNaN(t)) el.value = dayLabel(t);
  }));
  root.querySelectorAll('.dbox .cal').forEach(btn => btn.addEventListener('click', ev => {
    ev.stopPropagation();
    const box = root.querySelector('#' + btn.dataset.for);
    if (CAL && CAL.box === box) return closeCal();
    openCal(box, btn.parentNode, () => box.classList.remove('bad'));
  }));
}
// What the server is sent for a date box: the ISO day, blank, or the text itself so it is refused.
const boxDay = id => { const v = $(id).value.trim(), t = parseDay(v); return t == null ? '' : Number.isNaN(t) ? v : isoOf(t); };

// ---- add or edit a project
function projectForm(title) {
  const p = title ? bpFind(title) : null, L = BOOT.lists;
  const opt = (list, cur, blank) => `<option value="">${blank}</option>` + list.filter(Boolean).map(x => `<option${x === cur ? ' selected' : ''}>${esc(x)}</option>`).join('');
  const body = `<div class="f"><label for="c_title">Project name</label><input type="text" id="c_title" value="${p ? esc(p.title) : ''}" autocomplete="off"></div>` +
    `<div class="g2"><div class="f"><label for="c_client">Client</label><input type="text" id="c_client" list="c_clients" value="${p ? esc(p.client) : ''}" autocomplete="off"><datalist id="c_clients">${(BOOT.clients || []).map(c => `<option>${esc(c)}</option>`).join('')}</datalist></div>` +
    `<div class="f"><label for="c_cat">Project category</label><select id="c_cat">${opt(L.categories, p && p.category, 'Choose')}</select></div></div>` +
    '<div class="bp-ph"><span></span><span class="hd">Start</span><span class="hd">End</span>' +
    BP_PH.map(([k, t]) => { const d = p ? bpDates(p, k) : { from: '', to: '' };
      return `<span><i class="bp-${k}"></i>${t}</span>${dateBox('c_' + k + '_from', t + ' start', d.from, 'e.g. 4 Jan')}${dateBox('c_' + k + '_to', t + ' end', d.to, 'e.g. 15 Jan')}`; }).join('') + '</div>' +
    `<div class="g2"><div class="f"><label for="c_due">Submission date</label>${dateBox('c_due', 'Submission date', p ? p.deadline : '', 'e.g. 20 Jan')}</div>` +
    `<div class="f"><label for="c_status">Production status</label><select id="c_status">${opt(L.statuses, p && p.prod_status, 'None')}</select></div></div>`;
  const d = panel(p ? 'Edit project' : 'Add project', body, `<button class="btn primary">${p ? 'Save' : 'Add project'}</button>`, async () => {
    const v = { original_title: p ? p.title : '', title: $('c_title').value.trim(), client: $('c_client').value.trim(),
      category: $('c_cat').value, prod_status: $('c_status').value, deadline: boxDay('c_due') };
    BP_PH.forEach(([k]) => { v[k + '_from'] = boxDay('c_' + k + '_from'); v[k + '_to'] = boxDay('c_' + k + '_to'); });
    const r = await post('/api/save-overview', v);
    if (!r.ok) return errorList(r);
    took(r);
    BP.hot = r.title;
    const due = r.project.deadline;
    if (BP.view === 'month') BP.month = [+due.slice(0, 4), +due.slice(5, 7) - 1];
    else if (bpT(due) < bpFrom() || bpT(due) >= bpFrom() + BP_WEEKS * 7 * BP_DAY) { BP.from = bpMon(bpT(due)) - 12 * 7 * BP_DAY; BP.scroll = null; }
    if (!TEAM_VIEWS.includes(VIEW) || r.created) VIEW = 'calendar';
    paint();
    const named = r.renamed ? ` as \u201c${r.title}\u201d, because that name is taken` : '';
    const team = ['Technical Team', () => { BP.hot = r.title; BP.allQueue = true; goTo('schedule'); }];
    if (r.created) toast(`Added to every page${named}.`, (r.needs.length ? [['Assign engineers', team[1]]] : []).concat([['Assign creative team', () => openCreative(r.title)]]));
    else if (r.over && r.over.length) toast(`${r.moved.join(', ')} moved with the dates. Now over ${BOOT.limit} projects at once: ${r.over.map(o => `${o.engineer}, week of ${bpDm(o.week)}`).join('; ')}.`, [team]);
    else toast(r.moved ? `Saved. ${r.moved.join(', ')} moved with the dates.` : `Saved${named}.`, r.needs.length && r.moved ? [['Assign engineers', team[1]]] : []);
    return null;
  });
  d.querySelector('#c_title').focus();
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
      if (!r.ok) return errorList(r);
      took(r); paint(); toast('Leave and holidays saved.');
      return null;
    });
  // A leave's note, typed in the sheet, survives a save here.
  d.querySelectorAll('.bp-to').forEach((r, i) => { r._was = list[i]; });
  d.addEventListener('click', e => { const x = e.target.closest('.bp-to .bp-x'); if (x) x.closest('.bp-to').remove(); });
  $('to_add').addEventListener('click', () => { $('to_rows').insertAdjacentHTML('beforeend', row({})); const el = $('to_rows').lastElementChild; wireBoxes(el); el.querySelector('.nm').focus(); });
}

// ---------------------------------------------------------------- Technical Team: needs engineers

function teamQueue() {
  if (READONLY) return '';
  const all = bpWaiting();
  if (!all.length) return '';
  const list = BP.allQueue ? all : all.slice(0, 5);
  const picks = [['Dub', 'dub', 'Recordist'], ['Edit', 'edit', 'Editor'], ['Mix', 'mix', 'Mixer']];
  return '<div class="bp-q"><h2>Needs engineers</h2>' + list.map((p, i) => `<form class="qr" data-row="${esc(p.title)}">` +
    `<div class="t"><b>${esc(p.title)}</b><small>${esc(p.client)} \u00b7 due ${bpDm(p.deadline)}</small></div>` +
    picks.map(([ph, k, label]) => {
      const d = bpDates(p, k), when = d.from ? bpRange(d.from, d.to) : '';
      if (!p.needs.includes(ph)) { const who = bpWho(p, ph).join(' + '); return `<div class="f"><label>${who ? label : ''}</label><div class="have">${esc(who)}</div></div>`; }
      return `<div class="f"><label for="q${i}${k}"><i class="bp-${k}"></i>${label}, ${when}</label><select id="q${i}${k}" data-k="${k}"><option>Auto</option>${BOOT.engineers.map(e => `<option>${esc(e)}</option>`).join('')}</select></div>`;
    }).join('') +
    `<div class="fl"><label><input type="checkbox" data-f="music"${p.music ? ' checked' : ''}> Music</label><label><input type="checkbox" data-f="special"${p.special ? ' checked' : ''}> Special</label><label><input type="checkbox" data-f="atmos"${p.atmos ? ' checked' : ''}> Atmos</label></div>` +
    `<div class="ac"><button class="btn small primary">Assign</button><button type="button" class="bp-add" data-more="${esc(p.title)}">More options</button></div><div class="bp-errs" role="alert"></div></form>`).join('') +
    (all.length > list.length ? `<div class="mo"><button type="button" class="bp-add" id="qAll">Show all ${all.length}</button></div>` : '') + '</div>';
}
function wireTeamQueue() {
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
      [['See it in the calendar', () => { BP.view = 'year'; BP.hot = r.title; goTo('calendar'); }]]);
  }));
  document.querySelectorAll('.bp-q [data-more]').forEach(b => b.addEventListener('click', () => { goTo('projects'); openForm(b.dataset.more); }));
  if ($('qAll')) $('qAll').addEventListener('click', () => { BP.allQueue = true; paint(); });
  bpFlash();
}

// ---------------------------------------------------------------- Creative Leads

function openCreative(title) {
  const p = bpFind(title);
  BP.open = title; BP.errs = [];
  BP.draft = JSON.parse(JSON.stringify({ director: p.director, episodes: p.episodes, vocal_director: p.vocal_director, lyricist: p.lyricist, dub_linguist: p.dub_linguist, sub_linguist: p.sub_linguist }));
  if (!bpCurrent(p)) BP.past = true;
  BP.hot = title;
  goTo('creative');
  const f = $('q_director'); if (f) f.focus();
}
const lingText = l => !l.length ? '' : l[0].from ? '<div class="bp-ep">' + l.map(x => `<span>${x.from === x.to ? 'Ep ' + x.from : `Eps ${x.from}\u2013${x.to}`}</span><span>${esc(x.name)}</span>`).join('') + '</div>' : esc(l.map(x => x.name).join(', '));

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
      `<td>${lingText(p.dub_linguist) || dash}</td><td>${lingText(p.sub_linguist) || dash}</td><td>${esc(p.vocal_director) || dash}</td><td>${esc(p.lyricist) || dash}</td>` +
      (READONLY ? '' : `<td class="r"><button type="button" class="btn small" data-cl="${esc(p.title)}" aria-expanded="${open}">${open ? 'Close' : 'Edit'}</button></td>`) + '</tr>';
    if (open) h += `<tr class="ed"><td colspan="8">${creativeForm()}</td></tr>`;
  });
  return h + '</tbody></table></div>';
}
function creativeForm() {
  const c = BP.draft;
  const text = (k, label, x) => `<div class="f"><label for="q_${k}">${label}</label><input type="text" id="q_${k}" data-c="${k}" value="${esc(c[k])}" autocomplete="off"${x || ''}></div>`;
  const ling = (k, label) => {
    const l = c[k], per = !!(l[0] && l[0].from !== undefined);
    return `<div class="wide" role="group" aria-label="${label}"><div class="lh"><span>${label}</span><span class="bp-seg"><button type="button" class="btn small${per ? '' : ' on'}" data-per="${k}" data-v="0">One</button><button type="button" class="btn small${per ? ' on' : ''}" data-per="${k}" data-v="1">Per episode</button></span></div>` +
      (per ? l.map((x, i) => `<div class="er"><input type="text" inputmode="numeric" aria-label="From episode" data-l="${k}.${i}.from" value="${esc(x.from)}"><span>to</span><input type="text" inputmode="numeric" aria-label="To episode" data-l="${k}.${i}.to" value="${esc(x.to)}"><input type="text" aria-label="Name" data-l="${k}.${i}.name" value="${esc(x.name)}" autocomplete="off"><button type="button" class="bp-x" data-rm="${k}.${i}" aria-label="Remove">${BP_X}</button></div>`).join('') + `<button type="button" class="bp-add" data-more="${k}">+ Add episodes</button>`
        : `<input type="text" aria-label="${label}" data-l="${k}.0.name" value="${esc(l.map(x => x.name).join(', '))}" autocomplete="off">`) + '</div>';
  };
  return `<form class="bp-ced" id="clForm">${text('director', 'Director / Project Lead')}${text('episodes', 'Number of episodes', ' inputmode="numeric"')}${text('vocal_director', 'Vocal Director')}${text('lyricist', 'Lyricist')}` +
    `${ling('dub_linguist', 'Dub Linguist')}${ling('sub_linguist', 'Sub Linguist')}<div class="ac"><button class="btn small primary">Save</button><button type="button" class="btn small" data-cl="${esc(BP.open)}">Cancel</button><div class="bp-errs" role="alert">${BP.errs.map(x => `<div>${esc(x)}</div>`).join('')}</div></div></form>`;
}
function wireCreative() {
  if ($('bpPast')) $('bpPast').addEventListener('click', () => { BP.past = !BP.past; paint(); });
  document.querySelectorAll('#view [data-cl]').forEach(b => b.addEventListener('click', () => {
    if (BP.open === b.dataset.cl) { BP.open = null; paint(); } else openCreative(b.dataset.cl);
  }));
  const f = $('clForm');
  if (f) {
    const c = BP.draft;
    f.addEventListener('input', e => {
      const t = e.target;
      if (t.dataset.c) c[t.dataset.c] = t.value;
      if (t.dataset.l) { const [k, i, key] = t.dataset.l.split('.'); (c[k][i] = c[k][i] || { name: '' })[key] = t.value; if (c[k][0].from === undefined) c[k].length = 1; }
    });
    f.addEventListener('click', e => {
      const per = e.target.closest('[data-per]'), more = e.target.closest('[data-more]'), rm = e.target.closest('[data-rm]');
      if (!per && !more && !rm) return;
      const eps = parseInt(c.episodes, 10) || 1;
      if (per) {
        const k = per.dataset.per, name = (c[k][0] || {}).name || '';
        c[k] = per.dataset.v === '1' ? (c[k][0] && c[k][0].from !== undefined ? c[k] : [{ from: 1, to: eps, name }]) : [{ name }];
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
      e.preventDefault();
      const b = f.querySelector('.primary'); b.disabled = true; b.textContent = 'Saving\u2026';
      let r;
      try { r = await post('/api/set-creative', { title: BP.open, ...c }); } catch (x) { r = { ok: false }; }
      if (!r.ok) { BP.errs = errorList(r); paint(); return; }
      took(r); BP.open = null; BP.errs = []; BP.hot = r.title; paint();
      toast(`${r.title}: creative team saved.`, r.creative.director ? [['See it in the calendar', () => { BP.view = 'year'; BP.hot = r.title; goTo('calendar'); }]] : []);
    });
  }
  bpFlash();
}

// ---------------------------------------------------------------- Weekly Due Dates

// The due dates every project brings with it, from its own dates.
const ownDue = p => BP_PH.slice(1).map(([k, label]) => ({ k, date: bpDates(p, k).to, name: label + ' ends' })).filter(x => x.date)
  .concat(p.deadline ? [{ k: 'due', date: p.deadline, name: 'Submission due' }] : []);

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

  if (BP.wd === 'all') {
    if (!list.length) return h + '<div class="bp-none box">No projects yet</div>';
    const day = d => d ? `${DAY_NAMES[(new Date(bpT(d)).getUTCDay() + 6) % 7]} ${bpDm(d)}` : '<span class="bp-dim">\u2013</span>';
    return h + '<div class="bp-tw"><table class="bp-t"><thead><tr><th>Project</th><th>Recording ends</th><th>Editing ends</th><th>Mixing ends</th><th>Submission due</th><th class="wide">Other deliverables</th></tr></thead><tbody>' +
      list.map(p => `<tr data-row="${esc(p.title)}"><td><b>${esc(p.title)}</b><br><small>${esc(p.client)}</small></td>${['dub', 'edit', 'mix'].map(k => `<td class="nw">${day(bpDates(p, k).to)}</td>`).join('')}<td class="nw"><b>${day(p.deadline)}</b></td>` +
        `<td><div class="dl">${p.deliverables.map(x => `<span class="nw">${day(x.date)}</span>${item(p, x)}`).join('')}</div>${READONLY ? (p.deliverables.length ? '' : '<span class="bp-dim">\u2013</span>') : `<button type="button" class="bp-add" data-new="${esc(p.title)}">+ Add</button>`}</td></tr>`).join('') + '</tbody></table></div>';
  }
  const inWeek = d => d >= ds[0] && d <= ds[6];
  const rows = BOOT.projects.filter(p => p.status !== 'Cancelled' && ownDue(p).concat(p.deliverables).some(x => inWeek(x.date))).sort(byDue);
  if (!rows.length) return h + '<div class="bp-none box">Nothing due this week</div>';
  return h + `<div class="bp-tw"><table class="bp-t wk"><thead><tr><th>Project</th>${ds.map((d, i) => `<th class="${d === bpToday() ? 'now' : ''}">${DAY_NAMES[i]} ${bpDm(d)}</th>`).join('')}</tr></thead><tbody>` +
    rows.map(p => `<tr data-row="${esc(p.title)}"><td><b>${esc(p.title)}</b><br><small>${esc(p.client)}</small></td>${ds.map((d, i) => `<td class="${i > 4 ? 'we' : ''}">` +
      ownDue(p).filter(x => x.date === d).map(x => `<div class="dv bp-${x.k}">${x.name}</div>`).join('') + p.deliverables.filter(x => x.date === d).map(x => item(p, x)).join('') +
      (READONLY ? '' : `<button type="button" class="plus" data-new="${esc(p.title)}" data-d="${d}" aria-label="Add a deliverable for ${esc(p.title)}, ${bpDm(d)}">+ Add</button>`) + '</td>').join('')}</tr>`).join('') + '</tbody></table></div>';
}
function wireWeekly() {
  const on = (sel, fn) => document.querySelectorAll('#view ' + sel).forEach(b => b.addEventListener('click', () => fn(b)));
  on('[data-wd]', b => { BP.wd = b.dataset.wd; paint(); });
  on('[data-week]', b => { const n = +b.dataset.week; BP.week = n ? (BP.week == null ? bpMon(bpT(bpToday())) : BP.week) + n * 7 * BP_DAY : null; paint(); });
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
    if (!r.ok) return errorList(r);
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
    async () => $('d_p').value ? send({ name: $('d_n').value, date: boxDay('d_d'), note: $('d_t').value }) : ['Choose the project.']);
  $(title ? 'd_n' : 'd_p').focus();
  if (was) $('d_rm').addEventListener('click', async () => {
    const errs = await send(null);
    if (errs) d.querySelector('.bp-errs').innerHTML = errs.map(e => `<div>${esc(e)}</div>`).join(''); else { d.close(); toast(`${was.name} removed.`); }
  });
}

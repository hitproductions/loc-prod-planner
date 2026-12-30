// How the pages move (chosen from mockups, 2026-12-31).
//
// Every change redraws the whole page, so nothing here is asked to animate: `before` notes where
// things were, `after` compares, and what is new, gone or somewhere else is played from the old
// place to the new one. The page is already finished and usable underneath. Anything that goes
// wrong here is swallowed, because a planner that does not move still works.
const Motion = (() => {
  const OUT = 'cubic-bezier(.16,1,.3,1)', AWAY = 'cubic-bezier(.4,0,1,1)', TRAVEL = 'cubic-bezier(.65,0,.35,1)';
  const calm = () => matchMedia('(prefers-reduced-motion:reduce)').matches;
  const all = (sel, root) => [...(root || document).querySelectorAll(sel)];
  const go = (el, frames, duration, delay, easing) => el.animate(frames, { duration, delay: delay || 0, easing: easing || OUT, fill: 'backwards' });
  const DRAW = [{ clipPath: 'inset(0 100% 0 0)' }, { clipPath: 'inset(0 0 0 0)' }];
  const FADE = [{ opacity: 0 }, { opacity: 1 }];

  const table = () => document.querySelector('#view :is(.bp-yr,.gridwrap,.bp-tw,table.projects)');
  const onScreen = (r, c) => r.bottom > c.top && r.top < Math.min(c.bottom, innerHeight) && r.right > c.left && r.left < Math.min(c.right, innerWidth);
  const visible = (els, c) => els.filter(el => onScreen(el.getBoundingClientRect(), c));
  const rowsNow = () => all('#view .bp-row[data-row], #view tr[data-row], #view tr[data-title]').filter(r => !r.hidden);
  const rowKey = r => r.dataset.row || r.dataset.title;
  const tabAt = sel => { const el = document.querySelector(sel); return el && el.getBoundingClientRect(); };

  // What the page is showing. When any of this differs, the rows cannot be compared one by one.
  const showing = () => ({
    view: VIEW, cal: BP.view, fit: BP.fit, wd: BP.wd, mode: SCHED && SCHED.mode, loading: !!document.querySelector('#view .loading'),
    from: bpFrom(), month: bpMonth().join(), week: BP.week == null ? bpMon(bpT(bpToday())) : BP.week,
  });
  let last = null;

  function look() {
    const c = table(), rows = new Map(), weeks = new Map();
    if (c) {
      const cr = c.getBoundingClientRect();
      rowsNow().forEach(el => { const r = el.getBoundingClientRect();
        rows.set(rowKey(el), { el, y: r.top - cr.top + c.scrollTop, x: r.left - cr.left + c.scrollLeft, h: r.height, seen: onScreen(r, cr) }); });
      all('.gridwrap .bk[data-p]').forEach(el => { const k = [el.dataset.p, el.dataset.ph, el.dataset.wk].join('|');
        if (!weeks.has(k)) weeks.set(k, []);
        weeks.get(k).push({ el, who: el.dataset.from, r: el.getBoundingClientRect() }); });
    }
    return { c, scroll: c && c.scrollLeft, bottom: c && c.getBoundingClientRect().bottom, rows, weeks, nav: tabAt('.nav .on'), sub: tabAt('#subnav:not([hidden]) .on') };
  }

  // ---- switching sections: the tab's marker glides across and the page fades in
  function glide(bar, was, line) {
    const on = bar && bar.querySelector('.on');
    if (!on || !was || !was.width) return;
    const b = bar.getBoundingClientRect(), r = on.getBoundingClientRect();
    if (Math.abs(r.left - was.left) < 1) return;
    const m = document.createElement('i');
    m.className = 'mo-mark'; m.setAttribute('aria-hidden', 'true');
    Object.assign(m.style, { left: r.left - b.left + bar.scrollLeft + 'px', top: (line ? r.bottom - 3 : r.top) - b.top + 'px', width: r.width + 'px', height: (line ? 3 : r.height) + 'px' });
    bar.appendChild(m); bar.classList.add('mo-go');
    go(m, [{ transform: `translateX(${was.left - r.left}px) scaleX(${was.width / r.width})` }, { transform: 'none' }], 360)
      .onfinish = () => { m.remove(); if (!bar.querySelector('.mo-mark')) bar.classList.remove('mo-go'); };
  }

  // ---- a table appears: its bars draw from left to right, as the weeks run
  function draw() {
    const c = table();
    if (!c || document.querySelector('.pw')) return;                 // engineers' phone pages stay still
    const cr = c.getBoundingClientRect(), grid = c.classList.contains('gridwrap');
    const share = (at, from, size) => Math.max(0, Math.min(1, (at - from) / Math.max(1, size)));
    const place = el => { const r = el.getBoundingClientRect(); return [el, share(r.left, cr.left, cr.width), share(r.top, cr.top, cr.height)]; };
    const bars = visible(all('.bp-bk, .bk, .bp-mini i', c), cr).map(place), rest = visible(all('.bp-due, .bp-dir, .bp-off', c), cr).map(place);
    const cells = bars.length ? [] : visible(all('tbody td', c), cr).map(place);
    bars.forEach(([el, x, y]) => go(el, DRAW, 520, grid ? y * 320 + x * 80 : x * 300 + y * 120));
    rest.forEach(([el, x]) => go(el, FADE, 260, 240 + x * 300));
    cells.forEach(([el, , y]) => go(el, [{ opacity: 0, clipPath: 'inset(0 60% 0 0)' }, { opacity: 1, clipPath: 'inset(0 0 0 0)' }], 420, y * 240));
  }

  // ---- other weeks: the calendar rolls along, its project names staying put
  function roll(weeks) {
    const y = document.querySelector('.bp-yr');
    if (y) {
      const px = Math.max(-y.clientWidth, Math.min(y.clientWidth, weeks * y.querySelector('.trk').offsetWidth / BP_WEEKS));
      all('.bp-hd .trk > *, .bp-row .trk > *', y).forEach(el => go(el, [{ transform: `translateX(${px}px)` }, { transform: 'none' }], 560));
    } else all('.bp-tw :is(th,td):not(:first-child)').forEach(el => go(el, [{ opacity: 0, transform: `translateX(${Math.sign(weeks) * 64}px)` }, { opacity: 1, transform: 'none' }], 380));
  }

  // The rows that stayed slide from their old places to their new ones.
  function settle(was, now, ms, delay) {
    now.rows.forEach((n, k) => { const o = was.rows.get(k); if (!o || !(o.seen || n.seen)) return;
      if (Math.abs(o.y - n.y) > 1) go(n.el, [{ transform: `translateY(${o.y - n.y}px)` }, { transform: 'none' }], ms, delay); });
  }
  function opened(row) {
    const { el } = row;
    el.classList.remove('bp-flash');                                 // opening up already points at it
    if (el.tagName === 'TR') { go(el, FADE, 300, 160); all('.bp-mini i', el).forEach((b, i) => go(b, DRAW, 420, 280 + i * 90)); return; }
    go(el, [{ clipPath: 'inset(0 0 100% 0)' }, { clipPath: 'inset(0 0 0 0)' }], 380);
    all('.pin', el).forEach(p => go(p, FADE, 260, 180));
    all('.bp-bk, .bp-due, .bp-dir', el).forEach((b, i) => go(b, DRAW, 420, 280 + i * 90));
  }
  // The row is gone from the page, so a copy of it leaves, inside copies of what held it.
  function slidOut(row, was, now) {
    const cr = now.c.getBoundingClientRect(), bare = el => { const x = el.cloneNode(false); x.removeAttribute('id'); return x; };
    const copy = row.el.cloneNode(true);
    copy.classList.remove('bp-flash');
    let top = copy;
    for (const el of row.held) { const x = bare(el); x.appendChild(top); top = x; }
    [top, ...all('[id]', top)].forEach(x => x.removeAttribute('id'));
    const shell = document.createElement('div');
    shell.className = 'mo-out'; shell.inert = true; shell.setAttribute('aria-hidden', 'true');
    const y = cr.top - now.c.scrollTop + row.y, head = now.c.querySelector('.bp-hd, thead'), under = head ? Math.max(0, head.getBoundingClientRect().bottom - y) : 0;
    Object.assign(shell.style, { left: cr.left + 'px', top: y + 'px', width: cr.width + 'px', height: row.h + 'px',
      clipPath: `inset(${Math.min(under, row.h)}px 0 ${Math.max(0, Math.min(row.h, y + row.h - was.bottom))}px 0)` });
    Object.assign(top.style, { width: '100%', maxHeight: 'none', height: 'auto', border: '0', margin: '0', overflow: 'hidden' });
    if (was.cols) { copy.closest('table').style.tableLayout = 'fixed'; [...copy.children].forEach((td, i) => { Object.assign(td.style, { width: was.cols[i] + 'px', boxSizing: 'border-box' }); }); }
    shell.appendChild(top); document.body.appendChild(shell);
    top.scrollLeft = was.scroll || 0;
    top.animate([{ transform: 'none' }, { transform: 'translateX(-101%)' }], { duration: 340, easing: AWAY, fill: 'both' }).onfinish = () => shell.remove();
  }
  function rowsChanged(was, now) {
    const plus = [...now.rows.keys()].filter(k => !was.rows.has(k)), minus = [...was.rows.keys()].filter(k => !now.rows.has(k));
    if (!plus.length && !minus.length || plus.length > 2 || minus.length > 2) return;      // a longer or shorter list, not one project
    const gone = minus.map(k => was.rows.get(k)).filter(r => r.seen && now.c);
    gone.forEach(r => slidOut(r, was, now));
    settle(was, now, minus.length ? 320 : 380, gone.length ? 280 : 0);
    plus.map(k => now.rows.get(k)).filter(r => r.seen).forEach(opened);
  }

  // ---- a week changes hands: the block travels to its new engineer
  function weeksChanged(was, now) {
    const moves = [];
    now.weeks.forEach((n, k) => { const o = was.weeks.get(k); if (!o) return;
      const left = o.filter(x => !n.some(y => y.who === x.who)), came = n.filter(x => !o.some(y => y.who === x.who));
      if (left.length === 1 && came.length === 1) moves.push([left[0], came[0]]); });
    if (!moves.length || moves.length > 12) return;
    const cr = now.c.getBoundingClientRect();
    moves.forEach(([o, n]) => {
      const r = n.el.getBoundingClientRect(), dx = r.left - o.r.left, dy = r.top - o.r.top;
      if (!onScreen(o.r, cr) && !onScreen(r, cr)) return;
      const f = n.el.cloneNode(true), shell = document.createElement('div'), css = getComputedStyle(n.el), ms = Math.min(640, 340 + Math.abs(dx) * .35);
      shell.className = 'mo-fly'; shell.inert = true; shell.setAttribute('aria-hidden', 'true');
      Object.assign(shell.style, { left: cr.left + 'px', top: cr.top + 'px', width: now.c.clientWidth + 'px', height: now.c.clientHeight + 'px' });
      // Out of the table it loses the table's own styles, so it carries them.
      const theirs = all('*', n.el);
      [f, ...all('*', f)].forEach((x, i) => { const look = i ? getComputedStyle(theirs[i - 1]) : css;
        ['backgroundColor', 'color', 'fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'padding', 'border', 'boxSizing', 'textAlign', 'display', 'alignItems', 'justifyContent', 'flexDirection'].forEach(k => { x.style[k] = look[k]; }); });
      Object.assign(f.style, { position: 'absolute', margin: '0', left: o.r.left - cr.left + 'px', top: o.r.top - cr.top + 'px', width: r.width + 'px', height: r.height + 'px' });
      shell.appendChild(f); document.body.appendChild(shell);
      n.el.animate([{ opacity: 0 }, { opacity: 0 }], ms);
      f.animate([{ transform: 'none', boxShadow: '0 0 0 rgba(0,0,0,0)' }, { transform: `translate(${dx / 2}px,${dy / 2 - 8}px)`, boxShadow: '0 10px 20px rgba(0,0,0,.22)' },
        { transform: `translate(${dx}px,${dy}px)`, boxShadow: '0 0 0 rgba(0,0,0,0)' }], { duration: ms, easing: TRAVEL, fill: 'both' }).onfinish = () => shell.remove();
    });
  }

  function play(was) {
    const old = last, now = last = showing();
    if (!old) { if (!calm()) draw(); return; }
    if (old.view !== now.view) {
      if (!calm()) { glide(document.querySelector('.nav'), was.nav); if (!$('subnav').hidden) glide($('subnav'), was.sub, true); }
      go($('view'), FADE, 200, 0, 'ease-out');
      if (!calm()) draw();
      return;
    }
    if (calm()) return;
    if (['cal', 'fit', 'wd', 'mode'].some(k => old[k] !== now[k]) || (old.loading && !now.loading) ||
        (now.view === 'calendar' && now.cal === 'month' && old.month !== now.month)) { draw(); return; }
    if (now.view === 'calendar' && now.cal === 'year' && old.from !== now.from) { roll((now.from - old.from) / (7 * BP_DAY)); return; }
    if (now.view === 'weekly' && now.wd === 'week' && old.week !== now.week) { roll(now.week - old.week); return; }
    const is = look();
    if (!was.c || !is.c) return;
    rowsChanged(was, is); weeksChanged(was, is);
  }

  const safely = fn => (...a) => { try { return fn(...a); } catch (e) { console.warn('motion', e); return null; } };
  return {
    // The old rows' holders are noted now: once the page is redrawn they are out of the document.
    before: safely(() => {
      all('.mo-mark, .mo-out, .mo-fly').forEach(x => x.remove()); all('.mo-go').forEach(x => x.classList.remove('mo-go'));
      const was = look(), first = [...was.rows.values()].map(r => r.el).find(el => el.tagName === 'TR');
      was.cols = first && getComputedStyle(first).display === 'table-row' ? [...first.children].map(x => x.getBoundingClientRect().width) : null;
      was.rows.forEach(r => { r.held = []; for (let el = r.el.parentElement; el; el = el === was.c ? null : el.parentElement) r.held.push(el); });
      return was;
    }),
    after: safely(was => { if (was) play(was); }),
    // The panel closes at once; what slides away is a picture of it, so nothing waits for it.
    panelOut: safely(d => {
      if (!d.open || calm()) return;
      const g = document.createElement('div'), shade = document.createElement('div');
      g.className = 'bp-dr mo-panel'; shade.className = 'mo-shade'; g.inert = true; g.setAttribute('aria-hidden', 'true');
      g.append(...[...d.childNodes].map(x => x.cloneNode(true)));
      const from = all('select, .bd', d); all('select, .bd', g).forEach((x, i) => { if (x.tagName === 'SELECT') x.selectedIndex = from[i].selectedIndex; });
      const at = from.filter(x => x.tagName !== 'SELECT').map(x => x.scrollTop);
      all('[id]', g).forEach(x => x.removeAttribute('id'));
      document.body.append(shade, g);
      all('.bd', g).forEach((x, i) => { x.scrollTop = at[i]; });
      shade.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 220, fill: 'both' }).onfinish = () => shade.remove();
      g.animate([{ transform: 'none' }, { transform: 'translateX(100%)' }], { duration: 220, easing: AWAY, fill: 'both' }).onfinish = () => g.remove();
    }),
  };
})();

// Measures the rules in "Layout rules" (AGENTS.md) on the page as drawn. Runs
// inside the page, so it must not refer to anything outside itself.
//
// A bar is a run of controls side by side; a list is a stack of labelled rows.
// Within one of them, controls share a centre line, a button size, a glyph size
// and an ink, and rows share one glyph edge and one text edge.
export function layoutAudit({ titleHeight, buttons }) {
  const near = (a, b, by = 0.76) => Math.abs(a - b) <= by
  const box = e => {
    const r = e.getBoundingClientRect()
    return { x: r.x, y: r.y, w: r.width, h: r.height, cx: r.x + r.width / 2, cy: r.y + r.height / 2 }
  }
  const shown = e => {
    const r = e.getBoundingClientRect()
    if (r.width < 4 || r.height < 4 || r.bottom <= 0 || r.top >= innerHeight) return false
    if (r.right <= 0 || r.left >= innerWidth) return false
    if (!e.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false
    // Under a dialog, or scrolled out of its own container.
    const x = Math.min(innerWidth - 1, Math.max(1, r.x + r.width / 2))
    const y = Math.min(innerHeight - 1, Math.max(1, r.y + r.height / 2))
    const top = document.elementFromPoint(x, y)
    return !!top && (e.contains(top) || top.contains(e))
  }
  // The part of an element that its scrolling containers leave in view.
  const seen = e => {
    let { left, top, right, bottom } = e.getBoundingClientRect()
    for (let p = e.parentElement; p; p = p.parentElement) {
      if (getComputedStyle(p).overflow === 'visible') continue
      const r = p.getBoundingClientRect()
      left = Math.max(left, r.left)
      top = Math.max(top, r.top)
      right = Math.min(right, r.right)
      bottom = Math.min(bottom, r.bottom)
    }
    return { left, top, right, bottom }
  }
  const textBox = e => {
    const walk = document.createTreeWalker(e, NodeFilter.SHOW_TEXT)
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (!n.data.trim() || n.parentElement.closest('svg,[aria-hidden="true"]')) continue
      const range = document.createRange()
      range.selectNodeContents(n)
      const r = range.getBoundingClientRect()
      if (r.width > 1 && r.height > 1) return { x: r.x, cy: r.y + r.height / 2, w: r.width }
    }
  }
  const region = e =>
    e.closest('[role=dialog],[role=menu],[role=listbox]') ??
    e.closest('[data-composer-card],[data-slot=sidebar],[data-slot=rightbar],[data-plugin-panel]') ??
    document.body
  const controls = [...document.querySelectorAll('button,a[href],[role=button],[role=tab],[role=menuitem]')]
    .filter(shown)
    .map(e => {
      const art = [...e.querySelectorAll('svg,img')].find(n => n.getBoundingClientRect().width > 3)
      const style = getComputedStyle(e)
      const text = textBox(e)
      return {
        e,
        label: (e.getAttribute('aria-label') || e.innerText || e.title || '–').trim().slice(0, 40),
        at: box(e),
        glyph: art && box(art),
        ink: art && getComputedStyle(art).color,
        vector: art?.tagName === 'svg',
        text,
        iconOnly: !!art && !text,
        plain: /rgba\(.*, 0\)|transparent/.test(style.backgroundColor),
        rest:
          !e.disabled &&
          e.getAttribute('aria-disabled') !== 'true' &&
          !['aria-pressed', 'aria-selected', 'aria-expanded', 'aria-checked'].some(
            a => e.getAttribute(a) === 'true'
          ) &&
          !e.matches(':hover,:focus-visible'),
        seen: seen(e),
        region: region(e)
      }
    })
    // A control inside another one is part of it.
    .filter((c, _, all) => !all.some(o => o !== c && o.e.contains(c.e)))
  const findings = []
  const report = (rule, members, values) =>
    findings.push({
      rule,
      controls: members.map((c, i) => c.label + ' = ' + values[i])
    })
  const px = n => Math.round(n * 10) / 10
  const compare = (rule, members, pick, by) => {
    const values = members.map(pick)
    const sorted = [...values].sort((a, b) => a - b)
    const middle = sorted[Math.floor(sorted.length / 2)]
    if (values.some(v => !near(v, middle, by))) report(rule, members, values.map(px))
  }

  // Bars: neighbours less than 32px apart whose heights overlap by half.
  const bars = []
  for (const host of new Set(controls.map(c => c.region))) {
    const rest = controls.filter(c => c.region === host).sort((a, b) => a.at.x - b.at.x)
    while (rest.length) {
      const bar = [rest.shift()]
      for (let i = 0; i < rest.length;) {
        const c = rest[i],
          last = bar.at(-1).at
        const overlap = Math.min(last.y + last.h, c.at.y + c.at.h) - Math.max(last.y, c.at.y)
        const gap = c.at.x - (last.x + last.w)
        if (overlap >= Math.min(last.h, c.at.h) / 2 && gap > -1 && gap < 32) bar.push(...rest.splice(i, 1))
        else i++
      }
      if (bar.length > 1) bars.push(bar)
    }
  }
  // Beside a two-line label, a control is level with the pair, not with one line of it.
  const level = bar => {
    let host = bar[0].e
    while (!bar.every(c => host.contains(c.e))) host = host.parentElement
    const branch = c => [...host.children].find(child => child.contains(c.e)) ?? c.e
    return bar.every(c => near(box(branch(c)).cy, box(branch(bar[0])).cy))
  }
  for (const bar of bars) {
    if (!level(bar)) compare('one centre line in a bar', bar, c => c.at.cy)
    // A 12px chevron only says that a menu opens.
    const icons = bar.filter(c => c.iconOnly && c.vector && c.glyph.w > 12.5)
    if (icons.length > 1) {
      compare('one icon button size in a bar', icons, c => c.at.h)
      compare('one glyph size in a bar', icons, c => Math.max(c.glyph.w, c.glyph.h))
      compare('glyphs share the centre line', icons, c => c.glyph.cy)
      const inks = icons.filter(c => c.rest && c.plain)
      if (new Set(inks.map(c => c.ink)).size > 1)
        report(
          'one ink for resting icons in a bar',
          inks,
          inks.map(c => c.ink)
        )
    }
  }
  // The window row spans sidebar, page and side pane, level with the system buttons.
  const top = controls.filter(c => c.at.cy < titleHeight && c.region.getAttribute('role') !== 'dialog')
  if (top.length > 1) compare('the window row has one centre line', top, c => c.at.cy, 1)
  for (const c of top)
    if (buttons && c.at.x + c.at.w > innerWidth - buttons)
      report('nothing sits under the system window buttons', [c], [px(innerWidth - buttons)])

  // Lists: labelled rows stacked at one left edge.
  const rows = controls.filter(c => c.plain && c.glyph && c.text && c.at.w > 96 && c.text.x > c.glyph.x)
  const stacks = new Map()
  for (const c of rows) {
    const key = [...stacks.keys()].find(
      k => k.region === c.region && near(k.x, c.at.x, 13) && c.at.w > k.w / 2
    )
    if (key) stacks.get(key).push(c)
    else stacks.set({ region: c.region, x: c.at.x, w: c.at.w }, [c])
  }
  for (const list of stacks.values()) {
    const stacked = list.filter(c =>
      list.some(o => o !== c && near(o.at.x, c.at.x, 13) && !near(o.at.cy, c.at.cy, 8))
    )
    if (stacked.length < 2) continue
    compare('one glyph edge in a list', stacked, c => c.glyph.cx)
    compare('one text edge in a list', stacked, c => c.text.x)
  }
  // The sidebar: trailing icons end at one edge, and the collapsed rail is one column.
  const side = controls.filter(c => c.iconOnly && c.region.matches('[data-slot=sidebar]'))
  const edge = Math.max(...side.map(c => c.at.x + c.at.w))
  const trailing = side.filter(c => c.at.x + c.at.w > edge - 12)
  const rail = side.length > 3 && side.every(c => near(c.at.cx, side[0].at.cx, 8))
  if (!rail && trailing.length > 1) compare('one trailing edge in a pane', trailing, c => c.at.x + c.at.w)
  if (rail) {
    compare('one column of icons in the rail', side, c => c.glyph.cx)
    compare(
      'one glyph size in the rail',
      side.filter(c => c.vector),
      c => Math.max(c.glyph.w, c.glyph.h)
    )
  }
  for (const head of document.querySelectorAll('[role=columnheader],th'))
    if (head.offsetHeight > 1.6 * (parseFloat(getComputedStyle(head).lineHeight) || Infinity) + 12)
      findings.push({ rule: 'table headings stay on one line', controls: [head.innerText] })
  const settings = document.querySelector('[data-shortcut-modal=settings]')
  const title = settings?.querySelector('h2')
  const titled = title && shown(title) ? { ...box(title), size: getComputedStyle(title).fontSize } : undefined
  // Hit areas never overlap and never shrink below the macOS minimum.
  controls.forEach((a, i) => {
    if (a.iconOnly && Math.min(a.at.w, a.at.h) < 19.5)
      report('a hit area of at least 20px', [a], [px(a.at.w) + '×' + px(a.at.h)])
    for (const b of controls.slice(i + 1)) {
      // An open menu is meant to lie over the page.
      if (a.region !== b.region && [a, b].some(c => /menu|listbox/.test(c.region.getAttribute('role'))))
        continue
      const w = Math.min(a.seen.right, b.seen.right) - Math.max(a.seen.left, b.seen.left)
      const h = Math.min(a.seen.bottom, b.seen.bottom) - Math.max(a.seen.top, b.seen.top)
      // A whole row can be a button with a smaller one inside it.
      const inside = near(w, Math.min(a.at.w, b.at.w)) && near(h, Math.min(a.at.h, b.at.h))
      if (w > 1 && h > 1 && !inside) report('controls do not overlap', [a, b], [px(w) + '×' + px(h), ''])
    }
  })
  // Code, diffs, tables and tab strips may scroll by themselves; a page or a pane may not.
  for (const e of [document.scrollingElement, ...document.querySelectorAll('div,section,nav,main')]) {
    const extra = e.scrollWidth - e.clientWidth
    if (extra < 2 || e.clientWidth < 200 || e.clientHeight < 120 || e.closest('pre,code,table')) continue
    if (e !== document.scrollingElement && !/auto|scroll/.test(getComputedStyle(e).overflowX)) continue
    if (e !== document.scrollingElement && !shown(e)) continue
    findings.push({
      rule: 'no sideways scrolling',
      controls: [String(e.className || e.tagName).slice(0, 60) + ' = ' + px(extra)]
    })
  }
  return {
    findings,
    settings: !!settings && shown(settings),
    title: titled && [px(titled.x), px(titled.y), titled.size].join(' '),
    icons: controls
      .filter(c => c.iconOnly)
      .map(c => [
        c.label,
        px(c.at.x),
        px(c.at.cy),
        px(c.at.w) + '×' + px(c.at.h),
        px(c.glyph.w) + '×' + px(c.glyph.h),
        c.ink
      ])
  }
}

import assert from 'node:assert/strict'

// Exercise read-only detail navigation at both breakpoints. Click only
// catalogue title buttons and the native Back/More controls. No installer,
// enable switch, contributed settings, website or third-party app is opened.
export async function inspectDetails(product, resize, capture) {
  const states = []
  for (const width of [1250, 713]) {
    await resize(width)
    const snapshot = await product(async () => {
      const wait = ms => new Promise(done => setTimeout(done, ms))
      const until = async test => {
        for (let n = 0; n < 60; n++) {
          const hit = test()
          if (hit) return hit
          await wait(50)
        }
        throw Error('Catalogue transition ' + String(test).slice(0, 52))
      }
      const selector = '[data-plugin-item-detail],[data-plugin-detail]'
      const heading = () => document.querySelector('[data-plugin-group="extensions"] button')
      const home = () => !!document.querySelector('li[data-plugin-item="shell"]')
      const packages = () => [...document.querySelectorAll('li[data-plugin-package]')]
      const full = () => packages().length === 17
      const back = async () => {
        const button = await until(
          () =>
            document.querySelector(
              ':is([data-plugin-detail],[data-plugin-item-detail])>[data-window-drag]>button[aria-label^="返回"]'
            ) ?? document.querySelector('[data-plugin-panel] button[aria-label="返回插件"]')
        )
        const moreWasOpen = full()
        button.click()
        await until(() => !document.querySelector(selector) && (home() || (!moreWasOpen && full())))
      }
      const more = async () => {
        if (full()) return
        const open = await until(heading)
        open.click()
        await until(full)
      }
      if (!home()) await back()
      await until(home)
      const primary = [...document.querySelectorAll('li[data-plugin-item]')].map(
        row => row.dataset.pluginItem
      )
      await more()
      const optional = packages().map(row => row.dataset.pluginPackage)
      const reports = []
      for (const id of [...optional, ...primary]) {
        if (id.startsWith('@')) await more()
        else if (!home()) await back()
        const open = await until(() =>
          [...document.querySelectorAll('li[data-plugin-item],li[data-plugin-package]')]
            .find(row => (row.dataset.pluginPackage || row.dataset.pluginItem) === id)
            ?.querySelector('button[aria-describedby]')
        )
        if (!open.ariaLabel?.startsWith('查看 ')) throw Error('Expected view control')
        open.click()
        const detail = await until(() => document.querySelector(selector))
        await wait(180)
        const tile = detail.querySelector(':scope>[data-window-drag]>div>span:first-child')
        const title = detail.querySelector('h3')
        const rows = [...detail.querySelectorAll('[data-plugin-row]')]
        const drawings = rows.map(
          row =>
            getComputedStyle(row.querySelector(':scope>div:first-child>span:first-child'), '::before')
              .maskImage
        )
        const missing = rows
          .filter((row, i) => !drawings[i].includes('data:image/svg+xml'))
          .map(row => row.dataset.pluginRow)
        const overflow = Math.max(
          0,
          detail.scrollWidth - detail.clientWidth,
          ...rows.map(row => row.scrollWidth - row.clientWidth)
        )
        const correctId = (detail.dataset.pluginDetail || detail.dataset.pluginItemDetail) === id
        const signed =
          !!tile &&
          getComputedStyle(tile, '::before').maskImage.includes('data:image/svg+xml') &&
          tile.offsetWidth === tile.offsetHeight &&
          getComputedStyle(tile).borderRadius === '0px'
        const evenRows = Array.from(detail.querySelectorAll('[data-plugin-rows]>ul')).every(list => {
          const heights = [...list.querySelectorAll('[data-plugin-row]')].map(
            row => row.getBoundingClientRect().height
          )
          return heights.length <= 1 || Math.max(...heights) - Math.min(...heights) < 0.6
        })
        reports.push({
          id,
          correctId,
          signed,
          overflow,
          evenRows,
          title: title && getComputedStyle(title).fontSize,
          count: rows.length,
          unique: new Set(drawings).size,
          missing
        })
        await back()
      }
      return { reports, collapsed: !document.querySelector(selector) }
    })
    const bad = snapshot.reports.filter(
      row =>
        !row.correctId ||
        !row.signed ||
        !row.evenRows ||
        row.title !== '16px' ||
        row.missing.length ||
        row.overflow > 1 ||
        row.unique !== row.count
    )
    const count = snapshot.reports.reduce((sum, row) => sum + row.count, 0)
    console.log('Detail matrix', width, snapshot.reports.length, count, bad.slice(0, 8))
    states.push({ width, ...snapshot, count })
    if (bad.length) await capture('hub-detail-failure')
  }
  await resize(1250)
  for (const state of states) {
    assert.ok(state.collapsed && state.reports.length === 21)
    assert.ok(
      state.reports.every(
        row =>
          row.evenRows &&
          row.title === '16px' &&
          row.signed &&
          row.correctId &&
          row.overflow <= 1 &&
          !row.missing.length &&
          row.unique === row.count
      )
    )
  }
  return states
}

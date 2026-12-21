// Shared by the isolated live probe and release evidence reader.
import assert from 'node:assert/strict'

const white = 'rgb(255, 255, 255)',
  black = 'rgb(0, 0, 0)'
const ink = dark => (dark ? white : black)
const art = dark => (dark ? 'ag-dark' : 'ag')
const choices = ['light', 'dark']
export const appearanceSection = [
  8,
  [
    '08 · 明暗标志',
    '登录、打开工作台、标题栏和工作台在相应底色上使用黑标或白标。系统信号只在隔离进程内切换。安装器、任务栏和程序坞另验。'
  ]
]
export const appearanceCheck = {
  item: 8,
  name: 'appearance',
  title: 'AG marks on light and dark surfaces',
  shots: {
    'appearance-login-light': '浅色登录与反色封面',
    'appearance-login-dark': '深色登录与反色封面',
    'appearance-loading-light': '重新启动 · 浅色加载',
    'appearance-loading-dark': '重新启动 · 深色加载',
    'appearance-light-caption': '浅色窗口标题',
    'appearance-dark-caption': '深色窗口标题',
    'appearance-light': '浅色工作台',
    'appearance-dark': '深色工作台'
  },
  verify({ platform, signIns, loaders, records, shellFrames, widths }, calls, { mac } = {}) {
    assert.ok(['darwin', 'win32'].includes(platform))
    if (mac !== undefined) assert.equal(platform, mac ? 'darwin' : 'win32')
    assert.deepEqual(calls, [])
    const win = platform === 'win32'
    assert.deepEqual(Object.keys(shellFrames).sort(), win ? ['dark', 'light'] : [])
    assert.deepEqual(
      widths.map(w => w.requested),
      [670, 890, 990, 1024, 1120, 1180, 1250]
    )
    for (const w of widths)
      assert.ok(w.overflow <= 1 && w.mark && w.last <= 1 && w.balance !== false, JSON.stringify(w))
    for (const rows of [signIns, loaders]) {
      assert.deepEqual(
        rows.map(sample => sample.name),
        choices
      )
      for (const row of rows) {
        const dark = row.name === 'dark'
        assert.equal(row.mark, ink(dark))
        assert.equal(row.caption, ink(dark))
        assert.equal(row.paper, ink(!dark))
        if (rows === signIns) {
          assert.equal(row.cover, ink(!dark))
          assert.equal(row.coverPaper, ink(dark))
        }
      }
    }
    function check(name, dark, simulated = false) {
      const { body, front, host } = records[name]
      assert.equal(host.simulated, simulated, name)
      assert.equal(host.background, dark ? '#000000' : '#ffffff', name)
      assert.equal(body.theme, dark ? 'dark' : 'light', name)
      assert.equal(body.paper, dark ? '#000' : '#ffffff', name)
      assert.ok(body.visible && body.reduced && front.visible, name)
      assert.equal(body.phase, 'rest', name)
      for (const value of [body.glyph, body.hero, body.word, front.mark]) assert.equal(value, ink(dark), name)
      assert.equal(front.paper, ink(!dark), name)
      assert.equal(front.viewBox, '-8 -8 213.53 116')
      assert.equal(typeof host.integrated, 'boolean', name)
      if (win || host.dockAvailable)
        assert.equal(host.icon, art(host.integrated) + (win ? '.ico' : '.png'), name)
      assert.equal(host.about, win ? art(dark) + '.png' : null, name)
      if (win && host.packaged)
        assert.deepEqual(host.relaunch, {
          path: host.icon,
          index: 0,
          sameCommand: true,
          id: 'org.getag.desktop',
          title: 'AG_>'
        })
    }
    check('system', records.system.host.effective)
    for (const name of choices) {
      const dark = name === 'dark'
      check(name, dark)
      check(name + '-launch', dark)
      // Keep the app dark while the independent shell preference changes.
      check('shell-' + name, true, true)
      assert.equal(records['shell-' + name].host.integrated, dark)
      check('follow-' + name, dark, true)
      assert.equal(records['follow-' + name].host.effective, dark)
      assert.equal(records['follow-' + name].host.integrated, dark)
      if (!win) continue
      const icons = shellFrames[name]
      assert.deepEqual(
        icons.map(item => item.label),
        ['small', 'large']
      )
      assert.ok(icons[0].width <= icons[1].width)
      for (const icon of icons) {
        assert.match(icon.sha256, /^[0-9a-f]{64}$/)
        assert.ok(Number.isInteger(icon.width))
        for (const value of [icon.plate, icon.a, icon.g, icon.cornerAlpha])
          assert.ok(Number.isInteger(value) && value >= 0 && value <= 255)
        assert.equal(icon.width, icon.height)
        assert.ok(icon.width >= 16 && icon.width <= 256)
        assert.ok(dark ? icon.plate < 30 : icon.plate > 225)
        assert.ok(dark ? Math.min(icon.a, icon.g) > 175 : Math.max(icon.a, icon.g) < 80)
        assert.equal(icon.cornerAlpha, 0)
      }
    }
    if (win)
      for (const icon of shellFrames.dark)
        assert.ok(!shellFrames.light.some(light => light.sha256 === icon.sha256), 'Reused shell artwork')
  }
}

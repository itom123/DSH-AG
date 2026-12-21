// The live probe and the offline atlas validate the same local native receipt.
import assert from 'node:assert/strict'

export const indicatorsSection = [
  9,
  [
    '09 · 上下文和指示器',
    '灰、紫、蓝分别表示系统提示词、工具定义和对话消息。用量与阈值来自隔离会话。发送、停止和时间线保留各自的操作与状态。'
  ]
]

const approx = (value, expected, tolerance = 0.1) =>
  assert.ok(Math.abs(value - expected) <= tolerance, value + ' ≠ ' + expected)
const dimensions = ([w, h], width, height) => {
  approx(w, width)
  approx(h, height)
}
const square = values => assert.ok(values.length && values.every(s => s === '0px'), JSON.stringify(values))
const en = ['System prompt', 'Tool definitions', 'Messages']
const zh = ['系统提示词', '工具定义', '对话消息']
const title = lang => (lang === 'zh' ? '上下文已用 3%' : '3% of context used')

export const indicatorsCheck = {
  item: 9,
  name: 'indicators',
  title: 'Context composition, controls and timeline',
  shots: {
    'indicators-en-hover': '英文 · 悬停提示',
    'indicators-en-light': '浅色 · 键盘焦点与三类用量',
    'indicators-en-dark': '深色 · 点击展开',
    'indicators-en-narrow': '英文 · 窄窗',
    'indicators-small': '缩放 80%',
    'indicators-large': '缩放 125%',
    'indicators-zh-hover': '中文 · 悬停提示',
    'indicators-zh-light': '中文 · 浅色键盘焦点',
    'indicators-zh-dark': '中文 · 深色点击展开',
    'indicators-zh-narrow': '中文 · 窄窗',
    'indicators-sidebar': '侧栏 · 组合快捷键',
    'indicators-menu': '审批菜单 · 实验标记',
    'indicators-send': '发送 · 原生箭头',
    'indicators-stop': '窄窗停止 · 双击 Esc 提示',
    'indicators-trajectory': '时间线 · 请求与轮次'
  },
  verify(result, calls) {
    assert.deepEqual(
      calls.filter(c => !c.title).map(c => c.tag),
      ['sample', 'percent', 'hold']
    )
    assert.equal(result.unavailable, true)
    const { cases, idle, trajectory, send, stop, sidebar, zhSend } = result
    const checkMeter = (s, lang, open) => {
      assert.ok(s.lang.startsWith(lang))
      assert.equal(s.limit, (lang === 'zh' ? '自动压缩' : 'Auto-compact') + ' 700K')
      const { meter: m } = s
      assert.equal(m.label, title(lang))
      assert.equal(m.text, '3%')
      assert.equal(m.has, 'dialog')
      assert.equal(m.expanded, String(open))
      assert.ok(m.fit && m.hit && m.size[0] >= 44)
      dimensions(m.size, idle.meter.size[0], 22)
      dimensions(m.icon, 14, 14)
      square([m.radius])
      assert.deepEqual(m.cells, [100, 0, 3])
    }
    checkMeter(idle, 'en', false)
    for (const lang of ['en', 'zh']) {
      const hover = result[lang + 'Hover'],
        focus = result[lang + 'Focus'],
        close = result[lang + 'Dismiss']
      for (const state of [hover, focus, close]) checkMeter(state, lang, false)
      assert.equal(hover.tip, title(lang))
      for (const state of [focus, cases[lang + '-light'], close])
        assert.ok(state.meter.focused && state.meter.ring)
      assert.equal(close.panel, null)
    }

    // DSH estimates the distribution from the active tool catalogue. Compare
    // against this same session, never a frozen list of tools on another OS.
    const reference = cases['en-light'].panel.rows
    for (const id of [
      'en-light',
      'en-dark',
      'en-narrow',
      'zh-light',
      'zh-dark',
      'zh-narrow',
      'small',
      'large'
    ]) {
      const s = cases[id],
        p = s.panel
      const lang = id.startsWith('zh') ? 'zh' : 'en'
      checkMeter(s, lang, true)
      assert.equal(s.dark, /dark|narrow/.test(id))
      if (id.endsWith('narrow')) assert.ok(s.frame[0] <= 700 && s.frame[1] <= 565)
      const zoom = id === 'small' ? 0.8 : id === 'large' ? 1.25 : 1
      approx(s.dpr, idle.dpr * zoom, 0.01)
      assert.ok(!s.tip && p.fit)
      assert.equal(p.title, lang === 'zh' ? '上下文已用' : 'of context used')
      assert.equal(p.headline, title(lang) + ' ~33.1K / 1M')
      dimensions(p.bar, 240, 4)
      assert.equal(p.gap, '1px')
      square([p.radius, p.ends])
      assert.deepEqual(
        p.rows.map(r => r.label),
        lang === 'zh' ? zh : en
      )
      assert.equal(new Set(p.rows.map(r => r.colour)).size, 3)
      approx(
        p.rows.reduce((n, r) => n + parseFloat(r.percent), 0),
        3,
        0.001
      )
      p.rows.forEach((r, i) => {
        assert.match(r.amount, /^~[\d.]+K?$/)
        assert.equal(r.amount, reference[i].amount)
        assert.equal(r.percent, reference[i].percent)
        assert.equal(r.colour, r.native)
        assert.equal(r.tint, r.native)
        dimensions(r.marker, 8, 8)
        approx(r.marker[0], r.marker[1], 0.01)
        square(r.corners)
        assert.equal(r.gap, '6px')
        approx(r.align, 0)
        assert.ok(r.fit && parseFloat(r.percent) > 0 && r.segment[0] >= 1.95)
        approx(r.segment[1], 4)
        for (const [index, [w, h, count]] of s.painted[i].entries()) {
          const [width, height] = index === 0 ? r.marker : r.segment
          assert.ok(
            count > 0 && count === w * h,
            id + ' ' + r.label + ' has missing or rounded pixels ' + JSON.stringify(s.painted[i])
          )
          approx(w, width * s.dpr, 1.05)
          approx(h, height * s.dpr, 1.05)
          if (index === 0) assert.ok(Math.abs(w - h) <= 1)
        }
      })
    }

    for (const button of [send, stop, zhSend]) {
      dimensions(button.size, 32, 32)
      dimensions(button.icon, 16, 16)
      square([button.radius])
    }
    assert.ok(send.enabled && send.arrow && zhSend.arrow && !stop.arrow && stop.enabled)
    assert.equal(send.label, 'Send message')
    assert.equal(zhSend.label, '发送消息')
    assert.equal(stop.label, 'Stop generating')
    assert.deepEqual(stop.stop, [10, 10, '0', '0'])
    assert.match(stop.tip, /Stop generating/)
    assert.equal(stop.keys.length, 2)
    assert.match(sidebar.tip, /Collapse sidebar/)
    assert.ok(sidebar.keys.length >= 2)
    if (sidebar.keys.some(([key]) => key === '+')) assert.equal(sidebar.joined, '0px')
    square([...stop.keys, ...sidebar.keys].map(([, radius]) => radius))
    assert.deepEqual(result.menu, ['EXP', '0px'])
    for (const group of [trajectory.bars, trajectory.badges, trajectory.marks]) square(group)
  }
}

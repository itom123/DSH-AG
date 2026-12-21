// Additional geometry checks for the integrated, built lab renderer. Independent
// of command-check.mjs. Use ordinary hit testing and real keyboard activation.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { root } from '../../scripts/runtime.mjs'
import { commandPlan } from '../../src/commands.ts'
import { launchOffline } from './offline.mjs'

const wallets = [
  { groupId: 1, group: 'Studio', platform: 'composite' },
  { groupId: 2, group: 'GPT 专属', platform: 'openai' }
]
const model = 'gpt-fixture-' + 'long-name-'.repeat(8)
const graph = {
  nodes: [
    { id: 'a', x: 48, y: 48, wallet: 1, label: 'Draft' },
    { id: 'b', x: 48, y: 240, wallet: 2, label: 'Check dates', inputOnly: true },
    { id: 'c', x: 400, y: 144, wallet: 1, label: 'Edit captions' }
  ].map(n => ({ ...n, model, instruction: n.label })),
  links: [
    { from: 'a', to: 'c' },
    { from: 'b', to: 'c' }
  ]
}
const workflow = commandPlan(graph, wallets)
for (const stage of workflow.stages) {
  stage.state = stage.id === 'c' ? 'active' : 'done'
  stage.steps = stage.id === 'c' ? 2 : 1
}
const browser = await launchOffline({ args: ['--disable-gpu'] })
try {
  const page = await browser.newPage({
    viewport: { width: 1300, height: 875 },
    locale: 'zh-CN',
    reducedMotion: 'reduce',
    serviceWorkers: 'block'
  })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.setDefaultTimeout(4500)
  await page.route('**/*', route => {
    const { origin, pathname } = new URL(route.request().url())
    if (
      origin === 'https://ag-renderer.test' &&
      /^\/(index\.html|assets\/[\w.-]+\.(woff2|css|js))$/.test(pathname)
    )
      return route.fulfill({ path: join(root, 'dist/ui', pathname.slice(1)) })
    errors.push('Unexpected resource')
    return route.abort()
  })
  await page.addInitScript(
    ({ wallets, model, graph }) => {
      const models = [{ id: model, images: true }]
      const state = {
        lab: true,
        wallets,
        walletId: 1,
        defaultWallet: 1,
        account: { ...wallets[0], keyId: 1, name: 'Fixture' },
        workspace: 'Fixture',
        models,
        model,
        catalogs: { 1: models, 2: models },
        draft: { graph },
        tasks: [],
        usage: { remaining: 10, requests: 0 },
        dark: false,
        theme: 'light',
        attachments: []
      }
      window.actions = []
      window.ag = {
        platform: 'win32',
        onLanguage(fn) {
          window.switchLanguage = fn
          return () => {}
        },
        listen(fn) {
          window.updateLab = patch => fn(structuredClone(Object.assign(state, patch)))
          return () => {}
        },
        async send({ type }) {
          if (type !== 'state') window.actions.push(type)
          return structuredClone(state)
        }
      }
    },
    { wallets, model, graph }
  )
  const button = name => page.getByRole('button', { name, exact: true })
  const board = page.locator('.command-editor')
  const face = board.locator('[data-node="b"] .drag-face')
  const settle = () =>
    page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))
  const reachable = async target =>
    assert.ok(
      await target.evaluate(el => {
        const r = el.getBoundingClientRect()
        const hit = el.getRootNode().elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
        return r.width > 0 && r.height > 0 && el.contains(hit)
      }),
      'Target centre must receive pointer input'
    )
  await page.goto('https://ag-renderer.test/index.html')
  await button('指挥画布').click()
  await page.evaluate(() => document.fonts.ready)
  assert.deepEqual(
    await board.evaluate(el => {
      const style = getComputedStyle(el)
      return ['paper', 'ink', 'hint-size', 'control-size', 'focus-width', 'common-hit'].filter(
        key => !style.getPropertyValue('--ag-vi-' + key).trim()
      )
    }),
    [],
    'Missing shared Strike roles'
  )
  await button('空白').click()
  assert.equal(await button('空白').getAttribute('aria-current'), 'true')
  await button('撤销上次调整').click()
  await button('重做').click()
  await button('撤销上次调整').click()
  for (const dark of [false, true]) {
    await page.evaluate(
      ({ dark, wallets }) => {
        window.switchLanguage(dark ? 'en' : 'zh')
        window.updateLab({ dark, wallets: [wallets[0], { ...wallets[1], linked: false }] })
      },
      { dark, wallets }
    )
    await settle()
    await reachable(face)
    await reachable(board.locator('[data-node="b"] .outlet'))
    await face.click()
    await board.locator('.viewport').press('Control+a')
    await reachable(face)
    await face.click()
    await face.press('Enter')
    assert.equal(await board.locator('.step-number').innerText(), '02')
    assert.equal(await face.locator('.wallet-unlinked').innerText(), dark ? '· Not connected' : '· 未连接')
    assert.ok(await board.locator('.board-actions .primary').isDisabled())
    await reachable(board.locator('.board-actions .border'))
    const black = 'rgb(0, 0, 0)'
    const white = 'rgb(255, 255, 255)'
    assert.deepEqual(
      await face.evaluate(el => {
        const title = getComputedStyle(el.querySelector('.name'))
        const ring = getComputedStyle(el, '::before')
        const group = el.querySelector('.wallet-text .ellipsis')
        return [
          title.backgroundColor,
          title.color,
          ring.outlineWidth,
          ring.outlineOffset,
          group.scrollWidth <= group.clientWidth + 1
        ]
      }),
      [dark ? white : black, dark ? black : white, '2px', '2px', true]
    )
  }
  await button('Close graph').click()
  const at = Date.UTC(2026, 11, 15, 12)
  const turn = {
    id: 't',
    at,
    model,
    workflow,
    input: 'Check',
    phase: 'thinking',
    steps: 4,
    answer: '',
    files: [],
    drafts: []
  }
  await page.evaluate(patch => window.updateLab(patch), {
    wallets,
    active: 'r',
    currentTask: 'r',
    tasks: [{ id: 'r', wallet: 1, title: 'Fixture', turns: [turn], updated: at }]
  })
  await page.locator('[data-turn="t"] .map-execution').click()
  await settle()
  const signal = board.locator('.run-state [data-ag-activity]')
  assert.equal(await signal.count(), 1)
  assert.equal(await signal.evaluate(el => el.getAnimations({ subtree: true }).length), 0)
  assert.equal(await board.locator('.board-node [data-ag-activity], .port, .edge-hit').count(), 0)
  assert.equal(await board.locator('[data-state="active"] .node-requests').innerText(), '2')
  assert.ok(
    await board.locator('.node-status').evaluateAll(rows =>
      rows.every(row => {
        const box = row.getBoundingClientRect()
        const card = row.closest('.board-node').getBoundingClientRect()
        return box.left >= card.left && box.right <= card.right && box.bottom <= card.bottom
      })
    )
  )
  await button('Follow run').click()
  await settle()
  const before = await board.locator('.viewport').boundingBox()
  await face.click()
  await settle()
  assert.equal(await button('Follow run').getAttribute('aria-description'), 'Follow paused')
  assert.deepEqual(await board.locator('.viewport').boundingBox(), before)
  await reachable(board.locator('footer .stop'))
  assert.deepEqual(await page.evaluate(() => window.actions), [])
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}

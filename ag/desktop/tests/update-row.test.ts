import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

// AG's rows on DSH's own pages, drawn with the same factory the client build uses.
const bundle = await build({
  stdin: {
    contents:
      "export { installUpdates } from './updates.jsx'; export { installPluginNotes, bundleNotes } from './plugin-notes.jsx'; export { setLanguage } from '../i18n.ts'",
    resolveDir: fileURLToPath(new URL('../src/native/', import.meta.url))
  },
  bundle: true,
  write: false,
  format: 'esm',
  jsxFactory: 'h',
  jsxFragment: 'React.Fragment'
})
const { installUpdates, installPluginNotes, bundleNotes, setLanguage } = await import(
  'data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64')
)
type Node = { type: unknown; props: Record<string, any>; children: unknown[] }
const all = (tree: any): Node[] =>
  Array.isArray(tree)
    ? tree.flatMap(all)
    : tree?.type
      ? typeof tree.type === 'function'
        ? all(tree.type(tree.props))
        : [tree, ...all(tree.children), ...all(tree.props.footer)]
      : []
const text = (tree: any): string =>
  Array.isArray(tree)
    ? tree.map(text).join('|')
    : typeof tree === 'string'
      ? tree
      : tree?.type
        ? typeof tree.type === 'function'
          ? text(tree.type(tree.props))
          : text(tree.children)
        : ''

function page() {
  const slots: { option: any; component: any }[] = []
  let cells: any[] = [],
    cursor = 0,
    effects: (() => unknown)[] = []
  const React = {
    Fragment: 'fragment',
    createElement: (type: unknown, props: any, ...children: unknown[]) => ({
      type,
      props: props ?? {},
      children
    }),
    useEffect: (fn: () => unknown) => {
      const i = cursor++
      if (!(i in cells)) effects.push(fn)
      cells[i] = true
    },
    useState(initial: unknown) {
      const i = cursor++,
        held = cells
      if (!(i in held)) held[i] = initial
      return [held[i], (value: unknown) => (held[i] = value)]
    },
    useSyncExternalStore: (_: unknown, get: () => unknown) => get()
  }
  const ctx = {
    slots: {
      inject: (_: string, fn: () => void) => fn(),
      register: (option: any, component: any) => slots.push({ option, component })
    }
  }
  return {
    React,
    ctx,
    slots,
    draw(component: any, props = {}) {
      cursor = 0
      effects = []
      const tree = component(props)
      for (const fn of effects) fn()
      return tree
    },
    reset: () => (cells = [])
  }
}
const primitives = { Modal: 'modal', Button: 'button' }
const settle = () => new Promise(resolve => setImmediate(resolve))

test("AG's version and update row replaces DSH's and acts only through the update bridge", async () => {
  ;(globalThis as any).document = {
    documentElement: {
      dataset: { agVersion: '0.9.1', agEdition: 'personal', agMode: 'release', agBuild: 'abc123' }
    }
  }
  setLanguage('en')
  const calls: unknown[][] = []
  let publish!: (value: unknown) => void, reply!: (value: unknown) => void
  const updates = {
    watch: (fn: typeof publish) => ((publish = fn), () => {}),
    read: () => new Promise(resolve => (reply = resolve)),
    consent: async (...args: unknown[]) => void calls.push(['consent', ...args]),
    check: async () => void calls.push(['check']),
    cancel: async () => {
      calls.push(['cancel'])
      throw Error('gone')
    }
  }
  const p = page()
  installUpdates(p.ctx, p.React, { updates }, primitives)
  const [{ option, component }] = p.slots
  assert.deepEqual(
    [option.name, option.id, option.priority < 0],
    ['settings.general.group.updates.item', 'current-version', true]
  )
  const buttons = () =>
    Object.fromEntries(
      all(p.draw(component))
        .filter(n => n.type === 'button')
        .map(n => [text(n), n.props])
    )
  assert.match(text(p.draw(component)), /AG Desktop · Personal · 0\.9\.1 · Build ID abc123/)
  assert.match(text(p.draw(component)), /Updates are not available in this build\./)
  publish({ phase: 'offered', version: '0.9.2', build: 7, canConsent: true, token: 'one-time' })
  reply({ phase: 'idle', canCheck: true })
  await settle()
  // The reply to the first read is older than the notification.
  assert.match(text(p.draw(component)), /An AG_> update is available\..*AG_> 0\.9\.2 · Build 7/s)
  assert.deepEqual(Object.keys(buttons()), ['Upgrade AG_>'])
  buttons()['Upgrade AG_>'].onClick()
  assert.equal(buttons()['Upgrade AG_>'].disabled, true)
  buttons()['Upgrade AG_>'].onClick()
  await settle()
  assert.deepEqual(calls, [['consent', 'one-time']])
  publish({ phase: 'downloading', received: 5, total: 10, canCancel: true })
  const bar = all(p.draw(component)).find(n => n.type === 'progress')
  assert.deepEqual([bar?.props.value, bar?.props.max], [5, 10])
  buttons()['Cancel update'].onClick()
  await settle()
  // A refused request leaves a way to try again.
  assert.match(text(p.draw(component)), /Update unavailable or stopped/)
  buttons()['Check for updates'].onClick()
  assert.deepEqual(calls.at(-1), ['check'])
  publish({ phase: 'stopped', code: 'withdrawn' })
  assert.match(text(p.draw(component)), /This update has been withdrawn\./)
})

test('the Plugins page says what two optional plugins do before and when they are switched on', () => {
  setLanguage('en')
  const p = page()
  installPluginNotes(p.ctx, p.React, primitives)
  const find = (name: string, key?: string) =>
    p.slots.find(s => s.option.name === name && (!key || s.option.key === key))?.component
  const note = find('plugins.bundle.settings')
  const shown = (name: string, kind = 'bundle') => text(note({ subject: { kind, pkg: { name } } }))
  const [resume, translate] = Object.keys(bundleNotes)
  assert.match(shown(resume), /may be charged/)
  assert.match(shown(translate), /Microsoft Bing/)
  assert.equal(shown('@acme/other'), '')
  assert.equal(shown(resume, 'row'), '')
  let closed = 0
  const modal = all(
    find('plugins.bundle.activation', resume)({ onDismiss: () => closed++, onOpenDetails() {} })
  )
  assert.equal(modal[0].props.title, 'Session auto-resume is on')
  modal.find(n => n.type === 'button' && text(n) === 'Got it')!.props.onClick()
  assert.equal(closed, 1)
  assert.match(text(find('plugins.item.preview', 'web-search')()), /no web search service/)
})

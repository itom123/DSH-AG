import assert from 'node:assert/strict'
import test from 'node:test'

const helpers = '../scripts/workbench-ui.mjs'
const { mediaPath, dollarMenu, linkSkillMenu } = await import(helpers)

test('chat, previews and drag use the same single-decoded local path while keeping native checks', () => {
  for (const root of ['A', 'c', 'F', 'Z']) {
    const local = root + ':/Documents E/图表 #5.png'
    for (const value of [local, '/' + local, 'file:///' + local]) {
      assert.equal(mediaPath(value, true), local)
      assert.equal(mediaPath(mediaPath(value, true), true), local)
    }
    assert.equal(mediaPath('/' + local, false), '/' + local)
  }
  assert.equal(mediaPath('file:///Users/me/My Charts/Fig 1.png', false), '/Users/me/My Charts/Fig 1.png')
  assert.equal(mediaPath('/z:\\Test A\\图.png', true), 'z:\\Test A\\图.png')
  for (const path of [
    'https://example.invalid/a.png',
    '//host/share',
    '\\\\host\\share',
    '/C://example',
    '/C:/\0a',
    'file://host/C:/x',
    'data:,',
    '/%43%3A/dir',
    './image.png',
    './../dir',
    '/root:/tmp',
    '/',
    '/F:a',
    '/C:/aa\nbb',
    'file:////server/x'
  ]) {
    assert.equal(mediaPath(path, true), path)
    assert.equal(mediaPath(path, false), path)
  }
})

test('the skill menu is distinct from prices and shell variables', () => {
  for (const s of ['$', '$profile', 'Please $review-2', '分析 $review-2', 'one\n$review']) {
    assert.ok(dollarMenu(s, s.lastIndexOf('$'), s.length))
  }
  for (const s of [
    '$50',
    '$1.7',
    'cost$',
    '$HOME',
    '$env:PATH',
    '$()',
    '$$',
    '\u0024{HOME}',
    'dir/$path',
    'a$foo',
    '/usr/$editor'
  ]) {
    assert.equal(dollarMenu(s, s.lastIndexOf('$'), s.length), false, s)
  }
})

test('a dollar pick uses the official slash input, refreshes the catalog and unregisters exactly once', async () => {
  const session = { sessionId: 'id' }
  let picked = 0,
    resets = 0,
    unregistered = 0
  const catalog = {}
  const api = {
    name: 'skill',
    agCatalog: (s: unknown) => (s === session ? catalog : undefined),
    candidates: async (s: unknown) => (s === session ? [{ name: 'check' }] : []),
    onPick: ({ candidate }: { candidate: { name: string }; session: unknown }) => {
      picked++
      return { text: '/' + candidate.name + ' ' }
    },
    lexicon: (s: unknown) => (s === session ? ['check'] : undefined)
  }
  type Pick = { insert: unknown }
  let menu!: Omit<typeof api, 'onPick'> & {
    trigger: string
    matchSpace: (s: unknown, v: string) => Pick | undefined
    onPick: (request: Parameters<typeof api.onPick>[0]) => Pick
  }
  const ev = new EventTarget()
  const old = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', { value: ev, configurable: true })
  try {
    const dispose = linkSkillMenu(
      {
        registerSource: (a: typeof menu) => {
          menu = a
          return () => unregistered++
        }
      },
      api,
      () => resets++
    )
    assert.equal(menu.trigger, '$')
    assert.deepEqual(await menu.candidates(session), [{ name: 'check' }])
    assert.equal(menu.matchSpace(session, '$unknown'), undefined)
    const selection = { source: 'skill', ref: '/check', clipboardText: '$check', label: '$check' }
    assert.deepEqual(menu.matchSpace(session, '$check')?.insert, selection)
    assert.deepEqual(menu.onPick({ session, candidate: { name: 'check' } }).insert, selection)
    assert.equal(picked, 2)
    ev.dispatchEvent(new Event('ag-tools-changed'))
    dispose()
    ev.dispatchEvent(new Event('ag-tools-changed'))
    assert.equal(unregistered, 1)
    assert.equal(resets, 1)
  } finally {
    if (old) Object.defineProperty(globalThis, 'window', old)
    else Reflect.deleteProperty(globalThis, 'window')
  }
})

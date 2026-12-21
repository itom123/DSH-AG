import assert from 'node:assert/strict'
import test from 'node:test'

// Settings → Tools → Skills stages checkbox changes and sends them on Apply. These tests hold the
// staged requests to the ones the per-row buttons sent, and run both through the runtime's own
// `revise`, which computes what is saved: the saved links and muted workflows must be identical.
type Row = {
  id: string
  name: string
  kind: 'skill' | 'mcp'
  linked?: boolean
  active?: boolean
  problem?: string
  builtin?: boolean
  native?: boolean
}
type Request = { op: string; id?: string; ids?: string[] }
type Prefs = { links: { id: string; active: boolean }[]; roots: unknown[]; muted: string[] }
const changes = '../src/native/skill-changes.mjs'
const control = '../runtime/ag-ui/tools.mjs'
const links = '../runtime/ag-ui/links.mjs'
const { skillChoice, skillChecked, toggleSkill, skillRequests, tooManyLinks, declinedLinks } = (await import(
  changes
)) as {
  skillChoice: (row: Row) => { key: string; checked: boolean; op: string | null } | null
  skillChecked: (row: Row, staged: Map<string, string>) => boolean
  toggleSkill: (staged: Map<string, string>, row: Row) => Map<string, string>
  skillRequests: (rows: Row[], staged: Map<string, string>) => Request[]
  tooManyLinks: (requests: Request[]) => boolean
  declinedLinks: (request: Request, tools: { rows: Row[] }) => boolean
}
const { revise } = (await import(control)) as {
  revise: (prefs: Prefs, change: Request, observed: Map<string, unknown>, english: boolean) => { next: Prefs }
}
const { approved } = (await import(links)) as { approved: (row: unknown) => { id: string; active: boolean } }

const id = (n: number) => String(n).padStart(64, '0')
const source = (n: number, name: string) => ({
  id: id(n),
  kind: 'skill',
  name,
  path: '/skills/' + name + '/SKILL.md',
  source: 'Agents',
  stamp: 'stamp-' + n
})
// The runtime catalogue and the saved preferences: one active link, one switched off, one whose
// source changed since its review (the page reads that from the stamp), and two unlinked finds.
const catalog = new Map(
  [source(1, 'active'), source(2, 'paused'), source(3, 'edited'), source(4, 'found'), source(5, 'other')].map(
    row => [row.id, row]
  )
)
const start: Prefs = {
  links: [
    approved(catalog.get(id(1))),
    { ...approved(catalog.get(id(2))), active: false },
    { ...approved(catalog.get(id(3))), stamp: 'older' } as { id: string; active: boolean }
  ],
  roots: [],
  muted: ['chart']
}
// The rows the page receives for that state (runtime state() and the built-in workflow list).
const rows: Row[] = [
  { id: 'brief', name: 'brief', kind: 'skill', builtin: true, active: true },
  { id: 'chart', name: 'chart', kind: 'skill', builtin: true, active: false },
  { id: 'native-plan', name: 'plan', kind: 'skill', native: true, active: true },
  { id: id(1), name: 'active', kind: 'skill', linked: true, active: true },
  { id: id(2), name: 'paused', kind: 'skill', linked: true, active: false },
  { id: id(3), name: 'edited', kind: 'skill', linked: true, active: true, problem: 'changed' },
  { id: id(4), name: 'found', kind: 'skill' },
  { id: id(5), name: 'other', kind: 'skill' },
  { id: id(6), name: 'broken', kind: 'skill', problem: 'unsupported' },
  { id: id(7), name: 'server', kind: 'mcp', linked: true, active: true }
]
const row = (name: string) => rows.find(r => r.name === name)!
const apply = (prefs: Prefs, requests: Request[]) =>
  requests.reduce((current, request) => revise(current, request, catalog, true).next, prefs)

test('each checkbox stages the request its old button sent and shows the state it is on', () => {
  // [row, ticked now, the old control's request]
  const old: [string, boolean, Request | null][] = [
    ['brief', true, { op: 'mute', id: 'brief' }],
    ['chart', false, { op: 'unmute', id: 'chart' }],
    ['active', true, { op: 'disable', id: id(1) }],
    ['paused', false, { op: 'enable', id: id(2) }],
    ['edited', false, { op: 'enable', id: id(3) }],
    ['found', false, { op: 'enable', id: id(4) }],
    ['broken', false, null]
  ]
  for (const [name, ticked, request] of old) {
    const choice = skillChoice(row(name))!
    assert.equal(choice.checked, ticked, name)
    assert.equal(skillChecked(row(name), new Map()), ticked, name)
    const staged = toggleSkill(new Map(), row(name))
    if (!request) {
      assert.equal(choice.op, null, name)
      assert.equal(staged.size, 0, name)
      continue
    }
    assert.equal(skillChecked(row(name), staged), !ticked, name)
    const sent = skillRequests(rows, staged)
    assert.deepEqual(sent, [request.op === 'enable' ? { op: 'enable', ids: [request.id] } : request], name)
    // A single link review by `ids` saves exactly what the per-row `id` request saved.
    assert.deepEqual(apply(start, sent), apply(start, [request]), name)
    // Ticking again unstages it.
    assert.equal(toggleSkill(staged, row(name)).size, 0, name)
  }
  // Native session skills and MCP servers have no checkbox; servers keep their own buttons.
  assert.equal(skillChoice(row('plan')), null)
  assert.equal(skillChoice(row('server')), null)
})

test('Apply sends one reviewed link batch first and saves what the buttons saved one by one', () => {
  let staged = new Map<string, string>()
  for (const name of ['found', 'other', 'paused', 'edited', 'active', 'brief', 'chart'])
    staged = toggleSkill(staged, row(name))
  const sent = skillRequests(rows, staged)
  assert.deepEqual(sent, [
    { op: 'enable', ids: [id(2), id(3), id(4), id(5)] },
    { op: 'disable', id: id(1) },
    { op: 'mute', id: 'brief' },
    { op: 'unmute', id: 'chart' }
  ])
  const oneByOne: Request[] = [
    { op: 'enable', id: id(4) },
    { op: 'enable', id: id(5) },
    { op: 'enable', id: id(2) },
    { op: 'enable', id: id(3) },
    { op: 'disable', id: id(1) },
    { op: 'mute', id: 'brief' },
    { op: 'unmute', id: 'chart' }
  ]
  const batch = apply(start, sent)
  const single = apply(start, oneByOne)
  assert.deepEqual(
    [...batch.links].sort((a, b) => a.id.localeCompare(b.id)),
    [...single.links].sort((a, b) => a.id.localeCompare(b.id))
  )
  assert.deepEqual([batch.roots, batch.muted], [single.roots, single.muted])
  assert.deepEqual(batch.links.map(link => [link.id, link.active]).sort(), [
    [id(1), false],
    [id(2), true],
    [id(3), true],
    [id(4), true],
    [id(5), true]
  ])
  // A staged change that no longer matches its row (changed elsewhere since) is not sent.
  const moved = rows.map(r => (r.name === 'active' ? { ...r, active: false } : r))
  assert.ok(!skillRequests(moved, staged).some(request => request.id === id(1)))
  assert.deepEqual(skillRequests(rows, new Map()), [])
})

test('a declined review is recognised and an oversized batch is held back', () => {
  const request = { op: 'enable', ids: [id(4), id(5)] }
  assert.equal(declinedLinks(request, { rows }), true)
  assert.equal(
    declinedLinks(request, { rows: rows.map(r => (r.id === id(4) ? { ...r, active: true } : r)) }),
    false
  )
  assert.equal(declinedLinks({ op: 'disable', id: id(1) }, { rows }), false)
  // Declining the review of a changed source leaves its earlier link on, still unreviewed.
  assert.equal(declinedLinks({ op: 'enable', ids: [id(3)] }, { rows }), true)
  assert.equal(
    declinedLinks(
      { op: 'enable', ids: [id(3)] },
      { rows: rows.map(r => (r.id === id(3) ? { ...r, problem: undefined } : r)) }
    ),
    false
  )
  const many = Array.from({ length: 257 }, (_, n) => id(100 + n))
  assert.equal(tooManyLinks([{ op: 'enable', ids: many }]), true)
  assert.equal(tooManyLinks([{ op: 'enable', ids: many.slice(1) }]), false)
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { setLanguage } from '../src/i18n.ts'
import messages from '../src/en.json' with { type: 'json' }

// Settings → Tools → Images: each group shows one specific state, and the only actions offered
// read model lists (open the group on this device, or read its catalogue again). Image access is
// granted in one place, never from a row, and nothing here generates or charges.
type Group = {
  groupId: number
  group: string
  linked?: boolean
  paused?: boolean
  stale?: boolean
  generation?: string[]
}
type State = { state: string; tone: string; label: string; detail?: string; action?: string; error?: string }
const path = '../src/native/image-groups.mjs'
const { imageGroupState } = (await import(path)) as {
  imageGroupState: (group: Group, profile: unknown, load?: { busy?: boolean; error?: string }) => State
}
const models = [{ id: 'chat-a' }, { id: 'vision-b', images: true }]
const profile = { catalogs: { 2: models, 3: [], 4: models, 5: models, 6: models, 7: [] } }
const cases: [Group, string, string | undefined][] = [
  [{ groupId: 1, group: 'paused', linked: true, paused: true }, 'paused', undefined],
  [{ groupId: 8, group: 'not opened', linked: false }, 'unlinked', 'connect'],
  [{ groupId: 9, group: 'not opened, images', linked: false, generation: ['img'] }, 'unlinked', 'connect'],
  [{ groupId: 10, group: 'changed, not opened', linked: false, stale: true }, 'changed', undefined],
  [{ groupId: 7, group: 'changed', linked: true, stale: true }, 'changed', 'sync'],
  [{ groupId: 11, group: 'catalogue not read', linked: true, generation: ['img'] }, 'unloaded', 'sync'],
  [{ groupId: 3, group: 'empty catalogue', linked: true, generation: ['img'] }, 'empty', 'sync'],
  [{ groupId: 4, group: 'no image consent', linked: true }, 'consent', undefined],
  [{ groupId: 5, group: 'granted, no image model', linked: true, generation: [] }, 'none', undefined],
  [{ groupId: 6, group: 'ready', linked: true, generation: ['img'] }, 'ready', undefined]
]

test('each group state has its own message and at most one model-list action', () => {
  const labels = new Set<string>()
  for (const [group, state, action] of cases) {
    const shown = imageGroupState(group, profile)
    assert.equal(shown.state, state, group.group)
    assert.equal(shown.action, action, group.group)
    assert.ok(shown.label.trim(), group.group)
    if (state !== 'changed') labels.add(shown.label)
    assert.equal(shown.tone, state === 'ready' ? 'ready' : 'muted', group.group)
  }
  // Every state other than the shared "grant changed" notice reads differently.
  assert.equal(labels.size, cases.filter(([, state]) => state !== 'changed').length)
  // A group granted for images but not yet opened says both.
  assert.notEqual(imageGroupState(cases[1][0], profile).label, imageGroupState(cases[2][0], profile).label)
  // Consent and "no image model" explain where the next step is, and offer no button of their own.
  for (const state of ['consent', 'none']) {
    const [group] = cases.find(([, s]) => s === state)!
    assert.ok(imageGroupState(group, profile).detail)
  }
})

test('a load in progress or a failed load reads as such, and a retry keeps the same action', () => {
  const [unlinked] = cases[1]
  assert.deepEqual(imageGroupState(unlinked, profile, { busy: true }).state, 'loading')
  const failed = imageGroupState(unlinked, profile, { error: 'offline' })
  assert.deepEqual([failed.state, failed.action, failed.error], ['unlinked', 'connect', 'offline'])
  // A failure never turns a group ready or hides its pause.
  const [paused] = cases[0]
  assert.equal(imageGroupState(paused, profile, { error: 'offline' }).state, 'paused')
})

test('the image group copy is translated', () => {
  try {
    for (const language of ['zh', 'en'] as const) {
      setLanguage(language)
      for (const [group] of cases) {
        const { label, detail } = imageGroupState(group, profile)
        for (const text of [label, detail].filter(Boolean) as string[]) {
          if (language === 'en') assert.doesNotMatch(text, /\p{Script=Han}/u, text)
          else assert.ok(Object.hasOwn(messages, text), text)
        }
      }
    }
  } finally {
    setLanguage('zh')
  }
})

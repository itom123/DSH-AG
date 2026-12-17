// Original named assertions recovered through public AG interfaces. NOT RUN.
import test from 'node:test'
import assert from 'node:assert/strict'
import { ClientMirror, clientStateChannel, mirrorClientState, type ClientLink } from '../src/main/client-state.ts'
import { admissionKey } from '../src/native/admission-store.mjs'
function storageArea(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial))
  return {
    map,
    get length() {
      return map.size
    },
    key: (index: number) => [...map.keys()][index] ?? null,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, String(value)),
    removeItem: (key: string) => void map.delete(key)
  }
}
type Area = ReturnType<typeof storageArea>
// DSH's conversation store (dsh-client-store defineStore persist): every
function wire() {
  const main = new Set<(event: { sender: unknown; returnValue: unknown }, message: unknown) => void>()
  const renderer = new Set<(event: unknown, message: unknown) => void>()
  const contents = {
    destroyed: false,
    send(channel: string, message: unknown) {
      if (channel !== clientStateChannel) return
      const copy = structuredClone(message)
      setImmediate(() => {
        if (!contents.destroyed) for (const fn of [...renderer]) fn({}, copy)
      })
    },
    isDestroyed: () => contents.destroyed,
    isCrashed: () => false
  }
  const ipcMain = {
    on: (_channel: string, fn: typeof main extends Set<infer F> ? F : never) => void main.add(fn),
    off: (_channel: string, fn: typeof main extends Set<infer F> ? F : never) => void main.delete(fn)
  }
  const ipcRenderer = {
    sendSync(_channel: string, message: unknown) {
      const event = { sender: contents, returnValue: undefined as unknown }
      for (const fn of [...main]) fn(event, structuredClone(message))
      return event.returnValue
    },
    send(_channel: string, message: unknown) {
      const copy = structuredClone(message)
      setImmediate(() => {
        for (const fn of [...main]) fn({ sender: contents, returnValue: undefined }, copy)
      })
    },
    on: (_channel: string, fn: (event: unknown, message: unknown) => void) => void renderer.add(fn)
  }
  // A message from some other page's renderer.
  const foreign = (message: unknown) => {
    for (const fn of [...main]) fn({ sender: {}, returnValue: undefined }, structuredClone(message))
  }
  return { contents, ipcMain, ipcRenderer, foreign }
}
const turns = async (n = 3) => {
  for (let i = 0; i < n; i++) await new Promise(resolve => setImmediate(resolve))
}

test('main side: only the page own seeded mirror answers, and "saved" only for the exact value its report carried', async () => {
  const asked: (string | null)[] = []
  const link: ClientLink = {
    seed: () => ({}),
    apply() {},
    watch: () => () => {},
    flush: async () => {},
    save: async value => (asked.push(value), 'saved')
  }
  const { contents, ipcMain, ipcRenderer, foreign } = wire()
  new ClientMirror(link, contents, () => true, ipcMain as never)
  const replies: unknown[] = []
  ipcRenderer.on(clientStateChannel, (_event, message) => replies.push(message))
  const ask = async (message: Record<string, unknown>) => {
    replies.length = 0
    ipcRenderer.send(clientStateChannel, { type: 'state', ...message })
    await turns()
    return replies
  }
  assert.deepEqual(await ask({ entries: {}, save: 1 }), [{ type: 'saved', id: 1, state: 'failed' }])
  ipcRenderer.sendSync(clientStateChannel, { type: 'seed' })
  assert.deepEqual(await ask({ save: 2 }), [{ type: 'saved', id: 2, state: 'failed' }])
  assert.deepEqual(await ask({ entries: { [admissionKey]: 5 }, save: 3 }), [
    { type: 'saved', id: 3, state: 'failed' }
  ])
  assert.deepEqual(await ask({ entries: { [admissionKey]: 'x' }, save: 4 }), [
    { type: 'saved', id: 4, state: 'saved' }
  ])
  assert.deepEqual(await ask({ entries: {}, save: 5 }), [{ type: 'saved', id: 5, state: 'saved' }])
  assert.deepEqual(asked, ['x', null])
  // Another page's report is not this mirror's to answer.
  replies.length = 0
  foreign({ type: 'state', entries: { [admissionKey]: 'y' }, save: 6 })
  await turns()
  assert.deepEqual([replies, asked.length], [[], 2])
  // A link without the handshake never confirms anything.
  const old = wire()
  new ClientMirror(
    { seed: () => ({}), apply() {}, watch: () => () => {}, flush: async () => {} },
    old.contents,
    () => true,
    old.ipcMain as never
  )
  const seen: unknown[] = []
  old.ipcRenderer.on(clientStateChannel, (_event, message) => seen.push(message))
  old.ipcRenderer.sendSync(clientStateChannel, { type: 'seed' })
  old.ipcRenderer.send(clientStateChannel, { type: 'state', entries: {}, save: 7 })
  await turns()
  assert.deepEqual(seen, [{ type: 'saved', id: 7, state: 'failed' }])
})

test('preload side: unknown, late or malformed answers fail, and a page without the account entries confirms nothing', async () => {
  const sent: unknown[] = []
  let receive: (message: unknown) => void = () => {}
  const mirror = mirrorClientState({
    storage: storageArea({ [admissionKey]: 'v' }),
    seed: () => ({}),
    send: message => sent.push(message),
    listen: fn => (receive = fn),
    watch: () => {}
  })
  const first = mirror.save(30)
  const { save: id } = sent.at(-1) as { save: number }
  receive({ type: 'saved', id: id + 1, state: 'saved' })
  receive({ type: 'saved', id, state: 'bogus' })
  assert.deepEqual(await first, { state: 'failed', value: 'v' })
  assert.deepEqual(await mirror.save(30), { state: 'failed', value: 'v' })
  const second = mirror.save(30)
  receive({ type: 'saved', id: (sent.at(-1) as { save: number }).save, state: 'saved' })
  assert.deepEqual(await second, { state: 'saved', value: 'v' })
  const unseeded = mirrorClientState({
    storage: storageArea(),
    seed: () => null,
    send: () => assert.fail('an unseeded page reports nothing'),
    listen: () => {},
    watch: () => {}
  })
  assert.deepEqual(await unseeded.save(), { state: 'failed', value: null })
})

test("simulated process loss right after dispatch restores the acknowledged attempt and the Host keeps one turn", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-crash.test.ts:397 | Retired draft-leave mount/composer/Host helper and extracted harness/preload handshake. Needs actual public main/preload persistence handshake and Host receipt reconciliation.")
})

test("vault unavailable: refused before the Host with a clear review; one explicit send goes out, still tracked; nothing blocks for good", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-crash.test.ts:472 | Retired draft-leave mount/composer/Host helper and extracted harness/preload handshake. Needs actual public main/preload persistence handshake and Host receipt reconciliation.")
})

test("managed identity: the send neither writes nor waits for a store write, and no attempt is ever kept", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-crash.test.ts:505 | Retired draft-leave mount/composer/Host helper and extracted harness/preload handshake. Needs actual public main/preload persistence handshake and Host receipt reconciliation.")
})

test("sign-out during the handshake: refused, nothing leaves, and the next account never sees the attempt", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-crash.test.ts:525 | Retired draft-leave mount/composer/Host helper and extracted harness/preload handshake. Needs actual public main/preload persistence handshake and Host receipt reconciliation.")
})

test("fail closed: a foreign, malformed, thrown or late answer, or a page key that misses the attempt, never lets the prompt leave", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-crash.test.ts:548 | Retired draft-leave mount/composer/Host helper and extracted harness/preload handshake. Needs actual public main/preload persistence handshake and Host receipt reconciliation.")
})

test("every tracked send waits for the store: plain text, an attachment, queue and steer, a subagent continuation", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-crash.test.ts:589 | Retired draft-leave mount/composer/Host helper and extracted harness/preload handshake. Needs actual public main/preload persistence handshake and Host receipt reconciliation.")
})

test("released while the store confirms: nothing leaves, nothing stays tracked, no review", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-crash.test.ts:623 | Retired draft-leave mount/composer/Host helper and extracted harness/preload handshake. Needs actual public main/preload persistence handshake and Host receipt reconciliation.")
})

test("no cost per keystroke: typing never asks the store; drafts are saved by the 400 ms poll as before", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-crash.test.ts:717 | Retired draft-leave mount/composer/Host helper and extracted harness/preload handshake. Needs actual public main/preload persistence handshake and Host receipt reconciliation.")
})

test("a handoff waits for encrypted storage and reuses the same ID after simulated process loss", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-crash.test.ts:738 | Retired draft-leave mount/composer/Host helper and extracted harness/preload handshake. Needs actual public main/preload persistence handshake and Host receipt reconciliation.")
})

test("leaving before acceptance clears the encrypted draft on collect and preserves the other session", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-crash.test.ts:772 | Retired draft-leave mount/composer/Host helper and extracted harness/preload handshake. Needs actual public main/preload persistence handshake and Host receipt reconciliation.")
})

test("leaving before acceptance clears the encrypted draft on process loss and preserves the other session", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-crash.test.ts:772 | Retired draft-leave mount/composer/Host helper and extracted harness/preload handshake. Needs actual public main/preload persistence handshake and Host receipt reconciliation.")
})

test("failed writes cannot approve a different send, mode or a later attempt", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-crash.test.ts:834 | Retired draft-leave mount/composer/Host helper and extracted harness/preload handshake. Needs actual public main/preload persistence handshake and Host receipt reconciliation.")
})

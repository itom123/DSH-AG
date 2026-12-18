import { EventEmitter } from 'node:events'
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { serveMcp, type McpScope } from '../src/main/mcp-records.ts'
import { LocalStore } from '../src/main/storage.ts'

// Use the real encrypted-file implementation with an ephemeral synthetic
// key. Never ask Electron, the OS or a user profile for any material.
export async function mcpFixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'ag-mcp-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const key = randomBytes(32)
  const crypto = {
    available: true,
    fail: false,
    beforeWrite: async () => {},
    async isAsyncEncryptionAvailable() {
      return this.available
    },
    async encryptStringAsync(text: string) {
      await this.beforeWrite()
      if (this.fail) throw Error('fixture write rejected')
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      return Buffer.concat([iv, cipher.update(text), cipher.final(), cipher.getAuthTag()])
    },
    async decryptStringAsync(bytes: Buffer) {
      const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
      cipher.setAuthTag(bytes.subarray(-16))
      const result = Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString()
      return { result, shouldReEncrypt: false }
    }
  }
  const store = (origin = 'https://ag.fixture.invalid') => new LocalStore(root, origin, crypto)
  const files = async () =>
    (await readdir(root, { recursive: true }))
      .filter(name => name.split(/[\\/]/).at(-1)?.startsWith('mcp-'))
      .map(name => join(root, name))
  const wire: string[] = []
  async function mount(ctx: any, scope: McpScope = store().mcpScope('personal', '1', () => true)) {
    const main = new EventEmitter()
    const ended = new AbortController()
    const child = Object.assign(new EventEmitter(), {
      connected: true,
      send(value: object, done: () => void) {
        queueMicrotask(() => {
          main.emit('message', structuredClone(value))
          done()
        })
      }
    })
    for (const emitter of [main, child]) emitter.on('message', v => wire.push(JSON.stringify(v)))
    const peer = serveMcp(
      main,
      {
        live: () => !ended.signal.aborted,
        ended: ended.signal,
        send: v => {
          queueMicrotask(() => child.emit('message', structuredClone(v)))
        }
      },
      scope,
      () => true
    )
    const fresh = new URL('../runtime/ag-ui/mcp-credentials.mjs', import.meta.url)
    fresh.search = randomUUID()
    const { default: Provider, startMcp } = await import(fresh.href)
    startMcp(peer, child)
    await ctx.plugin(Provider, { dshHome: root, watch: false }).await()
    const stop = () => {
      child.connected = false
      child.emit('disconnect')
      ended.abort()
    }
    t.after(stop)
    return { stop, provider: ctx.get('credentials') }
  }
  return { root, store, files, crypto, mount, wire }
}

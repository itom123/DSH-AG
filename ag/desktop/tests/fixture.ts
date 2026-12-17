import { createServer, type RequestListener } from 'node:http'
import { listenLocal } from '../src/main/loopback.ts'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { join, dirname, basename } from 'node:path'
import { tmpdir } from 'node:os'
import type { TestContext } from 'node:test'
import { nonce, parseSession } from '../src/main/client.ts'
import { Problem, type Issue } from '../src/shared.ts'

export const rejects = (code: Issue) => (e: unknown) => e instanceof Problem && e.code === code
export async function site(t: TestContext, handle: RequestListener) {
  const server = createServer(handle)
  const port = await listenLocal(server)
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  return 'http://127.0.0.1:' + port
}
export async function scratch(t: TestContext) {
  const root = await realpath(tmpdir())
  const path = await mkdtemp(join(root, 'ag-test-'))
  t.after(async () => {
    const folder = await realpath(path)
    if (dirname(folder) !== root || !/^ag-test-[a-zA-Z0-9]+$/.test(basename(folder)))
      throw Error('Invalid test path')
    await rm(folder, { recursive: true, force: true, maxRetries: 5 })
  })
  return path
}

export function grant(owner = 100, key = 7, id = nonce()) {
  return {
    label: 'Reviewer',
    user_id: owner,
    group_id: 1,
    group_name: 'Projects',
    key_id: key,
    protocol: 'openai-completions',
    expires_in: 600,
    grant_expires: Math.floor(Date.now() / 1000) + 6000,
    access_token: 'agd1.' + id + '.' + nonce(),
    refresh_token: 'agdr1.' + id + '.' + nonce()
  }
}
export const session = () => parseSession(grant())

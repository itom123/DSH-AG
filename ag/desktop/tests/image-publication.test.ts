import assert from 'node:assert/strict'
import fs from 'node:fs'
import files, { type FileHandle } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { basename, dirname, join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { language, setLanguage } from '../src/i18n.ts'
import { generatePicture } from '../src/main/images.ts'
import type { NativeConfig } from '../src/main/native.ts'
import { issue, issues, Problem, type Issue } from '../src/shared.ts'
import { scratch } from './fixture.ts'

const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const png = Buffer.from(pixel, 'base64')

type FileHooks = {
  opening?: (path: string) => void
  writer?: (file: FileHandle) => void
  reader?: (file: FileHandle) => void
  closed?: (path: string, writing: boolean) => Promise<void>
  linking?: () => void
  linked?: () => void
}
const activity = () => ({ stage: '', destination: '', links: 0, reads: [] as string[] })

// Real local files. The transport, dialog and session never leave this process.
// Inject faults at file boundaries without adding hooks to the production API.
async function fixture(t: TestContext, expectedStatus = 200) {
  const home = await scratch(t)
  const root = join(home, 'workspace')
  await files.mkdir(root)
  const stop = new AbortController()
  const hooks: FileHooks & {
    approve?: () => Promise<boolean>
    valid?: (count: number) => Promise<boolean | 'permission'>
    access?: () => void
    response?: (signal: AbortSignal) => Promise<Response>
  } = {}
  // Keep post-submit faults independent of the pre-submit storage check.
  const io = activity()
  const probe = activity()
  const before: FileHooks = {}
  const accesses: string[][] = []
  const reviews: boolean[] = []
  const usage: number[][] = []
  const failed: boolean[] = []
  const posts: unknown[] = []
  let submitted = 0,
    checks = 0
  const account = { keyId: 1, groupId: 1, group: 'fixture' }
  const connection = {
    origin: 'http://127.0.0.1:1',
    session: { account },
    signal: new AbortController().signal,
    imageAccess: () => ['mock'],
    paused: () => false,
    access: async () => {
      accesses.push(fs.readdirSync(root))
      hooks.access?.()
      return ''
    },
    imageListing: () => []
  }
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    posts.push(JSON.parse(String(init.body)))
    if (hooks.response) return hooks.response(init.signal!)
    return Response.json({ data: [{ b64_json: pixel }] })
  })
  const { open } = files
  const { linkSync } = fs
  t.mock.method(files, 'open', async (path: string, flags: string, mode?: number) => {
    const log = submitted ? io : probe
    const events = submitted ? hooks : before
    const writing = flags === 'wx'
    if (writing) {
      log.stage = path
      events.opening?.(path)
    } else log.reads.push(path)
    const file = await open(path, flags, mode)
    if (writing) events.writer?.(file)
    else events.reader?.(file)
    const close = file.close.bind(file)
    file.close = async () => {
      await close()
      await events.closed?.(path, writing)
    }
    return file
  })
  t.mock.method(fs, 'linkSync', (from: string, to: string) => {
    const events = submitted ? hooks : before
    if (submitted) io.links++
    else {
      probe.links++
      probe.destination = to
    }
    events.linking?.()
    linkSync(from, to)
    events.linked?.()
  })
  syncBuiltinESMExports()
  t.after(() => {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  })
  const config = {
    connection,
    onUsage: (id: number, status: number) => usage.push([id, status])
  } as unknown as NativeConfig
  const args = { model: 'mock', prompt: 'fixture', size: '1024x1536' }
  const run = () =>
    generatePicture(
      config,
      {
        approve: async review => {
          io.destination = review.destination
          return hooks.approve ? hooks.approve() : true
        },
        normalize: bytes => bytes
      },
      {
        ...args,
        workspace: root,
        group: 1,
        requester: 'graph-child',
        destination: join(home, 'ignored.png')
      },
      stop.signal,
      {
        review: value => reviews.push(value),
        valid: async () => (hooks.valid ? hooks.valid(++checks) : true),
        submitted: () => submitted++,
        failed: value => failed.push(value)
      }
    )
  function accounting(sent: boolean, success = false, reviewed = true) {
    assert.deepEqual(reviews, reviewed ? [true, false] : [])
    assert.equal(submitted, Number(sent))
    assert.deepEqual(posts, sent ? [{ ...args, n: 1, response_format: 'b64_json' }] : [])
    assert.deepEqual(usage, sent ? [[1, expectedStatus]] : [])
    assert.deepEqual(failed, sent && !success ? [true] : [])
  }
  async function reject(code: Issue = 'changed', sent = true, reviewed = true) {
    await assert.rejects(run(), (error: unknown) => {
      assert.ok(error instanceof Problem)
      assert.equal(error.code, code)
      assert.equal(error.message, code)
      assert.ok(!('path' in error))
      return true
    })
    accounting(sent, false, reviewed)
  }
  return { root, home, hooks, io, probe, before, accesses, run, reject, accounting, stop, account }
}

test('only the verified PNG appears at the approved name, with a single bill and no staging alias', async t => {
  const { root, hooks, io, probe, accesses, run, accounting } = await fixture(t)
  let beforeLink = false
  hooks.linking = () => {
    beforeLink = !fs.existsSync(io.destination) && fs.readFileSync(io.stage).equals(png)
  }
  const result = await run()
  accounting(true, true)
  assert.equal(probe.links, 1)
  assert.deepEqual(probe.reads, [probe.stage, probe.destination])
  assert.deepEqual(accesses, [[]])
  for (const path of probe.reads) {
    assert.equal(dirname(path), root)
    assert.match(basename(path), /^\.ag-[0-9a-f-]{36}\.tmp$/)
    assert.notEqual(path, io.stage)
  }
  assert.ok(beforeLink)
  assert.equal(dirname(io.stage), root)
  assert.equal(dirname(io.destination), root)
  assert.match(basename(io.destination), /^AG-[0-9a-f-]{36}\.png$/)
  assert.ok(!io.stage.endsWith('.png'))
  assert.deepEqual(io.reads, [io.stage, io.destination])
  assert.equal(io.links, 1)
  assert.deepEqual(result, { path: io.destination, width: 1, height: 1, model: 'mock' })
  assert.deepEqual(await files.readdir(root), [basename(io.destination)])
  assert.equal((await files.lstat(result.path)).nlink, 1)
  assert.deepEqual(await files.readFile(result.path), png)
})

for (const fault of ['partial', 'short', 'sync', 'close', 'bit flip', 'read', 'unsupported link']) {
  test(`image publication fails closed on ${fault}`, async t => {
    const { root, hooks, io, reject } = await fixture(t)
    const fail = () => {
      throw Error(io.stage)
    }
    hooks.writer = file => {
      if (fault === 'partial' || fault === 'short') {
        file.writeFile = async () => {
          await file.write(png.subarray(0, 12))
          if (fault === 'partial') fail()
        }
      }
      if (fault === 'sync') file.sync = fail
    }
    hooks.reader = file => {
      if (fault === 'read') file.read = fail
    }
    hooks.closed = async (path, writing) => {
      if (writing && fault === 'close') fail()
      if (writing && fault === 'bit flip') {
        const data = await files.readFile(path)
        data[26] ^= 1
        await files.writeFile(path, data)
      }
    }
    if (fault === 'unsupported link') hooks.linking = fail
    await reject()
    assert.equal(io.links, fault === 'unsupported link' ? 1 : 0)
    assert.deepEqual(await files.readdir(root), [])
  })
}

for (const target of ['stage', 'destination'] as const) {
  test(`a concurrent creator wins the ${target} name without being overwritten or removed`, async t => {
    const { root, hooks, io, reject } = await fixture(t)
    const create = (path: string) => fs.writeFileSync(path, 'unrelated', { flag: 'wx' })
    if (target === 'stage') hooks.opening = create
    else hooks.linking = () => create(io.destination)
    await reject()
    assert.deepEqual(await files.readdir(root), [basename(io[target])])
    assert.equal(await files.readFile(io[target], 'utf8'), 'unrelated')
  })

  test(`a byte-identical replacement at the ${target} survives failed verification`, async t => {
    const { home, hooks, io, reject } = await fixture(t)
    const moved = join(home, 'moved')
    hooks.closed = async (path, writing) => {
      if (writing || path !== io[target]) return
      await files.rename(path, moved)
      await files.writeFile(path, png, { flag: 'wx' })
    }
    await reject()
    assert.equal(io.links, target === 'stage' ? 0 : 1)
    assert.deepEqual(await files.readFile(moved), png)
    assert.deepEqual(await files.readFile(io[target]), png)
    if (target === 'stage') assert.ok(!fs.existsSync(io.destination))
  })
}

test('a workspace replaced at the same path during approval cannot trigger a submission', async t => {
  const { home, root, hooks, probe, accesses, reject } = await fixture(t)
  hooks.approve = async () => {
    await files.rename(root, join(home, 'original'))
    await files.mkdir(root)
    return true
  }
  await reject('changed', false)
  assert.deepEqual(probe, activity())
  assert.deepEqual(accesses, [])
  assert.deepEqual(await files.readdir(root), [])
})

test('cleanup after a workspace swap leaves the new directory and its files alone', async t => {
  const { home, root, hooks, io, reject } = await fixture(t)
  const moved = join(home, 'original')
  hooks.closed = async (path, writing) => {
    if (!writing) return
    await files.rename(root, moved)
    await files.mkdir(root)
    // Even the original inode in a replacement workspace is out of scope.
    await files.link(join(moved, basename(path)), path)
  }
  await reject()
  assert.equal(io.links, 0)
  assert.deepEqual(await files.readdir(root), [basename(io.stage)])
  assert.deepEqual(await files.readFile(io.stage), png)
})

test('a replacement after linking cannot be removed on rollback or reported as our output', async t => {
  const { home, root, hooks, io, reject } = await fixture(t)
  const moved = join(home, 'moved')
  hooks.linked = () => {
    fs.renameSync(io.destination, moved)
    fs.writeFileSync(io.destination, 'unrelated', { flag: 'wx' })
  }
  await reject()
  assert.deepEqual(await files.readdir(root), [basename(io.destination)])
  assert.equal(await files.readFile(io.destination, 'utf8'), 'unrelated')
  assert.deepEqual(await files.readFile(moved), png)
})

test('a staged file with a new external link is never published or deleted by its other name', async t => {
  const { home, root, hooks, io, reject } = await fixture(t)
  const other = join(home, 'other')
  hooks.closed = async (path, writing) => {
    if (writing) await files.link(path, other)
  }
  await reject()
  assert.equal(io.links, 0)
  assert.deepEqual(await files.readdir(root), [])
  assert.deepEqual(await files.readFile(other), png)
})

test('corruption just after linking rolls back only the newly published file', async t => {
  const { root, hooks, io, reject } = await fixture(t)
  hooks.linked = () => fs.writeFileSync(io.destination, Buffer.alloc(png.length))
  await reject()
  assert.equal(io.links, 1)
  assert.deepEqual(await files.readdir(root), [])
})

test('if detaching the staging name fails, rollback rechecks both names before deleting', async t => {
  const { root, home, io, reject } = await fixture(t)
  const { unlinkSync } = fs
  const moved = join(home, 'moved')
  let interrupted = false
  t.mock.method(fs, 'unlinkSync', (path: string) => {
    if (!interrupted && path === io.stage) {
      interrupted = true
      fs.renameSync(path, moved)
      fs.writeFileSync(path, 'unrelated', { flag: 'wx' })
      throw Error(path)
    }
    unlinkSync(path)
  })
  syncBuiltinESMExports()
  await reject()
  assert.ok(interrupted)
  assert.equal(io.links, 1)
  assert.deepEqual(await files.readdir(root), [basename(io.stage)])
  assert.equal(await files.readFile(io.stage, 'utf8'), 'unrelated')
  assert.deepEqual(await files.readFile(moved), png)
})

test('dialog cancellation never submits or stages an image', async t => {
  const { root, hooks, io, probe, accesses, reject } = await fixture(t)
  hooks.approve = async () => false
  await reject('cancelled', false)
  assert.equal(io.stage, '')
  assert.deepEqual(probe, activity())
  assert.deepEqual(accesses, [])
  assert.deepEqual(await files.readdir(root), [])
})

for (const [failure, expected] of [
  ['Stop', 'cancelled'],
  ['custom Stop reason', 'cancelled'],
  ['late AbortError after Stop', 'cancelled'],
  ['AbortError without Stop', 'service'],
  ['network failure', 'service'],
  ['503 after Stop', 'service'],
  ['deadline', 'timeout'],
  ['deadline before Stop', 'timeout']
] as const) {
  test(`submitted image reports ${expected} once on ${failure}`, async t => {
    const status = failure === '503 after Stop' ? 503 : 0
    const { root, hooks, io, run, accounting, stop } = await fixture(t, status)
    const deadline = failure === 'deadline' || failure === 'deadline before Stop'
    if (deadline) {
      const timeout = AbortSignal.timeout
      t.mock.method(AbortSignal, 'timeout', (ms: number) => timeout(ms === 180000 ? 0 : ms))
    }
    hooks.response = async signal => {
      if (failure === 'network failure') throw new TypeError('fetch failed')
      if (failure === 'AbortError without Stop') throw new DOMException('transport', 'AbortError')
      if (deadline) {
        await new Promise(resolve => setTimeout(resolve, 0))
        assert.equal(signal.reason?.name, 'TimeoutError')
        if (failure === 'deadline') throw signal.reason
      }
      stop.abort(failure === 'custom Stop reason' ? new Error('stopped') : undefined)
      if (failure === '503 after Stop') return Response.json({}, { status: 503 })
      if (failure === 'Stop' || failure === 'custom Stop reason') throw signal.reason
      await Promise.resolve()
      throw new DOMException('late rejection', 'AbortError')
    }
    await assert.rejects(run(), (error: unknown) => {
      assert.equal(issue(error), expected)
      return true
    })
    accounting(true)
    assert.equal(io.stage, '')
    assert.deepEqual(await files.readdir(root), [])
  })
}

test('cancellation during final readback removes the owned output', async t => {
  const { root, hooks, io, reject, stop } = await fixture(t)
  hooks.closed = async path => {
    if (path === io.destination) stop.abort()
  }
  await reject('cancelled')
  assert.equal(io.links, 1)
  assert.deepEqual(await files.readdir(root), [])
})

for (const reason of ['cancel', 'permission', 'route', 'rewrite']) {
  test(`late ${reason} between staged verification and publication prevents promotion`, async t => {
    const { root, hooks, io, reject, stop, account } = await fixture(t)
    hooks.valid = async count => {
      if (count === 5) {
        if (reason === 'cancel') stop.abort()
        if (reason === 'permission') return 'permission'
        if (reason === 'route') account.keyId++
        if (reason === 'rewrite') await files.writeFile(io.stage, 'partial')
      }
      return true
    }
    await reject(reason === 'cancel' ? 'cancelled' : reason === 'permission' ? 'imageNotSaved' : 'changed')
    assert.deepEqual(io.reads, [io.stage])
    assert.equal(io.links, 0)
    assert.deepEqual(await files.readdir(root), [])
  })
}

for (const at of [1, 2, 3]) {
  test(`read-only scope at check ${at} prevents submission and any subsequent save attempt`, async t => {
    const { root, hooks, probe, io, accesses, reject } = await fixture(t)
    hooks.valid = async count => (count === at ? 'permission' : true)
    await reject('imageSession', false, at !== 1)
    if (at < 3) {
      assert.deepEqual(probe, activity())
      assert.deepEqual(accesses, [])
    } else {
      assert.equal(probe.links, 1)
      assert.deepEqual(accesses, [[]])
    }
    assert.equal(io.stage, '')
    assert.deepEqual(await files.readdir(root), [])
  })
}

for (const fault of ['create', 'write', 'sync', 'read', 'no links', 'link denied', 'unlink']) {
  test(`save check stops before credential access and submission on ${fault}`, async t => {
    const { root, before, probe, io, accesses, reject } = await fixture(t)
    let injected = false
    const fail = () => {
      injected = true
      throw Object.assign(Error(probe.stage), { code: fault === 'no links' ? 'ENOTSUP' : 'EACCES' })
    }
    if (fault === 'create') before.opening = fail
    before.writer = file => {
      if (fault === 'write') file.writeFile = fail
      if (fault === 'sync') file.sync = fail
    }
    if (fault === 'read') before.reader = file => (file.read = fail)
    if (fault === 'no links' || fault === 'link denied') before.linking = fail
    if (fault === 'unlink') {
      const { unlinkSync } = fs
      t.mock.method(fs, 'unlinkSync', (path: string) => {
        if (path === probe.destination && !injected) fail()
        unlinkSync(path)
      })
      syncBuiltinESMExports()
    }
    await reject('imageSaveUnavailable', false)
    assert.ok(injected)
    assert.deepEqual(accesses, [])
    assert.equal(io.stage, '')
    assert.deepEqual(await files.readdir(root), [])
  })
}

test('a workspace without a usable directory ID stops before approval or writes', async t => {
  const { root, probe, accesses, reject } = await fixture(t)
  const { lstatSync } = fs
  t.mock.method(fs, 'lstatSync', (path: string, options: fs.StatOptions) => {
    const info = lstatSync(path, options)
    if (path === root && info) Object.assign(info, { ino: 0n })
    return info
  })
  syncBuiltinESMExports()
  await reject('imageSaveUnavailable', false, false)
  assert.deepEqual(probe, activity())
  assert.deepEqual(accesses, [])
})

test('no file ID means no data, no link and no deletion by an unverified name', async t => {
  const { root, before, probe, accesses, reject } = await fixture(t)
  before.writer = file => {
    const stat = file.stat.bind(file)
    t.mock.method(file, 'stat', async () => Object.assign(await stat({ bigint: true }), { ino: 0n }))
  }
  await reject('imageSaveUnavailable', false)
  assert.equal(probe.links, 0)
  assert.deepEqual(accesses, [])
  assert.deepEqual(await files.readdir(root), [basename(probe.stage)])
  assert.equal((await files.stat(probe.stage)).size, 0)
})

for (const target of ['stage', 'destination'] as const) {
  test(`a replacement of the probe ${target} after readback is preserved and stops the request`, async t => {
    const { root, home, before, probe, accesses, reject } = await fixture(t)
    const moved = join(home, 'moved')
    before.closed = async (path, writing) => {
      if (writing || path !== probe[target]) return
      await files.rename(path, moved)
      await files.copyFile(moved, path, fs.constants.COPYFILE_EXCL)
    }
    await reject('imageSaveUnavailable', false)
    assert.equal(probe.links, target === 'stage' ? 0 : 1)
    assert.deepEqual(accesses, [])
    assert.deepEqual(await files.readdir(root), [basename(probe[target])])
    assert.deepEqual(await files.readFile(probe[target]), await files.readFile(moved))
  })
}

test('a probe link collision never removes or overwrites the other file', async t => {
  const { root, before, probe, accesses, reject } = await fixture(t)
  before.linking = () => fs.writeFileSync(probe.destination, 'other', { flag: 'wx' })
  await reject('imageSaveUnavailable', false)
  assert.deepEqual(accesses, [])
  assert.deepEqual(await files.readdir(root), [basename(probe.destination)])
  assert.equal(await files.readFile(probe.destination, 'utf8'), 'other')
})

test('a new file at the removed probe name is left alone and prevents submission', async t => {
  const { root, probe, accesses, reject } = await fixture(t)
  const { unlinkSync } = fs
  let removals = 0
  t.mock.method(fs, 'unlinkSync', (path: string) => {
    unlinkSync(path)
    if (path === probe.destination && ++removals === 1) fs.writeFileSync(path, 'other', { flag: 'wx' })
  })
  syncBuiltinESMExports()
  await reject('imageSaveUnavailable', false)
  assert.equal(removals, 1)
  assert.deepEqual(accesses, [])
  assert.deepEqual(await files.readdir(root), [basename(probe.destination)])
  assert.equal(await files.readFile(probe.destination, 'utf8'), 'other')
})

test('a workspace swap during the probe prevents further reads, links and cleanup in either folder', async t => {
  const { home, root, before, probe, accesses, reject } = await fixture(t)
  const moved = join(home, 'original')
  before.closed = async (path, writing) => {
    if (!writing) return
    await files.rename(root, moved)
    await files.mkdir(root)
    await files.link(join(moved, basename(path)), path)
  }
  await reject('imageSaveUnavailable', false)
  assert.deepEqual(accesses, [])
  assert.deepEqual(probe.reads, [])
  assert.equal(probe.links, 0)
  assert.deepEqual(await files.readdir(root), [basename(probe.stage)])
  assert.deepEqual(await files.readdir(moved), [basename(probe.stage)])
})

for (const reason of ['cancel', 'route']) {
  test(`${reason} during probe verification rolls back without submitting`, async t => {
    const { root, before, probe, account, stop, accesses, reject } = await fixture(t)
    before.closed = async path => {
      if (path !== probe.destination) return
      if (reason === 'cancel') stop.abort()
      else account.keyId++
    }
    await reject(reason === 'cancel' ? 'cancelled' : 'changed', false)
    assert.deepEqual(accesses, [])
    assert.deepEqual(await files.readdir(root), [])
  })
}

for (const when of ['approval', 'access']) {
  test(`an approved name occupied during ${when} blocks submission without a reservation`, async t => {
    const { root, hooks, probe, io, accesses, reject } = await fixture(t)
    const create = () => fs.writeFileSync(io.destination, 'other', { flag: 'wx' })
    if (when === 'approval') {
      hooks.approve = async () => {
        create()
        return true
      }
    } else hooks.access = create
    await reject('imageSaveUnavailable', false)
    if (when === 'approval') assert.deepEqual(probe, activity())
    assert.deepEqual(accesses, when === 'approval' ? [] : [[]])
    assert.deepEqual(await files.readdir(root), [basename(io.destination)])
    assert.equal(await files.readFile(io.destination, 'utf8'), 'other')
  })
}

test('only the pre-submit save advice promises no image request in both languages', t => {
  const previous = language()
  t.after(() => setLanguage(previous))
  for (const lang of ['zh', 'en']) {
    setLanguage(lang)
    const unsent = lang === 'zh' ? /没有发送图片请求/ : /No image request was sent/
    assert.match(issues.imageSaveUnavailable, unsent)
    assert.match(
      issues.imageSaveUnavailable,
      lang === 'zh' ? /可写.*硬链接.*本地/ : /writable local.*hard links/
    )
    assert.doesNotMatch(issues.changed, unsent)
    assert.doesNotMatch(issues.imageNotSaved, unsent)
  }
})

// The Desktop shell is private to upstream's monorepo. Consume the small set
// of MIT modules we use at the same commit as our published npm dependencies.
// A clean build verifies both the source archive and each selected input.
import { createHash } from 'node:crypto'
import { readFile, mkdir, writeFile, stat, realpath } from 'node:fs/promises'
import { join, resolve, dirname } from 'node:path'
import { x as extract } from 'tar'
import { windowsOffline } from './build-pnpm.mjs'
import pin from './dsh-sources.json' with { type: 'json' }

const root = resolve(import.meta.dirname, '..')
const base = join(root, '.tmp-upstream')
const hash = b => createHash('sha256').update(b).digest('hex')
export const source = path => {
  if (!Object.hasOwn(pin.files, path)) throw Error('Unpinned DSH module: ' + path)
  return join(base, path)
}
export async function ready() {
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  if ('dsh-v' + manifest.dependencies['@deepseek-ai/dsh'] !== pin.release)
    throw Error('Mismatched DSH releases')
  await mkdir(base, { recursive: true })
  if ((await realpath(base)) !== base) throw Error('Unexpected upstream directory')
  const missing = new Set()
  for (const name of Object.keys(pin.files)) {
    if (
      !(await stat(source(name)).catch(e => {
        if (e.code !== 'ENOENT') throw e
      }))
    )
      missing.add(name)
  }
  if (missing.size) {
    const archive = join(base, pin.ref + '.tar.gz')
    let data
    try {
      data = await readFile(archive)
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
      if (windowsOffline()) throw Error('Offline build needs the pinned DSH sources or archive')
      const result = await fetch(
        'https://codeload.github.com/deepseek-ai/deepseek-harness/tar.gz/' + pin.ref,
        { redirect: 'error', signal: AbortSignal.timeout(120000) }
      )
      if (!result.ok) throw Error('Cannot fetch pinned Harness desktop components')
      data = Buffer.from(await result.arrayBuffer())
      if (hash(data) !== pin.sha256) throw Error('DSH archive digest changed')
      await writeFile(archive, data, { flag: 'wx' })
    }
    if (hash(data) !== pin.sha256) throw Error('DSH archive digest changed')
    const prefix = 'deepseek-harness-' + pin.ref + '/'
    await extract({
      file: archive,
      cwd: base,
      strip: 1,
      strict: true,
      keep: true,
      filter: (name, entry) =>
        entry.type === 'File' && name.startsWith(prefix) && missing.has(name.slice(prefix.length))
    })
  }
  for (const [name, digest] of Object.entries(pin.files)) {
    const path = source(name)
    if ((await realpath(path)) !== path || hash(await readFile(path)) !== digest)
      throw Error('Unexpected DSH input: ' + name)
  }
  return base
}

import { createHash } from 'node:crypto'
import { readFile, mkdir, writeFile, stat, realpath, lstat, mkdtemp, rename } from 'node:fs/promises'
import { join, resolve, isAbsolute } from 'node:path'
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
export function checkPin(pin, manifest) {
  if (!/^[a-f0-9]{40}$/.test(pin.ref)) throw Error('Expected full Git ID for DSH release')
  if (!/^[a-f0-9]{64}$/.test(pin.sha256)) throw Error('Expected SHA-256 for DSH archive')
  if (pin.release.startsWith('snapshot-'))
    throw Error(
      'DSH development snapshot requires an exact-source dependency build and reviewed runtime policy'
    )
  const release = /^dsh-v(\d+\.\d+\.\d+(?:-[a-z]+\.\d+)?)$/.exec(pin.release)
  if (!release) throw Error('Invalid DSH release label')
  const versions = ['dependencies', 'devDependencies', 'optionalDependencies'].flatMap(group =>
    Object.entries(manifest[group] ?? {})
      .filter(([name]) => name === '@deepseek-ai/dsh' || name.startsWith('@deepseek-ai/dsh-'))
      .map(([, version]) => version)
  )
  if (
    manifest.dependencies?.['@deepseek-ai/dsh'] !== release[1] ||
    versions.some(version => version !== release[1])
  )
    throw Error('Mixed DSH releases')
}

export async function ready() {
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  checkPin(pin, manifest)
  return materialize(base, pin)
}

// Allow source verification without granting runtime or packaging approval.
export async function verifySnapshot() {
  if (!/^[a-f0-9]{40}$/.test(pin.ref) || pin.release !== 'snapshot-' + pin.ref)
    throw Error('Expected an exact DSH development snapshot')
  await materialize(base, pin)
  return { ref: pin.ref, files: Object.keys(pin.files).length }
}

export async function materialize(base, pin, offline = windowsOffline) {
  await mkdir(base, { recursive: true })
  if ((await realpath(base)) !== base) throw Error('Unexpected upstream directory')
  const top = new Set()
  for (const name of Object.keys(pin.files)) {
    const parts = name.split('/')
    if (isAbsolute(name) || parts.some(part => !part || part === '.' || part === '..' || /[\\:]/.test(part)))
      throw Error('Invalid DSH input path: ' + name)
    if (/^(pin\.json|.*\.tar\.gz|\.stale-.*)$/i.test(parts[0]))
      throw Error('Invalid DSH cache input: ' + name)
    top.add(parts[0])
  }
  const stampPath = join(base, 'pin.json')
  const stamp = JSON.stringify({ ref: pin.ref, sha256: pin.sha256 })
  const ifPresent = e => {
    if (e.code !== 'ENOENT') throw e
  }
  const oldStamp = await readFile(stampPath, 'utf8').catch(ifPresent)
  if (oldStamp !== stamp) {
    // Move aside only extracted inputs and the old stamp, leaving archives reusable.
    let stale
    for (const entry of ['pin.json', ...top]) {
      const path = join(base, entry)
      if (!(await lstat(path).catch(ifPresent))) continue
      stale ??= await mkdtemp(join(base, '.stale-'))
      await rename(path, join(stale, entry))
    }
  }
  const missing = new Set()
  for (const name of Object.keys(pin.files)) {
    if (
      !(await stat(join(base, name)).catch(e => {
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
      if (offline()) throw Error('Offline build needs the pinned DSH sources or archive')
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
    const path = join(base, name)
    if ((await realpath(path)) !== path || hash(await readFile(path)) !== digest)
      throw Error('Unexpected DSH input: ' + name)
  }
  if (oldStamp !== stamp) await writeFile(stampPath, stamp, { flag: 'wx' })
  return base
}

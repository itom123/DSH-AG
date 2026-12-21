import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

declare const __AG_EMPLOYEE__: boolean

export function applicationVersion(metadata: unknown, packaged: boolean, review: boolean, employee: boolean) {
  if (!metadata || typeof metadata !== 'object') return ''
  const { name, version, main } = metadata as Record<string, unknown>
  const expected = !packaged
    ? 'ag-desktop'
    : employee
      ? 'ag-desktop-managed'
      : review
        ? 'ag-desktop-review'
        : 'ag-desktop'
  return name === expected &&
    (!packaged || main === 'main/index.mjs') &&
    typeof version === 'string' &&
    /^\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.+-]+)?$/.test(version)
    ? version
    : ''
}

const sha = (data: Buffer | string) => createHash('sha256').update(data).digest('hex')

// A display fingerprint of the installed application and its runtime stamp.
// It has no ordering semantics and is never trusted for update authorization.
export const buildMark = (archive: string, engine: string) => {
  if (![archive, engine].every(value => /^[0-9a-f]{64}$/.test(value))) throw Error('Unknown build')
  return sha(archive + '\n' + engine).slice(0, 12)
}

export async function releaseLabel(main: string, runtime: string, packaged: boolean, review: boolean) {
  let mark = '',
    version = ''
  try {
    // Embedded launchers may report their own version via app.getVersion().
    // Use the manifest next to this entry, including dist/managed during development.
    const relative = packaged
      ? '../package.json'
      : __AG_EMPLOYEE__
        ? '../../../package.json'
        : '../../package.json'
    const manifest = JSON.parse(await readFile(join(main, relative), 'utf8'))
    version = applicationVersion(manifest, packaged, review, __AG_EMPLOYEE__)
  } catch {
    /* Render the explicit unknown state when the manifest cannot be verified. */
  }
  try {
    if (packaged) {
      const { createReadStream } = await import('original-fs')
      const archive = createHash('sha256')
      const stream = createReadStream(join(process.resourcesPath, 'app.asar'))
      for await (const chunk of stream) archive.update(chunk)
      mark = buildMark(archive.digest('hex'), await readFile(join(runtime, 'engine-version'), 'utf8'))
    } else {
      const files = [
        join(main, review ? 'review.mjs' : 'index.mjs'),
        join(main, 'harness.cjs'),
        join(main, 'preload.cjs'),
        join(main, 'decision.cjs'),
        join(main, '../ui/index.html'),
        join(runtime, 'ag-ui/client.js'),
        join(runtime, 'host.mjs')
      ]
      const ids = await Promise.all(files.map(async file => sha(await readFile(file))))
      mark = sha(ids.join('\n')).slice(0, 12)
    }
  } catch {
    // Never fall back to the dependency's own version or a guessed build.
  }
  return { version, mark, mode: review ? 'review' : packaged ? 'release' : 'development' }
}

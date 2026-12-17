/** Stage AG-only carrier sources; no dependency resolution, runtime transforms or compilation. */
import { mkdir, copyFile, readFile, lstat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const source = join(root, 'entry-shell')
const target = join(root, 'dist', 'entry-shell')
const roster = ['package.json', 'index.mjs', 'sender.mjs', 'main.mjs', 'preload.cjs', 'index.html', 'page.js', 'style.css']
async function stage() {
  const inputDirectory = await lstat(source)
  if (!inputDirectory.isDirectory() || inputDirectory.isSymbolicLink()) throw new Error('Expected ordinary AG source directory')
  // Refuse reuse, symlinks and prior output instead of deleting or following it.
  if (await lstat(join(root, 'dist')).then(s => s.isSymbolicLink()).catch(error => {
    if (error.code === 'ENOENT') return false
    throw error
  })) throw new Error('Refusing linked output directory')
  await mkdir(join(root, 'dist'), { recursive: true })
  await mkdir(target)
  for (const name of roster) {
    const input = join(source, name)
    const stat = await lstat(input)
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Expected ordinary AG source file: ' + name)
    await copyFile(input, join(target, name))
    if (!(await readFile(input)).equals(await readFile(join(target, name)))) throw new Error('AG staging mismatch')
  }
  process.stdout.write('Staged local readiness shell only; full runtime/package remains held.\n')
}
stage().catch(() => { process.stderr.write('AG shell staging failed; preserve partial output for review.\n'); process.exitCode = 1 })

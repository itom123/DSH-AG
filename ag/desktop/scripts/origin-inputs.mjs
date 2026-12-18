// The coordinator reads Git objects once. Neither build host needs Git metadata.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  readSync,
  realpathSync,
  writeFileSync
} from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { approvalClients } from './qa-approvals.mjs'

export const root = resolve(import.meta.dirname, '..')
export const repo = resolve(root, '..')
export const sha = bytes => createHash('sha256').update(bytes).digest('hex')
export const digest = value => sha(JSON.stringify(value))
export const json = path => JSON.parse(readFileSync(path, 'utf8'))
export const hashPattern = /^[a-f0-9]{64}$/
const oid = /^[a-f0-9]{40}$/
export function save(path, value) {
  const bytes = JSON.stringify(value, null, 2) + '\n'
  writeFileSync(path, bytes, { flag: 'wx', mode: 0o600 })
  return sha(bytes)
}
export function pinned(path, expected) {
  assert.match(expected, hashPattern, 'Missing external SHA-256')
  const bytes = readFileSync(path)
  assert.equal(sha(bytes), expected, 'Wrong SHA-256 for ' + path)
  return JSON.parse(bytes)
}

export const inputs = [
  'desktop',
  'frontend/public/ag-icon.png',
  'frontend/public/fonts',
  'frontend/src/components/brand',
  'frontend/src/components/common/PlatformIcon.vue',
  'frontend/src/styles'
]
const gitBlob = bytes =>
  createHash('sha1')
    .update('blob ' + bytes.length + '\0')
    .update(bytes)
    .digest('hex')

export function freeze(commit) {
  assert.match(commit, oid, 'Pin the full commit ID')
  const git = (...args) =>
    execFileSync('git', ['--no-replace-objects', ...args], {
      cwd: repo,
      encoding: 'utf8',
      windowsHide: true
    })
  assert.equal(git('cat-file', '-t', commit).trim(), 'commit')
  const tree = git('rev-parse', '--verify', commit + '^{tree}').trim()
  const files = {}
  for (const line of git('ls-tree', '-rz', tree, '--', ...inputs)
    .split('\0')
    .filter(Boolean)) {
    const match = /^100(?:644|755) blob ([0-9a-f]{40})\t(.+)$/.exec(line)
    assert.ok(match, 'Expected a regular Git blob: ' + line)
    files[match[2]] = match[1]
  }
  const { version } = JSON.parse(git('cat-file', 'blob', files['desktop/package.json']))
  return { schema: 'ag-origin/1', commit, tree, version, files }
}

export function manifestAt(file, pin) {
  const manifest = pinned(file, pin)
  assert.equal(manifest.schema, 'ag-origin/1')
  assert.match(manifest.commit, oid)
  assert.match(manifest.tree, oid)
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/)
  for (const [name, blob] of Object.entries(manifest.files)) {
    assert.ok(inputs.some(p => name === p || name.startsWith(p + '/')))
    assert.doesNotMatch(name, /[\\:]|(^|\/)\.{0,2}(\/|$)/)
    assert.match(blob, oid)
  }
  for (const input of inputs)
    assert.ok(
      Object.keys(manifest.files).some(file => file === input || file.startsWith(input + '/')),
      input
    )
  return manifest
}

// The E: launcher copies checkout bytes. Only these un-attributed frontend text files
// can be CRLF there. Require a complete, reversible conversion and keep the raw SHA.
function checkBlob(name, bytes, blob) {
  if (gitBlob(bytes) === blob) return
  if (/^frontend\/(public\/fonts\/[^/]+-LICENSE\.txt|src\/styles\/[^/]+\.css)$/.test(name)) {
    const lf = bytes.toString('utf8').replaceAll('\r\n', '\n')
    if (Buffer.from(lf.replaceAll('\n', '\r\n')).equals(bytes) && gitBlob(Buffer.from(lf)) === blob) return
  }
  throw Error('Source differs from Git blob: ' + name)
}

const generated =
  /^desktop\/(?:node_modules|dist|lib\/native|\.tmp-[^/]+|runtime\/(?:desktop-host\.mjs|ag-ui\/client\.js))$/
export function sources(base, manifest) {
  const actual = {}
  function visit(name) {
    const path = join(base, name)
    const stat = lstatSync(path)
    if (stat.isDirectory()) {
      for (const leaf of readdirSync(path).sort()) {
        const file = name + '/' + leaf
        if (!generated.test(file) || Object.hasOwn(manifest.files, file)) visit(file)
      }
      return
    }
    assert.ok(stat.isFile() && Object.hasOwn(manifest.files, name), 'Unexpected source or alias: ' + name)
    const bytes = readFileSync(path)
    checkBlob(name, bytes, manifest.files[name])
    actual[name] = sha(bytes)
  }
  for (const input of inputs) {
    const path = join(base, input)
    assert.equal(realpathSync(path), path, 'Aliased input: ' + input)
    visit(input)
  }
  for (const file of Object.keys(manifest.files))
    assert.ok(Object.hasOwn(actual, file), 'Missing source: ' + file)
  const marker = join(base, '.ag-storage-snapshot.json')
  if (existsSync(marker)) {
    const snapshot = json(marker)
    assert.equal(snapshot.head, manifest.commit, 'Snapshot HEAD')
    for (const [file, hash] of Object.entries(actual))
      assert.equal(snapshot.trackedFileSha256[file], hash, 'Snapshot copy mismatch: ' + file)
  }
  return actual
}

const chunk = Buffer.alloc(1024 * 1024)
export function fileHash(path) {
  assert.ok(lstatSync(path).isFile(), 'Expected a regular file: ' + path)
  const hash = createHash('sha256')
  const fd = openSync(path, 'r')
  try {
    for (let n; (n = readSync(fd, chunk));) hash.update(chunk.subarray(0, n))
    return hash.digest('hex')
  } finally {
    closeSync(fd)
  }
}

// A single sorted walk. Match verify-mac's package tree and also measure the
// entire runtime independently, including nested dependencies and native binaries.
export function trees(base, runtime) {
  const scopes = [base, ...(runtime ? [runtime] : [])].map(dir => {
    assert.equal(realpathSync(dir), dir)
    assert.ok(lstatSync(dir).isDirectory())
    return { dir, hash: createHash('sha256'), count: 0, links: 0, bytes: 0 }
  })
  function visit(path) {
    const stat = lstatSync(path)
    if (stat.isDirectory()) {
      for (const name of readdirSync(path).sort()) visit(join(path, name))
      return
    }
    const link = stat.isSymbolicLink()
    const value = link ? readlinkSync(path) : fileHash(path)
    for (const scope of scopes) {
      if (!path.startsWith(scope.dir + sep)) continue
      const name = relative(scope.dir, path).split(sep).join('/')
      if (link) {
        assert.ok(
          !isAbsolute(value) && realpathSync(path).startsWith(scope.dir + sep),
          'External link: ' + name
        )
        scope.links++
        scope.hash.update(JSON.stringify([name, value]))
      } else {
        scope.bytes += stat.size
        scope.count++
        scope.hash.update(JSON.stringify([name, stat.size, stat.mode & 0o111, value]))
      }
    }
  }
  visit(base)
  return scopes.map(({ hash, count, links, bytes }) => {
    assert.ok(count && bytes, 'Empty artifact')
    return { tree: hash.digest('hex'), count, links, bytes }
  })
}

export function paths(key, version, base = repo) {
  const mac = key === 'mac'
  const release = join(base, 'output', 'AG-Desktop-' + version)
  const platform = join(release, mac ? 'macOS' : 'Windows')
  const app = join(platform, mac ? 'AG Desktop.app' : 'AG Desktop')
  const resources = join(app, mac ? 'Contents/Resources' : 'resources')
  return {
    app,
    platform,
    runtime: join(resources, 'runtime'),
    exe: join(app, mac ? 'Contents/MacOS/AG Desktop' : 'AG Desktop.exe'),
    asar: join(resources, 'app.asar'),
    node: join(resources, 'runtime', mac ? 'node' : 'node.exe'),
    archive: 'AG-Desktop-' + version + '-mac-arm64.zip',
    dist: join(base, 'desktop/dist'),
    evidence: join(release, 'evidence', 'origin-' + key),
    customerEvidence: join(release, 'evidence', 'origin-customer-' + key)
  }
}

export function macTransfer(p, version, artifacts) {
  const path = join(p.platform, 'mac-package.json')
  const record = json(path)
  for (const [key, value] of Object.entries({
    version,
    arch: 'arm64',
    reopened: true,
    archive: p.archive,
    executable: artifacts.executable,
    main: artifacts.customer,
    asarHash: artifacts.header,
    ...artifacts.app
  }))
    assert.equal(record[key], value, 'Mac package ' + key)
  return { package: fileHash(path), archive: p.archive, archiveSHA256: fileHash(join(p.platform, p.archive)) }
}

export function measure(p, key, version, { extractFile, getRawHeader, uncache }) {
  uncache(p.asar)
  const entry = JSON.parse(extractFile(p.asar, 'package.json'))
  assert.deepEqual([entry.name, entry.version, entry.main], ['ag-desktop', version, 'main/index.mjs'])
  const main = extractFile(p.asar, entry.main)
  assert.ok(main.includes('https://api.getag.org'))
  assert.doesNotMatch(main.toString(), /AG_REVIEW_ORIGIN|AG_SHIPPED|process\.send\(/)
  const customer = sha(main)
  assert.equal(customer, fileHash(join(p.dist, entry.main)), 'Customer ASAR differs from dist')
  const review = fileHash(join(p.dist, 'main/review.mjs'))
  assert.notEqual(customer, review)
  const [app, runtime] = trees(p.app, p.runtime)
  const result = {
    app,
    runtime,
    dist: trees(p.dist)[0],
    customer,
    review,
    executable: fileHash(p.exe),
    node: fileHash(p.node),
    asar: fileHash(p.asar),
    header: sha(getRawHeader(p.asar).headerString),
    clients: approvalClients(p.runtime)
  }
  if (key === 'mac') result.transfer = macTransfer(p, version, result)
  return result
}

export async function artifacts(key, version) {
  return measure(paths(key, version), key, version, await import('@electron/asar'))
}

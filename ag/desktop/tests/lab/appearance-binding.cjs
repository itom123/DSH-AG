// Called only behind the Windows screen HOLD. No native load or clearance.
// The source pins include both Windows refusals and the unactivated observer.
// Re-review this table against both lock SRIs before changing any input.
'use strict'
const { createHash } = require('node:crypto')
const { lstatSync, readdirSync, readFileSync, realpathSync } = require('node:fs')
const { join, resolve } = require('node:path')
const desktop = resolve(__dirname, '../..')
const inputs = 'tests/lab/appearance-inputs.json'
const reviewed = 'a6955767623558791e7338d60c5779473bc941ae611966e5b89a8dcffe133e10'
const platform = '@koromix/koffi-win32-x64'
const member = 'win32_x64/koffi.node'
const sha256 = 'eb0587c804bb76262968bf83028528da4dc2d4322f558845cce205c709e2ba20'

function check(ok) {
  if (!ok) throw Error('HOLD: unverified Windows appearance inputs')
}

// Only fixed paths below this private desktop. The root must remain immutable
// through any separately authorized observation. Never search for a replacement.
function plain(file) {
  const stat = lstatSync(file, { bigint: true })
  check(stat.isDirectory() || stat.isFile())
  check(realpathSync(file) === file && realpathSync.native(file) === file)
  return stat
}
function read(name, expected) {
  const file = join(desktop, name)
  const stat = plain(file)
  check(stat.isFile() && stat.nlink === 1n && stat.ino > 0n && stat.size <= 4n * 1024n * 1024n)
  const bytes = readFileSync(file)
  check(BigInt(bytes.length) === stat.size && createHash('sha256').update(bytes).digest('hex') === expected)
  return bytes
}

// Cover the entire two-package installation, including the source declarations.
// Check exact spelling and reject extra entries without traversing unknown paths.
function checkPackage(name, members) {
  const base = 'node_modules/' + name + '/'
  const directories = new Map()
  for (const path of Object.keys(members)) {
    let dir = base
    for (const part of path.split('/')) {
      if (!directories.has(dir)) directories.set(dir, new Set())
      directories.get(dir).add(part)
      dir += part + '/'
    }
  }
  for (const [dir, names] of directories) {
    const file = join(desktop, dir.slice(0, -1))
    check(plain(file).isDirectory())
    const entries = readdirSync(file)
    check(entries.length === names.size && entries.every(entry => names.has(entry)))
  }
  for (const [path, digest] of Object.entries(members)) read(base + path, digest)
}

// files is the authenticated build.files from origin. Generated dependencies
// are outside that map. The independently pinned table controls their identity.
module.exports = function verifyAppearanceBinding(files) {
  check(process.platform === 'win32' && process.arch === 'x64' && /^[A-Za-z]:\\[^\\]/.test(desktop))
  check(files && typeof files === 'object' && !Array.isArray(files) && plain(desktop).isDirectory())
  for (const dir of [
    'tests',
    'tests/lab',
    'scripts',
    'node_modules',
    'node_modules/@koromix',
    'node_modules/playwright-core',
    'node_modules/playwright-core/lib'
  ])
    check(plain(join(desktop, dir)).isDirectory())
  const recorded = name => Object.getOwnPropertyDescriptor(files, 'desktop/' + name)?.value
  const verifier = 'tests/lab/appearance-binding.cjs'
  read(verifier, recorded(verifier))
  check(recorded(inputs) === reviewed)
  const { source, packages, playwright } = JSON.parse(read(inputs, reviewed))
  for (const [name, digest] of Object.entries(source)) {
    check(recorded(name) === digest)
    read(name, digest)
  }
  const binding = 'node_modules/' + platform + '/' + member
  check(!Object.hasOwn(files, 'desktop/' + binding) && packages[platform][member] === sha256)
  for (const [name, digest] of Object.entries(playwright))
    read('node_modules/playwright-core/' + name, digest)
  for (const [name, members] of Object.entries(packages)) checkPackage(name, members)
  return Object.freeze({ file: join(desktop, binding), sha256 })
}

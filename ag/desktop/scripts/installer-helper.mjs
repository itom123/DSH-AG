// Build the install helper and the packed payload. The helper carries the names
// and digests of this release and of every earlier one it can replace. It never
// trusts a list found in an installation.
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { availableParallelism } from 'node:os'
import { lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const compiler = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe'
const compilerSHA = '46809206887326d2d24db1eff1f3064de972c3451abe766b49111450a5e08e00'
export const engine = ['InstallCatalog.cs', 'InstallEngine.cs', 'InstallFile.cs', 'InstallPayload.cs']
const block = 32
// One entry per released setup. inventory = digest of its file table in
// AG_INSTALLER_HISTORY. recovery = digest of the uninstaller it installs. Each
// build writes the values for its own entry to installer.json.
// prettier-ignore
const personal = [
  {
    name: '071.json', version: '0.7.1', count: 24190,
    setup: '5afb6ebe5bb4525fa15ceb7802b619c60eab83d178e1017f35e8a23103f9c134',
    inventory: 'e4981ef4fe3a2bf1e5a8625cbbe169b37a26628aebd440e9320a43301fb6e84c',
    recovery: '7e4f1413b18ba3c9ff44e6210da380222ea194f0bce7fe9cd962b579b7c001a7'
  },
  {
    name: 'b019.nsh', version: '0.8.0', count: 24215,
    setup: '81606c72b229b5beff4270286e3e9929a9d213b5e387b9e9a01ca4c7681ca0cc',
    inventory: '504637733fc75f22da060e2855381c23eaa4285cc7dcca00b0df54299832d6de',
    recovery: 'efff241dc2dae943f052db48dd096e783999b8d28a73e38629efb31c72ff3728'
  },
  {
    name: 'b020.nsh', version: '0.8.0', count: 24215,
    setup: '63f4a0989ff121c0d9460c7786f2a099a5f84d7daeb2adffeb15f24467cbe3b7',
    inventory: 'b51eb11c7a39902ef4930c823e47fad9d2f21b9c98bcc1ca4f5f83dbccdd6424',
    recovery: 'cfe2d5ce83e16cf2f06efb888e2f155cdfc247725e6322cc9e9cd76026db79c2'
  },
  {
    name: 'b028.nsh', version: '0.8.0', count: 24215,
    setup: '60314988d364709c6c6ffe21958b00e97f3c1acf72339142a3aebfe09ed68bfc',
    inventory: '71ab1767f4082d83fad0a3a9ec5536a4acd01df64513f2562bba41ccae88354f',
    recovery: 'd095049525190c70d09ae34499fa64050a4a120991dd20663e1fce6ee700b4a9'
  },
  {
    name: 'b033.nsh', version: '0.8.0', count: 24215,
    setup: '0d08d4dcb77c16138765a1a1237caa064fbb190bf3af397864089cd5a9c7bf41',
    inventory: '336332a48259e05ca690dd9f1fb6426f08525dd1cf72430900c38473680d7e13',
    recovery: '4cf8be7267083545564e4f64c69d270dd6b8b18afede50f77e4af27622cf6b6f'
  },
  {
    name: 'b035.nsh', version: '0.8.0', count: 24218,
    setup: 'ede49caaa1ba77089af7f8b4eacea537b0a0cf8a6f8a8721a4e4e35ed951b183',
    inventory: '8b337e21e5848b3601da391b7ad99c249ef7bcf2cb0a68e9c56fe7ba4541be5e',
    recovery: 'e2bd81b2e94b72a4ea9115ad71d040e9bc9df5ba4c7f94271b1b71cc2bb55112'
  },
  {
    name: '082.nsh', version: '0.8.2', count: 24220,
    setup: 'f59142becd1d98123ac66601ee7a0d16bdb8e71acf460153c260c5c2a56779d1',
    inventory: 'ba2c1133c3a0f34a247fc7defe525b306ccc24a20cd93130b801674b925e3807',
    recovery: 'aa7c7a0f52e9ef2c1523b475e9d577b5052a28378dec4ad5d7ee5d139fc77b2e'
  },
  {
    name: '090.json', version: '0.9.0', count: 24207,
    setup: '37a5da15e133c904a17b8f165dbdb30308541668bb46be0e83a84ebf3052080b',
    inventory: 'bfbb36c5c398035f9364a41c515ac30da0d1e626575153e6862d1a5f9e534ae7',
    recovery: 'eaf567fd5ed85bcd3818d813d7fc51ed95e4ccb92b8aadad549f9623a3b003ee'
  }
]
// prettier-ignore
const managed = [{
  name: 'b021.nsh', version: '0.8.0', count: 24215,
  setup: '29437a4450160d14ee71f543cc8fe16a77b0daa31df214bc9fcbebaee7f70d2e',
  inventory: '8b64def1152d1c39dd3b6bf3cd460be500d8650b1d2a9a6e45690c7a9152721d',
  recovery: '50bd48f36f2cb6dfd3678b1e556a6c2db977a63898c0740a394fb526202c5b58'
},
  {
    name: 'b037.nsh', version: '0.8.0', count: 24218,
    setup: '565293e4de5b3c0d767f800d4b54b3bdbd4cea86a789c32a3b6c1542eb53a552',
    inventory: 'acb8c40ae62d5559c428ce643abe3cc6e88f62bdaf93864297d46698c5e48e9e',
    recovery: '7a9a092608e900dc8d816108eb77778a07062a31fe81c0cd0ae1586d63c232ae'
  },
  {
    name: '082-managed.nsh', version: '0.8.2', count: 24220,
    setup: '84bb86cfdc29aa82274aa9f26353b5f1188e94af2957c7374204009ec6ff71bd',
    inventory: 'a5faa094629e7499bde5032472aec867b4722d97b0a1002630cfa0aaeca91e8a',
    recovery: '6535900d51ab7daf734dd143731a09702b7a8fb25e7d2893dc69ac24d592626a'
  },
  {
    name: '090-managed.json', version: '0.9.0', count: 24207,
    setup: 'd4f89f153ab1d72fff84e440c7aef3118b6551751f23894fdf4d954eb2de4e84',
    inventory: 'a782a01fa97849b2e0002282d813233270ac00eed5ebc1b5856993ddae5824b0',
    recovery: '3d7e9a83d610507da6ffbbb4db2ed61e3b0c0fc711f6c93c56ac362bde028b7b'
  }
]

function read(path) {
  const info = lstatSync(path)
  if (!info.isFile() || info.nlink !== 1 || realpathSync(path) !== path)
    throw Error('Unexpected input ' + path)
  return readFileSync(path)
}

export const history = employee => (employee ? managed : personal)

export function readHistory(base, employee) {
  if (!base || !isAbsolute(base) || realpathSync(base) !== base)
    throw Error('Set AG_INSTALLER_HISTORY to the pinned release tables')
  return history(employee).map(record => {
    const data = read(join(base, record.name))
    if (sha(data) !== record.inventory) throw Error('Release table mismatch ' + record.name)
    const text = data.toString('utf8')
    let rows
    if (record.name.endsWith('.json')) rows = Object.entries(JSON.parse(text))
    else {
      const body = text
        .split('!macro AGVerify PREFIX FAILURE')[1]
        .split('!macroend')[0]
        .replaceAll('\r\n', '\n')
      rows = [
        ...body.matchAll(
          /^  StrCpy \$0 "\$INSTDIR\\([^"\n]+)"\n  StrCpy \$1 ([a-f0-9]{64})\n  Call \$\{PREFIX\}AGFile\n  IfErrors \$\{FAILURE\}$/gm
        )
      ].map(([, name, hash]) => [name, hash])
    }
    if (
      rows.length !== record.count ||
      new Set(rows.map(([name]) => name.toUpperCase())).size !== record.count
    )
      throw Error('Incomplete release table ' + record.name)
    return { ...record, files: new Map(rows) }
  })
}

const source = name =>
  isAbsolute(name) ? name : fileURLToPath(new URL('./windows/' + name, import.meta.url))

// Compile with the Windows .NET compiler, and only from unchanged sources.
export function compile(target, names, options) {
  const paths = names.map(source)
  const before = paths.map(path => sha(read(path)))
  if (sha(readFileSync(compiler)) !== compilerSHA) throw Error('Unexpected .NET compiler')
  const args = [
    '/nologo',
    '/noconfig',
    '/optimize+',
    '/warnaserror+',
    '/platform:x64',
    '/reference:System.dll',
    '/reference:System.Core.dll',
    ...options,
    '/out:' + target,
    ...paths
  ]
  execFileSync(compiler, args, { windowsHide: true, timeout: 60000 })
  if (paths.some((path, i) => sha(read(path)) !== before[i])) throw Error('Sources changed while compiling')
  return Object.fromEntries(names.map((name, i) => [name, before[i]]))
}

export function catalogue(employee, version, files, releases) {
  const lines = [employee ? 'employee' : 'personal']
  for (const entry of [{ version, files, recovery: 'current' }, ...releases]) {
    lines.push('@' + entry.version + '\t' + entry.recovery)
    for (const [name, digest] of entry.files) {
      if (/[\t\r\n]/.test(name) || !/^[a-f0-9]{64}$/.test(digest)) throw Error('Invalid inventory record')
      lines.push(digest + '\t' + name)
    }
  }
  return gzipSync(lines.join('\n') + '\n')
}

// work is a new, empty folder. The uninstaller carries a smaller helper that
// knows only its own release.
export function buildHelper(work, employee, version, files, base = process.env.AG_INSTALLER_HISTORY) {
  if (!/^\d+\.\d+\.\d+$/.test(version) || !files.size || !isAbsolute(work)) throw Error('Invalid setup build')
  const releases = readHistory(base, employee)
  const build = (name, entries) => {
    const list = join(work, name + '.gz')
    const exe = join(work, name + '.exe')
    writeFileSync(list, catalogue(employee, version, files, entries), { flag: 'wx' })
    const sources = compile(
      exe,
      [...engine, 'InstallShell.cs'],
      ['/target:winexe', '/resource:' + list + ',inventory']
    )
    return { exe, sources, sha256: sha(read(exe)) }
  }
  return { install: build('ag-install', releases), remove: build('ag-remove', []) }
}

export function packPayload(work, folder, files) {
  const tool = join(work, 'pack.exe')
  const list = join(work, 'names.txt')
  const payload = join(work, 'payload.bin')
  compile(tool, [...engine, 'PackPayload.cs'], ['/target:exe'])
  writeFileSync(list, [...files.keys()].join('\n'), { flag: 'wx' })
  const threads = Math.max(1, Math.min(8, availableParallelism() >> 1))
  execFileSync(tool, [folder, list, payload, String(threads), String(block)], {
    windowsHide: true,
    stdio: 'inherit'
  })
  return payload
}

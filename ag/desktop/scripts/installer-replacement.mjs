// Build the per-edition recovery catalogue from measured release inputs.
// Never trust an installed manifest or consume paths from the installed app.
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const compiler = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe'
const compilerSHA = '46809206887326d2d24db1eff1f3064de972c3451abe766b49111450a5e08e00'
const sources = ['InstallCatalog.cs', 'InstallExchange.cs', 'InstallFile.cs', 'InstallShell.cs']
// setup = original distributor image. recovery = hash of its installed
// uninstaller, reconstructed from that image and checked against its NSIS CRC.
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
  }
]

function read(path) {
  const info = lstatSync(path)
  if (!info.isFile() || info.nlink !== 1 || realpathSync(path) !== path)
    throw Error('Unexpected input ' + path)
  return readFileSync(path)
}

export function readHistory(base, employee) {
  if (!base || !isAbsolute(base) || realpathSync(base) !== base)
    throw Error('Set AG_INSTALLER_HISTORY to the pinned release tables')
  return (employee ? managed : personal).map(record => {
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

export function buildReplacement(
  stage,
  employee,
  version,
  files,
  folders,
  history = process.env.AG_INSTALLER_HISTORY
) {
  if (!/^\d+\.\d+\.\d+$/.test(version) || !files.size || !isAbsolute(stage) || realpathSync(stage) !== stage)
    throw Error('Invalid installer stage')
  const catalog = join(stage, 'ag-replace.gz')
  const exe = join(stage, 'ag-replace.exe')
  const receipt = join(stage, 'ag-replace.json')
  if ([catalog, exe, receipt].some(existsSync)) throw Error('Use a fresh replacement stage')
  const releases = readHistory(history, employee)
  const lines = [employee ? 'employee' : 'personal']
  for (const entry of [{ version, files, recovery: 'current' }, ...releases]) {
    lines.push('@' + entry.version + '\t' + entry.recovery)
    if (entry.files === files) for (const name of folders) lines.push('+' + name)
    for (const [name, digest] of entry.files) {
      if (/[\t\r\n]/.test(name) || !/^[a-f0-9]{64}$/.test(digest)) throw Error('Invalid inventory record')
      lines.push(digest + '\t' + name)
    }
  }
  const source = names => Object.fromEntries(names.map(name => [name, sha(read(name))]))
  const paths = sources.map(name => fileURLToPath(new URL('./windows/' + name, import.meta.url)))
  const inputs = source(paths)
  if (sha(readFileSync(compiler)) !== compilerSHA) throw Error('Unexpected .NET compiler')
  const compressed = gzipSync(lines.join('\n') + '\n', { level: 1 })
  writeFileSync(catalog, compressed, { flag: 'wx' })
  const args = [
    '/nologo',
    '/noconfig',
    '/optimize+',
    '/warnaserror+',
    '/platform:x64',
    '/target:winexe',
    '/reference:System.dll',
    '/reference:System.Core.dll',
    '/resource:' + catalog + ',inventory',
    '/out:' + exe,
    ...paths
  ]
  execFileSync(compiler, args, { cwd: stage, windowsHide: true, timeout: 60000 })
  if (
    JSON.stringify(inputs) !== JSON.stringify(source(paths)) ||
    sha(read(catalog)) !== sha(compressed) ||
    sha(readFileSync(compiler)) !== compilerSHA
  )
    throw Error('Replacement inputs changed during compilation')
  const digest = sha(read(exe))
  writeFileSync(
    receipt,
    JSON.stringify(
      {
        compiler,
        compilerSHA,
        args,
        source: inputs,
        employee,
        version,
        count: files.size,
        history: releases.map(({ files: oldFiles, ...record }) => record),
        catalog: sha(compressed),
        exe: digest
      },
      null,
      2
    ),
    { flag: 'wx' }
  )
  return ['/DAGREPLACE=' + exe, '/DAGREPLACE_SHA=' + digest, '/DAGFOLDERCOUNT=' + folders.length]
}

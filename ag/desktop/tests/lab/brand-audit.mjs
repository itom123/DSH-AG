// Produce a line/column receipt from first-party source. No log or source
// text is copied, only the matching spelling, location and classification.
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
const repo = resolve(import.meta.dirname, '../../..')
const git = (...args) =>
  execFileSync('git', args, { cwd: repo, windowsHide: true, encoding: 'utf8', maxBuffer: 1024 * 1024 * 8 })
const legacy =
  /AG(?:[ _.-]*|%20|&nbsp;)Desktop|AG_?(?:&gt;|>)[ \t/._-]+Desktop|(?:&gt;|>)(?:<\/(?:strong|span|i|b|em)>)*\s+Desktop(?=<)|>Desktop<\/span>/gi
const paths = new Set(git('grep', '-IlziE', 'desktop', '--', '.').split('\0').filter(Boolean))
for (const p of git('ls-files', '-z', '--others', '--exclude-standard', '--', 'desktop').split('\0')) {
  if (p && /\.(?:tsx?|jsx?|mjs|cjs|vue|css|json|md|html|nsi|ps1|cs|py)$/.test(p)) paths.add(p)
}
function reason(file, line, match) {
  if (file.endsWith('/branding.test.ts'))
    return 'Assertions guarding existing profile, filenames and identifiers'
  if (file.endsWith('/brand-audit.mjs')) return 'Legacy spelling detection for this audit'
  if (/(?:refresh|installation) v1/.test(line)) return 'Signed payload domain shared with existing clients'
  if (match === 'ag-desktop') return /client_id/.test(line) ? 'OAuth client identifier' : 'Package identifier'
  if (match === 'ag.desktop')
    return file.startsWith('backend/') ? 'Server context key' : 'Bundle identifier or AppUserModelID'
  if (file.endsWith('/desktop/registry.go')) return 'Exclude historical issued keys from reassignment'
  if (file.endsWith('/desktop/wallet_test.go') || file.endsWith('/lab/devices.mjs'))
    return 'Older device key fixture or custom label preservation check'
  if (file.endsWith('/service/api_key.go')) return 'Recognise stored names and present the current brand'
  if (file.endsWith('/908_fork_desktop_devices.sql')) return 'Immutable backfill of previously issued keys'
  if (!file.startsWith('desktop/')) return 'UNCLASSIFIED'
  if (match === 'AG-Desktop') return 'Versioned archive, historical evidence link or QA directory'
  if (match === 'AGDesktop')
    return file.endsWith('.nsi') ? 'Existing uninstall registry key' : 'Isolated launcher mutex'
  if (/\.exe|\.app|\.lnk|AG%20Desktop|Helper \(|[\\/]MacOS[\\/]/.test(line))
    return 'Executable, bundle, shortcut or helper filename'
  if (/\.ProcessName|Get-Process/.test(line)) return 'Process name for test confinement'
  if (/productName|profileName|basenameApp|screen === 'branding'/.test(line))
    return 'Stable Electron profile or identity verification'
  if (/AG Desktop 0\.3\.0/.test(line)) return 'Dated verification of the 0.3.0 build'
  if (/Windows|[\\/]Programs[\\/]|tempfile|[\\/]resources[\\/]|[\\/]runtime\b/.test(line))
    return 'Install, package, test or temporary directory'
  return 'UNCLASSIFIED'
}
const matches = []
for (const file of [...paths].sort()) {
  const lines = readFileSync(join(repo, file), 'utf8').split(/\r?\n/)
  for (const [index, line] of lines.entries()) {
    for (const m of line.matchAll(legacy)) {
      matches.push({
        file,
        line: index + 1,
        column: m.index + 1,
        match: m[0],
        reason: reason(file, line, m[0])
      })
    }
  }
}
const unresolved = matches.filter(m => m.reason === 'UNCLASSIFIED')
const out = join(repo, 'desktop/.tmp-native')
mkdirSync(out, { recursive: true })
writeFileSync(
  join(out, 'brand-audit.json'),
  JSON.stringify(
    {
      scope:
        'Tracked Git text plus untracked desktop source. Excludes binaries, dependencies, build output, ignored files, installed profiles and other repositories.',
      search: legacy.toString(),
      matches
    },
    null,
    2
  ) + '\n'
)
console.log({
  matches: matches.length,
  desktop: matches.filter(m => m.file.startsWith('desktop/')).length,
  unresolved: unresolved.length
})
if (unresolved.length) {
  console.log(unresolved.map(m => m.file + '#' + m.line).join(' '))
  process.exitCode = 1
}

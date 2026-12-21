// Generate the extraction and removal programs from the *same* closed set.
// Keep this pure so the metadata fixture and tests need no build environment.
export const diagnostic = String.raw`resources\runtime\node_modules\@deepseek-ai\dsh-cua-windows\native\bin\win-x64\dsh-cua-windows.log`
export const required = Object.freeze([
  'AG Desktop.exe',
  'resources\\app.asar',
  'resources\\runtime\\engine-version',
  diagnostic.slice(0, -4) + '.exe'
])
const employeeFiles = Object.freeze(['AG Desktop Managed.exe', ...required.slice(1)])

// JS string length and Unicode NSIS StrLen count UTF-16 code units.
export function installFolderLimit(deepestFile, deepestFolder) {
  return Math.min(66, 259 - 1 - deepestFile, 247 - 1 - deepestFolder)
}

// Work is reported in whole files. Give each long operation an honest start
// and end without emitting one GUI call per item in a large dependency tree.
const mib = 1024 * 1024
function checkpoints(sizes, lines) {
  const interval = Math.ceil(sizes.size / 384)
  const large = new Map(
    [...sizes]
      .filter(([, bytes]) => bytes >= 8 * mib)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 32)
  )
  return (order, verify) => {
    const names = [...order]
    return done => {
      const next = large.get(names[done])
      if (done > 1 && done !== names.length && done % interval && !next && !large.has(names[done - 1])) return
      // AGVerify also expands into the removal program. No presentation
      // instructions or callbacks may be emitted into that expansion.
      if (verify) lines.push('  !if "${PREFIX}" == ""')
      lines.push('  !insertmacro AGCheckpoint ' + done + ' ' + (next ? Math.round(next / mib) : 0))
      if (verify) lines.push('  !endif')
    }
  }
}

export function installerPlan(entries, employee = false, { progress = true } = {}) {
  const expected = employee ? employeeFiles : required
  const foreign = employee ? required : employeeFiles
  const names = new Set(['UNINSTALL.EXE', foreign[0].toUpperCase(), 'AG DESKTOP REVIEW.EXE'])
  const folders = new Map([['', []]])
  const subfolders = new Map([['', []]])
  const files = new Map()
  const sizes = new Map()
  let deepestFile = 'Uninstall.exe'.length
  let deepestFolder = 0
  for (const { name, sha256, bytes } of entries) {
    const parts = name.split('\\')
    const leaf = parts.pop()
    const parent = parts.join('\\')
    if (
      !leaf ||
      name.startsWith('\\') ||
      !folders.has(parent) ||
      names.has(name.toUpperCase()) ||
      /[<>:"/|?*$\x00-\x1f]|[. ]$/u.test(leaf) ||
      /^(?:aux|con|prn|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(leaf) ||
      /\.(?:log|pdb|part|dmp)$/i.test(leaf) ||
      /^(?:\.env(?:\..*)?|\.npmrc)$/i.test(leaf)
    )
      throw Error('Invalid or unmanaged package path: ' + name)
    names.add(name.toUpperCase())
    if (sha256 === null) {
      deepestFolder = Math.max(deepestFolder, name.length)
      folders.set(name, [])
      subfolders.get(parent).push(name)
      subfolders.set(name, [])
    } else {
      if (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) throw Error('Missing file digest')
      deepestFile = Math.max(deepestFile, name.length)
      folders.get(parent).push(name)
      files.set(name, sha256)
      sizes.set(name, Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : 0)
    }
  }
  if (!files.size) throw Error('Empty payload')
  const maxFolder = installFolderLimit(deepestFile, deepestFolder)
  if (maxFolder < 4) throw Error('Package paths cannot fit on a local drive')

  const lines = [
    '!if "${AGEDITION}.exe" != "' + expected[0] + '"',
    '!error "Installer edition differs from the measured inventory"',
    '!endif',
    '!if ${AGMAXINSTDIR} != ' + maxFolder,
    '!error "Install path budget differs from the measured inventory"',
    '!endif'
  ]
  if (files.has(required[3])) lines.push('!define AGLOG "' + diagnostic + '"')
  const measure = checkpoints(sizes, lines)
  if (progress) lines.push('!define AG_FILE_TOTAL ' + files.size)
  // Reservation, reverse pruning and the final walk must use the same
  // depth-first order, even if input siblings precede their descendants.
  function* walk(folder) {
    yield folder
    for (const child of subfolders.get(folder)) yield* walk(child)
  }
  const order = [...walk('')]
  lines.push('!macro AGDirectories PREFIX FAILURE')
  for (const name of order) {
    if (!name) continue
    lines.push('  StrCpy $0 "$INSTDIR\\' + name + '"', '  Call ${PREFIX}AGFolder', '  IfErrors ${FAILURE}')
  }
  lines.push('!macroend', '!macro AGExtract')
  // Extraction is grouped by destination, verification follows input order.
  const copy = progress && measure([...folders.values()].flat(), false)
  let copied = 0
  if (copy) copy(0)
  for (const [folder, children] of folders) {
    if (!children.length) continue
    lines.push('  SetOutPath "$INSTDIR' + (folder ? '\\' + folder : '') + '"', '  IfErrors writeFailed')
    for (const name of children) {
      lines.push('  File "' + name + '"', '  IfErrors writeFailed')
      if (copy) copy(++copied)
    }
  }
  lines.push('!macroend', '!macro AGVerify PREFIX FAILURE')
  const checkFiles = progress && measure(files.keys(), true)
  let verified = 0
  if (checkFiles) checkFiles(0)
  for (const [name, digest] of files) {
    lines.push(
      '  StrCpy $0 "$INSTDIR\\' + name + '"',
      '  StrCpy $1 ' + digest,
      '  Call ${PREFIX}AGFile',
      '  IfErrors ${FAILURE}'
    )
    if (checkFiles) checkFiles(++verified)
  }
  lines.push('!macroend', '!macro AGPrune')
  for (const name of order.toReversed()) {
    if (name) lines.push('  StrCpy $0 "$INSTDIR\\' + name + '"', '  Call un.AGPruneFolder')
  }
  // Compile this walk once. Run it after close, then again after pruning.
  // A confirmed missing directory proves the whole subtree absent. Never
  // follow a new object at that name, even for an attribute read below it.
  lines.push('!macroend', '!macro AGReadback')
  const check = name => lines.push('  StrCpy $0 "$INSTDIR\\' + name + '"', '  Call un.AGCheckGone')
  let index = 0
  function readback(folder) {
    const end = 'agEndFolder' + index++
    lines.push(
      '  StrCpy $0 "$INSTDIR' + (folder ? '\\' + folder : '') + '"',
      '  Call un.AGCheckParent',
      '  IfErrors ' + end
    )
    for (const name of folders.get(folder)) check(name)
    if (!folder) check('Uninstall.exe')
    if (folders.get(folder).includes(required[3])) check(diagnostic)
    for (const child of subfolders.get(folder)) readback(child)
    lines.push('  ' + end + ':')
  }
  readback('')
  lines.push('!macroend')
  return {
    files,
    folders: order.slice(1),
    required: expected,
    maxFolder,
    include: '\ufeff' + lines.join('\r\n') + '\r\n'
  }
}

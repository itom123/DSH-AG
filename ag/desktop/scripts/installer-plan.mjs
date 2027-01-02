// Check every name that goes into the setup and find the longest folder it can
// be installed to. Pure, so that tests need no build environment.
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

export function installerPlan(entries, employee = false) {
  const expected = employee ? employeeFiles : required
  const foreign = employee ? required : employeeFiles
  const names = new Set(['UNINSTALL.EXE', foreign[0].toUpperCase(), 'AG DESKTOP REVIEW.EXE'])
  const folders = new Set([''])
  const files = new Map()
  let deepestFile = 'Uninstall.exe'.length
  let deepestFolder = 0
  for (const { name, sha256 } of entries) {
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
      folders.add(name)
    } else {
      if (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) throw Error('Missing file digest')
      deepestFile = Math.max(deepestFile, name.length)
      files.set(name, sha256)
    }
  }
  if (!files.size) throw Error('Empty payload')
  const maxFolder = installFolderLimit(deepestFile, deepestFolder)
  if (maxFolder < 4) throw Error('Package paths cannot fit on a local drive')
  return { files, required: expected, maxFolder }
}

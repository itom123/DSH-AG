import { Data, NtExecutable, NtExecutableResource, Resource } from 'resedit'
import { desktopIdentity } from '../src/branding.ts'

// The same resource writer serves the production package and the offline
// metadata check. File and profile names must remain usable on Windows.
export function windowsBinary(template, ico, version, asarHash, review = false, employee = false) {
  const { internal: name, display } = desktopIdentity(review, employee)
  const binary = NtExecutable.from(template, { ignoreCert: true })
  const info = NtExecutableResource.from(binary)
  const icons = Data.IconFile.from(ico).icons.map(x => x.data)
  for (const group of Resource.IconGroupEntry.fromEntries(info.entries)) {
    Resource.IconGroupEntry.replaceIconsForResource(info.entries, group.id, group.lang, icons)
  }
  for (const metadata of Resource.VersionInfo.fromEntries(info.entries)) {
    for (const locale of metadata.getAvailableLanguages()) {
      metadata.setFileVersion(version, locale.lang)
      metadata.setProductVersion(version, locale.lang)
      metadata.setStringValues(locale, {
        CompanyName: 'AG',
        ProductName: display,
        InternalName: name,
        FileDescription: display,
        OriginalFilename: name + '.exe',
        LegalCopyright: 'AG · Electron and third party notices included'
      })
    }
    metadata.outputToResourceEntries(info.entries)
  }
  // https://www.electronjs.org/docs/latest/tutorial/asar-integrity
  const integrity = Buffer.from(
    JSON.stringify([{ file: 'resources\\app.asar', alg: 'sha256', value: asarHash }])
  )
  info.replaceResourceEntry({
    type: 'INTEGRITY',
    id: 'ELECTRONASAR',
    lang: 1033,
    codepage: 0,
    bin: integrity.buffer.slice(integrity.byteOffset, integrity.byteOffset + integrity.length)
  })
  info.outputResource(binary)
  return Buffer.from(binary.generate())
}

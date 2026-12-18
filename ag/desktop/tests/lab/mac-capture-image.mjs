// A deliberately narrow reader for test-mac's JSON -> plutil xml1 output.
// No general XML, DTD resolution, key escapes or coercion of plist scalars.
import { createHash } from 'node:crypto'
import { checkMacBackground } from '../../scripts/screen-preflight.mjs'
import { checkMacPlist } from './screen-launch.mjs'

function requireImage(ok) {
  if (!ok) throw Error('HOLD: invalid AG Capture image or dictionary')
}

const declaration = '<?xml version="1.0" encoding="UTF-8"?>'
const doctype =
  '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">'
const identity = [
  'LSUIElement',
  'LSBackgroundOnly',
  'NSQuitAlwaysKeepsWindows',
  'CFBundleName',
  'CFBundleDisplayName',
  'CFBundleIdentifier',
  'CFBundleExecutable',
  'CFBundlePackageType'
]

export function checkCapturePlist(bytes) {
  requireImage(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= 1024 * 1024)
  const xml = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  requireImage(!/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/u.test(xml))
  let at = 0,
    count = 0
  function whitespace() {
    while (at < xml.length && /[ \r\n\t]/.test(xml[at])) at++
  }
  function take(token) {
    whitespace()
    if (!xml.startsWith(token, at)) return false
    at += token.length
    return true
  }
  function text(end) {
    const stop = xml.indexOf('<', at)
    requireImage(stop >= at && xml.startsWith(end, stop))
    const value = xml.slice(at, stop)
    at = stop + end.length
    return value
  }
  function value(depth) {
    requireImage(depth <= 32 && ++count <= 16384)
    if (take('<dict/>')) return Object.create(null)
    if (take('<dict>')) {
      const dict = Object.create(null)
      while (!take('</dict>')) {
        requireImage(take('<key>'))
        const key = text('</key>')
        requireImage(/^[a-zA-Z0-9_.-]{1,256}$/.test(key) && !Object.hasOwn(dict, key))
        requireImage(!/^NS(?:Camera|Microphone|AudioCapture|Bluetooth).*UsageDescription/i.test(key))
        // No nested lookalikes or platform-qualified overrides of protected keys.
        const base = key.split('-')[0].toLowerCase()
        const reserved = identity.find(name => name.toLowerCase() === base)
        if (reserved) requireImage(depth === 0 && reserved === key)
        dict[key] = value(depth + 1)
      }
      return dict
    }
    if (take('<array/>')) return []
    if (take('<array>')) {
      while (!take('</array>')) value(depth + 1)
      return []
    }
    if (take('<true/>')) return true
    if (take('<false/>')) return false
    if (take('<string/>')) return ''
    if (take('<string>')) {
      const s = text('</string>')
      requireImage(!/]]>|&(?!(?:amp|lt|gt|quot|apos);)/.test(s))
      return s
    }
    if (take('<integer>')) {
      requireImage(/^-?\d+$/.test(text('</integer>')))
      return null
    }
    requireImage(take('<real>'))
    const real = text('</real>')
    requireImage(/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(real) && Number.isFinite(Number(real)))
    return null
  }
  if (xml.startsWith(declaration)) take(declaration)
  take(doctype)
  requireImage(take('<plist version="1.0">'))
  const info = value(0)
  requireImage(take('</plist>'))
  whitespace()
  requireImage(at === xml.length)
  requireImage(info?.CFBundleExecutable === 'Electron' && info.CFBundlePackageType === 'APPL')
  checkMacBackground(info)
  checkMacPlist(xml) // Also require compatibility with the existing lexical guard.
}

// Structural cross-check only. A trusted witness must independently observe
// successful codesign --verify --strict on the whole prepared bundle.
export function checkCaptureImage(image, plist) {
  checkCapturePlist(plist)
  requireImage(Buffer.isBuffer(image) && image.length >= 48 && image.length <= 64 * 1024 * 1024)
  const word = offset => image.readUInt32LE(offset)
  requireImage(word(0) === 0xfeedfacf && word(4) === 0x0100000c && word(12) === 2)
  const end = 32 + word(20)
  requireImage(end <= image.length && word(16) <= 4096)
  let at = 32,
    signature
  for (let i = 0; i < word(16); i++) {
    requireImage(at + 8 <= end)
    const length = word(at + 4)
    requireImage(length >= 8 && length % 8 === 0 && at + length <= end)
    if (word(at) === 0x1d) {
      // LC_CODE_SIGNATURE
      requireImage(!signature && length === 16)
      const start = word(at + 8),
        size = word(at + 12)
      requireImage(start >= end && start + size === image.length)
      signature = image.subarray(start)
    }
    at += length
  }
  requireImage(at === end && signature?.length >= 12 && signature.readUInt32BE() === 0xfade0cc0)
  const size = signature.readUInt32BE(4),
    slots = signature.readUInt32BE(8)
  requireImage(size <= signature.length && slots <= 64 && 12 + slots * 8 <= size)
  let directory
  const ranges = new Map()
  for (let i = 0; i < slots; i++) {
    const type = signature.readUInt32BE(12 + i * 8)
    const offset = signature.readUInt32BE(16 + i * 8)
    requireImage(offset >= 12 + slots * 8 && offset + 8 <= size)
    const length = signature.readUInt32BE(offset + 4)
    requireImage(length >= 8 && offset + length <= size)
    requireImage(!ranges.has(type))
    for (const [start, end] of ranges.values()) requireImage(offset + length <= start || offset >= end)
    ranges.set(type, [offset, offset + length])
    if (type === 0) {
      directory = signature.subarray(offset, offset + length)
    }
    if (type === 0x10000) requireImage(length === 8 && signature.readUInt32BE(offset) === 0xfade0b01)
  }
  // Primary ad hoc SHA-256 CodeDirectory. Special slot -1 covers the raw Info.plist.
  requireImage(directory?.length >= 44 && directory.readUInt32BE() === 0xfade0c02)
  requireImage(directory.readUInt32BE(12) & 2 && directory[36] === 32 && directory[37] === 2)
  const hashes = directory.readUInt32BE(16),
    id = directory.readUInt32BE(20)
  const special = directory.readUInt32BE(24)
  const expected = Buffer.from('org.getag.qa.isolated\0')
  requireImage(
    special >= 1 && hashes <= directory.length && id >= 44 && id + expected.length <= hashes - special * 32
  )
  requireImage(directory.subarray(id, id + expected.length).equals(expected))
  requireImage(directory.subarray(hashes - 32, hashes).equals(createHash('sha256').update(plist).digest()))
}

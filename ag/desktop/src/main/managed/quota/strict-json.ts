// Strict JSON reader for Managed Harness v1 device responses.
//
// JSON.parse silently keeps the last of two duplicate keys, so a body such as
// {"used":1,"used":2} is ambiguous. This scanner checks the RFC 8259 grammar,
// rejects duplicate keys (compared after unescaping), oversize text and deep
// nesting, and only then lets JSON.parse build the value. Pure, no I/O.

export type JsonFailure = 'json_invalid' | 'json_too_large' | 'json_duplicate_key' | 'json_too_deep'
export type JsonRead = Readonly<{ ok: true; value: unknown }> | Readonly<{ ok: false; reason: JsonFailure }>

const NUMBER = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y
const HEX4 = /^[0-9a-fA-F]{4}$/

export function readStrictJson(text: string, maxChars: number, maxDepth = 16): JsonRead {
  if (typeof text !== 'string') return { ok: false, reason: 'json_invalid' }
  if (text.length > maxChars) return { ok: false, reason: 'json_too_large' }
  const end = text.length
  let at = 0
  let failure: JsonFailure = 'json_invalid'

  const space = () => {
    while (at < end) {
      const c = text.charCodeAt(at)
      if (c !== 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d) return
      at++
    }
  }
  const string = (): boolean => {
    at++ // opening quote
    while (at < end) {
      const c = text.charCodeAt(at)
      if (c === 0x22) {
        at++
        return true
      }
      if (c < 0x20) return false
      if (c !== 0x5c) {
        at++
        continue
      }
      const e = text.charCodeAt(at + 1)
      if (e === 0x75) {
        if (!HEX4.test(text.slice(at + 2, at + 6))) return false
        at += 6
      } else if ([0x22, 0x5c, 0x2f, 0x62, 0x66, 0x6e, 0x72, 0x74].includes(e)) at += 2
      else return false
    }
    return false
  }
  const literal = (word: string) => {
    if (!text.startsWith(word, at)) return false
    at += word.length
    return true
  }
  const value = (depth: number): boolean => {
    space()
    const c = text[at]
    if (c === '{' || c === '[') {
      if (depth >= maxDepth) {
        failure = 'json_too_deep'
        return false
      }
      const close = c === '{' ? '}' : ']'
      const keys = c === '{' ? new Set<string>() : undefined
      at++
      space()
      if (text[at] === close) {
        at++
        return true
      }
      for (;;) {
        if (keys) {
          space()
          if (text[at] !== '"') return false
          const start = at
          if (!string()) return false
          const key = JSON.parse(text.slice(start, at)) as string
          if (keys.has(key)) {
            failure = 'json_duplicate_key'
            return false
          }
          keys.add(key)
          space()
          if (text[at] !== ':') return false
          at++
        }
        if (!value(depth + 1)) return false
        space()
        if (text[at] === ',') {
          at++
          continue
        }
        if (text[at] !== close) return false
        at++
        return true
      }
    }
    if (c === '"') return string()
    if (c === 't') return literal('true')
    if (c === 'f') return literal('false')
    if (c === 'n') return literal('null')
    NUMBER.lastIndex = at
    if (!NUMBER.test(text)) return false
    at = NUMBER.lastIndex
    return true
  }

  if (!value(0)) return { ok: false, reason: failure }
  space()
  if (at !== end) return { ok: false, reason: 'json_invalid' } // a second JSON value or trailing bytes
  try {
    return { ok: true, value: JSON.parse(text) as unknown }
  } catch {
    return { ok: false, reason: 'json_invalid' }
  }
}

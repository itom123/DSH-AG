// Match small pieces of reviewed JavaScript in a built bundle as tokens, ignoring
// layout, comments and quote style. The bundle is only read, never run.
const reEscape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// Brace matching that understands strings, template literals and comments (enough for plain JS adapters).
export function matchBrace(src, open) {
  const close = { '{': '}', '[': ']', '(': ')' }[src[open]]
  const stack = []
  const skipString = (i, q) => {
    for (i++; i < src.length; i++) {
      if (src[i] === '\\') i++
      else if (src[i] === q) return i
    }
    return src.length
  }
  const skipTemplate = i => {
    for (i++; i < src.length; i++) {
      if (src[i] === '\\') i++
      else if (src[i] === '`') return i
      else if (src[i] === '$' && src[i + 1] === '{') {
        let depth = 1
        i += 2
        for (; i < src.length && depth; i++) {
          if (src[i] === '{') depth++
          else if (src[i] === '}') depth--
          else if (src[i] === "'" || src[i] === '"') i = skipString(i, src[i])
          else if (src[i] === '`') i = skipTemplate(i)
        }
        i--
      }
    }
    return src.length
  }
  let depth = 0
  for (let i = open; i < src.length; i++) {
    const c = src[i]
    if (c === "'" || c === '"') i = skipString(i, c)
    else if (c === '`') i = skipTemplate(i)
    else if (c === '/' && src[i + 1] === '/') i = src.indexOf('\n', i) < 0 ? src.length : src.indexOf('\n', i)
    else if (c === '/' && src[i + 1] === '*')
      i = src.indexOf('*/', i + 2) < 0 ? src.length : src.indexOf('*/', i + 2) + 1
    else if (c === '{' || c === '[' || c === '(') {
      stack.push(c)
      depth++
    } else if (c === '}' || c === ']' || c === ')') {
      depth--
      stack.pop()
      if (depth === 0) return c === close ? i : -1
    }
  }
  return -1
}
/** Span of `function name(...) {...}` in source: {start, end (exclusive), params}, or null. */
export function functionSpan(source, name) {
  const re = new RegExp('(?:^|\\n)\\s*(?:export\\s+)?(?:async\\s+)?function\\s+' + reEscape(name) + '\\s*\\(')
  const m = re.exec(source)
  if (!m) return null
  const paren = source.indexOf('(', m.index + m[0].length - 1)
  const endParen = matchBrace(source, paren)
  if (endParen < 0) return null
  const brace = source.indexOf('{', endParen)
  if (brace < 0) return null
  const end = matchBrace(source, brace)
  return end < 0 ? null : { start: brace, end: end + 1, params: source.slice(paren + 1, endParen) }
}
export function functionBody(source, name) {
  const s = functionSpan(source, name)
  return s ? source.slice(s.start, s.end) : null
}
/** Blank out comments and the contents of string and template literals, keeping every offset (quotes stay). */
export function maskCode(src) {
  const out = src.split('')
  const blank = (a, b) => {
    for (let k = a; k < b; k++) if (out[k] !== '\n') out[k] = ' '
  }
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (c === '/' && src[i + 1] === '/') {
      const e = src.indexOf('\n', i)
      const end = e < 0 ? src.length : e
      blank(i, end)
      i = end
    } else if (c === '/' && src[i + 1] === '*') {
      const e = src.indexOf('*/', i + 2)
      const end = e < 0 ? src.length : e + 2
      blank(i, end)
      i = end - 1
    } else if (c === "'" || c === '"' || c === '`') {
      let j = i + 1
      for (; j < src.length; j++) {
        if (src[j] === '\\') j++
        else if (src[j] === c) break
        else if (c !== '`' && src[j] === '\n') break
      }
      blank(i + 1, Math.min(j, src.length))
      i = j
    }
  }
  return out.join('')
}
/** The value of a plain string literal (no escapes, no interpolation), or null. */
function stringLiteral(src) {
  const t = (src ?? '').trim()
  const q = t[0]
  if ((q !== "'" && q !== '"' && q !== '`') || t.length < 3 || !t.endsWith(q)) return null
  const s = t.slice(1, -1)
  return s.includes(q) || s.includes('${') || /[\\\n]/.test(s) ? null : s
}
// Match small reviewed JS fragments as tokens, ignoring layout, comments and choice of quotes.
// A literal containing code stays one token. Never evaluate adapters or shipped dependencies.
function eventTokens(text) {
  const tokens = []
  for (const m of maskCode(text).matchAll(/(['"`])\s*\1|[\w$]+|\S/g)) {
    tokens.push(m[1] ? JSON.stringify(stringLiteral(text.slice(m.index, m.index + m[0].length))) : m[0])
  }
  return tokens
}
function hasEventSite(tokens, site) {
  const wanted = eventTokens(site)
  return tokens.some(
    (token, i) =>
      token === wanted[0] && tokens[i - 1] !== '.' && wanted.every((part, j) => tokens[i + j] === part)
  )
}
export function missingCodeSites(text, sites) {
  const tokens = eventTokens(text)
  return sites.filter(site => !hasEventSite(tokens, site))
}

// Some Messages adapters omit an initial <think> but retain the closing
// delimiter. A prefix is not safe to publish until the response is complete.
const marker = /<(\/?)(?:think(?:ing)?|reasoning)\s*>/gi

export function answerText(value: string) {
  let result = '',
    cursor = 0,
    depth = 0
  for (const tag of value.matchAll(marker)) {
    if (tag[1]) {
      if (depth === 0) result = ''
      else depth--
    } else if (depth++ === 0) result += value.slice(cursor, tag.index)
    cursor = tag.index + tag[0].length
  }
  if (!cursor) return value
  if (!depth) result += value.slice(cursor)
  return result.trimStart()
}

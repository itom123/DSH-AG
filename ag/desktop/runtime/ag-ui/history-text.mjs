// Pure decoding: accept human/assistant text only. No attachments, tool
// exchanges, approvals, scripts, lookups or hidden model reasoning.
const limit = 240000
const secret =
  /\b(?:sk-(?:proj-|ant-)?[\w-]{15,}|gh[pours]_[\w]{20,}|github_pat_[\w]{22,}|AKIA[A-Z0-9]{16}|eyJ[\w-]{16,}\.[\w-]{8,}\.[\w-]{6,})\b|(?:\bBearer[ \t]+[A-Za-z0-9_.+=/-]{8,})|(?:\b(?:api[-_ ]?key|authorization|proxy[-_]?authorization|access[-_]?token|refresh[-_]?token|password|client[-_]?secret|secret[-_]?key)["']?[ \t]*[:=][ \t]*["']?)(?:(?:Bearer|Basic|Token)[ \t]+)?[^\s,"'<>]{3,}/gi
export function safeText(value) {
  if (typeof value !== 'string') return ''
  return value
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(
      /-----BEGIN (?:[A-Z ]*)PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z ]*)PRIVATE KEY-----|$)/g,
      '[redacted]'
    )
    .replace(secret, '[redacted]')
    .trim()
}
function plain(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter(
      block =>
        block && ['text', 'input_text', 'output_text'].includes(block.type) && typeof block.text === 'string'
    )
    .map(b => b.text)
    .join('\n')
}
function at(value) {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN
  return Number.isSafeInteger(n) && n > 0 && n < 1e14 ? n : undefined
}
const pairs = new Set(['user', 'assistant'])
function item(role, body, time) {
  if (!pairs.has(role)) return
  let text = plain(body).trim()
  if (!text) return
  if (role === 'user') {
    if (
      /^(?:# AGENTS\.md instructions|<(?:(?:system|developer|environment)[_-]|permissions|INSTRUCTIONS|turn_aborted|command-name|local-command|task-notification|user_instructions|collaboration_mode|session_context|subagent_notification|skills_instructions|t3_context)|\[T3 Code:)/i.test(
        text
      )
    )
      return
    text = text.replace(
      /<(t3_context|environment_context|system-reminder|subagent_notification)\b[^>]*>[\s\S]*?<\/\1>/gi,
      ''
    )
  }
  text = safeText(text)
  if (!text) return
  return { role, text, time: at(time) }
}
function json(s) {
  try {
    return JSON.parse(s)
  } catch {
    return null
  }
}
function message(source, obj) {
  if (!obj || typeof obj !== 'object') return
  if (source === 'codex' || source === 'codex-old') {
    const p = obj.payload
    if (!p || obj.type !== 'response_item' || p.type !== 'message' || p.phase === 'commentary') return
    return item(p.role, p.content, obj.timestamp)
  }
  if (source === 'claude') {
    if (obj.isMeta || obj.isCompactSummary || obj.isApiErrorMessage || obj.type !== obj.message?.role) return
    return item(obj.type, obj.message?.content, obj.timestamp)
  }
  if (source === 'dsh' || source === 'dsh-db') {
    const m = obj.data?.message ?? obj.data
    if (!m || obj.type !== m.role + '/message') return
    if (m.role === 'user' && m.source?.kind && m.source.kind !== 'user') return
    return item(m.role, m.content, obj.time)
  }
  if (source === 't3') {
    const p = obj.payload
    if (
      p &&
      (p.phase === 'commentary' ||
        p.isInternal ||
        p.kind === 'reasoning' ||
        p.type === 'reasoning' ||
        (p.role && obj.role !== p.role))
    )
      return
    const text = p ? (p.text ?? p.content ?? p.message?.text ?? p.message?.content) : obj.text
    return item(obj.role, text, obj.created_at)
  }
}
export function summarize(source, records) {
  const all = [],
    fallback = []
  let hidden = 0
  for (const obj of records) {
    const value = message(source, obj)
    if (value) {
      all.push(value)
      continue
    }
    if ((source === 'codex' || source === 'codex-old') && obj?.type === 'event_msg') {
      const p = obj.payload
      if (!p || p.phase === 'commentary' || !['user_message', 'agent_message'].includes(p.type)) continue
      const next = item(p.type === 'user_message' ? 'user' : 'assistant', p.message, obj.timestamp)
      if (next) fallback.push(next)
    }
  }
  const messages = all.some(m => m.role === 'user') ? all : fallback
  const selected = []
  let total = 0
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (!m) continue
    if (total + m.text.length > limit || selected.length >= 1000) {
      hidden = i + 1
      break
    }
    total += m.text.length
    selected.push(m)
  }
  selected.reverse()
  // A cut through a long conversation may leave an orphan answer.
  const start = selected.findIndex(m => m.role === 'user')
  if (start < 0) throw Error('empty')
  const items = selected.slice(start)
  return { items, omitted: hidden + start, redacted: items.some(x => x.text.includes('[redacted]')) }
}
export function decodeHistory(source, content) {
  function* rows() {
    for (const row of content.split(/\r?\n/)) {
      if (!row.trim()) continue
      const obj = json(row)
      if (obj) yield obj
    }
  }
  return summarize(source, rows())
}

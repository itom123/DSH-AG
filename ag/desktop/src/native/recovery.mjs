// The display reads the same durable event window as DSH. A failed attempt
// isn't an assistant message. Never reinsert it into history or a prompt.
export function interruptedText(entries) {
  for (let i = entries.length - 1; i >= 0; i--) {
    const { type, data } = entries[i].event
    if (type === 'turn/start' || type === 'assistant/message') break
    if (type === 'turn/end' && data.reason.kind === 'completed') break
    if (type === 'assistant/attempt') {
      return (data.stream ?? [])
        .filter(row => row.type === 'text-chunks')
        .flatMap(row => row.texts)
        .join('')
    }
  }
  return ''
}

export function bounded(operation, signal, ms = 15000) {
  // Bound this single RPC, never a running turn or a human response.
  const limit = AbortSignal.any([signal, AbortSignal.timeout(ms)].filter(Boolean))
  limit.throwIfAborted()
  return new Promise((resolve, reject) => {
    const stop = () => reject(limit.reason)
    limit.addEventListener('abort', stop, { once: true })
    Promise.resolve()
      .then(() => {
        limit.throwIfAborted()
        return operation(limit)
      })
      .then(resolve, reject)
      .finally(() => limit.removeEventListener('abort', stop))
  })
}

// Only these fields may cross into the local diagnostic ring. Never include
// text, tool arguments, paths, errors, original request keys or account IDs.
const options = {
  phase: ['plain', 'adjudicating', 'claimed', 'submitting', 'sending'],
  open: ['cold', 'loading', 'open', 'error'],
  pending: ['question', 'plan-review', 'approval', 'review', 'none'],
  channel: ['waterfall', 'rpc', 'none'],
  waiting: ['counting', 'focused', 'editing', 'waiting', 'continued'],
  connection: ['connected', 'connecting', 'disconnected'],
  event: [
    'assistant/live-chunk',
    'assistant/message',
    'assistant/attempt',
    'turn/start',
    'turn/end',
    'user/message',
    'tool/call',
    'tool/result',
    'approval/decided',
    'command/run',
    'command/done'
  ],
  state: ['idle', 'running', 'waiting', 'failed'],
  focus: ['answer', 'action', 'editor', 'elsewhere'],
  graph: ['active', 'done', 'failed', 'none']
}
const number = n => (Number.isSafeInteger(n) && n >= 0 ? n : undefined)
export function diagnostic(input) {
  const out = {}
  for (const [key, values] of Object.entries(options))
    if (values.includes(input?.[key])) out[key] = input[key]
  for (const key of [
    'session',
    'generation',
    'seq',
    'revision',
    'request',
    'command',
    'questions',
    'index',
    'lastEventMs'
  ])
    if (number(input?.[key]) !== undefined) out[key] = input[key]
  for (const key of ['running', 'locked', 'modal', 'inert', 'blocked', 'visible', 'hasDraft', 'answerable'])
    if (typeof input?.[key] === 'boolean') out[key] = input[key]
  if (Array.isArray(input?.submissions))
    out.submissions = input.submissions.slice(0, 8).filter(id => number(id) !== undefined)
  return out
}

export function references() {
  const keys = new Map()
  let next = 0
  return id => {
    if (!id) return undefined
    if (!keys.has(id)) {
      if (keys.size >= 64) keys.delete(keys.keys().next().value)
      keys.set(id, ++next)
    }
    return keys.get(id)
  }
}

export function diagnosticRing() {
  const records = []
  return {
    append(input) {
      const record =
        typeof input === 'string' && ['responsive', 'unresponsive', 'gone'].includes(input)
          ? { renderer: input }
          : diagnostic(input)
      if (!Object.keys(record).length) return
      if (records.length === 48) records.shift()
      records.push({ at: Date.now(), ...record })
    },
    read() {
      return JSON.stringify({ version: 1, captured: Date.now(), records })
    }
  }
}

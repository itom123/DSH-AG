// AG model routes use the official DSH retry seam with one extra rule: only
// a refusal that is provably before acceptance may run again. The AG bridge
// (src/main/native.ts) adds Retry-After to a gateway 429 rate limit, and only
// before any response stream exists. pi-ai then reports that status and delay
// on the failure. DSH's own executor (dsh-llm-retry) waits, records each
// attempt in the session and stops after two. Everything else stays terminal:
// a started stream, timeout, dropped connection, 5xx, empty reply or invalid
// tool call may already be billed. Only DSH decides when the native
// composer offers an explicit "Continue generating" request.
const MAX_DELAY_MS = 10000

// The local exchange can include a 15 s access renewal, a 15 s model
// read and a 15 s publication acknowledgement. This is a preparation
// deadline only. It never restarts or extends a run or a model stream.
export async function requestContext(exchange, message, signal, english, unavailable, employee = false) {
  signal?.throwIfAborted()
  const timer = new AbortController()
  // The signed employee path has a separate 15s device read, up to
  // 130s for metadata and a 15s publication. This bounds the wait for
  // an IPC reply only. None of those inner timers or grants is renewed.
  const deadline = setTimeout(() => timer.abort(), employee ? 180000 : 60000)
  const waiting = signal ? AbortSignal.any([signal, timer.signal]) : timer.signal
  const tooSlow = () =>
    Error(
      english
        ? 'Preparing this request timed out. Check the connection and try again.'
        : '请求准备超时。请检查连接后重试。'
    )
  try {
    const reply = await exchange(message, waiting)
    signal?.throwIfAborted()
    if (timer.signal.aborted || reply.error === 'timeout') throw tooSlow()
    if (reply.error === 'offline')
      throw Error(english ? 'Unable to reach AG to verify this request.' : '暂时无法连接 AG 核验本次请求。')
    if (reply.error === 'quota')
      throw Error(
        english
          ? 'The usage limit was reached. Check the available allowance.'
          : '用量已达限额，请检查可用额度。'
      )
    if (reply.error === 'access')
      throw Error(
        english ? 'This group is not available. Check account access.' : '当前分组不可用，请检查账号权限。'
      )
    if (reply.error === 'memory')
      throw Error(english ? 'Unable to load the saved session preferences.' : '无法读取已保存的会话偏好。')
    if (reply.error || (message.verifyOnly && reply.verified !== true)) throw unavailable()
    return reply
  } catch (error) {
    signal?.throwIfAborted()
    if (timer.signal.aborted) throw tooSlow()
    throw error
  } finally {
    clearTimeout(deadline)
  }
}

export function retryPolicy() {
  return {
    mode: 'normal',
    maxRetries: 2,
    retryableCodes: ['RATE_LIMIT'],
    backoff: { initialDelayMs: 1000, maxDelayMs: MAX_DELAY_MS, jitterRatio: 0.2 }
  }
}

export function refusedBeforeAcceptance(failure) {
  const wait = failure?.providerRetryAfterMs
  return (
    failure?.code === 'RATE_LIMIT' &&
    failure.status === 429 &&
    Number.isFinite(wait) &&
    wait > 0 &&
    wait <= MAX_DELAY_MS
  )
}

const AG = /^ag-[1-9]\d*$/

// Runs ahead of DSH's own listeners on `agent/request-finish`, which decides
// whether the loop sends a step's request again. On an AG route:
// - a finished reply is billed, so it is never sent again. DSH would resend one
//   cut at a lowered output cap. Its other listeners still see the attempt;
// - a rate limit may run again only when it was refused before acceptance, and
//   never in a graph step, where every retry would draw on the step's budget;
// - other failures, including a full context, keep DSH's native recovery.
// Employee requests are single attempts whatever happened.
export function retryGuard(budgeted, employee = false) {
  return async (payload, next) => {
    const { config, reason, agent, signal } = payload
    if (!employee && !AG.test(config?.provider)) return next()
    if (reason.kind !== 'error' && reason.kind !== 'aborted') {
      await next()
      return undefined
    }
    if (employee) return undefined
    const { failure } = reason
    if (failure.code !== 'RATE_LIMIT') return next()
    if (signal?.aborted || budgeted(agent?.session?.id) || !refusedBeforeAcceptance(failure)) return undefined
    return next()
  }
}

// pi-ai renders a refused OpenAI-compatible call as `<status>: <its error
// object as JSON>` (pi-ai utils/error-body.js). On an AG route an HTTP
// refusal always comes from the bridge (src/main/native.ts reject): a message
// the main process has already localized, never an upstream body. Text of
// that shape without the matching status arrived inside a reply stream, so
// plainRefusals does not take it as the bridge's.
const RENDERED = /^[45]\d\d: (\{[^]*\})$/
function parseRefusal(text) {
  const json = typeof text === 'string' ? RENDERED.exec(text)?.[1] : undefined
  if (json === undefined) return undefined
  let error
  try {
    error = JSON.parse(json)
  } catch {
    return undefined
  }
  if (
    error?.type !== 'gateway_error' ||
    typeof error.message !== 'string' ||
    Object.keys(error).some(key => key !== 'message' && key !== 'type' && key !== 'code')
  )
    return undefined
  const message = error.message.trim()
  if (!message || message.length > 500 || /[\0-\x1f\x7f]/.test(message)) return undefined
  return { message, code: error.code }
}

export function refusalText(text) {
  return parseRefusal(text)?.message
}

function bridgeRefusal({ message, status }) {
  return Number.isInteger(status) && typeof message === 'string' && message.startsWith(status + ': ')
    ? parseRefusal(message)
    : undefined
}

// After the bridge has answered 200, the gateway can still end the reply in
// band, quoting an upstream (handler/openai_gateway_handler.go and
// gateway_handler.go handleStreamingAwareError), and raw chat relays pass an
// upstream's own error frames on (service/openai_gateway_chat_completions_raw.go).
// pi-ai then reports that frame's message, OpenRouter-style metadata.raw, the
// error object as JSON, an unknown finish_reason or a socket diagnostic. An AG
// route shows one of these fixed texts instead, worded as src/shared.ts issues.
const STREAM = {
  partial: [
    '模型输出中断。请核对站内用量和已有的工具执行结果。',
    'Model output was interrupted. Check usage on AG and review any tool results.'
  ],
  timeout: [
    '暂时没有收到响应。请检查网络或稍后重试。',
    'No response yet. Check your network or try again later.'
  ],
  rate: ['请求过于频繁。请稍后再试。', 'Too many requests. Try again shortly.'],
  quota: [
    '余额或可用额度不足。请在 AG 检查余额和订阅。',
    'Insufficient balance or quota. Check your balance and subscription on AG.'
  ],
  limit: [
    '任务已达执行上限。缩短内容或拆分任务后再发送。',
    'Task limit reached. Shorten the input or split the task and try again.'
  ],
  cancelled: [
    '任务已停止。已产生的模型调用仍可能计费。',
    'Task stopped. Earlier model requests may still incur charges.'
  ]
}
export const streamIssues = Object.freeze(Object.keys(STREAM))
export function streamText(issue) {
  return STREAM[issue]?.[process.env.DSH_AG_UI_LANG === 'en' ? 1 : 0]
}
// The codes dsh-llm-pi-ai derives from the provider exchange (src/stream.ts
// classifyPiAiError and mapStopReason; the adapter's idle timeout and caller
// abort). DSH's own setup failures and invalid tool arguments, which name
// local facts, keep their native text.
export const exchangeCodes = Object.freeze([
  'AUTH',
  'QUOTA',
  'RATE_LIMIT',
  'INVALID_REQUEST',
  'SERVER',
  'TRANSPORT',
  'TIMEOUT',
  'STREAM_CLOSED',
  'EMPTY_RESPONSE',
  'PI_AI_ERROR',
  'CONTEXT_WINDOW_EXCEEDED',
  'ABORTED'
])
// `output` means this attempt already streamed text, reasoning or a tool call.
export function streamIssue(kind, code, output) {
  if (kind === 'aborted' || code === 'ABORTED') return 'cancelled'
  if (!exchangeCodes.includes(code)) return undefined
  if (code === 'EMPTY_RESPONSE' && !output) return 'empty'
  if (code === 'TIMEOUT') return 'timeout'
  if (code === 'CONTEXT_WINDOW_EXCEEDED') return 'limit'
  if (!output && code === 'RATE_LIMIT') return 'rate'
  if (!output && code === 'QUOTA') return 'quota'
  return 'partial'
}

// pi-ai classifies 403 as AUTH before checking quota. Chat hides AUTH details,
// so restore the bridge's explicit balance refusal before the loop records it.
// Both categories are terminal. Keep the HTTP status and all retry metadata.
function emptyReply(employee) {
  if (process.env.DSH_AG_UI_LANG === 'en')
    return employee
      ? 'No final answer was returned. Check shared usage and any tool results.'
      : 'No final answer was returned. Check usage on AG and any tool results.'
  return employee
    ? '本次没有返回最终答复。请核对共享用量和已有的工具结果。'
    : '本次没有返回最终答复。请核对站内用量和已有的工具结果。'
}

// DSH's chat replaces every AUTH message with "API key is invalid". AG people
// have no key to fix: the group is paused, expired or not theirs. A code DSH
// does not know keeps our text. It stays terminal: DSH retries only the codes
// in retryPolicy.
export const ACCESS_DENIED = 'AG_ACCESS'
function deniedText(employee) {
  if (process.env.DSH_AG_UI_LANG === 'en')
    return employee
      ? 'Model access denied. Refresh the model list or check Device and quota.'
      : 'Model access denied. Check your group access in AG_> Account. If the group is paused, resume it under Devices and keys.'
  return employee
    ? '模型请求被拒绝。请刷新模型目录，或查看「设备与额度」。'
    : '模型请求被拒绝。请在「AG_> 账户」核对分组权限。如果分组已暂停，可在「设备与密钥」中恢复。'
}

function plainFailure({ kind, failure }, output) {
  const refusal = bridgeRefusal(failure)
  // pi-ai also calls an arbitrary HTTP 413 (including an attachment byte
  // limit) overflow. Only the bridge's structured, pre-stream refusal
  // can authorize recovery from an HTTP error. Keep native measurements
  // of a full window, but never resubmit output already in progress.
  if (
    kind === 'error' &&
    failure.code === 'CONTEXT_WINDOW_EXCEEDED' &&
    (output ||
      (failure.status !== undefined &&
        (![400, 413, 422].includes(failure.status) || refusal?.code !== 'context_length_exceeded')) ||
      (failure.status === undefined &&
        /^(?:[\w -]+ API error \(413\):|413(?:\s|:|$))/i.test(failure.message)))
  ) {
    return {
      ...failure,
      code: 'INVALID_REQUEST',
      message: output ? streamText('partial') : (refusal?.message ?? streamText('limit'))
    }
  }
  if (
    kind === 'error' &&
    !output &&
    failure.code === 'AUTH' &&
    failure.status === 403 &&
    refusal?.code === 'insufficient_quota'
  )
    return { ...failure, code: 'QUOTA', message: refusal.message }
  if (kind === 'error' && failure.code === 'AUTH')
    return {
      ...failure,
      code: ACCESS_DENIED,
      message: output ? streamText('partial') : (refusal?.message ?? deniedText(false))
    }
  const issue = streamIssue(kind, failure.code, output)
  const message = issue === 'empty' ? emptyReply(false) : (refusal?.message ?? streamText(issue))
  if (message !== undefined) return { ...failure, message }
}

// Managed replies never carry the provider's diagnostics, retry instructions
// or personal billing advice into a DSH event, including unknown SDK errors.
function employeeFailure({ kind, failure }, output) {
  let code = exchangeCodes.includes(failure.code) ? failure.code : 'PI_AI_ERROR'
  const status = failure.status
  const issue = streamIssue(kind, code, output)
  const english = process.env.DSH_AG_UI_LANG === 'en'
  let message = english
    ? 'Model request interrupted. Check Device and quota before sending again.'
    : '模型请求中断。请先查看「设备与额度」，再决定是否重新发送。'
  if (issue === 'empty') message = emptyReply(true)
  else if (issue === 'cancelled')
    message = english ? 'Task stopped. Check your shared usage.' : '任务已停止。请查看共享用量。'
  else if (issue === 'quota' || issue === 'rate')
    message = english
      ? 'A usage or request limit was reached. Check Device and quota.'
      : '已达用量或请求上限。请查看「设备与额度」。'
  else if (issue === 'limit' || issue === 'timeout') message = streamText(issue)
  else if (kind === 'error' && code === 'AUTH') {
    if (!output) message = deniedText(true)
    code = ACCESS_DENIED
  }
  return { code, message, ...(Number.isInteger(status) && status >= 400 && status < 600 ? { status } : {}) }
}

export function plainRefusals(reportReview, employee = false) {
  // Also support a managed-only observer without a review callback.
  if (reportReview === true) {
    employee = true
    reportReview = undefined
  }
  return (options, next) => {
    if (!AG.test(options?.provider)) return next()
    const session = options.purpose === 'auto-review' ? options.sessionId : undefined
    return plain(next(), typeof session === 'string' && session ? session : undefined, reportReview, employee)
  }
}

// The AG pi-ai adapter emits cumulative usage before finish, also on error.
// Input excludes both cache buckets. Reasoning is already in output. Its
// all-zero placeholder cannot distinguish no usage from no report.
function reviewTokens(usage) {
  if (!usage) return null
  const { inputTokens, outputTokens, cacheReadTokens = 0, cacheWriteTokens = 0, totalTokens } = usage
  const buckets = [inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens]
  if (buckets.some(value => !Number.isSafeInteger(value) || value < 0)) return null
  const sum = inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens
  return Number.isSafeInteger(sum) && sum > 0 && sum === totalTokens ? sum : null
}

async function* plain(chunks, session, reportReview, employee) {
  let output = false
  let answer = false
  let sample
  let finished = false
  try {
    for await (const chunk of chunks) {
      if (session) {
        if (finished) sample = undefined
        else if (chunk?.type === 'usage') sample = chunk.usage
        if (chunk?.type === 'finish') finished = true
      }
      if (/-delta$/.test(chunk?.type) || chunk?.type === 'block-end') output = true
      if (
        (chunk?.type === 'text-delta' && chunk.text?.trim()) ||
        (chunk?.type === 'block-end' &&
          (chunk.block?.type === 'text'
            ? chunk.block.text?.trim()
            : chunk.block?.type === 'image' || chunk.block?.type === 'tool-call'))
      )
        answer = true
      const reason = chunk?.type === 'finish' ? chunk.reason : undefined
      // Reasoning alone is not a delivered answer. Keep every original
      // block, usage and stop/error code, including successful tool turns.
      const visible = reason?.failure?.code === 'EMPTY_RESPONSE' ? answer : output
      if (employee && reason?.failure) {
        const kind = reason.kind === 'aborted' ? 'aborted' : 'error'
        yield { type: 'finish', reason: { kind, failure: employeeFailure(reason, visible) } }
        continue
      }
      const failure = reason?.failure && plainFailure(reason, visible)
      yield failure ? { ...chunk, reason: { ...reason, failure } } : chunk
    }
  } finally {
    // The reviewer can close the iterator at an error/aborted finish.
    // Reporting must neither consume another chunk nor change that outcome.
    if (session && reportReview) {
      try {
        reportReview(session, finished ? reviewTokens(sample) : null)
      } catch {
        // The view may already have gone away.
      }
    }
  }
}

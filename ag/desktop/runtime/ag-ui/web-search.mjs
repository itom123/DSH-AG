// Native web_search through a search connector the person already linked.
//
// DSH 0.3.0-rc.1 composes only DeepSeek search providers. They need a DeepSeek
// account or key, which AG routes never carry, so dsh-tool-web withholds
// web_search from every AG session (parity audit F6). This plugin adapts the
// search tool of an MCP server that the person linked in /mcp, or added on the
// native Connectors page, into a provider on DSH's own `ctx.web` seam. The
// native web_search tool, its prompt, result cards and web_fetch stay as they are.
//
// Nothing here is chosen implicitly. A provider is available only while the
// person has selected it under Plugins → Web search and fetch → Web search
// provider, so Automatic and every other selection behave exactly as before.
// AG adds no endpoint, key, account or charge: the query, plus a result count
// when the tool declares one, reaches the linked server, which searches under
// its own account and terms. A source is listed only when the server returned
// its URL; otherwise the server's own text is shown as it is.
//
// The seam tells a provider neither the calling session nor the reviewed call,
// so both come from the native tool pipeline. A search is sent only from a
// session's own web_search call, and only to the connector definition that
// session would itself call under that name, after its tool masks, guards and
// on-demand loads. The selection and that definition are fixed when the call
// is reviewed. If either changes before the search starts, nothing is sent.
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { WebError } from '@deepseek-ai/dsh-web'

export const name = 'ag-linked-web-search'
export const inject = ['web', 'tools', 'mcpManager']

export const PROVIDER_PREFIX = 'ag-mcp:'
// Connector output shown when no source list can be read from it.
export const MAX_TEXT = 12000
const MAX_SOURCES = 100
const COUNT_FIELDS = ['count', 'max_results', 'maxResults', 'num_results', 'numResults', 'limit', 'top_k']
const LIST_FIELDS = [
  'results',
  'sources',
  'items',
  'organic',
  'organic_results',
  'data',
  'hits',
  'search_result'
]
const URL_FIELDS = ['url', 'link', 'href']
const TITLE_FIELDS = ['title', 'name']
const SNIPPET_FIELDS = ['snippet', 'description']
const SUMMARY_FIELDS = ['summary', 'content', 'text']
const DATE_FIELDS = ['publishedAt', 'published_date', 'publishedDate', 'date', 'page_age']
const LABEL =
  /^\s*(?:[-*]\s+)?(?:\*\*)?(title|url|link|source|description|snippet|summary|content|answer|published(?: date)?|date)(?:\*\*)?\s*:\s*(.*)$/i
const LONG_LABELS = new Set(['description', 'snippet', 'summary', 'content', 'answer'])
const EXCERPT = /^\s*(?:\*\*)?(?:highlights|text)(?:\*\*)?\s*:\s*(.*)$/i

const object = x => !!x && typeof x === 'object' && !Array.isArray(x)
const finite = x => (Number.isFinite(x) ? x : undefined)

function cut(s, limit) {
  if (s.length <= limit) return s
  let end = limit - 1
  if (/[\uD800-\uDBFF]/.test(s[end - 1])) end--
  return s.slice(0, end) + '…'
}
// One-line field text, whitespace collapsed and bounded.
function line(value, limit) {
  if (typeof value !== 'string') return
  const s = value.replace(/\s+/g, ' ').trim()
  return s ? cut(s, limit) : undefined
}
// Free text keeps its line breaks. A cut is stated, never hidden.
function block(value, limit = MAX_TEXT) {
  if (typeof value !== 'string') return
  const s = value.trim()
  if (!s) return
  return s.length <= limit ? s : cut(s, limit) + '\n\n(Connector output shortened by AG_>.)'
}
export function webUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) return
  try {
    const url = new URL(value.trim())
    if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password)
      return url.href
  } catch {}
}
function first(item, fields, map) {
  for (const field of fields) {
    const value = map(item[field])
    if (value !== undefined) return value
  }
}

// A supported connector is any server of the native MCP manager: AG's /mcp
// links and the Connectors page both register there. A tool qualifies by its
// shape alone: its name says search and its input needs only a `query` string.
// No vendor, endpoint or account is named in this file.
export function searchTool(tool, servers) {
  const publicName = tool?.name
  if (typeof publicName !== 'string') return
  const server = [...servers]
    .filter(s => typeof s === 'string' && publicName.startsWith('mcp__' + s + '__'))
    .sort((a, b) => b.length - a.length)[0]
  if (server === undefined) return
  const raw = publicName.slice(server.length + 7)
  const schema = tool.parameters
  if (!raw || !/search/i.test(raw) || !object(schema) || !object(schema.properties)) return
  if (schema.type !== undefined && schema.type !== 'object') return
  const query = schema.properties.query
  const required = schema.required ?? []
  if (!object(query) || query.type !== 'string' || !Array.isArray(required)) return
  if (required.some(field => field !== 'query')) return
  const count = COUNT_FIELDS.find(
    field => object(schema.properties[field]) && ['integer', 'number'].includes(schema.properties[field].type)
  )
  const bounds = count ? schema.properties[count] : {}
  const min = finite(bounds.minimum),
    max = finite(bounds.maximum)
  if (count && Math.ceil(Math.max(1, min ?? 1)) > Math.floor(max ?? Infinity)) return
  return {
    id: PROVIDER_PREFIX + publicName,
    publicName,
    server,
    tool: raw,
    ...(count ? { count } : {}),
    ...(min === undefined ? {} : { min }),
    ...(max === undefined ? {} : { max })
  }
}

// Exactly the query, and the seam's result bound when the tool declares a
// count. No other argument and no hidden option is sent.
export function searchArguments(shape, request) {
  const args = { query: request.query }
  if (shape.count && Number.isInteger(request.maxResults) && request.maxResults > 0) {
    let n = request.maxResults
    if (shape.max !== undefined) n = Math.min(n, shape.max)
    if (shape.min !== undefined) n = Math.max(n, Math.ceil(shape.min))
    n = Math.trunc(n)
    if (n >= 1) args[shape.count] = n
  }
  return args
}

function listOf(value, depth = 0) {
  if (Array.isArray(value)) return value
  if (!object(value) || depth > 2) return
  for (const field of LIST_FIELDS) if (Array.isArray(value[field])) return value[field]
  for (const child of Object.values(value)) {
    const found = object(child) ? listOf(child, depth + 1) : undefined
    if (found) return found
  }
}
function source(fields) {
  const url = first(fields, URL_FIELDS, webUrl)
  if (!url) return
  const title = first(fields, TITLE_FIELDS, v => line(v, 300))
  const snippet = first(fields, SNIPPET_FIELDS, v => line(v, 1000))
  let summary = first(fields, SUMMARY_FIELDS, v => line(v, 4000))
  if (summary === snippet) summary = undefined
  const publishedAt = first(fields, DATE_FIELDS, v => line(v, 64))
  return {
    url,
    ...(title ? { title } : {}),
    ...(snippet ? { snippet } : {}),
    ...(summary ? { summary } : {}),
    ...(publishedAt ? { publishedAt } : {})
  }
}
function collect(items) {
  const seen = new Set(),
    out = []
  for (const item of items) {
    const found = object(item) ? source(item) : undefined
    if (!found || seen.has(found.url)) continue
    seen.add(found.url)
    out.push(found)
    if (out.length >= MAX_SOURCES) break
  }
  return out
}
// "Title: … / URL: … / Description: …" listings. A blank line or a repeated
// label starts the next record.
export function labeledSources(text) {
  const items = []
  let fields = {},
    last,
    answer
  const flush = () => {
    if (fields.source && !fields.url) fields.url = fields.source
    if (fields.answer !== undefined && answer === undefined) answer = block(fields.answer)
    if (Object.keys(fields).length) items.push(fields)
    fields = {}
    last = undefined
  }
  const rows = text.split(/\r?\n/)
  for (const [index, row] of rows.entries()) {
    if (/^\s*---\s*$/.test(row)) {
      flush()
      continue
    }
    const match = LABEL.exec(row)
    // A quoted answer or URL in an excerpt belongs to its page. Only
    // a separator or another labeled title after a blank opens a new item.
    if (last === 'text') {
      if (match?.[1].toLowerCase() === 'title' && !rows[index - 1]?.trim()) flush()
      else {
        fields.text += '\n' + row
        continue
      }
    }
    if (!row.trim()) {
      flush()
      continue
    }
    const excerpt = (fields.url || fields.link || fields.source) && EXCERPT.exec(row)
    if (excerpt) {
      fields.text = excerpt[1]
      last = 'text'
      continue
    }
    if (match) {
      const lower = match[1].toLowerCase()
      const label = lower.startsWith('published') ? 'publishedAt' : lower
      if (Object.hasOwn(fields, label)) flush()
      fields[label] = match[2]
      last = label
    } else if (last && LONG_LABELS.has(last)) fields[last] += '\n' + row
  }
  flush()
  return { sources: collect(items), answer }
}
function markdownSources(text) {
  const items = []
  for (const match of text.matchAll(/\[([^\]\n]{1,300})\]\((https?:\/\/[^\s)]{1,2048})\)/g))
    items.push({ title: match[1], url: match[2] })
  return collect(items)
}

// Read sources only where the connector delimited them: structured content,
// JSON text, or labelled listings. Otherwise return its text unchanged as the
// provider's answer, with only the links it wrote out. Nothing is invented.
export function normalize(value) {
  if (value?.isError !== undefined && value.isError !== false)
    throw Object.assign(Error('Invalid search response'), { code: 'MCP_TOOL_ERROR' })
  const blocks = Array.isArray(value?.content) ? value.content : []
  const texts = blocks
    .filter(b => object(b) && b.type === 'text' && typeof b.text === 'string')
    .map(b => b.text)
  const candidates = value?.structuredContent === undefined ? [] : [value.structuredContent]
  for (const text of texts) {
    const s = text.trim()
    if (!/^[[{]/.test(s)) continue
    try {
      candidates.push(JSON.parse(s))
    } catch {}
  }
  for (const candidate of candidates) {
    // This envelope can be the entire text block. Keep empty and filtered
    // lists empty rather than exposing the JSON (including rejected links).
    const envelope = object(candidate) && Object.hasOwn(candidate, 'search_result')
    if (
      envelope &&
      (!Array.isArray(candidate.search_result) ||
        candidate.error != null ||
        (candidate.isError !== undefined && candidate.isError !== false) ||
        LIST_FIELDS.some(key => key !== 'search_result' && Array.isArray(candidate[key])))
    )
      throw Object.assign(Error('Invalid search response'), { code: 'MCP_INVALID_RESULT' })
    const list = listOf(candidate)
    const sources = list ? collect(list) : []
    if (!sources.length && !envelope) continue
    const content = object(candidate) ? block(candidate.answer) : undefined
    return { ...(content ? { content } : {}), sources, truncated: false }
  }
  const joined = texts.join('\n\n').trim()
  const labeled = labeledSources(joined)
  if (labeled.sources.length)
    return {
      ...(labeled.answer ? { content: labeled.answer } : {}),
      sources: labeled.sources,
      truncated: false
    }
  const content = block(joined)
  return { ...(content ? { content } : {}), sources: markdownSources(joined), truncated: false }
}

// dsh-web keeps the selection private and has no hook to read it. Read the
// same live setting it resolves, defensively, and fail closed: an unreadable
// setting leaves these providers unavailable, never a default. The
// $DSH_WEB_SEARCH_PROVIDER override never selects them: AG's host sets it only
// to its "No web search" entry (managed.mjs), and an override naming one of
// these leaves it unavailable, which dsh-web reports.
export function configuredSearchProvider(web) {
  try {
    const setting = web?.config?.searchProvider
    if (typeof setting?.get !== 'function') return
    const id = setting.get()
    return typeof id === 'string' && id ? id : undefined
  } catch {}
}

export function title({ server, tool }) {
  return 'MCP · ' + server + ' · ' + tool
}
export function description({ server, tool }) {
  return {
    en:
      `Opt-in. Each search sends only the query text, plus a result count when “${tool}” accepts one, ` +
      `to that tool on “${server}”, an MCP server you linked or added. That server searches with its own ` +
      'account, terms and any charges. AG_> adds no search service, key or fee, and web_fetch is unchanged. ' +
      'Results show what the server returns. A source is listed only when the server gives its URL. ' +
      'To stop, choose another provider or unlink the server in /mcp.',
    zh:
      `需主动选择。每次搜索只把查询词，以及「${tool}」支持时的结果数，发给你链接或添加的 MCP 服务器「${server}」上的这个工具。` +
      '搜索由该服务器用它自己的账户、条款和可能的费用完成。AG_> 不另加搜索服务、密钥或费用，web_fetch 不变。' +
      '结果只呈现服务器返回的内容，服务器给出网址的条目才列为来源。' +
      '如需停止，改选其他提供方，或在 /mcp 解除该服务器。'
  }
}

function reason(error) {
  const message = error instanceof Error ? error.message : String(error)
  return line(message, 500) ?? 'no detail'
}

// A connector failure is reported by its MCP code alone. The connector's own
// text can carry account names, tokens, paths or endpoints, so it never reaches
// the model, the session log or the result card, and no cause is attached.
const FAILURES = {
  MCP_TOOL_ERROR: 'returned an error',
  MCP_TIMEOUT: 'did not answer in time',
  MCP_CONNECTION_CLOSED: 'disconnected before answering',
  MCP_SERVER_UNAVAILABLE: 'is not connected',
  MCP_AUTHORIZATION_REQUIRED: 'needs authorization in /mcp',
  MCP_OAUTH_FAILED: 'could not complete authorization',
  MCP_CREDENTIAL_NOT_FOUND: 'is missing a credential',
  MCP_CREDENTIALS_UNAVAILABLE: 'is missing a credential',
  MCP_INVALID_RESULT: 'returned a result that could not be read',
  MCP_UNSUPPORTED_TASK_EXECUTION: 'needs task-based execution, which is not supported',
  MCP_REQUEST_FAILED: 'request failed'
}
export function failure(shape, error) {
  let code
  try {
    code = error?.code
  } catch {}
  const known = typeof code === 'string' && Object.hasOwn(FAILURES, code)
  return new WebError(
    `${title(shape)} ${known ? `${FAILURES[code]} (${code})` : 'failed'}. ` +
      "The connector's own message is withheld; check the server in /mcp.",
    'WEB_PROVIDER_ERROR'
  )
}
const linkedId = id => typeof id === 'string' && id.startsWith(PROVIDER_PREFIX)
const changed = () =>
  new WebError(
    'The Web search provider or its connector changed while this search awaited review. Run the search again.',
    'WEB_PROVIDER_CHANGED'
  )

export function apply(ctx) {
  // Live registrations by provider id. A provider object whose entry is gone
  // (deselected, removed, registered again or unloaded) never sends again.
  const registered = new Map()
  // Each web_search execution, keyed by the pipeline's own object, with the
  // selection and connector definition it was reviewed with.
  const reviews = new WeakMap()
  // The web_search execution whose body runs now.
  const running = new AsyncLocalStorage()
  let pending = false,
    closed = false
  // A composition without a selected tool registry, or a manager that is
  // shutting down, simply has no connector to offer.
  const attempt = (read, fallback) => {
    try {
      return read()
    } catch {
      return fallback
    }
  }
  const servers = () => new Set(attempt(() => ctx.mcpManager.list(), []).map(server => server.name))
  const selected = () => configuredSearchProvider(ctx.web)
  // The definition a view resolves under the tool's public name while it keeps
  // the shape. A view is an Agent, whose own masks and scope apply, or
  // undefined for the shared registry.
  const resolve = (shape, view, names = servers()) => {
    const tool = attempt(() => ctx.tools.get(shape.publicName, view))
    const now = tool && searchTool(tool, names)
    return now && JSON.stringify(now) === JSON.stringify(shape) ? tool : undefined
  }
  // An on-demand server keeps its tools out of the shared registry until an
  // Agent loads them with the server's own loader, into that Agent's scope.
  // Discovery reads those native loads and never loads, lists or calls anything.
  const views = () => [undefined, ...attempt(() => ctx.get('agents')?.list() ?? [], [])]
  const offered = shape => {
    const names = servers()
    return views().some(view => !!resolve(shape, view, names))
  }
  const live = entry => !closed && registered.get(entry.shape.id) === entry
  const usable = entry => live(entry) && selected() === entry.shape.id && offered(entry.shape)

  async function search(entry, request, signal) {
    const { shape } = entry
    if (signal?.aborted) throw new WebError('web_search was cancelled', 'WEB_ABORTED')
    if (!live(entry) || selected() !== shape.id)
      throw new WebError(
        `${title(shape)} is not the selected Web search provider.`,
        'WEB_PROVIDER_UNAVAILABLE'
      )
    const call = running.getStore()
    if (!call?.agent)
      throw new WebError(
        `${title(shape)} answers only a session's own web_search call.`,
        'WEB_PROVIDER_UNAVAILABLE'
      )
    const tool = resolve(shape, call.agent)
    if (!tool)
      throw new WebError(
        offered(shape)
          ? `${title(shape)} is not available to this session's tools. Choose another Web search provider.`
          : `${title(shape)} is not connected. Reconnect it in /mcp or choose another Web search provider.`,
        'WEB_PROVIDER_UNAVAILABLE'
      )
    if (call.id !== shape.id || call.tool !== tool) throw changed()
    const args = searchArguments(shape, request)
    const callId = 'ag-web-search-' + randomUUID()
    // The connector runs exactly as the model would call it, under the native
    // MCP client, its connection, credentials and timeout. It gets no Agent, so
    // connector images are never saved into the session.
    const execution = {
      callId,
      rootCallId: callId,
      token: Symbol(callId),
      name: shape.publicName,
      arguments: args,
      signal: signal ?? new AbortController().signal
    }
    // The native guards for that name and Agent apply as to a direct call. A
    // guard that cannot be checked refuses.
    const guarded = { ...execution, agent: call.agent, definition: tool }
    const denial = attempt(() => ctx.tools.checkGuards(guarded), {
      reason: 'its guards could not be checked'
    })
    if (denial !== undefined)
      throw new WebError(
        `${title(shape)} cannot run in this session: ${line(denial?.reason, 300) ?? 'denied'}`,
        'WEB_PROVIDER_UNAVAILABLE'
      )
    try {
      return normalize(await tool.execute(args, execution))
    } catch (error) {
      if (signal?.aborted) throw new WebError('web_search was cancelled', 'WEB_ABORTED')
      throw failure(shape, error)
    }
  }
  function provider(entry) {
    return {
      id: entry.shape.id,
      title: title(entry.shape),
      description: description(entry.shape),
      available: () => usable(entry),
      ready: async () => usable(entry),
      search: (request, signal) => search(entry, request, signal)
    }
  }
  // Registration follows the tools the MCP manager publishes. A provider whose
  // selection changes is registered again, so dsh-tool-web re-checks open
  // sessions through its own web/providers-changed listener.
  let previousChoice = selected()
  function sync() {
    pending = false
    if (closed) return
    const names = servers()
    const wanted = new Map()
    for (const view of views())
      for (const tool of attempt(() => ctx.tools.getAll(view), [])) {
        const shape = searchTool(tool, names)
        if (shape && !wanted.has(shape.id)) wanted.set(shape.id, shape)
      }
    const choice = selected()
    let refresh = choice !== previousChoice && (linkedId(previousChoice) || linkedId(choice))
    previousChoice = choice
    const key = shape => JSON.stringify([shape, choice === shape.id])
    for (const [id, entry] of registered) {
      const shape = wanted.get(id)
      if (shape && key(shape) === entry.key) continue
      registered.delete(id)
      attempt(entry.dispose)
      refresh = false
    }
    for (const [id, shape] of wanted) {
      if (registered.has(id)) continue
      // Live before registration, because registering already asks it. A
      // refused registration (for example a duplicate id) skips only this
      // connector. This runs from a microtask and must never throw.
      const entry = { shape, key: key(shape) }
      registered.set(id, entry)
      try {
        entry.dispose = ctx.web.registerSearchProvider(provider(entry))
        refresh = false
      } catch (error) {
        registered.delete(id)
        ctx.logger?.warn?.('ag: linked web search %s was not registered: %s', id, reason(error))
      }
    }
    // A missing link has no registration to change. DSH exposes its error while
    // selected, but must check readiness again when the choice is cleared.
    if (refresh) attempt(() => ctx.emit('web/providers-changed'))
  }
  // Fix the selection and the connector when a web_search call is reviewed.
  // tools/pre-execute runs before any approval prompt and tools/execute right
  // before the call starts, on the same execution object, as in AG's ask.mjs.
  // Neither listener changes a decision or asks anything.
  ctx.on('tools/pre-execute', async (exec, next) => {
    if (exec?.name === 'web_search')
      attempt(() => {
        const id = selected()
        const entry = linkedId(id) ? registered.get(id) : undefined
        reviews.set(exec, {
          id,
          agent: exec.agent,
          tool: entry && exec.agent ? resolve(entry.shape, exec.agent) : undefined
        })
      })
    return next()
  })
  ctx.on('tools/execute', async (exec, next) => {
    if (exec?.name !== 'web_search') return next()
    const review = reviews.get(exec)
    const now = selected()
    if (review && review.id !== now && (linkedId(review.id) || linkedId(now))) throw changed()
    return running.run(review ?? {}, next)
  })
  const schedule = () => {
    if (pending || closed) return
    pending = true
    queueMicrotask(sync)
  }
  ctx.effect(
    () => () => {
      closed = true
      registered.clear()
    },
    'ag-linked-web-search.lifetime'
  )
  ctx.on('tools/change', schedule)
  // The settings service announces a saved Web search provider selection.
  ctx.on('settings/document-updated', namespace => {
    if (namespace === 'web') schedule()
  })
  sync()
}

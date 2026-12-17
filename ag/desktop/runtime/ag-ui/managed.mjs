// AG_> is a managed DSH installation: models run only through the customer's
// AG groups, which `ag-orchestra` registers on `piAiProviders`, and AG bills
// them. These overlay rows withdraw the stock surfaces that would add another
// route, or offer a sign-in that this Host cannot complete. Offline probes on
// the pinned 0.3.0-rc.1 runtime established each row:
//
// - A DeepSeek API key typed on Settings → Models made `deepseek-official`
//   routable beside the AG groups, persisted it across restarts, and made
//   every launch request https://api.deepseek.com/models with that key. The
//   account route has no sign-in in AG and only waits for the same kind of
//   personal credential.
// - The stock Models page lists no AG group. Its add-provider flows and its
//   edits of AG routes are always refused by the `llm-pi-ai` restatement in
//   host.mjs, so its only effective action was the DeepSeek API key. AG's own
//   Models section (src/native/models.jsx) takes the same settings slot.
// - Remote connection: Token login is disabled and the Host binds 127.0.0.1,
//   so its login link and QR invitation fail. Its anonymous root page still
//   offered device pairing, which no surface of the AG window can approve:
//   the window carries the desktop marker that hides the Remote connection
//   settings panel. Disabling the row removes the page, the pairing routes
//   and the remote browser credentials together.
// - Web search and fetch: the stock DeepSeek providers (`web-search-deepseek`
//   for Messages search, `web-deepseek-api` for the Search and Fetch APIs)
//   send any DeepSeek key or account sign-in they can resolve. With a key or
//   sign-in left in the credential store from before these pages were
//   managed, Automatic offered web_search on AG routes and sent the key or
//   token to api.deepseek.com. A saved DeepSeek search or fetch choice did the
//   same, and hand-written endpoint settings sent a key from the harness .env
//   or a literal key to the endpoint they named. No AG route carries a
//   DeepSeek credential, so both rows go: no DeepSeek provider, billing menu
//   or key field remains. A saved choice of one of them now fails visibly and
//   says why until another provider is saved; no request is made.
// - Voice input and Read aloud: AG 0.4.0 shipped the stock voice defaults,
//   Automatic with DeepSeek first and DeepSeek read aloud, and the settings
//   service copies a plugin's whole config into the person's own patch layer
//   at the first change, such as a language or a voice. Upgraded profiles
//   kept those values above the local defaults AG now stages. With a DeepSeek
//   key, account sign-in or harness .env key left in the account, Automatic, a
//   missing local model and a saved DeepSeek choice each sent the recording to
//   api.deepseek.com/v1/tools/asr, and Read aloud sent reply text to
//   /v1/tools/tts, while both pages said they stay on this computer
//   (tests/lab/voice-boundary.mjs). A patch row replaces an entry's whole
//   config, so these rows leave the person's choices alone and register both
//   DeepSeek services under new ids instead: every saved reference to the old
//   ids, in Automatic's order or as a choice, resolves to nothing and sends
//   nothing. Choosing DeepSeek recognition again in Voice input is the
//   explicit opt-in. runtime/ag-ui/speech.mjs points a saved reader back at the
//   installed voices. The rows apply once the voice bundles are enabled.
//
// Desktop authentication, local web fetch, MCP credentials and the other
// optional bundles keep their rows.
import { WebError } from '@deepseek-ai/dsh-web'

// New ids of the DeepSeek speech services (stock: deepseek-asr, deepseek-tts).
export const CLOUD_RECOGNIZER = 'ag-deepseek-asr'
export const CLOUD_READER = 'ag-deepseek-tts'

export const managedRows = Object.freeze([
  Object.freeze({ id: 'llm-deepseek', disabled: true }),
  Object.freeze({ id: 'llm-deepseek-account', disabled: true }),
  Object.freeze({ id: 'ui-settings-models', disabled: true }),
  Object.freeze({ id: 'remote-connection', disabled: true }),
  Object.freeze({ id: 'web-search-deepseek', disabled: true }),
  Object.freeze({ id: 'web-deepseek-api', disabled: true }),
  Object.freeze({ id: 'speech-to-text-deepseek', config: Object.freeze({ providerId: CLOUD_RECOGNIZER }) }),
  Object.freeze({ id: 'text-to-speech-deepseek', config: Object.freeze({ providerId: CLOUD_READER }) })
])

// Without those providers, Automatic would find no usable search provider.
// dsh-web then answers readiness true, so every AG request would offer a
// web_search that can only fail. This provider stands where the keyless
// DeepSeek one stood: Automatic selects it, it is never ready, and
// dsh-tool-web keeps web_search out of AG sessions as before. A linked search
// tool or another provider chosen under Plugins → Web search and fetch
// replaces it; choosing this entry turns web search off explicitly.
export const NO_SEARCH = 'ag-no-search'
export const noSearch = Object.freeze({
  id: NO_SEARCH,
  // The picker shows the title as written. Read the current UI language.
  get title() {
    return process.env.DSH_AG_UI_LANG === 'en' ? 'No web search' : '不使用网页搜索'
  },
  description: Object.freeze({
    en:
      'AG_> includes no web search service and adds no search key or charge, so web_search stays off. ' +
      'To let the model search, choose a search tool you linked in /mcp. web_fetch is unaffected.',
    zh: 'AG_> 不提供网页搜索服务，也不添加搜索密钥或费用，因此不会启用 web_search。如需让模型搜索网页，请选择你在 /mcp 链接的搜索工具。web_fetch 不受影响。'
  }),
  available: () => true,
  ready: async () => false,
  async search() {
    throw new WebError(
      'No web search provider is selected. AG_> includes no web search service. The user can choose a linked ' +
        'search tool under Plugins > Web search and fetch.',
      'WEB_PROVIDER_UNAVAILABLE'
    )
  }
})

// Automatic must never choose a provider for the person. With nothing saved,
// dsh-web prefers DeepSeek ids AG never registers, then a single usable
// provider; with another plugin's provider beside this entry it reported
// ambiguity and still offered web_search. Its documented operational override
// feeds the same selection below any saved value, so host.mjs sets it before
// the profile composes: Automatic resolves here, a saved choice still wins,
// and no settings file is written.
export const managedEnv = Object.freeze({ DSH_WEB_SEARCH_PROVIDER: NO_SEARCH })

// A choice saved before the DeepSeek rows were withdrawn failed as
// `configured web provider "…" is not registered`. While one is the saved
// choice, an entry with its id stands in and says what happened. It sends
// nothing, is usable only while chosen and is listed only meanwhile, so the
// native page can name the choice until the person saves another.
export const WITHDRAWN = Object.freeze({
  'deepseek-search-api': Object.freeze({ kind: 'search', name: 'DeepSeek Search API' }),
  'deepseek-official': Object.freeze({ kind: 'search', name: 'DeepSeek server-side search' }),
  'deepseek-fetch-api': Object.freeze({ kind: 'fetch', name: 'DeepSeek Fetch API' })
})
export function withdrawnEntry(id, chosen) {
  const { kind, name } = WITHDRAWN[id]
  const message =
    `The saved Web ${kind} provider, ${name}, was withdrawn from AG_> and is not registered, so nothing was sent. ` +
    (kind === 'search'
      ? 'Web search stays off until the user chooses No web search or a search tool linked in /mcp'
      : 'web_fetch stays off until the user chooses Direct fetch') +
    ' under Plugins > Web search and fetch, then saves.'
  return Object.freeze({
    id,
    available: chosen,
    async [kind]() {
      throw new WebError(message, 'WEB_PROVIDER_CONFIGURED_MISSING')
    }
  })
}
// The selection dsh-web resolves, read as web-search.mjs reads it.
function saved(web, kind) {
  try {
    const id = web?.config?.[kind + 'Provider']?.get?.()
    return typeof id === 'string' ? id : undefined
  } catch {}
}

// host.mjs mounts this before AG's routes, so it is in place for every step.
export const managedWeb = Object.freeze({
  name: 'ag-managed-web',
  inject: ['web'],
  apply(ctx) {
    ctx.web.registerSearchProvider(noSearch)
    const standing = new Map()
    let pending = false,
      closed = false
    const sync = () => {
      pending = false
      if (closed) return
      for (const kind of ['search', 'fetch']) {
        const id = saved(ctx.web, kind)
        const want = Object.hasOwn(WITHDRAWN, id ?? '') && WITHDRAWN[id].kind === kind ? id : undefined
        if (standing.get(kind)?.id === want) continue
        standing.get(kind)?.dispose()
        standing.delete(kind)
        if (!want) continue
        const entry = withdrawnEntry(want, () => saved(ctx.web, kind) === want)
        try {
          const dispose =
            kind === 'search' ? ctx.web.registerSearchProvider(entry) : ctx.web.registerFetchProvider(entry)
          standing.set(kind, { id: want, dispose })
        } catch (error) {
          ctx.logger?.warn?.(
            'ag: withdrawn web %s choice %s stays unregistered: %s',
            kind,
            want,
            error?.message
          )
        }
      }
    }
    ctx.effect(
      () => () => {
        closed = true
      },
      'ag-managed-web.lifetime'
    )
    // The settings service announces a saved selection, as in web-search.mjs.
    ctx.on('settings/document-updated', namespace => {
      if (namespace !== 'web' || pending) return
      pending = true
      queueMicrotask(sync)
    })
    sync()
  }
})
// The legacy SDK worker loads this module as a plugin row (runtime/worker.mjs).
export const { name, inject, apply } = managedWeb

// The SDK and Desktop host run the same upstream permission services.
// "auto" is dynamically registered by the official reviewer. DSH reserves
// that name, so selecting it must use its own /permission command.
export const preset = {
  read: 'read-only',
  workspace: 'workspace-write',
  ask: 'always-ask',
  full: 'danger-full-access',
  auto: 'auto'
}
// AG compacts at 80% of the window, and asks for a long summary only where the
// model states both limits. DSH will not compact unless the space above that
// point can hold `minSummaryTokens`. Its default, 16384, is more than a small
// window has, so the minimum follows the window: a quarter of it, the smallest
// context the card offers, because a limit can shrink without a new session.
const stockSummary = 65536
const fallbackSummary = 4096
const thresholdRatio = 0.8
const summaryMinimum = 16384
const smallestWindow = 8192
function summaryRoom(window) {
  const smallest = Math.max(smallestWindow, Math.floor(window / 4))
  const room = smallest - Math.floor(smallest * thresholdRatio)
  return Math.floor(room * 0.75)
}
export function compaction(outputLimit = fallbackSummary, model) {
  const declared = knownOutput(model?.context) && knownOutput(model?.maxOutput)
  const maxTokens = Math.min(declared ? stockSummary : fallbackSummary, outputLimit)
  return {
    id: 'compaction-basic',
    config: {
      thresholdRatio,
      headroomTokens: 0,
      maxTokens,
      minSummaryTokens: Math.min(summaryMinimum, maxTokens, summaryRoom(model?.context ?? 0))
    }
  }
}
// AG routes are declared providers. Without a limit of its own, a row takes
// the pi-ai adapter's 128000. This constant is only for the displayed bound
// and the summary check. Do not set an entry cap on an undeclared row.
const nativeDefault = 128000
const knownOutput = n => Number.isSafeInteger(n) && n > 0 && n <= 100_000_000
export function modelLimits(model, ceiling = Infinity) {
  const contextWindow = Math.min(model.context || 32768, model.cap || Infinity)
  const available = Math.min(
    knownOutput(model.maxOutput) ? model.maxOutput : nativeDefault,
    contextWindow - 4096
  )
  const reasoningEfforts = model.efforts?.length
    ? Object.fromEntries(model.efforts.map(e => [e, e === 'off' ? 'none' : e]))
    : undefined
  return {
    contextWindow,
    maxTokens: Math.max(1, Math.min(ceiling, available)),
    ...(reasoningEfforts ? { reasoningEfforts, compat: { supportsReasoningEffort: true } } : {})
  }
}

// Each row states the output limit its catalog declares. DSH lowers a request's
// limit to the room its input leaves, and takes no reservation off the point
// where it compacts.
export function providerModels(rows) {
  return {
    models: rows.map(row => {
      const { maxTokens, ...limits } = modelLimits(row)
      return {
        id: row.id,
        ...(row.label ? { name: row.label } : {}),
        input: row.images ? ['text', 'image'] : ['text'],
        ...limits,
        ...(knownOutput(row.maxOutput) ? { maxTokens } : {})
      }
    })
  }
}

// A model switch prices pressure on the new target, but DSH takes its
// summary policy from the last *answer*. Key the two independently.
export function summaryConfig(providers) {
  const defaults = compaction().config
  const modelPolicies = []
  for (const { provider, models } of providers) {
    for (const row of models) {
      const { maxTokens, minSummaryTokens } = compaction(modelLimits(row).maxTokens, row).config
      if (maxTokens !== defaults.maxTokens || minSummaryTokens !== defaults.minSummaryTokens)
        modelPolicies.push({ provider, model: row.id, maxTokens, minSummaryTokens })
    }
  }
  return { ...defaults, modelPolicies }
}

// Build a data-only DSH bundle from just the five stock declarations.
// No user/plugin patches, prompts, account details or prices are copied.
export function summaryPatches(profile, providers) {
  const config = summaryConfig(providers)
  const layers = profile.layers.filter(layer => layer.packageName === '@deepseek-ai/dsh-web-app')
  if (layers.length !== 1) throw Error('Expected one DSH web application')
  return layers.flatMap(layer => {
    const additions = []
    for (const patch of layer.patches) {
      for (const entry of patch.insert ?? []) {
        if (
          entry.name !== '@deepseek-ai/dsh-agent-preset' ||
          !['chat', 'cordis', 'minimal', 'ptc', 'standard'].includes(entry.config?.id) ||
          entry.id !== 'preset-' + entry.config.id
        )
          continue
        const preset = structuredClone(entry.config)
        const group = preset.plugins.find(
          row => row.id === 'compaction' && row.group && row.name === 'cordis:group'
        )
        const basic = group?.config.find(
          row => row.id === 'compaction-basic' && row.name === '@deepseek-ai/dsh-compaction-basic'
        )
        if (!basic || basic.config !== undefined) throw Error('Unexpected DSH compaction declaration')
        basic.config = structuredClone(config)
        additions.push({ id: entry.id, name: entry.name, config: preset })
      }
    }
    if (additions.length !== 5 || new Set(additions.map(row => row.id)).size !== 5)
      throw Error('Unexpected DSH preset list')
    return additions
  })
}

// In paused mode the stock profile is read-only, with no editor reloads.
export function withSummaryDefaults(profile, providers) {
  const patches = summaryPatches(profile, providers)
  const layers = profile.layers.map(layer =>
    layer.packageName === '@deepseek-ai/dsh-web-app'
      ? { ...layer, patches: [...layer.patches, ...patches] }
      : layer
  )
  return { ...profile, layers }
}
export function permissions(mode = 'workspace', language = 'zh') {
  if (!Object.hasOwn(preset, mode)) throw Error('Unknown permission mode')
  return [
    {
      id: 'permission',
      config: {
        presets: {
          'read-only': { sandbox: 'read-only', approval: 'ask' },
          'workspace-write': { sandbox: 'workspace-write', approval: 'ask' },
          'always-ask': {
            sandbox: 'danger-full-access',
            approval: 'ask',
            name: language === 'en' ? 'Always ask' : '每次询问',
            description:
              language === 'en'
                ? 'Review each tool call before it runs with your OS account’s permissions.'
                : '每次工具操作都先展示内容，单次批准后按当前系统用户权限执行。'
          },
          'danger-full-access': { sandbox: 'danger-full-access', approval: 'never' }
        },
        defaultPreset: mode === 'auto' ? 'workspace-write' : preset[mode]
      }
    },
    {
      insert: [
        { id: 'auto-review', name: '@deepseek-ai/dsh-experimental-auto-review' },
        { id: 'ag-operation-review', name: new URL('./ask.mjs', import.meta.url).href },
        // Agents never switch on billable or data-sharing plugins (F10).
        { id: 'ag-plugin-consent', name: new URL('./plugin-consent.mjs', import.meta.url).href }
      ]
    }
  ]
}

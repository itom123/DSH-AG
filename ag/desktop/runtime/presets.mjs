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
// The locked compaction-basic derives its summary limit from the default
// headroom (65,536). Changing pressure headroom also removes that default.
// Restore the independent request bound only for an identified model with
// both limits. The shared preset must also admit later, smaller windows.
const stockSummary = 65536
const fallbackSummary = 4096
export function compaction(outputLimit = fallbackSummary, model) {
  const declared = knownOutput(model?.context) && knownOutput(model?.maxOutput)
  return {
    id: 'compaction-basic',
    config: {
      thresholdRatio: 0.8,
      headroomTokens: 0,
      maxTokens: Math.min(declared ? stockSummary : fallbackSummary, outputLimit)
    }
  }
}
// AG routes are declared providers. On the locked llm-pi-ai adapter an
// omitted limit leaves pressure unreserved and uses the native 128000
// default at request time. This constant is only for the displayed bound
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

// A configured entry also reserves its output on switch. Omit that
// reservation only when the native fit produces exactly the same ceiling.
// Never let another row select a different default for an unknown model.
export function providerModels(rows) {
  const budgets = rows.map(row => modelLimits(row))
  const crowded = budgets.filter(b => b.maxTokens > Math.floor(b.contextWindow * 0.8))
  const shared = crowded.reduce((n, b) => Math.max(n, b.maxTokens), 0)
  const custom =
    shared > 0 &&
    shared !== nativeDefault &&
    rows.every(
      (row, i) =>
        knownOutput(row.maxOutput) &&
        (budgets[i].maxTokens <= Math.floor(budgets[i].contextWindow * 0.8) || shared <= row.maxOutput)
    )
  const fallback = custom ? shared : nativeDefault
  const models = rows.map((row, i) => {
    const { maxTokens, ...limits } = budgets[i]
    // The original pi-ai simple path always subtracts at least 4096
    // from W. Incompatible entries keep their own exact request cap.
    const adaptive =
      !knownOutput(row.maxOutput) ||
      (maxTokens > Math.floor(limits.contextWindow * 0.8) &&
        maxTokens === Math.min(fallback, limits.contextWindow - 4096))
    return {
      id: row.id,
      ...(row.label ? { name: row.label } : {}),
      input: row.images ? ['text', 'image'] : ['text'],
      ...limits,
      ...(adaptive ? {} : { maxTokens })
    }
  })
  return custom ? { models, defaultMaxTokens: shared } : { models }
}

// A model switch prices pressure on the new target, but DSH takes its
// summary policy from the last *answer*. Key the two independently.
// A model's local cap can shrink to 8192 without remounting the preset.
// Never carry a large-window headroom override across that change.
export function summaryConfig(providers) {
  const defaults = compaction().config
  const modelPolicies = []
  for (const { provider, models } of providers) {
    for (const row of models) {
      const limit = compaction(modelLimits(row).maxTokens, row).config.maxTokens
      if (limit !== defaults.maxTokens) modelPolicies.push({ provider, model: row.id, maxTokens: limit })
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

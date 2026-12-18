export type ModelPurpose = 'chat' | 'tools' | 'vision' | 'graph' | 'generation'

// Existing sessions outside the picker remain addressable. An exact model
// for which we only support tool-free chat cannot seed a new tool Host.
export function chatOnlyModel(id: string) {
  return modelOptions([id], 'chat').options.length > 0 && !modelOptions([id], 'tools').options.length
}
type Row = { id: string; label?: string; vendor?: string; vendorId?: string; images?: boolean }
type Option = { id: string; name: string; vendor: string; vendorId?: string; detail?: string }

// One already scoped group at a time. Pass profile.catalogs[group] for
// conversation tasks and the group's generation IDs for image output.
// Keep this function self-contained: both stock pickers embed its source.
// Never filter a Host registration, a saved session or a reviewed run here.
export function modelOptions<T extends Row = Row>(
  rows: readonly (T | string)[] | undefined,
  purpose: ModelPurpose,
  current?: string,
  locale: 'en' | 'zh' = 'en'
) {
  // Exact Desktop adapter compatibility, never a service health assertion.
  // Chat: the pinned 1.10.0 provider descriptors AND the adapter/gateway
  // matrix (VERIFICATION.md, model-wire and gateway-effort). The broader
  // context/effort index is not itself a selection list. Tool-capable Graph
  // steps use the same streaming tool wire. Vision additionally needs the
  // current row's image input. Generation has its own endpoint and consent.
  const agent: ModelPurpose[] = ['chat', 'tools', 'graph']
  const visual: ModelPurpose[] = [...agent, 'vision']
  const supported = new Map<string, [string, string, ModelPurpose[]]>([
    ['claude-haiku-5-5', ['Anthropic', 'Claude Haiku 5.5', visual]],
    ['claude-sonnet-5-5', ['Anthropic', 'Claude Sonnet 5.5', visual]],
    ['claude-opus-5-5', ['Anthropic', 'Claude Opus 5.5', visual]],
    ['gpt-5.6-luna', ['OpenAI', 'GPT-5.6 Luna', visual]],
    ['gpt-6-luna', ['OpenAI', 'GPT-6 Luna', visual]],
    ['gpt-6.3-astra', ['OpenAI', 'GPT-6.3 Astra', visual]],
    // The two entries of the pinned DSH DeepSeek DEFAULT_MODELS.
    ['deepseek-flash', ['DeepSeek', 'DeepSeek V4.1 Flash', visual]],
    ['deepseek-v4-pro', ['DeepSeek', 'DeepSeek V4 Pro', agent]],
    // K2.6 has text and image input. No matching tool evidence for this route.
    ['kimi-k2.6', ['Moonshot', 'Kimi K2.6', ['chat', 'vision']]],
    ['kimi-k3', ['Moonshot', 'Kimi K3', visual]],
    // VERIFICATION.md tools-generation, isolated image tool and approval.
    ['gpt-image-2', ['OpenAI', 'GPT Image 2', ['generation']]]
  ])
  const zh = locale === 'zh'
  const models = new Map<string, T | { id: string }>()
  const conflicts = new Set<string>()
  for (const input of rows ?? []) {
    const row = typeof input === 'string' ? { id: input } : input
    const prior = models.get(row.id)
    // Signed catalogues normally reject duplicate IDs before this point.
    // Never choose arbitrarily between contradictory copies of one route.
    if (!prior) models.set(row.id, row)
    else if (JSON.stringify(prior) !== JSON.stringify(row)) conflicts.add(row.id)
  }
  const label = (row: Row): Option => {
    const entry = supported.get(row.id)
    const title = row.label?.trim()
    return {
      id: row.id,
      name: title && !title.toLowerCase().includes(row.id.toLowerCase()) ? title : (entry?.[1] ?? row.id),
      vendor: row.vendor?.trim() || entry?.[0] || (zh ? '其他模型' : 'Other models'),
      ...(row.vendorId && { vendorId: row.vendorId })
    }
  }
  const options: (T & Option)[] = []
  const names = new Map<string, number>()
  for (const [id, row] of models) {
    const entry = supported.get(id)
    if (!entry?.[2].includes(purpose) || conflicts.has(id)) continue
    if (purpose === 'vision' && (!('images' in row) || row.images !== true)) continue
    const item = { ...row, ...label(row) } as T & Option
    names.set(item.name, (names.get(item.name) ?? 0) + 1)
    options.push(item)
  }
  for (const item of options) {
    if (names.get(item.name)! > 1) {
      const name = supported.get(item.id)![1]
      if (name !== item.name) item.detail = name
    }
  }
  let retained: (Option & { reason: string }) | undefined
  if (current && !options.some(row => row.id === current)) {
    const prior = models.get(current)
    const reason =
      !prior || conflicts.has(current)
        ? zh
          ? '当前分组无法确认此模型。'
          : 'This group cannot currently confirm this model.'
        : supported.has(current)
          ? zh
            ? '此模型未列入该任务的兼容选项。'
            : 'This model is not listed for this task.'
          : zh
            ? '已保留原选择。此型号不在桌面兼容清单内。'
            : 'Your choice is saved. This model is outside the Desktop compatibility list.'
    retained = { ...label(prior ?? { id: current }), reason }
  }
  return { options, retained }
}

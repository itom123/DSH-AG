export type ModelPurpose = 'chat' | 'tools' | 'vision' | 'graph' | 'generation'

// Existing sessions outside the picker remain addressable. An exact model
// for which we only support tool-free chat cannot seed a new tool Host.
export function chatOnlyModel(id: string) {
  return modelOptions([id], 'chat').options.length > 0 && !modelOptions([id], 'tools').options.length
}
type Row = { id: string; label?: string; vendor?: string; vendorId?: string; images?: boolean
  route?: { tools: boolean; until: number } }
// The signed vendor fields identify the route, not the maker. They must
// stay intact for catalogue comparisons and remembered categories.
export type DisplayBrand = { brandKey: string; brandName: string }
type Option = DisplayBrand & { id: string; name: string; chatOnly: boolean; detail?: string }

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
  // These exact integrations lack a verified streamed tool round trip
  // in the supplied evidence. This is an adapter-evidence HOLD, not proof
  // that a model requires Responses or cannot support tools. A tools=yes
  // declaration alone does not certify this adapter's final mapped route.
  // Retire each hold only with route proof, adapter fit and user policy.
  const conversation: ModelPurpose[] = ['chat', 'vision']
  const supported = new Map<string, [string, string, ModelPurpose[]]>([
    ['claude-haiku-5-5', ['Anthropic', 'Claude Haiku 5.5', visual]],
    ['claude-sonnet-5-5', ['Anthropic', 'Claude Sonnet 5.5', visual]],
    ['claude-opus-5-5', ['Anthropic', 'Claude Opus 5.5', visual]],
    ['claude-fable-5-2', ['Anthropic', 'Claude Fable 5.2', conversation]],
    ['gpt-5.6-luna', ['OpenAI', 'GPT-5.6 Luna', visual]],
    ['gpt-6-luna', ['OpenAI', 'GPT-6 Luna', visual]],
    ['gpt-6.1-sol', ['OpenAI', 'GPT-6.1 Sol', conversation]],
    ['gpt-6.1-terra', ['OpenAI', 'GPT-6.1 Terra', conversation]],
    ['gpt-6.2-astra', ['OpenAI', 'GPT-6.2 Astra', conversation]],
    ['gpt-6.2-sol', ['OpenAI', 'GPT-6.2 Sol', conversation]],
    ['gpt-6.3-astra', ['OpenAI', 'GPT-6.3 Astra', visual]],
    // The two entries of the pinned DSH DeepSeek DEFAULT_MODELS.
    ['deepseek-flash', ['DeepSeek', 'DeepSeek V4.1 Flash', visual]],
    ['deepseek-v4-pro', ['DeepSeek', 'DeepSeek V4 Pro', agent]],
    // K2.6 has text and image input. No matching tool evidence for this route.
    ['kimi-k2.6', ['Moonshot', 'Kimi K2.6', conversation]],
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
  const onlyChat = (tasks: ModelPurpose[]) => tasks.includes('chat') && !tasks.includes('tools')
  const label = (row: Row): Option => {
    const entry = supported.get(row.id)
    // Mythos shares reference metadata with Fable, never a selection or
    // a forwarding ID. Unknown names (including prefixed IDs) stay neutral.
    const maker = entry?.[0] ?? (row.id === 'claude-mythos-5-2' ? 'Anthropic' : undefined)
    // A group label may even name another supported model. Keep it on
    // the original row, never use it to rename a known public ID.
    const historical = row.id === 'claude-mythos-5-2' ? 'Claude Mythos 5.2' : row.label?.trim()
    return {
      id: row.id,
      name: entry?.[1] ?? (historical || row.id),
      brandKey: maker?.toLowerCase() ?? 'other',
      brandName: maker ?? (zh ? '其他模型' : 'Other models'),
      chatOnly: !!entry && (onlyChat(entry[2]) || row.route?.tools === false)
    }
  }
  const options: (T & Option)[] = []
  // Informational rows are never native options, defaults or graph routes.
  const chatOnly: (T & Option)[] = []
  for (const [id, row] of models) {
    const entry = supported.get(id)
    if (!entry || conflicts.has(id)) continue
    const contract = 'route' in row ? row.route : undefined
    if (contract && !(contract.until > Date.now())) continue
    if (purpose === 'graph' && contract?.tools === false) continue
    const info = purpose === 'tools' && (onlyChat(entry[2]) || contract?.tools === false)
    if (!entry[2].includes(purpose) && !info) continue
    if (purpose === 'vision' && (!('images' in row) || row.images !== true)) continue
    const item = { ...row, ...label(row) } as T & Option
    if (info) chatOnly.push(item)
    else options.push(item)
  }
  let retained: (Option & { reason: string }) | undefined
  if (current && !options.some(row => row.id === current)) {
    const prior = models.get(current)
    const display = label(prior ?? { id: current })
    const reason = !prior || conflicts.has(current)
      ? zh ? '当前分组无法确认此模型。' : 'This group cannot currently confirm this model.'
      : 'route' in prior && prior.route?.tools === false && (purpose === 'tools' || purpose === 'graph')
        ? zh ? '当前路线不支持工具。仅可在无工具的对话任务中使用。'
          : 'This route has no tool support. Use it for a chat task without tools.'
      : display.chatOnly && (purpose === 'tools' || purpose === 'graph')
        ? zh ? '仅对话。此路线的工具调用尚未验证，不能用于工具会话或指挥图。'
          : 'Chat only. Tool calls are unverified on this route, so it is unavailable for tool sessions and graphs.'
        : supported.has(current)
          ? zh ? '此模型未列入该任务的兼容选项。' : 'This model is not listed for this task.'
          : zh ? '已保留原选择。此型号不在桌面兼容清单内。' : 'Your choice is saved. This model is outside the Desktop compatibility list.'
    retained = { ...display, reason }
  }
  return { options, retained, chatOnly }
}

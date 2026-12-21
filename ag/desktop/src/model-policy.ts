// The directory is an entitlement boundary. This policy only narrows new
// choices, never synthesises routes or changes what an existing route sends.
// Also serialised into the SHA-pinned native picker. Keep it self-contained.
export function modelPolicy(id: string) {
  const parts = id.trim().toLowerCase().split(/[/:]/).reverse()
  const leaf = parts[0]
  // Reviewed families from model-index.json + AG's Codex metadata. Ultra is
  // a Codex workflow, not an effort this DSH adapter can encode. Never turn
  // it into max. Unrecognised names (including e.g. custom-max) stay intact.
  const suffix =
    /^(gpt-(?:5\.6(?:-(?:luna|sol|terra|cyber))?|6(?:-(?:astra|sol|luna|cyber))?|6\.1-(?:sol|terra)|6\.2-(?:astra|sol)|6\.3-astra))-(low|medium|high|xhigh|max|ultra)$/.exec(
      leaf
    )
  // Only these two observed Ultra spellings are covered by AG's Astra
  // descriptors (openai_model_alias.go and openai_codex_models_service.go).
  const workflow = leaf === 'gpt-6-ultra' || leaf === 'gpt-6-astra-ultra'
  const alias =
    suffix && (suffix[2] !== 'ultra' || workflow) ? { base: suffix[1], level: suffix[2] } : undefined
  const hidden =
    !!alias ||
    [
      /^(?:claude-)?haiku-4[-.]5(?:-\d{8})?$/,
      /^(?:claude-)?mythos(?:$|[-.])/,
      /^codex-auto-review$/,
      /^gpt-reserve$/
    ].some(rule => rule.test(leaf))
  const families = [
    [/^(?:anthropic|claude)(?=$|[-._\d])/, 'Anthropic'],
    [/^(?:openai|gpt|o[134])(?=$|[-._\d])/, 'OpenAI'],
    [/^deepseek(?=$|[-._\d])/, 'DeepSeek'],
    [/^(?:kimi|moonshot)(?=$|[-._\d])/, 'Moonshot'],
    [/^jev(?=$|[-._\d])/, 'JEV'],
    [/^(?:gemini|gemma)(?=$|[-._\d])/, 'Google'],
    [/^(?:qwen|qwq)(?=$|[-._\d])/, 'Qwen'],
    [/^minimax(?=$|[-._\d])/, 'MiniMax']
  ] as const
  for (const name of parts) {
    const match = families.find(([pattern]) => pattern.test(name))
    if (match) return { hidden, alias, family: match[1] }
  }
  return { hidden, alias, family: '' as const }
}

export function offered<T extends { id: string }>(catalog?: readonly T[]) {
  return catalog?.filter(m => !modelPolicy(m.id).hidden) ?? []
}

// Use a disclosed vendor id for identity. Equal translated labels can
// describe two distinct vendors. Never partition on the account's group name.
export function vendorSections<T extends { id: string; vendor?: string; vendorId?: string }>(
  rows: readonly T[]
) {
  const sections = new Map<string, { key: string; name: string; models: T[] }>()
  for (const row of rows) {
    const declared = row.vendor?.trim()
    const family = modelPolicy(row.id).family
    const declaredFamily = declared ? modelPolicy(declared).family : ''
    const name = family && declaredFamily && family !== declaredFamily ? family : declared || family
    const key = row.vendorId ? 'id:' + row.vendorId : 'name:' + name
    let section = sections.get(key)
    if (!section) {
      section = { key, name, models: [] }
      sections.set(key, section)
    }
    section.models.push(row)
  }
  return [...sections.values()]
}

type FavouriteProfile = {
  groups: { groupId: number; linked?: boolean; paused?: boolean; stale?: boolean }[]
  catalogSequence?: number
  catalogs?: Record<number, { id: string }[]>
  modelMemory?: Record<number, { favourites?: readonly string[] }>
}
type FavouriteApi = {
  employee?: boolean
  rememberModel?: (change: {
    group: number
    model: string
    sequence: number
    favourite: boolean
  }) => Promise<{ result?: FavouriteProfile }>
}

// Serialised alongside the two stock pickers. A star is a local preference
// scoped to the displayed assignment and must never implicitly select a row.
export function modelFavourite(
  api: FavouriteApi | undefined,
  profile: FavouriteProfile | undefined,
  group: number,
  model: string
) {
  const row = profile?.groups?.find(g => g.groupId === group)
  const sequence = profile?.catalogSequence
  if (
    !api?.rememberModel ||
    !row?.linked ||
    row.paused ||
    row.stale ||
    (api.employee && profile?.groups?.length !== 1) ||
    typeof sequence !== 'number' ||
    !Number.isSafeInteger(sequence) ||
    sequence < 0 ||
    !profile?.catalogs?.[group]?.some(m => m.id === model)
  )
    return
  const starred = profile.modelMemory?.[group]?.favourites?.includes(model) === true
  const save = api.rememberModel
  return {
    starred,
    model,
    async toggle() {
      try {
        const reply = await save({ group, model, sequence, favourite: !starred })
        const saved = reply?.result
        return (
          !!saved?.catalogs?.[group]?.some(m => m.id === model) &&
          (saved.modelMemory?.[group]?.favourites?.includes(model) === true) !== starred
        )
      } catch {
        return false
      }
    }
  }
}

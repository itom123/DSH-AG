import { tr } from '../i18n.ts'

// Settings → Tools → Images: what one AG group can do with pictures on this device, and the one
// action that moves it forward. The profile holds the facts: `linked` means AG has opened the
// group for this device, a catalogue key means its models were read in this session, `generation`
// is undefined until the person grants image generation for the group in the browser and lists
// the image models once granted. Loading a group or its catalogue reads model lists only; every
// generated picture still asks for its own confirmation.

// `action`: 'connect' opens the group for this device, 'sync' reads its catalogue again. Neither
// generates or charges anything. Granting image generation has one place, the Image access
// section, so a row only points to it.
export function imageGroupState(group, profile, load) {
  if (load?.busy) return { state: 'loading', tone: 'pending', label: tr('正在载入…') }
  const loaded = Object.hasOwn(profile?.catalogs ?? {}, group.groupId)
  const models = profile?.catalogs?.[group.groupId] ?? []
  const render = group.generation
  const retry = load?.error ? { error: load.error } : {}
  if (group.paused) return { state: 'paused', tone: 'muted', label: tr('分组已暂停') }
  if (!group.linked)
    return group.stale
      ? { state: 'changed', tone: 'muted', label: tr('分组授权已变化，请核对分组和模型。') }
      : {
          state: 'unlinked',
          tone: 'muted',
          label: render?.length ? tr('已授权生图 · 未在本机载入') : tr('未在本机载入'),
          detail: tr('已获授权。首次载入这个分组将为本设备开通访问。'),
          action: 'connect',
          actionLabel: tr('载入分组'),
          ...retry
        }
  if (group.stale)
    return {
      state: 'changed',
      tone: 'muted',
      label: tr('分组授权已变化，请核对分组和模型。'),
      action: 'sync',
      actionLabel: tr('同步'),
      ...retry
    }
  if (!loaded)
    return {
      state: 'unloaded',
      tone: 'muted',
      label: tr('模型目录未载入'),
      action: 'sync',
      actionLabel: tr('载入模型'),
      ...retry
    }
  if (!models.length)
    return {
      state: 'empty',
      tone: 'muted',
      label: tr('此分组没有可用模型'),
      action: 'sync',
      actionLabel: tr('同步'),
      ...retry
    }
  if (!render)
    return {
      state: 'consent',
      tone: 'muted',
      label: tr('未授权生图'),
      detail: tr('如需在此分组生图，请在下方「生图授权」中更新授权，并在浏览器中为它勾选生图。')
    }
  if (!render.length)
    return {
      state: 'none',
      tone: 'muted',
      label: tr('没有生图模型'),
      detail: tr('已授权但没有生图模型时，请联系管理员为此分组开放桌面生图模型。')
    }
  return { state: 'ready', tone: 'ready', label: tr('可生图 · 每张生成前确认') }
}

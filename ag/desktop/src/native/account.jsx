import { tr, dateLocale, language, onLanguageChange } from '../i18n.ts'
import { usageLabel, usageStatus } from '../shared.ts'
import { Favourite } from './models.jsx'
import { vendorSections } from '../model-policy.ts'
import { modelOptions } from '../model-options.ts'
import { suggested } from './session-route.ts'

import { connectors as connectorIcons } from '../../scripts/extension-artwork.mjs'

// One DSH workspace belongs to one assignment. The preload selects the
// edition before the first profile arrives. Never fall back to the personal
// account on a failed read, or adopt another assignment within this page.
function employeeCatalog(api, read, publish, subscribe, current) {
  let assigned, timer, refresh
  let sequence = -1
  function unavailable(reason) {
    clearTimeout(timer)
    publish({ groups: [], catalogs: {}, reason, catalogSequence: sequence })
  }
  function accept(data) {
    if (data?.employee !== true || !Number.isSafeInteger(data.catalogSequence) || data.catalogSequence < 0)
      return unavailable('denied')
    if (data.catalogSequence < sequence) return
    sequence = data.catalogSequence
    const grant = Array.isArray(data.groups) && data.groups.length === 1 && data.groups[0]
    const id = grant?.groupId
    if (
      !Number.isSafeInteger(id) ||
      id <= 0 ||
      (assigned !== undefined && assigned !== id) ||
      (data.selected != null && data.selected !== id) ||
      (data.defaultGroup != null && data.defaultGroup !== id)
    )
      return unavailable('denied')
    assigned = id
    if (grant.paused) return unavailable('paused')
    if (grant.linked !== true) return unavailable('denied')
    const { validUntil, stale } = grant
    if (validUntil != null && !Number.isFinite(validUntil)) return unavailable('unavailable')
    if (stale) return unavailable('changed')
    const rows = data.catalogs?.[id]
    if (!Array.isArray(rows) || !rows.length) return unavailable('missing')
    const ids = new Set(rows.map(row => row?.id))
    if (ids.size !== rows.length || rows.some(row => typeof row?.id !== 'string' || !row.id))
      return unavailable('unavailable')

    const before = current()
    // A locale change can reformat the same quote. Compare only snapshots
    // of this assignment, preserving the notice on repeated publications.
    const changed = new Set(before?.catalogSequence === sequence ? before.changed : [])
    if (before?.language === language() && !before.groups[0]?.needsVerification && !grant.needsVerification) {
      const prior = new Map(before.catalogs[id].map(m => [m.id, m.priceText]))
      for (const m of rows) if (prior.has(m.id) && prior.get(m.id) !== m.priceText) changed.add(m.id)
    }
    const profile = {
      catalogSequence: sequence,
      groups: [grant],
      catalogs: { [id]: rows },
      modelMemory: { [id]: data.modelMemory?.[id] },
      imageShortcut: data.imageShortcut === true,
      language: language(),
      changed
    }
    clearTimeout(timer)
    publish(profile)
    // Retire only the quote while idle. Keep the adopted catalogue and the draft.
    function expire() {
      if (profile !== current()) return
      const remaining = validUntil - Date.now()
      if (remaining <= 0) publish({
        ...profile,
        groups: [{ ...grant, needsVerification: true }],
        catalogs: { [id]: rows.map(row => ({ ...row, pricing: undefined, priceText: undefined })) }
      })
      else timer = setTimeout(expire, Math.min(remaining, 2147483647))
    }
    if (validUntil != null) expire()
  }
  function connect() {
    let active = true
    const off = api.onProfile(data => {
      if (active) accept(data)
    })
    async function load(request) {
      const start = current()
      try {
        const data = await read(request())
        if (active && start === current()) accept(data)
      } catch (error) {
        if (active && start === current() && !start) unavailable('unavailable')
        if (start) throw error
      }
    }
    let pending
    refresh = () =>
      (pending ??= load(() => api.refreshModels()).finally(() => {
        pending = undefined
      }))
    void load(() => api.profile()).catch(() => {})
    return () => {
      active = false
      refresh = undefined
      clearTimeout(timer)
      off()
    }
  }
  function notice(p, directory) {
    if (!p) return tr('正在读取…')
    if (p.reason === 'paused') return tr('分组已暂停')
    if (p.reason === 'denied') return tr('此设备无权使用该分组。')
    if (p.reason === 'missing') return tr('没有可用模型')
    if (p.reason === 'unavailable') return tr('无法读取模型目录，请刷新后重试。')
    const grant = p.groups[0]
    if (p.reason === 'changed') return tr('分组授权已变化，请核对分组和模型。')
    if (!directory) return ''
    const route = directory.current
    if (route && route.provider !== 'ag-' + grant.groupId) return tr('此设备无权使用该分组。')
    if (route && !p.catalogs[grant.groupId].some(m => m.id === route.model))
      return tr('原模型已不在当前目录中。请为本次会话选择其他模型。')
    if (!route || directory.routable === false) return tr('当前会话没有可用的模型，请重新选择。')
    return ''
  }
  return { connect, subscribe, current, notice, refresh: () => refresh?.() }
}

const paths = {
  ...connectorIcons,
  art: 'M3 4H21V20H3ZM4 17L10 11L16 17M13 14L16 11L21 16M15 7H17V9H15Z',
  compare: 'M3 4H9V20H3ZM15 4H21V20H15ZM12 3V21',
  tools: 'M3 3H10V10H3ZM14 14H21V21H14ZM3 14H10V21H3ZM14 6.5H21M17.5 3V10',
  terminal: 'M3 5H21V19H3ZM7 9L10 12L7 15M13 15H17',
  key: 'M3 8H10V16H3ZM10 12H21M17 12V16M20 12V15',
  link: 'M9 6L12 3H21V12L18 15M6 9L3 12V21H12L15 18M8 16L16 8',
  search: 'M4 4H15V15H4ZM15 15L21 21',
  unlink: 'M5 10L3 12V21H12L14 19M10 5L12 3H21V12L19 14M4 4L20 20',
  check: 'M4 12L10 18L20 6',
  plot: 'M3 3V21H21M7 16V11H10V16ZM15 16V5H18V16Z',
  expand: 'M3 9V3H9M15 3H21V9M21 15V21H15M9 21H3V15',
  sessions: 'M3 3H17V13H9L5 17V13H3ZM10 17H16L20 21V17H22V8H20',
  pin: 'M7 3H17L15 7V11L19 15H5L9 11V7L7 3ZM12 15V22',
  unpin: 'M5 3L21 19M4 15H16M8 11L4 15M12 15V22M11 3H18L16 8V10',
  fork: 'M5 20V4M5 12H13L20 5M13 5H20V12',
  send: 'M4 4L21 12L4 20V15L12 12L4 9Z',
  inbox: 'M3 13V20H21V13M12 3V14M7 9L12 14L17 9',
  context: 'M8 4H3V20H8M16 4H21V20H16M7 12H17M12 9V15',
  effort: 'M3 17H8V12H14V7H21M3 7H7M17 17H21',
  user: 'M8 3H16V11H8ZM4 21V18L7 15H17L20 18V21',
  group: 'm12 3 10 5-10 5L2 8 12 3Zm-10 9 10 5 10-5M2 16l10 5 10-5',
  graph: 'M3 3H9V9H3ZM3 15H9V21H3ZM15 9H21V15H15ZM9 6H12V18H9M12 12H15',
  memory: 'M12 6L8 4H2V19H8L12 21L16 19H22V4H16L12 6V21',
  settings: 'M3 7H7M7 4H12V10H7ZM12 7H21M3 17H13M13 14H18V20H13ZM18 17H21',
  close: 'M5 5l14 14M19 5 5 19',
  refresh: 'M20 9L15 4H7L3 9V11M20 3V9H14M4 15L9 20H17L21 15V13M4 21V15H10',
  external: 'M13 4H20V11M20 4L9 15M10 6H4V20H18V14',
  down: 'm6 9 6 6 6-6',
  back: 'm14 6-6 6 6 6',
  stop: 'M5 5h14v14H5z',
  add: 'M12 4v16M4 12h16'
}
export const money = (value, precise = false) =>
  !Number.isFinite(value)
    ? '—'
    : !precise && value > 0 && value < 0.01
      ? '<$0.01'
      : '$' +
        Number(value).toLocaleString('en-US', {
          minimumFractionDigits: 2,
          maximumFractionDigits: precise ? 10 : 2
        })
const count = value => (Number.isFinite(value) ? value.toLocaleString('en-US') : '—')
const date = value =>
  value == null
    ? '—'
    : new Date(value).toLocaleString(dateLocale(), { dateStyle: 'medium', timeStyle: 'short' })
export function balance(usage, precise = false) {
  return { label: usageLabel(usage), amount: usageStatus(usage) ?? money(usage?.remaining, precise) }
}
// A balance is shared across all metered access groups. Never add or
// duplicate amounts from different group usage responses, including a plan.
export function sidebarUsage(p) {
  if (!p || p.hideSidebarUsage) return []
  const recent = Object.entries(p.usage)
    .filter(([id, usage]) => usage && p.groups.some(g => g.groupId === Number(id) && g.linked))
    .sort(([, a], [, b]) => b.at - a.at)
  const account = recent.find(([, u]) => u.kind === 'balance')
  const plan =
    [p.defaultGroup, p.selected]
      .map(id => recent.find(([key, u]) => Number(key) === id && u.kind !== 'balance'))
      .find(Boolean) ??
    recent.find(([, u]) => u.kind !== 'balance')
  return [account, plan].filter(Boolean).map(([id, u]) => {
    const group = p.groups.find(g => g.groupId === Number(id))
    const title = u.kind === 'balance' ? '' : u.plan || group?.group || ''
    return {
      ...balance(u),
      hint: [title, balance(u, true).label, balance(u, true).amount].filter(Boolean).join(' ')
    }
  })
}
export function account(React, api, read, onProfile) {
  const { createElement: h, useEffect, useState, useRef, useSyncExternalStore } = React
  const Icon = ({ name, size = 16 }) => (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinejoin="miter"
      strokeLinecap="square"
      fill="none"
      data-ag-icon={name}
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  )
  let latest = null,
    version = 0
  const subscribers = new Set()
  const publish = data => {
    if (data) {
      if (data.catalogSequence < latest?.catalogSequence) return
      version++
      latest = data
      for (const update of subscribers) update()
      onProfile?.()
    }
  }
  const subscribe = fn => {
    subscribers.add(fn)
    return () => subscribers.delete(fn)
  }
  const useProfile = () => {
    useSyncExternalStore(onLanguageChange, language)
    return useSyncExternalStore(subscribe, () => latest)
  }
  const syncing = new Map()
  const catalog = {
    subscribe, current: () => latest,
    sync(group, active = () => true) {
      if (!syncing.has(group)) {
        const start = latest
        // A linked wallet can be absent from this session's loaded catalogues.
        // Only a direct user action may load it. An empty array is already loaded.
        const grant = group === undefined ? undefined : start?.groups.find(g => g.groupId === group)
        const load = grant?.linked && !grant.paused && !grant.stale && !grant.needsVerification &&
          !Object.hasOwn(start.catalogs, group)
        const pending = read(load ? api.connect(group) : api.refreshModels(group)).then(snapshot => {
          if (active() && start === latest) publish(snapshot)
          return latest
        }).finally(() => syncing.delete(group))
        syncing.set(group, pending)
      }
      return syncing.get(group)
    }
  }
  if (api.employee === true) {
    const employee = employeeCatalog(api, read, publish, subscribe, () => latest)
    return { Icon, useProfile, catalog, employee, connect: employee.connect }
  }
  // Native Appearance owns the setting while the workbench is open. Keep
  // the OS caption buttons and AG's account/launch window in the same mode.
  const connect = ctx => {
    let syncing = false,
      pending = 0,
      initialized = false,
      disposed = false
    function acceptTheme(data) {
      const theme = data?.theme
      if (!theme || disposed || pending) return
      initialized = true
      if (ctx.theme.getTheme().preference === theme) return
      syncing = true
      try {
        ctx.theme.setTheme(theme)
      } finally {
        syncing = false
      }
    }
    const off = ctx.on('theme/change', () => {
      const { preference } = ctx.theme.getTheme()
      if (!initialized || syncing || disposed || !['light', 'dark', 'system'].includes(preference)) return
      if (!pending && preference === latest?.theme) return
      pending++
      void read(api.theme(preference))
        .catch(() => {})
        .finally(() => {
          pending--
          if (!pending && !disposed)
            void read(api.profile())
              .then(acceptTheme)
              .catch(() => {})
        })
    })
    const remove = api.onProfile(data => {
      publish(data)
      acceptTheme(data)
    })
    const start = version
    void read(api.profile())
      .then(snapshot => {
        if (version === start) {
          publish(snapshot)
          acceptTheme(snapshot)
        }
      })
      .catch(() => {})
    return () => {
      disposed = true
      off()
      remove()
    }
  }
  function Launcher({ wide, settingsOpen, openSettings, settingsShortcut }) {
    useEffect(() => {
      const tools = () => openSettings('ag-tools')
      window.addEventListener('ag-show-tools', tools)
      return () => window.removeEventListener('ag-show-tools', tools)
    }, [openSettings])
    const p = useProfile()
    const entries = sidebarUsage(p)
    const name = p?.name ?? 'AG_>'
    return (
      <section
        className={'ag-launcher' + (wide ? '' : ' rail')}
        data-lines={entries.length}
        aria-label={tr('AG 账户和设置')}
      >
        <button
          type="button"
          className="ag-account"
          aria-label={tr('AG 账户 · ') + name}
          aria-description={entries.map(row => row.hint).join(' · ') || undefined}
          title={[name, ...entries.map(row => row.hint)].join(' · ')}
          onClick={() => openSettings('ag-account')}
        >
          <span className="ag-avatar" aria-hidden="true">
            {Array.from(name)[0]?.toUpperCase()}
          </span>
          {wide && (
            <span className="ag-account-label">
              <strong>{name}</strong>
              {entries.map(({ label, amount, hint }) => (
                <span key={label} title={hint}>
                  <span>{label}</span> <bdi>{amount}</bdi>
                </span>
              ))}
              {!entries.length && <span>{p?.hideSidebarUsage ? tr('AG 账户') : tr('等待同步')}</span>}
            </span>
          )}
        </button>
        <button
          type="button"
          title={tr('设置')}
          aria-label={tr('设置')}
          aria-haspopup="dialog"
          aria-expanded={settingsOpen}
          aria-keyshortcuts={settingsShortcut?.aria}
          onClick={() => openSettings()}
        >
          <Icon name="settings" size={18} />
        </button>
      </section>
    )
  }
  function Selector({ profile: p, session, isOpen = () => true, onSelect, onClose, children }) {
    // VI-00110. Only a first choice may use a suggestion. A saved ID that
    // disappeared is never permission to preselect the first available row.
    const expired = g => g?.stale === true
    const unquoted = g => g?.needsVerification || (g?.validUntil != null && g.validUntil <= Date.now())
    const previous = (profile, group) =>
      group === session?.group
        ? session?.model
        : ((session ? profile.modelMemory?.[group]?.selected : profile.preferred?.[group]) ??
            profile.modelMemory?.[group]?.selected ?? profile.preferred?.[group] ??
            (profile.selected === group ? profile.model : undefined))
    const propose = (profile, group) => {
      if (group === session?.group && session?.withdrawn) return ''
      const prior = previous(profile, group)
      if (prior) return prior
      return suggested(profile, group)
    }
    // null awaits a first catalogue. An empty string is a withdrawn choice
    // and must stay empty even on subsequent syncs until the user picks.
    const initial = group => {
      const g = p.groups.find(item => item.groupId === group)
      if (g?.paused) return { group, model: '' }
      if (expired(g)) return { group, model: previous(p, group) ?? '' }
      return { group, model: g?.linked && p.catalogs[group]?.length ? propose(p, group) : null }
    }
    const [choice, choose] = useState(() => initial(session?.group ?? p.defaultGroup))
    const [busy, setBusy] = useState(false),
      [message, say] = useState('')
    const resolve = profile => {
      const selected = profile.groups.find(g => g.groupId === choice.group)
      const group = selected?.groupId ?? ''
      const stale = expired(selected)
      const available = selected?.linked && !selected.paused && !stale
      const { options: models, retained, chatOnly } = modelOptions(
        available ? profile.catalogs[group] : [], 'tools', choice.model || choice.retained || undefined, language()
      )
      const entry = models.find(m => m.id === choice.model)
      return { selected, group, models, model: entry?.id ?? '', entry, stale, profile, retained, chatOnly }
    }
    const { selected, group, models, model, entry, stale, retained, chatOnly } = resolve(p)
    const label = m => m.detail ? m.name + ' · ' + m.detail : m.name
    const unavailable = stale || selected?.paused
    // A stale publication may have already removed the whole catalogue.
    // Keep the original ID as text only, never as an option value or quote.
    const prior = selected?.linked && (choice.model || choice.retained || previous(p, group))
    const contextLabel = retained ? label(retained) : prior || undefined
    const warning = selected?.paused ? tr('分组已暂停') : stale ? tr('分组授权已变化，请核对分组和模型。') : ''
    const live = useRef(null)
    React.useLayoutEffect(() => {
      const entry = { choice, unsubscribe: null }
      live.current = entry
      return () => {
        entry.unsubscribe?.()
        live.current = null
      }
    }, [choice])
    const active = () => live.current?.choice === choice && isOpen()
    const ready = () => active() && !live.current.unsubscribe && !busy && p === latest
    const pick = next => {
      live.current = null
      choose(next)
      say('')
    }
    // Drop withdrawn choices before the browser can paint option zero. Even
    // if the group comes back, picking a replacement is an explicit action.
    const recoverable = selected?.needsVerification && !stale && selected.linked && !selected.paused && p.modelMemory?.[group]?.models?.some(m => m.id === choice.model)
    if (group !== choice.group || (choice.model && !model && !recoverable)) {
      choose({ group, model, retained: group === choice.group ? choice.model : undefined })
      say('')
    }
    const run = async fn => {
      if (!ready() || !selected) return
      const action = live.current
      // An equivalent publication is harmless. Observe every withdrawal,
      // including a regrant batched into the same React render.
      const current = () => {
        if (live.current !== action || !isOpen()) return
        const next = resolve(latest)
        if (next.group === group && next.model === model &&
            (!model || ((next.selected?.needsVerification || selected.needsVerification || next.entry?.priceText === entry.priceText) &&
              next.entry?.vendorId === entry.vendorId &&
              next.entry?.context === entry.context && next.entry?.cap === entry.cap))) return next
        pick({ group: next.group, model: '', retained: next.group === group ? model : undefined })
      }
      // Lock synchronously, including a second click before the busy render.
      action.unsubscribe = subscribe(current)
      setBusy(true)
      say('')
      try {
        await fn(current)
      } catch (e) {
        if (current()) say(e.message)
      } finally {
        action.unsubscribe()
        action.unsubscribe = null
        setBusy(false)
      }
    }
    const change = value => {
      if (ready() && p.groups.some(g => g.groupId === value)) pick(initial(value))
    }
    // A profile event (including connect's own publication) can precede
    // the reply. Never publish an older grant over that newer snapshot.
    const update = async request => {
      const snapshot = await read(request)
      if (active() && p === latest) publish(snapshot)
    }
    const refresh = () =>
      run(async current => {
        if (selected.paused || (!selected.linked && selected.stale)) return
        if (selected.linked && api.refreshModels) await catalog.sync(group, active)
        else await update(api.connect(group))
        const next = current()
        if (!next?.selected?.linked || next.stale || next.selected.paused) return
        const count = next.models.length
        if (choice.model === null && count) pick({ group, model: propose(latest, group) })
        say(tr('可用模型') + ' · ' + count)
      })
    const commit = () =>
      run(async current => {
        if (!model || !current()) return
        if (onSelect) {
          await onSelect(group, model, current)
          if (current()) onClose()
        } else {
          await update(api.setDefault(group, model))
          if (current() && latest.defaultGroup === group && latest.preferred?.[group] === model)
            say(tr('已设为新会话默认值。现有会话保持原选择。'))
        }
      })
    return (
      <section className="ag-selector" aria-busy={busy}>
        <div className="ag-fields">
          <label>
            {tr('分组')}
            <select
              value={group}
              title={selected?.group}
              onChange={e => change(Number(e.target.value))}
              disabled={busy || !p.groups.length}
            >
              {!selected && (
                <option value="" disabled>
                  {tr('选择分组')}
                </option>
              )}
              {p.groups.map(g => (
                <option value={g.groupId} key={g.groupId}>
                  {g.group}
                </option>
              ))}
            </select>
          </label>
          <label>
            {tr('模型')}
            <select
              value={model}
              title={entry?.id || contextLabel}
              disabled={busy || !models.length}
              onChange={e => {
                if (ready() && !expired(selected) && models.some(m => m.id === e.target.value))
                  pick({ group, model: e.target.value })
              }}
            >
              {!selected && <option value="">—</option>}
              {selected && !models.length && (
                <option value="" disabled>
                  {contextLabel ?? (chatOnly.length ? tr('仅对话') : selected.linked && p.catalogs[group] ? tr('没有可选模型') : tr('请先载入模型'))}
                </option>
              )}
              {!!models.length && !model && (
                <option value="" disabled>
                  {contextLabel && retained ? contextLabel : tr('请选择模型')}
                </option>
              )}
              {vendorSections(models).map(section => (
                <optgroup label={section.name || tr('其他模型')} key={section.key}>
                  {section.models.map(m => (
                    <option value={m.id} key={m.id}>
                      {p.modelMemory?.[group]?.favourites?.includes(m.id) ? '★ ' : ''}{label(m)}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </label>
        </div>
        {!selected && (
          <p role="status">{p.groups.length ? tr('分组已失效，请重新选择。') : tr('没有已授权的分组。')}</p>
        )}
        {entry && (
          <div className="ag-unit-price" role="note">
            <bdi className="ag-choice-label" title={entry.id}>{label(entry)}</bdi>
            <bdi>{entry.brandName}</bdi>
            {api.rememberModel && <Favourite React={React} api={api} profile={p} group={group} model={entry.id} />}
            {entry.priceText && !unquoted(selected) ? (
              <>
                <span>{tr('单价')}</span>
                <bdi>{entry.priceText}</bdi>
              </>
            ) : (
              tr('暂无单价。费用以分组账单为准。')
            )}
          </div>
        )}
        {retained && !warning && (
          <p className="ag-route-note" role="status"><bdi>{label(retained)}</bdi> · {retained.reason}</p>
        )}
        {warning && (group !== session?.group || warning !== session?.guidance) && (
          <p className="ag-route-note" role="status">
            {warning}
          </p>
        )}
        {selected && !selected.linked && !unavailable && (
          <p>{tr('已获授权。首次载入这个分组将为本设备开通访问。')}</p>
        )}
        {!!selected?.linked && !unavailable && !models.length && !chatOnly.length && (
          <p>
            {p.catalogs[group]
              ? tr('这个分组当前没有可选的对话模型。请同步或选择其他分组。')
              : tr('载入后可在原生模型菜单和指挥画布中使用此分组。')}
          </p>
        )}
        <div className="ag-controls">
          <button type="button" onClick={refresh} disabled={busy || !selected}>
            <Icon name="refresh" />
            {!selected?.linked || !p.catalogs[group] ? tr('载入模型') : tr('同步')}
          </button>
          <button type="button" className="ag-primary" disabled={busy || !model} onClick={commit}>
            {session ? tr('应用到当前会话') : tr('设为默认')}
          </button>
        </div>
        {selected && (busy || message) && <p role="status">{busy ? tr('正在同步…') : message}</p>}
        {!!chatOnly.length && (
          <div className="ag-chat-only" role="note">
            <p>{language() === 'zh'
              ? '仅对话。以下模型的工具调用尚未验证，不能用于本工作台。'
              : 'Chat only. Tool calls are unverified for these models. This workspace requires tools.'}</p>
            <p>{language() === 'zh'
              ? '如需单独对话，请到「设置 → AG_> 账户 → 账户与用量 → 打开历史任务」，在「新任务」的本次会话权限中应用「仅对话」，再选择分组和模型。当前会话的草稿不会带入新任务。'
              : 'For a separate chat, go to Settings → AG_> Account → Account and usage → Open task history. In New task, apply Chat only under Session permissions, then choose the group and model. The new task does not copy your current draft.'}</p>
            {vendorSections(chatOnly).map(section => (
              <div key={section.key}>
                <strong>{section.name}</strong>
                {section.models.map(m => (
                  <div key={m.id}>
                    <bdi title={m.id}>{label(m)}</bdi>
                    {' · '}<bdi>{m.priceText && !unquoted(selected) ? m.priceText : tr('暂无单价。费用以分组账单为准。')}</bdi>
                  </div>
                ))}
              </div>
            ))}
          </div>
        )}
        {selected?.linked && children?.(group)}
      </section>
    )
  }
  function DeviceSettings() {
    const [record, setRecord] = useState()
    const [note, setNote] = useState('')
    const [paused, setPaused] = useState([])
    const [busy, setBusy] = useState(false)
    const [problem, say] = useState('')
    const [saved, setSaved] = useState(false)
    const alive = useRef(false)
    const pending = useRef(false)
    const load = async (save = false, register = false) => {
      if (pending.current) return
      pending.current = true
      say('')
      setSaved(false)
      setBusy(true)
      try {
        const data = await read(
          register
            ? api.registerDevice()
            : save
              ? api.setDevice(note.trim(), paused, record.revision)
              : api.device()
        )
        if (!alive.current) return
        setRecord(data)
        setNote(data.note)
        setPaused(data.keys.filter(k => k.paused).map(k => k.groupId))
        setSaved(save)
      } catch (e) {
        if (alive.current) say(e.message)
      } finally {
        pending.current = false
        if (alive.current) setBusy(false)
      }
    }
    useEffect(() => {
      alive.current = true
      void load()
      return () => {
        alive.current = false
      }
    }, [])
    const warning = problem && <p role="alert">{problem}</p>
    if (!record)
      return (
        <section className="ag-device" aria-busy={busy}>
          {warning || <p role="status">{tr('正在读取设备…')}</p>}
          {problem && (
            <button type="button" onClick={() => void load()}>
              {tr('重试')}
            </button>
          )}
        </section>
      )
    const changed =
      !!record.localOnly ||
      note.trim() !== record.note ||
      record.keys.some(k => k.paused !== paused.includes(k.groupId))
    const origin = record.remote ? (record.managed ? tr('主管分配') : tr('AG 已登记')) : tr('仅本机')
    return (
      <section className="ag-device" aria-busy={busy}>
        <div className="ag-device-list" role="region" aria-label={tr('设备与密钥详情')} tabIndex={0}>
          <div className="ag-line">
            <h3>{tr('这台设备')}</h3>
            <span className="ag-origin" role="status">
              {origin}
              {saved ? (record.remote ? tr(' · 已同步') : tr(' · 已保存')) : ''}
            </span>
          </div>
          <div className="ag-fields ag-identifiers">
            <label>
              {tr('设备代号')}
              <input
                type="text"
                readOnly
                dir="ltr"
                spellCheck={false}
                aria-label={tr('设备代号')}
                value={record.id}
                title={record.id}
                onFocus={e => e.target.select()}
              />
            </label>
            <label>
              {tr('设备备注')}
              <input
                type="text"
                dir="auto"
                autoComplete="off"
                maxLength={48}
                spellCheck={false}
                disabled={busy}
                value={note}
                placeholder={tr('例如，工作室电脑')}
                onChange={e => {
                  setNote(e.target.value)
                  setSaved(false)
                }}
              />
            </label>
          </div>
          <p>
            {record.remote
              ? record.managed
                ? tr('可用密钥由主管指定，切换分组时使用对应密钥。')
                : tr('此代号用于主管核对，备注仅属于当前 AG 账户。')
              : tr('当前授权未接入主管管理。备注和暂停设置仅保存在这台设备上。')}
          </p>
          {record.canRegister && (
            <button
              type="button"
              disabled={busy || changed}
              onClick={() => void load(false, true)}
              title={tr('将本机代号登记到当前账户，无需再次登录。')}
            >
              {tr('登记本机')}
            </button>
          )}
          {record.localOnly && (
            <p role="status">
              {tr('已保留这台设备的本地设置。保存后，备注和当前分组的暂停状态将同步至 AG。')}
            </p>
          )}
          <div className="ag-line ag-key-head">
            <h3>{tr('分组与密钥')}</h3>
            <span>{tr('允许模型请求')}</span>
          </div>
          <ul className="ag-dev-keys">
            {record.keys.map(k => (
              <li key={k.groupId}>
                <label>
                  <span>
                    <strong dir="auto">{k.group}</strong>
                    <span dir="auto">
                      {k.keyId ? [k.name, '#' + k.keyId].filter(Boolean).join(' · ') : tr('首次使用时建立')}
                    </span>
                  </span>
                  <input
                    type="checkbox"
                    checked={!paused.includes(k.groupId)}
                    disabled={busy}
                    aria-label={tr('允许 {group} 的模型请求').replace('{group}', () => k.group)}
                    onChange={e => {
                      setPaused(
                        e.target.checked ? paused.filter(id => id !== k.groupId) : [...paused, k.groupId]
                      )
                      setSaved(false)
                    }}
                  />
                </label>
              </li>
            ))}
          </ul>
          <p>{tr('取消勾选后，本机将暂停该分组的新模型请求，仍可查看目录和用量。不会删除站内密钥。')}</p>
        </div>
        {warning}
        <div className="ag-controls ag-device-actions">
          <button type="button" disabled={busy} onClick={() => void load()}>
            <Icon name="refresh" size={14} />
            {changed ? tr('放弃更改') : tr('刷新')}
          </button>
          <button
            type="button"
            className="ag-primary"
            disabled={busy || !changed || Array.from(note.trim()).length > 48}
            onClick={() => void load(true)}
          >
            {tr('保存更改')}
          </button>
        </div>
      </section>
    )
  }
  function AccountSettings({ close }) {
    const [device, setDevice] = useState(false)
    const p = useProfile()
    const [confirm, setConfirm] = useState(false),
      [error, say] = useState('')
    if (!p) return <div className="ag-settings">{tr('正在读取 AG 账户…')}</div>
    const first = p.groups.find(g => g.groupId === p.defaultGroup)
    const invoke = async op => {
      try {
        say('')
        await read(op())
      } catch (e) {
        say(e.message)
      }
    }
    return (
      <div className="ag-settings ag-account-settings">
        <h2>{tr('AG_> 账户')}</h2>
        <div className="ag-account-pages" role="group" aria-label={tr('账户设置')}>
          <button type="button" aria-pressed={!device} onClick={() => setDevice(false)}>
            {tr('账户与用量')}
          </button>
          <button type="button" aria-pressed={device} onClick={() => setDevice(true)}>
            {tr('设备与密钥')}
          </button>
        </div>
        {device ? (
          <DeviceSettings />
        ) : (
          <div className="ag-account-main">
            {(p.renewalChoice || p.renewalCancellation) && (
              <button type="button" onClick={() => window.dispatchEvent(new Event('ag-show-visuals'))}>
                {p.renewalCancellation === 'cancelCleanup'
                  ? tr('重试清理')
                  : p.renewalCancellation
                    ? tr('重试取消')
                    : tr('查看生图授权更新')}
              </button>
            )}
            <div className="ag-who">
              <span className="ag-avatar" aria-hidden="true">{Array.from(p.name)[0]?.toUpperCase()}</span>
              <div>
                <strong>{p.name}</strong>
                <p>
                  {tr('设备授权至')} {date(p.expires)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => invoke(api.openProfile)}
                title={tr('在 AG 网站管理个人资料')}
              >
                {tr('个人资料')}
                <Icon name="external" size={14} />
              </button>
            </div>
            <label className="ag-privacy">
              <input
                type="checkbox"
                checked={!p.hideSidebarUsage}
                onChange={e => {
                  const hidden = !e.target.checked
                  void invoke(() => api.hideSidebarUsage(hidden))
                }}
              />
              {tr('在侧栏显示余额与额度')}
            </label>
            <h3>{tr('新会话默认值')}</h3>
            <p>
              {tr('当前分组 ·')} {first?.group ?? tr('不可用分组')}
              {tr('。按量调用共用账户余额。')}
            </p>
            <Selector profile={p}>
              {group => {
                const usage = p.usage[group]
                if (!usage) return <p className="ag-usage-missing">{tr('暂无用量数据。')}</p>
                const exact = balance(usage, true)
                return (
                  <section className="ag-usage">
                    <div className="ag-line">
                      <h3>{exact.label}</h3>
                      <strong dir="auto">{exact.amount}</strong>
                    </div>
                    {usage.plan && <p>{usage.plan}</p>}
                    {usage.windows.map(w => (
                      <div key={w.name} className="ag-window">
                        <p>
                          {w.name}
                          {tr('已用')} {money(w.used, true)} / {money(w.limit, true)}
                        </p>
                        <progress aria-label={w.name} value={w.used} max={w.limit} />
                      </div>
                    ))}
                    <div className="ag-line ag-device-heading">
                      <h3>
                        {tr('用量明细 ·')} {p.groups.find(g => g.groupId === group)?.group}
                      </h3>
                      <button
                        type="button"
                        onClick={() => invoke(api.manage)}
                        title={tr('在 AG 网站查看用量明细')}
                      >
                        {tr('站内用量')}
                        <Icon name="external" size={14} />
                      </button>
                    </div>
                    <dl>
                      {[
                        [tr('今日请求'), count(usage.today)],
                        [tr('累计请求'), count(usage.requests)],
                        [tr('累计 Token'), count(usage.tokens)],
                        [tr('累计费用'), money(usage.cost, true)]
                      ].map(([label, value]) => (
                        <div key={label}>
                          <dt>{label}</dt>
                          <dd>{value}</dd>
                        </div>
                      ))}
                    </dl>
                    <p>
                      {tr('按当前密钥统计 ·')} {date(usage.at)} {tr('更新 · 以站内账单为准')}
                    </p>
                  </section>
                )
              }}
            </Selector>
            <section className="ag-foot">
              <div>
                <h3>{tr('本机历史任务')}</h3>
                <p>{tr('查看旧版对话、导出文件或更换启动工作区。')}</p>
              </div>
              <button
                type="button"
                onClick={() =>
                  invoke(async () => {
                    const reply = await api.archive()
                    if (!reply.error) close?.()
                    return reply
                  })
                }
              >
                {tr('打开历史任务')}
              </button>
            </section>
            {error && <p role="alert">{error}</p>}
            <section className="ag-foot">
              <p>
                {confirm
                  ? tr(
                      '退出会停止任务、尝试清除未发送的草稿，并请求撤销本机所有分组的授权。此账户已保存的工作台会话及其中的反馈会留在本机。'
                    )
                  : tr('这台设备会记住登录，直到授权过期或被撤销。')}
              </p>
              {confirm && (
                <button type="button" onClick={() => setConfirm(false)}>
                  {tr('取消')}
                </button>
              )}
              <button
                type="button"
                className={confirm ? 'ag-primary' : ''}
                onClick={() => (confirm ? invoke(api.logout) : setConfirm(true))}
              >
                {confirm ? tr('确认退出并撤销') : tr('退出 AG')}
              </button>
            </section>
          </div>
        )}
      </div>
    )
  }
  function RoutingSettings() {
    const p = useProfile()
    const [pending, setPending] = useState(false)
    const [feedback, setFeedback] = useState('')
    const [error, setError] = useState('')
    const [draft, setDraft] = useState(null)
    if (!p) return null
    const routes = draft ?? p.routes
    const change = (kind, id) => {
      setDraft({ ...routes, [kind]: id })
      setFeedback('')
      setError('')
    }
    const apply = async () => {
      setPending(true)
      try {
        publish(await read(api.setRoutes(routes)))
        setDraft(null)
        setFeedback(tr('已保存，下一次 /ag-auto 将按此设置匹配。'))
      } catch (e) {
        setError(e.message)
      } finally {
        setPending(false)
      }
    }
    return (
      <div className="ag-settings ag-director">
        <h2>{tr('指挥模式')}</h2>
        <section>
          <h3>{tr('自动匹配')}</h3>
          <p>
            {tr('输入')} <code>/ag-auto</code>{' '}
            {tr('和任务，按本轮文字匹配。运行前确认分组、模型与请求上限。')}
          </p>
          <div className="ag-fields">
            {[
              ['review', tr('起草与复核'), tr('适用于一般任务')],
              ['compare', tr('双方案比较'), tr('识别「对比」「权衡」等词')]
            ].map(([kind, label, hint]) => (
              <label key={kind}>
                {label}
                <select
                  aria-label={label + tr('布局')}
                  value={routes[kind] ?? ''}
                  disabled={pending}
                  onChange={e => change(kind, e.target.value)}
                >
                  <option value="">{tr('内置 · 当前分组')}</option>
                  {p.layouts.map(t => (
                    <option key={t.id} value={t.id}>
                      {t.name} · {t.count} {tr('步', t.count)}
                    </option>
                  ))}
                </select>
                <small>{hint}</small>
              </label>
            ))}
          </div>
          <p>{tr('内置布局沿用会话分组。自定义布局按各节点的分组和模型运行。')}</p>
          <div className="ag-controls">
            <button className="ag-primary" type="button" onClick={apply} disabled={!draft || pending}>
              {pending ? tr('正在保存…') : tr('保存匹配规则')}
            </button>
          </div>
          {feedback && <p role="status">{feedback}</p>}
          {error && <p role="alert">{error}</p>}
        </section>
        <section>
          <h3>{tr('使用会话画布')}</h3>
          <p>
            {tr('输入')} <code>/ag</code> {tr('运行会话中保存的画布。可在「指挥画布」中编辑和复用布局。')}
          </p>
          <p>{tr('自动匹配在本地完成，不读取附件，不调用模型，也不改动手动画布。')}</p>
        </section>
      </div>
    )
  }
  function GroupDialog({ profile, session, isOpen, onClose, onSelect }) {
    const ref = useRef(null)
    useEffect(() => {
      const dialog = ref.current
      dialog.showModal()
      return () => dialog.close()
    }, [])
    return (
      <dialog
        ref={ref}
        className="ag-group-popover"
        aria-label={tr('本次会话的分组和模型')}
        onCancel={onClose}
      >
        <header>
          <h2>{tr('本次会话')}</h2>
          <button type="button" aria-label={tr('关闭')} onClick={onClose}>
            <Icon name="close" />
          </button>
        </header>
        {session.guidance ? (
          <p role="note" className="ag-route-note">
            {session.guidance} {tr('应用前不会切换。')}
          </p>
        ) : (
          <p>{tr('仅切换当前会话。新会话默认值可在 AG 账户中调整。')}</p>
        )}
        <Selector profile={profile} session={session} isOpen={isOpen} onClose={onClose} onSelect={onSelect}>
          {group => {
            const usage = profile.usage[group]
            if (!usage) return <p className="ag-usage-missing">{tr('暂无用量数据。')}</p>
            const { amount, label } = balance(usage, true)
            return (
              <p className="ag-group-balance">
                {label} <bdi>{amount}</bdi>
                {usage.plan ? ' · ' + usage.plan : ''}
              </p>
            )
          }}
        </Selector>
      </dialog>
    )
  }
  return { Launcher, AccountSettings, RoutingSettings, GroupDialog, Icon, useProfile, catalog, connect }
}

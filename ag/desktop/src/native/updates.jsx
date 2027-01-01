import { tr } from '../i18n.ts'

const phases = {
  disabled: '此构建暂不提供更新。',
  idle: '自动检查 AG_> 更新。',
  checking: '正在检查 AG_> 更新…',
  offered: '有可用的 AG_> 更新。',
  confirmed: '已同意更新，正在准备下载…',
  deferred: '等待运行中的工作与保存完成。',
  connecting: '正在连接更新服务…',
  downloading: '正在下载已验证的 AG_> 更新…',
  ready: '已就绪。正常退出 AG_> 后升级，将先完成工作与保存。',
  'await-exit': '等待 AG_> 安全退出。',
  rechecking: '安装前重新验证最新发布…',
  delivered: '请在系统安装器中继续。',
  'restart-required': '安装完成，正在验证重新启动…',
  'recovery-required': '安装状态需要核验。请联系支持后再尝试。',
  updated: 'AG_> 已更新并验证重新启动。',
  stopped: '更新不可用或已停止，可重新检查。',
  cancelled: '已取消更新。'
}
// A result that says more than the phase it arrives in.
const codes = {
  none: 'AG_> 已是最新版本。',
  current: 'AG_> 已是最新版本。',
  'rolled-back': '已核验恢复至先前版本。',
  withdrawn: '此更新已撤回。'
}
const editions = { managed: '员工版', personal: '个人版' }
const modes = { development: '开发构建', review: '验收构建' }

/** The installed AG release, from the attributes the preload sets on the page. */
export function releaseText(root = document.documentElement) {
  const { agVersion, agEdition, agMode, agBuild } = root.dataset
  return [
    'AG Desktop',
    Object.hasOwn(editions, agEdition) && tr(editions[agEdition]),
    Object.hasOwn(modes, agMode) && tr(modes[agMode]),
    agVersion || tr('版本未知'),
    agBuild ? tr('构建标识 ') + agBuild : tr('构建标识未知')
  ]
    .filter(Boolean)
    .join(' · ')
}

/**
 * AG's version and updates in place of DSH's version row. The desktop owns its
 * installed version: DSH's own updater has no bridge here (scripts/bridges.mjs).
 */
export function installUpdates(ctx, React, api, { Button }) {
  const { createElement: h, useEffect, useState, useSyncExternalStore } = React
  const updates = api.updates
  function Updates() {
    const installed = useSyncExternalStore(
      listener => {
        window.addEventListener('ag-release-label', listener)
        return () => window.removeEventListener('ag-release-label', listener)
      },
      () => releaseText()
    )
    const [state, setState] = useState({ phase: 'disabled' })
    const [pending, setPending] = useState(false)
    useEffect(() => {
      if (!updates) return
      let current = true,
        seen = 0
      const off = updates.watch(value => {
        ++seen
        if (current) setState(value)
      })
      const since = seen
      updates
        .read()
        .then(value => {
          // A notification that arrived meanwhile is newer than this reply.
          if (current && since === seen) setState(value)
        })
        .catch(() => {})
      return () => {
        current = false
        off()
      }
    }, [])
    const act = (op, ...token) => {
      if (pending) return
      setPending(true)
      // Notifications are authoritative; a late reply may be older.
      updates[op](...token)
        .catch(() => setState({ phase: 'stopped', code: 'broker-unavailable', canCheck: true }))
        .finally(() => setPending(false))
    }
    const text = Object.hasOwn(codes, state.code)
      ? codes[state.code]
      : (phases[state.phase] ?? phases.stopped)
    return (
      <section className="ag-updates" aria-label={tr('AG_> 版本与更新')}>
        <div className="ag-updates-version">{installed}</div>
        <small>{tr('powered by DSH')}</small>
        {state.installedBuild && <div>{tr('已安装构建 ') + state.installedBuild}</div>}
        <div role="status" aria-live="polite">
          {tr(text)}
        </div>
        {state.version && <div>{'AG_> ' + state.version + ' · ' + tr('构建 ') + state.build}</div>}
        {state.total > 0 && (
          <progress value={state.received} max={state.total} aria-label={tr('更新下载进度')} />
        )}
        {state.canConsent && (
          <p>{tr('点击升级即同意下载，并在下次正常退出后安装此版本。系统仍可能要求安装授权。')}</p>
        )}
        {(state.canCheck || (state.canConsent && state.token) || state.canCancel) && (
          <div className="ag-updates-actions">
            {state.canConsent && state.token && (
              <Button variant="primary" disabled={pending} onClick={() => act('consent', state.token)}>
                {tr('一键升级')}
              </Button>
            )}
            {state.canCheck && (
              <Button variant="outline" disabled={pending} onClick={() => act('check')}>
                {tr('检查更新')}
              </Button>
            )}
            {state.canCancel && (
              <Button variant="outline" disabled={pending} onClick={() => act('cancel')}>
                {tr('取消更新')}
              </Button>
            )}
          </div>
        )}
      </section>
    )
  }
  // The same row id at a lower priority takes the place of DSH's version row.
  ctx.slots.inject('settings.general.group.updates.item', () =>
    ctx.slots.register(
      { name: 'settings.general.group.updates.item', id: 'current-version', order: 101, priority: -1 },
      Updates
    )
  )
}

// Stringified into pinned DSH Settings by generalSettings(). No React package
// imports here: use the exact existing client runtime and preserve native slots.
export function AGUpdateRow() {
  const api = globalThis.__AG_PRODUCT__?.updates
  const zh = document.documentElement.dataset.agLocale === 'zh'
  const installedLabel = react.useSyncExternalStore(
    listener => {
      window.addEventListener('ag-release-label', listener)
      return () => window.removeEventListener('ag-release-label', listener)
    },
    () => releaseText()
  )
  const [state, setState] = react.useState({ phase: 'disabled', code: 'release-inputs-required' })
  const [pending, setPending] = react.useState(false)
  react.useEffect(() => {
    if (!api) return
    let current = true,
      notifications = 0
    const off = api.watch(value => {
      ++notifications
      if (current) setState(value)
    })
    const since = notifications
    api
      .read()
      .then(value => {
        if (current && since === notifications) setState(value)
      })
      .catch(() => {})
    return () => {
      current = false
      off()
    }
  }, [])
  const action = (op, token) => {
    if (pending) return
    setPending(true)
    // Notifications are authoritative; a late invocation reply may be older.
    api[op](...(token ? [token] : []))
      .catch(() => {
        setState({ phase: 'stopped', code: 'broker-unavailable', canCheck: true })
      })
      .finally(() => setPending(false))
  }
  const labels = {
    disabled: ['Updates are not available in this build.', '此构建暂不提供更新。'],
    idle: ['Checking for AG_> updates automatically.', '自动检查 AG_> 更新。'],
    checking: ['Checking for AG_> updates…', '正在检查 AG_> 更新…'],
    offered: ['An AG_> update is available.', '有可用的 AG_> 更新。'],
    confirmed: ['Update approved. Preparing download…', '已同意更新，正在准备下载…'],
    deferred: ['Waiting for running work and saves to finish.', '等待运行中的工作与保存完成。'],
    connecting: ['Connecting to the update service…', '正在连接更新服务…'],
    downloading: ['Downloading the verified AG_> update…', '正在下载已验证的 AG_> 更新…'],
    ready: [
      'Ready. Quit AG_> normally to upgrade. Your work will finish first.',
      '已就绪。正常退出 AG_> 后升级，将先完成工作与保存。'
    ],
    'await-exit': ['Waiting for AG_> to exit safely.', '等待 AG_> 安全退出。'],
    rechecking: ['Verifying the latest release before installation…', '安装前重新验证最新发布…'],
    delivered: ['Continue in the system installer.', '请在系统安装器中继续。'],
    'restart-required': ['Installation finished. Verifying restart…', '安装完成，正在验证重新启动…'],
    'recovery-required': [
      'Installation needs verification. Contact support before retrying.',
      '安装状态需要核验。请联系支持后再尝试。'
    ],
    updated: ['AG_> updated and restart verified.', 'AG_> 已更新并验证重新启动。'],
    stopped: ['Update unavailable or stopped. You can check again.', '更新不可用或已停止，可重新检查。'],
    cancelled: ['Update cancelled.', '已取消更新。']
  }
  let message = (labels[state.phase] ?? labels.stopped)[zh ? 1 : 0]
  if (['none', 'current'].includes(state.code)) message = zh ? 'AG_> 已是最新版本。' : 'AG_> is up to date.'
  if (state.code === 'rolled-back')
    message = zh ? '已核验恢复至先前版本。' : 'The previous installation was restored and verified.'
  if (state.code === 'withdrawn') message = zh ? '此更新已撤回。' : 'This update has been withdrawn.'
  const jsx = react_jsx_runtime.jsx,
    jsxs = react_jsx_runtime.jsxs
  const button = (text, op, token) =>
    jsx('button', { type: 'button', disabled: pending, onClick: () => action(op, token), children: text })
  return jsxs('section', {
    'data-ag-updates': true,
    'aria-label': zh ? 'AG_> 版本与更新' : 'AG_> version and updates',
    style: { display: 'grid', gap: 8, overflowWrap: 'anywhere' },
    children: [
      jsx('div', { 'data-ag-version': true, style: { userSelect: 'text' }, children: installedLabel }),
      state.installedBuild &&
        jsx('div', { children: (zh ? '已安装构建 ' : 'Installed build ') + state.installedBuild }),
      jsx('div', { role: 'status', 'aria-live': 'polite', children: message }),
      state.version &&
        jsx('div', { children: 'AG_> ' + state.version + ' · ' + (zh ? '构建 ' : 'Build ') + state.build }),
      state.total > 0 &&
        jsx('progress', {
          value: state.received,
          max: state.total,
          'aria-label': zh ? '更新下载进度' : 'Update download progress'
        }),
      state.canConsent &&
        jsx('p', {
          children: zh
            ? '点击升级即同意下载，并在下次正常退出后安装此版本。系统仍可能要求安装授权。'
            : 'Upgrade downloads this release and installs it after your next normal quit. The system may still ask for authorization.'
        }),
      jsxs('div', {
        style: { display: 'flex', flexWrap: 'wrap', gap: 8 },
        children: [
          state.canCheck && button(zh ? '检查更新' : 'Check for updates', 'check'),
          state.canConsent && state.token && button(zh ? '一键升级' : 'Upgrade AG_>', 'consent', state.token),
          state.canCancel && button(zh ? '取消更新' : 'Cancel update', 'cancel')
        ]
      })
    ]
  })
}

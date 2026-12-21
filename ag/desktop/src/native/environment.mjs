import { tr } from '../i18n.ts'

// Rows for Settings → Tools → Environment. The status comes from the main process and holds
// fixed names, booleans, counts and reason codes only. Nothing here can turn a choice on: the
// switch asks the main process, which checks for a real input and shows a native dialog.

const titles = () => ({
  proxy: tr('代理与证书'),
  'ssh-agent': tr('SSH 代理'),
  'login-shell': tr('登录 shell 路径')
})
const icons = { proxy: 'link', 'ssh-agent': 'key', 'login-shell': 'terminal' }

function details(id, platform) {
  const mac = platform === 'darwin'
  if (id === 'proxy')
    return [
      tr(
        '传递 HTTP(S)_PROXY、ALL_PROXY、NO_PROXY 和 CA 证书路径。含用户名或密码的代理一律拒绝，本机回环始终直连。'
      ),
      ...(mac ? [tr('从程序坞或访达打开 AG 时，shell 中设置的代理还需开启「登录 shell 路径」。')] : [])
    ]
  if (id === 'ssh-agent')
    return mac
      ? [tr('传递属于你的 SSH_AUTH_SOCK 套接字，git 和 ssh 可使用代理中已解锁的密钥。私钥留在代理中。')]
      : [
          tr('AG 无法核对 Windows 命名管道的所有者，因此不传递 SSH_AUTH_SOCK。'),
          tr('Windows 自带的 OpenSSH 会直接连接系统的 SSH 代理服务。')
        ]
  return mac
    ? [
        tr('引擎启动时以非交互方式运行一次登录 shell（-l -c），只读取 PATH 和工具目录变量，最多 5 秒。'),
        tr(
          '会执行你的登录配置文件，不打开交互 shell，不修改文件。同一次运行的 AG 会复用读取结果，失败不重试。'
        )
      ]
    : [tr('仅适用于 macOS。Windows 上 AG 沿用系统与用户 PATH，不运行 shell 读取环境。')]
}

function label(row, platform) {
  return {
    off: tr('已关闭'),
    on: tr('已开启'),
    'pending-on': tr('下次启动开启'),
    'pending-off': tr('下次启动关闭'),
    launch: row.interactive ? tr('启动选项已开启 · 交互') : tr('启动选项已开启'),
    managed: tr('受管理账户不可用'),
    platform: platform === 'win32' ? tr('Windows 不适用') : tr('仅 macOS')
  }[row.state]
}
const tone = state =>
  state === 'on' || state === 'launch' ? 'ready' : state.startsWith('pending') ? 'pending' : 'muted'

export function environmentRows(status) {
  if (!status || !Array.isArray(status.choices)) return []
  const names = titles()
  return status.choices
    .filter(row => Object.hasOwn(names, row.id))
    .map(row => {
      const control = !row.offered ? 'none' : row.launch || status.managed ? 'locked' : 'switch'
      const facts = details(row.id, status.platform)
      if (row.id === 'ssh-agent' && !row.offered)
        facts.push(
          status.agentAvailable
            ? tr('AG 的环境中设置了 SSH_AUTH_SOCK，不会传给工具。')
            : tr('AG 的环境中没有 SSH_AUTH_SOCK。')
        )
      // The launch option can name what this system never provides. The row stays unavailable
      // and says so, instead of reading as on.
      if (row.launch && row.state === 'platform')
        facts.push(tr('启动选项 AG_DESKTOP_HOST_ENV 包含此项，但此系统不支持，因此没有传递或运行任何内容。'))
      return {
        id: row.id,
        icon: icons[row.id],
        title: names[row.id],
        label: label(row, status.platform),
        tone: tone(row.state),
        state: row.state,
        control,
        // The switch shows the person's own saved choice, or the launch option's when locked.
        checked: control === 'locked' ? row.launch : row.saved,
        summary: facts[0],
        facts
      }
    })
}

const proxyReason = reason =>
  ({
    credentials: tr('含凭据'),
    format: tr('格式无效'),
    scheme: tr('协议不支持'),
    path: tr('含路径'),
    empty: tr('为空'),
    file: tr('文件不可用')
  })[reason] ?? tr('格式无效')
const shellReason = reason =>
  ({
    platform: tr('仅 macOS'),
    shell: tr('没有受支持的账户 shell'),
    timeout: tr('超时'),
    exit: tr('退出码非零'),
    'output-limit': tr('输出过长'),
    spawn: tr('无法启动'),
    unparsed: tr('无法解析输出'),
    aborted: tr('已取消')
  })[reason] ?? tr('出错')

// What the running engine was started with. Variable names and counts, never values. A row is
// one or more parts: only a refused or failed part is trouble, so names that did pass keep the
// ink, and `text` is the whole line as it reads.
const fact = (id, label, parts) => ({
  id,
  label,
  parts,
  text: parts.map(part => part.text).join(' · '),
  trouble: parts.some(part => part.trouble)
})
const part = (text, trouble = false) => ({ text, trouble })
export function engineRows(status) {
  const engine = status?.engine
  if (!engine) return []
  const rows = [
    fact('path', 'PATH', [
      part(
        [
          engine.path.kept + ' ' + tr('项沿用'),
          engine.path.added + ' ' + tr('项新增'),
          engine.path.dropped + ' ' + tr('项丢弃')
        ].join(' · ')
      )
    ])
  ]
  if (engine.proxy) {
    const { passed, rejected } = engine.proxy
    const parts = [
      ...(passed.length ? [part(tr('已传递') + ' ' + passed.join(', '))] : []),
      ...rejected.map(row => part(tr('已拒绝') + ' ' + row.name + ' (' + proxyReason(row.reason) + ')', true))
    ]
    rows.push(fact('proxy', tr('代理与证书'), parts.length ? parts : [part(tr('AG 的环境中没有代理设置'))]))
  }
  // Windows never passes the agent socket, whatever AG's own environment holds: a platform
  // limit, not a fault of the socket.
  if (engine.agent)
    rows.push(
      fact('ssh-agent', tr('SSH 代理'), [
        engine.agent === 'passed'
          ? part(tr('已传递') + ' SSH_AUTH_SOCK')
          : status.platform === 'win32'
            ? part(tr('未传递：Windows 不适用'))
            : part(
                engine.agent === 'rejected'
                  ? tr('未传递：套接字不存在或不属于你')
                  : tr('未传递：AG 的环境中没有 SSH_AUTH_SOCK'),
                true
              )
      ])
    )
  if (engine.shell)
    rows.push(
      fact('login-shell', tr('登录 shell 路径'), [
        part(
          engine.shell.state === 'read'
            ? tr('已读取')
            : (engine.shell.state === 'skipped' ? tr('已跳过：') : tr('读取失败：')) +
                shellReason(engine.shell.reason),
          engine.shell.state === 'failed'
        )
      ])
    )
  return rows
}

// What the page shows. A choice this platform never provides has no row and no engine fact:
// the helper passes no Windows SSH_AUTH_SOCK and reads the login shell on macOS only, so a
// switch there could never work. One note names what is left out, and says when the launch
// option asked for it anyway.
export function environmentView(status) {
  const all = environmentRows(status)
  const left = all.filter(row => row.state === 'platform').map(row => row.id)
  const notes = []
  if (left.length) {
    notes.push(
      left.length > 1
        ? status.platform === 'win32'
          ? tr(
              'SSH 代理和登录 shell 路径仅适用于 macOS。Windows 自带的 OpenSSH 直接使用系统 SSH 代理，PATH 沿用系统设置。'
            )
          : tr('SSH 代理和登录 shell 路径仅适用于 macOS。')
        : left[0] === 'login-shell'
          ? tr('登录 shell 路径仅适用于 macOS。')
          : tr('此系统不提供 SSH 代理。')
    )
    if (status.choices.some(row => left.includes(row.id) && row.launch))
      notes.push(tr('启动选项 AG_DESKTOP_HOST_ENV 包含此系统不支持的集成，没有传递或运行任何内容。'))
  }
  return {
    rows: all.filter(row => !left.includes(row.id)),
    facts: engineRows(status).filter(row => !left.includes(row.id)),
    hidden: left,
    notes
  }
}

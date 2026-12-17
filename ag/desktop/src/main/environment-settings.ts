// Personal choices for the optional integrations that host-environment.ts already supports.
//
// AG_DESKTOP_HOST_ENV turns them on for every account on this device. It is only a launch
// option: an environment variable in AG's own process when it starts, not an administrator or
// supervisor policy. This module lets a person on an account that no supervisor manages turn the
// same integrations on for themselves, without a terminal: the credential-free proxy settings,
// their own macOS SSH agent socket and the bounded, non-interactive macOS login-shell read. It
// adds no integration, variable or shell mode of its own. The interactive login shell stays a
// launch-option flag that Settings never offers or stores.
//
// The hosted DSH page can read a status made of fixed names, booleans, counts and reason codes,
// and can ask for a change. Turning a choice on needs a fresh pointer or keyboard input in that
// page and a native dialog in the main process whose default answer is Cancel. Turning one off
// needs neither. Nothing here starts a shell, changes a system setting or reads a value from a
// profile: the next engine start applies the saved choices through host-environment.ts.

import { tr } from '../i18n.ts'
import { Problem } from '../shared.ts'
import {
  AGENT,
  CERT_DIRS,
  CERT_FILES,
  OPT_IN_VARIABLE,
  PROXY_BYPASS,
  PROXY_URLS,
  parseOptIn,
  type EnvOptIn,
  type EnvironmentResult
} from './host-environment.ts'

export type Choice = 'proxy' | 'ssh-agent' | 'login-shell'
export const CHOICES: readonly Choice[] = ['proxy', 'ssh-agent', 'login-shell']
// Raise this when a choice starts to pass or run more than its confirmation describes. Consent
// stored under an older version then reads as off, so the person is asked again.
export const CONSENT_VERSION = 1
export type SavedChoices = { version: number; enabled: Choice[] }

const ORDER: readonly EnvOptIn[] = ['proxy', 'ssh-agent', 'login-shell', 'login-shell-interactive']
const isChoice = (value: unknown): value is Choice => CHOICES.includes(value as Choice)

// Where a personal choice can be offered. The helper already refuses a Windows SSH_AUTH_SOCK and
// runs the login shell on macOS only. On Windows Node cannot tell who owns a named pipe, so the
// SSH agent stays a read-only diagnostic there instead of a switch.
export function offered(choice: Choice, platform: NodeJS.Platform) {
  return choice === 'proxy' || platform === 'darwin'
}

// What the helper provides on this platform whoever asks, the launch option included: it never
// passes a Windows SSH_AUTH_SOCK and reads the login shell on macOS only. A launch option that
// names anything else changes nothing, so the status must not show it as on.
export function provided(choice: Choice, platform: NodeJS.Platform) {
  return choice === 'proxy' || (choice === 'ssh-agent' ? platform !== 'win32' : platform === 'darwin')
}

// The saved record is trusted only in its exact shape and current consent version.
export function savedChoices(value: unknown, platform: NodeJS.Platform): Choice[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return []
  const { version, enabled } = value as Partial<SavedChoices>
  if (version !== CONSENT_VERSION || !Array.isArray(enabled) || enabled.length > CHOICES.length) return []
  return CHOICES.filter(choice => enabled.includes(choice) && offered(choice, platform))
}

export function launchOptIn(source: NodeJS.ProcessEnv) {
  return parseOptIn(source[OPT_IN_VARIABLE])
}

// What the next child started for this account receives. Launch-option flags always stay in
// effect. Personal choices are added only for an account that no supervisor manages.
export type Plan = {
  platform: NodeJS.Platform
  source: NodeJS.ProcessEnv
  managed: boolean
  saved: readonly Choice[]
}
export function effectiveOptIn(plan: Plan): EnvOptIn[] {
  const chosen = new Set<EnvOptIn>(launchOptIn(plan.source))
  if (!plan.managed) for (const choice of plan.saved) if (offered(choice, plan.platform)) chosen.add(choice)
  return ORDER.filter(name => chosen.has(name))
}

// Diagnostics for the running engine, built once when it starts and kept in memory only. Names
// come from the helper's fixed lists and reasons from a fixed vocabulary. No value, path or
// shell name is copied from the environment or the notes.
export type ProxyReason = 'credentials' | 'format' | 'scheme' | 'path' | 'empty' | 'file'
export type ShellReason =
  'platform' | 'shell' | 'timeout' | 'exit' | 'output-limit' | 'spawn' | 'unparsed' | 'aborted' | 'error'
export type EngineReport = {
  optIn: EnvOptIn[]
  path: { kept: number; added: number; dropped: number }
  proxy?: { passed: string[]; rejected: { name: string; reason: ProxyReason }[] }
  agent?: 'passed' | 'rejected' | 'unset'
  shell?: { state: 'read' | 'skipped' | 'failed'; reason?: ShellReason }
}
const PROXY_NAMES = [...PROXY_URLS, ...PROXY_BYPASS, ...CERT_FILES, ...CERT_DIRS]
const PROXY_REASONS = new Set(['credentials', 'format', 'scheme', 'path', 'empty'])
const SHELL_REASONS = new Set(['timeout', 'output-limit', 'spawn', 'unparsed', 'aborted'])
const count = (value: string | undefined) => {
  const n = Number(value)
  return Number.isSafeInteger(n) && n >= 0 && n <= 100000 ? n : 0
}

export function engineReport(optIn: ReadonlySet<EnvOptIn>, result: EnvironmentResult): EngineReport {
  const { env, notes } = result
  const line = notes.findLast(note => /^PATH kept=\d+ added=\d+ dropped=\d+$/.test(note))
  const [, kept, added, dropped] = line?.match(/^PATH kept=(\d+) added=(\d+) dropped=(\d+)$/) ?? []
  const report: EngineReport = {
    optIn: ORDER.filter(name => optIn.has(name)),
    path: { kept: count(kept), added: count(added), dropped: count(dropped) }
  }
  if (optIn.has('proxy')) {
    const rejected: { name: string; reason: ProxyReason }[] = []
    for (const note of notes) {
      const [, name, reason] = note.match(/^rejected ([A-Za-z_]+)(?:: ([a-z-]+))?$/) ?? []
      if (!name || !PROXY_NAMES.includes(name) || rejected.some(row => row.name === name)) continue
      if (reason && PROXY_REASONS.has(reason)) rejected.push({ name, reason: reason as ProxyReason })
      else if (!reason && [...CERT_FILES, ...CERT_DIRS].includes(name))
        rejected.push({ name, reason: 'file' })
    }
    report.proxy = { passed: PROXY_NAMES.filter(name => env[name] !== undefined), rejected }
  }
  if (optIn.has('ssh-agent'))
    report.agent =
      env[AGENT] !== undefined ? 'passed' : notes.includes('rejected ' + AGENT) ? 'rejected' : 'unset'
  if (optIn.has('login-shell')) {
    const note = notes.find(note => note.startsWith('login-shell '))
    if (note?.startsWith('login-shell read: ')) report.shell = { state: 'read' }
    else if (note === 'login-shell skipped: macOS only')
      report.shell = { state: 'skipped', reason: 'platform' }
    else if (note?.startsWith('login-shell skipped: ')) report.shell = { state: 'skipped', reason: 'shell' }
    else {
      const reason = note?.slice('login-shell failed: '.length) ?? ''
      report.shell = {
        state: 'failed',
        reason: SHELL_REASONS.has(reason)
          ? (reason as ShellReason)
          : reason.startsWith('exit ')
            ? 'exit'
            : 'error'
      }
    }
  }
  return report
}

export type ChoiceState = 'off' | 'on' | 'pending-on' | 'pending-off' | 'launch' | 'managed' | 'platform'
export type ChoiceStatus = {
  id: Choice
  offered: boolean
  // Named by the AG_DESKTOP_HOST_ENV launch option, so Settings cannot turn it off. It is in
  // effect (state 'launch') only where this platform provides it, and reads as 'platform' elsewhere.
  launch: boolean
  // Only the launch option can ask for the interactive login shell. Shown, never offered.
  interactive: boolean
  saved: boolean
  next: boolean
  running?: boolean
  state: ChoiceState
}
export type EnvironmentStatus = {
  platform: 'darwin' | 'win32' | 'other'
  managed: boolean
  pending: boolean
  // Whether AG itself was started with an SSH_AUTH_SOCK. Presence only.
  agentAvailable: boolean
  choices: ChoiceStatus[]
  engine?: EngineReport
}

export function environmentStatus(plan: Plan & { engine?: EngineReport }): EnvironmentStatus {
  const launch = launchOptIn(plan.source)
  const next = new Set(effectiveOptIn(plan))
  const running = plan.engine ? new Set(plan.engine.optIn) : undefined
  const choices = CHOICES.map((id): ChoiceStatus => {
    const available = offered(id, plan.platform)
    const named = launch.has(id)
    // The option is in effect only for what this platform provides.
    const forced = named && provided(id, plan.platform)
    const saved = available && plan.saved.includes(id)
    const now = running?.has(id)
    const upcoming = next.has(id)
    const state: ChoiceState = forced
      ? 'launch'
      : !available
        ? 'platform'
        : plan.managed
          ? 'managed'
          : now === undefined || now === upcoming
            ? upcoming
              ? 'on'
              : 'off'
            : upcoming
              ? 'pending-on'
              : 'pending-off'
    return {
      id,
      offered: available,
      launch: named,
      interactive: id === 'login-shell' && launch.has('login-shell-interactive'),
      saved,
      next: upcoming,
      ...(now === undefined ? {} : { running: now }),
      state
    }
  })
  return {
    platform: plan.platform === 'darwin' || plan.platform === 'win32' ? plan.platform : 'other',
    managed: plan.managed,
    pending: choices.some(row => row.state === 'pending-on' || row.state === 'pending-off'),
    agentAvailable: !!plan.source[AGENT],
    choices,
    ...(plan.engine ? { engine: plan.engine } : {})
  }
}

// One real pointer or keyboard input in the hosted page allows at most one confirmation. Script in
// the page cannot produce these: they are the browser process's own input events.
export const GESTURE_MS = 2000
const GESTURES = new Set(['mouseDown', 'mouseUp', 'rawKeyDown', 'keyDown', 'char', 'gestureTap'])
export function gestureGate(now: () => number = Date.now) {
  let last = Number.NEGATIVE_INFINITY
  return {
    input(type: string) {
      if (GESTURES.has(type)) last = now()
    },
    take(ready: boolean) {
      const elapsed = now() - last
      last = Number.NEGATIVE_INFINITY
      return ready && elapsed >= 0 && elapsed <= GESTURE_MS
    }
  }
}

// The native confirmation. Cancel is first, the default and the Escape answer. The text names what
// is passed or run, for whom, and when it starts, before anything is saved.
export function confirmation(choice: Choice) {
  const after = tr('下次启动引擎时生效，正在进行的任务不受影响。可随时在「设置 → 工具 → 环境」关闭。')
  const text = {
    proxy: {
      message: tr('允许本机工具使用代理和证书设置？'),
      detail: tr(
        'AG 会把自身环境中的 HTTP(S)_PROXY、ALL_PROXY、NO_PROXY 和 CA 证书路径传给此 AG 账户在这台设备上启动的本机工具。含用户名或密码的代理会被拒绝，本机回环始终直连。'
      ),
      allow: tr('允许代理设置')
    },
    'ssh-agent': {
      message: tr('允许本机工具使用你的 SSH 代理？'),
      detail: tr(
        'AG 会把 SSH_AUTH_SOCK 传给此 AG 账户在这台设备上启动的本机工具，前提是该套接字属于当前系统用户。工具以及模型请求运行的命令可借此使用代理中已解锁的密钥访问远程主机和代码仓库。私钥本身不会离开代理。'
      ),
      allow: tr('允许 SSH 代理')
    },
    'login-shell': {
      message: tr('允许读取登录 shell 的 PATH？'),
      detail: tr(
        '引擎启动时，AG 会以非交互方式运行一次你的登录 shell（-l -c），这会执行你的登录配置文件。AG 只读取 PATH 和工具目录变量；开启「代理与证书」时也读取代理和证书变量。最多等待 5 秒，不打开交互 shell，不修改任何文件，也不显示或保存读取到的值。'
      ),
      allow: tr('允许读取')
    }
  }[choice]
  return {
    type: choice === 'proxy' ? ('question' as const) : ('warning' as const),
    message: text.message,
    detail: text.detail + '\n\n' + after,
    buttons: [tr('取消'), text.allow],
    defaultId: 0,
    cancelId: 0 as const,
    noLink: true
  }
}

export type Change = Plan & {
  choice: unknown
  enabled: unknown
  activated: () => boolean
  confirm: (choice: Choice) => Promise<boolean>
  save: (enabled: Choice[]) => Promise<unknown>
}
export type Outcome = 'saved' | 'unchanged' | 'declined'

export async function changeChoice(change: Change): Promise<Outcome> {
  const { choice, enabled } = change
  if (typeof enabled !== 'boolean' || !isChoice(choice) || !offered(choice, change.platform))
    throw new Problem('invalid')
  const saved = change.saved.filter(item => offered(item, change.platform))
  if (!enabled) {
    // Turning something off never needs a confirmation, even on a managed account.
    if (!saved.includes(choice)) return 'unchanged'
    await change.save(saved.filter(item => item !== choice))
    return 'saved'
  }
  if (change.managed) throw new Problem('invalid')
  // Nothing to consent to: the launch option already turned it on, or it is already saved.
  if (saved.includes(choice) || launchOptIn(change.source).has(choice)) return 'unchanged'
  if (!change.activated()) throw new Problem('gesture')
  if (!(await change.confirm(choice))) return 'declined'
  await change.save(CHOICES.filter(item => item === choice || saved.includes(item)))
  return 'saved'
}

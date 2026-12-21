// Bounded Desktop Host startup reports for the main process and the shell.
// Only a fixed category, an allowlisted Node error code and the recovery mode
// cross a process boundary. Error text, stacks, paths, package names,
// environment values, command lines and prompts are never forwarded or logged.
import { tr } from './i18n.ts'
import { Problem, issues, type Issue } from './shared.ts'

/** `safe` pauses plugins for one launch. `reset` is the confirmed DSH recovery. */
export type Recovery = 'safe' | 'reset'
export const startupFailures = [
  'busy',
  'profileLocked',
  'group',
  'noModels',
  'workspace',
  'storage',
  'plugins',
  'profile',
  'port',
  'integration',
  'setup',
  'timeout',
  'exited',
  'unknown'
] as const
export type StartupFailure = (typeof startupFailures)[number]
export type HarnessResult = {
  ready: boolean
  /** The workbench runs, or last tried to start, with plugins paused. */
  safe?: boolean
  failure?: StartupFailure
  /** An allowlisted Node error code for support. */
  code?: string
  /** The user kept the profile unchanged. */
  declined?: boolean
  /** Added plugins that did not start in a normal launch. A capped count only. */
  plugins?: number
}

/** Read the Host's count of added plugins that did not start. Anything else is 0. */
export const pluginCount = (value: unknown) =>
  Number.isSafeInteger(value) && (value as number) > 0 ? Math.min(value as number, 99) : 0

// Only these categories can come from the Host.
const hostReasons: readonly StartupFailure[] = [
  'profileLocked',
  'workspace',
  'storage',
  'plugins',
  'profile',
  'port',
  'integration',
  'setup'
]
const storageCodes = ['EACCES', 'EPERM', 'ENOSPC', 'EROFS', 'EDQUOT', 'EBUSY', 'EMFILE', 'ENFILE', 'EIO']
const portCodes = ['EADDRINUSE', 'EADDRNOTAVAIL']
// Keep identical to the Host's copy in runtime/startup-recovery.mjs.
export const failureCodes: readonly string[] = [
  ...storageCodes,
  ...portCodes,
  'ENOENT',
  'ENOTDIR',
  'EISDIR',
  'ELOOP',
  'ENAMETOOLONG',
  'ERR_MODULE_NOT_FOUND',
  'ERR_PACKAGE_PATH_NOT_EXPORTED',
  'ERR_INVALID_PACKAGE_CONFIG',
  'ERR_UNSUPPORTED_DIR_IMPORT'
]

export const recoveryOf = (value: unknown): Recovery | undefined =>
  value === 'safe' || value === 'reset' ? value : undefined

// Keep the busy contract for engine callers. The shell must distinguish
// a blocked profile from a still-mounted view that is busy with a task.
export class ProfileLocked extends Problem {
  constructor() {
    super('busy')
  }
}

/** A startup failure. It keeps the `engine` issue for existing callers. */
export class HostFailure extends Problem {
  readonly failure: StartupFailure
  readonly safe: boolean
  readonly reference?: string
  constructor(failure: StartupFailure, safe = false, reference?: string) {
    super('engine')
    this.failure = failure
    this.safe = safe
    this.reference = reference
  }
}

/** Read the Host's `failed` message. Values outside the allowlists are dropped. */
export function hostFailure(data: Record<string, unknown>, recovery?: Recovery) {
  return new HostFailure(
    hostReasons.find(reason => reason === data.reason) ?? 'unknown',
    recovery === 'safe' && data.safe === true,
    failureCodes.find(code => code === data.code)
  )
}

// Problems the main process raises before the Host starts.
const problems: Partial<Record<Issue, StartupFailure>> = {
  busy: 'busy',
  model: 'group',
  noGroup: 'group',
  noModels: 'noModels',
  workspace: 'workspace',
  storage: 'storage'
}
/** Describe a failed launch to the shell without any error text. */
export function harnessFailure(error: unknown): HarnessResult {
  if (error instanceof ProfileLocked) return { ready: false, failure: 'profileLocked' }
  if (error instanceof HostFailure)
    return {
      ready: false,
      failure: error.failure,
      safe: error.safe,
      ...(error.reference ? { code: error.reference } : {})
    }
  if (error instanceof Problem) return { ready: false, failure: problems[error.code] ?? 'unknown' }
  let value: unknown
  try {
    value = (error as { code?: unknown } | null)?.code
  } catch {
    // Keep the generic category.
  }
  const code = failureCodes.find(known => known === value)
  const failure = !code
    ? 'unknown'
    : portCodes.includes(code)
      ? 'port'
      : storageCodes.includes(code)
        ? 'storage'
        : 'unknown'
  return { ready: false, failure, ...(code ? { code } : {}) }
}

const pausable: readonly StartupFailure[] = ['plugins', 'profile', 'storage', 'timeout', 'exited', 'unknown']
const advice: Record<StartupFailure, () => string> = {
  busy: () => issues.busy,
  profileLocked: () =>
    tr(
      '无法确认此账户的工作台已关闭。请保存工作，在 Windows 上关闭窗口，若有提示请选择“退出 AG_>”。在 Mac 上按 ⌘Q。重新打开后若仍受阻，请将下方参考信息提供给 AG 支持。请勿删除或移动本机数据。'
    ),
  group: () => tr('当前分组或模型不可用。请在 AG 设置中检查后重新打开工作台。'),
  noModels: () => issues.noModels,
  workspace: () => tr('无法打开当前工作区。请确认文件夹仍然存在且可以访问，或选择其他文件夹。'),
  storage: () => tr('无法读写本机工作台数据。请检查磁盘剩余空间和用户文件夹权限后重新打开。'),
  plugins: () =>
    tr(
      '插件或其设置导致启动失败。请暂停插件，在“插件”页排查。若重置后仍失败，请检查本账户 DSH 主目录中的 cordis.patch.yml。'
    ),
  profile: () =>
    tr(
      '无法读取工作台插件设置。请先暂停插件。若重置后仍失败，请检查本账户 DSH 主目录中的 cordis.patch.yml。'
    ),
  port: () => tr('本机端口暂时不可用。请稍后重新打开工作台。'),
  integration: () => tr('AG 组件未能启动。请重新打开工作台。如仍失败，请更新或重新安装 AG_>。'),
  setup: () => tr('客户端与本地引擎不匹配。请更新或重新安装 AG_>。'),
  timeout: () => tr('工作台启动超时。请重新打开。如反复出现，请暂停插件重新打开。'),
  exited: () => tr('本地引擎意外停止。请重新打开。如反复出现，请暂停插件重新打开。'),
  unknown: () => tr('请检查工作区和分组。如果工作台正在执行任务，请在任务完成后重试。')
}

export type StartupAdvice = {
  text: string
  /** Offer the one-launch safe start. */
  safe: boolean
  /** Offer the permanent reset, which asks for consent first. */
  reset: boolean
  /** Category, code and mode only. */
  reference: string
}
/** Actionable copy and recovery choices for a failed launch. */
export function startupAdvice(result: HarnessResult): StartupAdvice {
  const failure = startupFailures.find(known => known === result.failure) ?? 'unknown'
  const safe = result.safe === true
  const retried = safe && pausable.includes(failure)
  return {
    text: !retried
      ? advice[failure]()
      : failure === 'profile'
        ? tr(
            '暂停插件后仍无法读取设置。可重置工作台插件设置。若仍失败，请检查本账户 DSH 主目录中的 cordis.patch.yml。'
          )
        : tr('暂停插件后仍无法打开，问题可能不在插件。请更新或重新安装 AG_>，会话和设置保存在独立位置。'),
    safe: !safe && pausable.includes(failure),
    reset: failure === 'profile' || (failure === 'plugins' && !safe),
    reference: [failure, failureCodes.find(code => code === result.code), safe ? 'safe' : '']
      .filter(Boolean)
      .join(' · ')
  }
}

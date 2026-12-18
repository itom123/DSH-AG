// Closing the window and quitting the application. The rules follow upstream
// deepseek-ai/deepseek-harness apps/desktop/src/quit-confirmation.ts and
// host-process.ts (MIT): one decision at a time, a repeated request joins the
// open one, and a Host that fails or misses the deadline counts as busy.
// Opening another workspace also stops the Host, so it asks by the same rules.
// This module has no Electron import so every decision can be tested directly.
import type { ClosePreference } from './close-preference.ts'
import { displayName } from '../branding.ts'
import { tr } from '../i18n.ts'

/** What quitting now would interrupt. `unknown`: the Host did not answer in time. */
export type QuitWork = {
  readonly active: boolean
  readonly terminals: boolean
  readonly scheduled: boolean
  readonly unknown?: boolean
}
/**
 * Close the window and keep running, stop the Host (quit the application or
 * open another workspace), or leave everything as it is.
 */
export type Decision = 'background' | 'quit' | 'stay'
type Kind = 'quit' | 'close' | 'workspace' | 'quitOnClose'
export type QuitBox = {
  type: 'none' | 'warning'
  title: string
  message: string
  detail: string
  buttons: string[]
  defaultId: number
  cancelId: number
  noLink: true
}
type HostProcess = {
  readonly connected: boolean
  send(message: object, callback: (error: Error | null) => void): boolean
  on(event: 'message', listener: (message: unknown) => void): unknown
  off(event: 'message', listener: (message: unknown) => void): unknown
}

/** Upstream deadline. A slower Host counts as busy and the shell asks first. */
export const quitInspectionDeadline = 2000
export const idleWork: QuitWork = Object.freeze({ active: false, terminals: false, scheduled: false })
export const interrupts = (work: QuitWork) =>
  work.active || work.terminals || work.scheduled || work.unknown === true

/** One line for each kind of work that quitting would interrupt; none when idle. */
export function quitLines(work: QuitWork) {
  const lines: string[] = []
  if (work.active) lines.push(tr('正在运行的回合、后台作业和生成任务会被中断。'))
  else if (work.unknown) lines.push(tr('无法确认是否还有任务在运行，退出可能会中断它们。'))
  if (work.terminals) lines.push(tr('打开的终端会关闭，终端里正在运行的命令也会停止。'))
  if (work.scheduled) lines.push(tr('AG_> 关闭期间，定时任务不会运行。'))
  if (work.active || work.unknown) lines.push(tr('再次打开时不会自动重发被中断的模型请求。'))
  return lines
}
/**
 * What opening another workspace interrupts: the shell stops this Host and
 * starts one for the new folder. The Host keeps its schedules across that
 * restart, so schedules alone never ask.
 */
export function workspaceLines(work: QuitWork) {
  const lines: string[] = []
  if (work.active) lines.push(tr('正在运行的回合、后台作业和生成任务会被中断。'))
  else if (work.unknown) lines.push(tr('无法确认是否还有任务在运行，切换可能会中断它们。'))
  if (work.terminals) lines.push(tr('打开的终端会关闭，终端里正在运行的命令也会停止。'))
  return lines
}

// Keep the Host's response indices stable on both platforms. The trusted
// renderer puts Cancel first without changing the meaning of the indices.
function box(
  platform: string,
  message: string,
  detail: string,
  buttons: string[],
  cancelId: number
): QuitBox {
  return {
    type: platform === 'darwin' ? 'warning' : 'none',
    title: displayName,
    message,
    detail,
    buttons,
    defaultId: 0,
    cancelId,
    noLink: true
  }
}
export function quitBox(work: QuitWork, platform: string) {
  return box(platform, tr('退出 AG_>？'), quitLines(work).join('\n'), [tr('退出 AG_>'), tr('取消')], 1)
}
export function closeBox(work: QuitWork, platform: string) {
  const detail = [
    platform === 'darwin'
      ? tr('关闭窗口后任务会继续。可从程序坞回到窗口。')
      : tr('关闭窗口后任务会继续。可从系统托盘或再次打开 AG_> 回到窗口。'),
    '',
    ...(interrupts(work) ? [tr('如果退出：')] : [tr('当前没有需要中断的任务。')]),
    ...quitLines(work)
  ].join('\n')
  return box(
    platform,
    tr('让 AG_> 在后台继续运行？'),
    detail,
    [tr('在后台运行'), tr('退出 AG_>'), tr('取消')],
    2
  )
}
export function workspaceBox(work: QuitWork, platform: string) {
  return box(platform, tr('切换工作区？'), workspaceLines(work).join('\n'), [tr('切换工作区'), tr('取消')], 1)
}

export type QuitDecisionOptions = {
  preference?: () => ClosePreference
  platform: string
  /** Undefined when nothing can be running, so the shell quits without asking. */
  inspect: () => Promise<QuitWork> | undefined
  /** The signal cancels the pending decision when the shell quits by another path. */
  show: (box: QuitBox, signal: AbortSignal) => Promise<{ response: number }>
  /** Bring the open box forward when the same request arrives again. */
  focus: () => void
}

export class QuitDecision {
  #options: QuitDecisionOptions
  #pending?: Promise<Decision>
  #kind?: Kind
  #disposed = false
  #abort = new AbortController()
  constructor(options: QuitDecisionOptions) {
    this.#options = options
  }
  /** Quit from a menu, the tray or the operating system. Resolves true to quit now. */
  quit() {
    return this.#decide('quit').then(choice => choice === 'quit')
  }
  /**
   * Close follows the app preference. A remembered quit still inspects
   * active work. Explicit Quit and workspace changes keep their own rules.
   */
  close(): Promise<Decision> {
    if (this.#disposed) return Promise.resolve('stay')
    if (this.#pending) return this.#decide('close')
    const mode = this.#options.preference?.()
    if (mode === 'background' || (!mode && this.#options.platform === 'darwin'))
      return Promise.resolve('background')
    return this.#decide(mode === 'quit' ? 'quitOnClose' : 'close')
  }
  /**
   * Open another workspace, which stops this Host. Resolves true to go ahead:
   * at once when nothing would be interrupted, otherwise only when the person
   * agrees. Cancel, a broken box or a quit already under way keeps everything.
   */
  switchWorkspace() {
    return this.#decide('workspace').then(choice => choice === 'quit')
  }
  /**
   * The folder picked to open, or undefined to keep the current workspace
   * and its Host. The same folder, or a first workspace, opens without asking.
   */
  async chooseFolder(
    folder: string,
    current: string | undefined,
    resolve: (folder: string) => Promise<string>
  ) {
    if (!current) return folder
    // A folder that cannot be resolved here may still open, so it counts as new.
    const same = await resolve(folder).then(
      path => path === current,
      () => false
    )
    return same || (await this.switchWorkspace()) ? folder : undefined
  }
  /** The shell is quitting through a path that does not ask: close any open box. */
  dispose() {
    this.#disposed = true
    this.#abort.abort()
  }
  #decide(kind: Kind) {
    if (this.#disposed) return Promise.resolve<Decision>('stay')
    if (this.#pending) {
      this.#options.focus()
      // A workspace change never joins, or is joined by, another box.
      if (kind === 'workspace' || this.#kind === 'workspace') return Promise.resolve<Decision>('stay')
      return this.#pending
    }
    const pending = this.#ask(kind).finally(() => {
      if (this.#pending === pending) this.#pending = undefined
    })
    this.#pending = pending
    this.#kind = kind
    return pending
  }
  // The work is read once per decision. Work that starts or ends while the
  // box is open does not change its copy, and approval never inspects again.
  async #ask(kind: Kind): Promise<Decision> {
    let work: QuitWork
    try {
      const reading = this.#options.inspect()
      work = reading ? await reading : idleWork
    } catch {
      work = { ...idleWork, unknown: true }
    }
    if (this.#disposed) return 'stay'
    const workspace = kind === 'workspace'
    const ask = kind === 'close' && !!this.#options.preference
    if (!ask && (workspace ? !workspaceLines(work).length : !interrupts(work))) return 'quit'
    const platform = this.#options.platform
    const box =
      kind === 'close'
        ? closeBox(work, platform)
        : workspace
          ? workspaceBox(work, platform)
          : quitBox(work, platform)
    let response: number
    try {
      response = (await this.#options.show(box, this.#abort.signal)).response
    } catch {
      // As upstream, a broken box never blocks an explicit quit.
      return kind === 'quit' && !this.#disposed ? 'quit' : 'stay'
    }
    if (this.#disposed) return 'stay'
    if (kind !== 'close') return response === 0 ? 'quit' : 'stay'
    return response === 0 ? 'background' : response === 1 ? 'quit' : 'stay'
  }
}

/** One quit inspection over the Host IPC channel, correlated by request ID. */
export function inspectHost(
  proc: HostProcess,
  requestId: number,
  signal?: AbortSignal,
  deadline = quitInspectionDeadline
): Promise<QuitWork> {
  return new Promise((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => done(Error('Desktop quit inspection timed out')), deadline)
    function done(error?: Error, work?: QuitWork) {
      if (settled) return
      settled = true
      clearTimeout(timer)
      proc.off('message', receive)
      signal?.removeEventListener('abort', abort)
      if (work) resolve(work)
      else reject(error)
    }
    function abort() {
      done(Error('Desktop Host stopped'))
    }
    function receive(message: unknown) {
      if (!message || typeof message !== 'object') return
      const data = message as Record<string, unknown>
      if (data.type !== 'quit-inspection' || data.requestId !== requestId) return
      if (
        data.error !== undefined ||
        typeof data.activeTasks !== 'boolean' ||
        typeof data.scheduledTasks !== 'boolean' ||
        typeof data.terminals !== 'boolean'
      )
        return done(Error('Desktop quit inspection unavailable'))
      done(undefined, { active: data.activeTasks, scheduled: data.scheduledTasks, terminals: data.terminals })
    }
    if (signal?.aborted || !proc.connected) return done(Error('Desktop Host unavailable'))
    proc.on('message', receive)
    signal?.addEventListener('abort', abort, { once: true })
    proc.send({ type: 'quit-inspection', requestId }, error => {
      if (error) done(error)
    })
  })
}

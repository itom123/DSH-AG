import { englishUI, tr } from './i18n.ts'
export type MemoryBook = {
  enabled: boolean
  instructions: string
  entries: { text: string; enabled: boolean }[]
}
export type Theme = 'system' | 'light' | 'dark'
export type Effort = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'
export type ModelRate = {
  kind: 'input' | 'output' | 'cache_read' | 'cache_write' | 'request' | 'image'
  unit: 'million_tokens' | 'request' | 'image'
  amount: string
  size?: string
}
export type ModelPricing =
  | { status: 'effective'; currency: 'USD'; rates: ModelRate[] }
  | { status: 'variable' | 'hidden' | 'unavailable'; currency: 'USD'; rates: [] }
export type Model = {
  id: string
  label?: string
  vendor?: string
  vendorId?: string
  pricing?: ModelPricing
  priceText?: string
  images: boolean
  context?: number
  maxOutput?: number
  // Public, read-only projection. Never sufficient to authorise a POST.
  route?: {
    input: number
    shared: boolean
    tools: boolean
    files: boolean
    reasoning: 'none' | 'effort' | 'adaptive' | 'manual'
    until: number
  }
  contextSource?: 'reference'
  cap?: number
  efforts?: Effort[]
  defaultEffort?: Effort
  childEffort?: Effort
  effortSource?: 'reference'
}
export type Wallet = { groupId: number; group: string; platform?: string; keyId?: number }
export type Permission = 'chat' | 'read' | 'workspace' | 'ask' | 'auto' | 'full'
export type OperationName = string
export type Question = {
  id: string
  question: string
  detail?: string
  header?: string
  multiSelect?: boolean
  options?: { label: string; description?: string }[]
}
export type Questions = { id: string; model: string; stage?: string; items: Question[] }
export type Answers = { id: string; selected: string[]; custom?: string }[]
export type Approval = {
  id: string
  tool: OperationName
  target: string
  workdir: string
  model: string
  stage?: string
  detail?: string
  outside?: boolean
}
export type Operation = {
  id: string
  tool: OperationName
  model: string
  stage?: string
  status: 'pending' | 'allowed' | 'automatic' | 'denied' | 'done' | 'failed' | 'stopped'
  automatic?: boolean
}
export type SessionPreferences = {
  permission?: Permission
  rootStamp?: string
  wallet?: number
  preferredModel?: string
  memory?: MemoryBook
  graph?: CommandGraph
}
export type CommandNode = {
  effort?: Effort
  id: string
  x: number
  y: number
  label: string
  instruction: string
  box?: string
  inputOnly?: true
  wallet: number
  model: string
}
export type GraphAccess = Exclude<Permission, 'chat'>
export type CommandGraph = {
  nodes: CommandNode[]
  links: { from: string; to: string }[]
  separate?: true
  groupDelegation?: true
  // A requested set for the next review. No approval travels with a template.
  delegateRoutes?: { wallet: number; model: string }[]
  // A preference for this layout, never evidence of a grant.
  access?: GraphAccess
  stepLimit?: 4 | 8 | 16 | 32
}
export type GraphTemplate = { id: string; name: string; graph: CommandGraph }
export type Account = {
  name: string
  group: string
  groupId: number
  platform?: string
  keyId: number
  expires: number
}
export type Usage = {
  kind: 'balance' | 'subscription' | 'quota'
  remaining?: number
  plan?: string
  windows: { name: string; used: number; limit: number }[]
  unlimited?: boolean
  today?: number
  requests?: number
  tokens?: number
  cost?: number
  at: number
}
// The gateway returns the remaining key allowance for a capped key, even
// when the account itself is metered. Never label this as the account balance.
export function usageLabel(u?: Usage) {
  if (u?.kind === 'subscription') return tr('订阅额度')
  if (u?.kind === 'quota') return u.remaining == null ? tr('密钥限额') : tr('密钥剩余额度')
  return tr('账户余额')
}
export function usageStatus(u?: Usage) {
  if (u?.unlimited) return tr('不限额')
  if (u?.kind === 'quota' && u.remaining == null && u.windows.length) return tr('按时段')
  return undefined
}
export type Attachment = { name: string; id: string; size: number; image: boolean }
export type Artifact = { id: string; name: string; body: string; saved: boolean; pdfHash?: string }
export type Phase = 'starting' | 'thinking' | 'drafting' | 'responding' | 'done' | 'stopped' | 'failed'
export type WorkflowChoice = { mode: 'auto' | 'review' | 'compare'; partner: string; alternative?: string }
export type StepAudit = Partial<
  Record<
    | 'resumed'
    | 'outsideStep'
    | 'completed'
    | 'stopped'
    | 'failed'
    | 'restricted'
    | 'routeDenied'
    | 'declined'
    | 'unanswered',
    number
  >
>
export type AgentUsage = {
  id: string
  parent?: string
  model?: string
  provider?: string
  effort?: Effort
  state?: 'active' | 'done' | 'stopped'
  context?: number
  tokens?: number
  steps?: number
  name?: string
}
export type WorkflowTrace = {
  profile: 'review' | 'compare' | 'graph'
  outputs?: string[]
  access?: GraphAccess
  // Historical selection only. With true, each group's candidate list is
  // its distinct planned stage models in order. Absent on older records.
  groupDelegation?: boolean
  stepLimit?: 4 | 8 | 16 | 32
  stages: {
    inputOnly?: true
    // SDK execution record only. Never read as permission for another run.
    sdkLimit?: number
    delegates?: number
    delegateModels?: string[]
    effort?: Effort
    context?: number
    tokens?: number
    sessionId?: string
    agents?: AgentUsage[]
    audit?: StepAudit
    id?: string
    from?: string[]
    layout?: { x: number; y: number; order: number; box?: string }
    instruction?: string
    wallet?: number
    walletName?: string
    label: string
    model: string
    steps: number
    state: 'waiting' | 'active' | 'done' | 'failed' | 'stopped' | 'skipped'
    result?: string
  }[]
}
export type Turn = {
  local?: true
  operations?: Operation[]
  permission?: Permission
  wallet?: number
  walletName?: string
  memoryUsed?: { account: boolean; task: boolean }
  workflow?: WorkflowTrace
  id: string
  model: string
  input: string
  files: string[]
  answer: string
  phase: Phase
  drafts: Artifact[]
  error?: Issue
  steps: number
  at: number
}
export type Task = SessionPreferences & { id: string; title: string; updated: number; turns: Turn[] }
// Applies only to the submitted SDK task. No history text comes from the renderer.
export type TaskHistoryChoice = {
  use: 'last' | 'none'
  turn: string
  wallet: number
  model: string
}
export type DeliveryDecision = 'check' | 'continue' | 'discard' | 'later'
export type DeliveryChoice = {
  mode: 'login' | 'renewal'
  ticket: string
  ready: boolean
  emptyImages?: boolean
  deferred?: boolean
  working?: boolean
  saving?: boolean
  issue?: Issue
}
export function deliveryLabels(choice: DeliveryChoice) {
  const login = choice.mode === 'login'
  return {
    title: login ? tr('要继续登录吗？') : tr('要继续更新生图授权吗？'),
    detail: !choice.ready
      ? tr('暂时无法核对本次请求。请联网后重新核对。')
      : login
        ? tr('AG 关闭时未能确认你是否取消了登录。只有在你本人发起登录时才继续。')
        : tr('AG 未能确认你是否取消了更新。继续后将应用你确认的分组。更新成功前，现有授权保持不变。'),
    empty: !login && choice.emptyImages ? tr('本次更新未为任何分组开启生图。') : '',
    resume: !choice.ready ? tr('重新核对请求') : login ? tr('继续登录') : tr('继续更新'),
    review: login ? tr('查看本次登录') : tr('查看生图授权更新'),
    discard: login ? tr('放弃本次登录') : tr('放弃本次更新'),
    later: tr('稍后决定'),
    working: choice.saving
      ? tr('正在保存授权更新…')
      : login
        ? tr('正在核对登录请求…')
        : tr('正在核对授权更新…')
  }
}
export type Snapshot = {
  revision?: number
  account?: Account
  wallets?: Wallet[]
  walletId?: number
  defaultWallet?: number
  defaultPermission?: Permission
  approval?: Approval
  question?: Questions
  catalogs?: Record<number, Model[]>
  walletUsage?: Record<number, Usage>
  personalMemory?: MemoryBook
  templates?: GraphTemplate[]
  draft?: SessionPreferences
  currentTask?: string
  workspace?: string
  tasks: Task[]
  attachments: Attachment[]
  usage?: Usage
  models: Model[]
  model?: string
  theme: Theme
  dark: boolean
  active?: string
  pairing?: string
  installation?: string
  restoreBlocked?: boolean
  deliveryChoice?: DeliveryChoice
  exported?: string
  issue?: Issue
  revoking?: boolean
  offlineRevoke?: boolean
  draftCleanupUnconfirmed?: boolean
  lab: boolean
}
export type Action =
  | {
      type:
        | 'state'
        | 'login'
        | 'cancelLogin'
        | 'logout'
        | 'sync'
        | 'workspace'
        | 'attach'
        | 'clearInputs'
        | 'stop'
        | 'manage'
        | 'openProfile'
        | 'retryRevoke'
        | 'reopenReview'
    }
  | { type: 'deliveryChoice'; ticket: string; decision: DeliveryDecision }
  | { type: 'cancelDelivery'; ticket: string }
  | { type: 'focus'; task?: string }
  | {
      type: 'permission'
      mode: Permission
      scope: 'default' | 'session'
      task?: string
      acknowledged?: boolean
    }
  | { type: 'approve'; id: string; allow: boolean }
  | { type: 'answer'; id: string; answers?: Answers }
  | { type: 'wallet'; scope: 'default' | 'session'; wallet: number; task?: string }
  | { type: 'catalog'; wallet: number }
  | { type: 'memory'; scope: 'account' | 'task'; task?: string; book: MemoryBook }
  | { type: 'graph'; task?: string; graph?: CommandGraph }
  | { type: 'storeTemplate'; name: string; graph: CommandGraph }
  | { type: 'removeTemplate'; id: string }
  | { type: 'theme'; theme: Theme }
  | { type: 'model' | 'detach' | 'save' | 'open' | 'show' | 'export' | 'exportAnswer'; id: string }
  | {
      type: 'run'
      text: string
      task?: string
      history?: TaskHistoryChoice
      workflow?: WorkflowChoice
      graph?: CommandGraph
      confirmedRequests?: number
      chatOnly?: boolean
    }
export type Desktop = {
  closePreference?: (value?: 'ask' | 'background' | 'quit') => Promise<'ask' | 'background' | 'quit'>
  language?: (value?: 'en' | 'zh') => Promise<'en' | 'zh'>
  onLanguage?: (listener: (value: unknown) => void) => () => void
  harness?: (
    visible: boolean,
    refresh?: boolean,
    recovery?: import('./startup-recovery.ts').Recovery
  ) => Promise<import('./startup-recovery.ts').HarnessResult>
  onArchive?: (listener: () => void) => () => void
  onExit?: (listener: () => void) => () => void
  readonly platform: 'darwin' | 'win32' | 'linux'
  send: (action: Action) => Promise<Snapshot>
  listen: (listener: (s: Snapshot) => void) => () => void
}
export const issues = {
  get history() {
    return tr('无法读取这条本地记录。请核对来源、文件大小和本机读取权限。')
  },
  get historyChanged() {
    return tr('记录已变更或预览已过期，请重新选择。')
  },
  get historyEmpty() {
    return tr('没有找到可导入的用户对话文字。')
  },
  get offline() {
    return tr('连接中断。请检查网络，再重新同步。')
  },
  get timeout() {
    return tr('暂时没有收到响应。请检查网络或稍后重试。')
  },
  get pending() {
    return tr('此站点尚未启用桌面授权。请在开通后重新登录。')
  },
  get denied() {
    return tr('本次授权已取消。需要时可以重新登录。')
  },
  get expired() {
    return tr('授权已到期或被撤销。请重新登录 AG。')
  },
  get deviceApproval() {
    return tr('设备已登记。请主管为本机分配所选分组的密钥，再登录 AG。')
  },
  get deliveryApproval() {
    return tr('此账户需要设备签名。请联系管理员确认本机的登录权限，再重新登录 AG。')
  },
  get deliveryAssignmentChanged() {
    return tr('账户的设备授权已变更。请向管理员确认权限，再重新登录 AG。')
  },
  get deviceConflict() {
    return tr('本机设置已更新。请刷新后重试。')
  },
  get keyPaused() {
    return tr('本机已暂停此分组的模型请求。可在 AG 账户的设备与密钥中恢复。')
  },
  get deviceLimit() {
    return tr('账户已达设备或密钥数量上限。请先在 AG 清理不用的记录。')
  },
  get memory() {
    return tr('记忆或指令超出允许范围。每个范围最多 40 条记忆，记忆与指令各 8 KiB。')
  },
  get noGroup() {
    return tr('此分组未获授权或已停用。请切换本次会话的分组，或在 AG 核对授权范围。')
  },
  get noModels() {
    return tr('当前分组没有可用的对话模型。请在 AG 查看权限。')
  },
  get modelForbidden() {
    return tr('本次授权无法访问该模型。请核对分组权限或选择其他模型。')
  },
  get modelUnavailable() {
    return tr('此模型或线路已不可用。请同步分组并选择其他模型。')
  },
  get catalogChanged() {
    return tr('分组、模型或费率已更新。请刷新并核对后再试。')
  },
  get modelUnsupported() {
    return tr('此模型不支持所请求的能力或参数。请检查推理强度和输入。')
  },
  get contextOverflow() {
    return tr('本次输入超出模型的上下文容量。请检查会话长度、附件和上下文设置。')
  },
  get reasoningLimitConflict() {
    return englishUI()
      ? 'The selected reasoning effort does not fit the response budget. If available, select a lower effort or choose another authorized model.'
      : '当前推理强度与回答上限不兼容。若有可选的较低档位，可调低推理强度，或改选其他已授权模型。'
  },
  get model() {
    return tr('该模型已不可用或不支持这次任务。请检查模型后再发送。')
  },
  get image() {
    return tr('该模型未声明图片能力。请移除图片，或选择明确支持图片的模型。')
  },
  // AG refused only this group's image permission. Chat access is not implied either way.
  get imageDenied() {
    return tr('此分组的 AG 生图权限当前不可用。请刷新分组，或在 AG 核对生图权限。')
  },
  // The session's preset (sandbox mode and approval policy) changed before or after the request.
  get imageSession() {
    return tr('会话权限已更改（如只读或审批方式）。没有发送图片请求。')
  },
  get imageSaveUnavailable() {
    return tr('无法确认图片能否安全保存。没有发送图片请求。请选择可写且支持硬链接的本地文件夹作为工作区。')
  },
  get imageNotSaved() {
    return tr('会话权限已更改（如只读或审批方式）。图片没有保存。')
  },
  get routeMissing() {
    return tr('此布局不可用。请在设置的「指挥模式」中重新选择布局。')
  },
  get routeInUse() {
    return tr('这个布局正在用于自动匹配。请先在设置的「指挥模式」中解除关联。')
  },
  get graph() {
    return tr('请检查节点、重复连线和循环。多个结果可选择并列输出。')
  },
  get graphDepth() {
    return tr('当前子智能体层级或并发数不足。请在「插件 → 子智能体」检查配置，或减少并行步骤。')
  },
  get graphRoute() {
    return tr('子智能体所选模型超出本图范围。请在插件中选「与父 Agent 相同」，或在画布内允许图中的同组模型。')
  },
  get graphAccess() {
    return tr('本轮权限不可用或会话设置已变化。请检查画布和会话权限后重新发送。')
  },
  get graphInputs() {
    return tr('汇入单步的资料超过 48,000 个字符。请分层汇总，或缩短前序步骤的回答。')
  },
  get workflow() {
    return tr('分工或模型选择有误。请检查各节点的分组、模型和连线。')
  },
  get quota() {
    return tr('余额或可用额度不足。请在 AG 检查余额和订阅。')
  },
  get usageLimit() {
    return tr('已达到此密钥或订阅的用量上限。请等待重置，或在 AG 查看限额。')
  },
  get rate() {
    return tr('请求过于频繁。请稍后再试。')
  },
  get service() {
    return tr('服务线路暂时不可用。请稍后再试。')
  },
  get partial() {
    return tr('模型输出中断。请核对站内用量和已有的工具执行结果。')
  },
  get limit() {
    return tr('任务已达执行上限。缩短内容或拆分任务后再发送。')
  },
  get historyChoice() {
    return englishUI()
      ? 'Review which previous messages to include for this request and check the selected group and model.'
      : '请重新确认本次带入的对话范围、分组和模型。'
  },
  get requestSize() {
    return englishUI()
      ? 'The full request exceeds the 6 MiB local limit. Previous replies are still available. Review the history and attachments before sending again.'
      : '本次请求整包超出本机 6 MiB 限制。原答复仍可查看，请检查带入的对话和附件后再发送。'
  },
  get firstRequestSize() {
    return englishUI()
      ? 'The first model request exceeded 6 MiB locally and was not forwarded. You can edit the text and choose files again.'
      : '首个模型请求在本机超过 6 MiB，未转发给模型。可取回文字编辑，并重新选择附件。'
  },
  get storage() {
    return tr('无法使用系统安全存储。请检查系统账户及磁盘权限。')
  },
  get installation() {
    return tr('无法验证本机的安装密钥。请保留现有数据，使用原系统账户，从同一份备份恢复完整的 AG 数据。')
  },
  get workspace() {
    return tr('工作区不可用。请重新选择本地文件夹。')
  },
  get access() {
    return tr('工作区已更换或访问未获批准。请检查当前对话的权限。')
  },
  get location() {
    return tr('无法访问这个位置。请使用所选工作区内的相对路径，或切换工作区。隐藏目录和链接不会跟随。')
  },
  get file() {
    return tr(
      '请选择本地 UTF-8 文本、Markdown、CSV、JSON 或 PNG、JPEG、WebP 图片。最多 4 个，文本合计 64 KB，图片合计 3 MB。'
    )
  },
  get document() {
    return tr('无法导出文件。请选择 .md、.txt 或 .pdf，并检查文件名和内容。')
  },
  get pdf() {
    return tr('PDF 生成失败。请缩短文档后重试，或另存为 Markdown。')
  },
  get conflict() {
    return tr('同名文件已存在，未覆盖。请使用“另存为”。')
  },
  get changed() {
    return tr('文件被移动、替换或修改。请在工作区中检查。')
  },
  get engine() {
    return tr('本地引擎未正常完成任务。请检查安装文件后重试。')
  },
  get cancelled() {
    return tr('任务已停止。已产生的模型调用仍可能计费。')
  },
  get busy() {
    return tr('请先等待当前操作完成或停止任务。')
  },
  get invalid() {
    return tr('无法完成此操作。请检查当前选择。')
  },
  get gesture() {
    return tr('请直接点击开关，再在系统对话框中确认。')
  },
  get protocol() {
    return tr('AG 返回的内容无法验证。请重新同步。')
  },
  get revoke() {
    return tr('本机已退出，尚未确认站内撤销。请联网重试或在 AG 停用此设备。')
  },
  get cancelUnconfirmed() {
    return tr(
      '本机未能保存取消请求，AG 也未确认。请检查磁盘权限并联网重试。重开应用后如再次询问，请选择取消。'
    )
  },
  get cancelPending() {
    return tr('取消请求已保存在本机，正在等待 AG 确认。')
  },
  get cancelCleanup() {
    return tr('AG 已确认取消。本机未能清除请求记录。请检查磁盘权限并重试清理。')
  },
  // Outcomes of a fresh image consent. None of them changes the current sign-in.
  get imagesUnsupported() {
    return tr('AG 暂不支持为本机更新生图授权。现有授权保持不变。')
  },
  get accountMismatch() {
    return tr('浏览器中登录的是另一个 AG 账户。那次授权不会在本机使用，现有授权保持不变。')
  },
  get renewCancelled() {
    return tr('已取消。现有授权保持不变。')
  },
  get renewFailed() {
    return tr('未能完成授权更新。现有授权保持不变，可稍后重试。')
  }
} as const
export type Issue = keyof typeof issues
export class Problem extends Error {
  readonly code: Issue
  constructor(code: Issue) {
    super(code)
    this.code = code
  }
}
export function issue(e: unknown, fallback: Issue = 'service'): Issue {
  if (e instanceof Problem) return e.code
  if (e instanceof Error && e.name === 'TimeoutError') return 'timeout'
  return fallback
}
export const initial = (): Snapshot => ({
  tasks: [],
  attachments: [],
  models: [],
  theme: 'system',
  dark: false,
  lab: false
})

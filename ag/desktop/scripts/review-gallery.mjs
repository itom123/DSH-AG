import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileHash } from './verify-mac.mjs'
import {
  approvalClients,
  approvalFrames,
  approvalPixels,
  approvalReceipt,
  compareApprovals
} from './qa-approvals.mjs'
import { screenGroups } from './qa-screens.mjs'
import { verifyShared } from './qa-native.mjs'
import { siteReview } from './review-service.mjs'
import { effortReview } from './review-effort.mjs'

const here = import.meta.dirname
const version = JSON.parse(readFileSync(join(here, '../package.json'), 'utf8')).version
const root = join(here, '../../output', 'AG-Desktop-' + version)
const read = name => JSON.parse(readFileSync(join(root, name), 'utf8'))
const win = read('evidence/native/suite.json')
const mac = read('evidence/mac/suite.json')
const info = read('evidence/native-components.json')
const extra = read('macOS/mac-package.json')
const pair = JSON.parse(
  execFileSync(
    process.platform === 'win32' ? 'python' : 'python3',
    ['-I', join(here, 'compare-releases.py')],
    { encoding: 'utf8' }
  )
)
assert.equal(pair.version, version)
const original = readFileSync(join(root, 'SHA256SUMS'), 'utf8').trimEnd().split(/\r?\n/)
const checks = new Map()
for (const row of original) {
  const fields = row.match(/^([0-9a-f]{64})  (.+)$/)
  assert.ok(fields, 'Invalid manifest row')
  const [, hash, name] = fields
  assert.ok(!/[\\:]/.test(name) && !name.startsWith('/') && !name.split('/').includes('..'))
  if (
    name === 'AG-Desktop-' + version + '-review.zip' ||
    name.startsWith('macOS/') ||
    name.startsWith('evidence/mac/') ||
    name.startsWith('evidence/service-') ||
    ['gallery.html', 'scope.html', 'evidence/cross-platform.json', 'evidence/gallery-check.json'].includes(
      name
    )
  )
    continue
  assert.equal(await fileHash(join(root, name)), hash, name)
  checks.set(name, hash)
}
assert.ok(checks.has('report.html') && checks.has('evidence/native/suite.json'))
for (const [filename, hash] of Object.entries(pair.archives)) {
  if (filename.startsWith('Windows/')) assert.equal(checks.get(filename), hash)
  checks.set(filename, hash)
}
const raw = (dir, name) => read('evidence/' + dir + '/' + name + '.json')
const rows = []
for (const [suite, dir] of [
  [win, 'native'],
  [mac, 'mac']
]) {
  const check = name => {
    const p = name + '.json'
    assert.ok(suite.files[p], p)
    return raw(dir, name)
  }
  const { editor, speech } = verifyShared({
    suite,
    check,
    mac: dir === 'mac',
    speechBytes: info.features.localSpeechBytes
  })
  const diagram = check('diagram')
  const shots = Object.keys(suite.files).filter(k => k.endsWith('.png'))
  rows.push({
    platform: diagram.platform,
    flows: suite.runs.length,
    receipts: Object.keys(suite.files).length,
    screenshots: shots.length,
    graphCases: diagram.cases.map(c => c.task),
    tokenExchanges: check('customer-packaged').requests.filter(v => v.endsWith('/token')).length,
    groupRecovery: { blank: check('group-recovery'), existing: check('group-thread') },
    topology: editor.results.map(({ vertices, links }) => ({ vertices, links })),
    speechBytes: speech.modelBytes,
    liveModelTest: false
  })
  for (const [name, hash] of Object.entries(suite.files)) {
    if (dir === 'native') assert.equal(checks.get('evidence/native/' + name), hash, name)
    checks.set('evidence/' + dir + '/' + name, hash)
  }
}
assert.equal(extra.speechBytes, info.features.localSpeechBytes)
assert.deepEqual(rows[0].graphCases, rows[1].graphCases)
assert.deepEqual(rows[0].topology, rows[1].topology)
for (const record of ['macOS/mac-package.json', 'evidence/mac/suite.json', 'evidence/mac/profile.json'])
  checks.set(record, await fileHash(join(root, record)))

const launcher = raw('mac', 'launcher')
assert.ok(
  launcher.hidden && launcher.showSuppressed && launcher.signin && launcher.sandbox && launcher.isolated
)
assert.ok(launcher.renderer && !launcher.inspector && !launcher.realUser && launcher.filesCompared >= 6)
assert.equal(launcher.archiveSHA256, mac.build.archiveSHA256)
assert.equal(launcher.screenshot, await fileHash(join(root, 'evidence/mac/launcher.png')))
assert.deepEqual(launcher.languages, ['en', 'zh'])
assert.equal(launcher.screenshotEnglish, await fileHash(join(root, 'evidence/mac/launcher-en.png')))
assert.equal(extra.minimum, '15.0')
assert.ok(Object.values(extra.nativeTargets).reduce((n, count) => n + count, 0) >= 100)
checks.set('evidence/mac/launcher.json', await fileHash(join(root, 'evidence/mac/launcher.json')))
checks.set('evidence/mac/launcher.png', launcher.screenshot)
checks.set('evidence/mac/launcher-en.png', launcher.screenshotEnglish)

// Both systems exercise the same built renderer. Include measurements and
// screenshots only when the deterministic graph and all outputs agree.
const stress = [read('evidence/pressure.json'), raw('mac', 'pressure')]
const mix = [read('evidence/topology-mixed.json'), raw('mac', 'topology-mixed')]
for (const [i, result] of stress.entries()) {
  assert.equal(result.platform, i ? 'darwin' : 'win32')
  assert.equal(result.shortcuts, i ? 'Meta' : 'Control')
  assert.equal(result.modelRequests, 0)
  assert.equal(result.external, 0)
  assert.equal(result.dispatch.length, 6)
  assert.equal(result.interruptions.length, 8)
  assert.equal(result.frames.length, 6)
  assert.ok(result.frames.every(f => f.samples === 90 && f.p95Ms < 100))
  assert.ok(result.dispatch.every(r => r.nodes === 512 && r.inputsCompared === r.links && r.inFlight === 0))
  assert.equal(result.interactions.undoRedoAtLimit, 40)
  assert.equal(Object.keys(result.images).length, 15)
  for (const colors of [result.palette.light, result.palette.dark])
    assert.ok(Object.keys(colors).length === 6 && Object.values(colors).every(n => n > 100))
  for (const [file, digest] of Object.entries(result.images)) {
    assert.match(file, /^network-[a-z0-9-]+\.png$/)
    const target = 'evidence/' + (i ? 'mac/' : '') + file
    assert.equal(await fileHash(join(root, target)), digest)
    checks.set(target, digest)
  }
  assert.equal(mix[i].nodeCount, 65536)
  assert.equal(mix[i].comparisons, 524288)
  assert.equal(mix[i].blockedCycles, 128)
  assert.equal(mix[i].modelRequests, 0)
  assert.equal(mix[i].plots.length, 128)
}
assert.equal(stress[0].html, stress[1].html)
assert.deepEqual(stress[0].interactions, stress[1].interactions)
for (const field of ['fingerprint', 'sources', 'plots', 'planned', 'historyUses'])
  assert.deepEqual(mix[0][field], mix[1][field], field)
const wire = read('evidence/model-wire.json')
const macWire = raw('mac', 'model-wire')
assert.equal(wire.platform, 'win32')
assert.equal(macWire.platform, 'darwin')
assert.deepEqual({ ...wire, platform: 'darwin' }, macWire)
assert.equal(wire.version, version)
assert.ok(!wire.liveAccount && !wire.paidRequests && wire.endpoints === 'loopback')
assert.ok(wire.indexed === 96 && wire.custom === 4 && wire.proof.length === wire.indexed + wire.custom)
assert.equal(
  wire.received,
  wire.proof.reduce((total, row) => total + 1 + row.levels.length, 0)
)
const shipped = join(root, 'Windows/AG Desktop/resources/runtime')
assert.equal(
  wire.adapterSHA256,
  await fileHash(join(shipped, 'node_modules/@deepseek-ai/dsh-llm-pi-ai/lib/index.js'))
)
assert.equal(wire.presetsSHA256, await fileHash(join(shipped, 'presets.mjs')))
assert.equal(wire.pluginSHA256, await fileHash(join(shipped, 'ag-ui/client.js')))
assert.equal(wire.scriptSHA256, await fileHash(join(here, 'test-model-wire.mjs')))
const wireSummary = {
  indexed: wire.indexed,
  custom: wire.custom,
  requestsPerPlatform: wire.received,
  paidRequests: 0
}
for (const file of [
  'evidence/model-wire.json',
  'evidence/mac/model-wire.json',
  'evidence/office-files.json',
  'evidence/mac/office-files.json',
  'evidence/mac/pressure.json',
  'evidence/mac/topology-mixed.json'
])
  checks.set(file, await fileHash(join(root, file)))

// Item 7. Each build passed the approval gate above. Here the two receipts must also
// agree with each other and with the staged clients: one viewport and device scale,
// the same Electron, app and three patched DSH clients, the same geometry and
// semantics. Only the native font stack, accent, focus ring and shadow may differ,
// and none of them is read from a receipt.
assert.ok(Array.isArray(info.presentation), 'The component inventory lists the patched clients')
const approvals = compareApprovals(raw('native', approvalReceipt), raw('mac', approvalReceipt), {
  version,
  clients: approvalClients(shipped, info.presentation)
})

// Only cases present in the signed-off local QA allowlist are displayed.
// Never glob a user profile, workspace or even a whole output directory.
const screenshotReview = screenGroups()
const groups = [
  ...screenshotReview,
  [
    '子智能体',
    '每步共用模型请求上限。图内范围随布局保存。修改原生插件会影响本机当前账户的其他会话。',
    `
diagram-parallel-children 两个子智能体回传结果
diagram-concurrent-left 左支写入 · 单次允许
diagram-concurrent-right 右支写入 · 单独拒绝
diagram-concurrent-audit 双分支审批记录
diagram-overlap 并发期间的调用数
diagram-resumed 继续追问同一子智能体
diagram-team 子智能体深度与并行数量
diagram-team-saved 在图上保存原生设置
diagram-team-group 允许图内同组模型
diagram-team-dark 子智能体设置 · 深色
diagram-authorize 勾选一组模型
diagram-authorized 一次授权两个模型
diagram-restored 撤销并恢复原有设置
diagram-authorized-dark 同步原生插件默认模型
diagram-limits 核对原生插件限制
diagram-models 原生模型选择偏好
diagram-fork 在不同权限下完成委派
diagram-delegated 子智能体交回任务
diagram-execution 委派步骤执行记录
diagram-outside 拒绝唤醒上一轮子任务`
  ],
  [
    '推理与用量',
    '主对话与子智能体可以分别设置推理强度。模型能力来自已授权目录或已核实的模型记录。示例用量来自受控协议测试。',
    `
threads-ready 打开会话工具
threads-tuning 主聊与子任务的推理偏好
threads-breakdown 上下文占用明细
threads-usage 输入与输出用量
threads-first 首轮答复`
  ],
  [
    '推理与用量 · EN',
    '主对话与子智能体可以分别设置推理强度。模型能力来自已授权目录或已核实的模型记录。示例用量来自受控协议测试。',
    `
en-threads-ready 打开会话工具
en-threads-tuning 主聊与子任务的推理偏好
en-threads-breakdown 上下文占用明细
en-threads-usage 输入与输出用量
en-threads-first 首轮答复`
  ],
  [
    '会话间沟通',
    '分叉和转交草稿不会直接请求模型，打开收件会话确认后再发送。收件会话保留自己的分组和审批设置。',
    `
threads-fork 选择分叉
threads-forked 独立会话
threads-transfer 选择接收会话
threads-reply 核对转交内容
threads-delivered 接收方回复
threads-draft 未发草稿
threads-preserved 离开再返回后草稿仍在`
  ],
  [
    '会话间沟通 · EN',
    '分叉和转交草稿不会直接请求模型，打开收件会话确认后再发送。收件会话保留自己的分组和审批设置。',
    `
en-threads-fork 选择分叉
en-threads-forked 独立会话
en-threads-transfer 选择接收会话
en-threads-reply 核对转交内容
en-threads-delivered 接收方回复
en-threads-draft 未发草稿
en-threads-preserved 离开再返回后草稿仍在`
  ],
  [
    '节点和子对话',
    '使用随包 Harness 与受控模型响应。继续原子任务时父会话也可能产生模型请求。希望独立交流时可分叉。',
    `
threads-node 设置节点模型与推理强度
threads-permissions 矮窗口 · 全图权限
threads-team 矮窗口 · 子智能体
threads-model-grants 矮窗口 · 模型授权
threads-stage 指挥图纸节点完成
threads-stage-chat 打开节点会话
threads-stage-follow 继续询问节点
threads-branches 浏览子任务
threads-child-chat 子智能体对话
threads-continued 接着原有上下文提问
threads-adjusted 单独调整子对话强度
threads-child-fork 分叉为独立对话
threads-independent 独立对话已打开`
  ],
  [
    '节点和子对话 · EN',
    '使用随包 Harness 与受控模型响应。继续原子任务时父会话也可能产生模型请求。希望独立交流时可分叉。',
    `
en-threads-node 设置节点模型与推理强度
en-threads-permissions Short window · Graph permissions
en-threads-team Short window · Subagents
en-threads-model-grants Short window · Model access
en-threads-stage 指挥图纸节点完成
en-threads-stage-chat 打开节点会话
en-threads-stage-follow 继续询问节点
en-threads-branches 浏览子任务
en-threads-child-chat 子智能体对话
en-threads-continued 接着原有上下文提问
en-threads-adjusted 单独调整子对话强度
en-threads-child-fork 分叉为独立对话
en-threads-independent 独立对话已打开`
  ],
  [
    '本机历史',
    '仅在隔离环境中使用测试记录。打开本机来源后才检查已知目录，导入选中的可见消息。导入不会重放工具或沿用旧权限。',
    `
threads-local 检测本机来源
threads-files 可用会话
threads-preview 预览选中记录
threads-imported 导入为独立会话
threads-resumed 继续本地历史
threads-saved 已保存的会话
threads-text 查看文字记录
threads-local-fork 从历史分叉
threads-local-fork-resumed 继续分叉对话
threads-restored 恢复会话清单
threads-reopened 重开对话
threads-after-restart 重启后继续
threads-nested-restore 重启后回到子任务`
  ],
  [
    '本机历史 · EN',
    '仅在隔离环境中使用测试记录。打开本机来源后才检查已知目录，导入选中的可见消息。导入不会重放工具或沿用旧权限。',
    `
en-threads-local 检测本机来源
en-threads-files 可用会话
en-threads-preview 预览选中记录
en-threads-imported 导入为独立会话
en-threads-resumed 继续本地历史
en-threads-saved 已保存的会话
en-threads-text 查看文字记录
en-threads-local-fork 从历史分叉
en-threads-local-fork-resumed 继续分叉对话
en-threads-restored 恢复会话清单
en-threads-reopened 重开对话
en-threads-after-restart 重启后继续
en-threads-nested-restore 重启后回到子任务`
  ],
  [
    'English',
    '以英文进入应用，检查原生工作台、设置与窄窗口。测试资料和用户输入保留原语言。',
    `
en-signin 登录页
en-customer-workspace 选择工作区
en-history 历史会话
en-electron-native 原生工作区
en-electron-narrow 窄屏工作区
en-locale-home 主界面
en-locale-profile 账户与余额
en-locale-devices 设备与授权
en-locale-devices-mid 中等宽度设备布局
en-locale-devices-small 窄屏设备布局
en-locale-routes 指挥模式 · 自动路由偏好
en-locale-general 常规设置
en-locale-options 选择语言
en-locale-chinese 切换至中文
en-locale-modes-zh 中文权限模式
en-locale-draft 切换时保留草稿
en-locale-context-dark 深色上下文
en-locale-context-small 窄屏上下文
en-locale-memory 会话记忆和指令
en-locale-permission 权限选择
en-locale-ask 已选择每次询问 · 保留草稿
en-locale-plugins 插件
en-locale-restored 语言恢复`
  ],
  [
    '上下文压缩',
    '在隔离会话中使用真实 Harness 压缩流程。手动整理需确认。自动整理达到 70% 阈值后由引擎触发。两者都可能产生模型费用。',
    `
en-compact-confirm 手动压缩前确认
en-compact-manual 手动压缩完成
en-compact-threshold 占用超过自动压缩点
en-compact-automatic 自动压缩后继续答复`
  ],
  [
    '图纸权限',
    '更换本轮权限后只做一次全图确认。若选择「每次询问」，每个实际工具请求仍会由用户决定。',
    `
diagram-menu 全图权限
diagram-compact 窄窗口权限
diagram-batch 对所选步骤禁用工具
diagram-expanded 每步请求上限
diagram-dark 深色权限菜单
diagram-ask 在会话中审批
diagram-child-approve 确认子任务分工
diagram-child-raw 核对原始参数
diagram-child-deny 拒绝子任务写入
diagram-restricted 限制单个步骤
diagram-audit-tools 定位禁用工具的步骤
diagram-audit-decision 核对被拒绝的审批
diagram-audit-model 拒绝图外模型
diagram-before-start 发送前取消 · 零请求
diagram-stopping 发出终止请求
diagram-stopped 停止后无延迟写入`
  ],
  [
    '指挥画布',
    '按节点安排分工、分组和模型。执行时保留本轮布局，之后修改模板不会改变这次回放。',
    `
studio-canvas Composite · 节点与连线
studio-subgraph 保存和插入子图
studio-router 自动匹配图纸
studio-auto 按任务选择方案
studio-unavailable 不可用模型提示
studio-armed 图纸准备就绪
studio-progress 追踪任务进度
studio-execution 核对执行图
studio-replay 重开最近一次运行
studio-separate 多项独立交付
studio-parallel 并行分支
studio-complete 会话内显示最终答复
studio-dense 高密度分层
studio-weave 交织拓扑`
  ],
  [
    '隐藏启动',
    '仅 Mac。已校验的压缩包解压出临时副本，增加阻止窗口显示的启动保护，再做本地签名。启动器代码段、渲染器和原应用代码保持一致。没有使用真实账户或系统钥匙串。',
    `launcher Apple Silicon 启动器与登录页
launcher-en Apple Silicon 英文启动器与登录页`
  ],
  [
    '工作台',
    '此处为应用内容截图。Mac 隔离窗口禁止显示，系统原生红绿灯不在网页渲染层中，位置由窗口接口另行测量。',
    `
customer-welcome 安装后首次启动
customer-workspace 选择工作目录
customer-native 正式程序入口
studio-home 原生会话
hub-home 侧栏与首页
hub-rest 标志静止状态
hub-wordmark ASCII 同步动效
hub-workspace 工作区
hub-side 侧栏
hub-tabs 标签栏
hub-more 更多操作
hub-terminal 原生终端
hub-browser 内置浏览器
hub-dark 深色主题
frame-native 系统标题栏
frame-native-narrow 紧凑标题栏
frame-native-dark 深色标题栏
frame-native-rail 收起侧栏`
  ],
  [
    '账户与设置',
    '示例余额、身份、设备和模型均来自隔离测试。设备分级管理的服务端仍属本地候选。',
    `
hub-account 账户余额与个人资料
hub-account-narrow 紧凑个人资料
hub-device 设备代号和密钥锁
hub-device-narrow 设备设置窄窗口
studio-profile 默认分组与模型
studio-subscription 订阅额度
studio-group 会话分组
group-blank 仅授权一组 · 空白会话
group-required 原分组已撤销 · 保留原对话
group-proposal 重选前核对分组与模型
group-confirmed 用户确认 · 对话继续
group-retired 正在输入时模型下架 · 暂停发送
group-restored 重选可用模型 · 草稿保留
group-resumed 手动发送后新模型接续上下文
hub-settings 原生设置入口
hub-general 通用设置`
  ],
  [
    '工具与审批',
    '使用临时目录验证原生文件工具、拒绝执行和会话反馈。图中测试资料不来自用户文件。',
    `
direct-read 读取文件前确认
direct-write 审阅待写入内容
direct-raw 展开原始参数
direct-write-small 窄窗口长文审批
task-opening 打开测试任务
task-delivered 交付文件
task-hint 收起辅助说明
command-native 原生命令
command-question 操作中提问
command-approval 命令审批
approval-ask 始终询问
approval-deny 拒绝执行
approval-escalation 额外权限
permission-picker 会话访问模式
studio-approve 结合对话上下文审批
studio-approve-narrow 审批窄窗口
studio-deny 拒绝本次操作
studio-question 查看待确认事项
studio-answers 提交答案
studio-cancel 中断执行`
  ],
  [
    '插件与语音',
    '用隔离音源测试本机识别和语音朗读。未录制用户的麦克风或桌面。电脑操作仅验证原生模块、设置和关闭。',
    `
hub-plugins 插件目录
hub-add 添加插件
hub-extensions-narrow 窄窗口插件目录
hub-subagent 子智能体插件
hub-connectors 连接器
voice-settings 选择输入与引擎
voice-narrow 窄窗口语音设置
voice-composer 语音入口
voice-record 隔离音频输入
voice-draft 本地转写结果
voice-read 本地语音输出
voice-denied 麦克风未授权
voice-computer 电脑操作插件`
  ],
  [
    '压力测试',
    '两端画布专项。独立测试窗口用示例分组验证图形、连线、快捷键和调度，零模型请求。实际工作区与盾牌入口请看「指挥画布」及「图纸权限」。',
    `
network-dense 密集分层
network-dense-dark 密集分层 · 深色
network-detail 节点详情
network-small 小窗口
network-cross-layer 跨层连线
network-weave 依赖交织
network-isolate 隔离选区
network-neighbors 邻接节点
network-project 项目图
network-project-dark 项目图 · 深色
network-progress 大图执行进度
network-execution 执行回放
network-following 跟随执行
network-dense-budget 预算上限
network-approval 发送确认`
  ],
  [
    '隔离管理',
    '只在本地主管服务和测试数据验证，未发布主管服务端。授权、密钥与分组受既有 AG 规则限制。',
    `
device-waiting 等待分配
device-supervised 已受管设备
device-admin 主管分组授权
device-admin-mobile 窄屏主管操作`
  ]
]

const service = process.argv.includes('--with-service')
  ? siteReview(root, version, win.build, checks)
  : undefined
const effort = service ? effortReview(root, version, wire, service.result) : undefined
if (service) groups.splice(screenshotReview.length, 0, ...service.pictures)
if (effort) {
  const { forwarded, denied, adjusted, indexed } = effort.data
  service.result.effort = { forwarded, denied, adjusted, indexed, isolated: true, host: 'win32' }
}
for (const lang of ['zh', 'en']) {
  const en = lang === 'en'
  const names = lines =>
    lines
      .trim()
      .split('\n')
      .map(line => (en ? 'en-' : '') + 'tools-' + line)
      .join('\n')
  groups.push(
    [
      en ? 'Tools · EN' : '技能与连接器',
      en
        ? 'Real DSH and a temporary stdio server. No personal agent configuration or external sign-in.'
        : '在隔离目录检验技能和 MCP 链接。连接器目录不代表第三方账号已登录。',
      names(`
slash 命令搜索
skills 发现本机技能
selected 批量选择
mcp 已知配置中的服务
connected MCP 已连接
apps 连接器目录
linked 选用外部技能
invoked 调用本机 MCP
changed 配置变更暂停使用
native 原生连接器
resumed 重启后恢复
server 原生添加服务`)
    ],
    [
      en ? 'Previews · EN' : '本地图片与图表',
      en
        ? 'Six forms of local image links, a delayed file, offline charts and constrained SVG.'
        : '六种本地链接与延迟生成的图片。图表在本机渲染，按需导出。',
      names(`
dollar 输入 $ 选择技能
retry 图片尚未写入
inline 原位恢复预览
zoom 查看大图
diagram 流程图
diagram-zoom 放大关系图
diagram-sequence 时序图
diagram-class 类图
diagram-er 实体关系图
diagram-state 状态图
diagram-xy 坐标图
chart 交互图表
chart-table 查看原始数据
safety 无效和不安全内容的处理`)
    ],
    [
      en ? 'Images · EN' : '读图与生图',
      en
        ? 'Synthetic PNG returned by a loopback peer. Tests opt-in, one request and an inline image. No paid inference.'
        : '合成 PNG 仅用于检查权限、次数和文件显示。没有调用付费模型。',
      names(`
images 查看分组图片能力
declined 取消操作 · 零提交
image-command 原生 /image 菜单
image-options 选择图片模型和尺寸
generated 单次生图 · 测试图片
vision-input 粘贴图片
vision 图片已送达模拟上游
image-locked 只读会话 · 不提交、不保存`)
    ]
  )
}

const scenes = []
const used = new Set()
const seen = new Set()
const categories = []
const describe = (os, path) => {
  assert.ok(!used.has(path), path)
  used.add(path)
  const bytes = readFileSync(join(root, path))
  assert.equal(bytes.readUInt32BE(0), 0x89504e47)
  const width = bytes.readUInt32BE(16),
    height = bytes.readUInt32BE(20)
  assert.ok(width >= 100 && height >= 80 && width <= 10000 && height <= 10000)
  const hash = createHash('sha256').update(bytes).digest('hex')
  assert.equal(checks.get(path), hash, path)
  return { os, path, width, height }
}
for (const [group, blurb, fileList] of groups) {
  if (group === '隔离管理' && !checks.has('evidence/device-admin.png')) continue
  categories.push(group)
  for (const line of fileList.trim().split('\n')) {
    const [id, ...label] = line.trim().split(' ')
    assert.match(id, /^[a-z0-9-]+$/)
    assert.ok(!seen.has(id) && label.length, id)
    seen.add(id)
    const shots = []
    const name = id + '.png'
    if (service?.ids.includes(id))
      shots.push(
        describe('win', service.packagePaths(false, name)),
        describe('mac', service.packagePaths(true, name))
      )
    else if (id === 'launcher' || id === 'launcher-en') shots.push(describe('mac', 'evidence/mac/' + name))
    else if (id.startsWith('network-')) {
      shots.push(describe('win', 'evidence/' + name), describe('mac', 'evidence/mac/' + name))
    } else if (id.startsWith('device-')) shots.push(describe('win', 'evidence/' + name))
    else {
      assert.ok(win.files[name], name)
      shots.push(describe('win', 'evidence/native/' + name))
      if (mac.files[name]) shots.push(describe('mac', 'evidence/mac/' + name))
      else assert.ok(name.startsWith('frame-native'), name)
    }
    scenes.push({ id, group, title: label.join(' '), blurb, shots })
  }
}
for (const [dir, suite] of [
  ['native', win],
  ['mac', mac]
])
  for (const name of Object.keys(suite.files).filter(s => s.endsWith('.png')))
    assert.ok(used.has('evidence/' + dir + '/' + name), name)
// The gallery shows every approval frame as one Windows and one Mac capture, both at
// the pixel size the receipts claim. A frame at another size is not comparable.
const approvalScenes = scenes.filter(s => approvalFrames.includes(s.id))
assert.equal(approvalScenes.length, approvalFrames.length)
for (const scene of approvalScenes)
  assert.deepEqual(
    scene.shots.map(({ os, width, height }) => [os, width, height]),
    ['win', 'mac'].map(os => [os, ...approvalPixels]),
    scene.id
  )
const shared = scenes.filter(s => s.shots.length === 2).length
assert.equal(shared, rows[1].screenshots + Object.keys(stress[1].images).length + (service?.ids.length ?? 0))
const summary = {
  ...pair,
  platforms: rows,
  modelRequests: wireSummary,
  approvals,
  screenshots: used.size,
  service: service?.result,
  paired: shared,
  scenes: scenes.length,
  graphStress: {
    layouts: mix[0].plots.length,
    steps: mix[0].nodeCount,
    edges: mix[0].comparisons,
    fingerprint: mix[0].fingerprint,
    matching: true,
    paidCalls: 0,
    runs: stress.map(test => ({
      platform: test.platform,
      modifier: test.shortcuts,
      viewports: test.viewports.length,
      maximumP95Ms: Math.max(...test.frames.map(f => f.p95Ms)),
      heapGrowthMB: test.memory.growthMB
    }))
  },
  macMinimum: extra.minimum,
  macTargets: extra.nativeTargets,
  macHiddenCopy: launcher,
  macSignature: extra.signature,
  macNotarized: extra.notarized,
  scope:
    'Private review. Same ASAR and AG adapters. Local fixtures run on the shipped DSH runtime. Synthetic accounts only. No physical Mac desktop interaction, Keychain, microphone or paid model test.'
}
const data = { version, shared, scenes, categories, total: used.size }
const html = readFileSync(join(here, 'gallery.html'), 'utf8')
assert.equal(html.split('__AG_REVIEW__').length, 2)
const save = async (name, content) => {
  writeFileSync(join(root, name), content)
  checks.set(name, await fileHash(join(root, name)))
}
await save(
  'gallery.html',
  html.replace('__AG_REVIEW__', () => JSON.stringify(data).replaceAll('<', '\\u003c'))
)
const scopePage = readFileSync(join(here, 'review-scope.html'), 'utf8')
const theme = html.match(/<style>([\s\S]*?)\n\s*\*\s*\{/i)?.[1]
assert.ok(theme?.includes('--attention') && theme.includes('prefers-color-scheme'))
if (effort) {
  const page = readFileSync(join(here, 'review-models.html'), 'utf8')
  assert.equal(page.split('__AG_MODELS__').length, 2)
  assert.ok(page.includes('/*__AG_TOKENS__*/'))
  await save('evidence/gateway-effort.json', effort.raw)
  await save(
    'models.html',
    page
      .replace('/*__AG_TOKENS__*/', () => theme)
      .replace('__AG_MODELS__', () => JSON.stringify(effort.data).replaceAll('<', '\\u003c'))
  )
}
const scope = {
  version,
  source: pair.nativeProfile.source,
  service: service?.result,
  entries: info.list,
  modules: pair.nativeProfile.moduleCount,
  unique: pair.nativeProfile.uniqueEntryFiles
}
assert.equal(scopePage.split('__AG_SCOPE__').length, 2)
assert.ok(scopePage.includes('/*__AG_TOKENS__*/'))
await save(
  'scope.html',
  scopePage
    .replace('/*__AG_TOKENS__*/', () => theme)
    .replace(/<!--service-begin-->[\s\S]*?<!--service-end-->/, block => (service ? block : ''))
    .replace('__AG_SCOPE__', () => JSON.stringify(scope).replaceAll('<', '\\u003c'))
)
await save('evidence/cross-platform.json', JSON.stringify(summary, null, 2) + '\n')
writeFileSync(
  join(root, 'SHA256SUMS'),
  [...checks]
    .sort(([a], [b]) => a.localeCompare(b, 'en'))
    .map(([k, h]) => h + '  ' + k)
    .join('\n') + '\n'
)
console.log(
  'Matched',
  Object.keys(pair.sharedFiles).length,
  'identical payloads,',
  scenes.length,
  'scenes,',
  shared,
  'pairs,',
  used.size,
  'screenshots,',
  checks.size,
  'checksums'
)

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { version, releaseImage, writeGuide } from './guide-assets.mjs'

// Curated tour, not a replay of user sessions. The pairs below are taken from
// the isolated protocol run, not application storage or a live account.
const pages = [
  [
    'usage',
    [
      '主对话',
      '先看上下文还剩多少',
      '输入框上方显示当前占用、窗口上限和自动压缩位置。点开能看到上次请求的输入量。',
      '带 ~ 的占用是当前估算，账单以 AG 的用量明细为准。'
    ],
    [
      'Main chat',
      'Check your context before sending',
      'Above the composer, read the estimated size, window and auto-compact point. Open Context to see the most recent input count.',
      'A value marked ~ is an estimate. Check AG usage for billing.'
    ]
  ],
  [
    'tuning',
    [
      '推理强度',
      '分别设置主聊和子任务',
      '打开「推理」。左边调整当前对话，右边设置本分组使用此模型的新委派。图中主聊选高，子任务选低。',
      '这里显示请求档位。分组可能限制、调整或拒绝该档。型号未知时保留服务默认。'
    ],
    [
      'Thinking effort',
      'Set separate levels for new subtasks',
      'Open Thinking. The first choice applies to this chat. Subagent effort applies to new delegations using this model in this group. Here the chat uses High and subtasks use Low.',
      'This is the level you request. A group can cap, remap or reject it. Unknown models use the service default.'
    ]
  ],
  [
    'breakdown',
    [
      '自动压缩',
      '调整上限，查看压缩点',
      '示例将本分组的这个模型调到 64,000 tokens，自动压缩点随之变为 44,800。留空可恢复默认容量。',
      '70% 由 Harness 控制。点「立即压缩」后还需确认。手动和自动摘要都可能产生多次模型调用。'
    ],
    [
      'Auto-compact',
      'Set a smaller context window',
      'In this example a 64,000-token limit puts the threshold at 44,800. The limit affects every chat using this model in this group. Clear the limit to reset it.',
      'Harness sets the threshold at 70%. Compact now asks for confirmation. Either automatic or manual summaries may need several paid requests.'
    ]
  ],
  [
    'node',
    [
      '图纸节点',
      '给每一步选模型和强度',
      '打开指挥画布，点选节点，在右侧确认分组、模型、推理强度和容量。可以框选多个节点，统一设置可用的档位。',
      '顶部盾牌控制本轮全图权限。不同模型可选档位不同，运行之前核对请求上限。'
    ],
    [
      'Graph steps',
      'Tune the model at each step',
      'In Command graph, select a step. Check its group, model, effort and context on the right. Select multiple steps to set a level they support together.',
      'Use the shield for permissions across the run. Check the request limits before you start.'
    ]
  ],
  [
    'permissions',
    [
      '全图权限',
      '先选本轮边界，再启动图纸',
      '点画布上的盾牌，选择跟随会话、只读、工作区内修改、每次询问、自动审查或完全访问。下方可限制每步的请求数。',
      '完全访问允许跨工作区修改。需要更窄的权限时，选中相关步骤并禁用工具。每次询问仍会逐项审批。'
    ],
    [
      'Graph permissions',
      'Set the boundary for this run',
      'Open the shield. Choose Follow session, Read only, Workspace edits, Always ask, Auto review or Full access. Set the request limit for each step below.',
      'Full access can change files outside your workspace. To restrict specific steps, select them and disable tools. Always ask still prompts for each action.'
    ]
  ],
  [
    'team',
    [
      '子智能体设置',
      '控制委派深度和并行量',
      '图中一个分支占一层。需要分支再分派时，启用二级委派并保存。默认跟随本步模型，可在模型授权中勾选本组的其他模型。',
      '深度和并发属于当前设备与账户的插件设置，会影响其他会话。子智能体与所属步骤共用请求上限。'
    ],
    [
      'Subagent settings',
      'Control delegation and parallel work',
      'A graph branch uses one level. Enable nested tasks and save to let a branch delegate again. The step model is the default. Check Model access to allow other models in its group.',
      'Saved depth and parallelism affect other sessions on this device and account. Subtasks share the step’s request budget.'
    ]
  ],
  [
    'stage',
    [
      '执行记录',
      '追溯每一步的模型和用量',
      '在结果中打开执行图，点选节点。右侧可查看本步的模型、强度、输入量、上下文上限、权限及委派记录。点「打开步骤会话」继续。',
      '打开记录不会重新执行图纸。这里显示的是某次请求的输入量，当前可用空间请在会话里查看。'
    ],
    [
      'Step log',
      'Review a step before following up',
      'Open the run graph from a completed task and select a step. Check its model, thinking effort, input count, context window, permissions and delegations. Choose Open step chat to continue.',
      'Inspecting a step does not rerun the graph. Input tokens for a past call are distinct from the space left in the current context.'
    ]
  ],
  [
    'branches',
    [
      '子会话',
      '把节点和子任务放到左栏',
      '打开「会话与子任务」，按本次任务或子智能体筛选。点一行进入主视图，用图钉固定到左栏。也可以从执行记录直接打开节点。',
      '打开和固定不请求模型。追问后仍保留节点名，悬停可核对上级和最新标题。'
    ],
    [
      'Subtasks',
      'Bring a step into the main view',
      'Open Sessions and subtasks. Filter by task or subagent. Open a row to see the chat in the main view, or pin it to the sidebar. You can also open steps from the run history.',
      'Opening and pinning use no model calls. Pins keep their step names. Hover for the parent and latest title.'
    ]
  ],
  [
    'adjusted',
    [
      '续聊与分叉',
      '选择是否继续原有协作',
      '直接追问可能唤醒上级并产生额外费用。点「上级会话」可返回。选「分叉单聊」会复制已完成的对话，不调用模型。AG 会尝试为副本设置「每次询问」。若无法确认保存，列表中的副本可能沿用原权限。',
      '从 AG 的「会话与子任务」列表或其中「固定到左栏」的快捷方式打开副本时，可能看到「打开并核对」。从 DSH 工作区列表打开，即使已选「置顶会话」，也可能没有提醒。重连或重启后提醒可能消失。发送、转交或运行工具前，请核对副本的权限、分组和模型。打开输入框旁的权限菜单查看勾选项。无法确认时，先不要使用它。'
    ],
    [
      'Continue or fork',
      'Keep the link or start a separate chat',
      'Replying can wake the parent and incur extra charges. Choose Parent session to go back. Fork chat copies completed turns without calling a model. AG tries to set the copy to Always ask. If AG can’t confirm the save, the copy may stay in the list with its original permissions.',
      'AG may offer “Open to check” from “Sessions and subtasks” or a shortcut added there with “Pin to sidebar”. The DSH workspace list can open the copy without warning, even after “Pin session”. Reconnecting or restarting can clear the reminder. Check the copy’s permissions, group and model before sending, handing off or running tools. Open the permissions menu by the message box to see the selected option. If you’re unsure, leave it unused.'
    ]
  ],
  [
    'transfer',
    [
      '跨会话转交',
      '核对接收方后再发送',
      '在会话列表找到目标，点「从当前会话转交」。可选择引用上一条答复，编辑文字，再决定放入草稿或直接发送。',
      '草稿不调用模型，也不会覆盖原稿。直接发送使用接收方的分组、模型和权限。接收方可以回复。'
    ],
    [
      'Hand off',
      'Send just the text you choose',
      'In the session list, find the destination and choose Hand off from current session. Optionally quote the last answer. Review the text and the receiving model.',
      'Saving a draft uses no model and preserves existing drafts. Sending uses the receiving chat’s group and permissions. The other chat can reply.'
    ]
  ],
  [
    'local',
    [
      '本机记录',
      '在本机寻找历史对话',
      '进入「会话与子任务 → 本机记录」。打开后才检查当前用户常用的 Harness、T3 Code、Codex 和 Claude Code 目录。选择来源后再读列表。',
      '只能打开可访问且能识别的本机来源。列表和预览不调用模型。'
    ],
    [
      'Local history',
      'Find sessions on this computer',
      'Open Sessions and subtasks → Local history. AG checks standard folders for Harness, T3 Code, Codex and Claude Code when you open this view. Choose a source to list sessions.',
      'Only available sources can be opened. Browsing and previewing make no model requests.'
    ]
  ],
  [
    'preview',
    [
      '导入与继续',
      '只带走核对过的对话文字',
      '选中一条记录，核对目标文件夹和预览。导入副本从「每次询问」开始。可接着提问或分叉，原记录不变。',
      '不重放工具或复制附件和授权。自动遮盖不一定找出全部敏感文字。继续发送时，模型会收到导入内容。'
    ],
    [
      'Import and continue',
      'Review the text before you copy it',
      'Select a session. Check its preview and destination. The copy starts in Always ask mode. Continue or fork without changing the original.',
      'Tools, attachments and grants stay behind. Automatic masking may miss sensitive text. Your next message shares the imported history with the selected model.'
    ]
  ]
]
const data = {}
for (const [id] of pages) {
  assert.ok(!Object.hasOwn(data, id))
  data[id] = {}
  for (const host of ['native', 'mac']) {
    data[id][host] = ['', 'en-'].map(prefix => releaseImage(host, prefix + 'threads-' + id))
  }
}
const template = readFileSync(join(import.meta.dirname, 'sessions.html'), 'utf8')
const guide = template
  .replace('__VERSION__', version)
  .replace('__PAGES__', () => JSON.stringify(pages).replaceAll('<', '\\u003c'))
  .replace('__SHOTS__', () => JSON.stringify(data))
writeGuide('sessions', guide, pages.length * 4)

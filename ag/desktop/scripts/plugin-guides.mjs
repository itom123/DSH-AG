// Upstream's illustration-only detail pages take most of a short screen.
// Replace that single preview with local instructions, retaining all other
// Markdown and the native settings, disclosure, source and diagnostics.
import { readFile, writeFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
export const routes = {
  'client-ui-connectors': [
    '在「连接器」里添加服务或自定义 MCP 服务器，连接前请核对服务地址和授权范围。',
    'Open Connectors to add a service or an MCP server. Check the address and permissions before connecting.'
  ],
  'cua-bundle': [
    '先选择允许操作的应用。开启实时预览可查看操作过程，使用系统鼠标和键盘仍需在当前会话中确认。切换会话不会停止任务，请在原会话中选择「停止生成」，并单独删除不需要的排队消息。',
    'Choose which apps the agent can use. Live preview shows its actions. System mouse and keyboard control still requires confirmation in the session. Switching conversations won’t stop a task, so choose “Stop generating” in the original conversation and remove unwanted queued messages.'
  ],
  'experimental-auto-review': [
    '在输入框的访问模式菜单里选择自动审查。未自动通过的请求会留在对话中，由你决定。AG_> 已内置并始终开启，无需在这里启用。',
    'Choose auto review in the access menu below the composer. Requests that need your decision stay in the conversation. It is built into AG_> and always on, so there is nothing to turn on here.'
  ],
  'experimental-badge-skill-bundle': [
    '在会话中打开技能列表，选择徽章技能后说明希望展示的内容。',
    'Open the skills list in a conversation, choose the badge skill and describe what you want to show.'
  ],
  'experimental-cot-translation-bundle': [
    '在回复里展开思考部分读取译文，可随时切回原文。展开时，思考文字会发送到所选的第三方翻译服务（默认微软 Bing），其中可能包含私有代码和对话细节。',
    'Expand the thinking section of a reply to read the translation. You can switch back to the original. Expanding sends the reasoning text to the third-party translation service you choose (Microsoft Bing by default), and it can include private code and conversation details.'
  ],
  'experimental-forge-bundle': [
    '将会话关联到 GitHub 拉取请求，即可跟踪检查、评审意见和文件变更。',
    'Link a conversation to a GitHub pull request to follow checks, reviews and changed files.'
  ],
  'experimental-inspector-profile': [
    '从侧栏打开会话数据诊断或 Node.js 控制台。日志可能包含工作区和会话内容，请谨慎分享。',
    'Open diagnostics or the Node.js console in the sidebar. Review logs for workspace and conversation data before sharing.'
  ],
  'experimental-plugin-market-bundle': [
    '添加可信的插件索引地址后，在「发现」中查看和安装。安装前请核实发布者与代码来源。',
    'Add a trusted plugin index and open Discover. Check the publisher and source before installing any code.'
  ],
  'experimental-ralph-bundle': [
    '设置目标、结束条件和轮次上限。每轮都会启动新的智能体，可能产生额外用量。',
    'Set a goal, a stopping condition and a round limit. Each round runs a fresh agent and can incur additional usage.'
  ],
  'experimental-session-search': [
    '在当前会话中说明要找的旧任务、关键词或日期范围。',
    'Describe an earlier task, keywords or a date range in the current conversation.'
  ],
  'experimental-session-titles-bundle': [
    '默认情况下，为新会话生成侧栏标题可能会额外调用一次模型。开启此选项后，你再发消息时，AG_> 可能会把你在同一会话中发过的文字再次发给标题模型，包括插件暂停期间发的文字。更新标题可能会增加费用。\n\n无论是否开启此选项，停止回复后仍可能单独发出标题请求。根据标题模型的设置，请求可能发往其他已授权分组。',
    'By default, a new conversation may use one extra model call for its sidebar title. With this option on, AG_> may resend your earlier text from the same conversation to the title model whenever you send a message. This can include text sent while plugins were paused. Title updates may cost more.\n\nWith either setting, AG_> may send a separate title request after you stop a reply. The title model can use another authorised group if configured to do so.'
  ],
  'experimental-terminal-bundle': [
    '可在任务中启动持续运行的进程，再查看输出或停止它。操作仍受当前会话的权限限制。',
    'Start a long-running process, check its output or stop it. The session’s current access rules still apply.'
  ],
  'experimental-tool-worktree': [
    '在 Git 仓库里要求智能体为任务创建独立工作树，在新分支中处理改动。',
    'In a Git repository, ask the agent to create a separate worktree and work on a new branch.'
  ],
  'session-auto-resume': [
    '开启后，AG_> 退出时仍在工作的会话会在下次启动时列在右上角的卡片中。每次都由你选择是否继续；每个继续的会话都会开始新的回合，产生新的模型请求并可能计费。',
    'When on, conversations still working when AG_> quits are listed in a card at the top right at the next launch. You choose each time whether to continue them; each one you continue starts a new turn, making new model requests that may be charged.'
  ],
  timeline: [
    '在同一任务中对照任务树和时间区间，查看各步骤的先后关系与耗时。',
    'Compare the task tree with its timeline to see the sequence and duration of individual steps.'
  ]
}
export function compactGuide(key, index, markdown) {
  const line = routes[key]?.[index]
  const block = /^!\[[^\r\n]*\]\(preview(?:\.zh)?\.svg\)\s*(?=\n|$)/
  if (!line || !block.test(markdown)) throw Error('Review changed plugin guide: ' + key)
  return line + '\n' + markdown.replace(block, '')
}
export async function stageGuides(source, target) {
  for (const key of Object.keys(routes)) {
    for (const [index, name] of ['DETAIL.zh.md', 'DETAIL.md'].entries()) {
      const relative = join('node_modules', '@deepseek-ai', 'dsh-' + key, 'docs', name)
      const file = join(target, relative)
      if ((await realpath(file)) !== file) throw Error('Unexpected plugin guide location')
      const original = await readFile(join(source, relative), 'utf8')
      await writeFile(file, compactGuide(key, index, original))
    }
  }
}

// Cards and their individual plugin rows each read their own `meta.description`.
// Pinned upstream text, AG text, in AG's two languages. Other native language
// packs keep upstream text.
export const descriptions = {
  'speech-to-text-deepseek': {
    zh: [
      '登录 DeepSeek 账号或配置 DeepSeek API Key 后，使用 DeepSeek 云端服务转写录音。',
      '手动选择后，录音会发送至 DeepSeek。需单独配置 API Key，可能另行收费。'
    ],
    en: [
      'Transcribe recordings with the DeepSeek cloud service through a DeepSeek account sign-in or a DeepSeek API key.',
      'If you select DeepSeek, it receives recordings and may charge you. A separate API key is required.'
    ]
  },
  'text-to-speech-deepseek': {
    zh: [
      '登录 DeepSeek 账号或配置 DeepSeek API Key 后，使用 DeepSeek 云端服务合成语音。',
      '另行配置此服务和 API Key 后，DeepSeek 会收到试听文本或回复片段，可能另行收费。'
    ],
    en: [
      'Synthesize speech with the DeepSeek cloud service through a DeepSeek account sign-in or a DeepSeek API key.',
      'If set as the reader, DeepSeek receives sample or reply text and may charge you. It needs its own API key.'
    ]
  },
  'session-auto-resume': {
    zh: [
      '重启后，继续退出前智能体仍在工作的会话。每个会话各开始一个新回合，会产生模型调用，因此退出并不会终止这些工作。如果上次启动后很快就退出，右上角会先弹出卡片，询问要继续哪些会话。',
      '重启后，右上角的卡片会列出退出前智能体仍在工作的会话，由你选择要继续哪些。每个继续的会话各开始一个新回合，会产生模型调用。'
    ],
    en: [
      'After a restart, continues the sessions whose agents were still working when the app quit. Each one starts a new turn, which uses model calls, so quitting does not stop the work. If the app quit soon after starting, a card at the top right first asks which ones to continue.',
      'After a restart, a card at the top right lists the sessions whose agents were still working when the app quit, and you choose which ones to continue. Each one you continue starts a new turn, which uses model calls.'
    ]
  }
}
export function describedLocale(key, language, json) {
  const [from, to] = descriptions[key]?.[language] ?? []
  const field = text => '"description": ' + JSON.stringify(text)
  if (!from || json.split(field(from)).length !== 2) throw Error('Review changed plugin description: ' + key)
  return json.replace(field(from), () => field(to))
}
export async function stageDescriptions(source, target) {
  for (const key of Object.keys(descriptions)) {
    for (const language of ['zh', 'en']) {
      const relative = join('node_modules', '@deepseek-ai', 'dsh-' + key, 'locale', language + '.json')
      const file = join(target, relative)
      if ((await realpath(file)) !== file) throw Error('Unexpected plugin locale location')
      await writeFile(file, describedLocale(key, language, await readFile(join(source, relative), 'utf8')))
    }
  }
}

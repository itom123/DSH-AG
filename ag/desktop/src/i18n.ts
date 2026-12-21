import english from './en.json' with { type: 'json' }

export type Language = 'zh' | 'en'
const messages: Readonly<Record<string, string>> = english
let active: Language = 'zh'
const listeners = new Set<() => void>()
export const language = () => active
export function onLanguageChange(callback: () => void) {
  listeners.add(callback)
  return () => {
    listeners.delete(callback)
  }
}
export function setLanguage(value: unknown) {
  if ((value !== 'en' && value !== 'zh') || value === active) return
  active = value
  for (const fn of [...listeners]) fn()
}

// The extension and the shell run in separate renderers. Add Vue tracking
// only in a Vue entry point. Main, React and protocol code need no Vue.
let track: (() => unknown) | undefined
export function trackLanguage(read: () => unknown) {
  track = read
}
export function englishUI() {
  track?.()
  return active === 'en'
}
export const dateLocale = () => (englishUI() ? 'en-GB' : 'zh-CN')

// Only authored UI strings use this dictionary. Never translate session
// contents, file paths, user labels, model IDs or provider responses.
const singular: Readonly<Record<string, string>> = {
  ' 个步骤已禁用工具。': ' step has tools disabled.',
  ' 次': ' request',
  次: 'request',
  ' 份': ' result',
  份: 'result',
  ' 个模型及用量': ' model',
  个模型: 'model',
  步: 'step',
  ' 步': ' step',
  '步 ·': 'step ·',
  步已完成: 'step complete',
  个步骤: 'step',
  '个步骤 ·': 'step ·',
  次请求: 'request',
  ' 次请求': ' request',
  '次请求 ·': 'request ·',
  次模型请求: 'model request',
  次工具操作: 'tool action',
  个子智能体: 'subagent',
  子智能体: 'Subagent',
  '子智能体模型 ·': 'Subagent model ·',
  接收: 'Input from',
  个会话: 'session',
  条记录: 'record',
  '条消息 · 不自动发送': 'message · No automatic sending',
  ' 行': ' line',
  '步 · 查看全部': 'step · View all',
  个分组: 'group',
  ' 步的分组和模型。': ' step.',
  条连线: 'connection',
  '个步骤 · 最多': 'step · up to',
  '次请求 · 含子智能体': 'request including subagents',
  步禁用工具: 'selected step',
  步和内部连线: 'step with its connections',
  个匹配: 'match'
}
export function tr(key: string, count?: number): string {
  if (!englishUI()) return key
  if (count === 1 && Object.hasOwn(singular, key)) return singular[key]
  return Object.hasOwn(messages, key) ? messages[key] : key
}

export function graphSummary(requests: number, parallel: boolean) {
  return [
    tr('各步骤接收本次输入、附件和已启用的记忆。'),
    parallel ? tr('并列输出不传入近期对话，在本机合并。') : tr('仅输出步骤接收近期对话。'),
    `${tr('按实际用量结算，最多')} ${requests} ${tr('次请求', requests)}${tr('。')}`
  ].join(englishUI() ? ' ' : '')
}

export function joinNames(names: readonly (string | undefined)[]) {
  return names.join(englishUI() ? ', ' : '、')
}

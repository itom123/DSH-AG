import { tr, englishUI } from '../i18n.ts'
const names = () =>
  new Map([
    ['read', tr('读取文件')],
    ['write', tr('写入文件')],
    ['edit', tr('编辑文件')],
    ['apply_patch', tr('修改文件')],
    ['bash', tr('运行命令')],
    ['shell', tr('运行命令')],
    ['exec_command', tr('运行命令')],
    ['powershell', tr('运行命令')],
    ['glob', tr('查找文件')],
    ['grep', tr('搜索内容')],
    ['web_fetch', tr('访问网页')],
    ['web_search', tr('搜索网页')],
    ['subagent', tr('委派子智能体')],
    ['send_message', tr('发送消息')],
    ['skill', tr('使用技能')]
  ])

// Keep every argument visible, including switches, additional fields and
// multi-line input. No code execution or HTML interpretation is needed.
export function approvalText(tool, original) {
  let description = String(original ?? '')
  const split = description.indexOf('\n')
  const step =
    split > 0 && description.startsWith('子任务 · ')
      ? englishUI()
        ? 'Subtask · ' + description.slice('子任务 · '.length, split)
        : description.slice(0, split)
      : ''
  if (step) description = description.slice(split + 1)
  const action = names().get(tool) ?? tr('使用工具')
  const target =
    tool === 'subagent'
      ? /^subagent → ([^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]{1,160})\n(?=\{)/u.exec(description)?.[1]
      : undefined
  const prefix = tool + (target ? ' → ' + target : '') + '\n'
  if (description.startsWith(prefix) && description.slice(prefix.length).startsWith('{'))
    description = description.slice(prefix.length)
  // The read tool's common one-field request can be expressed as a filename.
  // Only unwrap a canonical round-trip. Preserve duplicate keys, escaped
  // content, controls and all extra arguments as written by the engine.
  if (tool === 'read' && description.startsWith('{')) {
    try {
      const path = JSON.parse(description).file_path
      if (
        typeof path === 'string' &&
        path.length &&
        path.trim() === path &&
        !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(path) &&
        [0, 2].some(indent => JSON.stringify({ file_path: path }, null, indent) === description)
      ) {
        return { title: action, step, description: path }
      }
    } catch {
      // Keep the entire original payload if the tool supplied plain text.
    }
  }
  // Only known complete argument shapes are safe to reformat. Keep the
  // tool's raw request available alongside a plain-text, non-executing view.
  if (
    description.startsWith('{') &&
    ['write', 'bash', 'shell', 'powershell', 'exec_command', 'subagent'].includes(tool)
  ) {
    try {
      const args = JSON.parse(description)
      const keys = Object.keys(args)
      const standard = [0, 2].some(n => JSON.stringify(args, null, n) === description)
      const visible = value =>
        typeof value === 'string' &&
        value.length > 0 &&
        !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\p{Cf}\p{Zl}\p{Zp}]|\r(?!\n)/u.test(value)
      if (standard && tool === 'subagent') {
        const fields = {
          name: tr('名称'),
          agent_preset: tr('预设'),
          provider: tr('分组标识'),
          model: tr('模型'),
          reasoning_effort: tr('推理强度')
        }
        const brief = value =>
          visible(value) &&
          value.length <= 160 &&
          value.trim() === value &&
          !/[\t\n\r\u2028\u2029]/.test(value)
        if (
          visible(args.prompt) &&
          brief(args.description) &&
          keys.every(
            key =>
              key === 'description' || key === 'prompt' || (Object.hasOwn(fields, key) && brief(args[key]))
          ) &&
          (!target || !args.model || target === args.model)
        ) {
          const labels = []
          if (target && !args.model) labels.push(tr('模型  ') + target)
          for (const [key, label] of Object.entries(fields))
            if (Object.hasOwn(args, key)) labels.push(label + '  ' + args[key])
          return {
            title: action + ' · ' + args.description,
            step,
            description: [labels.join('\n'), args.prompt].filter(Boolean).join('\n\n'),
            raw: description
          }
        }
      }
      if (
        standard &&
        tool === 'write' &&
        keys.length === 2 &&
        visible(args.file_path) &&
        args.file_path.trim() === args.file_path &&
        !/[\t\n\r]/.test(args.file_path) &&
        typeof args.content === 'string' &&
        (!args.content || visible(args.content))
      ) {
        const lines =
          args.content === '' ? 0 : args.content.split('\n').length - Number(args.content.endsWith('\n'))
        return {
          title: tr('写入文件 · ') + args.file_path,
          step,
          description: lines ? args.content : tr('将写入空文件'),
          raw: description,
          badge: lines + tr(' 行', lines)
        }
      }
      if (
        standard &&
        tool !== 'write' &&
        tool !== 'subagent' &&
        keys.length === 1 &&
        ['command', 'cmd'].includes(keys[0]) &&
        visible(args[keys[0]])
      ) {
        return { title: action + ' · ' + tool, step, description: args[keys[0]], raw: description }
      }
    } catch {
      // Non-canonical and augmented tool calls keep the complete raw form.
    }
  }
  return {
    title: action + ' · ' + (target ?? tool),
    step,
    description: description === tool ? '' : description
  }
}

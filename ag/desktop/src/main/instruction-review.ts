import { tr } from '../i18n.ts'

// The consent shown before a global AGENTS.md is linked to an account. It
// names the file, its size and fingerprint, where DSH reads the copy, and a
// short preview. Nothing is saved unless the reader chooses the second button.
export type InstructionReview = {
  name: string
  target: string
  source?: string
  destination?: string
  bytes?: number
  lines?: number
  digest?: string
  preview?: string
  again?: boolean
}

// Bidirectional and other invisible controls could disguise a path or a line.
const plain = (text: unknown) =>
  String(text ?? '')
    .replace(/[​-‏‪-‮⁠-⁩﻿]/g, '')
    .replace(/[\0-\x08\x0b-\x1f\x7f]/g, '')
const size = (bytes: number) => (bytes < 1024 ? bytes + ' B' : (bytes / 1024).toFixed(1) + ' KB')

export function instructionDialog(row: InstructionReview) {
  const facts = [
    row.bytes !== undefined ? size(row.bytes) : '',
    row.lines !== undefined ? row.lines + tr(' 行', row.lines) : '',
    row.digest ? 'SHA-256 ' + plain(row.digest).slice(0, 12) : ''
  ].filter(Boolean)
  const preview = plain(row.preview)
    .split('\n')
    .slice(0, 9)
    .map(line => '  ' + line)
    .join('\n')
  return {
    message: row.again ? tr('重新核对已更改的全局指令？') : tr('在此账户中使用这份全局指令？'),
    detail: [
      plain(row.name) + (row.source ? '  ·  ' + plain(row.source) : '') + '\n' + facts.join('  ·  '),
      tr('在项目指令之前读取为：') + plain(row.destination),
      preview,
      tr(
        '内容会发送给此账户对话使用的模型。AG 只保存你核对过的副本，不会修改原文件；文件更改后需要再次核对。'
      )
    ]
      .filter(Boolean)
      .join('\n\n'),
    buttons: [tr('取消'), tr('在此账户使用'), tr('查看来源文件')]
  }
}

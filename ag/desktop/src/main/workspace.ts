import { lstat } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { checksum, workspace } from './files.ts'
import { Problem, type Answers, type Approval, type Permission, type Questions } from '../shared.ts'

export async function rootStamp(folder: string) {
  const root = await workspace(folder)
  const info = await lstat(root, { bigint: true })
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Problem('location')
  return checksum(JSON.stringify([root, String(info.dev), String(info.ino), String(info.birthtimeNs)]))
}

export type ToolSet = {
  stamp: string
  folder: string
  mode: Exclude<Permission, 'chat'>
  observe?: (operation: Approval) => void
  decide: (operation: Approval, signal: AbortSignal) => Promise<boolean>
  question?: (form: Questions, signal: AbortSignal) => Promise<Answers | undefined>
  result: (id: string, success: boolean) => void
}

const printable = (value: string) =>
  value.replace(
    /[\u0000-\u0008\u000B-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g,
    c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')
  )

// Render what DSH is about to execute. Sandbox and approval decisions stay
// inside the SDK, including for third-party MCP tools and new upstream tools.
export function requestDetail(tool: string, args: Record<string, unknown>, folder: string, reason: unknown) {
  const shell = tool === 'pwsh' || tool === 'bash'
  const workdir = typeof args.workdir === 'string' ? resolve(folder, args.workdir) : folder
  const path = args.file_path ?? args.path
  const target = (shell ? args.command : path) ?? args.pattern ?? args.url ?? args.name ?? tool
  const name = relative(folder, typeof path === 'string' ? resolve(workdir, path) : workdir)
  const raw = JSON.stringify(args, null, 2)
  const why = typeof reason === 'string' && !reason.endsWith(raw) ? reason : ''
  const detail = [why, raw === '{}' ? '' : raw].filter(Boolean).join('\n\n')
  if (detail.length > 180000) throw new Problem('limit')
  return {
    target: printable(typeof target === 'string' ? target : tool),
    workdir: printable(workdir),
    outside: isAbsolute(name) || name === '..' || name.startsWith('..' + sep),
    detail: printable(detail)
  }
}

export function validateAnswers(form: Questions, value: unknown): Answers | undefined {
  if (value === undefined) return
  if (!Array.isArray(value) || value.length !== form.items.length) throw new Problem('invalid')
  return form.items.map(({ id, options, multiSelect }) => {
    const answer = value.find(a => a?.id === id)
    const selected = answer?.selected,
      custom = answer?.custom
    if (
      !Array.isArray(selected) ||
      new Set(selected).size !== selected.length ||
      !selected.every(item => options?.some(o => o.label === item)) ||
      (custom !== undefined && (typeof custom !== 'string' || custom.length > 12000)) ||
      (!multiSelect && selected.length + Number(!!custom) > 1)
    )
      throw new Problem('invalid')
    return { id, selected, custom }
  })
}

import { tr } from './i18n.ts'
import type { Permission } from './shared.ts'

export const permissionNames: Record<Permission, string> = {
  get read() {
    return tr('只读')
  },
  get workspace() {
    return tr('工作区内修改')
  },
  get ask() {
    return tr('每次询问')
  },
  get auto() {
    return tr('自动审核')
  },
  get full() {
    return tr('完全访问 · YOLO')
  },
  get chat() {
    return tr('仅对话')
  }
}
export const permissionDescriptions: Record<Permission, string> = {
  get read() {
    return tr('在只读沙箱中检查项目。越界操作需要另行批准。')
  },
  get workspace() {
    return tr('允许在工作区内读写和运行命令，越界时询问。')
  },
  get ask() {
    return tr('每次工具操作先显示参数，批准一次后以当前系统用户的权限执行。')
  },
  get auto() {
    return tr('由 Harness 审核每项操作，有风险时交给你决定。审核会产生额外模型请求。')
  },
  get full() {
    return tr('允许直接读写工作区外的文件和运行系统命令，无需逐次确认。仅用于可信任务。')
  },
  get chat() {
    return tr('仅处理对话和已附内容。可以按要求生成待保存文档，无权访问本机工具。')
  }
}
const labels: Record<string, string> = {
  get glob() {
    return tr('查找文件')
  },
  get grep() {
    return tr('搜索内容')
  },
  get read() {
    return tr('读取文件')
  },
  get write() {
    return tr('写入文件')
  },
  get edit() {
    return tr('编辑文件')
  },
  get pwsh() {
    return tr('运行 PowerShell')
  },
  get bash() {
    return tr('运行 Bash')
  },
  get ask_user() {
    return tr('询问')
  },
  get draft_document() {
    return tr('拟定文档')
  },
  get apply_patch() {
    return tr('应用修改')
  },
  get read_image() {
    return tr('查看图片')
  }
}
export const toolLabel = (name: string) => (Object.hasOwn(labels, name) ? labels[name] : name)
export function validPermission(value: unknown): value is Permission {
  return typeof value === 'string' && Object.hasOwn(permissionNames, value)
}
export function permission(value: unknown): Permission {
  return validPermission(value) ? value : 'workspace'
}
export function requestLimit(
  profile: 'graph' | 'review' | 'compare' | undefined,
  tools: boolean,
  final: boolean,
  file: boolean
) {
  if (profile === 'graph') return 1 + Number(final && file) + (tools ? 3 : 0)
  if (profile) return tools ? (final ? 5 : 4) : final ? 2 : 1
  return tools ? 10 : 4
}

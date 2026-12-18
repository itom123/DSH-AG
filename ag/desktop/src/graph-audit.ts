import { tr } from './i18n.ts'
import type { StepAudit } from './shared.ts'

const categories = {
  get completed() {
    return tr('已完成委派')
  },
  get resumed() {
    return tr('已续接')
  },
  get stopped() {
    return tr('已停止')
  },
  get failed() {
    return tr('未完成')
  },
  get restricted() {
    return tr('步骤已禁用工具')
  },
  get routeDenied() {
    return tr('超出图纸模型范围')
  },
  get outsideStep() {
    return tr('超出本步骤委派范围')
  },
  get declined() {
    return tr('已拒绝审批')
  },
  get unanswered() {
    return tr('未取得审批')
  }
} as const
const keys = Object.keys(categories) as (keyof StepAudit)[]
export function stepAudit(raw: unknown): StepAudit | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return
  const audit: StepAudit = {}
  for (const k of keys) {
    const n = (raw as StepAudit)[k]
    if (Object.hasOwn(raw, k) && typeof n === 'number' && Number.isSafeInteger(n) && n > 0) audit[k] = n
  }
  return Object.keys(audit).length ? audit : undefined
}
export function attention(a?: StepAudit) {
  return (
    !!a &&
    !!(a.failed || a.outsideStep || a.stopped || a.restricted || a.routeDenied || a.declined || a.unanswered)
  )
}
export function details(a?: StepAudit) {
  const agents: string[] = []
  const issues: string[] = []
  if (a)
    for (const k of keys) {
      if (!a[k]) continue
      if (k === 'completed' || k === 'resumed' || k === 'failed' || k === 'stopped')
        agents.push(categories[k] + ' ' + a[k])
      else issues.push(categories[k] + ' × ' + a[k])
    }
  return { agents, issues }
}

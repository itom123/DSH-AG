import type { QuitBox } from './lifecycle.ts'
import type { GraphDialog } from './product.ts'

// No product, workspace path, callback or authority is sent to the child.
export type DecisionKind = 'graph' | 'lifecycle' | 'request'
export type RequestBox = {
  type?: 'question' | 'warning' | 'info'
  link?: true
  message: string
  detail: string
  title?: string
  buttons: string[]
  cancelId: 0
  defaultId: number
  noLink?: boolean
  signal?: AbortSignal
}
export type DecisionBox = GraphDialog | QuitBox | (RequestBox & { purpose: 'request' })
export type DecisionView = {
  id: string
  kind: DecisionKind
  link?: true
  title: string
  detail: string
  labels: string[]
  cancel: number
  primary: number
  danger: number
  dark: boolean
  lang: 'zh' | 'en'
}
export const decisionURL = 'data:text/html;charset=utf-8,' + encodeURIComponent(
  `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; font-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>AG_&gt;</title></head><body></body></html>`
)

// Break opportunities for presentation only. Never parse a link target back
// out of this text. Keep the last two labels and port together when they fit.
export function originParts(origin: string): string[] {
  const match = /^(https?:\/\/)([a-z0-9.-]+)(:\d+)?$/i.exec(origin)
  if (!match || match[0] !== origin) return [origin]
  const [, scheme, host, port = ''] = match
  const labels = host.split('.')
  if (labels.length < 2 || labels.some(label => !label) || !/[a-z]/i.test(labels.at(-1)!)) return [origin]
  return [scheme, ...labels.slice(0, -2).map(label => label + '.'), labels.slice(-2).join('.') + port]
}

export function presentation(
  id: string, box: DecisionBox, dark: boolean, lang: DecisionView['lang']
): DecisionView {
  const request = 'purpose' in box
  const graph = !request && 'signal' in box
  if (!box.buttons.length || !Number.isSafeInteger(box.cancelId) || box.cancelId < 0 ||
    box.cancelId >= box.buttons.length) throw Error('Invalid decision')
  return {
    id, kind: request ? 'request' : graph ? 'graph' : 'lifecycle', title: box.message, detail: box.detail,
    ...(request && box.link === true ? { link: true as const } : {}),
    labels: [...box.buttons], cancel: box.cancelId, dark, lang,
    // Detail navigation is never consent. Lifecycle indices come from QuitDecision.
    primary: request ? -1 : graph ? (box.type === 'question' ? box.buttons.length - 1 : -1) : box.cancelId === 2 ? 0 : -1,
    danger: request || graph ? -1 : box.cancelId - 1
  }
}

// A fresh instance belongs to one window and just one summary or detail page.
// Even an invalid first response consumes the decision and can only cancel.
export function decisionGate(view: DecisionView) {
  let open = true
  return (id: unknown, index: unknown, trusted: boolean) => {
    const valid = open && trusted && id === view.id && typeof index === 'number' &&
      Number.isSafeInteger(index) && index >= 0 && index < view.labels.length
    open = false
    return valid ? index : view.cancel
  }
}

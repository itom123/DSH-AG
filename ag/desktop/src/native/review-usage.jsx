import { tokenNumber } from '../capabilities.ts'
import { tr } from '../i18n.ts'

// Auto review asks a model about each protected action. DSH's own usage entry
// counts the main model only, so AG adds these tokens beside it. Nothing here
// is stored: a total starts when the window loads, and a reply without a
// usable count marks it as partial instead of adding a zero.
export function addReview(totals, { session, tokens }) {
  const previous = totals.get(session)
  const sum = (previous?.total ?? 0) + (tokens ?? 0)
  const known = Number.isSafeInteger(tokens) && tokens > 0 && Number.isSafeInteger(sum)
  return new Map(totals).set(session, {
    total: known ? sum : previous?.total,
    partial: !known || !!previous?.partial
  })
}

export function reviewText(row) {
  if (row.total === undefined) return tr('用量未知')
  const amount = tokenNumber(row.total) + ' tokens'
  return row.partial ? amount + tr('（部分）') : amount
}

/** The employee bridge has no such listener: its shared quota is authoritative. */
export function reviewUsage(React, api, scope, Tooltip) {
  const { createElement: h, useSyncExternalStore } = React
  let totals = new Map()
  const listeners = new Set()
  const subscribe = listener => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  if (api.onReviewUsage)
    scope.effect(() =>
      api.onReviewUsage(event => {
        totals = addReview(totals, event)
        for (const listener of listeners) listener()
      })
    )
  return function ReviewUsage({ agSession }) {
    const row = useSyncExternalStore(subscribe, () => totals.get(agSession))
    if (!row) return null
    return (
      <Tooltip
        side="top"
        delayMs={340}
        portal
        label={tr('自动审查单独调用模型，不计入旁边的主模型用量。从本次打开应用起累计，费用以服务端为准。')}
      >
        <span className="ag-review-usage" tabIndex={0}>
          {tr('自动审查')} {reviewText(row)}
        </span>
      </Tooltip>
    )
  }
}

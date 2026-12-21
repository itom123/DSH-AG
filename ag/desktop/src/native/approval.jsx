import { tr, language, onLanguageChange } from '../i18n.ts'
import { approvalText } from './review.mjs'

// This contribution only replaces the presentation adapter. The exact
// pending object, decision lock, keyboard/IME handling, live tool detail,
// abort signal and result all belong to the installed DSH approval plugin.
export function installApproval({ React, api, read, scope, useRun }) {
  const { createElement: h, useState, useEffect } = React
  function ContextCard({ matched, renderFactorySlot, t }) {
    React.useSyncExternalStore(onLanguageChange, language)
    const approval = matched
    const id = approval.sessionId
    const progress = useRun(id)
    const [context, setContext] = useState()
    const [expanded, setExpanded] = useState(null)
    const command = progress && !progress.done ? progress.command : undefined
    useEffect(() => {
      let active = true
      if (command) {
        void read(api.trace(id, true))
          .then(data => {
            if (active && !data?.summary?.done && data?.summary?.command === command && data?.input)
              setContext({ id, command, input: data.input, total: data.summary.rows.length })
          })
          .catch(() => {})
      }
      return () => {
        active = false
      }
    }, [id, command])
    const reason =
      approval.displayReason === undefined
        ? approval.reason
        : scope.locale.resolveText(approval.displayReason)
    const { title, description, step, raw, badge } = React.useMemo(
      () => approvalText(approval.toolName, reason ?? t('escalation', { toolName: approval.toolName })),
      [approval.toolName, reason, t]
    )
    const rawView = !!raw && expanded?.id === id && expanded?.key === approval.key
    const here = command && context?.id === id && context?.command === command ? context : undefined
    return (
      <section className="ag-decision" aria-label={tr('操作确认')}>
        {(here || step) && (
          <div className="ag-request-context">
            {here && (
              <div className="ag-prompt-context">
                <strong>{tr('本轮任务')}</strong>
                <div tabIndex={0} dir="auto" role="region" aria-label={tr('本轮任务')}>
                  {here.input}
                </div>
              </div>
            )}
            {step && (
              <div className="ag-request-stage">
                <span>{step}</span>
                {here && (
                  <span>
                    {progress.rows.filter(s => s.state === 'done').length} / {here.total}{' '}
                    {tr('步已完成', here.total)}
                  </span>
                )}
              </div>
            )}
          </div>
        )}
        <div className="ag-native-request" data-ag-raw={rawView || undefined}>
          {raw && (
            <div className="ag-request-format">
              {badge && <span>{badge}</span>}
              <button
                type="button"
                aria-pressed={rawView}
                aria-label={tr('查看原始参数')}
                onClick={() => setExpanded(rawView ? null : { id, key: approval.key })}
              >
                {rawView ? tr('返回预览') : tr('原始参数')}
              </button>
            </div>
          )}
          {renderFactorySlot('conversation.approval.card', {
            requestKey: approval.key,
            title,
            ...(description ? { description: rawView ? raw : description } : {}),
            ...(approval.callId === undefined ? {} : { callId: approval.callId }),
            canAnswer: () => approval.answerable,
            onAllow: () => approval.answer('allowed-once'),
            onReject: () => approval.answer('rejected')
          })}
        </div>
      </section>
    )
  }
  scope.slots.inject('conversation.composer', () =>
    scope.slots.register(
      {
        name: 'conversation.composer',
        priority: 0,
        locale: 'approval',
        select: ({ pendingInteraction: pending, sessionId }) =>
          pending?.kind === 'approval' &&
          pending.sessionId === sessionId &&
          typeof pending.answer === 'function' &&
          typeof pending.toolName === 'string'
            ? pending
            : null
      },
      ContextCard
    )
  )
}

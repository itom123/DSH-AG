// A session-addressed cancel cannot safely target the captured pending turn.
// This module has no dispatch, callbacks, writes, account state or opt-in seam.
// A new reviewed delta is required when a supported exact-turn API exists.
const states = Object.freeze({
  en: Object.freeze({
    status: 'unavailable', code: 'AG_EXACT_TURN_STOP_UNAVAILABLE',
    label: 'Stop unavailable',
    detail: 'This pending turn cannot be stopped safely here. No stop request was sent. You can still answer or reject the current request.'
  }),
  zh: Object.freeze({
    status: 'unavailable', code: 'AG_EXACT_TURN_STOP_UNAVAILABLE',
    label: '暂无法停止',
    detail: '暂时无法在此安全地停止这个待处理回合，未发送停止请求。你仍可回答或拒绝当前请求。'
  })
})
export function pendingTurnStopAvailability(locale) {
  return locale === 'zh' ? states.zh : states.en
}

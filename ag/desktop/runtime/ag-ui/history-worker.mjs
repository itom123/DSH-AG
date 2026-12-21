import { history } from './local-history.mjs'
// This is a one-shot, non-interactive child, never the DSH model host.
function finish(data) {
  if (process.connected)
    process.send(data, () => {
      if (process.connected) process.disconnect()
    })
}
process.once('message', args => {
  history(args).then(
    data => finish({ data }),
    e => finish({ failure: ['empty', 'changed', 'large'].includes(e?.message) ? e.message : 'source' })
  )
})

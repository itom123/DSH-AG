// Public Session.cancel receipt only. Never clears pending inputs, answers a
// question, removes a recovery marker, retries a request, or declares cleanup.
export async function requestCancellation(session, current, signal) {
  const live = () => !signal.aborted && current()
  if (!live()) return 'unconfirmed'
  // Deliberately no automatic retry. Transport failure can follow admission.
  const cleanup = new AbortController()
  const abandoned = new Promise(resolve => {
    signal.addEventListener('abort', () => resolve('unconfirmed'), { once: true, signal: cleanup.signal })
  })
  function outcome(reply) {
    return live() && reply?.ok === true && reply.value?.accepted === true ? 'requested' : 'unconfirmed'
  }
  try {
    return await Promise.race([
      Promise.resolve().then(() => live() ? session.cancel() : undefined).then(outcome, () => 'unconfirmed'),
      abandoned
    ])
  } finally {
    cleanup.abort()
  }
}

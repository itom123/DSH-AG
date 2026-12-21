// Windows lab only. All witnesses belong to a single launch, never a lookup.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { bounded, running } from './owned-process.mjs'

export function reviewEndpoint(output) {
  const lines = output.split(/\r?\n/).filter(line => line.includes('DevTools listening on'))
  if (lines.length !== 1) throw Error('Missing or ambiguous review endpoint')
  const match =
    /^DevTools listening on (ws:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/devtools\/browser\/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/i.exec(
      lines[0]
    )
  if (!match || Number(match[2]) > 65535) throw Error('Unexpected review endpoint')
  return match[1]
}

export function reviewPage(site, expected) {
  const contexts = site.contexts()
  assert.ok(site.isConnected() && contexts.length === 1, 'Expected a single connected review context')
  const pages = contexts[0].pages()
  assert.ok(
    pages.length === 1 && !pages[0].isClosed() && pages[0].url() === expected,
    'Unexpected review page'
  )
  return pages[0]
}

export function requestPageClose(page) {
  return page.evaluate(() => {
    window.close()
    return true
  })
}

// Arm every witness before calling the command. A close caused by the caller's
// later cleanup must never convert an unacknowledged request into a pass.
export async function closeReview({ child, page, site, expected, request, reopen = false, ms, clock }) {
  const controller = new AbortController()
  const { signal } = controller
  const failure = Promise.withResolvers()
  const lost = () => failure.reject(Error('Review transport lost before page close'))
  const crash = () => failure.reject(Error('Review page crashed'))
  const interrupted = () => failure.reject(Error('Review IPC disconnected before page close'))
  const closed = () => {
    if (site && !site.isConnected()) lost()
    site?.off('disconnected', lost)
    child.off('disconnect', interrupted)
  }
  let reopened = false,
    exited = false,
    drained = false,
    pageClosed = false
  const exit = (code, signal) => {
    if (exited || drained || child.killed || child.exitCode !== code || child.signalCode !== signal)
      failure.reject(Error('Conflicting review exit'))
    exited = true
  }
  const drain = () => {
    if (!exited || drained) failure.reject(Error('Unexpected review stream closure'))
    drained = true
  }
  const pageEnd = () => {
    if (pageClosed) failure.reject(Error('Duplicate review page close'))
    pageClosed = true
  }
  const message = value => {
    if (value?.type !== 'reopen') return
    if (!reopen || reopened || exited || drained || !running(child))
      failure.reject(Error('Unexpected review reopen'))
    reopened = true
  }
  try {
    assert.ok(running(child) && (!site || child.connected), 'Review already gone')
    if (site) assert.ok(reviewPage(site, expected) === page, 'Review page changed')
    else assert.ok(!page.isClosed() && page.url() === expected, 'Unexpected Electron page')
    child.on('message', message)
    child.on('exit', exit)
    child.on('close', drain)
    page.on('close', pageEnd)
    if (site) child.on('disconnect', interrupted)
    site?.on('disconnected', lost)
    page.once('crash', crash)
    page.once('close', closed)
    const result = Promise.all([
      once(child, 'exit', { signal }),
      once(child, 'close', { signal }),
      once(page, 'close', { signal }),
      // Dispatch synchronously once armed. A thrown request becomes a
      // rejection alongside the event promises and their abort handlers.
      (async () => request())()
    ])
    const [status, close, , accepted] = await bounded(
      Promise.race([result, failure.promise]),
      ms,
      'Review shutdown unconfirmed',
      clock
    )
    assert.deepEqual(status, [0, null], 'Unexpected review exit')
    assert.deepEqual(close, [0, null], 'Unexpected review stream closure')
    assert.equal(reopened, reopen, 'Missing review reopen acknowledgment')
    if (reopen) assert.notEqual(accepted, false, 'Review reopen refused')
    else assert.equal(accepted, true, 'Review close request was not acknowledged')
  } finally {
    controller.abort()
    child.off('message', message)
    child.off('exit', exit)
    child.off('close', drain)
    page.off('close', pageEnd)
    child.off('disconnect', interrupted)
    site?.off('disconnected', lost)
    page.off('crash', crash)
    page.off('close', closed)
  }
}

// Each resource gets an independent attempt, including after synchronous
// failure. An incomplete shutdown vetoes profile reuse and publication.
export async function finishReview(tasks, ms = 8000, clock) {
  const results = await Promise.allSettled(
    tasks.map(task => bounded(Promise.resolve().then(task), ms, 'Review cleanup unconfirmed', clock))
  )
  const errors = []
  for (const result of results) {
    if (result.status === 'rejected') errors.push(result.reason)
    else if (result.value === false) errors.push(Error('Review cleanup refused'))
  }
  if (errors.length) throw new AggregateError(errors, 'Review cleanup incomplete. Retain scratch.')
}

// Require a new, unique target on this specific CDP session. Never reuse a
// match which predates the click, or report success on closeTarget alone.
export async function verifyPdfViewer(client, expected, trigger, ms = 10000, clock) {
  const controller = new AbortController()
  const { signal } = controller
  const targets = async () => {
    const { targetInfos } = await client.send('Target.getTargets')
    signal.throwIfAborted()
    return targetInfos
  }
  const matches = target => target.type === 'page' && target.url === expected
  const destroyed = new Set()
  const observe = ({ targetId }) => destroyed.add(targetId)
  async function verify() {
    await client.send('Target.setDiscoverTargets', { discover: true })
    signal.throwIfAborted()
    const before = await targets()
    signal.throwIfAborted()
    assert.ok(!before.some(matches), 'PDF viewer already present')
    await trigger()
    signal.throwIfAborted()
    for (;;) {
      const candidates = (await targets()).filter(matches)
      signal.throwIfAborted()
      if (candidates.length) {
        const [{ targetId }] = candidates
        assert.ok(
          candidates.length === 1 &&
            targetId &&
            !before.some(t => t.targetId === targetId) &&
            !destroyed.has(targetId),
          'Ambiguous or stale PDF viewer'
        )
        const { success } = await client.send('Target.closeTarget', { targetId })
        assert.equal(success, true, 'PDF close refused')
        while (!destroyed.has(targetId)) await delay(100, undefined, { signal })
        assert.ok(!(await targets()).some(t => t.targetId === targetId || matches(t)), 'PDF viewer remains')
        return
      }
      await delay(100, undefined, { signal })
    }
  }
  client.on('Target.targetDestroyed', observe)
  try {
    await bounded(verify(), ms, 'PDF viewer shutdown unconfirmed', clock)
  } finally {
    controller.abort()
    client.off('Target.targetDestroyed', observe)
    await bounded(client.detach(), ms, 'PDF session detach unconfirmed', clock)
  }
}

import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { setLanguage } from '../src/i18n.ts'
import {
  closeBox,
  idleWork,
  inspectHost,
  interrupts,
  QuitDecision,
  quitBox,
  quitLines,
  type QuitBox,
  type QuitWork
} from '../src/main/lifecycle.ts'

const work = (part: Partial<QuitWork>): QuitWork => ({ ...idleWork, ...part })
function harness(platform: string, reading: () => Promise<QuitWork> | undefined, responses: number[] = []) {
  const boxes: QuitBox[] = [],
    signals: AbortSignal[] = []
  let focused = 0,
    inspections = 0
  const pending: ((value: { response: number }) => void)[] = []
  const decision = new QuitDecision({
    platform,
    inspect: () => {
      inspections++
      return reading()
    },
    show: (box, signal) => {
      boxes.push(box)
      signals.push(signal)
      if (responses.length) return Promise.resolve({ response: responses.shift()! })
      return new Promise(resolve => {
        pending.push(resolve)
        signal.addEventListener('abort', () => resolve({ response: box.cancelId }), { once: true })
      })
    },
    focus: () => {
      focused++
    }
  })
  return {
    decision,
    boxes,
    signals,
    pending,
    focused: () => focused,
    inspections: () => inspections
  }
}

test('idle work and an absent Host quit without a box, so a deliberate quit or close stays immediate', async () => {
  for (const platform of ['win32', 'darwin', 'linux']) {
    const none = harness(platform, () => undefined)
    assert.equal(await none.decision.quit(), true)
    const idle = harness(platform, () => Promise.resolve(idleWork))
    assert.equal(await idle.decision.quit(), true)
    assert.deepEqual([none.boxes.length, idle.boxes.length], [0, 0])
  }
  const windows = harness('win32', () => Promise.resolve(idleWork))
  assert.equal(await windows.decision.close(), 'quit')
  assert.equal(windows.boxes.length, 0)
  assert.equal(windows.inspections(), 1)
})

test('macOS closing keeps the application, its Host and every task in the Dock without asking', async () => {
  const mac = harness('darwin', () =>
    Promise.resolve(work({ active: true, terminals: true, scheduled: true }))
  )
  assert.equal(await mac.decision.close(), 'background')
  assert.equal(mac.inspections(), 0)
  assert.equal(mac.boxes.length, 0)
  // Command-Q still asks, with the platform's own button layout.
  const quit = mac.decision.quit()
  await new Promise(setImmediate)
  assert.equal(mac.boxes.length, 1)
  assert.equal(mac.boxes[0].type, 'warning')
  mac.pending[0]({ response: 0 })
  assert.equal(await quit, true)
})

test('closing on Windows with live work offers background running, quitting or staying', async () => {
  const live = () => Promise.resolve(work({ active: true }))
  const expected: [number, string][] = [
    [0, 'background'],
    [1, 'quit'],
    [2, 'stay']
  ]
  for (const [response, choice] of expected) {
    const w = harness('win32', live, [response])
    assert.equal(await w.decision.close(), choice)
    const [box] = w.boxes
    assert.equal(box.type, 'none')
    assert.deepEqual(box.buttons, ['在后台运行', '退出 AG_>', '取消'])
    assert.equal(box.defaultId, 0)
    assert.equal(box.cancelId, 2)
    assert.equal(box.noLink, true)
  }
})

test('an explicit quit asks only when work would be lost, and Cancel keeps everything running', async () => {
  const w = harness('win32', () => Promise.resolve(work({ scheduled: true })), [1, 0])
  assert.equal(await w.decision.quit(), false)
  assert.equal(await w.decision.quit(), true)
  assert.equal(w.inspections(), 2)
  assert.deepEqual(w.boxes[0].buttons, ['退出 AG_>', '取消'])
  assert.equal(w.boxes[0].cancelId, 1)
  assert.equal(w.boxes[0].message, '退出 AG_>？')
  assert.equal(w.boxes[0].detail, 'AG_> 关闭期间，定时任务不会运行。')
})

test('repeated close and quit requests join one open box instead of stacking or reinspecting', async () => {
  const w = harness('win32', () => Promise.resolve(work({ terminals: true })))
  const first = w.decision.close()
  await new Promise(setImmediate)
  const again = w.decision.close()
  const quit = w.decision.quit()
  assert.equal(w.boxes.length, 1)
  assert.equal(w.focused(), 2)
  assert.equal(w.inspections(), 1)
  w.pending[0]({ response: 1 })
  assert.deepEqual(await Promise.all([first, again, quit]), ['quit', 'quit', true])
  // The decision ended; the next request inspects the current work again.
  const next = w.decision.close()
  await new Promise(setImmediate)
  assert.equal(w.boxes.length, 2)
  w.pending[1]({ response: 0 })
  assert.equal(await next, 'background')
  const last = w.decision.quit()
  await new Promise(setImmediate)
  assert.equal(w.inspections(), 3)
  w.pending[2]({ response: 1 })
  assert.equal(await last, false)
})

test('a quit that does not ask closes the open box and every later request stays put', async () => {
  const w = harness('win32', () => Promise.resolve(work({ active: true })))
  const open = w.decision.close()
  await new Promise(setImmediate)
  w.decision.dispose()
  assert.equal(w.signals[0].aborted, true)
  assert.equal(await open, 'stay')
  assert.equal(await w.decision.quit(), false)
  assert.equal(await w.decision.close(), 'stay')
  assert.equal(w.boxes.length, 1)
  const mac = harness('darwin', () => undefined)
  mac.decision.dispose()
  assert.equal(await mac.decision.close(), 'stay')
})

test('an unanswered Host counts as running work, and a broken box never traps an explicit quit', async () => {
  const failing = harness('win32', () => Promise.reject(Error('Host gone')), [1])
  assert.equal(await failing.decision.quit(), false)
  assert.match(failing.boxes[0].detail, /无法确认/)
  const throwing = harness(
    'win32',
    () => {
      throw Error('No channel')
    },
    [0]
  )
  assert.equal(await throwing.decision.close(), 'background')
  assert.match(throwing.boxes[0].detail, /无法确认/)
  const broken = new QuitDecision({
    platform: 'win32',
    inspect: () => Promise.resolve(work({ active: true })),
    show: () => Promise.reject(Error('No dialog')),
    focus: () => {}
  })
  assert.equal(await broken.quit(), true)
  assert.equal(await broken.close(), 'stay')
})

test('the copy names exactly the work that quitting interrupts, in Chinese and English', () => {
  assert.deepEqual(quitLines(idleWork), [])
  assert.equal(interrupts(idleWork), false)
  assert.equal(interrupts(work({ unknown: true })), true)
  assert.deepEqual(quitLines(work({ active: true, terminals: true, scheduled: true })), [
    '正在运行的回合、后台作业和生成任务会被中断。',
    '打开的终端会关闭，终端里正在运行的命令也会停止。',
    'AG_> 关闭期间，定时任务不会运行。',
    '再次打开时不会自动重发被中断的模型请求。'
  ])
  // Terminals and schedules alone interrupt no model request.
  assert.equal(quitLines(work({ terminals: true })).length, 1)
  setLanguage('en')
  try {
    assert.deepEqual(quitLines(work({ unknown: true, scheduled: true })), [
      'AG_> could not confirm whether tasks are still running. Quitting may interrupt them.',
      'Scheduled tasks will not run while AG_> is closed.',
      'Interrupted model requests are not resent automatically when AG_> reopens.'
    ])
    const quit = quitBox(work({ active: true }), 'darwin')
    assert.equal(quit.message, 'Quit AG_>?')
    assert.deepEqual(quit.buttons, ['Quit AG_>', 'Cancel'])
    const close = closeBox(work({ terminals: true }), 'win32')
    assert.equal(close.message, 'Keep AG_> running in the background?')
    assert.deepEqual(close.buttons, ['Keep running in background', 'Quit AG_>', 'Cancel'])
    assert.deepEqual(close.detail.split('\n'), [
      'Work continues after the window closes. Return to it from the system tray or by opening AG_> again.',
      '',
      'If you quit:',
      'Open terminals will close, and commands running in them will stop.'
    ])
  } finally {
    setLanguage('zh')
  }
})

class FakeHost extends EventEmitter {
  connected = true
  sent: object[] = []
  reply?: (message: Record<string, unknown>) => unknown
  send(message: object, callback: (error: Error | null) => void) {
    this.sent.push(message)
    queueMicrotask(() => {
      callback(this.connected ? null : Error('Channel closed'))
      const answer = this.reply?.(message as Record<string, unknown>)
      if (answer !== undefined) this.emit('message', answer)
    })
    return true
  }
}

test('Host inspection matches its own request ID and rejects malformed, failed or late answers', async () => {
  const host = new FakeHost()
  host.reply = ({ requestId }) => {
    host.emit('message', { type: 'quit-inspection', requestId: Number(requestId) + 1, activeTasks: true })
    host.emit('message', { type: 'file-drag-resource', requestId })
    return { type: 'quit-inspection', requestId, activeTasks: false, scheduledTasks: true, terminals: false }
  }
  assert.deepEqual(await inspectHost(host, 7), { active: false, scheduled: true, terminals: false })
  assert.deepEqual(host.sent, [{ type: 'quit-inspection', requestId: 7 }])
  assert.equal(host.listenerCount('message'), 0)
  for (const answer of [
    { activeTasks: true, scheduledTasks: false, terminals: false, error: 'stopping' },
    { activeTasks: 'no', scheduledTasks: false, terminals: false },
    { activeTasks: false, scheduledTasks: false }
  ]) {
    host.reply = ({ requestId }) => ({ type: 'quit-inspection', requestId, ...answer })
    await assert.rejects(inspectHost(host, 8))
  }
  host.reply = undefined
  const started = Date.now()
  await assert.rejects(inspectHost(host, 9, undefined, 40), /timed out/)
  assert.ok(Date.now() - started < 1500)
  const stop = new AbortController()
  const reading = inspectHost(host, 10, stop.signal)
  stop.abort()
  await assert.rejects(reading, /stopped/)
  host.connected = false
  await assert.rejects(inspectHost(host, 11), /unavailable/)
  assert.equal(host.listenerCount('message'), 0)
})

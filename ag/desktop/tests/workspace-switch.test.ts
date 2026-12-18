import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { setLanguage } from '../src/i18n.ts'
import {
  idleWork,
  inspectHost,
  QuitDecision,
  workspaceBox,
  workspaceLines,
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
  return { decision, boxes, signals, pending, focused: () => focused, inspections: () => inspections }
}

test('a workspace change with no Host, an idle Host or only schedules opens without a box', async () => {
  for (const platform of ['win32', 'darwin', 'linux']) {
    const none = harness(platform, () => undefined)
    assert.equal(await none.decision.switchWorkspace(), true)
    const idle = harness(platform, () => Promise.resolve(idleWork))
    assert.equal(await idle.decision.switchWorkspace(), true)
    // The Host keeps its schedules and delivers them after the restart.
    const scheduled = harness(platform, () => Promise.resolve(work({ scheduled: true })))
    assert.equal(await scheduled.decision.switchWorkspace(), true)
    assert.deepEqual([none.boxes.length, idle.boxes.length, scheduled.boxes.length], [0, 0, 0])
    assert.equal(scheduled.inspections(), 1)
  }
})

test('busy work asks on every platform, Switch goes ahead and Cancel keeps the workspace', async () => {
  for (const [platform, type] of [
    ['win32', 'none'],
    ['darwin', 'warning']
  ] as const) {
    const w = harness(
      platform,
      () => Promise.resolve(work({ active: true, terminals: true, scheduled: true })),
      [1, 0]
    )
    assert.equal(await w.decision.switchWorkspace(), false)
    assert.equal(await w.decision.switchWorkspace(), true)
    assert.equal(w.inspections(), 2)
    const [box] = w.boxes
    assert.equal(box.type, type)
    assert.equal(box.title, 'AG_>')
    assert.equal(box.message, '切换工作区？')
    assert.deepEqual(box.buttons, ['切换工作区', '取消'])
    assert.deepEqual([box.defaultId, box.cancelId, box.noLink], [0, 1, true])
    assert.deepEqual(box.detail.split('\n'), [
      '正在运行的回合、后台作业和生成任务会被中断。',
      '打开的终端会关闭，终端里正在运行的命令也会停止。'
    ])
  }
  const terminals = harness('win32', () => Promise.resolve(work({ terminals: true })), [1])
  assert.equal(await terminals.decision.switchWorkspace(), false)
  assert.equal(terminals.boxes[0].detail, '打开的终端会关闭，终端里正在运行的命令也会停止。')
})

class SilentHost extends EventEmitter {
  connected = true
  send(_message: object, callback: (error: Error | null) => void) {
    queueMicrotask(() => callback(null))
    return true
  }
}

test('an unanswered, failed or slow Host asks without showing its error, and a broken box keeps everything', async () => {
  const failing = harness(
    'win32',
    () => Promise.reject(Error('token=sk-live-123 at C:\\Users\\me\\secret')),
    [1]
  )
  assert.equal(await failing.decision.switchWorkspace(), false)
  assert.equal(failing.boxes[0].detail, '无法确认是否还有任务在运行，切换可能会中断它们。')
  const throwing = harness(
    'darwin',
    () => {
      throw Error('No channel')
    },
    [0]
  )
  assert.equal(await throwing.decision.switchWorkspace(), true)
  assert.doesNotMatch(throwing.boxes[0].detail, /channel/i)
  // A Host that never answers counts as busy once the deadline passes.
  const host = new SilentHost()
  const slow = harness('win32', () => inspectHost(host, 1, undefined, 30), [1])
  const started = Date.now()
  assert.equal(await slow.decision.switchWorkspace(), false)
  assert.ok(Date.now() - started < 1500)
  assert.match(slow.boxes[0].detail, /无法确认/)
  assert.equal(host.listenerCount('message'), 0)
  // Unlike an explicit quit, a box that cannot be shown never stops work.
  const broken = new QuitDecision({
    platform: 'win32',
    inspect: () => Promise.resolve(work({ active: true })),
    show: () => Promise.reject(Error('No dialog')),
    focus: () => {}
  })
  assert.equal(await broken.switchWorkspace(), false)
  assert.equal(await broken.quit(), true)
})

test('a quit that does not ask closes an open workspace box at once and nothing switches afterwards', async () => {
  const w = harness('win32', () => Promise.resolve(work({ active: true })))
  const open = w.decision.switchWorkspace()
  await new Promise(setImmediate)
  assert.equal(w.boxes.length, 1)
  // finishQuit (shutdown, launcher exit, an approved quit) disposes the decision.
  w.decision.dispose()
  assert.equal(w.signals[0].aborted, true)
  assert.equal(await open, false)
  assert.equal(await w.decision.switchWorkspace(), false)
  assert.equal(w.boxes.length, 1)
  assert.equal(w.inspections(), 1)
})

test('one box at a time: a workspace change never joins or stacks on a quit or close box', async () => {
  // A quit, close or second change while the workspace box is open only focuses it.
  const w = harness('win32', () => Promise.resolve(work({ terminals: true })))
  const change = w.decision.switchWorkspace()
  await new Promise(setImmediate)
  const [again, quit, close] = [w.decision.switchWorkspace(), w.decision.quit(), w.decision.close()]
  assert.deepEqual(await Promise.all([again, quit, close]), [false, false, 'stay'])
  assert.equal(w.boxes.length, 1)
  assert.equal(w.focused(), 3)
  assert.equal(w.inspections(), 1)
  w.pending[0]({ response: 0 })
  assert.equal(await change, true)
  // A change while a quit box is open leaves that box and its answer alone.
  const q = harness('darwin', () => Promise.resolve(work({ active: true })))
  const quitting = q.decision.quit()
  await new Promise(setImmediate)
  assert.equal(await q.decision.switchWorkspace(), false)
  assert.equal(q.boxes.length, 1)
  assert.equal(q.focused(), 1)
  q.pending[0]({ response: 1 })
  assert.equal(await quitting, false)
  // Each decision reads the current work again.
  const next = q.decision.switchWorkspace()
  await new Promise(setImmediate)
  assert.equal(q.inspections(), 2)
  assert.equal(q.boxes[1].message, '切换工作区？')
  q.pending[1]({ response: 1 })
  assert.equal(await next, false)
})

test('the picked folder asks only when it replaces a workspace, and Cancel keeps the current one', async () => {
  const resolve = (folder: string) => Promise.resolve(folder.replace(/[\\/]+$/, ''))
  const busy = () => Promise.resolve(work({ active: true }))
  // A first workspace, or the same folder again, never inspects the Host.
  const first = harness('win32', busy)
  assert.equal(await first.decision.chooseFolder('/b', undefined, resolve), '/b')
  assert.equal(await first.decision.chooseFolder('/a/', '/a', resolve), '/a/')
  assert.deepEqual([first.inspections(), first.boxes.length], [0, 0])
  // Another folder: an idle Host opens it, a busy one asks first.
  const idle = harness('win32', () => Promise.resolve(idleWork))
  assert.equal(await idle.decision.chooseFolder('/b', '/a', resolve), '/b')
  assert.equal(idle.boxes.length, 0)
  const asked = harness('win32', busy, [1, 0, 1])
  assert.equal(await asked.decision.chooseFolder('/b', '/a', resolve), undefined)
  assert.equal(await asked.decision.chooseFolder('/b', '/a', resolve), '/b')
  // A folder that cannot be checked here counts as a different one.
  assert.equal(
    await asked.decision.chooseFolder('/b', '/a', () => Promise.reject(Error('EACCES'))),
    undefined
  )
  assert.deepEqual([asked.inspections(), asked.boxes.length], [3, 3])
})

test('the workspace copy names only interrupted work, in Chinese and English', () => {
  assert.deepEqual(workspaceLines(idleWork), [])
  assert.deepEqual(workspaceLines(work({ scheduled: true })), [])
  assert.deepEqual(workspaceLines(work({ active: true, unknown: true })), [
    '正在运行的回合、后台作业和生成任务会被中断。'
  ])
  setLanguage('en')
  try {
    assert.deepEqual(workspaceLines(work({ unknown: true, terminals: true, scheduled: true })), [
      'AG_> could not confirm whether tasks are still running. Switching may interrupt them.',
      'Open terminals will close, and commands running in them will stop.'
    ])
    const box = workspaceBox(work({ active: true }), 'win32')
    assert.equal(box.message, 'Switch workspace?')
    assert.deepEqual(box.buttons, ['Switch workspace', 'Cancel'])
    assert.equal(box.detail, 'Running turns, background jobs and generation will be interrupted.')
  } finally {
    setLanguage('zh')
  }
})

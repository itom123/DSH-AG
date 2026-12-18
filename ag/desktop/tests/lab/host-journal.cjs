// One disposable Electron bootstrap, one private launch challenge. The key
// never goes into the journal, the Host environment, or a public report.
const { createHmac, randomBytes, randomUUID } = require('node:crypto')
const { writeFileSync, readFileSync, lstatSync, realpathSync } = require('node:fs')
const { isAbsolute, join, dirname, basename } = require('node:path')
const { syncBuiltinESMExports } = require('node:module')
const cp = require('node:child_process')

function check(value) {
  if (!value) throw Error('Host journal unconfirmed')
}

function signature(context, rows) {
  const { key, ...binding } = context
  return createHmac('sha256', key)
    .update(JSON.stringify([binding, rows]))
    .digest('hex')
}

// Validate the protocol as well as the terminal event. Termination before
// ready is only expected in the two explicitly selected recovery fixtures.
function outcome(row, scenario) {
  const { id, steps, exit, close } = row
  check(exit && close && exit.code === close.code && exit.signal === close.signal)
  const path = JSON.stringify(steps)
  if (exit.code === 0 && exit.signal === null) {
    if (path === '["init","ready","stop","stopped","disconnect"]') return 'ready'
    // A reportable startup failure can roll back cleanly. The snapshot must
    // still contain the failed report and the already observed exit.
    if (
      (scenario === 'main' || scenario === 'profile') &&
      path === '["init","failed","stop","stopped","disconnect"]'
    )
      return 'failed'
  }
  if (
    scenario === 'main' &&
    path === '["init","ready","crash","disconnect"]' &&
    exit.code === null &&
    exit.signal === 'SIGKILL'
  )
    return 'crash'
  if (
    scenario === 'exit' &&
    id === 1 &&
    path === '["init","disconnect"]' &&
    exit.code === 7 &&
    exit.signal === null
  )
    return 'exit'
  throw Error('Unexpected Host outcome')
}

function launch({ file, root, data, shipped, macNode, source, guard, scenario = 'normal' }) {
  const runtime = shipped ?? join(root, 'runtime')
  const node =
    process.platform === 'darwin'
      ? shipped
        ? join(runtime, 'node')
        : macNode
      : shipped
        ? join(runtime, 'node.exe')
        : join(root, 'node_modules', 'node-win-x64', 'bin', 'node.exe')
  const context = {
    file,
    source,
    node,
    entry: join(runtime, 'host.mjs'),
    profiles: join(data, 'harness'),
    guard,
    scenario,
    launch: randomUUID(),
    key: randomBytes(32).toString('hex')
  }
  check([file, node, runtime, data].every(isAbsolute) && source.startsWith('file:'))
  let consumed = false
  let ownsExit
  return {
    env: { AG_LAB_JOURNAL: JSON.stringify(context), AG_DESKTOP_HOST_ENV: '' },
    bind(consume) {
      check(!ownsExit && !consumed && typeof consume === 'function')
      ownsExit = consume
    },
    confirm(main, snapshots, crashes = []) {
      check(!consumed)
      consumed = true
      check(main?.code === 0 && main.signal === null && ownsExit?.(main))
      if (scenario === 'prelogin' || scenario === 'screen') {
        const stat = lstatSync(file)
        check(stat.isFile() && stat.nlink === 1 && stat.size <= 4096 && realpathSync(file) === file)
      }
      const bytes = readFileSync(file, 'utf8')
      const { rows, mac } = JSON.parse(bytes)
      check(bytes === JSON.stringify({ rows, mac }))
      check(mac === signature(context, rows) && Array.isArray(rows))
      check(scenario === 'prelogin' ? rows.length === 0 : rows.length > 0)
      if (scenario === 'screen') check(rows.length === 1)
      else if (scenario !== 'normal') check(Array.isArray(snapshots) && snapshots.length === rows.length)
      const injected = []
      rows.forEach((row, i) => {
        check(row.id === i + 1)
        const kind = outcome(row, scenario)
        if (kind === 'crash') injected.push(row.id)
        if (snapshots) {
          const snap = snapshots[i]
          check(snap.id === row.id && snap.launch === context.launch)
          const types = snap.messages.map(m => m.type)
          check(types.join('/') === (kind === 'exit' ? '' : kind === 'failed' ? 'failed' : 'ready'))
          // Only an ordinary ready Host can still be live at the pre-close snapshot.
          if (kind !== 'ready' || snap.exit !== null)
            check(snap.exit?.code === row.exit.code && snap.exit.signal === row.exit.signal)
        }
      })
      check(JSON.stringify(injected) === JSON.stringify(crashes))
      return rows.length
    }
  }
}

// Both Electron bootstraps must see the same ordered Host protocol.
// Keep one delivery ticket per operation. A duplicate init callback must
// never consume a missing stop callback, even when both writes succeeded.
function observeProtocol(child, row, invalidate, complete, scenario = 'normal') {
  const pending = new Set()
  const live = () =>
    child.connected &&
    !child.killed &&
    child.exitCode === null &&
    child.signalCode === null &&
    !row.exit &&
    !row.close
  const refuse = () => {
    invalidate()
    throw Error('Refused unverified Host request')
  }
  const add = step => {
    if (row.close || row.exit) invalidate()
    row.steps.push(step)
  }
  const send = child.send
  child.send = function (message, ...args) {
    if (!['init', 'stop'].includes(message?.type)) return send.call(this, message, ...args)
    if (this !== child || !live()) refuse()
    const before = row.steps.join('/')
    if (message.type === 'init' ? before !== '' : !['init/ready', 'init/failed'].includes(before)) refuse()
    const callback = args.pop()
    if (typeof callback !== 'function') refuse()
    add(message.type)
    const delivery = {}
    pending.add(delivery)
    args.push(error => {
      if (!pending.delete(delivery) || !live()) return invalidate()
      if (error) invalidate()
      callback(error)
    })
    try {
      const accepted = send.call(this, message, ...args)
      if (accepted !== true) invalidate()
      return accepted
    } catch (error) {
      invalidate()
      throw error
    }
  }
  child.on('message', message => {
    const type = message?.type
    if (!['ready', 'failed', 'stopped'].includes(type)) return
    if (type === 'stopped') {
      if (row.steps.includes('stopped')) invalidate(Error('Duplicate Host stopped'))
      else if (!live()) invalidate(Error('Late Host stopped'))
      else if (row.steps.at(-1) !== 'stop') invalidate(Error('Premature Host stopped'))
    }
    add(type)
  })
  child.on('disconnect', () => {
    if (child.connected || pending.size) invalidate()
    add('disconnect')
  })
  child.on('error', invalidate)
  child.on('exit', (code, signal) => {
    if (row.exit || row.close) return invalidate()
    if (child.exitCode !== code || child.signalCode !== signal) invalidate()
    if (child.killed && !row.steps.includes('crash')) invalidate()
    row.exit = { code, signal }
  })
  child.on('close', (code, signal) => {
    if (row.close) return invalidate()
    if (pending.size || child.exitCode !== code || child.signalCode !== signal) invalidate()
    if (child.killed && !row.steps.includes('crash')) invalidate()
    row.close = { code, signal }
    try {
      outcome(row, scenario)
    } catch {
      invalidate()
    }
    complete()
  })
}

function observeHosts(source, tap, electron) {
  const context = JSON.parse(process.env.AG_LAB_JOURNAL)
  delete process.env.AG_LAB_JOURNAL
  for (const key of Object.keys(process.env))
    if (/^(AG_DESKTOP_HOST_ENV|SHELL|NODE_OPTIONS|NODE_PATH)$/i.test(key)) delete process.env[key]
  const { file, launch, node, entry, profiles, guard, scenario } = context
  check(source === context.source && launch && context.key && (!guard || guard.startsWith('file:')))
  writeFileSync(file, '', { flag: 'wx', mode: 0o600 })
  const rows = []
  const spawn = cp.spawn
  let active,
    invalid = false
  const screen = scenario === 'prelogin' || scenario === 'screen'
  let armed = false,
    quitting = false
  if (screen) {
    check(electron && guard && typeof tap === 'function')
    const { app, dialog } = electron
    // A hidden crash or unexpected activation cannot become a clean receipt.
    const fail = () => {
      invalid = true
    }
    app.focus = dialog.showErrorBox = fail
    app.on('browser-window-focus', fail)
    for (const event of ['render-process-gone', 'child-process-gone'])
      app.on(event, (...args) => {
        if (args.at(-1)?.reason !== 'clean-exit') fail()
      })
    app.once('before-quit', () => {
      if (!armed) invalid = true
      quitting = true
    })
    app.testScreenQuit = () => {
      if (armed || quitting) return false
      if (
        scenario === 'screen' &&
        (!active?.child.connected || active.child.killed || active.row.steps.join('/') !== 'init/ready')
      )
        invalid = true
      armed = true
      dialog.showMessageBox = async (...args) => {
        const box = args.at(-1)
        if (
          box.cancelId === 1 &&
          box.defaultId === 0 &&
          box.buttons?.length === 2 &&
          ['退出 AG_>', 'Quit AG_>'].includes(box.buttons[0])
        )
          return { response: 0 }
        invalid = true
        return { response: box.cancelId ?? -1 }
      }
      return true
    }
  }
  function refuse() {
    invalid = true
    throw Error('Refused unverified lab child')
  }
  function track(child, row) {
    observeProtocol(
      child,
      row,
      () => {
        invalid = true
      },
      () => {
        if (active?.child !== child) invalid = true
        else active = undefined
      },
      scenario
    )
    active = { row, child }
    tap?.(child, row.id, launch)
  }
  cp.spawn = function (command, args, options) {
    const cwd = options?.cwd
    if (
      scenario === 'prelogin' ||
      (screen && (rows.length || armed)) ||
      invalid ||
      active ||
      command !== node ||
      !Array.isArray(args) ||
      args.length !== 2 ||
      args[0] !== '--expose-internals' ||
      args[1] !== entry ||
      !cwd ||
      dirname(cwd) !== profiles ||
      !/^[0-9a-f]{64}$/.test(basename(cwd)) ||
      options.env?.DSH_HOME !== cwd ||
      options.windowsHide !== true ||
      Object.keys(options).some(key => !['env', 'cwd', 'windowsHide', 'stdio'].includes(key)) ||
      Object.keys(options.env).some(key => /^(NODE_OPTIONS|NODE_PATH|AG_DESKTOP_HOST_ENV)$/i.test(key)) ||
      JSON.stringify(options.stdio) !== '["ignore","ignore","ignore","ipc"]'
    )
      refuse()
    const row = { id: rows.length + 1, steps: [] }
    rows.push(row)
    try {
      const child = spawn.call(this, command, guard ? ['--import', guard, ...args] : args, options)
      if (!child.connected || child.killed || child.exitCode !== null || child.signalCode !== null) refuse()
      track(child, row)
      return child
    } catch (error) {
      invalid = true
      throw error
    }
  }
  for (const name of ['spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) cp[name] = refuse
  syncBuiltinESMExports()
  process.once('exit', code => {
    if (
      !invalid &&
      !active &&
      code === 0 &&
      (!screen || (armed && quitting)) &&
      (scenario === 'prelogin' ? !rows.length : rows.length)
    )
      writeFileSync(file, JSON.stringify({ rows, mac: signature(context, rows) }), { flag: 'a' })
    else writeFileSync(file, JSON.stringify({ incomplete: true, rows }), { flag: 'a' })
  })
  return {
    crash(child) {
      if (
        invalid ||
        scenario !== 'main' ||
        active?.child !== child ||
        active.row.steps.join('/') !== 'init/ready' ||
        !child.connected ||
        child.killed ||
        child.exitCode !== null ||
        child.signalCode !== null
      )
        refuse()
      active.row.steps.push('crash')
      try {
        if (!child.kill('SIGKILL')) refuse()
        return active.row.id
      } catch (error) {
        invalid = true
        throw error
      }
    }
  }
}

module.exports = { launch, observeHosts, observeProtocol }

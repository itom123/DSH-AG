// Capability-free ownership and receipt checks. The only adapter supplied by
// the lab is a direct, hidden Node pipe fixture. Never load native node-pty.
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'

export const identifier = value =>
  typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value)

export function guardRecorder(deps) {
  return (file, args, options) => {
    try {
      return openRecorder(deps, file, args, options)
    } catch {
      // Even the missing default reaching this seam is a guard failure.
      return deps.refuse('unrecognised terminal launch')
    }
  }
}

export function openRecorder(
  { profile, cwd, env, launch, verify, spawn, record, requestStop },
  file,
  args,
  options
) {
  const session = options?.env?.DSH_SESSION_ID
  if (
    !identifier(launch) ||
    !cwd ||
    !env ||
    !profile ||
    file !== profile.path ||
    !Array.isArray(args) ||
    !isDeepStrictEqual(args, profile.args) ||
    typeof session !== 'string' ||
    !/^session-[\w-]{1,128}$/.test(session) ||
    !isDeepStrictEqual(options.env, { ...env, DSH_SESSION_ID: session, TERM: 'xterm-256color' }) ||
    Object.keys(options.env).some(k => /^(?:NODE_|ELECTRON_|AG_|LAB_)|^DSH_(?!SESSION_ID$)/i.test(k)) ||
    options.cwd !== cwd ||
    options.name !== 'xterm-256color' ||
    options.useConptyDll !== true ||
    ![options.rows, options.cols].every(n => Number.isInteger(n) && n > 0 && n <= 4096) ||
    Object.keys(options).sort().join() !== 'cols,cwd,env,name,rows,useConptyDll'
  )
    throw Error('Only the pinned synthetic terminal is permitted')
  verify()
  const id = randomUUID()
  const emit = entry => record({ ...entry, id, launch })
  // Persist intent first. Spawn failure leaves an unmatched, failing receipt.
  emit({ type: 'node-pty.spawn', file, args, cwd, name: options.name, useConptyDll: true, transport: 'pipe' })
  const pty = spawn(profile.path, [...profile.args], {
    cwd,
    env: {
      ...env,
      TERM: 'xterm-256color',
      DSH_SESSION_ID: session,
      LAB_TERMINAL_INSTANCE: id,
      LAB_TERMINAL_LAUNCH: launch
    }
  })
  let ended = false
  let requested = false
  pty.onExit(({ exitCode, signal }) => {
    if (Number.isInteger(exitCode) || signal) ended = true
    emit({ type: 'node-pty.exit', exitCode, signal: signal ?? null })
  })
  return {
    onData: fn => pty.onData(fn),
    onExit: fn => pty.onExit(fn),
    pause: () => pty.pause(),
    resume: () => pty.resume(),
    resize: (cols, rows) => pty.resize(cols, rows),
    write: data => pty.write(data),
    kill() {
      if (requested || ended) return
      const nonce = randomUUID()
      try {
        requestStop(id, nonce)
        requested = true
        pty.requested?.()
        emit({ type: 'node-pty.stop', nonce })
      } catch (error) {
        // DSH can swallow a failed request. Preserve it even if a retry works.
        emit({ type: 'node-pty.failure' })
        throw error
      }
    }
  }
}

export function recorderState(spawns, program, id) {
  const events = spawns.filter(row => row.id === id)
  const records = program.filter(row => row.id === id)
  const [start, stop, exit] = events
  if (!identifier(id) || start?.type !== 'node-pty.spawn' || records[0]?.type !== 'start') return 'unknown'
  if (
    !identifier(start.launch) ||
    [...events, ...records].some(row => row.launch !== start.launch) ||
    events.length > 3 ||
    (stop && (stop.type !== 'node-pty.stop' || !identifier(stop.nonce))) ||
    (exit && (exit.type !== 'node-pty.exit' || exit.exitCode !== 0 || exit.signal !== null))
  )
    return 'incomplete'
  const end = records.at(-1).type === 'exit' ? records.at(-1) : undefined
  const input = records.slice(1, end ? -1 : undefined)
  const only = (row, fields) =>
    Object.keys(row).every(key => ['type', 'id', 'launch', 'at', ...fields].includes(key))
  if (
    (stop && !only(stop, ['nonce'])) ||
    (exit && !only(exit, ['exitCode', 'signal'])) ||
    (end && !only(end, ['pid', 'reason', 'nonce'])) ||
    records.some(row => row.pid !== records[0].pid)
  )
    return 'incomplete'
  if (
    input.some(
      row =>
        row.type !== 'input' ||
        !only(row, ['pid', 'hex', 'text']) ||
        typeof row.hex !== 'string' ||
        !/^(?:[\da-f]{2})+$/.test(row.hex) ||
        Buffer.from(row.hex, 'hex').toString('latin1') !== row.text
    )
  )
    return 'incomplete'
  if (!exit && !end) return 'running'
  return exit && end?.reason === 'release' && end.nonce === stop.nonce ? 'ended' : 'incomplete'
}

export function verifiedRecorders(spawns, program, launch) {
  if (
    !identifier(launch) ||
    !Array.isArray(spawns) ||
    !Array.isArray(program) ||
    [...spawns, ...program].some(row => !row || !identifier(row.id) || row.launch !== launch)
  )
    return false
  const starts = spawns.filter(row => row.type === 'node-pty.spawn')
  const ids = starts.map(row => row.id)
  return (
    ids.length === 2 &&
    new Set(ids).size === 2 &&
    new Set(spawns.filter(row => row.type === 'node-pty.stop').map(row => row.nonce)).size === 2 &&
    spawns.every((row, i) => row.id === ids[Math.floor(i / 3)]) &&
    program.every(row => ids.includes(row.id)) &&
    program.findLastIndex(row => row.id === ids[0]) < program.findIndex(row => row.id === ids[1]) &&
    ids.every(id => recorderState(spawns, program, id) === 'ended')
  )
}

// The default is normally rejected by resolveExecutable, before spawnTerminal.
// Arm one user request before working-directory resolution, and bind even a
// delayed resolution to that launch, phase, session and controller request.
export function defaultBoundary({ launch, guardShell, phase, record, refuse }) {
  let pending,
    consumed = false
  return {
    begin(agent, request) {
      const arm = phase()
      if (
        consumed ||
        arm?.launch !== launch ||
        !identifier(arm.nonce) ||
        arm.session !== agent.id ||
        !/^[\w-]{1,128}$/.test(request.id) ||
        request.shellPath !== undefined
      )
        return refuse('unexpected default request')
      consumed = true
      pending = { ...arm, request: request.id }
      return pending
    },
    async resolve(ticket, provider, configured, signal, resolveShell) {
      if (!pending || ticket !== pending || configured !== undefined)
        return refuse('unexpected default resolver')
      pending = undefined
      let attempted = false
      const checked = {
        terminalEnvironment: signal => provider.terminalEnvironment(signal),
        async resolveExecutable(file, env, abort) {
          if (attempted || file !== guardShell || env !== undefined || abort !== signal)
            return refuse('unexpected default program')
          attempted = true
          try {
            await provider.resolveExecutable(file, env, abort)
          } catch (error) {
            const arm = phase()
            if (
              error?.code !== 'SUBPROCESS_EXECUTABLE_NOT_FOUND' ||
              signal?.aborted ||
              arm?.launch !== ticket.launch ||
              arm?.nonce !== ticket.nonce ||
              arm.session !== ticket.session
            )
              return refuse('unconfirmed default refusal')
            record({ type: 'default-refused', launch, nonce: ticket.nonce, request: ticket.request })
            throw error
          }
          return refuse('default resolved')
        }
      }
      await resolveShell(checked, configured, signal)
      return refuse('unverified default resolver')
    }
  }
}

export function verifiedRefusal(rows, launch, nonce) {
  const refusals = rows.filter(row => row.type === 'default-refused')
  return (
    identifier(launch) &&
    identifier(nonce) &&
    refusals.length === 1 &&
    refusals[0].launch === launch &&
    refusals[0].nonce === nonce &&
    typeof refusals[0].request === 'string' &&
    /^[\w-]{1,128}$/.test(refusals[0].request)
  )
}

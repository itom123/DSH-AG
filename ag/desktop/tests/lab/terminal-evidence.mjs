import { isDeepStrictEqual } from 'node:util'
import { terminalModules } from './terminal-adapter.mjs'
import { identifier, verifiedRecorders, verifiedRefusal } from './terminal-owner.mjs'

// Journals are exclusive to this lab, serialized with JSON.stringify. Never
// discard a partial record, duplicate object key or read error as an empty log.
export function journal(text) {
  if (!text) return []
  if (!text.endsWith('\n')) throw Error('Truncated terminal journal')
  return text
    .slice(0, -1)
    .split('\n')
    .map(line => {
      const row = JSON.parse(line)
      if (
        !Number.isSafeInteger(row?.at) ||
        row.at < 0 ||
        !identifier(row.launch) ||
        JSON.stringify(row) !== line
      )
        throw Error('Invalid terminal journal')
      return row
    })
}

export function verifiedMain({ code, signal, final }, launch, node, script) {
  const { host, mainSpawns, blocked } = final
  const [instance] = host.instances
  const [exit] = host.exits
  const [spawn] = mainSpawns
  return (
    identifier(launch) &&
    final.launch === launch &&
    final.phase === 'exit:0' &&
    code === 0 &&
    signal === null &&
    Array.isArray(blocked) &&
    blocked.length === 0 &&
    host.guarded === 1 &&
    host.instances.length === 1 &&
    identifier(instance) &&
    host.pids.length === 1 &&
    Number.isSafeInteger(host.pids[0]) &&
    host.pids[0] > 0 &&
    host.exits.length === 1 &&
    exit.instance === instance &&
    exit.pid === host.pids[0] &&
    exit.code === 0 &&
    exit.signal === null &&
    mainSpawns.length === 1 &&
    spawn.type === 'spawn' &&
    spawn.file === node &&
    isDeepStrictEqual(spawn.args, ['--expose-internals', script])
  )
}

export function verifiedStart(spawn, start, f, launch, hostPid) {
  if (!spawn || !start || !identifier(start.id)) return false
  const env = { ...f.env, TERM: 'xterm-256color' }
  const expected = Object.fromEntries(
    Object.entries(env)
      .filter(
        ([key]) => !['SYSTEMDRIVE', 'LOGONSERVER', 'USERNAME', 'USERDOMAIN', 'COMPUTERNAME'].includes(key)
      )
      .map(([key, value]) => [key.toUpperCase(), value])
  )
  const names = [...Object.keys(env), 'DSH_SESSION_ID', 'LAB_TERMINAL_INSTANCE', 'LAB_TERMINAL_LAUNCH']
    .map(k => k.toUpperCase())
    .sort()
  return (
    start.type === 'start' &&
    spawn.type === 'node-pty.spawn' &&
    spawn.id === start.id &&
    spawn.launch === launch &&
    start.launch === launch &&
    start.transport === 'pipe' &&
    spawn.transport === 'pipe' &&
    spawn.useConptyDll === true &&
    spawn.name === env.TERM &&
    spawn.file === f.profile.path &&
    isDeepStrictEqual(spawn.args, f.profile.args) &&
    spawn.cwd === f.folder &&
    start.cwd === f.folder &&
    start.ppid === hostPid &&
    Number.isSafeInteger(start.pid) &&
    start.pid > 0 &&
    start.execPath === f.profile.path &&
    isDeepStrictEqual(start.argv, [f.profile.path, ...f.profile.args]) &&
    isDeepStrictEqual(start.execArgv, []) &&
    start.tty?.stdin === false &&
    start.tty.stdout === false &&
    start.session === true &&
    isDeepStrictEqual(start.env, expected) &&
    isDeepStrictEqual(start.envNames.map(k => k.toUpperCase()).sort(), names) &&
    isDeepStrictEqual(start.identity, {
      USERNAME: 'synthetic',
      USERDOMAIN: 'synthetic',
      LOGONSERVER: 'synthetic',
      COMPUTERNAME: 'synthetic'
    })
  )
}

export function verifiedWorkspace(rows, { launch, workspaceNonce }) {
  const matches = rows.filter(row => row.type === 'workspace-git-unavailable')
  return (
    identifier(launch) &&
    identifier(workspaceNonce) &&
    matches.length === 1 &&
    matches[0].launch === launch &&
    matches[0].nonce === workspaceNonce &&
    Object.keys(matches[0]).every(key => ['type', 'launch', 'nonce', 'at'].includes(key))
  )
}

export function verifiedGuard(rows, { launch, label, nonce, workspaceNonce }) {
  const own = rows.filter(row => row.launch === launch)
  if (
    !identifier(launch) ||
    own[0]?.type !== 'guard-start' ||
    own.at(-1)?.type !== 'guard-end' ||
    own.at(-1).code !== 0 ||
    own.at(-1).fault !== false
  )
    return false
  const modules = new Set()
  let workspaceChecked = false
  for (const row of own.slice(1, -1)) {
    if (row.type === 'guard-module') {
      if (
        modules.has(row.name) ||
        !terminalModules.includes(row.name) ||
        !Object.keys(row).every(key => ['type', 'launch', 'name', 'at'].includes(key))
      )
        return false
      modules.add(row.name)
    } else if (modules.size !== terminalModules.length) return false
    else if (row.type === 'workspace-git-unavailable') {
      if (label !== '1-terminal' || !verifiedWorkspace(rows, { launch, workspaceNonce })) return false
      workspaceChecked = true
    } else if (row.type === 'default-refused') {
      if (label !== '3-default-blocked') return false
    } else if (!workspaceChecked || !/^node-pty\.(spawn|stop|exit)$/.test(row.type)) return false
  }
  return (
    modules.size === terminalModules.length &&
    (label !== '1-terminal' || workspaceChecked) &&
    (label !== '3-default-blocked' || verifiedRefusal(rows, launch, nonce))
  )
}

export function verifiedRun(rows, receipts, launches, f) {
  const labels = ['0-setup', '1-terminal', '2-restart', '3-default-blocked']
  if (
    !isDeepStrictEqual(
      launches.map(h => h.label),
      labels
    ) ||
    new Set(launches.map(h => h.launch)).size !== 4 ||
    !launches.every(h => verifiedGuard(rows, h)) ||
    !isDeepStrictEqual(
      rows,
      launches.flatMap(h => rows.filter(row => row.launch === h.launch))
    )
  )
    return false
  const { launch, hostPid } = launches[1]
  const events = rows.filter(row => row.type.startsWith('node-pty.'))
  if (!verifiedRecorders(events, receipts, launch)) return false
  return events
    .filter(row => row.type === 'node-pty.spawn')
    .every(spawn => {
      const records = receipts.filter(row => row.id === spawn.id)
      return (
        verifiedStart(spawn, records[0], f, launch, hostPid) &&
        records.every(row => row.pid === records[0].pid)
      )
    })
}

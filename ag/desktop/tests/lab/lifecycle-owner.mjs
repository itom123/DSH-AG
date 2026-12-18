import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { bounded, requireClean, watchElectron } from './owned-process.mjs'

const pending = new WeakMap()

export function watchLaunch(launch) {
  const owner = watchElectron(launch.app)
  const handle = { ...launch, proc: owner.child, exited: owner.promise }
  const challenge = randomUUID()
  // Bind this connection to the final snapshot written by the first instance.
  // A file left by another launch cannot answer a fresh challenge.
  const binding = Promise.all([
    readFile(launch.config, 'utf8').then(text => JSON.parse(text).final),
    launch.app.evaluate(({ app }, nonce) => {
      const probe = app.lifecycleProbe
      if (probe?.role !== 'first' || probe.host.launch) throw Error('Unbound lifecycle probe')
      probe.host.launch = nonce
      return nonce
    }, challenge)
  ])
  binding.catch(() => {})
  pending.set(handle, { owner, challenge, binding })
  return handle
}

function valid(host) {
  if (!Array.isArray(host?.instances) || !Array.isArray(host.exits) || !Array.isArray(host.pids)) return false
  const { instances, pids, exits } = host
  return (
    instances.length > 0 &&
    instances.length === pids.length &&
    instances.every(id => typeof id === 'string' && id.length > 0) &&
    pids.every(id => Number.isSafeInteger(id) && id > 0) &&
    new Set(instances).size === instances.length &&
    new Set(exits.map(e => e.instance)).size === exits.length &&
    exits.every(
      e =>
        instances.includes(e.instance) &&
        e.pid === pids[instances.indexOf(e.instance)] &&
        e.code === 0 &&
        e.signal === null
    )
  )
}

export const hostEnded = ({ host }, instance) => valid(host) && host.exits.some(e => e.instance === instance)

export const hostRunning = ({ host }, instance) =>
  valid(host) && host.instances.includes(instance) && !host.exits.some(e => e.instance === instance)

function confirmed(host) {
  return (
    Array.isArray(host.receipts) &&
    host.receipts.length === host.instances.length &&
    host.receipts.every(
      (row, i) =>
        row.instance === host.instances[i] &&
        row.complete === true &&
        !row.invalid &&
        JSON.stringify(row.steps) === '["init","ready","stop","stopped","disconnect"]' &&
        row.exit?.code === 0 &&
        row.exit.signal === null &&
        row.close?.code === 0 &&
        row.close.signal === null
    )
  )
}

export function verifyFinal(final, challenge, proc, result) {
  requireClean(result)
  if (
    !challenge ||
    !Number.isSafeInteger(proc.pid) ||
    proc.pid <= 0 ||
    final?.pid !== proc.pid ||
    final.phase !== 'exit:0' ||
    final.host?.launch !== challenge ||
    !valid(final.host) ||
    !confirmed(final.host) ||
    final.host.exits.length !== final.host.instances.length
  )
    throw Error('Missing main or Host exit evidence')
}

export async function lifecycleExit(h, evidence) {
  const context = pending.get(h)
  if (!context) throw Error('Missing or consumed launch')
  pending.delete(h)
  const { owner, challenge, binding } = context
  try {
    const [result, [file, answer]] = await bounded(
      Promise.all([owner.promise, binding]),
      45000,
      'Shell did not exit: ' + h.label
    )
    if (answer !== challenge || owner.child !== h.proc) throw Error('Launch mismatch')
    const text = await readFile(file, 'utf8')
    const final = JSON.parse(text)
    if (text !== JSON.stringify(final)) throw Error('Ambiguous lifecycle snapshot')
    verifyFinal(final, challenge, owner.child, result)
    await writeFile(join(evidence, 'final-' + h.label + '.json'), text, { flag: 'wx' })
    return { ...result, final }
  } catch (error) {
    owner.failed(error)
    throw error
  }
}

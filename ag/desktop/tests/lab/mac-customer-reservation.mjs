// Dormant, synchronous customer handoff. No listener, issuer or preparation.
// The independently supervised endpoints are anonymous, exclusive and already
// connected. Their roles come from custody, never from a message or pathname.
import {
  createCipheriv,
  createDecipheriv,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes
} from 'node:crypto'
import { closeSync, readSync, writeSync } from 'node:fs'
import { isDeepStrictEqual as same } from 'node:util'
import { deserialize, serialize } from 'node:v8'
import { hashPattern, root, sha } from '../../scripts/origin-inputs.mjs'
import { customerCopy } from './mac-customer-mode.mjs'
import { compareRetained, local, privatePaths, requireHeld } from './mac-prepared-checks.mjs'
import policy from './playwright-policy.cjs'

const domain = 'ag-mac-customer/1'
const bytes = value => Buffer.from(JSON.stringify(value))
const hex = value => typeof value === 'string' && hashPattern.test(value)
const limit = phase => (phase === 'take' ? 64 * 1048576 : 4096)
const groups = Array.from({ length: 11 }, (_, i) => [
  ['before', i],
  ['after', i]
]).flat()
const checks = [['intake', null], ...groups]
const order = [['reserve', null], ['arm', null], ['ready', null], ['take', null], ...checks, ['finish', null]]

function target({ set, commit, tree, manifestSHA, buildSHA, shellSHA, plistSHA }) {
  requireHeld(set === 'customer' && [manifestSHA, buildSHA, shellSHA, plistSHA].every(hex))
  requireHeld([commit, tree].every(id => typeof id === 'string' && /^[a-f0-9]{40}$/.test(id)))
  return sha(bytes([set, commit, tree, manifestSHA, buildSHA, shellSHA, plistSHA]))
}

// A distinct ephemeral key per request. Only the source-bound custodian can
// answer it. Authenticate the exact request (including phase, index and
// reservation) before decoding anything private. No long-term client secret.
function responseKey(privateKey, x, request) {
  requireHeld(typeof x === 'string' && /^[A-Za-z0-9_-]{43}$/.test(x))
  const publicKey = createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x }, format: 'jwk' })
  const secret = diffieHellman({ privateKey, publicKey })
  return hkdfSync('sha256', secret, request, domain, 32)
}

function frame(body) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(body.length)
  return Buffer.concat([length, body])
}

const reservationID = (request, reply) => sha(bytes([sha(request), sha(reply)]))
// Check the wrapper's actual selector and pins against the reserved customer
// and the closed ticket before releasing even the encrypted receipt.
const takeID = (id, receiptSHA, { buildSHA, shellSHA, plistSHA }) =>
  sha(bytes([id, receiptSHA, buildSHA, shellSHA, plistSHA]))

// Keep the inventory commitment independent of V8's object encoding. Physical
// types, lengths and ordering are checked by compareRetained on both sides.
function inventory({ attempt, witnessSHA, temp, root, home, members }) {
  return sha(
    JSON.stringify([attempt, witnessSHA, temp, root, home, members], (_, value) =>
      typeof value === 'bigint' ? value.toString() : value
    )
  )
}

// Independent side only. Supply one externally authenticated approval, the
// original private observation and a non-reissuable external spend operation.
// The supervisor must identify the channel, approve the exact processes and
// verify current signatures and continuous physical custody on EVERY request.
export function holdCustomer(approval, observation, privateKey, operator) {
  requireHeld(same(Object.keys(observation).sort(), ['instance', 'manifest', 'pins', 'tools', 'witness']))
  const receipt = serialize(observation)
  const receiptSHA = sha(receipt)
  const input = deserialize(receipt)
  const { pins, instance, tools } = input
  const inventorySHA = inventory(instance)
  requireHeld(same(approval, { pins, inventorySHA }) && receipt.length <= limit('take') - 28)
  Object.freeze(pins)
  Object.freeze(tools)
  let binding = target(pins)
  let next = 0
  let expires
  // Pass a complete bounded request body. Return one length-prefixed frame.
  // Close both endpoints on any error, uncertain delivery, timeout or exit.
  return (channel, request) => {
    const step = next
    next = -1
    try {
      requireHeld(step >= 0 && step < order.length && Buffer.isBuffer(request) && request.length <= 512)
      const [phase, index] = order[step]
      const control = ['reserve', 'ready', 'finish'].includes(phase)
      requireHeld(channel === (control ? 'control' : 'delivery'))
      const [, x] = JSON.parse(request)
      const expected = phase === 'take' ? takeID(binding, receiptSHA, pins) : binding
      requireHeld(bytes([domain, x, phase, index, expected]).equals(request))
      const key = responseKey(privateKey, x, request)
      if (phase === 'reserve') {
        requireHeld(operator.spend(pins, inventorySHA) === true)
        const { disk, base, uid, records } = operator
        compareRetained(disk, privatePaths(base, instance.temp), uid, input, records)
        requireHeld(same(JSON.parse(input.witness).tools, tools))
        expires = process.hrtime.bigint() + 120000000000n
      }
      requireHeld(operator.confirm(phase, pins, tools, instance.temp, index ?? undefined) === true)
      if (step <= 3) requireHeld(process.hrtime.bigint() < expires)
      let reply = Buffer.from([1])
      if (phase === 'reserve') {
        reply = bytes({ pins, inventorySHA, receiptSHA })
        binding = reservationID(request, reply)
      } else if (phase === 'take') reply = receipt
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, iv).setAAD(request)
      const body = Buffer.concat([iv, cipher.update(reply), cipher.final(), cipher.getAuthTag()])
      requireHeld(body.length <= limit(phase) && next === -1)
      next = step + 1
      return frame(body)
    } catch {
      throw Error('HOLD: Mac customer reservation refused')
    }
  }
}

// The reviewed adapter must first enforce Unix socketpair, O_NONBLOCK and
// FD_CLOEXEC. A JS deadline alone cannot make a blocking syscall safe.
const deadline = () => process.hrtime.bigint() + 30000000000n
const pause = new Int32Array(new SharedArrayBuffer(4))
const pendingIO = error => error.code === 'EAGAIN' || error.code === 'EWOULDBLOCK'
// A reply is the only admissible traffic. Reject EOF, unsolicited bytes and
// trailing frames, including loss of the armed lane during the ready check.
function idle(fd) {
  try {
    readSync(fd, Buffer.alloc(1), 0, 1, null)
  } catch (error) {
    requireHeld(pendingIO(error))
    return
  }
  throw Error('HOLD: invalid Mac custody channel')
}

function transfer(io, fd, buffer, end) {
  for (let offset = 0; offset < buffer.length;) {
    requireHeld(process.hrtime.bigint() < end)
    try {
      const count = io(fd, buffer, offset, buffer.length - offset, null)
      requireHeld(count > 0)
      offset += count
    } catch (error) {
      requireHeld(pendingIO(error))
      Atomics.wait(pause, 0, 0, 2)
    }
  }
  requireHeld(process.hrtime.bigint() < end)
  return buffer
}

function exchange(fd, phase, binding, index = null) {
  const end = deadline()
  idle(fd)
  const { privateKey, publicKey } = generateKeyPairSync('x25519')
  const request = bytes([domain, publicKey.export({ format: 'jwk' }).x, phase, index, binding])
  const key = responseKey(privateKey, customerCopy.publicKey, request)
  transfer(writeSync, fd, frame(request), end)
  const size = transfer(readSync, fd, Buffer.alloc(4), end).readUInt32BE()
  requireHeld(size > 28 && size <= limit(phase))
  const body = transfer(readSync, fd, Buffer.alloc(size), end)
  idle(fd)
  const cipher = createDecipheriv('aes-256-gcm', key, body.subarray(0, 12))
  cipher.setAAD(request).setAuthTag(body.subarray(-16))
  const reply = Buffer.concat([cipher.update(body.subarray(12, -16)), cipher.final()])
  requireHeld(process.hrtime.bigint() < end)
  if (phase === 'reserve') return { ...JSON.parse(reply), id: reservationID(request, reply) }
  if (phase === 'take') return reply
  requireHeld(reply.equals(Buffer.from([1])))
  return true
}

let claimed = false
function enter(script) {
  requireHeld(!claimed)
  claimed = true
  requireHeld(
    customerCopy.mode === 'retained' &&
      process.platform === 'darwin' &&
      process.arch === 'arm64' &&
      process.versions.node === '26.13.1' &&
      !process.exitCode &&
      process.execArgv.length === 0 &&
      process.cwd() === root &&
      process.argv[0] === process.execPath &&
      process.argv[1] === root + '/scripts/' + script
  )
  policy.assertParent(process.env)
  for (const fd of [3, 4]) requireHeld(customerCopy.adapter.protect(fd) === true)
}

export function reserveCustomer({ commit, tree }, manifestSHA, buildSHA) {
  try {
    enter('qa-origin.mjs')
    const [, , action, file, pin, build] = process.argv
    requireHeld(
      process.argv.length === 6 &&
        action === 'capture-customer' &&
        file &&
        pin === manifestSHA &&
        build === buildSHA
    )
    const {
      AG_HEADLESS_SHELL,
      AG_SCREEN_MAC_SHA256: shellSHA,
      AG_SCREEN_PLIST_SHA256: plistSHA,
      AG_SCREEN_BUILD_SHA256
    } = process.env
    local(AG_HEADLESS_SHELL)
    requireHeld(AG_HEADLESS_SHELL.endsWith('/chrome-headless-shell'))
    requireHeld(AG_SCREEN_BUILD_SHA256 === undefined || AG_SCREEN_BUILD_SHA256 === buildSHA)
    const expected = target({ set: 'customer', commit, tree, manifestSHA, buildSHA, shellSHA, plistSHA })
    const { id, pins, inventorySHA, receiptSHA } = exchange(3, 'reserve', expected)
    requireHeld(
      target(pins) === expected && [pins.attempt, pins.witnessSHA, inventorySHA, receiptSHA].every(hex)
    )
    exchange(4, 'arm', id)
    // Carry the coordinator's exact commitment independently of delivery.
    // No private receipt in argv, env, inherited stdin, scratch or evidence.
    const [sender, reader] = customerCopy.adapter.pair()
    requireHeld(sender > 4 && reader > 4 && sender !== reader)
    for (const fd of [sender, reader]) requireHeld(customerCopy.adapter.protect(fd) === true)
    try {
      transfer(writeSync, sender, Buffer.from(id + receiptSHA, 'hex'), deadline())
    } finally {
      closeSync(sender)
    }
    exchange(3, 'ready', id)
    idle(4)
    let pending = true
    return Object.freeze({
      stdio: Object.freeze(['inherit', 'inherit', 'inherit', 4, reader]),
      finish() {
        requireHeld(pending)
        pending = false
        try {
          closeSync(reader)
          closeSync(4)
          exchange(3, 'finish', id)
          closeSync(3)
        } catch {
          throw Error('HOLD: incomplete Mac customer reservation')
        }
      }
    })
  } catch {
    throw Error('HOLD: independent Mac customer reservation required')
  }
}

// Called only after the original wrapper preflight. The existing consumer
// checks the exact process and selector again before calling takeCustomer.
export function customerCustody() {
  let next = 0,
    id,
    held
  return Object.freeze({
    takeCustomer() {
      enter('test-mac.mjs')
      requireHeld(process.argv.length === 3 && /^--origin-customer=[a-f0-9]{64}$/.test(process.argv[2]))
      const ticket = transfer(readSync, 4, Buffer.alloc(64), deadline())
      requireHeld(readSync(4, Buffer.alloc(1), 0, 1, null) === 0)
      closeSync(4)
      id = ticket.toString('hex', 0, 32)
      const receiptSHA = ticket.toString('hex', 32)
      const selected = {
        buildSHA: process.argv[2].slice('--origin-customer='.length),
        shellSHA: process.env.AG_SCREEN_MAC_SHA256,
        plistSHA: process.env.AG_SCREEN_PLIST_SHA256
      }
      const receipt = exchange(3, 'take', takeID(id, receiptSHA, selected))
      requireHeld(sha(receipt) === receiptSHA)
      const input = deserialize(receipt)
      requireHeld(process.argv[2] === '--origin-customer=' + input.pins.buildSHA)
      held = [Object.freeze(input.pins), Object.freeze(input.tools), input.instance.temp]
      return input
    },
    confirm(phase, pins, tools, temp, index) {
      const step = next
      next = -1
      requireHeld(same(held, [pins, tools, temp]) && same(checks[step], [phase, index ?? null]))
      exchange(3, phase, id, index)
      next = step + 1
      if (next === checks.length) closeSync(3)
      return true
    }
  })
}

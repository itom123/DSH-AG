// The desktop spawns a private child with ONE shared message pipe. Negotiate
// once during init, before loading the profile. Later listeners see only
// authenticated frames. This is not isolation from arbitrary in-process code.
import {
  createCipheriv,
  createDecipheriv,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync
} from 'node:crypto'

export function mcpChannel(role) {
  let pair = generateKeyPairSync('x25519')
  const hello = pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
  let tx,
    rx,
    sent = 0,
    received = 0
  const iv = n => {
    const bytes = Buffer.alloc(12)
    bytes.writeUInt32BE(n, 8)
    return bytes
  }
  const close = () => {
    pair = undefined
    tx?.fill(0)
    rx?.fill(0)
    tx = rx = undefined
  }
  return {
    hello,
    close,
    start(peer) {
      const local = pair
      pair = undefined
      if (!local || typeof peer !== 'string' || peer.length !== hello.length || peer === hello)
        throw Error('AG_MCP_STALE')
      const publicKey = createPublicKey({ type: 'spki', format: 'der', key: Buffer.from(peer, 'base64') })
      const secret = diffieHellman({ privateKey: local.privateKey, publicKey })
      const salt = role === 'main' ? hello + peer : peer + hello
      const derive = sender => Buffer.from(hkdfSync('sha256', secret, salt, 'ag:mcp:v1:' + sender, 32))
      tx = derive(role)
      rx = derive(role === 'main' ? 'host' : 'main')
      secret.fill(0)
    },
    seal(value) {
      const data = JSON.stringify(value)
      if (!tx || Buffer.byteLength(data) > 262144) throw Error('AG_MCP_STALE')
      const cipher = createCipheriv('aes-256-gcm', tx, iv(++sent))
      return Buffer.concat([cipher.update(data, 'utf8'), cipher.final(), cipher.getAuthTag()]).toString(
        'base64'
      )
    },
    open(frame) {
      try {
        if (!rx || typeof frame !== 'string' || frame.length > 350000) throw Error()
        const bytes = Buffer.from(frame, 'base64')
        if (bytes.length <= 16 || bytes.toString('base64') !== frame) throw Error()
        const cipher = createDecipheriv('aes-256-gcm', rx, iv(++received))
        cipher.setAuthTag(bytes.subarray(-16))
        return JSON.parse(
          Buffer.concat([cipher.update(bytes.subarray(0, -16)), cipher.final()]).toString('utf8')
        )
      } catch {
        close()
        throw Error('AG_MCP_STALE')
      }
    }
  }
}

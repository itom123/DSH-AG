// Raw collector adapter. Immutable helper pin must come from signed compiled
// inputs. Measurements deliberately do not manufacture verifier booleans.
import { spawn } from 'node:child_process'
import { createHash, X509Certificate } from 'node:crypto'
import { readFileSync, realpathSync, lstatSync } from 'node:fs'
import { createInterface } from 'node:readline'
const digest = value => createHash('sha256').update(value).digest('hex')
const refused = () => Error('windows-native-trust-unavailable')

export function createWindowsCollector({ helper, helperSha256 }) {
  if (
    process.platform !== 'win32' ||
    process.arch !== 'x64' ||
    !/^[a-f0-9]{64}$/.test(helperSha256) ||
    realpathSync(helper) !== helper ||
    !lstatSync(helper).isFile() ||
    digest(readFileSync(helper)) !== helperSha256
  )
    throw refused()
  // No renderer/env-selected path or shell. This helper only observes.
  const child = spawn(helper, [], { windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'ignore'] })
  const pending = []
  let ended = false
  const stop = () => {
    ended = true
    for (const p of pending.splice(0)) p.reject(refused())
  }
  child.once('error', stop)
  child.once('exit', stop)
  createInterface({ input: child.stdout }).on('line', line => {
    const p = pending.shift()
    if (!p) {
      child.kill()
      return
    }
    try {
      if (line.length > 65536) throw refused()
      const r = JSON.parse(line)
      if (r.ok !== true) throw refused()
      p.resolve(r.value)
    } catch {
      p.reject(refused())
    }
  })
  const call = data =>
    new Promise((resolve, reject) => {
      if (ended) return reject(refused())
      pending.push({ resolve, reject })
      child.stdin.write(JSON.stringify(data) + '\n', error => {
        if (error) stop()
      })
    })
  child.stdin.on('error', stop)
  return Object.freeze({
    pid: child.pid,
    async open(path) {
      const file = await call({ op: 'open', path })
      if (file.certificateDer) {
        const cert = new X509Certificate(Buffer.from(file.certificateDer, 'base64'))
        file.publisherSpkiSha256 = digest(cert.publicKey.export({ type: 'spki', format: 'der' }))
      }
      return file
    },
    measure: lease => call({ op: 'measure', lease }),
    release: lease => call({ op: 'close', lease }),
    process: pid => call({ op: 'process', pid }),
    space: path => call({ op: 'space', path }),
    close() {
      child.stdin.end()
    }
  })
}

// BROKER.md's full factory remains disabled. Real raw observations above do
// not establish signed provenance, ACL privacy, durable rollback-resistant
// CAS, safe DSH exit, authenticated payload tree or installer completion.
export async function createNativeHost({ inputs, parentPid, edition, appPath, executable, dataRoot }) {
  void inputs
  void parentPid
  void edition
  void appPath
  void executable
  void dataRoot
  throw refused()
}

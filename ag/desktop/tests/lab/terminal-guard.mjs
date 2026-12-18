// Imported before the pinned disposable Host. No native PTY or registry
// inventory, and no ordinary subprocess. The sole retained spawn capability
// creates a direct pipe recorder with fresh, validated options.
import cp from 'node:child_process'
import { AsyncLocalStorage } from 'node:async_hooks'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { registerHooks, syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import net from 'node:net'
import { adaptTerminal, inertInspector, terminalModules } from './terminal-adapter.mjs'
import { defaultBoundary, guardRecorder, identifier } from './terminal-owner.mjs'
import { pipeTerminal } from './terminal-pipe.mjs'
import policy from './terminal-policy.cjs'

export let boundary
export function installTerminalGuard({ work, system, label, launch }) {
  if (boundary || process.platform !== 'win32') throw Error('Invalid terminal guard installation')
  const { profile, folder, env, guardShell, recorderLog, spawnLog, blockedLog } = policy.fixture(work, system)
  policy.verify(work)
  let fault = false
  const blocked = kind => {
    fault = true
    appendFileSync(blockedLog, JSON.stringify({ kind, launch }) + '\n')
  }
  const refuse = kind => {
    blocked(kind)
    throw Error('Terminal lab refused ' + kind)
  }
  const record = entry => {
    try {
      appendFileSync(spawnLog, JSON.stringify({ at: Date.now(), launch, ...entry }) + '\n')
    } catch {
      refuse('journal write')
    }
  }
  process.once('exit', code => record({ type: 'guard-end', code, fault }))
  const spawn = cp.spawn
  for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork'])
    cp[name] = () => refuse('child_process.' + name)
  syncBuiltinESMExports()

  const local = host => ['localhost', '127.0.0.1', '::1', '[::1]'].includes(host)
  const connect = net.Socket.prototype.connect
  net.Socket.prototype.connect = function (...args) {
    const first = Array.isArray(args[0]) ? args[0][0] : args[0]
    const host = typeof first === 'object' ? first.host : args[1]
    if (typeof first === 'string' || first?.path || !local(host)) return refuse('socket')
    return connect.apply(this, args)
  }
  const request = globalThis.fetch
  globalThis.fetch = async (address, options) => {
    const url = new URL(address.url ?? address)
    if (!local(url.hostname) || url.protocol !== 'http:') return refuse('fetch')
    return request(address, { ...options, redirect: 'error' })
  }

  const phase = () => {
    try {
      return JSON.parse(readFileSync(join(work, 'default-request.json'), 'utf8'))
    } catch {
      return refuse('default request outside explicit phase')
    }
  }
  const defaults = defaultBoundary({ launch, guardShell, phase, record, refuse })
  const resolving = new AsyncLocalStorage()
  const isDefault = label === '3-default-blocked'
  const seen = new Set()
  let workspaceChecked = false
  let starts = 0
  const pty = Object.freeze({
    spawn: guardRecorder({
      launch,
      profile,
      cwd: folder,
      env,
      refuse,
      record,
      verify() {
        if (label !== '1-terminal' || fault || !workspaceChecked || ++starts > 2)
          return refuse('unplanned recorder')
        policy.verify(work)
      },
      requestStop(id, nonce) {
        writeFileSync(recorderLog + '.' + id + '.stop', nonce, { flag: 'wx' })
      },
      spawn(file, args, options) {
        return pipeTerminal(
          spawn(file, args, {
            ...options,
            stdio: ['pipe', 'pipe', 'ignore'],
            windowsHide: true,
            shell: false,
            detached: false
          }),
          blocked
        )
      }
    }),
    fork: () => refuse('pty alias'),
    createTerminal: () => refuse('pty alias'),
    open: () => refuse('pty alias')
  })
  boundary = Object.freeze({
    refuse,
    inspector: inertInspector(refuse),
    pty,
    workspaceGitUnavailable(signal) {
      if (
        label !== '1-terminal' ||
        fault ||
        workspaceChecked ||
        signal?.aborted !== false ||
        !terminalModules.every(name => seen.has(name))
      )
        return refuse('unexpected workspace Git discovery')
      let text, arm
      try {
        text = readFileSync(join(work, 'workspace-turn.json'), 'utf8')
        arm = JSON.parse(text)
      } catch {
        return refuse('workspace Git discovery outside held turn')
      }
      if (!identifier(arm?.nonce) || text !== JSON.stringify({ launch, nonce: arm.nonce }))
        return refuse('unbound workspace Git discovery')
      record({ type: 'workspace-git-unavailable', nonce: arm.nonce })
      workspaceChecked = true
      return null
    },
    begin(agent, request) {
      if (isDefault) return defaults.begin(agent, request)
      if (label !== '1-terminal' || request.shellPath !== undefined) return refuse('unexpected user terminal')
    },
    resolve(ticket, provider, configured, signal, resolveShell) {
      if (isDefault)
        return resolving.run(ticket, () =>
          defaults.resolve(ticket, provider, configured, signal, resolveShell)
        )
      if (configured?.path !== profile.path) return refuse('unexpected terminal profile')
      return resolveShell(provider, configured, signal)
    },
    checkResolver(file, extra) {
      if (isDefault && file === guardShell && resolving.getStore() && extra === undefined) return
      if (file !== profile.path || extra !== undefined || isDefault)
        return refuse('unexpected executable lookup')
    },
    environment(spec) {
      if (
        label !== '1-terminal' ||
        spec.cwd !== folder ||
        spec.shellActivity !== true ||
        Object.keys(spec.env ?? {}).join() !== 'DSH_SESSION_ID'
      )
        return refuse('terminal environment')
      return { ...env, DSH_SESSION_ID: spec.env.DSH_SESSION_ID }
    }
  })

  registerHooks({
    resolve(specifier, context, next) {
      if (/^node-pty(?:\/|$)/i.test(specifier)) return refuse('native terminal')
      const result = next(specifier, context)
      if (/\/node-pty\/|\/conpty\.node/i.test(result.url)) return refuse('native terminal')
      return result
    },
    load(url, context, next) {
      const result = next(url, context)
      const entry = url.split(/[?#]/, 1)[0].toLowerCase()
      const name = terminalModules.find(n => entry.endsWith('/@deepseek-ai/dsh-' + n + '/lib/index.js'))
      if (!name) return result
      const expected = new URL(
        '../../node_modules/@deepseek-ai/dsh-' + name + '/lib/index.js',
        import.meta.url
      )
      if (url !== expected.href || seen.has(name) || result.format !== 'module')
        return refuse('unexpected terminal dependency')
      try {
        const source = adaptTerminal(name, Buffer.from(result.source).toString('utf8'), import.meta.url)
        seen.add(name)
        record({ type: 'guard-module', name })
        return { ...result, source }
      } catch {
        return refuse('terminal dependency drift')
      }
    }
  })
  record({ type: 'guard-start' })
}

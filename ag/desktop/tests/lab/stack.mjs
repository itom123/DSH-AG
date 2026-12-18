import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { join, dirname, basename } from 'node:path'
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm, mkdir, writeFile, realpath } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { listenLocal } from '../../src/main/loopback.ts'
// Not offline.mjs: scripts/review.mjs bundles this file into the review host.
import { assertOfflineService } from './service-egress.mjs'

export async function withStack(root, run, options = {}) {
  const mac = process.platform === 'darwin'
  if (mac && (!options.releaseGroups || !options.withoutModel)) throw Error('Only isolated releases on macOS')
  if (
    options.images &&
    (!options.scripted ||
      options.effortCase ||
      mac ||
      options.predecessor ||
      options.nativeCatalog ||
      options.devices)
  )
    throw Error('Image tests use only the isolated local peer')
  if (options.effortCase && (!options.scripted || !['normal', 'policy'].includes(options.effortCase)))
    throw Error('Only isolated protocol peers may probe effort')
  if (
    options.predecessor &&
    (mac || !options.scripted || !/^ag-previous-[a-z0-9_]{8}$/.test(options.predecessor))
  )
    throw Error('Invalid predecessor fixture')
  const executable = mac ? '' : '.exe'
  const base = await realpath(tmpdir())
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) =>
      /^(systemroot|windir|path|temp|tmp|comspec|pathext|lang|USERPROFILE|APPDATA|LOCALAPPDATA|programfiles|programdata|systemdrive)$/i.test(
        k
      )
    )
  )
  const temp = await mkdtemp(join(base, 'AG-Review-'))
  if (mac) Object.assign(env, { HOME: temp, CFFIXED_USER_HOME: temp, TMPDIR: temp + '/', LC_ALL: 'C' })
  const pg = join(root, 'pg', 'package', 'native', 'bin')
  const children = []
  const secret = () => randomBytes(32).toString('hex')
  const admin = secret(),
    pass = secret(),
    password = secret(),
    redis = secret(),
    privateKey = secret(),
    signing = secret()
  const adminMail = 'operator@example.test'
  const userMail = options.workflow ? 'workflow@example.test' : 'reviewer@example.test'
  const ports = new Set()
  const freePort = async () => {
    const s = createServer()
    let port
    do {
      port = await listenLocal(s)
      await new Promise(resolve => s.close(resolve))
    } while (ports.has(port))
    ports.add(port)
    return port
  }
  const port = await freePort(),
    dbPort = await freePort(),
    redisPort = await freePort(),
    modelPort = await freePort()
  const secondPort = options.workflow ? await freePort() : undefined
  const site = 'http://127.0.0.1:' + port
  const alias = 'Qwen3-1.7B'
  const secrets = [admin, pass, password, redis, privateKey, signing]
  const safe = x =>
    secrets
      .reduce((s, t) => s.replaceAll(t, '[private]'), String(x))
      .replace(/([a-zA-Z0-9_-]{31,})/g, '[opaque]')
      .replace(/(password|secret|token|authorization|cookie|api[_ -]?key|bearer)[^,\n}]*/gi, '[redacted]')
      .replaceAll(temp, '[temp]')
      .slice(-480)
  function launch(bin, args, extra = {}, input) {
    const child = spawn(bin, args, {
      cwd: temp,
      env: { ...env, ...extra },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    })
    children.push(child)
    child.log = ''
    for (const s of [child.stdout, child.stderr])
      s.on('data', b => {
        child.log = (child.log + b.toString()).slice(-3500)
      })
    child.stdin.on('error', () => {})
    child.stdin.end(input)
    child.on('error', e => {
      child.log = safe(e.message)
    })
    return child
  }
  async function wait(c, timeout, check, desc) {
    const until = Date.now() + timeout
    do {
      if (c.exitCode !== null) break
      try {
        if (await check()) return
      } catch {}
      await delay(300)
    } while (Date.now() < until)
    throw Error(desc + ' failed ' + c.exitCode)
  }
  async function call(path, body, token, method = body ? 'POST' : 'GET') {
    const r = await fetch(site + '/api/v1' + path, {
      method,
      redirect: 'error',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000)
    })
    const data = await r.json()
    if (!r.ok)
      throw Error(
        path.split('?')[0] + ' ' + r.status + ' ' + safe(data.reason || '') + ' ' + safe(data.message || '')
      )
    return data.data ?? data
  }
  let backend, db, peers
  if (
    options.scripted &&
    !(options.workflow && options.withoutModel && options.releaseGroups && !options.nativeCatalog)
  )
    throw Error('Isolated dual-protocol stack required')
  try {
    await writeFile(join(temp, 'pw'), pass + '\n', { flag: 'wx', mode: 0o600 })
    const init = launch(
      join(pg, 'initdb' + executable),
      [
        '-D',
        'db',
        '--no-sync',
        '--locale=C',
        '-E',
        'UTF8',
        '-U',
        'postgres',
        '-A',
        'scram-sha-256',
        '--pwfile=pw'
      ],
      {},
      pass + '\n'
    )
    const [status] = await once(init, 'exit')
    await rm(join(temp, 'pw'))
    if (status !== 0) throw Error('Private database setup failed')
    db = launch(join(pg, 'postgres' + executable), [
      '-D',
      'db',
      '-h',
      '127.0.0.1',
      '-p',
      String(dbPort),
      '-c',
      'shared_buffers=64MB',
      '-c',
      'max_connections=60',
      ...(mac ? ['-c', 'unix_socket_directories='] : [])
    ])
    await wait(db, 22000, () => db.log.includes('ready to accept connections'), 'PG')
    console.log('Temporary PostgreSQL ready')
    const cache = launch(join(root, 'redis' + executable), [], {
      REDIS_PASSWORD: redis,
      REDIS_PORT: String(redisPort)
    })
    const dataDir = join(temp, 'data')
    await mkdir(dataDir)
    const vars = {
      AUTO_SETUP: 'true',
      DATA_DIR: dataDir,
      SERVER_HOST: '127.0.0.1',
      SERVER_PORT: String(port),
      SERVER_MODE: 'release',
      ADMIN_EMAIL: adminMail,
      ADMIN_PASSWORD: admin,
      JWT_SECRET: signing,
      TZ: 'Europe/London',
      REDIS_HOST: '127.0.0.1',
      REDIS_PORT: String(redisPort),
      REDIS_PASSWORD: redis,
      DATABASE_HOST: '127.0.0.1',
      DATABASE_PORT: String(dbPort),
      DATABASE_USER: 'postgres',
      DATABASE_PASSWORD: pass,
      DATABASE_DBNAME: 'review',
      PRICING_DATA_DIR: join(temp, 'pricing'),
      GOMAXPROCS: '3',
      NO_PROXY: 'localhost,127.0.0.1',
      LOG_LEVEL: 'warn',
      TELEMETRY_ENABLED: 'false',
      SECURITY_PROXY_FALLBACK_ALLOW_DIRECT_ON_ERROR: 'false',
      HTTP_PROXY: 'http://127.0.0.1:1',
      HTTPS_PROXY: 'http://127.0.0.1:1',
      // The update and pricing clients have independent network settings.
      UPDATE_PROXY_URL: 'http://127.0.0.1:1',
      PRICING_REMOTE_URL: 'http://127.0.0.1:1/model_prices.json',
      PRICING_HASH_URL: 'http://127.0.0.1:1/model_prices.sha256'
    }
    assertOfflineService(vars)
    await delay(300)
    if (cache.exitCode !== null) throw Error('cache closed')
    const server = options.images
      ? 'image-service08/ag-server.exe'
      : options.releaseGroups
        ? 'co06/ag-server' + executable
        : options.devices
          ? 'ag-devices-05.exe'
          : 'ag-web.exe'
    const startLocal = async bin => {
      backend = launch(bin, [], vars)
      await wait(backend, 90000, async () => (await fetch(site + '/health')).ok, 'AG')
    }
    const current = join(root, server)
    const old = options.predecessor ? join(root, options.predecessor, 'previous.exe') : null
    if (old && (await realpath(old)) !== old) throw Error('Predecessor path changed')
    await startLocal(old ?? current)
    let swapped = false
    async function upgradeSite() {
      if (!old || swapped || backend.spawnfile !== old || backend.exitCode !== null)
        throw Error('Unexpected local service')
      swapped = true
      const closed = once(backend, 'close')
      if (!backend.kill()) throw Error('Could not close disposable service')
      await Promise.race([
        closed,
        delay(8000, undefined, { ref: false }).then(() => {
          throw Error('Disposable service timeout')
        })
      ])
      await startLocal(current)
    }
    console.log('Local AG web and gateway ready', (await call('/desktop/capabilities')).version)
    const seed = launch(
      join(
        root,
        options.images
          ? 'image-service08/seed-pictures.exe'
          : options.effortCase
            ? 'co06/seed-efforts' + executable
            : options.scripted || mac
              ? 'co06/seed-routes' + executable
              : 'seed.exe'
      ),
      [],
      {
        ...(options.scripted ? { LAB_SCRIPTED: '1' } : {}),
        ...(options.images ? { LAB_IMAGES: '1' } : {}),
        ...(options.effortCase
          ? { LAB_EFFORT_CASE: options.effortCase, LAB_EFFORT_MODELS: JSON.stringify(options.effortModels) }
          : {}),
        LAB_PORT: String(dbPort),
        ...(options.nativeCatalog && options.withoutModel ? { LAB_NATIVE_CATALOG: '1' } : {}),
        LAB_MODEL: String(modelPort),
        ...(secondPort ? { LAB_SECOND_MODEL: String(secondPort) } : {}),
        LAB_PG: pass,
        LAB_LOGIN: password,
        LAB_UPSTREAM: privateKey
      }
    )
    const [rc] = await once(seed, 'close')
    if (rc !== 0) throw Error('Test data preparation failed')
    const [uid, gid, aid] = seed.log.trim().split(' ').map(Number)
    const user = { id: uid },
      group = { id: gid },
      account = { id: aid }
    if (!uid || !gid || !aid) throw Error('fixture error')
    async function serve(modelPort, alias, weights) {
      const model = launch(
        join(root, 'llama', 'llama-server.exe'),
        [
          '-m',
          join(root, weights),
          '-a',
          alias,
          '--host',
          '127.0.0.1',
          '--port',
          String(modelPort),
          '-c',
          '8192',
          '-t',
          '4',
          '-tb',
          '4',
          '-np',
          '1',
          '--jinja',
          '--reasoning-budget',
          '0',
          '--no-webui',
          '--no-warmup',
          '--no-context-shift',
          '--temp',
          '0',
          '--seed',
          '17'
        ],
        { LLAMA_API_KEY: privateKey }
      )
      await wait(
        model,
        80000,
        async () =>
          (
            await fetch('http://127.0.0.1:' + modelPort + '/health', {
              headers: { Authorization: 'Bearer ' + privateKey }
            })
          ).ok,
        'LLM'
      )
      console.log('Model ready', alias)
    }
    if (options.scripted) {
      const { launchPeers } = await import('./protocol-peers.mjs')
      peers = await launchPeers({
        modelPort,
        secondPort,
        privateKey,
        efforts: options.effortModels,
        images: options.images,
        historyCheck: options.historyCheck === true
      })
    }
    if (!options.withoutModel) {
      await serve(modelPort, alias, 'qwen.gguf')
      if (secondPort) await serve(secondPort, 'Qwen3-0.6B', 'qwen-small.gguf')
    }
    console.log('Isolated fixture ready', Boolean(account.id))
    const userToken = (await call('/auth/login', { email: userMail, password })).access_token
    secrets.push(userToken)
    const groups = await call('/groups/available', undefined, userToken)
    console.log(
      'Normal AG login',
      groups.length,
      options.workflow ? groups[0]?.platform === 'composite' : groups.some(g => g.id === group.id)
    )
    if (options.workflow) {
      user.id = (await call('/auth/me', undefined, userToken)).id
      if (
        groups.length !== 3 ||
        groups[0]?.platform !== 'composite' ||
        new Set(groups.map(g => g.platform)).size !== 3
      )
        throw Error('Unexpected workflow groups')
    } else if (groups.length !== 1 || groups[0].id !== group.id) throw Error('Unscoped test user')
    await run({
      ...(old ? { upgradeSite } : {}),
      site,
      peers,
      groups,
      group,
      user,
      account,
      userMail,
      password,
      userToken,
      ...(options.devices
        ? {
            adminMail,
            adminPass: admin,
            adminToken: (await call('/auth/login', { email: adminMail, password: admin })).access_token
          }
        : {}),
      call,
      alias,
      temp,
      root,
      safe,
      secrets
    })
  } finally {
    await peers?.close()
    for (const c of children.reverse()) {
      if (c.exitCode === null && !c.signalCode) {
        if (c === db) {
          const ctl = spawn(
            join(pg, 'pg_ctl' + executable),
            ['stop', '-D', 'db', '-m', 'fast', '-t', '8', '-w'],
            {
              cwd: temp,
              env,
              stdio: 'ignore',
              windowsHide: true
            }
          )
          await once(ctl, 'exit')
        }
        if (c.exitCode === null && !c.signalCode) {
          c.kill()
          await Promise.race([once(c, 'exit'), delay(3000)])
        }
      }
    }
    const verified = await realpath(temp)
    if (
      verified !== temp ||
      dirname(verified) !== base ||
      !/^AG-Review-[a-zA-Z0-9]+$/.test(basename(verified))
    )
      throw Error('invalid scratch path')
    await rm(verified, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 })
  }
}

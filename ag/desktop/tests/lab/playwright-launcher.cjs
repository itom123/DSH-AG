// Playwright 1.66.0 only. Reachable only through the private lab import.
// The disk copy and the product's process primitives are never modified.
'use strict'
const { AsyncLocalStorage } = require('node:async_hooks')
const { createHash } = require('node:crypto')
const { win32: path } = require('node:path')
const { isDeepStrictEqual } = require('node:util')
const { ownPipes, stopDirectChild, protocol } = require('./playwright-owner.cjs')
const { assertParent, launchOptions } = require('./playwright-policy.cjs')

const scope = new AsyncLocalStorage()
function admit(kind) {
  assertParent(process.env)
  const ticket = scope.getStore()
  if (!ticket?.active || ticket.kind !== kind || ticket.owner)
    throw Error('Refused unowned Playwright dispatch')
  return ticket
}

// The pinned in-process driver must preserve the caller's async context.
// A missing scope, a retry or a launch after timeout cannot spend the ticket.
async function launch(kind, raw, supplied) {
  assertParent(process.env)
  let screen
  const options = launchOptions(kind, supplied, check => {
    screen = check
  })
  const ticket = { kind, active: true, options, screen }
  let app
  try {
    app = await scope.run(ticket, () => raw.launch(options))
    if (!ticket.owner || (kind === 'electron' && app.process() !== ticket.child))
      throw Error('Playwright did not return the owned launch')
    if (ticket.owner.failure) throw ticket.owner.failure
    if (screen) {
      // Playwright deletes the server dispatcher at exit. Its client's
      // process() then loses the handle, before stdio necessarily closes.
      // Keep only the verified creation, never a later dispatcher lookup.
      const child = ticket.child
      Object.defineProperty(app, 'process', { value: () => child, writable: false, configurable: false })
    }
  } catch (error) {
    void ticket.owner?.force()
    throw error
  } finally {
    ticket.active = false
  }
  const close = app.close.bind(app)
  let closing
  app.close = (...args) =>
    (closing ??= ticket.owner
      .join(() => close(...args), 32000)
      .then(async () => {
        const result = await ticket.owner.done
        if (result.code !== 0 || result.signal !== null) throw Error('Unexpected Playwright application exit')
      }))
  return app
}

function preparedArgs(ticket, { args, tempDirectories }) {
  if (!Array.isArray(args) || !args.every(arg => typeof arg === 'string')) return false
  const expected = ticket.options
  if (ticket.kind === 'electron') {
    const all = ['--inspect=0', '--remote-debugging-port=0', ...expected.args]
    return args.length === all.length && args.every((arg, i) => arg === all[i])
  }
  const profile = tempDirectories?.[1]
  if (
    typeof profile !== 'string' ||
    path.dirname(profile) !== expected.env.TEMP ||
    !/^playwright_chromiumdev_profile-[\w-]+$/.test(path.basename(profile))
  )
    return false
  const suffix = [
    ...expected.args,
    '--user-data-dir=' + profile,
    '--remote-debugging-pipe',
    '--no-startup-window'
  ]
  const defaults = args.slice(0, -suffix.length)
  return (
    defaults.includes('--headless') &&
    defaults.includes('--disable-extensions') &&
    !defaults.some(arg =>
      /^--(?:user-data-dir|remote-debugging|proxy-|no-proxy|host-resolver|load-extension|enable-extensions)/i.test(
        arg
      )
    ) &&
    suffix.every((arg, i) => args[defaults.length + i] === arg)
  )
}

// Called at the actual spawn seam, after Playwright prepared its private
// profile. Never forward caller-supplied spawn flags or command strings.
function launchProcess(options, spawn, hooks) {
  const ticket = admit(options.shell === false ? 'electron' : 'browser')
  if (ticket.screen) ticket.active = false
  const expected = ticket.options
  if (
    options.command !== expected.executablePath ||
    !isDeepStrictEqual(options.env, expected.env) ||
    options.stdio !== 'pipe' ||
    options.shell ||
    options.cwd ||
    !preparedArgs(ticket, options)
  )
    throw Error('Unexpected launch parameters in lab')
  ticket.screen?.(expected)
  const child = spawn(options.command, options.args, {
    env: expected.env,
    windowsHide: true,
    shell: false,
    detached: false,
    stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe']
  })
  ticket.child = child
  const owner = (ticket.owner = ownPipes(child, {
    cooperativeOnly: Boolean(ticket.screen),
    failed(error) {
      // Some upstream launch and shutdown handlers suppress rejections.
      process.exitCode = 1
      console.error(error.message)
    },
    exited(code, signal) {
      options.onExit(code, signal)
      if (ticket.kind === 'browser' && (code !== 0 || signal !== null)) throw Error('Unexpected browser exit')
    },
    retire() {
      hooks.remove(gracefullyClose, force)
    }
  }))
  function gracefullyClose() {
    return owner.close(options.attemptToGracefullyClose)
  }
  function force() {
    return owner.force()
  }
  // No synchronous cleanup from process exit or unconfirmed destruction.
  // Retain private temp directories for inspection by the lab owner.
  if (!child.pid)
    return owner.done.then(() => {
      throw Error('Missing launch receipt')
    })
  hooks.add(gracefullyClose, force)
  return { launchedProcess: child, gracefullyClose, kill: force }
}

function endpoint(url, browser) {
  assertParent(process.env)
  const match =
    typeof url === 'string' &&
    /^ws:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/(devtools\/browser\/)?[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.exec(
      url
    )
  if (!match || Number(match[1]) > 65535 || !!match[2] !== browser)
    throw Error('Refused unexpected debugger endpoint')
  return url
}

// The length-prefixed utility transport has the same data listener. Bind
// both guards to the NUL-delimited class used by the owned browser pipes.
function guardBrowserPipe(source, lab) {
  function unique(text, seam) {
    const at = text.indexOf(seam)
    if (at < 0 || at !== text.lastIndexOf(seam)) throw Error('Missing or repeated Playwright pipe seam')
    return at
  }
  unique(source, 'transport = new PipeTransport2(stdio[3], stdio[4]);')
  const start = unique(source, '    PipeTransport2 = class {')
  const end = source.indexOf('\n    };', start)
  const pipe = source.slice(start, end)
  const read = 'pipeRead.on("data", (buffer) => this._dispatch(buffer));'
  const write = 'this._pipeWrite.write(JSON.stringify(message));\n        this._pipeWrite.write("\\0");'
  if (
    end < 0 ||
    !source.startsWith('\n    };\n  }\n});\n\n// packages/', end) ||
    pipe.includes('\n// packages/') ||
    unique(pipe, read) >= unique(pipe, write)
  )
    throw Error('Unexpected Playwright pipe scope')
  const accept =
    'pipeRead.on("data", (buffer) => { if (' +
    lab +
    '.protocol(pipeRead).accept(buffer)) this._dispatch(buffer); });'
  const guarded = pipe
    .replace(read, () => accept)
    .replace(write, () => lab + '.protocol(this._pipeWrite).send(message);')
  return source.slice(0, start) + guarded + source.slice(end)
}

function adaptLauncher(source) {
  const hash = createHash('sha256').update(source).digest('hex')
  if (hash !== '5fff298dfc612b706b890b3a560dea8d6eddf01007fe61f5ff4b90d0ca13b145')
    throw Error('Review the new Playwright launcher before running the desktop lab')
  function replace(pattern, replacement) {
    const next = source.replace(pattern, () => replacement)
    if (next === source) throw Error('Missing Playwright launch guard')
    source = next
  }
  // Replace the entire launcher, including its tree operations, unbounded
  // cleanup, readline buffers and spawnAsync (unused in the offline lab).
  const lab = 'require(' + JSON.stringify(__filename) + ')'
  replace(
    /async function launchProcess\(options\) \{.*?(?=function envArrayToObject\(env\))/s,
    `async function launchProcess(options) {
      return ${lab}.launchProcess(options, childProcess.spawn, {
        add(close, force) {
          gracefullyCloseSet.add(close);
          killSet.add(force);
          addProcessHandlerIfNeeded("exit");
          for (const name of ["SIGINT", "SIGTERM", "SIGHUP"])
            if (options["handle" + name]) addProcessHandlerIfNeeded(name);
        },
        remove(close, force) {
          gracefullyCloseSet.delete(close);
          killSet.delete(force);
          removeProcessHandlersIfNeeded();
        }
      });
    }
    async function spawnAsync() { throw Error("Playwright helper refused in desktop lab"); }
    `
  )
  source = guardBrowserPipe(source, lab)
  replace('  killProcessTree: () => killProcessTree,', '')
  replace(
    /let shell = false;\s*if \(process\.platform === "win32"\) \{\s*shell = true;.*?electronArguments = \[\];\s*\}/s,
    'const shell = false;'
  )
  replace(
    'let electronArguments = ["--inspect=0", "--remote-debugging-port=0", ...options.args || []];',
    lab +
      '.admit("electron"); let electronArguments = ["--inspect=0", "--remote-debugging-port=0", ...options.args || []];'
  )
  replace(
    'const seleniumHubUrl = options.__testHookSeleniumRemoteURL || process.env.SELENIUM_REMOTE_URL;',
    lab +
      '.admit("browser"); const seleniumHubUrl = options.__testHookSeleniumRemoteURL || process.env.SELENIUM_REMOTE_URL;'
  )
  replace(
    'return this.launchWithSeleniumHub(progress2, seleniumHubUrl, options);',
    'throw Error("Remote browser refused in desktop lab");'
  )
  replace(
    /async function closeOrKill\(timeout\) \{.*?(?=\n        browserProcess = \{)/s,
    'async function closeOrKill() { await gracefullyClose(); }'
  )
  for (const method of [
    'launchPersistentContext(userDataDir, options = {})',
    'connect(optionsOrEndpoint, options)',
    'connectOverCDP(overloaded, options)',
    'launchServer(options = {})'
  ]) {
    const signature = 'async ' + method + ' {'
    replace(
      method.startsWith('launchServer') ? /async launchServer\(options = \{\}\) \{/g : signature,
      signature + ' throw Error("External browser or profile refused in desktop lab");'
    )
  }
  replace(
    'const attachURL = parseAttachURL(endpointURL);',
    'const attachURL = undefined; throw Error("Profile attach refused in desktop lab");'
  )
  for (const name of ['nodeMatch', 'chromeMatch']) {
    const call = 'WebSocketTransport.connect(progress2, ' + name + '[1])'
    replace(
      call,
      'WebSocketTransport.connect(progress2, ' +
        lab +
        '.endpoint(' +
        name +
        '[1], ' +
        (name === 'chromeMatch') +
        '), { followRedirects: false })'
    )
  }
  if (source.includes('killProcessTree')) throw Error('Unreviewed Playwright tree operation')
  return source
}

module.exports = { adaptLauncher, admit, endpoint, launch, launchProcess, stopDirectChild, protocol }

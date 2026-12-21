// Adapt only the known 0.3.0-rc.1 seams, in memory, in the lab Host.
import { createHash } from 'node:crypto'

const pins = {
  'subprocess-local': '5e83901c19250240382c1d5e4ecdda490695d63c0592fdc5ed390cc383c37f0a',
  'api-terminal-controller': '012179b339e342287a7238251f39860141731674959c0c6ea0c4eb972f3ceb69',
  'host-open-in-app': '36a5fe81487c3e0bed0c8c33ed997095198460391e7b9ccaa9dfbf2702758d9f',
  'workspace-changes': 'b19b34507691e8e6eeed11a322783d4e2f52a8c969cc046e2d7f2cacfdebae5b'
}

export const terminalModules = Object.freeze(Object.keys(pins))

export function inertInspector(refuse) {
  const empty = Object.freeze({ complete: false, tree: () => [], session: () => [], alive: () => false })
  const forbidden = () => refuse('process inspection or signalling')
  return Object.freeze({
    snapshot: () => empty,
    foregroundPgid: () => undefined,
    isStdinWaiting: () => false,
    signalProcess: forbidden,
    signalGroup: forbidden,
    isAlive: forbidden
  })
}

export function adaptTerminal(name, source, guardURL) {
  if (!Object.hasOwn(pins, name) || createHash('sha256').update(source).digest('hex') !== pins[name])
    throw Error('Unreviewed terminal dependency')
  function replace(match, replacement) {
    const parts = source.split(match)
    if (parts.length !== 2) throw Error('Missing or repeated terminal guard seam')
    source = parts.join(replacement)
  }
  if (name === 'subprocess-local') {
    replace(/const requireNodePty = .*?\n\}/s, 'function loadNodePty() { return lab.pty; }')
    replace('spawn(spec) {', 'spawn(spec) { return lab.refuse("ordinary subprocess");')
    replace(
      'async resolveExecutable(command, env, signal) {',
      'async resolveExecutable(command, env, signal) { lab.checkResolver(command, env);'
    )
    replace(
      /const inspector = this\.terminalInspector \?\? createProcessInspector\(\);\s*const containmentMode = this\.selectContainmentMode\("terminal"\);\s*const env = targetEnvironment\(spec\);/,
      'const inspector = lab.inspector; const containmentMode = "fallback"; const env = lab.environment(spec);'
    )
  } else if (name === 'api-terminal-controller') {
    replace(
      'async userLaunch(agent, request, signal) {',
      'async userLaunch(agent, request, signal) { const ticket = lab.begin(agent, request);'
    )
    replace(
      'await resolveShell(subprocess, this.config.shell, signal)',
      'await lab.resolve(ticket, subprocess, this.config.shell, signal, resolveShell)'
    )
  } else if (name === 'workspace-changes') {
    // Only the plugin's cached, first-turn discovery. Never allow Git in the
    // provider. Keep eligibility, file-tool tracking and the null result path.
    const lookup = 'executable = await ctx.subprocess.resolveExecutable("git", void 0, signal);'
    const resolver = /async function resolveGit\(ctx, signal\) \{.*?\n\}/s
    if (source.split(lookup).length !== 2 || !resolver.exec(source)?.[0].includes(lookup))
      throw Error('Missing or repeated terminal guard seam')
    replace(
      resolver,
      'async function resolveGit(ctx, signal) { return lab.workspaceGitUnavailable(signal); }'
    )
  } else {
    // No registry dump, app searches, icon lookup or external launch.
    replace(
      /async function resolveOpenInAppApps\(.*?\n\}/s,
      'async function resolveOpenInAppApps() { return new Map(); }'
    )
    replace(
      'async function resolveLaunch(app, probeTimeoutMs, internals = {}) {',
      'async function resolveLaunch(app, probeTimeoutMs, internals = {}) { return lab.refuse("app lookup");'
    )
    replace(
      'async function launchResolved(resolved, path, watchMs, internals = {}) {',
      'async function launchResolved(resolved, path, watchMs, internals = {}) { return lab.refuse("app launch");'
    )
  }
  return 'import { boundary as lab } from ' + JSON.stringify(guardURL) + ';\n' + source
}

// Preparation only, under a separately approved operator. No main, environment
// switch, app runner, witness issuer, re-use, repair or cleanup. The operator
// owns each fixed system-tool invocation and observes exit AND drained pipes.
import { lstatSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import { checkMacBackground } from '../../scripts/screen-preflight.mjs'
import { checkCaptureImage, checkCapturePlist } from './mac-capture-image.mjs'
import {
  backgroundConfig,
  inspectCopy,
  privateDirectory,
  privatePaths,
  requireHeld
} from './mac-prepared-checks.mjs'
import { checkTools, disk, liveInputs } from './mac-prepared-live.mjs'

let attempted = false
export async function prepareMacCopy(input, operator) {
  try {
    requireHeld(
      !attempted && process.platform === 'darwin' && process.arch === 'arm64' && process.execArgv.length === 0
    )
    attempted = true
    const pins = Object.freeze({ ...input.pins })
    const tools = Object.freeze({ ...input.tools })
    requireHeld(
      typeof operator.runOwnedTool === 'function' && operator.confirm('prepare', pins, tools) === true
    )
    const { base, uid, p, originals } = liveInputs({ pins, tools, manifest: input.manifest }, true)
    const temp = mkdtempSync(join(base, 'ag-capture-'))
    const paths = privatePaths(base, temp)
    const { home, app, plist, shell, helpers } = paths
    const rootID = privateDirectory(disk, temp, uid)
    mkdirSync(home, { mode: 0o700 })
    const homeID = privateDirectory(disk, home, uid)
    function held() {
      requireHeld(
        same(rootID, privateDirectory(disk, temp, uid)) &&
          same(homeID, privateDirectory(disk, home, uid)) &&
          operator.confirm('prepare', pins, tools, temp) === true
      )
    }
    const env = Object.freeze({
      HOME: home,
      CFFIXED_USER_HOME: home,
      TMPDIR: temp + '/',
      PATH: '/usr/bin:/bin'
    })
    async function run(tool, args) {
      held()
      checkTools(tools)
      const result = await operator.runOwnedTool(
        Object.freeze({
          file: '/usr/bin/' + tool,
          args: Object.freeze(args),
          env,
          cwd: temp,
          shell: false,
          stdio: Object.freeze(['ignore', 'pipe', 'ignore']),
          deadlineMs: 120000,
          maxBytes: 1048576
        })
      )
      held()
      requireHeld(
        !result.error &&
          !result.timedOut &&
          result.code === 0 &&
          result.signal === null &&
          result.drained === true &&
          Buffer.isBuffer(result.stdout) &&
          result.stdout.length <= 1048576
      )
      return result.stdout
    }
    const readInfo = async () => {
      const bytes = await run('plutil', ['-convert', 'json', '-o', '-', plist])
      return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    }
    const inspect = () => {
      inspectCopy(disk, paths, uid)
      const [bundle, nested] = disk.trees(app, helpers)
      requireHeld(nested.tree === pins.helperTreeSHA)
      return bundle.tree
    }
    requireHeld(!lstatSync(app, { throwIfNoEntry: false }))
    await run('ditto', [p.electron, app])
    requireHeld(inspect() === pins.electronTreeSHA)
    const config = backgroundConfig(await readInfo())
    const staged = join(temp, 'background.json')
    writeFileSync(staged, JSON.stringify(config), { flag: 'wx', mode: 0o600 })
    const stat = disk.stat(staged)
    requireHeld(
      stat.isFile() &&
        stat.nlink === 1n &&
        stat.uid === uid &&
        (stat.mode & 0o7777n) === 0o600n &&
        disk.read(staged).equals(Buffer.from(JSON.stringify(config)))
    )
    requireHeld(inspect() === pins.electronTreeSHA)
    await run('plutil', ['-convert', 'xml1', '-o', plist, staged])
    inspect()
    checkCapturePlist(disk.read(plist))
    await run('codesign', ['--force', '--sign', '-', '--timestamp=none', app])
    const signed = inspect()
    await run('codesign', ['--verify', '--strict', app])
    const info = await readInfo()
    checkMacBackground(info)
    requireHeld(same(info, config) && inspect() === signed)
    checkCaptureImage(disk.read(shell), disk.read(plist))
    originals()
    held()
    // Private location for the independent reader only. No pins or launch.
    return temp
  } catch {
    throw Error('HOLD: retain failed Mac preparation for independent review')
  }
}

// Customer origin only. No import of the copy recipe or side-effecting
// fallback. The independently reviewed reader must bind one unused attempt
// and maintain continuous custody through every launch inside every group.
import { isDeepStrictEqual as same } from 'node:util'
import { root, sha } from '../../scripts/origin-inputs.mjs'
import {
  checkCustomerChild,
  compareRetained,
  customerPlan,
  groupChecks,
  privatePaths,
  requireHeld
} from './mac-prepared-checks.mjs'
import { checkTools, disk, liveInputs } from './mac-prepared-live.mjs'

let opened = false
export function openPreparedCustomer(screens, custody) {
  try {
    requireHeld(!opened)
    opened = true
    requireHeld(
      process.platform === 'darwin' &&
        process.arch === 'arm64' &&
        process.execArgv.length === 0 &&
        process.cwd() === root &&
        process.argv[1] === root + '/scripts/test-mac.mjs' &&
        screens?.full === true
    )
    requireHeld(typeof custody?.takeCustomer === 'function' && typeof custody.confirm === 'function')
    const input = custody.takeCustomer()
    const pins = Object.freeze({ ...input.pins })
    const plan = () => customerPlan(process, process.argv.slice(2), screens, pins)
    const rows = plan()
    requireHeld(
      Buffer.isBuffer(input.manifest) &&
        Buffer.isBuffer(input.witness) &&
        input.manifest.length <= 8 * 1048576 &&
        input.witness.length <= 8 * 1048576
    )
    const manifest = Buffer.from(input.manifest)
    const witness = Buffer.from(input.witness)
    const instance = structuredClone(input.instance)
    const tools = Object.freeze({ ...input.tools })
    const trusted = { pins, manifest, witness, instance, tools }
    requireHeld(sha(witness) === pins.witnessSHA && same(JSON.parse(witness).tools, tools))
    const confirm = (phase, index) =>
      requireHeld(custody.confirm(phase, pins, tools, instance.temp, index) === true)
    confirm('intake')
    const { base, uid, p, records, originals } = liveInputs(trusted, false)
    const paths = privatePaths(base, instance.temp)
    const headless = process.env.AG_HEADLESS_SHELL
    const buildEnv = process.env.AG_SCREEN_BUILD_SHA256
    const check = () => compareRetained(disk, paths, uid, trusted, records())
    check()
    const groups = groupChecks(rows, (phase, index, env) => {
      try {
        const stat = disk.stat(headless)
        requireHeld(
          same(plan(), rows) &&
            process.env.AG_SCREEN_BUILD_SHA256 === buildEnv &&
            process.env.AG_HEADLESS_SHELL === headless &&
            disk.real(headless) === headless &&
            stat.isFile() &&
            stat.mode & 0o111n
        )
        checkCustomerChild(env, paths, pins, p.runtime, process.execPath, headless, buildEnv)
        checkTools(tools)
        originals()
        check()
        screens.verifyShell(env)
        confirm(phase, index)
        return true
      } catch {
        throw Error('HOLD: lost Mac customer custody')
      }
    })
    return Object.freeze({ temp: paths.temp, ...groups })
  } catch {
    throw Error('HOLD: independent Mac customer custody required')
  }
}

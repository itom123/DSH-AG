// Fold the receipts of one evidence folder into SUMMARY.json, in the shape of
// acceptance/F9/browser-before/SUMMARY.json plus the identity of the runtime
// and a verdict. It reads receipts only: it launches nothing and never
// rewrites one.
//
//   node tests/lab/parity-summary.mjs <evidence folder>
//
// The folder is what parity-compare.mjs wrote with AG_PARITY_LAB set:
// baseline-comparison.json, actions-write|rate|admission.json and
// runtime-identity.json. Every receipt must name the same runtime.
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const pick = (value, keys) => Object.fromEntries(keys.map(k => [k, value?.[k] ?? null]))
const failuresOf = invariants => invariants.filter(r => !r.ok).map(r => r.side + ' ' + r.name)
const sameRuntime = (a, b) =>
  a?.engineVersion === b?.engineVersion &&
  a?.node?.sha256 === b?.node?.sha256 &&
  a?.browserSet?.aggregate === b?.browserSet?.aggregate

const detail = {
  baseline: receipt => ({
    tools: {
      stock: Object.keys(receipt.stock.prompts[0].schema).length,
      ag: Object.keys(receipt.ag.prompts[0].schema).length,
      missing: receipt.missing,
      added: receipt.added,
      changed: receipt.changed
    }
  }),
  write: receipt => {
    const side = view => ({
      decisions: view.asked?.map(x => x.call + ':' + x.decision) ?? null,
      results: Object.fromEntries(Object.entries(view.results).map(([id, r]) => [id, r?.class ?? null])),
      escalationEnum: view.escalationEnum
    })
    return { stock: side(receipt.stock.view), ag: side(receipt.ag.view) }
  },
  rate: receipt => {
    const side = view => ({
      statuses: view.statuses,
      gapMs: view.retryGapMs,
      first: view.ui.first,
      userActions: view.ui.userActions,
      automaticRetries: view.requests - 1 - view.ui.userActions.length,
      rawErrorAfterSuccess: view.ui.rawError?.afterAnswer ?? null
    })
    const policy = side => receipt.configured.modelRetries[side]
    return {
      stock: side(receipt.stock.view),
      ag: side(receipt.ag.view),
      configured: {
        stock: pick(policy('stock').resolved, ['mode', 'maxRetries', 'initialDelayMs', 'maxDelayMs']),
        ag: {
          ...pick(policy('ag').resolved, ['mode', 'maxRetries', 'initialDelayMs', 'maxDelayMs']),
          source: policy('ag').source,
          hintMs: policy('ag').hintMs,
          guardAdmitsHint: policy('ag').admitted
        }
      }
    }
  },
  admission: receipt => {
    const side = view => ({
      late: pick(view.ui.late, [
        'holdMs',
        'outcome',
        'abortedAtMs',
        'promptPosts',
        'promptRequestIds',
        'modelTurns',
        'historyCopies'
      ]),
      drop: pick(view.ui.drop, [
        'holdMs',
        'outcome',
        'abortedAtMs',
        'promptPosts',
        'promptRequestIds',
        'modelTurns',
        'historyCopies'
      ])
    })
    return { stock: side(receipt.stock.view), ag: side(receipt.ag.view) }
  }
}

// files: { <probe>: { receipt, sha256 } }. identity: the folder's runtime-identity.json.
export function summarize({ files, identity, runner, runnerDirty, scope }) {
  const proof = {}
  for (const [name, { receipt, sha256 }] of Object.entries(files)) {
    if (receipt.schema !== 2) throw Error(name + ' is not a schema 2 receipt')
    if (!sameRuntime(receipt.runtime?.identity, identity))
      throw Error(name + ' was produced with a different runtime than runtime-identity.json')
    const invariants = receipt.compare?.invariants ?? receipt.invariants
    if (!Array.isArray(invariants)) throw Error(name + ' has no invariants to summarise')
    const failures = failuresOf(invariants)
    if (receipt.verdict?.sidesFailed?.length)
      failures.push('side failed: ' + receipt.verdict.sidesFailed.join(', '))
    proof[name] = {
      runtime: receipt.runtime?.version ?? receipt.version,
      sourceSHA256: sha256,
      invariants: invariants.length,
      failures,
      ...(receipt.stock?.view !== null && receipt.ag?.view !== null ? detail[name](receipt) : {})
    }
  }
  const failed = Object.values(proof).flatMap(p => p.failures)
  return {
    runner,
    runnerDirty,
    scope,
    paid: false,
    runtime: {
      role: identity.role,
      fresh: identity.fresh?.ok ?? null,
      engineVersion: identity.engineVersion,
      builtFrom: identity.stage?.builtFrom ?? null,
      productChangesSinceBuild: identity.source?.productChangesSinceBuild ?? null,
      tree: identity.stage?.tree ?? null,
      browserSet: identity.browserSet,
      node: identity.node
    },
    verdict: failed.length ? 'fail' : 'pass',
    proof
  }
}

export function readEvidence(folder) {
  const names = {
    baseline: 'baseline-comparison.json',
    write: 'actions-write.json',
    rate: 'actions-rate.json',
    admission: 'actions-admission.json'
  }
  const files = {}
  for (const [name, file] of Object.entries(names)) {
    const path = join(folder, file)
    if (!existsSync(path)) continue
    const bytes = readFileSync(path)
    files[name] = { receipt: JSON.parse(bytes), sha256: createHash('sha256').update(bytes).digest('hex') }
  }
  if (!Object.keys(files).length) throw Error('No receipts in ' + folder)
  const identity = JSON.parse(readFileSync(join(folder, 'runtime-identity.json'), 'utf8'))
  return { files, identity }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const folder = process.argv[2] && resolve(process.argv[2])
  if (!folder) throw Error('Usage: node tests/lab/parity-summary.mjs <evidence folder>')
  if (existsSync(join(folder, 'SUMMARY.json'))) throw Error('SUMMARY.json already exists in ' + folder)
  const git = (...args) =>
    spawnSync('git', ['-C', import.meta.dirname, ...args], { encoding: 'utf8', windowsHide: true })
  const head = git('rev-parse', '--short', 'HEAD')
  const status = git('status', '--porcelain')
  const { files, identity } = readEvidence(folder)
  const summary = summarize({
    files,
    identity,
    runner: head.status === 0 ? head.stdout.trim() : null,
    runnerDirty: status.status === 0 ? status.stdout.trim() !== '' : null,
    scope:
      'Windows, loopback fixture, pinned real DSH clients and no desktop product bridge (headless browser). ' +
      (identity.role === 'after'
        ? 'Post-fix replay on a staged runtime built from this checkout.'
        : 'Runtime role: ' + identity.role + '.')
  })
  writeFileSync(join(folder, 'SUMMARY.json'), JSON.stringify(summary, null, 2) + '\n')
  console.log('SUMMARY.json', summary.verdict, Object.keys(summary.proof).join(' '))
  process.exitCode = summary.verdict === 'pass' ? 0 : 2
}

// Sidecar only. No CLI, no launch, no new --screen, no fallback to review.
// Ordinary origin-probe witnesses cannot issue this admission. The separate
// owner must bind its own guarded controls, replay the authenticated journal
// and transport for *this* run, and finish teardown before returning a receipt.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import path, { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual as same } from 'node:util'
import {
  artifacts,
  digest,
  fileHash,
  hashPattern,
  manifestAt,
  paths,
  pinned,
  repo,
  root,
  sources
} from '../../scripts/origin-inputs.mjs'
import { checkBuild, checkArtifacts } from '../../scripts/qa-origin.mjs'
import { customerEntry, customerMode, customerScratch, screenWitness } from '../../scripts/qa-customer.mjs'
import { checkMacPlist, platformSettings } from './screen-launch.mjs'
import hostnet from './customer-hostnet.cjs'
import policy from './playwright-policy.cjs'
import { composerMatrix, freeze } from './composer-matrix.mjs'
import { driveComposer } from './composer-dsh.mjs'

const clients = ['input-trigger', 'reference', 'skill', 'commands', 'conversation']
const mode = 'customer-composer/1'
const used = new WeakSet()
const uniqueProfiles = new Set()
const requireProof = ok => {
  if (!ok) throw Error('Unverified customer composer evidence')
}
const hash = value => typeof value === 'string' && hashPattern.test(value)

async function measure(pins) {
  const { platform, arch, locale, manifestFile, manifestSHA, buildSHA } = pins
  const { side } = composerMatrix(platform, arch, locale)
  requireProof(platform === process.platform && arch === process.arch && hash(buildSHA) && hash(manifestSHA))
  const manifest = manifestAt(manifestFile, manifestSHA)
  const { commit, tree, version } = manifest
  requireProof(commit === pins.commit && tree === pins.tree)
  const settings = platformSettings(platform, arch, process.env, root, join(root, customerScratch), path)
  requireProof(settings.shellSHA === pins.shellSHA && fileHash(settings.shell) === pins.shellSHA)
  if (side === 'mac') {
    requireProof(settings.plistSHA === pins.plistSHA && fileHash(settings.plist) === pins.plistSHA)
    checkMacPlist(readFileSync(settings.plist, 'utf8'))
  }
  const p = paths(side, version)
  requireProof(process.env.AG_SHIPPED === p.runtime)
  const build = pinned(join(p.customerEvidence, 'build.json'), buildSHA)
  checkBuild(build, manifest, manifestSHA, side)
  const { beginSHA, end, writes, exit, files, artifacts: a, ...begin } = build
  requireProof(same(pinned(join(p.customerEvidence, 'begin.json'), beginSHA), begin))
  requireProof(same(sources(repo, manifest), files))
  for (const name of ['customer-composer.mjs', 'composer-dsh.mjs', 'composer-matrix.mjs'])
    requireProof(hash(files['desktop/tests/lab/' + name]))
  // Reopens the ASAR, checks package.json, compares customer main with dist,
  // rejects review code, and hashes the whole app, runtime, Node and header.
  checkArtifacts(build, await artifacts(side, version))
  hostnet.checkHost(p.runtime)
  requireProof(fileHash(join(p.runtime, hostnet.workspaceFile)) === hostnet.WORKSPACE)
  const clientSHA = Object.fromEntries(
    clients.map(name => [
      name,
      fileHash(join(p.runtime, 'node_modules/@deepseek-ai/dsh-client-ui-' + name + '/lib/client.js'))
    ])
  )
  requireProof(same(clientSHA, pins.clientSHA))
  return freeze({
    platform,
    arch,
    locale,
    commit,
    tree,
    version,
    manifestSHA,
    buildSHA,
    built: Date.parse(end),
    asar: a.asar,
    main: a.customer,
    review: a.review,
    node: a.node,
    runtime: a.runtime.tree,
    shellSHA: pins.shellSHA,
    plistSHA: pins.plistSHA ?? null,
    clientSHA
  })
}

// Data validators carry no authority. Only the single-use, owner-bound path
// below can return a result eligible for pairing.
export function checkComposerEntry(origin, entry, issued, now) {
  const { platform, arch, locale, asar, main, node, review, shellSHA, plistSHA } = origin
  const mac = platform === 'darwin'
  requireProof(
    (mac ? arch === 'arm64' : platform === 'win32' && arch === 'x64') && ['en', 'zh'].includes(locale)
  )
  requireProof([origin.commit, origin.tree].every(s => typeof s === 'string' && /^[0-9a-f]{40}$/.test(s)))
  requireProof(
    [
      asar,
      main,
      node,
      review,
      origin.buildSHA,
      origin.manifestSHA,
      origin.runtime,
      shellSHA,
      issued.challenge,
      entry.profileSHA,
      entry.bootstrap,
      entry.viewSHA
    ].every(hash)
  )
  requireProof(mac ? hash(plistSHA) : plistSHA === null && shellSHA === policy.winShell)
  requireProof(main !== review && asar !== review && asar !== main)
  requireProof(
    same(Object.keys(origin.clientSHA).sort(), [...clients].sort()) &&
      Object.values(origin.clientSHA).every(hash)
  )
  requireProof(
    Number.isSafeInteger(origin.built) &&
      Number.isSafeInteger(issued.at) &&
      Number.isSafeInteger(entry.at) &&
      origin.built <= issued.at &&
      issued.at === entry.issuedAt &&
      issued.at <= entry.at &&
      entry.at <= now
  )
  requireProof(
    same(entry, {
      mode,
      customer: customerMode,
      entry: customerEntry,
      resource: (mac ? 'Contents/Resources/' : 'resources/') + customerEntry,
      origin,
      challenge: issued.challenge,
      issuedAt: issued.at,
      at: entry.at,
      profileSHA: entry.profileSHA,
      bootstrap: entry.bootstrap,
      viewSHA: entry.viewSHA,
      packaged: true,
      exactPage: true,
      identity: 'AG Desktop',
      inspector: false,
      isolated: true,
      contained: true,
      freshProfile: true,
      views: 1,
      protocol: 1,
      locale,
      platform,
      arch,
      entrySHA: asar,
      mainSHA: main,
      nodeSHA: node,
      synthetic: true,
      guarded: true,
      review: false
    })
  )
}

export function checkComposerExit(entry, observationSHA, finishAfter, proof, now) {
  const { launches, closed } = proof
  requireProof(
    hash(observationSHA) &&
      Number.isSafeInteger(closed) &&
      entry.at <= finishAfter &&
      finishAfter <= closed &&
      closed <= now
  )
  requireProof(
    same(proof, {
      entrySHA: digest(entry),
      challenge: entry.challenge,
      observationSHA,
      launches,
      closed,
      exit: 0,
      refused: 0,
      chat: 0,
      external: 0,
      fixtureClosed: true,
      cleaned: true
    })
  )
  // Prelogin, authenticated workspace, same disposable profile after the
  // explicit restart discriminator. No model transport on any of the three.
  requireProof(Array.isArray(launches) && launches.length === 3)
  const ids = new Set()
  let last = entry.issuedAt
  for (const [i, l] of launches.entries()) {
    requireProof(
      hash(l.journalSHA) &&
        hash(l.networkSHA) &&
        !ids.has(l.journalSHA) &&
        !ids.has(l.networkSHA) &&
        l.journalSHA !== l.networkSHA &&
        Number.isSafeInteger(l.at) &&
        Number.isSafeInteger(l.end) &&
        l.at >= last &&
        l.at < l.end &&
        l.end <= closed
    )
    ids.add(l.journalSHA)
    ids.add(l.networkSHA)
    requireProof(
      same(l, {
        at: l.at,
        end: l.end,
        journalSHA: l.journalSHA,
        networkSHA: l.networkSHA,
        attempt: i + 1,
        profileSHA: entry.profileSHA,
        entrySHA: entry.origin.asar,
        bootstrap: entry.bootstrap,
        mainSHA: entry.origin.main,
        nodeSHA: entry.origin.node,
        authenticated: true,
        acknowledged: true,
        quit: true,
        shutdown: { code: 0, signal: null, drained: true, hosts: i === 0 ? 0 : 1 }
      })
    )
    last = l.end
  }
  requireProof(
    launches[1].at <= entry.at &&
      entry.at < launches[1].end &&
      launches[2].at <= finishAfter &&
      last >= finishAfter
  )
}

export async function customerComposer() {
  // No public argument, environment flag, ad hoc tab or caller-supplied receipt
  // can select this path. The existing eleven standard witnesses lack this grant.
  const owner = screenWitness.getStore()
  const pins = owner?.pins
  requireProof(
    owner &&
      !used.has(owner) &&
      Object.isFrozen(owner) &&
      Object.isFrozen(pins) &&
      pins?.mode === mode &&
      pins.customer === true &&
      pins.full === true &&
      pins.name === undefined &&
      ['takeComposer', 'finishComposer', 'verifyComposer'].every(k => typeof owner[k] === 'function')
  )
  used.add(owner)
  const origin = await measure(pins)
  const plan = composerMatrix(origin.platform, origin.arch, origin.locale)
  const issued = freeze({ challenge: randomBytes(32).toString('hex'), at: Date.now() })
  const { entry, controls } = await owner.takeComposer(origin, issued)
  let result
  try {
    checkComposerEntry(origin, entry, issued, Date.now())
    freeze(entry)
    requireProof(!uniqueProfiles.has(entry.profileSHA) && screenWitness.getStore() === owner)
    uniqueProfiles.add(entry.profileSHA)
    // The owning fixture must have armed the exact plan and deny unlisted
    // traffic at the sink before we touch the editor. Accounting alone is
    // insufficient. A separate verification follows the final owned close.
    requireProof((await owner.verifyComposer(entry, { planSHA: digest(plan) }, null)) === true)
    result = await driveComposer(origin, controls)
  } catch (error) {
    // Only the owner may perform cooperative disposal. A failed trial never
    // supplies an observation digest or a receipt for publication.
    await owner.finishComposer(null)
    throw error
  }
  const finishAfter = Date.now()
  const observationSHA = digest([entry.challenge, entry.viewSHA, result])
  const proof = freeze(await owner.finishComposer(observationSHA))
  checkComposerExit(entry, observationSHA, finishAfter, proof, Date.now())
  requireProof(
    screenWitness.getStore() === owner && (await owner.verifyComposer(entry, result, proof)) === true
  )
  requireProof(same(await measure(pins), origin))
  return freeze({ mode, origin, entry, result, proof })
}

// Comparison only, including after transfer. This cannot promote synthetic
// observations to receipts or replace each host's independent owner seal.
export function checkComposerRoutes(origins) {
  assert.equal(origins.length, 4)
  const routes = new Set()
  const hosts = new Map()
  const first = origins[0]
  for (const o of origins) {
    requireProof(
      ((o.platform === 'win32' && o.arch === 'x64') || (o.platform === 'darwin' && o.arch === 'arm64')) &&
        ['en', 'zh'].includes(o.locale)
    )
    for (const key of ['commit', 'tree', 'manifestSHA', 'version', 'clientSHA'])
      requireProof(same(first[key], o[key]))
    if (hosts.has(o.platform)) requireProof(same({ ...hosts.get(o.platform), locale: o.locale }, o))
    hosts.set(o.platform, o)
    routes.add(o.platform + '/' + o.locale)
  }
  requireProof(
    routes.size === 4 && hosts.size === 2 && hosts.get('win32').buildSHA !== hosts.get('darwin').buildSHA
  )
  return { nativeCredit: false, commit: first.commit, routes: [...routes].sort() }
}

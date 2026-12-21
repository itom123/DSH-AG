// Compare two live Hosts using exactly the same workspace, model peer and
// actions. This intentionally tests the web composition, not OS packaging.
// Playwright is headless on both platforms. There is no live AG account.
//
//   node tests/lab/parity-compare.mjs                       tools, read, instructions, skill, follow-up
//   node tests/lab/parity-compare.mjs write|rate|admission  one action probe (parity-actions.mjs)
//
// The AG runtime is the packaged release output unless AG_PARITY_RUNTIME names
// an isolated staged one (tests/lab/parity-stage.mjs). AG_PARITY_LAB and
// AG_PARITY_OUT name new evidence folders. See parity-actions-kit.mjs.
//
// Exit code: 0 all requirements hold, 1 a side could not run, 2 a requirement
// failed (the receipt says which).
import { nativePage, root, sendNative } from './harness-page.mjs'
import { reply } from './studio-media.mjs'
import { openNative } from '../../src/main/native.ts'
import { Connection } from '../../src/main/client.ts'
import { session } from '../fixture.ts'
import { listenLocal } from '../../src/main/loopback.ts'
import {
  checked,
  hash,
  keepEvidence,
  lab,
  model,
  official,
  out,
  recordIdentity,
  runtimeBrief,
  scrubber,
  seed,
  settle,
  shipped,
  stock,
  version
} from './parity-actions-kit.mjs'
import { baselineInvariants, exitCodeOf, findingsOf, schemaCompare } from './parity-verdicts.mjs'
import { createServer } from 'node:http'
import { copyFile, mkdir, realpath, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const probe = process.argv[2]
if (probe) {
  const { runAction } = await import('./parity-actions.mjs')
  process.exitCode = await runAction(probe)
} else process.exitCode = await baseline()

async function exercise(kind) {
  const device = session(),
    prompts = [],
    errors = [],
    titles = []
  const local = createServer(async (req, res) => {
    const token = kind === 'stock' ? 'loopback-fixture' : device.access
    if (req.url !== '/v1/chat/completions' || req.headers.authorization !== 'Bearer ' + token) {
      errors.push('unexpected request')
      return res.writeHead(403).end()
    }
    try {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const body = JSON.parse(Buffer.concat(chunks).toString())
      assert.equal(body.model, model)
      const names = body.tools?.map(t => t.function.name).sort() ?? []
      if (!names.length) {
        titles.push(true)
        return reply(res, body, 'Flower counts')
      }
      const messages = JSON.stringify(body.messages)
      const last = body.messages.findLast(m => m.role === 'tool')
      const read = !!last && JSON.stringify(last.content).includes('orchid,17')
      const phase = messages.includes('ParcheckTwo') ? 'follow' : 'read'
      const schema = Object.fromEntries(
        body.tools.map(t => [t.function.name, hash(JSON.stringify(t.function.parameters))])
      )
      prompts.push({
        model: body.model,
        names,
        schema,
        phase,
        read,
        localInstructions: messages.includes('PAIRED_LOCAL_704'),
        skillListed: messages.includes('parity-proof'),
        skillInvoked: messages.includes('PAIRED_SKILL_704'),
        remembered: messages.includes('PARITY_OK_43')
      })
      if (phase === 'follow') return reply(res, body, 'PARITY_FOLLOW_43')
      if (last) return reply(res, body, read ? 'PARITY_OK_43' : 'PARITY_FAILED')
      return reply(res, body, '', { id: 'flower', name: 'read', args: { file_path: 'counts.csv' } })
    } catch (e) {
      errors.push(e.name)
      res.writeHead(400).end()
    }
  })
  const port = await listenLocal(local)
  const connection = new Connection('http://127.0.0.1:' + port, device, async () => {})
  const screenshots = {}
  try {
    await nativePage(
      connection,
      [{ id: model, images: false }],
      model,
      async ({ tab, input, errors: uiErrors, usage }) => {
        // Capture only settled states: nothing generating or sending, and
        // no visible text change for 600 ms. Animations are stopped.
        const snap = async name => {
          const path = kind + '-' + name + '.png'
          await settle(tab, { timeout: 10000 })
          screenshots[path] = hash(await tab.screenshot({ path: join(out, path), animations: 'disabled' }))
        }
        await snap('workspace')
        await sendNative(tab, input, '/parity-proof Read counts.csv and add both numbers.')
        await tab
          .getByText('PARITY_OK_43', { exact: true })
          .last()
          .waitFor({ timeout: 17000 })
          .catch(async e => {
            await snap('read-failed')
            console.log('Failed read', kind, uiErrors, errors, prompts.length, prompts[0]?.names.length)
            throw e
          })
        await snap('read')
        await sendNative(tab, input, 'ParcheckTwo. Continue using the previous counts.')
        await tab.getByText('PARITY_FOLLOW_43', { exact: true }).last().waitFor({ timeout: 17000 })
        await snap('follow')
        assert.deepEqual(uiErrors, [])
        if (kind === 'ag') assert.ok(usage.length >= 3 && usage.every(x => x === 200))
      },
      shipped,
      config => seed(config, kind === 'stock' ? stock : openNative)
    )
    assert.deepEqual(errors, [])
    assert.equal(prompts.length, 3)
    assert.ok(prompts[1].read && prompts[2].remembered)
    assert.ok(prompts[0].localInstructions && prompts[0].skillInvoked)
    console.log(
      'Verified',
      kind,
      prompts[0].names.length,
      'tools',
      prompts[0].localInstructions,
      prompts[0].skillInvoked
    )
    return { prompts, titles: titles.length, screenshots }
  } finally {
    local.closeAllConnections()
    await new Promise(r => local.close(r))
  }
}

async function baseline() {
  if (keepEvidence && existsSync(join(lab, 'baseline-comparison.json')))
    throw Error('AG_PARITY_LAB already holds baseline-comparison.json. Choose a new folder.')
  const left = await exercise('stock')
  const right = await exercise('ag')
  const a = left.prompts[0],
    b = right.prompts[0]
  const missing = a.names.filter(n => !b.names.includes(n))
  const added = b.names.filter(n => !a.names.includes(n))
  const changed = a.names.filter(n => b.names.includes(n) && a.schema[n] !== b.schema[n])
  console.log('Tool comparison', JSON.stringify({ missing, added, changed }))
  // The same schema rule as the action probes, over every tool-bearing turn.
  const turns = run => run.prompts.map(p => ({ info: { schema: p.schema } }))
  const schemas = schemaCompare(turns(left), turns(right))
  const invariants = baselineInvariants({ stock: left, ag: right }, schemas)
  const findings = findingsOf({ checks: [], invariants })
  const scrub = scrubber(
    [
      [shipped, '<runtime>'],
      [official, '<official>'],
      [lab, '<evidence>'],
      [join(root, '..'), '<repo>'],
      [root, '<desktop>'],
      [await realpath(tmpdir()), '<tmp>'],
      [homedir(), '<home>'],
      [process.env.USERPROFILE, '<home>'],
      [process.env.LOCALAPPDATA, '<localappdata>'],
      [process.env.APPDATA, '<appdata>']
    ],
    []
  )
  const json =
    JSON.stringify(
      scrub.deep({
        schema: 2,
        platform: process.platform,
        arch: process.arch,
        version,
        runtime: { version, pinned: checked, identity: runtimeBrief },
        transport: 'isolated-local-peer',
        paid: false,
        checked,
        stock: left,
        ag: right,
        missing,
        added,
        changed,
        schemas,
        invariants,
        findings
      }),
      null,
      2
    ) + '\n'
  scrub.check(json)
  await mkdir(join(lab, 'shots'), { recursive: true })
  await recordIdentity()
  await writeFile(join(out, 'comparison.json'), json)
  await writeFile(join(lab, 'baseline-comparison.json'), json)
  for (const file of [...Object.keys(left.screenshots), ...Object.keys(right.screenshots)])
    await copyFile(join(out, file), join(lab, 'shots', file))
  const bad = findings.filter(f => f.startsWith('INVARIANT'))
  console.log('Invariants', invariants.length - bad.length + '/' + invariants.length, 'hold')
  for (const line of bad) console.log(scrub.text(line))
  return exitCodeOf([], findings)
}

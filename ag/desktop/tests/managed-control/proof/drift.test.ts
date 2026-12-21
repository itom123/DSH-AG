// Ties test/frozen.ts to C's frozen files. Runs when HARNESS_MANAGED_DOCS
// points at the docs/fork directory that holds them; otherwise it is skipped
// (the other probes still run against the hand-copied restatement).
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  B,
  CAPABILITIES,
  DEVICE_TABLE,
  ERRORS,
  FIXTURE_FILE,
  FIXTURE_SHA256,
  FORBIDDEN_FIELDS,
  FORBIDDEN_PATHS,
  GATEWAY_TABLE,
  MODEL_EXAMPLE,
  QUOTA_LIMITED,
  SENTINELS,
  VECTOR,
  WIRE_FILE,
  WIRE_SHA256
} from './frozen.ts'

const dir = process.env['HARNESS_MANAGED_DOCS']
const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
const AUTH: Record<string, string> = {
  none: 'none',
  'none + installation proof': 'proof',
  'Bearer hgd1 + proof': 'hgd1',
  'Bearer hga1 + proof': 'hga1'
}

test(
  'the restated contract equals the frozen wire and fixture files',
  { skip: dir ? false : 'HARNESS_MANAGED_DOCS not set' },
  async () => {
    const base = dir ?? ''
    const fixtureRaw = await readFile(join(base, FIXTURE_FILE))
    const wireRaw = await readFile(join(base, WIRE_FILE))
    assert.equal(sha256(fixtureRaw), FIXTURE_SHA256, 'frozen fixture has changed')
    assert.equal(sha256(wireRaw), WIRE_SHA256, 'frozen wire supplement has changed')
    const fixture = JSON.parse(fixtureRaw.toString('utf8')) as Record<string, unknown>
    assert.equal(fixture['base_path'], B)
    assert.deepEqual(fixture['proof_vectors'], [VECTOR])
    assert.deepEqual(fixture['errors'], ERRORS)
    assert.deepEqual(fixture['employee_forbidden_fields'], FORBIDDEN_FIELDS)
    assert.deepEqual(fixture['employee_forbidden_paths'], FORBIDDEN_PATHS)
    assert.deepEqual(Object.values(fixture['synthetic_private_source_only'] as object), SENTINELS)
    assert.deepEqual(fixture['capabilities'], CAPABILITIES)
    assert.deepEqual(fixture['model_example'], MODEL_EXAMPLE)
    const { employee_id: _employee, ...quota } = fixture['quota_limited'] as Record<string, unknown>
    assert.deepEqual(quota, QUOTA_LIMITED)

    const wire = wireRaw.toString('utf8')
    const rows = wire
      .split('\n')
      .filter(line => /^\| (GET|POST) \//.test(line))
      .map(line =>
        line
          .split('|')
          .map(cell => cell.trim())
          .slice(1, 4)
      )
    assert.equal(rows.length, DEVICE_TABLE.length)
    rows.forEach(([operation = '', auth = '', body = ''], i) => {
      const [method, path, expectedAuth, bodies] = DEVICE_TABLE[i] ?? []
      assert.equal(operation, `${method} ${path}`)
      assert.equal(AUTH[auth], expectedAuth, operation)
      const groups = [...body.matchAll(/\{([^}]*)\}/g)].map(m =>
        (m[1] ?? '')
          .split(',')
          .map(field => field.split(':')[0]?.trim() ?? '')
          .filter(Boolean)
      )
      assert.deepEqual(groups.length ? groups : null, bodies ?? null, operation)
    })
    for (const [method, path] of GATEWAY_TABLE)
      assert.ok(wire.includes(`- ${method} ${path}`), `${method} ${path}`)
  }
)

// No writes to the official bundle. The AG Host supplies profile
// defaults in a separate layer before the user's patches are applied.
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { readFileSync, realpathSync } from 'node:fs'
import assert from 'node:assert/strict'
const pins = {
  chat: 'e111a73d35aadc0d0368f1022a25dc62cfb3556a23e652c24fa075518447b836',
  cordis: '43cdb2f654f0cc19da79da62cd3940215114b3ca298321ca6b1ec33aedccd3ca',
  minimal: 'fe16a3f788cda556b6c03029e4310a01e666ba749a26eca657911a1e3a71afc2',
  ptc: '79beac32279a727eb87dff00d0711b0ab993bd2ce079a93c503144692b28f92a',
  standard: 'c218f397bd59dc25064388c06e0940d21d6bf303bb8e2575c23eda283fbb6a2a'
}
const hash = value => createHash('sha256').update(value).digest('hex')
export function presetDefaults(source, target) {
  const base = join('node_modules', '@deepseek-ai', 'dsh-web-app')
  const web = JSON.parse(readFileSync(join(source, base, 'package.json'), 'utf8'))
  const declared = web.dsh.bundle.patch.filter(s => s.startsWith('./presets/')).sort()
  assert.deepEqual(
    declared,
    Object.keys(pins).map(name => './presets/' + name + '.patch.yml')
  )
  return Object.entries(pins).map(([name, pin]) => {
    const file = join(base, 'presets', name + '.patch.yml')
    const original = readFileSync(join(source, file), 'utf8')
    assert.equal(hash(original), pin, 'Check upstream preset ' + name)
    const line = "                name: '@deepseek-ai/dsh-compaction-basic'\n"
    assert.equal(original.split(line).length, 2)
    assert.ok(original.includes(line + '              - id: command-compact\n'))
    const path = join(target, file)
    assert.equal(realpathSync(path), path)
    const sha256 = hash(readFileSync(path))
    assert.equal(sha256, pin, 'Staged preset differs from the pinned original ' + name)
    return { name, sourceSHA256: pin, sha256 }
  })
}

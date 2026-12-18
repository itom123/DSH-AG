// Regenerate only when the pinned DSH/PI installation changes. Store model
// facts only. Never use this index as a model picker or grant an AG route.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { format, resolveConfig } from 'prettier'
const root = join(import.meta.dirname, '..')
const pi = join(root, '.tmp-runtime/node_modules/@earendil-works/pi-ai')
const version = JSON.parse(readFileSync(join(pi, 'package.json'), 'utf8')).version
assert.equal(version, '1.10.0', 'Review model compatibility against the AG chat gateway before updating')
const load = file => import(pathToFileURL(join(pi, 'dist', file)).href)
const { getSupportedThinkingLevels } = await load('models.js')
const index = {}
const vision = new Set()
const distinct = arr => [...new Set(arr)]
for (const name of ['openai', 'anthropic', 'deepseek', 'google', 'moonshotai', 'minimax', 'kimi-coding']) {
  const data = await load('providers/' + name + '.models.js')
  const models = data[name.toUpperCase().replaceAll('-', '_') + '_MODELS']
  for (const model of Object.values(models)) {
    const id = model.id
    if (!/^(?:gpt-|o[134](?:-|$)|claude-|kimi-|deepseek-|gemini-|minimax-)/i.test(id)) continue
    // PI treats an omitted effort as off on its OpenAI adapter. Exposing off
    // as a wire value for such a route would silently disable provider defaults.
    let effort = getSupportedThinkingLevels(model).filter(
      e => e !== 'off' && (!model.thinkingLevelMap?.[e] || model.thinkingLevelMap[e] === e)
    )
    if (name === 'anthropic') {
      // The older AG Messages bridge promotes xhigh to max. Never advertise
      // a setting which this bridge changes before it reaches the provider.
      effort = effort.filter(
        e =>
          e !== 'minimal' &&
          (e !== 'xhigh' || /^(?:claude-(?:haiku|sonnet|opus)-5-5|claude-(?:fable|mythos)-5-2)$/.test(id))
      )
      if (!model.thinkingLevelMap) effort = []
    }
    if (
      (name === 'minimax' || name === 'moonshotai' || name === 'kimi-coding') &&
      !model.compat?.supportsReasoningEffort
    )
      effort = []
    if (name === 'google' && !model.thinkingLevelMap) effort = []
    index[id] = [model.contextWindow, ...distinct(effort)]
    if (model.input?.includes('image')) vision.add(id)
  }
}
// Explicit gateway aliases only. There is deliberately no prefix inference for private names.
for (const [alias, canonical] of Object.entries({
  'gpt-6': 'gpt-6-astra',
  'gpt-5.6': 'gpt-5.6-sol',
  'claude-mythos-5-2': 'claude-fable-5-2',
  'deepseek-v4-flash': 'deepseek-flash'
})) {
  assert.ok(index[canonical])
  index[alias] = index[canonical]
  if (vision.has(canonical)) vision.add(alias)
}
const visionFile = join(root, 'src/vision-index.json')
const visionData = await format(JSON.stringify([...vision].sort()), {
  ...(await resolveConfig(visionFile)),
  filepath: visionFile
})
if (process.argv.includes('--write')) writeFileSync(visionFile, visionData)
assert.equal(readFileSync(visionFile, 'utf8'), visionData)
const file = join(root, 'src/model-index.json')
const output = await format(
  JSON.stringify(
    Object.fromEntries(
      Object.keys(index)
        .sort()
        .map(id => [id, index[id]])
    )
  ),
  { ...(await resolveConfig(file)), filepath: file }
)
if (process.argv.includes('--write')) writeFileSync(file, output)
assert.equal(readFileSync(file, 'utf8'), output)
console.log('Checked', Object.keys(index).length, 'pinned model records from pi-ai', version)

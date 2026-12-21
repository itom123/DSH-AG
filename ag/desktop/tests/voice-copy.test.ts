import assert from 'node:assert/strict'
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const scripts = (file: string) => import(new URL('../scripts/' + file, import.meta.url).href)
const { adaptVoiceCopy } = await scripts('voice-copy.mjs')
const { voiceChoiceClient } = await scripts('media-choice.mjs')
const { describedLocale } = await scripts('plugin-guides.mjs')
const vendor = fileURLToPath(new URL('../node_modules/@deepseek-ai/', import.meta.url))
const languages = ['zh', 'en', 'ja', 'es', 'fr', 'de', 'ru', 'pt']
const withdrawn = /登录|模型设置|DeepSeek 账号|sign[ -]?in|signed in|DeepSeek account|model settings/i

// Read literal values only. The protocol and translation keys still include "sign-in-required".
function dictionaries(client: string) {
  const rows = [...client.matchAll(/const (\w\w)=\{(.*?)\};(?=const |function )/g)]
  assert.deepEqual(
    rows.map(([, language]) => language),
    languages
  )
  return rows.map(([, , body]) => {
    const values: Record<string, string> = {}
    for (const [, key, value] of body.matchAll(/(?:^|,)"?([\w.-]+)"?:(`[^`]*`|"(?:[^"\\]|\\.)*")/g)) {
      const text = value.startsWith('"') ? JSON.parse(value) : value.slice(1, -1)
      assert.doesNotMatch(text, withdrawn, key)
      values[key] = text
    }
    return values
  })
}

for (const [kind, client, bundle, service] of [
  ['input', 'experimental-client-ui-voice-input', 'dsh-experimental-voice-input-bundle', 'speech-to-text'],
  ['output', 'client-ui-read-aloud', 'dsh-read-aloud-bundle', 'text-to-speech']
]) {
  test(`voice ${kind} copy distinguishes local defaults from separately configured cloud speech`, async t => {
    const dir = await mkdtemp(join(await realpath(tmpdir()), 'ag-voice-copy-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const path = join('dsh-' + client, 'lib')
    const file = join(path, 'client.js')
    await mkdir(join(dir, path), { recursive: true })
    await mkdir(join(dir, bundle, 'locale'), { recursive: true })
    await copyFile(join(vendor, file), join(dir, file))
    await adaptVoiceCopy(vendor, dir, kind, bundle)
    const source = await readFile(join(vendor, file), 'utf8')
    const staged = await readFile(join(dir, file), 'utf8')
    const outside = (s: string) => s.replace(/const (\w\w)=\{.*?\};(?=const |function )/g, '$1')
    assert.ok(outside(staged) === outside(kind === 'input' ? voiceChoiceClient(source) : source))
    const rows = dictionaries(staged)
    const [zh, en] = rows
    const system = process.platform === 'darwin' ? 'macOS' : 'Windows'
    for (const [i, language] of languages.entries()) {
      const { meta } = JSON.parse(await readFile(join(dir, bundle, 'locale', language + '.json'), 'utf8'))
      assert.ok(meta.description.includes(kind === 'input' ? 'SenseVoice' : system))
      assert.doesNotMatch(meta.description, withdrawn)
      const status = rows[i][kind === 'input' ? 'unavailable.sign-in-required' : 'settings.signInRequired']
      assert.match(status, /DeepSeek.*API/)
    }
    const help = await readFile(join(dir, bundle, 'docs/DETAIL.md'), 'utf8')
    const helpZh = await readFile(join(dir, bundle, 'docs/DETAIL.zh.md'), 'utf8')
    for (const language of ['zh', 'en']) {
      const key = service + '-deepseek'
      const original = await readFile(join(vendor, 'dsh-' + key, 'locale', language + '.json'), 'utf8')
      const row = JSON.parse(describedLocale(key, language, original)).meta.description
      assert.match(JSON.parse(original).meta.description, withdrawn)
      assert.doesNotMatch(row, withdrawn)
      assert.match(row, /DeepSeek/)
      assert.match(row, /API [Kk]ey/)
      assert.match(row, /另行收费|may charge/)
    }
    assert.doesNotMatch(help + helpZh, withdrawn)
    assert.match(help, /may charge/)
    assert.match(helpZh, /另行收费/)
    assert.match(help, /DeepSeek.*API key/)
    assert.match(helpZh, /DeepSeek.*API Key/)
    if (kind === 'input') {
      assert.match(en['selection.autoHelp'], /Automatic always stays local/)
      assert.match(zh['selection.autoHelp'], /自动模式只使用本机识别/)
      assert.match(en.cloud, /receives your recording.*may charge.*API key.*AG model key is never used/)
      assert.match(zh.cloud, /录音.*发送.*收费.*API Key.*不会使用 AG/)
      assert.match(en['signInPrompt.body'], /local recognition/)
      assert.match(zh['signInPrompt.body'], /本地识别/)
      assert.match(help, /Automatic.*local.*choose.*recordings/)
      assert.match(helpZh, /「自动」.*本机.*手动选择.*录音/)
    } else {
      assert.match(en['settings.billing'], /locally.*by default.*sample text or reply segments.*may charge/)
      assert.match(zh['settings.billing'], /默认.*本机.*试听文本或回复片段.*收费/)
      assert.match(en['sample.credential'], /API key or balance/)
      assert.ok(help.includes(system) && helpZh.includes(system))
      assert.match(help, /cloud reader.*sample or reply text/)
      assert.match(helpZh, /云端服务.*试听文本或回复片段/)
    }
  })
}

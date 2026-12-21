import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { assets, valid } from '../../scripts/voice-assets.mjs'

// Synthetic microphone input only. Never open a physical device to run QA.
// Exercise the installed provider and the exact bytes staged for the end user.
export async function voiceFixture(directory, runtime) {
  assert.ok(runtime, 'Offline tests require a packaged or staged runtime')
  const folder = join(runtime, 'speech')
  const pins = await assets(runtime)
  for (const pin of pins) assert.ok(await valid(join(folder, 'models', pin.part, pin.name), pin))
  const { systemVoices, systemSpeech } = await import(pathToFileURL(join(runtime, 'ag-ui/speech.mjs')).href)
  const voices = await systemVoices()
  const chinese = voices.find(v => /Huihui|Kangkang|Yaoyao|Tingting.*zh-CN/i.test(v))
  const voice = chinese ?? voices.find(v => /David|Hazel|Zira|Samantha.*en-US/i.test(v))
  assert.ok(voice, 'QA requires an installed Mandarin or English system voice')
  const text = chinese ? '今天是星期一。欢迎使用语音输入。' : 'Today is Monday. Welcome to voice input.'
  const provider = systemSpeech(voices)
  const chunks = []
  for await (const chunk of provider.synthesize({ text, voice }, AbortSignal.timeout(64000)))
    chunks.push(chunk)
  const pcm = Buffer.concat(chunks)
  assert.ok(pcm.length > 24000 && pcm.some(v => v > 0))
  const stop = new AbortController()
  stop.abort()
  await assert.rejects(() => provider.synthesize({ text, voice }, stop.signal).next(), { name: 'AbortError' })
  await assert.rejects(
    () => provider.synthesize({ text, voice: 'not-installed' }, new AbortController().signal).next(),
    { name: 'SpeechSynthesisError' }
  )
  assert.equal(systemSpeech([]).availability.snapshot().phase, 'failed')
  const audio = Buffer.concat([Buffer.alloc(19200), pcm, Buffer.alloc(72000)])
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(audio.length + 36, 4)
  header.write('WAVEfmt ', 8)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(24000, 24)
  header.writeUInt32LE(48000, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(audio.length, 40)
  const path = join(directory, 'synthetic.wav')
  await writeFile(path, Buffer.concat([header, audio]), { flag: 'wx' })
  const guard = join(directory, 'offline.mjs')
  // A test-only host import rejects every external HTTP connection. No user
  // settings or production process is involved.
  await writeFile(
    guard,
    `
    import net from 'node:net'
    import {syncBuiltinESMExports} from 'node:module'
    const local=host=>['localhost','127.0.0.1','::1','[::1]'].includes(host)
    const connect=net.Socket.prototype.connect
    net.Socket.prototype.connect=function(...args){
      const first=Array.isArray(args[0])?args[0][0]:args[0]
      const host=typeof first==='object'?first.host:args[1]
      if(typeof host==='string'&&!local(host))throw Error('Outside the speech lab')
      return connect.apply(this,args)
    }
    const request=globalThis.fetch
    globalThis.fetch=(address,...args)=>{
      if(!local(new URL(address.url??address).hostname))throw Error('Outside the speech lab')
      return request(address,...args)
    }
    syncBuiltinESMExports()
  `,
    { flag: 'wx' }
  )
  console.log('Synthetic recording ready', pcm.length, 'bytes from system speech')
  return {
    path,
    guard: pathToFileURL(guard).href,
    ms: Math.ceil(audio.length / 48),
    lang: chinese ? 'zh' : 'en',
    bytes: pins.reduce((sum, pin) => sum + pin.bytes, 0),
    voices: voices.length,
    pcmBytes: pcm.length
  }
}

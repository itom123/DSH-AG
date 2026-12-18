import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

// Render only an in-process Web Audio stream. There is no OS input, screen
// access, sound output, MediaDevices call, or change to System Settings.
export async function virtualAudio(app, path) {
  const wav = (await readFile(path)).toString('base64')
  return async allow => {
    const ok = await app.evaluate(
      async ({ app, BrowserWindow }, { allow, wav }) => {
        const wc = BrowserWindow.getAllWindows()[0].contentView.children[0].webContents
        const handler = app.testPermissions.get(wc.session)
        if (!handler) throw Error('Product media handler missing')
        const probe = details =>
          new Promise(resolve =>
            handler(wc, 'media', resolve, {
              isMainFrame: true,
              requestingUrl: wc.getURL(),
              mediaTypes: ['audio'],
              ...details
            })
          )
        if (
          (await probe({ isMainFrame: false })) ||
          (await probe({ mediaTypes: ['video'] })) ||
          (await probe({ requestingUrl: 'https://external.invalid/' }))
        )
          throw Error('Non-audio permission accepted')
        const allowed = await probe({})
        if (allowed !== allow) return false
        const setup = async (allowed, wav) => {
          window.agVirtualPermission = allowed
          if (window.agVirtualInstalled) return
          window.agVirtualInstalled = true
          // Even a muted context can stall if the Mac has no active output device.
          // Route every real Web Audio context in this isolated renderer to
          // Chromium's clocked, silent output. Leave the recorder, encoder,
          // decoder, offline engine, synthesis and playback events untouched.
          let outputs = 0
          const Context = window.AudioContext
          window.AudioContext = class SilentContext extends Context {
            constructor(options) {
              super({ ...options, sinkId: { type: 'none' } })
              outputs++
            }
          }
          window.agVirtualOutputs = () => outputs
          const sources = ['default', 'recording-a', 'recording-b']
          const fake = navigator.mediaDevices
          Object.defineProperty(fake, 'enumerateDevices', {
            value: async () =>
              sources.map((deviceId, i) => ({
                deviceId,
                groupId: 'synthetic',
                kind: 'audioinput',
                label: window.agVirtualPermission ? ['系统默认', '测试输入 A', '测试输入 B'][i] : ''
              }))
          })
          Object.defineProperty(fake, 'getUserMedia', {
            value: async c => {
              if (!window.agVirtualPermission || c?.video || !c?.audio)
                throw new DOMException('Denied in QA', 'NotAllowedError')
              const sound = new AudioContext({ sampleRate: 24000 })
              await sound.resume()
              const buffer = await sound.decodeAudioData(
                Uint8Array.from(atob(wav), c => c.charCodeAt(0)).buffer
              )
              const output = sound.createMediaStreamDestination()
              const input = sound.createBufferSource()
              input.buffer = buffer
              input.connect(output)
              const track = output.stream.getAudioTracks()[0]
              const stop = track.stop.bind(track)
              track.stop = () => {
                stop()
                input.disconnect()
                void sound.close()
              }
              const start = sound.currentTime + 0.05
              // Observe the synthetic Web Audio clock without retaining any audio.
              const timing = { duration: buffer.duration, ended: false }
              window.agVirtualTiming = () => ({
                ...timing,
                elapsed: sound.currentTime - start,
                state: sound.state
              })
              input.onended = () => {
                timing.ended = true
              }
              input.start(start)
              return output.stream
            }
          })
        }
        await wc.executeJavaScript(
          '(' + setup + ')(' + JSON.stringify(allowed) + ',' + JSON.stringify(wav) + ')',
          true
        )
        return true
      },
      { allow, wav }
    )
    assert.equal(ok, true)
  }
}

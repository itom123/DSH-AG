// Optional video evidence from the isolated, empty native home view only.
// No OS capture API, microphone, user desktop or injected animation.
import { execFileSync } from 'node:child_process'
import { mkdtemp, writeFile, readFile } from 'node:fs/promises'
import { join, dirname, basename } from 'node:path'
import assert from 'node:assert/strict'

export async function recordBrand({ app, folder, output }) {
  const samples = await app.evaluate(async ({ BrowserWindow }) => {
    const wc = BrowserWindow.getAllWindows()[0]?.contentView.children[0]?.webContents
    if (!wc || new URL(wc.getURL()).hostname !== '127.0.0.1') throw Error('Unexpected surface')
    const read = () =>
      wc.executeJavaScript(
        '(' +
          String(function () {
            const home = document.querySelector('.ag-hero span[aria-hidden]')?.shadowRoot
            const corner = document.querySelector('.ag-section-title')?.shadowRoot
            const block = document.querySelector('.ag-section')?.shadowRoot
            const marks = [
              home?.querySelector('.ag-mark'),
              home?.querySelector('.ag-glitch-text'),
              corner?.querySelector('.ag-glitch-text'),
              block?.querySelector('.ag-pixel')
            ]
            if (
              marks.some(el => !el) ||
              !document.querySelector('.ag-account')?.textContent.includes('研究与设计工作组') ||
              document.hidden
            )
              throw Error('Recording requires the synthetic profile on its home screen')
            const phase = marks[0].dataset.phase
            if (!marks.every(el => el.dataset.phase === phase)) throw Error('Unsynchronized mark')
            return phase
          }) +
          ')()'
      )
    const start = performance.now()
    const frames = []
    let burst, restored
    while (performance.now() - start < 10300) {
      const time = Math.round(performance.now() - start)
      const phase = await read()
      if (!burst && phase !== 'rest') burst = time
      if (burst && phase === 'rest') restored ??= time
      if (restored && time - restored > 810) break
      const image = await wc.capturePage()
      if (image.isEmpty()) throw Error('Missing recorded frame')
      frames.push({ time, phase, png: image.toPNG().toString('base64') })
      // Retain a short unedited lead-in, avoiding a multi-second idle frame.
      if (!burst) while (frames.length > 1 && time - frames[0].time > 750) frames.shift()
      const delay = 32 + time - (performance.now() - start)
      if (delay > 0) await new Promise(done => setTimeout(done, delay))
    }
    return frames
  })
  assert.ok(samples.length > 8 && samples.length < 130)
  const phases = samples.map(s => s.phase)
  assert.ok(phases[0] === 'rest' && phases.includes('ascii') && phases.at(-1) === 'rest')
  assert.match(basename(dirname(folder)), /^ag-shell-/)
  const dir = await mkdtemp(join(dirname(folder), 'brand-frames-'))
  const timeline = ['ffconcat version 1.0']
  for (const [i, s] of samples.entries()) {
    const file = 'capture-' + i + '.png'
    const duration = (samples[i + 1]?.time ?? s.time + 35) - s.time
    assert.ok(duration > 0)
    await writeFile(join(dir, file), Buffer.from(s.png, 'base64'))
    timeline.push('file ' + file, 'duration ' + (duration / 1000).toFixed(3))
  }
  timeline.push('file capture-' + (samples.length - 1) + '.png')
  await writeFile(join(dir, 'timing.ffconcat'), timeline.join('\n') + '\n')
  const opts = { cwd: dir, windowsHide: true, timeout: 45000 }
  execFileSync(
    'ffmpeg',
    [
      '-nostdin',
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'concat',
      '-safe',
      '1',
      '-i',
      'timing.ffconcat',
      '-an',
      '-vf',
      'pad=ceil(iw/2)*2:ceil(ih/2)*2:0:0:white,fps=30',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-threads',
      '2',
      '-crf',
      '13',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      'clip.mp4'
    ],
    opts
  )
  const { streams } = JSON.parse(
    execFileSync(
      'ffprobe',
      [
        '-v',
        'error',
        '-show_entries',
        'stream=codec_name,codec_type,width,height,nb_frames,duration',
        '-of',
        'json',
        'clip.mp4'
      ],
      opts
    )
  )
  assert.equal(streams.length, 1)
  const v = streams[0]
  assert.ok(
    v.codec_type === 'video' &&
      v.codec_name === 'h264' &&
      v.nb_frames >= 25 &&
      v.duration > 1 &&
      v.duration < 6
  )
  const receipt = {
    surface: 'synthetic native home',
    audio: false,
    frames: samples.length,
    phases: [...new Set(phases)],
    stream: v
  }
  await writeFile(join(output, 'ag-motion.mp4'), await readFile(join(dir, 'clip.mp4')))
  await writeFile(join(output, 'ag-motion.json'), JSON.stringify(receipt, null, 2) + '\n')
  console.log('Recorded native brand', receipt)
}

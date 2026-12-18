import { checkToolbar, chooseAsk } from './studio-toolbar.mjs'
import assert from 'node:assert/strict'
export async function voiceSuite({ product, app, tab, capture, output, voice }) {
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.setOpacity(0)
    win.setIgnoreMouseEvents(true)
    win.setSkipTaskbar(true)
    win.webContents.setBackgroundThrottling(false)
    if (process.platform !== 'darwin') win.showInactive()
  })
  const key = key =>
    app.evaluate(({ BrowserWindow }, keyCode) => {
      const wc = BrowserWindow.getAllWindows()[0].contentView.children[0].webContents
      for (const type of ['keyDown', 'keyUp']) wc.sendInputEvent({ type, keyCode })
    }, key)
  const click = async name =>
    app.evaluate(async ({ BrowserWindow }, text) => {
      const wc = BrowserWindow.getAllWindows()[0].contentView.children[0].webContents
      return wc.executeJavaScript(
        '(' +
          function (label) {
            const node = [
              ...document.querySelectorAll('button,[role=button],[role=tab],[role=menuitem]')
            ].find(
              e =>
                e.getBoundingClientRect().width > 0 &&
                !e.disabled &&
                (e.ariaLabel?.startsWith(label) || e.innerText?.trim().startsWith(label) || e.title === label)
            )
            node?.click()
            return !!node
          } +
          ')(' +
          JSON.stringify(text) +
          ')',
        true // A physical click also gives Web Audio a user gesture.
      )
    }, name)
  assert.ok(await app.evaluate(({ app }) => app.offlineGuard))
  const until = async (fn, ms = 18000) => {
    const end = Date.now() + ms
    while (Date.now() < end) {
      const result = await fn()
      if (result) return result
      await tab.waitForTimeout(115)
    }
    throw Error('Speech state timed out: ' + String(fn).slice(0, 160))
  }
  const hit = label => until(() => click(label))
  const report = {
    signedIn: 'isolated fixture',
    physicalMicrophone: false,
    hostExternalHTTP: 'blocked',
    modelBytes: voice.bytes,
    voices: voice.voices,
    syntheticPCM: voice.pcmBytes
  }
  const size = async (w, h) => {
    const result = await app.evaluate(
      ({ BrowserWindow }, [w, h]) => {
        const win = BrowserWindow.getAllWindows()[0],
          old = win.getContentSize()
        win.setContentSize(w, h)
        return old
      },
      [w, h]
    )
    await tab.waitForTimeout(520)
    return result
  }
  async function fields(name) {
    const metrics = await product(() => {
      const panel = document.querySelector('[data-plugin-panel]')
      const detail = panel.querySelector('[data-plugin-detail]')
      const inputs = [...detail.querySelectorAll('[data-plugin-config] select')].slice(0, 3)
      const sign = detail.querySelector('[data-window-drag]>div>span')
      const title = detail.querySelector('h3')
      const loc = el => {
        const { x, y, width, height } = el.getBoundingClientRect()
        return [x, y, width, height].map(Math.round)
      }
      return {
        windowWidth: innerWidth,
        panelWidth: panel.clientWidth,
        detailWidth: detail.clientWidth,
        overflow: Math.max(0, detail.scrollWidth - detail.clientWidth, panel.scrollWidth - panel.clientWidth),
        aligned: inputs.map(loc),
        sign: loc(sign),
        title: loc(title),
        radii: inputs
          .concat([
            ...detail.querySelectorAll('[data-speech-provider],[data-speech-provider] [data-state=done]')
          ])
          .map(e => parseFloat(getComputedStyle(e).borderRadius)),
        documentation:
          !!detail.querySelector('[data-detail-document] p') &&
          !detail.querySelector('[data-detail-document] [role=alert]'),
        text: inputs.map(el => getComputedStyle(el).fontSize)
      }
    })
    report[name] = metrics
    console.log(name, JSON.stringify(metrics))
    await capture('voice-' + name)
    assert.ok(metrics.documentation)
    assert.ok(metrics.overflow <= 1)
    assert.equal(metrics.aligned.length, 3)
    for (const [x, , width, height] of metrics.aligned) {
      assert.equal(x, metrics.aligned[0][0])
      assert.equal(width, metrics.aligned[0][2])
      assert.equal(height, metrics.aligned[0][3])
      assert.ok(height >= 32 && width > 200)
    }
    assert.ok(metrics.radii.every(r => r === 0))
    assert.equal(new Set(metrics.text).size, 1)
    if (metrics.panelWidth >= 620) {
      assert.ok(
        metrics.title[0] > metrics.sign[0] + metrics.sign[2] &&
          Math.abs(metrics.title[1] - metrics.sign[1]) < 10
      )
    }
  }
  const moduleFigures = async () =>
    product(() => {
      const marks = [...document.querySelectorAll('[data-plugin-detail] [data-plugin-row]')].map(row => {
        const box = row.querySelector(':scope>div:first-child>span:first-child')
        const mark = getComputedStyle(box, '::before')
        return {
          mask: mark.maskImage,
          edge: box.offsetWidth === box.offsetHeight && box.offsetHeight === 32 && mark.width === '18px',
          visible: row.scrollWidth <= row.clientWidth + 1
        }
      })
      return {
        total: marks.length,
        unique: new Set(marks.map(m => m.mask)).size,
        complete: marks.every(m => m.mask.includes('data:image/svg+xml') && m.edge && m.visible)
      }
    })
  const checkModules = async key => {
    const result = await moduleFigures()
    console.log('Native component grid', key, result)
    assert.ok(result.total >= 3 && result.complete && result.total === result.unique)
    report[key] = result
  }
  const activate = async label => {
    await hit('启用 ' + label)
    await tab.waitForTimeout(560)
    await hit('查看 ' + label)
    await until(() =>
      product(
        () =>
          document.querySelector('[data-plugin-detail] [data-window-drag] button[role="switch"]')
            ?.ariaChecked === 'true'
      )
    )
  }
  const virtual =
    process.platform === 'darwin'
      ? await (await import('./virtual-audio.mjs')).virtualAudio(app, voice.path)
      : undefined
  if (virtual) {
    await virtual(false)
    report.virtualMedia = true
  }
  await hit('插件')
  await activate('语音输入')
  await until(() => app.evaluate(({ app }) => app.micPrompts.length))
  const prompts = await app.evaluate(({ app }) => app.micPrompts)
  assert.ok(prompts.length && prompts.every(x => x.simulated && !x.allowed))
  await capture('voice-denied')
  await hit('返回插件')
  await app.evaluate(({ app }) => (app.allowFakeMic = true))
  if (virtual) await virtual(true)
  await hit('查看 语音输入')
  await until(() =>
    product(
      () =>
        document.querySelector('[data-voice-input-device] select')?.options.length >= 3 &&
        !!document.querySelector('[aria-label="麦克风输入电平"]')
    )
  )
  const permissionLog = await app.evaluate(({ app }) => app.micPrompts)
  assert.ok(permissionLog.every(x => x.simulated) && permissionLog.at(-1)?.allowed)
  report.deniedThenGranted = true
  const media = await product(async () => {
    const devices = await navigator.mediaDevices.enumerateDevices()
    return {
      sources: document.querySelector('[data-voice-input-device] select').options.length,
      cameraLabels: devices.some(d => d.kind === 'videoinput' && !!d.label),
      labeled: devices.filter(d => d.kind === 'audioinput' && d.label).length
    }
  })
  assert.ok(media.sources >= 3 && media.labeled >= 3 && !media.cameraLabels)
  report.media = media
  const readPrefs = () =>
    product(() => {
      const [source, provider, language] = document.querySelectorAll('[data-plugin-config] select')
      return (
        source &&
        provider &&
        language &&
        !provider.disabled &&
        !language.disabled && {
          source: source.selectedIndex,
          provider: provider.value,
          language: language.value,
          local: document
            .querySelector('[data-plugin-config] [role=status]')
            ?.textContent.includes('SenseVoice'),
          localCard: !!document.querySelector('[data-speech-provider="sensevoice-local"]')
        }
      )
    })
  await checkModules('inputMarks')
  const initial = await until(readPrefs)
  assert.equal(initial.source, 0)
  assert.equal(initial.provider, 'sensevoice-local')
  assert.equal(initial.language, 'auto')
  assert.ok(initial.local && initial.localCard)
  await product(() => {
    const field = document.querySelector('[data-voice-input-device] select')
    field.selectedIndex = 1
    field.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await until(async () => (await readPrefs())?.source === 1)
  await product(() => {
    const service = document.querySelectorAll('[data-plugin-config] select')[1]
    service.value = 'auto'
    service.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await until(async () => {
    const p = await readPrefs()
    return p?.provider === 'auto' && p.local
  })
  report.automaticResolution = 'sensevoice-local'
  await product(() => {
    const service = document.querySelectorAll('[data-plugin-config] select')[1]
    service.value = 'sensevoice-local'
    service.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await until(async () => (await readPrefs())?.provider === 'sensevoice-local')
  await product(() => {
    const lang = document.querySelectorAll('[data-plugin-config] select')[2]
    lang.value = 'zh'
    lang.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await until(async () => (await readPrefs())?.language === 'zh')
  await hit('返回插件')
  await hit('查看 语音输入')
  await until(async () => {
    const p = await readPrefs()
    return p?.language === 'zh' && p.source === 1
  })
  report.sourceAndLanguageRetained = true
  await product(() => {
    const lang = document.querySelectorAll('[data-plugin-config] select')[2]
    lang.value = 'auto'
    lang.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await until(async () => (await readPrefs())?.language === 'auto')
  await tab.waitForTimeout(340)
  await fields('settings')
  const before = await size(713, 694)
  await fields('narrow')
  await size(...before)
  await hit('新建会话')
  await until(() => product(() => !!document.querySelector('[aria-label="开始录音"]')))
  await tab.waitForTimeout(420)
  await capture('voice-composer')
  await hit('开始录音')
  await until(() => product(() => !!document.querySelector('[aria-label="停止并识别"]')))
  await tab.waitForTimeout(600)
  await capture('voice-record')
  await tab.waitForTimeout(voice.ms - 450)
  if (process.platform === 'darwin') {
    const clock = await product(() => window.agVirtualTiming())
    console.log('Synthetic source clock', clock)
    assert.ok(clock.elapsed >= clock.duration - 0.6, 'Virtual source did not play through the spoken sample')
    report.clock = clock
  }
  await hit('停止并识别')
  const transcript = await until(
    () =>
      product(() =>
        [...document.querySelectorAll('[contenteditable="true"],textarea')]
          .map(e => (e.value || e.innerText || '').trim())
          .join(' ')
          .trim()
      ),
    35000
  )
  assert.match(
    transcript.replace(/\s/g, ''),
    voice.lang === 'zh' ? /今天是星期一.*欢迎使用语音输入/ : /todayisMonday.*voiceinput/i
  )
  console.log('Synthetic audio in unsent draft confirmed')
  report.draft = transcript.slice(0, 100)
  report.microphoneDialogs = (await app.evaluate(({ app }) => app.micPrompts)).length
  assert.equal(report.microphoneDialogs, permissionLog.length)
  await capture('voice-draft')

  await checkToolbar({ product, output, capture, voice: true })
  await chooseAsk(product, fn => until(() => product(fn)))
  await checkToolbar({ product, output, capture, voice: true, ask: true })
  assert.equal(
    await product(() =>
      [...document.querySelectorAll('[contenteditable="true"],textarea')]
        .map(e => (e.value || e.innerText || '').trim())
        .join(' ')
        .trim()
    ),
    transcript,
    'Mode change lost the unsent draft'
  )
  await hit('插件')
  await activate('语音朗读')
  await until(() =>
    product(
      () =>
        document.querySelector('[data-plugin-config] select')?.options.length > 0 &&
        !!document.querySelector('button[data-read-aloud=idle]:not(:disabled)')
    )
  )
  await until(() => product(() => !!document.querySelector('[data-detail-document] p')))
  await checkModules('outputMarks')
  const reading = await product(() => ({
    options: document.querySelector('[data-plugin-config] select').options.length,
    local: document
      .querySelector('[data-plugin-config]')
      .innerText.includes(navigator.platform.startsWith('Mac') ? 'macOS' : 'Windows'),
    help: document
      .querySelector('[data-detail-document]')
      ?.innerText.includes(navigator.platform.startsWith('Mac') ? 'macOS' : 'Windows')
  }))
  console.log('System voices', reading, voice.voices)
  await product(() => {
    const select = document.querySelector('[data-plugin-config] select')
    const matching = Array.from(select.options).find(o => /Huihui|Kangkang|Yaoyao|zh-CN/i.test(o.value))
    if (matching && !/Huihui|Kangkang|Yaoyao|zh-CN/i.test(select.value))
      throw Error('Expected a Chinese first-use voice')
    if (matching && select.value !== matching.value) {
      select.value = matching.value
      select.dispatchEvent(new Event('change', { bubbles: true }))
    }
  })
  await tab.waitForTimeout(560)
  await capture('voice-read')
  assert.ok(reading.local && reading.help && reading.options === voice.voices)
  const silent = process.platform === 'darwin' ? await product(() => window.agVirtualOutputs()) : 0
  await hit('试听')
  const phases = new Set()
  await until(async () => {
    const state = await product(() => ({
      phase: document.querySelector('[data-read-aloud]')?.dataset.readAloud,
      active: navigator.userActivation.hasBeenActive,
      error: document.querySelector('[role="alert"]')?.innerText?.slice(0, 85)
    }))
    if (!phases.has(state.phase)) {
      phases.add(state.phase)
      console.log('Preview', state)
    }
    if (state.phase === 'idle' && phases.has('loading')) {
      await capture('voice-error')
      throw Error('Audio preview failed')
    }
    return state.phase === 'playing'
  }, 65000)
  await until(() => product(() => !!document.querySelector('[data-read-aloud=idle]')))
  assert.ok(await product(() => !document.querySelector('[data-plugin-config] [role=alert]')))
  if (process.platform === 'darwin') {
    const outputs = await product(() => window.agVirtualOutputs())
    assert.ok(outputs > silent, 'Expected a separate silent playback context')
    report.silentOutputs = outputs
  }
  report.mutedPreview = true
  await hit('返回插件')
  if (process.platform === 'darwin') {
    // Do not launch the macOS controller, check OS permissions, inspect
    // other windows, start an overlay or show a Privacy prompt in remote QA.
    await hit('查看 自动电脑操作')
    await until(() =>
      product(
        () =>
          document.querySelector('[data-plugin-detail] [data-window-drag] button[role="switch"]')
            ?.ariaChecked === 'false'
      )
    )
    await tab.waitForTimeout(550)
    await checkModules('computerMarks')
    await capture('voice-computer')
    report.computer = { turnedOff: true, actions: 0, activated: false, permissionPrompts: false }
    await key('Escape')
    return report
  }
  await activate('自动电脑操作')
  await until(
    () => product(() => document.querySelector('[data-cua-settings]')?.getAttribute('aria-busy') === 'false'),
    65000
  )
  const pc = await product(() => {
    const settings = document.querySelector('[data-cua-settings]')
    const option = settings.querySelector('button[aria-label*="系统鼠标"]')
    return {
      windows: document
        .querySelector('[data-plugin-row="include:cua-windows"]')
        ?.innerText.includes('运行中'),
      guidance: !!settings.querySelector('[data-cua-guidance]'),
      permissionControls: !!option && !option.disabled,
      animations: !!settings.querySelector('button[aria-label="显示操作动画"]:not(:disabled)'),
      preview: !!settings.querySelector('button[aria-label="显示实时预览"]:not(:disabled)'),
      error: !!settings.querySelector('[role=alert]'),
      toggleCount: settings.querySelectorAll('[role=switch]').length
    }
  })
  console.log('Windows control panel', pc)
  await checkModules('computerMarks')
  await capture('voice-computer')
  assert.ok(
    pc.windows &&
      pc.guidance &&
      pc.permissionControls &&
      pc.animations &&
      pc.preview &&
      !pc.error &&
      pc.toggleCount >= 3
  )
  await hit('启用 自动电脑操作')
  await until(() =>
    product(
      () =>
        !document.querySelector('[data-cua-settings]') &&
        document.querySelector('button[aria-label="启用 自动电脑操作"]')?.ariaChecked === 'false'
    )
  )
  report.computer = { ...pc, turnedOff: true, actions: 0 }
  await key('Escape')
  await tab.waitForTimeout(500)
  console.log('Offline speech and optional Windows controls passed')
  return report
}

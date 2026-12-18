// Isolated DSH session. The two sample turns supply native usage and a
// representative history without exceeding the 64 KiB editable draft limit.
import { join } from 'node:path'
import { indicatorsCheck } from '../../scripts/qa-indicators.mjs'

const trigger = () => document.querySelector('[data-ag-meter]')
const isOpen = () => !!document.querySelector('[data-ag-composition]')
const isClosed = () => !document.querySelector('[data-ag-composition]')
const action = () => document.querySelector('[data-ag-composer-action]')

function measure() {
  const box = el => el.getBoundingClientRect()
  const css = el => getComputedStyle(el)
  const dims = el => {
    const r = box(el)
    return [r.width, r.height]
  }
  const fits = el => {
    const r = box(el)
    return (
      el.checkVisibility() &&
      r.width > 0 &&
      r.height > 0 &&
      r.left >= -0.5 &&
      r.top >= -0.5 &&
      r.right <= innerWidth + 0.5 &&
      r.bottom <= innerHeight + 0.5 &&
      el.scrollWidth <= el.clientWidth + 1 &&
      el.scrollHeight <= el.clientHeight + 1
    )
  }
  const control = el => {
    const r = box(el)
    return {
      label: el.ariaLabel,
      size: dims(el),
      icon: dims(el.querySelector('svg')),
      radius: css(el).borderRadius,
      fit: fits(el),
      hit: el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
    }
  }
  const button = document.querySelector('[data-ag-meter]')
  const dialog = document.querySelector('[data-ag-composition]')
  const bar = dialog?.querySelector('[data-ag-usage]')
  const swatches = Array.from(dialog?.querySelectorAll('dt > span[aria-hidden]') ?? [])
  const tooltip = document.querySelector('[role=tooltip]')
  const colour = document.createElement('canvas').getContext('2d')
  const normalize = value => {
    if (!value) return null
    colour.fillStyle = value
    return colour.fillStyle
  }
  const key = ['system', 'tools', 'messages']
  return {
    lang: document.documentElement.lang,
    dark: document.body.hasAttribute('data-ds-dark-theme'),
    frame: [innerWidth, innerHeight],
    dpr: devicePixelRatio,
    limit: document.querySelector('.ag-threshold')?.textContent,
    meter: {
      ...control(button),
      expanded: button.ariaExpanded,
      has: button.getAttribute('aria-haspopup'),
      text: button.innerText,
      focused: button === document.activeElement,
      ring: button.matches(':focus-visible') && css(button).outlineStyle !== 'none',
      cells: [...button.querySelectorAll('rect')].map(
        el => Number(el.getAttribute('width')) * Number(el.getAttribute('height'))
      )
    },
    tip: tooltip?.innerText ?? null,
    panel: dialog && {
      title: dialog.ariaLabel,
      headline: dialog.firstElementChild.innerText.replace(/\s+/g, ' '),
      fit: fits(dialog),
      size: dims(dialog),
      radius: css(dialog).borderRadius,
      bar: dims(bar),
      gap: css(bar).gap,
      ends: css(bar).borderRadius,
      rows: swatches.map((el, i) => {
        const term = el.parentElement
        const segment = bar.children[i]
        const offset = (a, b) => box(a).y + box(a).height / 2 - box(b).y - box(b).height / 2
        return {
          label: term.innerText.trim(),
          amount: term.nextElementSibling.innerText,
          bounds: [el, segment].map(node => [box(node).x, box(node).y, ...dims(node)]),
          colour: normalize(css(el).backgroundColor),
          native: normalize(
            css(el)
              .getPropertyValue('--dsw-alias-chart-' + key[i])
              .trim()
          ),
          tint: normalize(css(segment).backgroundColor),
          marker: dims(el),
          segment: dims(segment),
          fit: fits(term) && fits(term.nextElementSibling),
          align: offset(el, term),
          corners: [css(el).borderRadius, css(segment).borderRadius],
          gap: css(term).gap,
          percent: segment.style.width
        }
      })
    }
  }
}

function actionState() {
  const button = document.querySelector('[data-ag-composer-action]')
  const rect = button.querySelector('rect')
  const tip = document.querySelector('[role=tooltip]')
  const dims = el => {
    const r = el.getBoundingClientRect()
    return [r.width, r.height]
  }
  return {
    label: button.ariaLabel,
    enabled: !button.disabled,
    size: dims(button),
    icon: dims(button.querySelector('svg')),
    radius: getComputedStyle(button).borderRadius,
    arrow: !!button.querySelector('path'),
    stop: rect && [...dims(rect), rect.getAttribute('rx'), rect.getAttribute('ry')],
    tip: tip?.ariaLabel,
    keys: [...(tip?.querySelectorAll('kbd') ?? [])].map(k => [k.innerText, getComputedStyle(k).borderRadius]),
    joined:
      tip?.querySelector('[class*="_joined"]') &&
      getComputedStyle(tip.querySelector('[class*="_joined"]')).borderRadius
  }
}

// Validate the actual captured pixels. Electron may resample at fractional
// scale. Classify edges by the nearest of the three native category colours
// and the local panel background, not by equality to the solid centre.
function painted({ nativeImage }, { file, frame, rows }) {
  const image = nativeImage.createFromPath(file)
  const { width, height } = image.getSize()
  const pixels = image.toBitmap()
  const sx = width / frame[0],
    sy = height / frame[1]
  const colour = (x, y) => pixels.readUInt32LE(4 * (y * width + x)) & 0xffffff
  const distance = (a, b) => [0, 8, 16].reduce((n, k) => n + (((a >> k) & 255) - ((b >> k) & 255)) ** 2, 0)
  const palette = rows.map(row => parseInt(row.native.slice(1), 16))
  return rows.map((row, index) => {
    const [left, top] = row.bounds[0]
    const paper = colour(Math.floor(left * sx) - 3, Math.round(top * sy))
    return row.bounds.map(([x, y, w, h]) => {
      let x0 = width,
        y0 = height,
        x1 = -1,
        y1 = -1,
        area = 0
      for (let j = Math.floor(y * sy) - 2; j <= Math.ceil((y + h) * sy) + 2; j++) {
        for (let i = Math.floor(x * sx) - 2; i <= Math.ceil((x + w) * sx) + 2; i++) {
          const sample = colour(i, j)
          const score = distance(sample, palette[index])
          if (score >= distance(sample, paper) || palette.some(c => distance(sample, c) < score)) continue
          area++
          x0 = Math.min(x0, i)
          y0 = Math.min(y0, j)
          x1 = Math.max(x1, i)
          y1 = Math.max(y1, j)
        }
      }
      return [x1 - x0 + 1, y1 - y0 + 1, area]
    })
  })
}
export async function indicators({
  app,
  product,
  send,
  until,
  wait,
  snap,
  click,
  theme,
  press,
  input,
  calls,
  frameScale,
  output
}) {
  const photo = async label => {
    const id = 'indicators-' + label + (frameScale ? '-' + Number(frameScale) * 100 : '')
    await until(
      () =>
        matchMedia('(prefers-reduced-motion: reduce)').matches &&
        [...document.querySelectorAll('.ag-section, .ag-section-title')].every(
          el => el.shadowRoot?.querySelector('[data-phase]')?.dataset.phase === 'rest'
        )
    )
    await snap(id)
    return join(output, 'en-screen-' + id + '.png')
  }
  const result = { cases: {} }
  const resize = async (width = 1250, height = 769, zoom = 1) => {
    await app.evaluate(
      ({ BrowserWindow }, { width, height, zoom }) => {
        const win = BrowserWindow.getAllWindows()[0]
        const view = win.contentView.children[0]
        const r = view.getBounds()
        const [w, h] = win.getContentSize()
        win.setContentSize(w + width - r.width, h + height - r.height)
        view.webContents.setZoomFactor(zoom)
      },
      { width, height, zoom }
    )
    await wait(420)
  }
  const moveAway = async () => {
    await input('', [{ type: 'mouseMove', x: 510, y: 230 }])
    await wait(230)
  }
  const hover = async find => {
    await moveAway()
    const point = await product(
      '()=>{const {x,y,width,height}=(' +
        find +
        ')().getBoundingClientRect();return {x:Math.floor(x+width/2),y:Math.floor(y+height/2)}}'
    )
    await input('', [{ type: 'mouseMove', ...point }])
    await until(() => !!document.querySelector('[role=tooltip]'))
    await wait(210)
  }
  const record = async label => {
    await until(isOpen)
    await wait(200)
    const state = await product(measure)
    const file = await photo(label)
    state.painted = await app.evaluate(painted, { file, frame: state.frame, rows: state.panel.rows })
    result.cases[label] = state
  }
  const keyboard = async lang => {
    await hover(trigger)
    result[lang + 'Hover'] = await product(measure)
    await photo(lang + '-hover')
    await moveAway()
    await product(() => document.querySelector('[data-ag-meter]').focus())
    await press('Tab', ['shift'])
    await until(() => !document.activeElement.hasAttribute('data-ag-meter'))
    await press('Tab')
    await until(() => document.activeElement.hasAttribute('data-ag-meter'))
    result[lang + 'Focus'] = await product(measure)
    await input('', [
      { type: 'keyDown', keyCode: 'Enter' },
      { type: 'char', keyCode: '\r' },
      { type: 'keyUp', keyCode: 'Enter' }
    ])
    await record(lang + '-light')
    await press('Escape')
    await until(isClosed)
    result[lang + 'Dismiss'] = await product(measure)
    await theme('dark')
    await click(trigger)
    await record(lang + '-dark')
    await resize(670, 540)
    await record(lang + '-narrow')
    await resize()
    await click(() => document.querySelector('[contenteditable=true][role=textbox]'))
    await until(isClosed)
  }
  const choose = async label => {
    await wait(270)
    const find =
      "()=>[...document.querySelectorAll('button,[role=button],[role=tab],[role=menuitem],[role=menuitemradio]')].find(e=>e.offsetWidth&&[e.ariaLabel,e.innerText?.trim(),e.title].includes(" +
      JSON.stringify(label) +
      '))'
    await until('()=>!!(' + find + ')()')
    await product('()=>(' + find + ')().click()')
  }
  const language = async zh => {
    await choose(zh ? 'Settings' : '设置')
    await wait(320)
    await choose(zh ? 'General' : '通用设置')
    await choose(zh ? 'English' : '中文')
    await choose(zh ? '中文' : 'English')
    await until(
      zh
        ? () => document.documentElement.lang.startsWith('zh')
        : () => document.documentElement.lang.startsWith('en')
    )
    await press('Escape')
    await until(() => !document.querySelector('[data-shortcut-modal=settings]'))
    await until(() => !!document.querySelector('[data-ag-meter]'))
    await theme('light')
  }

  // Keep this capture window between glitch bursts. The mark probe tests motion separately.
  await app.evaluate(async ({ BrowserWindow }) => {
    const inspector = BrowserWindow.getAllWindows()[0].contentView.children[0].webContents.debugger
    if (!inspector.isAttached()) inspector.attach('1.3')
    await inspector.sendCommand('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'reduce' }]
    })
  })
  await resize()
  await theme('light')
  result.unavailable = await product(() => !document.querySelector('[data-ag-meter]'))
  await send('sample')
  await until(() => document.body.innerText.includes('Finished the sample.'))
  await send('percent')
  await until(
    () => document.body.innerText.includes('Received-percent') && !!document.querySelector('[data-ag-meter]')
  )
  await wait(520)
  result.idle = await product(measure)
  await keyboard('en')
  await theme('light')
  await click(trigger)
  await resize(1250, 769, 0.8)
  await record('small')
  await resize(1250, 769, 1.25)
  await record('large')
  await resize()
  await click(trigger)
  await until(isClosed)
  await language(true)
  await keyboard('zh')
  result.zhSend = await product(actionState)
  await language(false)

  await hover(() => document.querySelector('[aria-label="Collapse sidebar"]'))
  result.sidebar = await product(actionState)
  await photo('sidebar')
  await click(() => document.querySelector('[data-slot="conversation.input.permission"] button'))
  await until(() => !!document.querySelector('[role=menu] [class$="_badge"]'))
  result.menu = await product(() => {
    const badge = document.querySelector('[role=menu] [class$="_badge"]')
    return [badge.innerText, getComputedStyle(badge).borderRadius]
  })
  await photo('menu')
  await press('Escape')
  await until(() => !document.querySelector('[role=menu]'))
  await product(() => document.querySelector('[contenteditable=true][role=textbox]').focus())
  await input('Screen-hold')
  await until(() => !!document.querySelector('[data-ag-composer-action]:enabled'))
  result.send = await product(actionState)
  await photo('send')
  await click(action)
  await until(() => document.body.innerText.includes('Testing the stop action'))
  await theme('dark')
  await resize(670, 540)
  await hover(action)
  result.stop = await product(actionState)
  await photo('stop')
  await click(action)
  await until(() => !document.querySelector('[aria-label="Stop generating"]'))
  await resize()
  await click(() =>
    [...document.querySelectorAll('[role=tab],button')].find(el => el.innerText === 'Trajectory')
  )
  await until(
    () =>
      !!document.querySelector('[data-request-run-index]') && !!document.querySelector('[data-timeline-span]')
  )
  await wait(410)
  result.trajectory = await product(() => {
    const radius = (el, pseudo) => getComputedStyle(el, pseudo).borderRadius
    const dot = document.querySelector('[data-request-run-index]')
    return {
      marks: [radius(dot, '::before'), radius(dot, '::after')],
      bars: [...document.querySelectorAll('[data-timeline-span]')].map(el => radius(el)),
      badges: [...document.querySelectorAll('[class$="_turnLabel"]')].map(el => radius(el))
    }
  })
  await photo('trajectory')
  indicatorsCheck.verify(result, calls)
  return result
}
indicators.catalog = res =>
  res.end(
    JSON.stringify({
      data: [
        { id: 'claude-contract', context_window: 1_000_000 },
        { id: 'gpt-contract', context_window: 128_000 }
      ]
    })
  )
indicators.usage = () => ({ prompt_tokens: 33_100, completion_tokens: 100, total_tokens: 33_200 })
indicators.reply = ({ record, emit, end }) => {
  if (record.tag === 'sample') {
    emit('Sample for context measurement. '.repeat(2660) + 'Finished the sample.')
    end()
    return true
  }
  if (record.tag !== 'hold') return false
  emit('Testing the stop action')
  return true
}

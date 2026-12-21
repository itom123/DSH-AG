import { dimensions } from './chart-data.mjs'

const namespace = 'http://www.w3.org/2000/svg'
const tags = new Set(
  (
    'svg title desc defs marker g path line polyline polygon rect circle ellipse ' +
    'text tspan style clipPath mask linearGradient radialGradient stop'
  ).split(' ')
)
const permitted = new Set(
  (
    'xmlns version viewBox preserveAspectRatio transform id class role aria-label aria-hidden ' +
    'x y x1 y1 x2 y2 d dx dy points rx ry r cx cy width height fill fill-opacity fill-rule color opacity ' +
    'text-anchor textLength lengthAdjust font-size font-weight font-style font-family letter-spacing alignment-baseline ' +
    'dominant-baseline baseline-shift stroke stroke-width stroke-dasharray stroke-dashoffset stroke-linejoin ' +
    'stroke-linecap stroke-opacity stroke-miterlimit marker-start marker-end marker-mid markerWidth markerHeight ' +
    'markerUnits refX refY orient clip-path clip-rule clipPathUnits mask gradientUnits gradientTransform ' +
    'offset stop-opacity stop-color style vector-effect shape-rendering paint-order'
  ).split(' ')
)

// Treat document and model output alike. This validator is also the export
// boundary. No markup is ever inserted in a chat document. Document-level
// declarations, active elements, foreign namespaces, remote assets, CSS
// escapes and URL-bearing attributes cannot enter the static image.
function localStyle(s) {
  const v = s.replace(/url\(\s*#[a-zA-Z0-9_.-]+\s*\)/gi, '')
  return !/url\s*\(|@|\\|(?:expression|(?:-webkit-)?image(?:-set)?|src|element|local)\s*\(|(?:https?|file|data|javascript):|[<>]/i.test(
    v.replace(/\/\*[\s\S]*?\*\//g, '')
  )
}

export function checkedSVG(raw, generated = false) {
  if (
    typeof raw !== 'string' ||
    raw.length > (generated ? 2400000 : 140000) ||
    /<\s*!(?!--)|<\?[^x]/i.test(raw)
  )
    throw Error()
  const xml = new DOMParser().parseFromString(raw, 'image/svg+xml')
  const root = xml.documentElement
  if (
    root.localName !== 'svg' ||
    root.namespaceURI !== namespace ||
    xml.doctype ||
    xml.querySelector('parsererror')
  )
    throw Error()
  const nodes = xml.getElementsByTagName('*')
  if (nodes.length > 14000) throw Error()
  for (const el of nodes) {
    if (!tags.has(el.localName) || el.namespaceURI !== namespace || el.prefix) throw Error()
    if (el.localName === 'style' && (!generated || !localStyle(el.textContent))) throw Error()
    for (const a of el.attributes) {
      if (a.name === 'xmlns' && a.value === namespace) continue
      if (generated && a.name.startsWith('data-')) continue
      if (a.namespaceURI || !permitted.has(a.name) || !localStyle(a.value)) throw Error()
      if (a.name === 'style' && !generated) throw Error()
    }
  }
  const view = (root.getAttribute('viewBox') || '')
    .trim()
    .split(/[\s,]+/)
    .map(Number)
  const pixels = s => Number(s?.replace(/px$/, ''))
  const [width, height] =
    view.length === 4 && view.every(Number.isFinite)
      ? view.slice(2)
      : [pixels(root.getAttribute('width')), pixels(root.getAttribute('height'))]
  const size = dimensions(width, height)
  if (!root.hasAttribute('viewBox')) root.setAttribute('viewBox', '0 0 ' + width + ' ' + height)
  root.setAttribute('width', String(width))
  root.setAttribute('height', String(height))
  const serialized = new XMLSerializer().serializeToString(root)
  if (/<\?|<!DOCTYPE/i.test(serialized)) throw Error()
  return { blob: new Blob([serialized], { type: 'image/svg+xml' }), size, width, height }
}

// Directives that request links or fonts never leave this process. Give
// complex graphs a separate worker with a hard time budget. At most two
// workers may run, even while paging through a long conversation.
let running = 0
const queue = []
function advance() {
  while (running < 2 && queue.length) {
    const job = queue.shift()
    if (job.signal.aborted) continue
    running++
    job.start()
  }
}
export function diagram(source, dark, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted || source.length > 24000) return reject(Error())
    let worker,
      url,
      timer,
      ended = false,
      started = false
    const stop = () => done()
    const done = value => {
      if (ended) return
      ended = true
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
      worker?.terminate()
      if (url) URL.revokeObjectURL(url)
      if (started) running--
      else {
        const index = queue.indexOf(job)
        if (index >= 0) queue.splice(index, 1)
      }
      if (value) resolve(value)
      else reject(Error())
      queueMicrotask(advance)
    }
    const job = {
      signal,
      start() {
        started = true
        try {
          url = URL.createObjectURL(new Blob([AG_DIAGRAM_WORKER], { type: 'text/javascript' }))
          worker = new Worker(url)
          worker.onmessage = event => done(event.data?.svg)
          worker.onerror = e => {
            e.preventDefault()
            stop()
          }
          worker.onmessageerror = stop
          timer = setTimeout(stop, 6000)
          worker.postMessage({ code: source, dark })
        } catch {
          stop()
        }
      }
    }
    signal.addEventListener('abort', stop, { once: true })
    queue.push(job)
    advance()
  })
}

export async function png(image, size) {
  if (!image?.naturalWidth) throw Error()
  const canvas = document.createElement('canvas')
  ;[canvas.width, canvas.height] = size
  const ctx = canvas.getContext('2d')
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvasPNG(canvas)
}
export const canvasPNG = canvas =>
  new Promise((resolve, reject) => {
    canvas.toBlob(b => (b ? resolve(b) : reject(Error())), 'image/png')
  })

export function saveVisual(blob, name) {
  if (!blob.size || blob.size > 40000000) throw Error()
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}

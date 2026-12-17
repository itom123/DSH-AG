import { ipcRenderer } from 'electron'
import { decisionURL, originParts, type DecisionView } from './decision.ts'
import { strikeGrid, strikeIcon, strikeMiter, strikeStroke } from '../../assets/strike.ts'
import mono from '../../../frontend/public/fonts/jetbrains-mono-latin.woff2'

// Isolated world only. No page bridge, imports of product state or HTML injection.
function icon(name: string) {
  const ns = 'http://www.w3.org/2000/svg'
  const glyph = strikeIcon(name)
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', '0 0 ' + strikeGrid + ' ' + strikeGrid)
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('data-ag-vi', glyph.id)
  svg.setAttribute('stroke-width', String(strikeStroke))
  svg.setAttribute('stroke-linecap', 'square')
  svg.setAttribute('stroke-miterlimit', String(strikeMiter))
  for (const [commands, solid] of [[glyph.d, false], [glyph.f, true]] as const) {
    if (!commands) continue
    const path = document.createElementNS(ns, 'path')
    path.setAttribute('d', commands)
    path.setAttribute('fill', solid ? 'currentColor' : 'none')
    path.setAttribute('stroke', solid ? 'none' : 'currentColor')
    svg.append(path)
  }
  return svg
}

function mount(view: DecisionView) {
  const doc = document.documentElement
  doc.lang = view.lang === 'en' ? 'en' : 'zh-CN'
  doc.classList.toggle('dark', view.dark)
  document.title = view.title
  const css = document.createElement('style')
  css.textContent = `
    @font-face {font-family:AG;src:url("${mono}") format("woff2");font-weight:100 800;font-display:swap}
    * {box-sizing:border-box}
    :root {color-scheme:light;--ink:#000;--paper:#fff;--wash:#f4f4f4;--line:#cecece;--warn:#a1001c;--accent:#f9a03f}
    :root.dark {color-scheme:dark;--ink:#fff;--paper:#000;--wash:#191919;--line:#464646;--warn:#ff8997;--accent:#dc8227}
    body {margin:0;color:var(--ink);background:var(--paper);font:500 14px/1.55 AG,'Noto Sans SC','PingFang SC','Microsoft YaHei UI',sans-serif}
    main {height:100dvh;display:grid;grid-template-rows:auto minmax(0,1fr) auto;border:1px solid var(--ink);overflow:auto}
    header,footer {display:flex;align-items:center;gap:10px;padding:14px 20px}
    header {border-bottom:1px solid;user-select:none}
    header svg {width:20px;height:20px;flex:none}
    h1 {font-size:17px;line-height:1.4;letter-spacing:-.02em;margin:0;font-weight:700;overflow-wrap:anywhere;text-wrap:balance}
    section {overflow:auto;overscroll-behavior:contain;scrollbar-gutter:stable;min-height:48px;padding:4px 4px 4px 20px}
    section:focus-visible {outline:2px solid;outline-offset:-3px}
    p {margin:0;padding:14px 0;white-space:pre-wrap;overflow-wrap:anywhere;unicode-bidi:plaintext;text-wrap:pretty}
    p+p {border-top:1px solid var(--line)}
    footer {border-top:1px solid;justify-content:flex-end;flex-wrap:wrap;gap:8px;max-height:42dvh;overflow:auto}
    button {display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:36px;
      padding:6px 12px;border:1px solid var(--ink);border-radius:0;background:var(--paper);color:var(--ink);
      font:600 13px/1.45 AG,'Noto Sans SC','PingFang SC','Microsoft YaHei UI',sans-serif;overflow-wrap:anywhere;cursor:pointer}
    button svg {width:16px;height:16px;flex:none}
    button.danger {color:var(--warn);border-color:currentColor}
    button.primary {background:var(--ink);color:var(--paper)}
    button:hover {box-shadow:inset 0 -3px var(--accent)}
    button:active {box-shadow:inset 0 -5px var(--accent)}
    button:focus-visible {outline:2px solid var(--ink);outline-offset:2px}
    @media(max-width:480px),(max-height:300px) {
      header,footer {padding:9px 12px} section {padding-left:12px} p {padding:9px 0}
      button {flex:1 1 auto} h1 {font-size:15px}
    }
    main.request {grid-template-columns:minmax(0,1fr);grid-template-rows:auto minmax(48px,1fr) auto}
    main.link {grid-template-rows:auto minmax(38px,1fr) auto}
    main.request.measuring {height:auto;grid-template-rows:auto auto auto}
    main.request.measuring footer {max-height:none;overflow:visible}
    main.request footer {max-height:50dvh}
    main.request button {min-width:0;max-width:100%}
    main.link header {border:0;gap:11px;align-items:flex-start;padding:18px 19px 5px}
    main.link header svg {width:18px;height:18px;margin-top:2px}
    main.link h1 {font-size:16px;line-height:1.47}
    main.link section {padding:0 6px 16px 48px;min-height:38px}
    main.link p {padding:0;direction:ltr;unicode-bidi:isolate;line-height:1.6;user-select:text;text-wrap:balance}
    main.link footer {gap:10px;padding:12px 18px 13px;border-color:var(--line)}
    main.link button {flex:0 1 auto;min-height:34px;min-width:66px;padding:5px 14px}
    @media(max-width:320px) {
      main.request header,main.request footer {padding:7px 10px}
      main.request button {padding:4px 7px}
      main.link section {padding:0 4px 9px 39px}
    }
    @media(forced-colors:active) {button:focus-visible,section:focus-visible {outline-color:Highlight}}
  `
  document.head.append(css)
  const frame = document.createElement('main')
  if (view.kind === 'request') {
    document.body.style.overflow = 'hidden'
    frame.classList.add('request', 'measuring')
  }
  if (view.link) frame.classList.add('link')
  frame.setAttribute('role', 'alertdialog')
  frame.setAttribute('aria-modal', 'true')
  frame.setAttribute('aria-labelledby', 'decision-title')
  frame.setAttribute('aria-describedby', 'decision-detail')
  const heading = document.createElement('header')
  const title = document.createElement('h1')
  title.id = 'decision-title'
  title.textContent = view.title
  heading.append(icon(view.link ? 'link' : view.kind === 'graph' ? 'graph' : view.kind === 'request' ? 'warning' : 'exit'), title)
  const details = document.createElement('section')
  details.id = 'decision-detail'
  details.tabIndex = 0
  for (const block of view.detail.split('\n\n')) {
    const p = document.createElement('p')
    if (view.link) {
      for (const part of originParts(block)) {
        if (p.hasChildNodes()) p.append(document.createElement('wbr'))
        p.append(part)
      }
    } else p.textContent = block
    details.append(p)
  }
  const footer = document.createElement('footer')
  let answered = false
  const buttons = view.labels.map((label, index) => {
    const button = document.createElement('button')
    button.type = 'button'
    if (index === view.primary) {
      button.className = 'primary'
      button.append(icon(view.kind === 'graph' ? 'send' : 'hide'))
    } else if (index === view.danger) {
      button.className = 'danger'
      button.append(icon('exit'))
    }
    button.append(label)
    button.addEventListener('click', event => {
      if (!event.isTrusted || answered || !document.hasFocus() || !navigator.userActivation.isActive) return
      answered = true
      ipcRenderer.send('ag:decision-choice', view.id, index)
    })
    return button
  })
  // Preserve the main process indices even when the safe action is displayed first.
  const ordered = [buttons[view.cancel], ...buttons.filter((_, index) => index !== view.cancel)]
  footer.append(...ordered)
  frame.append(heading, details, footer)
  document.body.replaceChildren(frame)
  window.addEventListener('keydown', event => {
    if (event.isComposing) return
    if (event.key === 'Tab') {
      const stops = [details, ...ordered]
      const from = stops.findIndex(element => element === document.activeElement)
      event.preventDefault()
      stops[(from + (event.shiftKey ? -1 : 1) + stops.length) % stops.length].focus()
    } else if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault()
  })
  buttons[view.cancel].focus()
  window.addEventListener('focus', () => buttons[view.cancel].focus(), { once: true })
  if (view.kind === 'request') {
    // Trigger layout so the embedded font is requested before awaiting it.
    // Measure once while hidden. A long review then scrolls inside its section.
    void frame.offsetHeight
    void document.fonts.ready.then(() => {
      const height = Math.ceil(frame.getBoundingClientRect().height)
      frame.classList.remove('measuring')
      ipcRenderer.send('ag:decision-ready', view.id, height)
    })
  } else ipcRenderer.send('ag:decision-ready', view.id)
}

if (process.isMainFrame && location.href === decisionURL) {
  ipcRenderer.once('ag:decision-present', (_event, view: DecisionView) => mount(view))
}

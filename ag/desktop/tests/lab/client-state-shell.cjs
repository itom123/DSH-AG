// Electron main for client-state-probe.mjs. Synthetic DSH-shaped entries,
// loopback pages and a temporary profile only. No window is shown, focused
// or given input. Patched pages load the shipped harness preload; the main
// process uses the shipped client-state module, bundled by the driver.
const { app, BrowserWindow, WebContentsView, session, ipcMain } = require('electron')
const http = require('node:http')
const { join } = require('node:path')
const { randomUUID } = require('node:crypto')
const { writeFileSync } = require('node:fs')

const work = process.env.AG_CLIENT_STATE_WORK
if (!work) throw Error('Run through client-state-probe.mjs')
const { ClientState, ClientMirror } = require(join(work, 'helper.cjs'))
if (process.platform === 'darwin') {
  app.setActivationPolicy('prohibited')
  app.dock?.hide()
}
app.setPath('userData', join(work, 'profile'))
app.setPath('sessionData', join(work, 'profile'))
app.disableHardwareAcceleration()

// A module script reads localStorage at boot, as DSH's stores do.
const page = '<!doctype html><meta charset="utf-8"><script type="module" src="/app.js"></script>'
const script = `
const snapshot = () => { const out = {}; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); out[k] = localStorage.getItem(k) } return out }
window.__probe.report({ type: 'boot', boot: snapshot() })
addEventListener('pagehide', () => window.__probe.report({ type: 'pagehide' }))
window.__probe.onCommand(cmd => {
  for (const [k, v] of Object.entries(cmd.set ?? {})) localStorage.setItem(k, v)
  for (const k of cmd.remove ?? []) localStorage.removeItem(k)
  if (cmd.holds) window.__AG_PRODUCT__?.draftHolds(cmd.holds)
  window.__probe.report({ type: 'done', id: cmd.id })
})`
const serve = (port = 0) =>
  new Promise(resolve => {
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': req.url === '/app.js' ? 'text/javascript' : 'text/html' })
      res.end(req.url === '/app.js' ? script : page)
    })
    server.listen(port, '127.0.0.1', () => resolve(server))
  })
const reports = new Map()
ipcMain.on('probe', (event, message) => reports.get(event.sender.id)?.push(message))
async function wait(wc, test) {
  for (const start = Date.now(); Date.now() - start < 15000; await new Promise(r => setTimeout(r, 20))) {
    const hit = (reports.get(wc.id) ?? []).find(test)
    if (hit) return hit
  }
  throw Error('No report from the page')
}

let win
async function mount({ partition, port = 0, preload, link }) {
  const server = await serve(port)
  const origin = 'http://127.0.0.1:' + server.address().port
  const ses = session.fromPartition(partition, partition.startsWith('persist:') ? undefined : { cache: false })
  const shipped = preload === 'harness'
  if (shipped) ses.registerPreloadScript({ type: 'frame', filePath: join(work, 'report.cjs') })
  const view = new WebContentsView({
    webPreferences: {
      session: ses,
      preload: shipped ? process.env.AG_HARNESS_PRELOAD : join(work, preload),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  })
  win.contentView.addChildView(view)
  const wc = view.webContents
  reports.set(wc.id, [])
  // The same sender and frame check as NativeView.
  const mirror =
    link &&
    new ClientMirror(
      link,
      wc,
      event =>
        !!event.senderFrame && event.senderFrame === wc.mainFrame && event.senderFrame.url === origin + '/',
      ipcMain
    )
  await wc.loadURL(origin + '/')
  let serial = 0
  return {
    port: server.address().port,
    boot: (await wait(wc, m => m.type === 'boot')).boot,
    async command(cmd) {
      const id = ++serial
      wc.send('probe-cmd', { ...cmd, id })
      await wait(wc, m => m.type === 'done' && m.id === id)
    },
    async reload() {
      reports.set(wc.id, [])
      wc.reload()
      return (await wait(wc, m => m.type === 'boot')).boot
    },
    // The NativeView.close() order: detach, collect, close the page, save.
    async close() {
      win.contentView.removeChildView(view)
      if (mirror) await mirror.collect()
      wc.close({ waitForBeforeUnload: false })
      await new Promise(r => setTimeout(r, 300))
      if (mirror) await mirror.flush()
      server.close()
      server.closeAllConnections()
      return { pagehide: reports.get(wc.id).some(m => m.type === 'pagehide') }
    }
  }
}
// A stand-in for Workbench: one serialized record per account.
function account() {
  let saved
  let state = new ClientState()
  return {
    restart: () => (state = new ClientState(saved && JSON.parse(saved))),
    saved: () => saved && JSON.parse(saved),
    link: () => {
      let dirty = false
      return {
        seed: () => state.seed(),
        apply: entries => (dirty = state.apply(entries) || dirty),
        flush: async () => {
          if (dirty) saved = JSON.stringify(state.record())
          dirty = false
        },
        watch: () => () => {}
      }
    }
  }
}

const dsh = {
  'dsh.conversation.s1': JSON.stringify({
    draft: {
      text: 'Summarise @todo.md please',
      references: [
        { source: 'file', ref: 'todo.md', offset: 10, length: 8, label: 'todo.md', clipboardText: '@todo.md' }
      ]
    },
    view: 'conversation',
    viewRequest: null
  }),
  'dsh.sidebar-right.v1.s1': JSON.stringify({
    bySession: {
      s1: {
        layout: {
          nodes: { pane1: { kind: 'pane', id: 'pane1', host: 'dock', tabs: ['tab1'], activeTabId: 'tab1' } },
          tabs: { tab1: { id: 'tab1', kind: 'files', contentId: 'sidebar://files', title: 'Files' } },
          rootId: 'pane1',
          floats: [],
          activePaneId: 'pane1',
          expanded: true,
          mode: 'push'
        },
        minted: 1
      }
    }
  }),
  'dsh.layout.widths': JSON.stringify({ sidebar: 312, rightbar: 540 }),
  'dsh.schedule.recent-time-zones.v1': JSON.stringify(['Europe/London', 'Asia/Shanghai', 'UTC']),
  'dsh.schedule.task-tab.v1.s1': JSON.stringify({
    tab1: { kind: 'task', contentId: 'sidebar://task', sessionId: 's1', id: 'task-1' }
  })
}
const foreign = {
  'probe.token': 'synthetic-value',
  'dsh.sidebar-browser.v1.s1': JSON.stringify({
    byTab: { tab9: { entries: [{ url: 'https://x.invalid/?code=1' }] } }
  }),
  'dsh.user-questions.drafts.v1.s1': '{"progressByRequest":{}}',
  'dsh.keybindings.v1': '{}'
}
const fresh = () => 'ag-harness-' + randomUUID()

async function run() {
  win = new BrowserWindow({ show: false, width: 900, height: 700, skipTaskbar: true, focusable: false })
  win.setOpacity(0)
  win.setIgnoreMouseEvents(true)
  const out = { electron: process.versions.electron, platform: process.platform }
  {
    // AG before the patch: a new in-memory partition and port per mount.
    const a = await mount({ partition: fresh(), preload: 'preload-stock.cjs' })
    await a.command({ set: dsh })
    const closed = await a.close()
    const b = await mount({ partition: fresh(), preload: 'preload-stock.cjs' })
    out.current = { restoredKeys: Object.keys(b.boot), pagehideOnClose: closed.pagehide }
    await b.close()
  }
  {
    // A persistent partition keeps storage per origin, and the port changes.
    const a = await mount({ partition: 'persist:client-state', preload: 'preload-stock.cjs' })
    await a.command({ set: dsh })
    await a.close()
    const b = await mount({ partition: 'persist:client-state', preload: 'preload-stock.cjs' })
    await b.close()
    const c = await mount({ partition: 'persist:client-state', port: a.port, preload: 'preload-stock.cjs' })
    out.persist = { newPort: Object.keys(b.boot), samePort: Object.keys(c.boot).sort() }
    await c.close()
  }
  {
    const user = account()
    const a = await mount({ partition: fresh(), preload: 'harness', link: user.link() })
    await a.command({ set: { ...dsh, ...foreign }, holds: ['s2'] })
    const closed = await a.close()
    const saved = user.saved()
    user.restart()
    const b = await mount({ partition: fresh(), preload: 'harness', link: user.link() })
    // Sending stores an empty draft; DSH consumes the attachment mark.
    await b.command({
      set: {
        'dsh.conversation.s1': JSON.stringify({
          draft: { text: '', references: [] },
          view: null,
          viewRequest: null
        })
      },
      remove: ['dsh.composer-draft-attachments-unloaded.s2'],
      holds: []
    })
    const reloaded = await b.reload()
    await b.close()
    user.restart()
    const c = await mount({ partition: fresh(), preload: 'harness', link: user.link() })
    out.patch = {
      firstBoot: Object.keys(a.boot),
      pagehideOnClose: closed.pagehide,
      saved: Object.keys(saved.entries).sort(),
      savedForeign: Object.keys(foreign).filter(k => JSON.stringify(saved).includes(k)),
      restored: Object.keys(b.boot).sort(),
      identical: Object.entries(dsh).every(([k, v]) => b.boot[k] === v),
      restoredForeign: Object.keys(foreign).filter(k => k in b.boot),
      attachmentMark: b.boot['dsh.composer-draft-attachments-unloaded.s2'] === '1',
      reloaded: Object.keys(reloaded).sort(),
      afterSend: Object.keys(c.boot).sort()
    }
    await c.close()
  }
  return out
}

app.whenReady().then(async () => {
  let result
  try {
    result = { ok: true, ...(await run()) }
  } catch (error) {
    result = { ok: false, error: String(error?.stack ?? error) }
  }
  writeFileSync(join(work, 'result.json'), JSON.stringify(result, null, 2))
  app.exit(0)
})

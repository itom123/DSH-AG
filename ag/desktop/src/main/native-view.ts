import { displayName } from '../branding.ts'
import { language, tr } from '../i18n.ts'
import {
  app,
  dialog,
  ipcMain,
  nativeImage,
  powerMonitor,
  session,
  shell,
  type BrowserWindow,
  WebContentsView
} from 'electron'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { releaseLabel } from './release-label.ts'
import { openNative, type HostConfig, type NativeWindow } from './native.ts'
import { instructionDialog } from './instruction-review.ts'
import { ClientMirror } from './client-state.ts'
import { mountServices, type NativeMenu } from './native-services.mjs'
import type { QuitWork } from './lifecycle.ts'
import { workbenchChrome } from '../native/window-layout.mjs'
import type { ClosePreference } from './close-preference.ts'
import type { Workbench } from './workbench.ts'
import type { EmployeeBench } from './managed/bench.ts'
import { Product, reviewRate } from './product.ts'
import { confirmation, gestureGate } from './environment-settings.ts'
import { Problem } from '../shared.ts'
import { HostFailure, type Recovery } from '../startup-recovery.ts'
import { showRequest } from './decision-window.ts'
import { WorkbenchLoad } from './workbench-load.ts'

// The hosted app does not share the shell's preload, cookies or Node APIs.
// Both HTTP and WebSocket traffic must belong to this view and this host.
export function hostRequest(url: string, origin: string) {
  try {
    const target = new URL(url)
    return (
      !target.username &&
      !target.password &&
      (target.origin === origin || target.origin === origin.replace('http:', 'ws:'))
    )
  } catch {
    return false
  }
}
export class NativeView {
  #window: BrowserWindow
  #base: string
  #view?: WebContentsView
  #load?: WorkbenchLoad
  #host?: NativeWindow
  #dispose?: () => Promise<void>
  #config?: HostConfig
  #epoch = 0
  #pending?: Promise<void>
  #opening?: AbortController
  #request = 0
  #closing?: Promise<void>
  #streamGrace?: Promise<void>
  get streamGrace() {
    return this.#streamGrace
  }
  #stopFailures = 0
  // A later empty close cannot certify a failed stop from this launch.
  get shutdownFailed() {
    return this.#stopFailures !== 0
  }
  #hide = true
  #product?: Product
  #mirror?: ClientMirror<Electron.IpcMainEvent>
  #collecting?: Promise<void>
  #menu?: NativeMenu
  /** Runs when the menu commands change or the workbench is shown or hidden. */
  onMenu = () => {}
  // Assigned by each edition to its existing close-policy and device owners.
  windowPreference?: (value?: unknown) => ClosePreference
  windowAction?: (action: 'device' | 'lock') => Promise<unknown>
  publish() {
    this.#product?.publish()
  }
  /** The mounted workbench started with plugins paused for this launch. */
  get safe() {
    return this.#host?.safe === true
  }
  /** Added plugins that did not start in the mounted workbench. A capped count. */
  get failedPlugins() {
    return this.#host?.failedPlugins ?? 0
  }
  #editionInfo?: ReturnType<typeof releaseLabel>
  #review: boolean
  constructor(win: BrowserWindow, base: string, review = false) {
    this.#review = review
    this.#window = win
    this.#base = base
    // The parent View defines the child coordinate space. On Windows at
    // fractional DPI, BrowserWindow's resize can fire a pixel before the
    // final maximized content bounds have been committed.
    win.contentView.on('bounds-changed', () => this.layout())
    win.webContents.on('zoom-changed', () => setImmediate(() => this.layout()))
    win.on('enter-full-screen', () => this.layout())
    win.on('leave-full-screen', () => this.layout())
  }
  layout() {
    const win = this.#window
    if (!this.#view || win.isDestroyed()) return
    const { width, height } = win.contentView.getBounds()
    // The mounted DSH row now owns chrome; account and recovery remain in the
    // shell underneath. Electron bounds are DIPs: do not multiply by OS DPI.
    this.#view.setBounds({ x: 0, y: 0, width, height: Math.max(1, height) })
    const wc = this.#view.webContents
    if (!wc.isDestroyed())
      wc.send('ag:workbench-chrome', {
        ...workbenchChrome(
          process.platform,
          wc.getZoomFactor(),
          win.isFullScreen(),
          win.webContents.getZoomFactor()
        ),
        safe: this.safe,
        plugins: this.failedPlugins
      })
  }
  /** Upstream Close Page and Settings menu commands, while the workbench is on screen. */
  menu() {
    return this.#hide || !this.#load?.ready ? undefined : this.#menu
  }
  /** Host work plus AG runs, pictures and model replies in flight. Undefined without a Host. */
  inspectQuit(): Promise<QuitWork> | undefined {
    const host = this.#host
    if (!host) return
    const local = host.busy || !!this.#product?.busy
    return host.inspectQuit().then(
      work => ({ ...work, active: work.active || local }),
      () => ({ active: local, terminals: false, scheduled: false, unknown: true })
    )
  }
  hide() {
    this.#hide = true
    this.#view?.setVisible(false)
    if (!this.#window.isDestroyed()) this.#window.webContents.focus()
    this.onMenu()
  }
  #display() {
    this.layout()
    if (!this.#hide && this.#view && this.#load?.ready) {
      this.#view.setVisible(true)
      this.#view.webContents.focus()
    }
    this.onMenu()
  }
  close() {
    ++this.#request
    return (this.#closing ??= this.#close().finally(() => {
      this.#closing = undefined
      this.#streamGrace = undefined
    }))
  }
  async #close() {
    const previous = this.#stopFailures
    const employee = this.#config && 'employeeRoute' in this.#config.connection
    ++this.#epoch
    this.#hide = true
    const host = this.#host,
      view = this.#view,
      mirror = this.#mirror
    this.#opening?.abort()
    this.#load?.close()
    this.#load = undefined
    this.#streamGrace = host?.streamGrace
    const stopped = host?.close()
    const disposing = this.#dispose?.()
    this.#dispose = undefined
    this.#product = undefined
    this.#host = undefined
    this.#config = undefined
    this.#view = undefined
    this.#mirror = undefined
    // The in-memory partition goes with the page. Read DSH's entries first.
    const release = async () => {
      if (this.#menu) {
        this.#menu = undefined
        this.onMenu()
      }
      if (view && !this.#window.isDestroyed()) this.#window.contentView.removeChildView(view)
      if (mirror) await (this.#collecting = mirror.collect())
      if (view && !view.webContents.isDestroyed()) view.webContents.close({ waitForBeforeUnload: false })
      await mirror?.flush()
    }
    const results = await Promise.allSettled([stopped, disposing, release()])
    await this.#pending?.catch(() => {})
    if (results.some(result => result.status === 'rejected') && previous === this.#stopFailures)
      ++this.#stopFailures
    if (previous !== this.#stopFailures || (employee && this.shutdownFailed)) throw new Problem('engine')
  }
  async show(bench: Workbench | EmployeeBench, refresh = false, recovery?: Recovery) {
    const win = this.#window
    const employee = 'employee' in bench
    // Only an authenticated, already mounted view may be revealed without a
    // default model. Starting a fresh Host still requires its original route.
    const live = this.#config
    if (
      !employee &&
      !refresh &&
      !recovery &&
      live &&
      !('employeeRoute' in live.connection) &&
      this.#host &&
      this.#view &&
      !this.#view.webContents.isDestroyed() &&
      !win.isDestroyed() &&
      !this.#closing &&
      !this.#pending &&
      this.#load?.ready &&
      bench.canResumeWorkspace(live.connection, live.workspace)
    ) {
      this.#hide = false
      this.#display()
      return
    }
    const config = bench.harness(app.getPath('userData'), () => {
      if (!employee && !win.isDestroyed() && this.#config === config) {
        win.webContents.send('ag:host-exit')
        void this.close().catch(() => {})
      }
    })
    if (
      employee !== 'employeeRoute' in config.connection ||
      (this.#config && employee !== 'employeeRoute' in this.#config.connection) ||
      config.connection.signal.aborted
    )
      throw new Problem('expired')
    config.onStopFailure = () => {
      ++this.#stopFailures
    }
    const same = this.#config?.connection === config.connection && this.#config.workspace === config.workspace
    if (same && !refresh && this.#view && this.#load?.ready) {
      this.#hide = false
      this.#display()
      return
    }
    if (this.#pending) {
      if (!same) throw new Problem('busy')
      this.#hide = false
      return this.#pending
    }
    if (this.#view && !this.#load?.ready) throw new Problem('busy')
    if (this.#host?.busy || this.#product?.busy) throw new Problem('busy')
    // ManagedDesktop retires the previous assignment inside collectClientState
    // and awaits its drain before showing a new one. Never start a rival close.
    if (employee && (this.#closing || this.#config || this.shutdownFailed)) throw new Problem('engine')
    const closing = employee ? undefined : this.close()
    const request = this.#request
    if (closing) await closing
    // A later close (including quit or sign-out) supersedes this remount
    // even when it joined exactly the same in-flight close.
    if (request !== this.#request || config.connection.signal.aborted) throw new Problem('cancelled')
    this.#hide = false
    const epoch = ++this.#epoch
    this.#config = config
    const promise = this.#mount(config, epoch, bench, recovery)
    this.#pending = promise
    try {
      await promise
    } catch (error) {
      if (!employee && epoch === this.#epoch) {
        this.#pending = undefined
        await this.close()
      }
      throw error
    } finally {
      if (this.#pending === promise) this.#pending = undefined
    }
  }
  async #mount(config: HostConfig, epoch: number, bench: Workbench | EmployeeBench, recovery?: Recovery) {
    const win = this.#window
    // A remount seeds the entries its predecessor reported while closing.
    await this.#collecting
    const restore =
      'employee' in bench
        ? await bench.clientState()
        : 'employeeRoute' in config.connection
          ? undefined
          : await bench.clientState(config.connection)
    if (!restore || config.connection.signal.aborted || this.#epoch !== epoch || win.isDestroyed())
      throw new Problem('cancelled')
    const opening = (this.#opening = new AbortController())
    const host = await openNative({ ...config, opening: opening.signal }, recovery).finally(() => {
      this.#opening = undefined
    })
    if (this.#epoch !== epoch || win.isDestroyed() || config.connection.signal.aborted) {
      await host.close()
      throw new Problem('cancelled')
    }
    this.#host = host
    const isolated = session.fromPartition('ag-harness-' + randomUUID(), { cache: false })
    const view = (this.#view = new WebContentsView({
      webPreferences: {
        session: isolated,
        preload: join(this.#base, 'harness.cjs'),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        webviewTag: true,
        devTools: !app.isPackaged,
        navigateOnDragDrop: false,
        spellcheck: false,
        backgroundThrottling: false
      }
    }))
    view.setVisible(false)
    win.contentView.addChildView(view)
    this.layout()
    const wc = view.webContents
    wc.on('zoom-changed', () => setImmediate(() => this.layout()))
    wc.on('dom-ready', () => this.layout())
    const main = (address: string) => hostRequest(address, host.origin)
    const owner = wc.id
    const ask = (options: import('./decision.ts').RequestBox) => {
      const current = () =>
        this.#epoch === epoch &&
        !this.#hide &&
        !config.connection.signal.aborted &&
        !wc.isDestroyed() &&
        view.getVisible() &&
        main(wc.getURL())
      return showRequest(
        win,
        this.#base,
        options,
        options.signal
          ? AbortSignal.any([config.connection.signal, options.signal])
          : config.connection.signal,
        current,
        wc
      )
    }
    // DSH layout, schedule and draft entries for this account, given to the
    // first document before its scripts run and read back while it is open.
    this.#mirror = new ClientMirror<Electron.IpcMainEvent>(
      restore,
      wc,
      event => !!event.senderFrame && event.senderFrame === wc.mainFrame && main(event.senderFrame.url),
      ipcMain
    )
    // Browser-process input only: a script in the hosted page cannot produce these events. One
    // input allows at most one environment confirmation dialog.
    const gesture = gestureGate()
    wc.on('input-event', (_event, input) => gesture.input(input.type))
    // Chromium redacts microphone names and device IDs until a permission
    // check succeeds, even with an active user-approved audio stream. Keep
    // this permission in this in-memory partition and main document only.
    let microphone = false
    let generation = 0
    wc.on('did-start-navigation', details => {
      if (details.isMainFrame && !details.isSameDocument) {
        microphone = false
        generation++
      }
    })
    isolated.setPermissionCheckHandler(
      (source, permission, origin, details) =>
        microphone &&
        !wc.isDestroyed() &&
        this.#epoch === epoch &&
        source?.id === owner &&
        details.isMainFrame &&
        !details.embeddingOrigin &&
        permission === 'media' &&
        details.mediaType === 'audio' &&
        main(origin) &&
        (!details.securityOrigin || main(details.securityOrigin)) &&
        (!details.requestingUrl || main(details.requestingUrl))
    )
    isolated.setPermissionRequestHandler((source, permission, respond, details) => {
      if (
        source?.id !== owner ||
        !main(details.requestingUrl) ||
        !details.isMainFrame ||
        permission !== 'media' ||
        !('mediaTypes' in details) ||
        !details.mediaTypes?.length ||
        !details.mediaTypes.every(kind => kind === 'audio')
      )
        return respond(false)
      if (this.#epoch !== epoch || wc.isDestroyed()) return respond(false)
      if (microphone) return respond(true)
      const requestGeneration = generation
      void ask({
        title: displayName,
        message: tr('允许当前工作区使用麦克风？'),
        detail: tr(
          '用于选择输入设备、预览音量和听写。默认在本机识别。手动选择云端后，录音会发送至该服务。关闭或重新加载工作区后需要再次允许。'
        ),
        buttons: [tr('取消'), tr('允许当前工作区')],
        defaultId: 0,
        cancelId: 0
      }).then(
        ({ response }) => {
          const valid =
            response === 1 &&
            this.#epoch === epoch &&
            requestGeneration === generation &&
            !wc.isDestroyed() &&
            main(wc.getURL())
          if (valid) microphone = true
          respond(valid)
        },
        () => respond(false)
      )
    })
    isolated.webRequest.onBeforeSendHeaders((info, cb) => {
      const owned = info.webContentsId === owner && this.#epoch === epoch && main(info.url)
      const headers = info.requestHeaders
      if (owned) {
        const origin = headers.Origin ?? headers.origin
        if (origin && origin !== host.origin) return cb({ cancel: true })
        if (info.frame && info.frame.parent) return cb({ cancel: true })
        for (const key of Object.keys(headers)) if (key.toLowerCase() === 'cookie') delete headers[key]
        headers.Cookie = 'dsh-desktop-session=' + host.credential
      }
      cb({ requestHeaders: headers })
    })
    isolated.webRequest.onHeadersReceived((info, cb) => {
      const headers = info.responseHeaders ?? {}
      if (main(info.url))
        for (const key of Object.keys(headers)) if (key.toLowerCase() === 'set-cookie') delete headers[key]
      cb({ responseHeaders: headers })
    })
    isolated.on('will-download', (event, item, source) => {
      if (source?.id !== owner || this.#epoch !== epoch) return event.preventDefault()
      // The upstream file-actions handler checks the one-use download ID
      // and originating document. Unsolicited downloads remain restricted.
      if (item.getURLChain()[0]?.includes('#dsh-download=')) return
      if (!main(item.getURL()) && !item.getURL().startsWith('blob:' + host.origin + '/'))
        event.preventDefault()
      else item.setSaveDialogOptions({ title: tr('保存到本机') })
    })
    const link = (url: string) => {
      if (!/^https?:\/\//i.test(url) || main(url)) return
      const address = new URL(url)
      if (address.username || address.password) return
      void ask({
        type: 'question',
        message: tr('在系统浏览器中打开链接？'),
        detail: address.origin,
        buttons: [tr('取消'), tr('打开')],
        defaultId: 0,
        cancelId: 0
      })
        .then(({ response }) => {
          if (response === 1 && epoch === this.#epoch) return shell.openExternal(address.href)
        })
        .catch(() => {})
    }
    wc.setWindowOpenHandler(({ url }) => {
      link(url)
      return { action: 'deny' }
    })
    wc.on('will-navigate', (event, url) => {
      if (!main(url)) {
        event.preventDefault()
        link(url)
      }
    })
    wc.on('will-redirect', (event, url, _inPlace, primary) => {
      if (primary && !main(url)) event.preventDefault()
    })
    const product = (this.#product = new Product(
      config,
      'employee' in bench ? '' : app.getPath('home'),
      bench,
      host,
      (channel, data) => {
        if (this.#epoch === epoch && !wc.isDestroyed() && main(wc.getURL())) wc.send(channel, data)
      },
      () => {
        if (!('employee' in bench) && !win.isDestroyed()) win.webContents.send('ag:archive')
      },
      undefined, // Reserved historical constructor argument; no Graph confirmation.
      {
        images: {
          normalize: bytes => {
            const image = nativeImage.createFromBuffer(bytes)
            if (image.isEmpty()) throw new Problem('protocol')
            return image.toPNG()
          },
          approve: async (
            { requester, group, model, prompt, size, tier, destination, priceText },
            signal
          ) => {
            if (signal.aborted || this.#epoch !== epoch) return false
            const { response } = await ask({
              type: 'question',
              message: tr('通过 AG 生成一张图片？'),
              detail: [
                'employee' in bench
                  ? language() === 'en'
                    ? 'This uses your shared employee quota. Cancel to send nothing.'
                    : '本次将使用你的员工共享额度。取消不会提交请求。'
                  : tr('本次将按分组的生图费率计费。取消不会提交请求。'),
                reviewRate(priceText),
                {
                  chat: tr('主对话'),
                  subagent: tr('子智能体')
                }[requester] +
                  '  ·  ' +
                  tr('请求尺寸档') +
                  ' ' +
                  tier,
                group.replace(/[\u202A-\u202E\u2066-\u2069]/g, '') +
                  '  ·  ' +
                  model +
                  '  ·  ' +
                  size.replace('x', ' × '),
                destination,
                '',
                tr('图片提示词'),
                prompt
              ].join('\n'),
              buttons: [tr('取消'), tr('生成一张')],
              defaultId: 0,
              cancelId: 0,
              signal
            })
            return response === 1 && this.#epoch === epoch && !signal.aborted
          }
        },
        choose: async kind => {
          const result = await dialog.showOpenDialog(
            win,
            kind === 'skill'
              ? {
                  title: tr('选择技能目录'),
                  properties: ['openDirectory']
                }
              : {
                  title: tr('选择 MCP 配置文件'),
                  properties: ['openFile'],
                  filters: [{ name: tr('MCP 配置文件'), extensions: ['json', 'toml'] }]
                }
          )
          if (!result.canceled && this.#epoch === epoch) return result.filePaths[0]
        },
        environment: {
          activated: () =>
            gesture.take(
              this.#epoch === epoch &&
                !wc.isDestroyed() &&
                !win.isDestroyed() &&
                win.isFocused() &&
                view.getVisible() &&
                main(wc.getURL())
            ),
          confirm: async choice => {
            if (this.#epoch !== epoch || wc.isDestroyed()) return false
            const { response } = await ask({
              title: displayName,
              ...confirmation(choice)
            })
            return response === 1 && this.#epoch === epoch && !wc.isDestroyed()
          }
        },
        approve: async rows => {
          const first = rows[0]
          if (first.kind === 'instructions') {
            const { response } = await ask({
              type: 'question',
              ...instructionDialog(first),
              defaultId: 0,
              cancelId: 0,
              noLink: true
            })
            if (this.#epoch !== epoch) return false
            if (response === 2) shell.showItemInFolder(first.target)
            return response === 1
          }
          const mcp = first.kind === 'mcp'
          const lines = rows
            .slice(0, 10)
            .map(row => row.name + '  ·  ' + row.target.replace(/[\u202A-\u202E\u2066-\u2069]/g, ''))
            .join('\n')
          const { response } = await ask({
            type: 'question',
            message: mcp
              ? tr('允许连接此 MCP 服务器？')
              : tr('信任并链接这些技能？') + ' (' + rows.length + ')',
            detail: [
              lines + (rows.length > 10 ? '\n… +' + (rows.length - 10) : ''),
              mcp
                ? first.endpoint +
                  (first.parameters
                    ? '  ·  ' +
                      first.parameters +
                      ' ' +
                      (first.parameters === 1 ? tr('项参数') : tr('个参数'))
                    : '')
                : '',
              mcp
                ? tr(
                    '这会启动本地进程或连接远端服务，并在此账户下次登录时重新连接。请先检查来源文件及其权限。参数和密钥不会显示。'
                  )
                : tr(
                    '此账户的会话将使用源目录内的指令，后续编辑会同步生效。技能可能建议执行工具。仅链接可信来源。'
                  )
            ]
              .filter(Boolean)
              .join('\n\n'),
            buttons: [tr('取消'), tr('链接并启用'), ...(rows.length === 1 ? [tr('查看来源文件')] : [])],
            defaultId: 0,
            cancelId: 0,
            noLink: true
          })
          if (this.#epoch !== epoch) return false
          if (response === 2 && rows.length === 1) shell.showItemInFolder(first.target)
          return response === 1
        }
      }
    ))
    const resumed = () => {
      if (this.#epoch === epoch && !wc.isDestroyed()) product.resume()
    }
    powerMonitor.on('resume', resumed)
    product.signal.addEventListener('abort', () => powerMonitor.off('resume', resumed), { once: true })
    this.#dispose = mountServices(
      win,
      view,
      host,
      this.#base,
      product,
      menu => {
        if (this.#epoch !== epoch) return
        this.#menu = menu
        this.onMenu()
      },
      ask,
      {
        preference: value => {
          if (!this.windowPreference) throw Error('Unavailable')
          return this.windowPreference(value)
        },
        action: action => {
          if (action === 'restore') {
            if ('employee' in bench || !this.safe) throw Error('Unavailable')
            return this.show(bench, true)
          }
          if (!this.windowAction) throw Error('Unavailable')
          return this.windowAction(action)
        }
      }
    )
    wc.on('render-process-gone', () => {
      if (this.#epoch === epoch) config.onExit()
    })
    if (!('employeeRoute' in config.connection))
      config.connection.signal.addEventListener(
        'abort',
        () => {
          if (this.#epoch === epoch) void this.close().catch(() => {})
        },
        { once: true }
      )
    const current = () =>
      !config.connection.signal.aborted && this.#epoch === epoch && !wc.isDestroyed() && !win.isDestroyed()
    const load = (this.#load = new WorkbenchLoad(visible => {
      if (!current()) return
      if (visible) this.#display()
      else {
        view.setVisible(false)
        this.onMenu()
      }
    }, config.onExit))
    wc.on('did-start-navigation', event => {
      if (event.isMainFrame && !event.isSameDocument) load.begin()
    })
    wc.on('did-finish-load', () => {
      if (current() && main(wc.getURL())) wc.send('ag:workbench-load', load.current)
      if (!current() || !main(wc.getURL())) return
      const generation = load.current
      this.#editionInfo ??= releaseLabel(
        this.#base,
        dirname(config.runtime.worker),
        app.isPackaged,
        this.#review
      )
      void this.#editionInfo.then(info => {
        if (current() && load.current === generation && main(wc.getURL())) wc.send('ag:release-label', info)
      })
    })
    wc.ipc.on('ag:workbench-mounted', (event, document: unknown) => {
      if (!current() || event.sender !== wc || !event.senderFrame || event.senderFrame !== wc.mainFrame)
        return
      if (main(event.senderFrame.url) && main(wc.getURL())) load.mounted(document)
    })
    load.begin()
    const cancel = () => load.close()
    config.connection.signal.addEventListener('abort', cancel, { once: true })
    try {
      await Promise.all([
        wc.loadURL(host.origin + '/'),
        load.initial.then(ok => {
          if (!ok) throw new HostFailure('integration')
        })
      ])
    } catch {
      if (!current()) throw new Problem('cancelled')
      throw new HostFailure('integration')
    } finally {
      config.connection.signal.removeEventListener('abort', cancel)
    }
    if (!current()) throw new Problem('cancelled')
  }
}

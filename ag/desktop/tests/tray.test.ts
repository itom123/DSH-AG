import test from 'node:test'
import assert from 'node:assert/strict'
import { Data } from 'resedit'
import { brandAppearance } from '../src/chrome.ts'
import { ShellTray, trayArt, traySize, trayScales, type TrayIcon, type TrayImage } from '../src/main/tray.ts'

const art = await import(new URL('../scripts/brand-art.mjs', import.meta.url).href)

// Stand-ins for Electron's NativeImage and Tray that record what reaches the shell.
type Layer = { scaleFactor: number; from: string; width: number; height: number }
class Picture implements TrayImage {
  readonly file: string
  readonly layers: Layer[] = []
  constructor(file = '') {
    this.file = file
  }
  isEmpty() {
    return !this.file && !this.layers.length
  }
  resize({ width, height, quality }: { width: number; height: number; quality: 'best' }) {
    assert.equal(quality, 'best')
    return { toPNG: () => Buffer.from(JSON.stringify({ from: this.file, width, height })) }
  }
  addRepresentation({ scaleFactor, buffer }: { scaleFactor: number; buffer: Buffer }) {
    this.layers.push({ scaleFactor, ...JSON.parse(buffer.toString()) })
  }
}
class Icon implements TrayIcon<Picture, string[]> {
  readonly images: Picture[]
  tooltip = ''
  menu: string[] = []
  destroyed = false
  #click?: () => void
  constructor(image: Picture) {
    this.images = [image]
  }
  setImage(image: Picture) {
    assert.equal(this.destroyed, false)
    this.images.push(image)
  }
  setToolTip(text: string) {
    this.tooltip = text
  }
  setContextMenu(menu: string[]) {
    this.menu = menu
  }
  on(_event: 'click', listener: () => void) {
    this.#click = listener
    return this
  }
  click() {
    this.#click?.()
  }
  destroy() {
    this.destroyed = true
  }
}

const files = ['ag.ico', 'ag-dark.ico', 'ag.png', 'ag-dark.png']
type Options = {
  platform?: string
  present?: string[]
  broken?: string[]
  create?: (image: Picture) => Icon
}
function harness({ platform = 'win32', present = [...files], broken = [], create }: Options = {}) {
  // The theme the person chose for AG, the app's reading and the system's
  // own setting for the taskbar, as brandAppearance receives them.
  const state: { choice: 'system' | 'light' | 'dark'; app: boolean; shell: boolean } = {
    choice: 'system',
    app: false,
    shell: false
  }
  const icons: Icon[] = [],
    deferred: (() => void)[] = [],
    loads: string[] = []
  let label = 'AG_> is running in the background',
    activated = 0
  const tray = new ShellTray<Picture, string[]>({
    platform,
    // As index.ts on Windows: the ICO beside the shell PNG it is made from.
    art: () =>
      trayArt(
        brandAppearance(state.choice, state.app, state.shell),
        name => name.replace(/\.png$/, '.ico'),
        name => name
      ),
    load: path => {
      loads.push(path)
      if (broken.includes(path)) throw Error('EACCES')
      return new Picture(present.includes(path) ? path : '')
    },
    empty: () => new Picture(),
    create: image => {
      const icon = create ? create(image) : new Icon(image)
      icons.push(icon)
      return icon
    },
    tooltip: () => label,
    menu: () => [label, 'Quit AG_>'],
    activate: () => {
      activated++
    },
    defer: step => {
      deferred.push(step)
    }
  })
  return {
    tray,
    state,
    icons,
    deferred,
    loads,
    present,
    activated: () => activated,
    relabel(text: string) {
      label = text
      tray.relabel()
    }
  }
}
const drawn = (icon: Icon) => icon.images.map(image => image.file)

test('the tray reads a real ICO layer at 100, 125, 150, 175 and 200 % in both appearances', async () => {
  assert.deepEqual([...trayScales], [1, 1.25, 1.5, 1.75, 2])
  const sizes = trayScales.map(traySize)
  assert.deepEqual(sizes, [16, 20, 24, 28, 32])
  for (const dark of [false, true]) {
    const layers = Data.IconFile.from(await art.windowsIcon(dark)).icons.map(item => item.width || 256)
    for (const size of sizes) assert.ok(layers.includes(size), (dark ? 'dark ' : 'light ') + size)
  }
})

test('closing to the background shows the taskbar ICO, whatever theme the person chose for AG', () => {
  for (const choice of ['system', 'light', 'dark'] as const)
    for (const shell of [false, true]) {
      const h = harness()
      Object.assign(h.state, { choice, app: !shell, shell })
      assert.equal(h.tray.show(), true)
      const [icon] = h.icons
      const ico = shell ? 'ag-dark.ico' : 'ag.ico'
      // The shell gets the ICO itself, so Windows picks the layer for the display scale.
      assert.deepEqual([drawn(icon), icon.images[0].layers, h.loads], [[ico], [], [ico]])
      assert.equal(icon.tooltip, 'AG_> is running in the background')
      assert.deepEqual(icon.menu, ['AG_> is running in the background', 'Quit AG_>'])
      icon.click()
      assert.equal(h.activated(), 1)
      // A second close keeps the one icon.
      assert.equal(h.tray.show(), true)
      assert.equal(h.icons.length, 1)
    }
  // Only the shell artwork is read, never the app's theme or About image.
  const style = {
    shell: 'ag-dark.png',
    get dark(): boolean {
      throw Error('app theme read')
    },
    get about(): string {
      throw Error('About image read')
    }
  }
  assert.deepEqual(
    trayArt(
      style,
      name => 'C:/AG/resources/' + name.replace(/\.png$/, '.ico'),
      name => 'app.asar/main/' + name
    ),
    { icon: 'C:/AG/resources/ag-dark.ico', fallback: 'app.asar/main/ag-dark.png' }
  )
})

test('a theme change while the window is hidden redraws the same icon and keeps the AG theme', () => {
  const h = harness()
  Object.assign(h.state, { choice: 'dark', app: true, shell: false })
  h.tray.show()
  const [icon] = h.icons
  // The system turns its taskbar dark while AG is in the background.
  h.state.shell = true
  h.tray.sync()
  h.tray.sync()
  assert.deepEqual(drawn(icon), ['ag.ico', 'ag-dark.ico'])
  assert.deepEqual([h.icons.length, icon.destroyed, h.tray.visible], [1, false, true])
  // The person's dark choice still holds for the window content.
  assert.deepEqual(brandAppearance(h.state.choice, h.state.app, h.state.shell), {
    dark: true,
    shell: 'ag-dark.png',
    about: 'ag-dark.png'
  })
  h.state.shell = false
  h.tray.sync()
  assert.deepEqual(drawn(icon), ['ag.ico', 'ag-dark.ico', 'ag.ico'])
  // Without an icon on screen a change waits for the next one.
  h.tray.hide()
  h.state.shell = true
  h.tray.sync()
  assert.equal(icon.images.length, 3)
  h.tray.show()
  assert.deepEqual(drawn(h.icons[1]), ['ag-dark.ico'])
})

test('an unreadable ICO falls back to the PNG of the same appearance, and nothing readable keeps the taskbar', () => {
  for (const shell of [false, true]) {
    const h = harness({ present: ['ag.png', 'ag-dark.png'], broken: ['ag-dark.ico'] })
    h.state.shell = shell
    assert.equal(h.tray.show(), true)
    const ico = shell ? 'ag-dark.ico' : 'ag.ico',
      png = shell ? 'ag-dark.png' : 'ag.png'
    assert.deepEqual(h.loads, [ico, png])
    assert.deepEqual(
      h.icons[0].images[0].layers,
      trayScales.map(scaleFactor => ({
        scaleFactor,
        from: png,
        width: traySize(scaleFactor),
        height: traySize(scaleFactor)
      }))
    )
  }
  // The caller then minimizes, so the taskbar button stays the way back.
  const none = harness({ present: [], broken: ['ag.png'] })
  assert.equal(none.tray.show(), false)
  assert.deepEqual([none.icons.length, none.tray.visible], [0, false])
  const noArea = harness({
    create: () => {
      throw Error('No notification area')
    }
  })
  assert.equal(noArea.tray.show(), false)
  assert.equal(noArea.tray.visible, false)
  let broken: Icon | undefined
  const noMenu = harness({
    create: image =>
      (broken = Object.assign(new Icon(image), {
        setContextMenu() {
          throw Error('No menu')
        }
      }))
  })
  assert.equal(noMenu.tray.show(), false)
  assert.deepEqual([broken?.destroyed, noMenu.tray.visible], [true, false])
  // A new appearance that cannot be read keeps the current image until it can.
  const h = harness({ present: ['ag.ico'] })
  h.tray.show()
  h.state.shell = true
  h.tray.sync()
  assert.deepEqual(drawn(h.icons[0]), ['ag.ico'])
  h.present.push('ag-dark.ico')
  h.tray.sync()
  assert.deepEqual(drawn(h.icons[0]), ['ag.ico', 'ag-dark.ico'])
})

test('showing the window removes the icon after its event, and quitting removes it at once', () => {
  const h = harness()
  h.tray.show()
  const [first] = h.icons
  // The window may come back from the icon's own click.
  h.tray.hide()
  assert.deepEqual([h.tray.visible, first.destroyed, h.deferred.length], [false, false, 1])
  for (const step of h.deferred.splice(0)) step()
  assert.equal(first.destroyed, true)
  h.state.shell = true
  assert.equal(h.tray.show(), true)
  const second = h.icons[1]
  assert.deepEqual(drawn(second), ['ag-dark.ico'])
  // A language change relabels the icon on screen.
  h.relabel('AG_> 正在后台运行')
  assert.equal(second.tooltip, 'AG_> 正在后台运行')
  assert.deepEqual(second.menu, ['AG_> 正在后台运行', 'Quit AG_>'])
  h.tray.dispose()
  assert.equal(second.destroyed, true)
  // No later close, appearance change or language change shows another icon.
  assert.equal(h.tray.show(), false)
  h.tray.sync()
  h.tray.hide()
  h.relabel('AG_>')
  assert.deepEqual([h.icons.length, h.deferred.length, second.images.length], [2, 0, 1])
})

test('macOS keeps its Dock icon: no tray is created, read or redrawn', () => {
  const h = harness({ platform: 'darwin' })
  assert.equal(h.tray.show(), true)
  h.state.shell = true
  h.tray.sync()
  h.relabel('AG_>')
  h.tray.hide()
  h.tray.dispose()
  assert.deepEqual([h.icons.length, h.loads.length, h.deferred.length, h.tray.visible], [0, 0, 0, false])
})

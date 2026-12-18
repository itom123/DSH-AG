// The notification-area icon that leads back to a window closed to keep work
// running. Windows draws it 16 px wide at the display scale: 16, 20, 24, 28 or
// 32 px from 100 to 200 %. It belongs to the shell, so like the taskbar button
// it follows the system's light or dark setting, never the theme the person
// chose for AG, which stays in force for the window. The real multi-size ICO
// lets Windows read the layer it needs, as Electron recommends for the Windows
// tray. The PNG of the same appearance is the fallback. A new appearance
// replaces the image in place, also while the window is hidden, so the icon
// keeps its identity. macOS keeps its Dock icon and gets no tray.
// This module has no Electron import so it can be tested directly.

/** Display scales from 100 to 200 %. */
export const trayScales = [1, 1.25, 1.5, 1.75, 2] as const
/** Pixel size of the 16 px tray icon at a display scale. */
export const traySize = (scaleFactor: number) => Math.round(16 * scaleFactor)

export type TrayArt = {
  /** The shell's ICO: Windows reads the layer for the display scale. */
  readonly icon: string
  /** The PNG of the same appearance, for when the ICO cannot be read. */
  readonly fallback: string
}
/** The parts of Electron's NativeImage used here. */
export interface TrayImage {
  isEmpty(): boolean
  resize(options: { width: number; height: number; quality: 'best' }): { toPNG(): Buffer }
  addRepresentation(options: { scaleFactor: number; buffer: Buffer }): void
}
/** The parts of Electron's Tray used here. */
export interface TrayIcon<I, M> {
  setImage(image: I): void
  setToolTip(text: string): void
  setContextMenu(menu: M): void
  on(event: 'click', listener: () => void): unknown
  destroy(): void
}
export type ShellTrayOptions<I extends TrayImage, M> = {
  platform: string
  /** The shell's current artwork, read again for each new icon and each appearance change. */
  art: () => TrayArt
  /** An image file. A missing or unreadable file gives an empty image. */
  load: (path: string) => I
  empty: () => I
  /** Throws when the system has no notification area. */
  create: (image: I) => TrayIcon<I, M>
  tooltip: () => string
  menu: () => M
  /** A click on the icon. */
  activate: () => void
  /** Runs a step after the current event returns. */
  defer: (step: () => void) => void
}

/**
 * The tray's artwork for an appearance from `brandAppearance`: the shell
 * image, as for the taskbar button. The app's choice is not read.
 */
export function trayArt(
  appearance: { readonly shell: string },
  icon: (art: string) => string,
  picture: (art: string) => string
): TrayArt {
  const { shell } = appearance
  return { icon: icon(shell), fallback: picture(shell) }
}

/** The fallback PNG resized once for each tray scale. */
export function scaledImage<I extends TrayImage>(source: I, empty: () => I) {
  const image = empty()
  for (const scaleFactor of trayScales) {
    const size = traySize(scaleFactor)
    image.addRepresentation({
      scaleFactor,
      buffer: source.resize({ width: size, height: size, quality: 'best' }).toPNG()
    })
  }
  return image
}

export class ShellTray<I extends TrayImage, M> {
  #options: ShellTrayOptions<I, M>
  #icon?: TrayIcon<I, M>
  /** The ICO path of the appearance the icon shows. */
  #shown?: string
  #disposed = false
  constructor(options: ShellTrayOptions<I, M>) {
    this.#options = options
  }
  get visible() {
    return !!this.#icon
  }
  /**
   * Leaves a way back to a window closed to the background. False when no
   * icon can be shown, so the caller keeps the window on the taskbar. On
   * macOS the Dock icon is the way back and nothing is created.
   */
  show() {
    if (this.#options.platform === 'darwin') return true
    if (this.#disposed) return false
    if (this.#icon) return true
    const art = this.#options.art()
    const image = this.#image(art)
    if (!image) return false
    let icon: TrayIcon<I, M> | undefined
    try {
      icon = this.#options.create(image)
      icon.on('click', () => this.#options.activate())
      icon.setToolTip(this.#options.tooltip())
      icon.setContextMenu(this.#options.menu())
    } catch {
      try {
        icon?.destroy()
      } catch {}
      return false
    }
    this.#icon = icon
    this.#shown = art.icon
    return true
  }
  /**
   * Follows a change of the shell's appearance, also while the window is
   * hidden. The image is replaced in place, so the icon keeps its identity.
   * An image that cannot be read keeps the current one.
   */
  sync() {
    const icon = this.#icon
    if (!icon) return
    const art = this.#options.art()
    if (art.icon === this.#shown) return
    const image = this.#image(art)
    if (!image) return
    try {
      icon.setImage(image)
      this.#shown = art.icon
    } catch {}
  }
  /** Applies the current language to the tooltip and menu. */
  relabel() {
    const icon = this.#icon
    if (!icon) return
    icon.setToolTip(this.#options.tooltip())
    icon.setContextMenu(this.#options.menu())
  }
  /** The window is back. The icon may be the caller, so it goes once its event returns. */
  hide() {
    const icon = this.#icon
    this.#icon = undefined
    this.#shown = undefined
    if (icon) this.#options.defer(() => icon.destroy())
  }
  /** Quitting: remove the icon at once and show no other. */
  dispose() {
    this.#disposed = true
    const icon = this.#icon
    this.#icon = undefined
    this.#shown = undefined
    icon?.destroy()
  }
  #image(art: TrayArt) {
    const icon = this.#read(art.icon)
    if (icon) return icon
    const picture = this.#read(art.fallback)
    if (!picture) return
    try {
      const image = scaledImage(picture, this.#options.empty)
      return image.isEmpty() ? undefined : image
    } catch {
      return
    }
  }
  #read(path: string) {
    try {
      const image = this.#options.load(path)
      return image.isEmpty() ? undefined : image
    } catch {
      return
    }
  }
}

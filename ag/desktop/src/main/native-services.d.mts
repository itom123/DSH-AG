import type { BrowserWindow, MenuItemConstructorOptions, WebContentsView } from 'electron'
import type { Product } from './product.ts'
import type { NativeWindow } from './native.ts'
/** Upstream menu items bound to the workbench's current Close Page and Settings shortcuts. */
export type NativeMenu = {
  fileMenu(labels: { fileMenu: string; closePage: string }): MenuItemConstructorOptions
  settingsMenuItem(label: string, available?: boolean, focusWindow?: () => void): MenuItemConstructorOptions
}
export function mountServices(
  win: BrowserWindow,
  view: WebContentsView,
  host: NativeWindow,
  base: string,
  product: Product,
  menu: (menu: NativeMenu) => void,
  ask: (box: import('./decision.ts').RequestBox) => Promise<{ response: number }>,
  windowControls?: {
    preference(value?: unknown): import('./close-preference.ts').ClosePreference
    action(value: 'device' | 'lock' | 'restore'): Promise<unknown>
  }
): () => Promise<void>

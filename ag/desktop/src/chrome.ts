// Values are in device-independent pixels. The native frame stays in charge of
// moving, snapping, zooming, and closing the window.
export const titleHeight = 50
export const paper = (dark: boolean) => (dark ? '#000000' : '#ffffff')
export const caption = (dark: boolean) => ({
  color: paper(dark),
  symbolColor: paper(!dark),
  height: titleHeight
})

export function lights(zoom = 1) {
  return { x: 15, y: Math.round((titleHeight * zoom - 14) / 2) }
}

export function frame(platform: string, dark: boolean) {
  return platform === 'darwin'
    ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: lights() }
    : { titleBarStyle: 'hidden' as const, titleBarOverlay: caption(dark) }
}

// The taskbar and Dock belong to the OS. The caption, workbench and
// About view belong to the user's app preference.
export function brandAppearance(
  choice: 'system' | 'light' | 'dark',
  appUsesDark: boolean,
  shellUsesDark: boolean
) {
  const dark = choice === 'system' ? appUsesDark : choice === 'dark'
  return { dark, shell: shellUsesDark ? 'ag-dark.png' : 'ag.png', about: dark ? 'ag-dark.png' : 'ag.png' }
}

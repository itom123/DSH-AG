// All input geometry is in Electron DIPs, all output geometry in child CSS px.
// OS deviceScaleFactor must never be multiplied into either coordinate space.
export function workbenchChrome(platform, zoom = 1, fullscreen = false, shellZoom = 1) {
  const z = Number.isFinite(zoom) && zoom > 0 ? zoom : 1
  const s = Number.isFinite(shellZoom) && shellZoom > 0 ? shellZoom : 1
  return {
    height: (50 * (platform === 'darwin' ? s : 1)) / z,
    leading: platform === 'darwin' && !fullscreen ? 80 / z : 12 / z,
    trailing: platform === 'win32' && !fullscreen ? 145 / z : 0,
    fullscreen
  }
}

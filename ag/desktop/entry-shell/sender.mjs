/**
 * Admit only the owning live main frame at the packaged local page, without arguments.
 * @param {object} event Electron invoke event.
 * @param {object} window Owning BrowserWindow.
 * @param {string} pageUrl Exact file URL of the packaged page.
 * @param {number} argumentCount Number of renderer arguments.
 * @returns {boolean} Whether the read-only readiness request is authorized.
 */
export function ownsReadinessRequest(event, window, pageUrl, argumentCount) {
  if (window.isDestroyed() || argumentCount !== 0) return false
  const contents = window.webContents
  return !contents.isDestroyed() && event.sender === contents &&
    event.senderFrame !== null && event.senderFrame !== undefined &&
    event.senderFrame === contents.mainFrame && event.senderFrame.url === pageUrl
}

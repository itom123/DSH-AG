// This is the name people read. Electron's productName, the executable
// basename and the encrypted profile identity must stay filesystem-safe.
export const displayName = 'AG_>'
export const profileName = 'AG Desktop'
export function desktopIdentity(review: boolean, employee = false) {
  if (employee && review) throw Error('No managed review edition')
  if (employee)
    return { internal: 'AG Desktop Managed', display: displayName, id: 'org.getag.desktop.managed' }
  return {
    internal: profileName + (review ? ' Review' : ''),
    display: displayName + (review ? ' Review' : ''),
    id: review ? 'org.getag.desktop.review' : 'org.getag.desktop'
  }
}

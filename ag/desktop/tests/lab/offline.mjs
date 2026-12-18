// Offline browser and service settings for the isolated AG Desktop labs on
// Windows. Earlier full-stack runs left loopback twice: the local AG server's
// GitHub release and pricing clients ignore HTTP(S)_PROXY, and installed Edge
// reached Microsoft outside page routing. So no isolated lab may rely on an
// installed browser, a visible window, a real profile, a download or any host
// setting. The browser is the pinned Playwright headless shell, verified by
// digest, with a fresh temporary profile and a minimal environment. It has
// none of Chrome's sync, update or other background services, and it sends
// everything but loopback to a closed loopback proxy, resolves no host name
// but localhost and uses no QUIC. Its contexts are test-only: service workers
// and WebRTC are unavailable, and only loopback, local schemes and named
// synthetic fixtures are served; every other request is aborted and recorded.
// Anything unsupported throws before a browser starts. The service settings
// live in service-egress.mjs, which the review host's bundled stack can load.
import { join } from 'node:path'
import policy from './playwright-policy.cjs'
import playwright from './owned-playwright.cjs'
import { deadProxy } from './service-egress.mjs'
export { assertOfflineService, deadProxy, serviceEgress } from './service-egress.mjs'

// Playwright 1.66 expects shell 1259, which is not installed; 1248 is. Chrome
// for Testing builds are unsigned, so the executable is pinned by digest.
export const headlessShell = Object.freeze({
  path: join(
    process.env.LOCALAPPDATA ?? '',
    'ms-playwright',
    'chromium_headless_shell-1248',
    'chrome-headless-shell-win64',
    'chrome-headless-shell.exe'
  ),
  ...policy.headlessShell
})

export const sealedArgs = policy.sealedArgs

const loopback = host => host === 'localhost' || host === '127.0.0.1'
const localSchemes = ['data:', 'blob:', 'about:', 'file:']
const sealed = Symbol('offline')

// Serves loopback and local schemes, named fixture origins from their handler,
// and aborts and records everything else. The shell ignores Chromium's WebRTC
// IP policy switch (a relay-only peer still bound UDP sockets, including mDNS),
// so pages get no RTCPeerConnection; no AG or site page uses WebRTC.
async function seal(context, fixtures = {}) {
  context.offlineBlocked = []
  await context.addInitScript(() => {
    delete globalThis.RTCPeerConnection
    delete globalThis.webkitRTCPeerConnection
  })
  const local = url =>
    localSchemes.includes(url.protocol) || loopback(url.hostname) || Object.hasOwn(fixtures, url.origin)
  // Labs add their own catch-all routes after this one and Playwright runs
  // the newest matching route first, so this route may never see a request.
  // Request events fire whichever handler settles it, so record from them.
  context.on('request', request => {
    const url = URL.parse(request.url())
    if (url && !local(url)) context.offlineBlocked.push(url.origin)
  })
  await context.route('**/*', route => {
    const url = new URL(route.request().url())
    if (localSchemes.includes(url.protocol) || loopback(url.hostname)) return route.continue()
    if (Object.hasOwn(fixtures, url.origin)) return fixtures[url.origin](route)
    return route.abort('blockedbyclient')
  })
  context[sealed] = true
  return context
}

export async function launchOffline({ args = [], executable, proxy = deadProxy, netLog, ...rest } = {}) {
  if (process.platform !== 'win32') throw Error('The offline lab browser is Windows only')
  policy.assertParent(process.env)
  if (
    Object.keys(rest).length ||
    !Array.isArray(args) ||
    args.length > 1 ||
    args.some(a => a !== '--disable-gpu') ||
    netLog !== undefined
  )
    throw Error('Unsupported browser settings')
  const temp = process.env.TEMP
  const browser = await playwright.chromium.launch({
    executablePath: executable ?? headlessShell.path,
    headless: true,
    env: { SystemRoot: process.env.SystemRoot, windir: process.env.SystemRoot, TEMP: temp, TMP: temp },
    args: [...sealedArgs(proxy), ...args]
  })
  if (browser.version() !== headlessShell.version) {
    await browser.close()
    throw Error('Unexpected browser ' + browser.version())
  }
  const create = browser.newContext.bind(browser)
  browser.newContext = async ({ fixtures, ...options } = {}) => {
    if ('proxy' in options || (options.serviceWorkers ?? 'block') !== 'block')
      throw Error('The lab context owns proxy and workers')
    return seal(await create({ ...options, serviceWorkers: 'block' }), fixtures)
  }
  const open = browser.newPage.bind(browser)
  browser.newPage = async options => {
    const page = await open(options)
    if (!page.context()[sealed]) throw Error('Unsealed page context')
    return page
  }
  return browser
}

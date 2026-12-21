// Network settings that keep the isolated lab's local AG services on loopback.
// Kept apart from the browser helper (offline.mjs): scripts/review.mjs bundles
// stack.mjs into the review host with esbuild, and a bundled playwright-core
// cannot load there, so this module imports nothing.
export const deadProxy = 'http://127.0.0.1:1'

// HTTP(S)_PROXY covers the gateway. The GitHub release (version sync) and
// pricing clients use update.proxy_url and the pricing URLs, direct if unset.
export const serviceEgress = Object.freeze({
  HTTP_PROXY: deadProxy,
  HTTPS_PROXY: deadProxy,
  NO_PROXY: 'localhost,127.0.0.1',
  TELEMETRY_ENABLED: 'false',
  UPDATE_PROXY_URL: deadProxy,
  SECURITY_PROXY_FALLBACK_ALLOW_DIRECT_ON_ERROR: 'false',
  PRICING_REMOTE_URL: deadProxy + '/model_prices.json',
  PRICING_HASH_URL: deadProxy + '/model_prices.sha256'
})

export function assertOfflineService(vars) {
  const unsafe = Object.keys(serviceEgress).filter(k => vars?.[k] !== serviceEgress[k])
  if (unsafe.length) throw Error('Local service could leave loopback: ' + unsafe.join(', '))
  return vars
}

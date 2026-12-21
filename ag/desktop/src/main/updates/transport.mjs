// Dedicated anonymous Node TLS transport. No Electron session, proxy auth,
// cookies, redirects, telemetry, retries, ambient credentials or disk cache.
import { get } from 'node:https'
import { origin } from './inputs.mjs'
import { requireThat } from './protocol.mjs'

export function requestStream(request, signal, manifest = false) {
  const url = new URL(request.url)
  requireThat(
    url.origin === origin &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      /^\/api\/v1\/desktop\/updates\/v1\/(?:stable\/(?:personal|managed)\/(?:win32-x64|darwin-arm64)|objects\/[0-9a-f]{64}\.(?:exe|pkg))$/.test(
        url.pathname
      ),
    'transport'
  )
  return new Promise((resolve, reject) => {
    const req = get(
      url,
      {
        agent: false,
        rejectUnauthorized: true,
        signal,
        headers: {
          accept: manifest ? 'application/json' : 'application/octet-stream',
          'accept-encoding': 'identity',
          'cache-control': 'no-store'
        }
      },
      res => {
        try {
          // Duplicate security headers are ambiguous; reject instead of joining.
          const counts = new Map()
          for (let i = 0; i < res.rawHeaders.length; i += 2) {
            const key = res.rawHeaders[i].toLowerCase()
            counts.set(key, (counts.get(key) ?? 0) + 1)
          }
          requireThat(
            res.statusCode === 200 &&
              res.socket.authorized === true &&
              !res.headers.location &&
              !res.headers['set-cookie'] &&
              !res.headers['content-encoding'] &&
              ['content-type', 'cache-control', 'content-length'].every(k => (counts.get(k) ?? 0) <= 1),
            'transport'
          )
          if (manifest)
            requireThat(
              res.headers['content-type'] === 'application/json' &&
                res.headers['cache-control'] === 'private, no-store',
              'manifest-headers'
            )
          if (res.headers['content-length'] !== undefined)
            requireThat(
              /^(0|[1-9]\d*)$/.test(res.headers['content-length']) &&
                Number(res.headers['content-length']) <= request.maxBytes &&
                (manifest || Number(res.headers['content-length']) === request.maxBytes),
              'size'
            )
          const response = {
            request,
            url: request.url,
            status: 200,
            redirected: false,
            tlsVerified: true,
            setCookie: false,
            contentType: res.headers['content-type'],
            cacheControl: res.headers['cache-control']
          }
          resolve({ response, stream: res })
        } catch (error) {
          res.destroy()
          reject(error)
        }
      }
    )
    req.setTimeout(30000, () => req.destroy(Error('interrupted')))
    req.on('error', reject)
  })
}

export async function readManifest(request, signal, transport = requestStream) {
  const { response, stream } = await transport(request, signal, true)
  const parts = []
  let size = 0
  try {
    for await (const chunk of stream) {
      size += chunk.byteLength
      requireThat(size <= request.maxBytes, 'size')
      parts.push(chunk)
    }
    return { ...response, body: Buffer.concat(parts) }
  } catch (error) {
    stream.destroy?.()
    throw error
  }
}

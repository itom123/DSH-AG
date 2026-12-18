// Lab-only DSH plugin for instructions-lifecycle.mjs. It mounts AG's tool
// manager inside an SDK-launched DSH process the way the orchestra plugin
// mounts it in the native host: toolManager(ctx, toolLinks, english), which
// owns the global-instructions manager and its pre-step check. The host's
// `ag:tools` IPC is replaced by one loopback endpoint guarded by a token.
import { createServer } from 'node:http'
import { writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'

// AG_LAB_TOOLS lets a reviewer compare another revision of the runtime.
const source = process.env.AG_LAB_TOOLS || join(import.meta.dirname, '../../runtime/ag-ui/tools.mjs')
const { toolManager } = await import(pathToFileURL(source).href)

export const name = 'ag-instructions-lab'
export const inject = ['skills', 'mcpManager']
export function apply(ctx, config) {
  const tools = toolManager(ctx, config.toolLinks, () => true)
  const server = createServer(async (req, res) => {
    try {
      if (
        req.method !== 'POST' ||
        req.url !== '/tools' ||
        req.headers.authorization !== 'Bearer ' + config.token
      )
        return res.writeHead(403).end('{}')
      let raw = ''
      for await (const chunk of req) raw += chunk
      const result = await tools.request(JSON.parse(raw))
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result ?? {}))
    } catch {
      res.writeHead(500).end('{"error":"engine"}')
    }
  })
  server.listen(0, '127.0.0.1', () => {
    void writeFile(config.control, JSON.stringify({ port: server.address().port }), { flag: 'wx' })
  })
  ctx.on('dispose', () => {
    server.close()
    tools.dispose()
  })
}

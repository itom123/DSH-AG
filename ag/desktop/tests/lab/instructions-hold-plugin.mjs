// Lab-only DSH plugin for instructions-hold.mjs. It mounts AG's pieces the way
// the native host does: the instruction barrier with DSH itself, as the ag-ui
// row does, and AG's tool manager either at once or only when the probe asks,
// as orchestra mounts it once DSH is up. One loopback endpoint guarded by a
// token stands in for the host's ag:tools IPC and carries the probe's controls.
import { createServer } from 'node:http'
import { writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { dirname, join } from 'node:path'

// AG_LAB_TOOLS lets a reviewer run another revision of the runtime.
const source = process.env.AG_LAB_TOOLS || join(import.meta.dirname, '../../runtime/ag-ui/tools.mjs')
const { toolManager } = await import(pathToFileURL(source).href)
const notes = await import(pathToFileURL(join(dirname(source), 'instructions.mjs')).href)

export const name = 'ag-instructions-hold-lab'
export function apply(ctx, config) {
  // A revision without the barrier has nothing to mount here.
  if (notes.instructionBarrier && config.barrier !== false)
    ctx.plugin(notes.instructionBarrier, config.wait === undefined ? undefined : { wait: config.wait })
  let tools, unstall
  const stalled = new Promise(resolve => (unstall = resolve))
  // A drive that does not answer for one source until the probe releases it.
  const manager = () =>
    config.stall
      ? notes.instructionManager({
          initial: config.toolLinks?.instructions,
          limit: config.limit,
          read: async (c, harness) => {
            if (c.name === config.stall) await stalled
            return notes.inspect(c, harness)
          }
        })
      : undefined
  let mounted
  const ready = new Promise(resolve => (mounted = resolve))
  const mount = () => {
    if (tools) return ready
    tools = 'mounting'
    ctx.inject(['skills', 'mcpManager'], scope => {
      tools = toolManager(scope, config.toolLinks, () => config.english === true, manager())
      scope.on('dispose', () => tools.dispose?.())
      mounted()
    })
    return ready
  }
  if (!config.later) void mount()
  const server = createServer(async (req, res) => {
    try {
      if (req.method !== 'POST' || req.headers.authorization !== 'Bearer ' + config.token)
        return res.writeHead(403).end('{}')
      let raw = ''
      for await (const chunk of req) raw += chunk
      let result = {}
      if (req.url === '/mount') await mount()
      else if (req.url === '/release') unstall()
      else if (req.url === '/tools') {
        if (typeof tools !== 'object') return res.writeHead(409).end('{"error":"not mounted"}')
        result = await tools.request(JSON.parse(raw))
      } else return res.writeHead(404).end('{}')
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result ?? {}))
    } catch {
      res.writeHead(500).end('{"error":"engine"}')
    }
  })
  server.listen(0, '127.0.0.1', () => {
    void writeFile(config.control, JSON.stringify({ port: server.address().port }), { flag: 'wx' })
  })
  ctx.on('dispose', () => {
    unstall()
    server.close()
  })
}

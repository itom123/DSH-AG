import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url))
const sheet = (name: string) => readFileSync(here('../frontend/src/styles/' + name + '.css'), 'utf8')
function brandCSS() {
  const goblin = sheet('goblin')
  const system = sheet('ag-system')
  const roots = goblin.match(/^(?::root|html\.dark) \{[^}]+\}/gm)
  const end = system.indexOf(' 3. Sidebar')
  const start = system.indexOf('.ag-mark {')
  const cut = system.indexOf('\n/*', start)
  if (roots?.length !== 2 || end < 0 || start < 0 || cut < 0) throw Error('Check AG stylesheet boundaries')
  const fonts = goblin.match(/^@font-face \{.*jetbrains-mono.*\}$/gm)
  if (fonts?.length !== 2) throw Error('Missing AG fonts')
  const tokens = system.slice(0, system.lastIndexOf('/*', end))
  return [
    fonts.join('\n').replaceAll("'/fonts/", "'../frontend/public/fonts/"),
    ...roots,
    tokens,
    system.slice(start, cut)
  ].join('\n')
}
export default defineConfig(({ mode, command }) => {
  const employee = mode === 'managed'
  if (employee && command !== 'build') throw Error('Managed renderer requires a customer build')
  return {
    base: './',
    resolve: { alias: { '@brand': here('../frontend/src/components/brand') }, dedupe: ['vue'] },
    plugins: [
      vue(),
      employee && {
        name: 'ag-employee-entry',
        transformIndexHtml: {
          order: 'pre' as const,
          handler(source: string) {
            const entry = '<script type="module" src="/src/ui/main.ts"></script>'
            if (
              source.split(entry).length !== 2 ||
              source.split('<script').length !== 2 ||
              source.split('<head>').length !== 2
            )
              throw Error('Review desktop renderer entry')
            return source
              .replace(entry, '<script type="module" src="/src/ui/managed/main.ts"></script>')
              .replace('<head>', '<head>\n  <meta name="ag-edition" content="managed">')
          }
        }
      },
      {
        name: 'ag-brand',
        resolveId: name => (name === 'ag-brand.css' ? here('ag-brand.css') : null),
        load: id => (id === here('ag-brand.css') ? brandCSS() : null)
      }
    ],
    build: {
      outDir: employee ? 'dist/managed/ui' : 'dist/ui',
      emptyOutDir: true,
      target: 'es2023',
      assetsInlineLimit: 0,
      reportCompressedSize: false
    }
  }
})

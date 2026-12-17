import { dateLocale } from '../i18n.ts'
import { markdown, type Markup } from '../markdown.ts'

// The PDF uses exactly the same passive elements as the chat preview.
// Only literal tags selected in markdown.ts can enter the HTML template.
function html(node: Markup): string {
  if (!node) return ''
  if (typeof node === 'string')
    return node.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  if (Array.isArray(node)) return node.map(html).join('')
  const start = node.start ? ' start="' + node.start + '"' : ''
  const open = '<' + node.tag + start + '>'
  if (node.tag === 'br' || node.tag === 'hr') return open
  return open + html(node.children ?? null) + '</' + node.tag + '>'
}

export function printable(body: string) {
  return `<!doctype html>
<html lang="${dateLocale()}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>AG_&gt;</title>
<style>
@page { size: A4; margin: 20mm 19mm 22mm; }
body { color: #171717; margin: 0; font: 11pt/1.7 "Segoe UI", "Microsoft YaHei", sans-serif; overflow-wrap: anywhere; }
h3, h4 { break-after: avoid; line-height: 1.35; margin: 1.4em 0 .6em; }
h3 { font-size: 21pt; } h4 { font-size: 14pt; }
body > :first-child { margin-top: 0; }
p, ul, ol, blockquote, pre { margin: 0 0 .9em; orphans: 3; widows: 3; }
li > p { margin: 0; }
ul, ol { padding-left: 1.6em; }
blockquote { border-left: 3px solid #108678; padding-left: 1em; }
table { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: 10pt; }
th, td { border: 1px solid #c8c8c8; padding: .4em .6em; text-align: left; }
th { background: #f5f5f4; }
tr { break-inside: avoid; }
code, pre { font: 10pt/1.5 Consolas, "Microsoft YaHei", monospace; white-space: pre-wrap; }
pre { background: #f6f6f5; padding: 10pt; }
</style></head><body>${html(markdown(body))}</body></html>`
}

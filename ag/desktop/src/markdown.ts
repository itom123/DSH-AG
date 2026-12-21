import { chartFor, diagramFor, type Visual } from './visuals.ts'
import { marked, type MarkedToken, type Token, type Tokens } from 'marked'

type Element = { tag: string; children?: Markup; start?: number; visual?: Visual }
export type Markup = Element | string | Markup[] | null

function h(tag: string, children?: Markup, start?: number): Element {
  return { tag, children, start }
}

// Tokenize only. A response can suggest external resources, but it cannot
// supply HTML, attributes, navigation targets or controls for our renderer.
export function markdown(text: string): Markup {
  if (text.length > 65536) return h('pre', text)
  let count = 0
  function nodes(tokens: Token[], depth = 0): Markup[] {
    if (depth > 18 || (count += tokens.length) > 5000) throw Error('Complex document')
    const children = (items: Token[]) => nodes(items, depth + 1)
    const cells = (items: Tokens.TableCell[]) =>
      h(
        'tr',
        items.map(cell => h(cell.header ? 'th' : 'td', children(cell.tokens)))
      )
    return tokens.map((item): Markup => {
      const token = item as MarkedToken
      switch (token.type) {
        case 'space':
          return null
        case 'br':
          return h('br')
        case 'hr':
          return h('hr')
        case 'strong':
        case 'em':
        case 'del':
        case 'blockquote':
          return h(token.type, children(token.tokens))
        case 'heading':
          return h(token.depth === 1 ? 'h3' : 'h4', children(token.tokens))
        case 'paragraph':
          return h('p', children(token.tokens))
        case 'list':
          return h(
            token.ordered ? 'ol' : 'ul',
            children(token.items),
            token.ordered && Number.isSafeInteger(token.start) ? token.start || 1 : undefined
          )
        case 'list_item':
          return h('li', children(token.tokens))
        case 'checkbox':
          return token.checked ? '☑ ' : '☐ '
        case 'code': {
          const pre = h('pre', [h('code', token.text)])
          if (token.lang?.trim().toLowerCase() === 'mermaid') pre.visual = diagramFor(token.text)
          return pre
        }
        case 'codespan':
          return h('code', token.text)
        case 'escape':
          return token.text
        case 'text':
          return token.tokens ? children(token.tokens) : token.text
        case 'table': {
          if (token.header.length * (token.rows.length + 1) > 1500) return h('pre', token.raw)
          const table = h('div', [
            h('table', [h('thead', [cells(token.header)]), h('tbody', token.rows.map(cells))])
          ])
          const plain = (c: Tokens.TableCell) => c.text.replace(/^\*\*([^*]+)\*\*$/, '$1')
          table.visual = chartFor(
            token.header.map(plain),
            token.rows.map(row => row.map(plain))
          )
          return table
        }
        default:
          return item.raw
      }
    })
  }
  try {
    return nodes(marked.lexer(text, { gfm: true, breaks: true }))
  } catch {
    return h('pre', text)
  }
}

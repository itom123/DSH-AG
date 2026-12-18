import { defineComponent, h, type VNodeChild } from 'vue'
import VisualBlock from './VisualBlock.ts'
import { markdown, type Markup } from '../markdown.ts'

function render(node: Markup): VNodeChild {
  if (!node || typeof node === 'string') return node
  if (Array.isArray(node)) return node.map(render)
  const attrs = node.tag === 'div' ? { class: 'table-scroll' } : node.start ? { start: node.start } : {}
  const content = () => h(node.tag, attrs, node.children ? [render(node.children)] : [])
  return node.visual ? h(VisualBlock, { source: node.visual }, { default: content }) : content()
}

export default defineComponent({
  name: 'MarkdownText',
  props: { text: { type: String, required: true } },
  setup(props) {
    return () => h('div', { class: 'reading' }, [render(markdown(props.text))])
  }
})

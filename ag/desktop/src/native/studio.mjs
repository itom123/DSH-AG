// Keep the existing canvas, book editor, execution map and trademark together.
// The DSH extension mounts them in isolated roots. No duplicate chat renderer.
import '../ui/reactive-language.ts'
export { setLanguage } from '../i18n.ts'
import { createApp, h } from 'vue'
import AgGlitchMark from '@brand/AgGlitchMark.vue'
import GlitchText from '@brand/GlitchText.vue'
import LaunchIdentity from '../ui/LaunchIdentity.vue'
import { useGlitchClock, glitchSign } from '@brand/glitchClock'
import 'ag-brand.css'
import '../ui/style.css'
import '../ui/visuals.css'

function mount(element, css, render) {
  const root = element.shadowRoot ?? element.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = css
  const container = document.createElement('div')
  root.replaceChildren(style, container)
  const sync = () => element.classList.toggle('dark', document.body.hasAttribute('data-ds-dark-theme'))
  sync()
  const observer = new MutationObserver(sync)
  observer.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme'] })
  const app = createApp({ render })
  app.mount(container)
  return () => {
    observer.disconnect()
    app.unmount()
    root.replaceChildren()
  }
}
// The sidebar mark, word and hero share the website clock, including pauses
// when a tab is hidden or the operating system requests reduced motion.
const Pixel = {
  setup() {
    const frame = useGlitchClock()
    return () => {
      const { phase, tick } = frame.value
      return h(
        'span',
        { class: 'ag-pixel', 'data-phase': phase },
        phase === 'ascii' ? glitchSign(tick, 0) : ''
      )
    }
  }
}
export function corner(node, css, mark) {
  return mount(node, css, () => (mark ? h(Pixel) : h(GlitchText, { text: 'AG_>' })))
}
export function logo(node, css) {
  return mount(node, css, () =>
    h('div', { class: 'ag-signature' }, [
      h(AgGlitchMark, { size: 64, label: 'AG STUDIO' }),
      h(LaunchIdentity)
    ])
  )
}

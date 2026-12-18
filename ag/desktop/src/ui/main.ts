import './strike-loader.css'
import { installStrikeMotion } from '../native/strike-motion.mjs'
installStrikeMotion(document)
import { createApp } from 'vue'
import './reactive-language.ts'
import { setLanguage, dateLocale } from '../i18n.ts'
import 'ag-brand.css'
import '@fontsource-variable/noto-sans-sc'
import './style.css'
import './visuals.css'
import App from './App.vue'
import type { Desktop } from '../shared.ts'

declare global {
  interface Window {
    ag: Desktop
  }
}
function applyLanguage(code: unknown) {
  setLanguage(code)
  document.documentElement.lang = dateLocale()
}
async function mount() {
  window.ag.onLanguage?.(applyLanguage)
  try {
    applyLanguage(await window.ag.language?.())
  } finally {
    createApp(App).mount('#app')
  }
}
void mount()

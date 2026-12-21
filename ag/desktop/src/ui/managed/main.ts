import '../strike-loader.css'
import { installStrikeMotion } from '../../native/strike-motion.mjs'
installStrikeMotion(document)
import { createApp } from 'vue'
import '../reactive-language.ts'
import { setLanguage, dateLocale } from '../../i18n.ts'
import 'ag-brand.css'
import '@fontsource-variable/noto-sans-sc'
import '../style.css'
import ManagedShell from './ManagedShell.vue'
import type { ManagedBridge } from '../../managed-desktop.ts'

declare global {
  interface Window {
    employee: ManagedBridge
    employeeLanguage: {
      mac: boolean
      closePreference?: (value?: 'ask' | 'background' | 'quit') => Promise<'ask' | 'background' | 'quit'>
      choose(code?: 'en' | 'zh'): Promise<string>
      watch(fn: (code: string) => void): void
    }
  }
}
function apply(code: unknown) {
  setLanguage(code)
  document.documentElement.lang = dateLocale()
}
window.employeeLanguage.watch(apply)
void window.employeeLanguage
  .choose()
  .then(apply, () => apply(navigator.language))
  .finally(() => {
    createApp(ManagedShell).mount('#app')
  })

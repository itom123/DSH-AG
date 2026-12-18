import { shallowRef } from 'vue'
import { language, onLanguageChange, trackLanguage } from '../i18n.ts'

export const uiLanguage = shallowRef(language())
trackLanguage(() => uiLanguage.value)
onLanguageChange(() => {
  uiLanguage.value = language()
})

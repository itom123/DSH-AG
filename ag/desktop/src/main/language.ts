import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { language, setLanguage } from '../i18n.ts'

let preference: string | undefined
let explicit = false

export function initialiseLanguage(folder: string, locale: string) {
  preference = join(folder, 'ag-language')
  let saved: string | undefined
  try {
    saved = readFileSync(preference, 'utf8').trim()
  } catch {
    /* First launch */
  }
  explicit = saved === 'zh' || saved === 'en'
  setLanguage(explicit ? saved : /^zh(?:-|$)/i.test(locale) ? 'zh' : 'en')
}
export const languageState = () => ({ code: language(), explicit })
export function chooseLanguage(value: unknown) {
  if (value !== 'zh' && value !== 'en') throw Error('Unsupported language')
  if (!explicit || value !== language()) {
    if (preference) writeFileSync(preference, value, { mode: 0o600 })
    explicit = true
    setLanguage(value)
  }
  return languageState()
}

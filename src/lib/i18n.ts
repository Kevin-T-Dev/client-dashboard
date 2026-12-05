import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'
import { zh } from '@/locales/zh-CN'

/** The dashboard is Chinese-only. Older builds saved a language choice here; it is no longer read. */
const OLD_STORAGE_KEYS = ['client-dashboard-lang', 'kelly-lang']

void i18n.use(initReactI18next).init({
  resources: { 'zh-CN': { translation: zh } },
  lng: 'zh-CN',
  fallbackLng: 'zh-CN',
  interpolation: { escapeValue: false },
})

document.documentElement.lang = 'zh-CN'
try {
  for (const key of OLD_STORAGE_KEYS) localStorage.removeItem(key)
} catch {
  /* private mode */
}

export default i18n

import i18n from '@/lib/i18n'

/** BCP-47 tag the browser's speech engines expect for the app's current language. */
export function speechLang(): string {
  return i18n.language.startsWith('zh') ? 'zh-CN' : 'en-US'
}

export function canSpeak(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window
}

/**
 * Chrome fills the voice list asynchronously, so the first call can return nothing.
 * Wait for `voiceschanged`, but give up after a second and let the browser pick a default.
 */
function loadVoices(): Promise<SpeechSynthesisVoice[]> {
  const voices = speechSynthesis.getVoices()
  if (voices.length) return Promise.resolve(voices)
  return new Promise((resolve) => {
    const done = () => {
      speechSynthesis.removeEventListener('voiceschanged', done)
      resolve(speechSynthesis.getVoices())
    }
    speechSynthesis.addEventListener('voiceschanged', done)
    setTimeout(done, 1000)
  })
}

/** Prefer a voice that matches the language exactly, then one for the same base language. */
function pickVoice(voices: SpeechSynthesisVoice[], lang: string): SpeechSynthesisVoice | null {
  const base = lang.split('-')[0]
  return (
    voices.find((v) => v.lang.replace('_', '-') === lang) ??
    voices.find((v) => v.lang.toLowerCase().startsWith(base)) ??
    null
  )
}

export interface SpeakHandlers {
  onStart?: () => void
  onEnd?: () => void
}

/**
 * Read text aloud with the device's own voices. Free, and nothing leaves the device.
 * Browsers only allow this after the user has tapped something on the page.
 */
export async function speak(text: string, { onStart, onEnd }: SpeakHandlers = {}): Promise<void> {
  if (!canSpeak()) {
    onEnd?.()
    return
  }
  speechSynthesis.cancel()
  const lang = speechLang()
  const utterance = new SpeechSynthesisUtterance(text)
  utterance.lang = lang
  utterance.voice = pickVoice(await loadVoices(), lang)
  utterance.rate = 1
  utterance.onstart = () => onStart?.()
  utterance.onend = () => onEnd?.()
  utterance.onerror = () => onEnd?.()
  speechSynthesis.speak(utterance)
}

export function stopSpeaking(): void {
  if (canSpeak()) speechSynthesis.cancel()
}

/** The dashboard is Chinese-only, so speech in and out is Mandarin (Simplified Chinese). */
export function speechLang(): string {
  return 'zh-CN'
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
 * iPhone and iPad only allow speech that starts during a tap. Call this inside the tap that opens the
 * assistant: speaking a silent, empty line there "unlocks" speech for the rest of the visit, so the
 * daily brief can play a moment later, after it has been built.
 */
export function unlockSpeech(): void {
  if (!canSpeak()) return
  try {
    const silent = new SpeechSynthesisUtterance(' ')
    silent.volume = 0
    speechSynthesis.speak(silent)
  } catch {
    // Nothing to unlock on this browser.
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Read text aloud with the device's own voices. Free, and nothing leaves the device.
 * Some browsers (notably on iPhone) silently refuse to speak and never fire any event, so two
 * watchdogs make sure `onEnd` always runs: one if speech hasn't started within 2.5 s, and one after
 * the longest the text could reasonably take. Without them the assistant would stay on "请稍等…".
 */
export async function speak(text: string, { onStart, onEnd }: SpeakHandlers = {}): Promise<void> {
  if (!canSpeak()) {
    onEnd?.()
    return
  }
  let finished = false
  let started = false
  const timers: ReturnType<typeof setTimeout>[] = []
  const finish = () => {
    if (finished) return
    finished = true
    timers.forEach(clearTimeout)
    onEnd?.()
  }

  speechSynthesis.cancel()
  // Safari can drop an utterance queued in the same moment as cancel(); a short pause avoids that.
  await sleep(60)
  const lang = speechLang()
  const utterance = new SpeechSynthesisUtterance(text)
  utterance.lang = lang
  utterance.voice = pickVoice(await loadVoices(), lang)
  utterance.rate = 1
  utterance.onstart = () => {
    started = true
    onStart?.()
  }
  utterance.onend = finish
  utterance.onerror = finish
  speechSynthesis.speak(utterance)

  timers.push(
    setTimeout(() => {
      if (!started && !speechSynthesis.speaking) {
        speechSynthesis.cancel()
        finish()
      }
    }, 2500),
    // About 4 Chinese characters a second, plus slack; ends a voice that never reports finishing.
    setTimeout(finish, 5000 + text.length * 350),
  )
}

export function stopSpeaking(): void {
  if (canSpeak()) speechSynthesis.cancel()
}

import { useCallback, useEffect, useRef, useState } from 'react'
import { speechLang } from './speech'

/** The parts of the Web Speech API used here; TypeScript's DOM types don't ship them everywhere. */
interface Recognition {
  lang: string
  interimResults: boolean
  continuous: boolean
  start(): void
  stop(): void
  abort(): void
  onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null
  onerror: ((e: { error: string }) => void) | null
  onend: (() => void) | null
}

type RecognitionCtor = new () => Recognition

function recognitionCtor(): RecognitionCtor | null {
  if (typeof window === 'undefined') return null
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null
}

export type SpeechInputError = 'blocked' | 'failed'

/**
 * Speech-to-text in the browser. Chrome, Edge and Safari support it; Firefox doesn't, so
 * callers keep a text box. Recognition stops by itself after a pause in speech.
 */
export function useSpeechInput() {
  const supported = recognitionCtor() !== null
  const [listening, setListening] = useState(false)
  const [interim, setInterim] = useState('')
  const recRef = useRef<Recognition | null>(null)

  /** Resolves with what was heard ('' if nothing), or rejects with a SpeechInputError. */
  const listen = useCallback((): Promise<string> => {
    const Ctor = recognitionCtor()
    if (!Ctor) return Promise.reject<string>('failed' satisfies SpeechInputError)
    recRef.current?.abort()

    return new Promise<string>((resolve, reject) => {
      const rec = new Ctor()
      recRef.current = rec
      rec.lang = speechLang()
      rec.interimResults = true
      rec.continuous = false
      let finalText = ''
      let failed: SpeechInputError | null = null

      rec.onresult = (e) => {
        let live = ''
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const result = e.results[i]
          if (result.isFinal) finalText += result[0].transcript
          else live += result[0].transcript
        }
        setInterim(finalText + live)
      }
      rec.onerror = (e) => {
        // 'no-speech' and 'aborted' just mean nothing was said; treat them as an empty result.
        if (e.error === 'not-allowed' || e.error === 'service-not-allowed') failed = 'blocked'
        else if (e.error !== 'no-speech' && e.error !== 'aborted') failed = 'failed'
      }
      rec.onend = () => {
        setListening(false)
        setInterim('')
        if (recRef.current === rec) recRef.current = null
        if (failed) reject(failed)
        else resolve(finalText.trim())
      }

      setListening(true)
      try {
        rec.start()
      } catch {
        setListening(false)
        reject('failed' satisfies SpeechInputError)
      }
    })
  }, [])

  /** Stop listening now and keep what was heard so far. */
  const stop = useCallback(() => recRef.current?.stop(), [])

  useEffect(() => () => recRef.current?.abort(), [])

  return { supported, listening, interim, listen, stop }
}

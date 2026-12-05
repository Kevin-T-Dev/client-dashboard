import {
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  PhoneOff,
  Play,
  SendHorizontal,
  Square,
  Video,
  VideoOff,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { useUserName } from '@/auth/AuthProvider'
import { cn } from '@/lib/cn'
import { ChatError, chatAvailable, sendChat, wakeServer, type ChatMessage } from './api'
import { Avatar, type Mood } from './Avatar'
import { briefPending, buildBrief, buildContext, markBriefHeard, type ItemRef } from './brief'
import { ScheduleCards } from './ScheduleCards'
import { canSpeak, speak, stopSpeaking } from './speech'
import { useSpeechInput, type SpeechInputError } from './useSpeechInput'

type View = 'closed' | 'panel' | 'call'

interface ThreadItem extends ChatMessage {
  id: number
  /** Error notices are shown in the thread but never sent back to the AI. */
  error?: boolean
  /** Sessions, appointments or tasks to show as cards under the message. */
  cards?: ItemRef[]
}

/** Front camera preview for the call view. Shown on this device only; nothing is recorded or sent. */
function CameraTile({ on }: { on: boolean }) {
  const { t } = useTranslation()
  const videoRef = useRef<HTMLVideoElement>(null)
  const [error, setError] = useState(false)

  useEffect(() => {
    if (!on) return
    let stream: MediaStream | null = null
    let cancelled = false
    setError(false)
    navigator.mediaDevices
      ?.getUserMedia({ video: { facingMode: 'user' }, audio: false })
      .then((s) => {
        if (cancelled) return s.getTracks().forEach((track) => track.stop())
        stream = s
        if (videoRef.current) videoRef.current.srcObject = s
      })
      .catch(() => setError(true))
    return () => {
      cancelled = true
      stream?.getTracks().forEach((track) => track.stop())
    }
  }, [on])

  if (!on || error) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-sm text-stone-400">
        <VideoOff size={28} />
        {error ? t('assistant.cameraBlocked') : t('assistant.cameraOff')}
      </div>
    )
  }
  return <video ref={videoRef} autoPlay playsInline muted className="h-full w-full -scale-x-100 object-cover" />
}

let nextId = 1

/**
 * Floating assistant: a bubble on every page that opens a chat panel, or a full-screen
 * video-call view. It reads today's brief aloud and answers by voice through the assistant server.
 */
export function AssistantBubble() {
  const { t, i18n } = useTranslation()
  const name = useUserName()
  const speech = useSpeechInput()
  const { stop: stopListening } = speech
  const [view, setView] = useState<View>('closed')
  const [mood, setMood] = useState<Mood>('idle')
  const [thread, setThread] = useState<ThreadItem[]>([])
  const [draft, setDraft] = useState('')
  const [pending, setPending] = useState(briefPending)
  const [camera, setCamera] = useState(true)
  const listRef = useRef<HTMLDivElement>(null)
  const askingRef = useRef(false)
  const chat = chatAvailable()

  const push = useCallback((item: Omit<ThreadItem, 'id'>) => {
    setThread((items) => [...items, { ...item, id: nextId++ }])
  }, [])

  const say = useCallback(async (text: string) => {
    if (!canSpeak()) return setMood('idle')
    await speak(text, { onStart: () => setMood('speaking'), onEnd: () => setMood('idle') })
  }, [])

  const stop = useCallback(() => {
    stopSpeaking()
    stopListening()
    setMood('idle')
  }, [stopListening])

  const playBrief = useCallback(async () => {
    stopSpeaking()
    setMood('thinking')
    const brief = await buildBrief(name || undefined)
    markBriefHeard()
    setPending(false)
    setThread((items) =>
      items[items.length - 1]?.text === brief.text
        ? items
        : [...items, { role: 'assistant', text: brief.text, cards: brief.cards, id: nextId++ }],
    )
    await say(brief.text)
  }, [name, say])

  const ask = useCallback(
    async (text: string) => {
      const question = text.trim()
      // One question at a time: a second Enter or tap while waiting would send it twice.
      if (!question || askingRef.current) return
      askingRef.current = true
      stopSpeaking()
      setDraft('')
      const history = [...thread.filter((m) => !m.error), { role: 'user' as const, text: question }]
      push({ role: 'user', text: question })
      setMood('thinking')
      try {
        const answer = await sendChat(
          history.map(({ role, text: body }) => ({ role, text: body })),
          await buildContext(),
        )
        push({ role: 'assistant', text: answer.reply, cards: answer.cards })
        await say(answer.reply)
      } catch (err) {
        const code = err instanceof ChatError ? err.code : 'failed'
        push({ role: 'assistant', text: t(`assistant.errors.${code}`), error: true })
        setMood('idle')
      } finally {
        askingRef.current = false
      }
    },
    [thread, push, say, t],
  )

  const toggleMic = useCallback(async () => {
    if (speech.listening) return speech.stop()
    stopSpeaking()
    setMood('listening')
    try {
      const heard = await speech.listen()
      if (heard) await ask(heard)
      else {
        // Nothing came through: say so, so a muted or wrong microphone is easy to spot.
        push({ role: 'assistant', text: t('assistant.errors.noSpeech'), error: true })
        setMood('idle')
      }
    } catch (err) {
      const code = (err as SpeechInputError) === 'blocked' ? 'micBlocked' : 'micFailed'
      push({ role: 'assistant', text: t(`assistant.errors.${code}`), error: true })
      setMood('idle')
    }
  }, [speech, ask, push, t])

  const close = useCallback(() => {
    stop()
    setView('closed')
  }, [stop])

  // Opening is a tap, which is what lets the browser play sound. Play the brief once a day.
  const open = () => {
    setView('panel')
    if (pending) void playBrief()
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    void ask(draft)
  }

  // Wake the server when the dashboard opens, so the first question doesn't wait a minute.
  useEffect(() => {
    if (chat) wakeServer()
  }, [chat])

  // A language switch would leave the voice mid-sentence in the old language.
  useEffect(() => {
    stopSpeaking()
    setMood('idle')
  }, [i18n.language])

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' })
  }, [thread, speech.interim])

  useEffect(() => {
    if (view === 'closed') return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [view, close])

  // Stop talking if the shell unmounts (sign-out).
  useEffect(() => stopSpeaking, [])

  const status = t(`assistant.mood.${mood}`)
  const busy = mood !== 'idle'
  const initial = (name.trim()[0] ?? 'K').toUpperCase()
  const lastReply = [...thread].reverse().find((m) => m.role === 'assistant')?.text
  const micLabel = speech.listening ? t('assistant.micStop') : t('assistant.mic')

  const iconButton =
    'flex size-8 items-center justify-center rounded-lg text-stone-500 hover:bg-stone-100 hover:text-stone-900'
  const roundButton = 'flex size-14 items-center justify-center rounded-full bg-white/15 backdrop-blur hover:bg-white/25'

  if (view === 'call') {
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('assistant.title')}
        className="fixed inset-0 z-50 grid grid-rows-2 bg-stone-950 text-white"
      >
        <div className="relative flex flex-col items-center justify-center gap-4 bg-gradient-to-b from-brand-100 to-brand-200 px-6 pt-[env(safe-area-inset-top)]">
          <Avatar mood={mood} initial={initial} className="size-40 sm:size-52" />
          <p className="line-clamp-4 min-h-10 max-w-md text-center text-sm font-medium text-brand-900" aria-live="polite">
            {speech.interim || (mood === 'thinking' || mood === 'listening' ? status : lastReply ?? status)}
          </p>
          <button
            type="button"
            onClick={() => setView('panel')}
            aria-label={t('assistant.minimize')}
            title={t('assistant.minimize')}
            className="absolute top-[max(1rem,env(safe-area-inset-top))] right-4 flex size-10 items-center justify-center rounded-full bg-white/70 text-stone-700 hover:bg-white"
          >
            <Minimize2 size={18} />
          </button>
        </div>
        <div className="relative overflow-hidden">
          <CameraTile on={camera} />
          <div className="absolute inset-x-0 bottom-0 flex items-center justify-center gap-4 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
            {chat && speech.supported && (
              <button
                type="button"
                onClick={() => void toggleMic()}
                aria-label={micLabel}
                aria-pressed={speech.listening}
                className={cn(roundButton, speech.listening && 'bg-emerald-500 hover:bg-emerald-600')}
              >
                {speech.listening ? <MicOff size={20} /> : <Mic size={20} />}
              </button>
            )}
            <button
              type="button"
              onClick={() => (busy ? stop() : void playBrief())}
              aria-label={busy ? t('assistant.stop') : t('assistant.playBrief')}
              className={roundButton}
            >
              {busy ? <Square size={20} /> : <Play size={20} />}
            </button>
            <button
              type="button"
              onClick={() => setCamera((c) => !c)}
              aria-label={camera ? t('assistant.cameraOffAction') : t('assistant.cameraOnAction')}
              className={roundButton}
            >
              {camera ? <Video size={20} /> : <VideoOff size={20} />}
            </button>
            <button
              type="button"
              onClick={close}
              aria-label={t('assistant.end')}
              className="flex size-14 items-center justify-center rounded-full bg-red-600 hover:bg-red-700"
            >
              <PhoneOff size={20} />
            </button>
          </div>
        </div>
      </div>
    )
  }

  if (view === 'panel') {
    return (
      <div
        role="dialog"
        aria-label={t('assistant.title')}
        className="animate-fade-in fixed inset-x-3 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-40 flex max-h-[calc(100dvh-7rem)] flex-col overflow-hidden rounded-2xl border border-brand-100 bg-white shadow-xl shadow-brand-200/50 md:inset-x-auto md:right-6 md:bottom-6 md:max-h-[min(44rem,calc(100dvh-3rem))] md:w-[26rem]"
      >
        <div className="flex items-center gap-3 border-b border-brand-50 px-3 py-2.5">
          <Avatar mood={mood} initial={initial} className="size-12 shrink-0" />
          <div className="min-w-0 flex-1 leading-tight">
            <div className="truncate text-sm font-semibold text-stone-900">{t('assistant.title')}</div>
            <div className="truncate text-xs text-stone-500" aria-live="polite">
              {status}
            </div>
          </div>
          <button
            type="button"
            onClick={() => (busy ? stop() : void playBrief())}
            aria-label={busy ? t('assistant.stop') : t('assistant.playBrief')}
            title={busy ? t('assistant.stop') : t('assistant.playBrief')}
            className={iconButton}
          >
            {busy ? <Square size={15} /> : <Play size={15} />}
          </button>
          <button
            type="button"
            onClick={() => setView('call')}
            aria-label={t('assistant.expand')}
            title={t('assistant.expand')}
            className={iconButton}
          >
            <Maximize2 size={15} />
          </button>
          <button type="button" onClick={close} aria-label={t('common.close')} title={t('common.close')} className={iconButton}>
            <X size={16} />
          </button>
        </div>

        <div ref={listRef} className="min-h-32 flex-1 space-y-2 overflow-y-auto px-3 py-3 text-sm">
          {thread.length === 0 && (
            <p className="px-1 text-stone-400">{chat ? t('assistant.chatHint') : t('assistant.briefHint')}</p>
          )}
          {thread.map((m) => (
            <div key={m.id} className="space-y-2">
              <div
                className={cn(
                  'w-fit max-w-[85%] rounded-2xl px-3 py-2 whitespace-pre-wrap',
                  m.role === 'user'
                    ? 'ml-auto rounded-br-md bg-brand-600 text-white'
                    : m.error
                      ? 'rounded-bl-md bg-amber-50 text-amber-800'
                      : 'rounded-bl-md bg-stone-100 text-stone-800',
                )}
              >
                {m.text}
              </div>
              {m.cards && m.cards.length > 0 && <ScheduleCards items={m.cards} />}
            </div>
          ))}
          {speech.interim && (
            <div className="ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-md bg-brand-100 px-3 py-2 text-brand-800 italic">
              {speech.interim}
            </div>
          )}
          {mood === 'thinking' && (
            <div className="w-fit rounded-2xl rounded-bl-md bg-stone-100 px-3 py-2 text-stone-400">…</div>
          )}
          {!canSpeak() && <p className="px-1 text-xs text-amber-700">{t('assistant.noVoice')}</p>}
        </div>

        {chat ? (
          <form onSubmit={submit} className="flex items-center gap-2 border-t border-brand-50 p-2.5">
            <input
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={speech.supported ? t('assistant.placeholder') : t('assistant.placeholderNoMic')}
              maxLength={1000}
              enterKeyHint="send"
              className="h-10 min-w-0 flex-1 rounded-xl border border-stone-200 bg-stone-50 px-3 text-sm outline-none focus:border-brand-300 focus:bg-white focus:ring-2 focus:ring-brand-100"
            />
            {draft.trim() ? (
              <button
                type="submit"
                disabled={mood === 'thinking'}
                aria-label={t('assistant.send')}
                title={t('assistant.send')}
                className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-brand-600 text-white hover:bg-brand-700"
              >
                <SendHorizontal size={17} />
              </button>
            ) : (
              speech.supported && (
                <button
                  type="button"
                  onClick={() => void toggleMic()}
                  disabled={mood === 'thinking'}
                  aria-label={micLabel}
                  title={micLabel}
                  aria-pressed={speech.listening}
                  className={cn(
                    'flex size-10 shrink-0 items-center justify-center rounded-xl text-white disabled:opacity-50',
                    speech.listening ? 'animate-pulse bg-emerald-500' : 'bg-brand-600 hover:bg-brand-700',
                  )}
                >
                  {speech.listening ? <MicOff size={17} /> : <Mic size={17} />}
                </button>
              )
            )}
          </form>
        ) : null}
      </div>
    )
  }

  return (
    <button
      type="button"
      onClick={open}
      aria-label={pending ? t('assistant.openWithBrief') : t('assistant.open')}
      title={t('assistant.title')}
      className="fixed right-4 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-40 rounded-full shadow-lg shadow-brand-300/60 ring-2 ring-white transition-transform hover:scale-105 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 md:right-6 md:bottom-6"
    >
      <Avatar mood="idle" initial={initial} className="size-14" />
      {pending && (
        <span aria-hidden className="absolute top-0 right-0 size-3.5 rounded-full bg-red-500 ring-2 ring-white" />
      )}
    </button>
  )
}

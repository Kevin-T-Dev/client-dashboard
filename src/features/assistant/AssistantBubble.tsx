import { Maximize2, Minimize2, PhoneOff, Play, Square, Video, VideoOff, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useUserName } from '@/auth/AuthProvider'
import { Button } from '@/components/ui/Button'
import { cn } from '@/lib/cn'
import { Avatar, type Mood } from './Avatar'
import { briefPending, buildBrief, markBriefHeard, type Brief } from './brief'
import { canSpeak, speak, stopSpeaking } from './speech'

type View = 'closed' | 'panel' | 'call'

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

/**
 * Floating assistant: a bubble on every page that opens a panel, or a full-screen
 * video-call view. Phase 1 reads today's brief aloud; voice chat comes next.
 */
export function AssistantBubble() {
  const { t, i18n } = useTranslation()
  const name = useUserName()
  const [view, setView] = useState<View>('closed')
  const [mood, setMood] = useState<Mood>('idle')
  const [brief, setBrief] = useState<Brief | null>(null)
  const [pending, setPending] = useState(briefPending)
  const [camera, setCamera] = useState(true)

  const playBrief = useCallback(async () => {
    setMood('thinking')
    const next = await buildBrief(name || undefined)
    setBrief(next)
    markBriefHeard()
    setPending(false)
    if (!canSpeak()) return setMood('idle')
    await speak(next.text, { onStart: () => setMood('speaking'), onEnd: () => setMood('idle') })
  }, [name])

  const stop = useCallback(() => {
    stopSpeaking()
    setMood('idle')
  }, [])

  const close = useCallback(() => {
    stop()
    setView('closed')
  }, [stop])

  // Opening is a tap, which is what lets the browser play sound. Play the brief once a day.
  const open = () => {
    setView('panel')
    if (pending) void playBrief()
  }

  // A language switch makes the old brief stale; rebuild it next time it plays.
  useEffect(() => {
    stop()
    setBrief(null)
  }, [i18n.language, stop])

  useEffect(() => {
    if (view === 'closed') return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [view, close])

  // Stop talking if the shell unmounts (sign-out).
  useEffect(() => stopSpeaking, [])

  const status = t(`assistant.mood.${mood}`)
  const speaking = mood === 'speaking' || mood === 'thinking'
  const initial = (name.trim()[0] ?? 'K').toUpperCase()

  const playButton = (
    <Button
      variant={speaking ? 'secondary' : 'primary'}
      leadingIcon={speaking ? <Square size={14} /> : <Play size={14} />}
      onClick={() => (speaking ? stop() : void playBrief())}
      className="flex-1"
    >
      {speaking ? t('assistant.stop') : t('assistant.playBrief')}
    </Button>
  )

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
          <p className="min-h-10 max-w-md text-center text-sm font-medium text-brand-900">
            {brief?.lines.join(' ') ?? status}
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
            <button
              type="button"
              onClick={() => (speaking ? stop() : void playBrief())}
              aria-label={speaking ? t('assistant.stop') : t('assistant.playBrief')}
              className="flex size-14 items-center justify-center rounded-full bg-white/15 backdrop-blur hover:bg-white/25"
            >
              {speaking ? <Square size={20} /> : <Play size={20} />}
            </button>
            <button
              type="button"
              onClick={() => setCamera((c) => !c)}
              aria-label={camera ? t('assistant.cameraOffAction') : t('assistant.cameraOnAction')}
              className="flex size-14 items-center justify-center rounded-full bg-white/15 backdrop-blur hover:bg-white/25"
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
        className="animate-fade-in fixed inset-x-3 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-40 flex flex-col overflow-hidden rounded-2xl border border-brand-100 bg-white shadow-xl shadow-brand-200/50 md:inset-x-auto md:right-6 md:bottom-6 md:w-80"
      >
        <div className="flex items-center justify-between px-4 pt-3">
          <span className="text-sm font-semibold text-stone-900">{t('assistant.title')}</span>
          <div className="flex gap-1">
            <button
              type="button"
              onClick={() => setView('call')}
              aria-label={t('assistant.expand')}
              title={t('assistant.expand')}
              className="flex size-8 items-center justify-center rounded-lg text-stone-500 hover:bg-stone-100 hover:text-stone-900"
            >
              <Maximize2 size={16} />
            </button>
            <button
              type="button"
              onClick={close}
              aria-label={t('common.close')}
              title={t('common.close')}
              className="flex size-8 items-center justify-center rounded-lg text-stone-500 hover:bg-stone-100 hover:text-stone-900"
            >
              <X size={16} />
            </button>
          </div>
        </div>
        <div className="flex flex-col items-center gap-2 border-b border-brand-50 px-4 pt-2 pb-4">
          <Avatar mood={mood} initial={initial} className="size-28" />
          <span className="text-xs text-stone-500" aria-live="polite">
            {status}
          </span>
        </div>
        <div className="max-h-48 min-h-20 space-y-1.5 overflow-y-auto px-4 py-3 text-sm text-stone-700">
          {brief ? (
            brief.lines.map((line, i) => <p key={i}>{line}</p>)
          ) : (
            <p className="text-stone-400">{t('assistant.briefHint')}</p>
          )}
          {!canSpeak() && <p className="text-xs text-amber-700">{t('assistant.noVoice')}</p>}
        </div>
        <div className="flex gap-2 border-t border-brand-50 p-3">{playButton}</div>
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
        <span
          aria-hidden
          className={cn('absolute top-0 right-0 size-3.5 rounded-full bg-red-500 ring-2 ring-white')}
        />
      )}
    </button>
  )
}

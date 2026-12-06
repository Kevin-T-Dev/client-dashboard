import {
  CircleAlert,
  CircleCheck,
  Mic,
  MicOff,
  Pencil,
  Play,
  RotateCcw,
  SendHorizontal,
  Trash2,
  Undo2,
  Square,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { useUserName } from '@/auth/AuthProvider'
import { cn } from '@/lib/cn'
import { fmtDayLabel } from '@/lib/dates'
import { runActions, type ActionResult } from './actions'
import { ChatError, chatAvailable, sendChat, type ChatDraft, type ChatMessage } from './api'
import { Avatar, type Mood, type Reaction } from './Avatar'
import { briefPending, buildBrief, buildContext, markBriefHeard, type ItemRef } from './brief'
import { ScheduleCards } from './ScheduleCards'
import { canSpeak, speak, stopSpeaking, unlockSpeech } from './speech'
import { useSpeechInput, type SpeechInputError } from './useSpeechInput'

type View = 'closed' | 'panel'

interface ThreadItem extends ChatMessage {
  id: number
  /** Error notices are shown in the thread but never sent back to the AI. */
  error?: boolean
  /** On a failed chat: the question to send again when Kelly taps 重试. */
  retryText?: string
  /** Sessions, appointments or tasks to show as cards under the message. */
  cards?: ItemRef[]
  /** Changes made for this reply. Their undo functions live in `undoers`, keyed `${id}:${index}`. */
  changes?: {
    summary: string
    ok: boolean
    undone?: boolean
    undoing?: boolean
    /** A delete waiting for Kelly to tap 删除 or 保留. */
    pending?: boolean
    kept?: boolean
  }[]
  /** A new item still being filled in when this reply was given (shown while it is the current one). */
  draft?: ChatDraft
  draftCancelled?: boolean
}

/** The details collected so far for a new item, as short chips: "12月12日 周六", "09:00", "晨练"… */
function draftChips(draft: ChatDraft, t: (key: string) => string): string[] {
  const a = draft.action
  return [
    a.date && fmtDayLabel(a.date),
    a.time && (a.durationMinutes ? `${a.time} · ${a.durationMinutes} 分钟` : a.time),
    a.title,
    a.studentName,
    a.provider,
    a.location,
    a.skipped?.includes('location') && t('assistant.draft.noLocation'),
  ].filter((chip): chip is string => !!chip)
}

let nextId = 1

/** Removes a failed error notice and the question just before it, so a retry doesn't show it twice. */
const TIP_KEY = 'assistant.tipShown'

/** The greeting bubble beside the button shows once per browser session. */
function tipShown(): boolean {
  try {
    return sessionStorage.getItem(TIP_KEY) === '1'
  } catch {
    return false
  }
}

function dropFailed(items: ThreadItem[], errorId: number): ThreadItem[] {
  const i = items.findIndex((m) => m.id === errorId)
  if (i < 0) return items
  const start = i > 0 && items[i - 1].role === 'user' ? i - 1 : i
  return [...items.slice(0, start), ...items.slice(i + 1)]
}

/**
 * Floating assistant: a bubble on every page that opens a chat panel. It reads today's brief aloud and answers by voice through the assistant server.
 */
export function AssistantBubble() {
  const { t } = useTranslation()
  const name = useUserName()
  const speech = useSpeechInput()
  const { stop: stopListening } = speech
  const [view, setView] = useState<View>('closed')
  const [mood, setMood] = useState<Mood>('idle')
  // A short expression after something happens: happy after a change, sorry after an error,
  // asking while a delete waits for her tap or when the AI asks her a question.
  const [reaction, setReaction] = useState<Reaction | null>(null)
  const reactionTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const react = useCallback((next: Reaction | null, ms = 3500) => {
    clearTimeout(reactionTimer.current)
    setReaction(next)
    if (next && ms > 0) reactionTimer.current = setTimeout(() => setReaction(null), ms)
  }, [])
  const [thread, setThread] = useState<ThreadItem[]>([])
  const [draft, setDraft] = useState('')
  const [pending, setPending] = useState(briefPending)
  const [showTip, setShowTip] = useState(() => !tipShown())
  const listRef = useRef<HTMLDivElement>(null)
  const askingRef = useRef(false)
  const undoers = useRef(new Map<string, () => Promise<void>>())
  const confirmers = useRef(new Map<string, () => Promise<ActionResult>>())
  /** The new item being filled in, sent with the next question so Kelly's answer completes it. */
  const draftRef = useRef<ChatDraft | null>(null)
  const [draftMessage, setDraftMessage] = useState<number | null>(null)
  const chat = chatAvailable()

  const push = useCallback((item: Omit<ThreadItem, 'id'>) => {
    setThread((items) => [...items, { ...item, id: nextId++ }])
  }, [])

  /** Reads text aloud; `after` is the expression to show once she has finished talking. */
  const say = useCallback(
    async (text: string, after: Reaction | null = null, afterMs?: number) => {
      const done = () => {
        setMood('idle')
        if (after) react(after, afterMs)
      }
      if (!canSpeak()) return done()
      await speak(text, { onStart: () => setMood('speaking'), onEnd: done })
    },
    [react],
  )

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
    // The brief is ready; don't leave the input locked on "请稍等…" while the voice starts (or fails to).
    setMood('idle')
    setThread((items) =>
      items[items.length - 1]?.text === brief.text
        ? items
        : [...items, { role: 'assistant', text: brief.text, cards: brief.cards, id: nextId++ }],
    )
    await say(brief.text)
  }, [name, say])

  const ask = useCallback(
    async (text: string, retryOf?: number) => {
      const question = text.trim()
      // One question at a time: a second Enter or tap while waiting would send it twice.
      if (!question || askingRef.current) return
      askingRef.current = true
      stopSpeaking()
      setDraft('')
      react(null)
      const base = retryOf ? dropFailed(thread, retryOf) : thread
      if (retryOf) setThread((items) => dropFailed(items, retryOf))
      // Past replies carry a note of the changes made (or undone), so a follow-up never repeats them.
      const history = [
        ...base
          .filter((m) => !m.error)
          .map((m) => ({
            role: m.role,
            text: m.changes?.length
              ? `${m.text}\n${m.changes.map((c) => `[${!c.ok ? 'failed' : c.pending ? 'waiting for Kelly to confirm' : c.kept ? 'Kelly chose to keep it' : c.undone ? 'undone by Kelly' : 'done'}] ${c.summary}`).join('\n')}`
              : m.text,
          })),
        { role: 'user' as const, text: question },
      ]
      push({ role: 'user', text: question })
      setMood('thinking')
      try {
        const context = await buildContext()
        const answer = await sendChat(
          history.map(({ role, text: body }) => ({ role, text: body })),
          context,
          draftRef.current,
        )
        // Apply the changes straight away; each one gets an Undo in the chat.
        const results = await runActions(answer.actions, context.refs)
        const id = nextId++
        // Keep the unfinished item (if any) for the next question; otherwise it's done or dropped.
        draftRef.current = answer.draft
        setDraftMessage(answer.draft ? id : null)
        results.forEach((r, i) => {
          if (r.undo) undoers.current.set(`${id}:${i}`, r.undo)
          if (r.confirm) confirmers.current.set(`${id}:${i}`, r.confirm)
        })
        const changed = results.flatMap((r) => (r.item ? [r.item] : []))
        const cards = [...changed, ...answer.cards].filter(
          (ref, i, all) => all.findIndex((x) => x.kind === ref.kind && x.id === ref.id) === i,
        )
        setThread((items) => [
          ...items,
          {
            id,
            role: 'assistant',
            text: answer.reply,
            cards,
            changes: results.length
              ? results.map(({ summary, ok, confirm }) => ({ summary, ok, pending: !!confirm }))
              : undefined,
            draft: answer.draft ?? undefined,
          },
        ])
        // Pick the expression for after the reply: asking while a delete waits for her tap (until she
        // answers) or when the AI asked her a question, happy after a change, sorry if changes failed.
        const pending = results.some((r) => r.confirm)
        const applied = results.some((r) => r.ok && !r.confirm)
        const failed = results.length > 0 && results.every((r) => !r.ok)
        const asksBack = !results.length && /[?？]\s*$/.test(answer.reply)
        // Waiting on her for a delete or for missing details: keep asking until she answers.
        if (pending || answer.draft) await say(answer.reply, 'asking', 0)
        else if (applied) await say(answer.reply, 'happy')
        else if (failed) await say(answer.reply, 'sorry')
        else if (asksBack) await say(answer.reply, 'asking', 5000)
        else await say(answer.reply)
      } catch (err) {
        const code = err instanceof ChatError ? err.code : 'failed'
        // Signed-out and not-approved won't fix themselves, so only offer 重试 for the others.
        const retryable = code !== 'signed-out' && code !== 'not-approved'
        push({
          role: 'assistant',
          text: t(`assistant.errors.${code}`),
          error: true,
          retryText: retryable ? question : undefined,
        })
        setMood('idle')
        react('error')
      } finally {
        askingRef.current = false
      }
    },
    [thread, push, say, react, t],
  )

  const markChange = useCallback(
    (messageId: number, index: number, patch: Partial<NonNullable<ThreadItem['changes']>[number]>) =>
      setThread((items) =>
        items.map((m) =>
          m.id === messageId && m.changes
            ? { ...m, changes: m.changes.map((c, i) => (i === index ? { ...c, ...patch } : c)) }
            : m,
        ),
      ),
    [],
  )

  /** Kelly tapped 删除 on a proposed delete: delete now, then offer Undo like any other change. */
  const confirmDelete = useCallback(
    async (messageId: number, index: number) => {
      const key = `${messageId}:${index}`
      const fn = confirmers.current.get(key)
      if (!fn) return
      confirmers.current.delete(key)
      markChange(messageId, index, { undoing: true })
      try {
        const result = await fn()
        if (result.undo) undoers.current.set(key, result.undo)
        markChange(messageId, index, { summary: result.summary, ok: result.ok, pending: false, undoing: false })
        react(result.ok ? 'happy' : 'sorry')
      } catch (err) {
        console.error('Delete failed', err)
        markChange(messageId, index, { summary: t('assistant.actions.failed'), ok: false, pending: false, undoing: false })
        react('sorry')
      }
    },
    [markChange, react, t],
  )

  /** Kelly tapped 取消 on an item being filled in: forget it, so her next message starts fresh. */
  const cancelDraft = useCallback(
    (messageId: number) => {
      draftRef.current = null
      setDraftMessage(null)
      setThread((items) => items.map((m) => (m.id === messageId ? { ...m, draftCancelled: true } : m)))
      react(null)
    },
    [react],
  )

  const keep = useCallback(
    (messageId: number, index: number) => {
      confirmers.current.delete(`${messageId}:${index}`)
      markChange(messageId, index, { pending: false, kept: true })
      react(null)
    },
    [markChange, react],
  )

  const undo = useCallback(async (messageId: number, index: number) => {
    const key = `${messageId}:${index}`
    const fn = undoers.current.get(key)
    if (!fn) return
    const mark = (patch: { undone?: boolean; undoing?: boolean }) => markChange(messageId, index, patch)
    mark({ undoing: true })
    try {
      await fn()
      undoers.current.delete(key)
      mark({ undone: true, undoing: false })
    } catch (err) {
      console.error('Undo failed', err)
      mark({ undoing: false })
    }
  }, [markChange])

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
        react('error')
      }
    } catch (err) {
      const code = (err as SpeechInputError) === 'blocked' ? 'micBlocked' : 'micFailed'
      push({ role: 'assistant', text: t(`assistant.errors.${code}`), error: true })
      setMood('idle')
      react('error')
    }
  }, [speech, ask, push, react, t])

  const close = useCallback(() => {
    stop()
    setView('closed')
  }, [stop])

  // Opening is a tap, which is what lets the browser play sound. Play the brief once a day.
  const open = () => {
    // Must run inside this tap, or iPhones won't let the brief be read aloud.
    unlockSpeech()
    setShowTip(false)
    setView('panel')
    if (pending) void playBrief()
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    void ask(draft)
  }

  // Show the greeting bubble for a few seconds, then remember it for this session.
  useEffect(() => {
    if (!showTip) return
    try {
      sessionStorage.setItem(TIP_KEY, '1')
    } catch {
      // Storage unavailable: the bubble may show again next load, which is harmless.
    }
    const id = setTimeout(() => setShowTip(false), 8000)
    return () => clearTimeout(id)
  }, [showTip])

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
  useEffect(
    () => () => {
      stopSpeaking()
      clearTimeout(reactionTimer.current)
    },
    [],
  )

  const status = t(`assistant.mood.${mood}`)
  const busy = mood !== 'idle'
  const initial = (name.trim()[0] ?? 'K').toUpperCase()
  const micLabel = speech.listening ? t('assistant.micStop') : t('assistant.mic')

  const iconButton =
    'flex size-8 items-center justify-center rounded-lg text-stone-500 hover:bg-stone-100 hover:text-stone-900'

  if (view === 'panel') {
    return (
      <div
        role="dialog"
        aria-label={t('assistant.title')}
        className="animate-fade-in fixed inset-x-3 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-40 flex max-h-[calc(100dvh-7rem)] flex-col overflow-hidden rounded-2xl border border-brand-100 bg-white shadow-xl shadow-brand-200/50 md:inset-x-auto md:right-6 md:bottom-6 md:max-h-[min(44rem,calc(100dvh-3rem))] md:w-[26rem]"
      >
        {/* The avatar is the star: big, centred on a soft pink band, with her status underneath. */}
        <div className="relative flex shrink-0 flex-col items-center gap-1.5 border-b border-brand-100 bg-gradient-to-b from-brand-100 via-brand-50 to-white px-3 pt-4 pb-3">
          <Avatar
            mood={mood}
            reaction={reaction}
            initial={initial}
            className="size-28 shadow-lg ring-4 ring-white shadow-brand-300/50 md:size-32"
          />
          <div className="text-center leading-tight">
            <div className="text-sm font-semibold text-stone-900">{t('assistant.title')}</div>
            <div className="text-xs text-stone-500" aria-live="polite">
              {status}
            </div>
          </div>
          <div className="absolute top-2 right-2 flex gap-1">
            <button
              type="button"
              onClick={() => (busy ? stop() : void playBrief())}
              aria-label={busy ? t('assistant.stop') : t('assistant.playBrief')}
              title={busy ? t('assistant.stop') : t('assistant.playBrief')}
              className={iconButton}
            >
              {busy ? <Square size={15} /> : <Play size={15} />}
            </button>
            <button type="button" onClick={close} aria-label={t('common.close')} title={t('common.close')} className={iconButton}>
              <X size={16} />
            </button>
          </div>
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
                {m.retryText && (
                  <button
                    type="button"
                    disabled={mood === 'thinking'}
                    onClick={() => void ask(m.retryText!, m.id)}
                    className="mt-1.5 flex items-center gap-1 rounded-lg bg-amber-100 px-2 py-1 text-xs font-medium text-amber-900 hover:bg-amber-200 disabled:opacity-50"
                  >
                    <RotateCcw size={12} aria-hidden />
                    {t('assistant.retry')}
                  </button>
                )}
              </div>
              {m.changes && (
                <ul className="space-y-1.5">
                  {m.changes.map((c, i) => (
                    <li
                      key={i}
                      className={cn(
                        'flex flex-wrap items-center gap-2 rounded-xl border px-2.5 py-1.5 text-[13px]',
                        c.pending
                          ? 'border-red-200 bg-red-50 text-red-800'
                          : !c.ok
                            ? 'border-amber-200 bg-amber-50 text-amber-800'
                            : c.undone || c.kept
                              ? 'border-stone-200 bg-stone-50 text-stone-400'
                              : 'border-emerald-200 bg-emerald-50 text-emerald-800',
                      )}
                    >
                      {c.pending ? (
                        <Trash2 size={15} className="shrink-0" aria-hidden />
                      ) : c.ok ? (
                        <CircleCheck size={15} className="shrink-0" aria-hidden />
                      ) : (
                        <CircleAlert size={15} className="shrink-0" aria-hidden />
                      )}
                      <span className={cn('min-w-0 flex-1', (c.undone || c.kept) && 'line-through')}>{c.summary}</span>
                      {c.pending ? (
                        <span className="flex shrink-0 gap-1">
                          <button
                            type="button"
                            disabled={c.undoing}
                            onClick={() => void confirmDelete(m.id, i)}
                            className="rounded-lg bg-red-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50"
                          >
                            {t('assistant.actions.delete')}
                          </button>
                          <button
                            type="button"
                            disabled={c.undoing}
                            onClick={() => keep(m.id, i)}
                            className="rounded-lg px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-100 disabled:opacity-50"
                          >
                            {t('assistant.actions.keep')}
                          </button>
                        </span>
                      ) : c.kept ? (
                        <span className="shrink-0 text-xs">{t('assistant.actions.kept')}</span>
                      ) : (
                        c.ok &&
                        (c.undone ? (
                          <span className="shrink-0 text-xs">{t('assistant.actions.undone')}</span>
                        ) : (
                          <button
                            type="button"
                            disabled={c.undoing}
                            onClick={() => void undo(m.id, i)}
                            className="flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-emerald-700 hover:bg-emerald-100 disabled:opacity-50"
                          >
                            <Undo2 size={13} aria-hidden />
                            {t('assistant.actions.undo')}
                          </button>
                        ))
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {m.draft && (m.id === draftMessage || m.draftCancelled) && (
                <div
                  className={cn(
                    'rounded-xl border border-dashed px-2.5 py-2 text-[13px]',
                    m.draftCancelled
                      ? 'border-stone-200 bg-stone-50 text-stone-400'
                      : 'border-amber-300 bg-amber-50 text-amber-900',
                  )}
                >
                  <div className="flex items-center gap-2">
                    <Pencil size={15} className="shrink-0" aria-hidden />
                    <span className={cn('min-w-0 flex-1 font-medium', m.draftCancelled && 'line-through')}>
                      {t(`assistant.draft.${m.draft.action.type}`)}
                    </span>
                    {m.draftCancelled ? (
                      <span className="shrink-0 text-xs">{t('assistant.draft.cancelled')}</span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => cancelDraft(m.id)}
                        className="shrink-0 rounded-lg px-2 py-0.5 text-xs font-medium hover:bg-amber-100"
                      >
                        {t('assistant.draft.cancel')}
                      </button>
                    )}
                  </div>
                  {draftChips(m.draft, t).length > 0 && (
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      {draftChips(m.draft, t).map((chip) => (
                        <span key={chip} className="rounded-md bg-white/80 px-1.5 py-0.5 ring-1 ring-amber-200">
                          {chip}
                        </span>
                      ))}
                    </div>
                  )}
                  {!m.draftCancelled && (
                    <p className="mt-1.5 text-xs text-amber-700">
                      {t('assistant.draft.missing', {
                        fields: m.draft.missing.map((f) => t(`assistant.fields.${f}`)).join('、'),
                      })}
                    </p>
                  )}
                </div>
              )}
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
    <div className="fixed right-4 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-40 flex items-end gap-2 md:right-6 md:bottom-6">
      {showTip && (
        <button
          type="button"
          onClick={open}
          className="animate-fade-in relative mb-6 max-w-44 rounded-2xl rounded-br-sm bg-white px-3 py-2 text-left text-[13px] leading-snug text-stone-700 shadow-lg ring-1 shadow-brand-200/60 ring-brand-100"
        >
          {pending ? t('assistant.tipBrief') : t('assistant.tip')}
        </button>
      )}
      <button
        type="button"
        onClick={open}
        aria-label={pending ? t('assistant.openWithBrief') : t('assistant.open')}
        title={t('assistant.title')}
        className="animate-avatar-bob relative rounded-full shadow-xl ring-4 ring-white shadow-brand-400/50 transition-transform hover:scale-105 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500"
      >
        {/* Soft pink glow behind her so she stands out on any page. */}
        <span aria-hidden className="absolute -inset-2 -z-10 rounded-full bg-brand-300/40 blur-md" />
        <Avatar mood="idle" initial={initial} className="size-20 md:size-24" />
        {pending && (
          <span aria-hidden className="absolute top-1 right-1 size-4 rounded-full bg-red-500 ring-2 ring-white" />
        )}
      </button>
    </div>
  )
}

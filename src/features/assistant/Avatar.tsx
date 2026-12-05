import { useEffect, useState } from 'react'
import { cn } from '@/lib/cn'

/** What the assistant is doing right now. */
export type Mood = 'idle' | 'listening' | 'thinking' | 'speaking'
/**
 * A short reaction shown on top of the mood:
 * happy = a change was made, sorry = the AI couldn't make a change,
 * error = connection/mic problem, asking = waiting on Kelly (falls back to idle until it has art).
 */
export type Reaction = 'happy' | 'sorry' | 'error' | 'asking'

type Expression = Mood | Reaction

/** Image file in public/avatar for each expression. Missing entries fall back to idle. */
const FILES: Partial<Record<Expression, string>> = {
  idle: 'ai-initial-expression',
  thinking: 'ai-loading',
  speaking: 'ai-explaining',
  happy: 'ai-complete-crud-tasks',
  sorry: 'ai-error',
  error: 'error',
}

const src = (file: string) => `/avatar/${file}.webp`

/** Which images loaded. Checked once per page load and shared by every avatar. */
let availability: Promise<Set<string>> | null = null

function checkImages(): Promise<Set<string>> {
  availability ??= Promise.all(
    [...new Set(Object.values(FILES))].map(
      (file) =>
        new Promise<string | null>((resolve) => {
          // Loading each image here also preloads it, so switching never flickers.
          const img = new Image()
          img.onload = () => resolve(file)
          img.onerror = () => resolve(null)
          img.src = src(file)
        }),
    ),
  ).then((found) => new Set(found.filter((f): f is string => !!f)))
  return availability
}

function useImages() {
  const [images, setImages] = useState<Set<string> | null>(null)
  useEffect(() => {
    let alive = true
    void checkImages().then((found) => alive && setImages(found))
    return () => {
      alive = false
    }
  }, [])
  return images
}

/** Shown on the placeholder circle if the images fail to load. */
const PLACEHOLDER_BADGE: Partial<Record<Expression, string>> = {
  listening: '👂',
  thinking: '🤔',
  happy: '😊',
  sorry: '😅',
  error: '🙏',
  asking: '❓',
}

interface AvatarProps {
  mood: Mood
  reaction?: Reaction | null
  /** Letter shown if the avatar images can't load. */
  initial?: string
  className?: string
}

/** Kelly's avatar: one expression image per moment (see FILES), falling back to idle. */
export function Avatar({ mood, reaction = null, initial = 'K', className }: AvatarProps) {
  const images = useImages()
  const expression: Expression = reaction ?? mood
  const file = [FILES[expression], FILES.idle].find((f) => f && images?.has(f)) ?? null
  const hasOwnImage = !!FILES[expression] && file === FILES[expression]

  // The expression image already shows the state, so the extra motion is kept subtle.
  const motion = cn(
    expression === 'idle' && 'animate-avatar-breathe',
    mood === 'speaking' && !reaction && 'animate-avatar-talk',
    mood === 'thinking' && !hasOwnImage && 'animate-pulse',
    mood === 'listening' && 'ring-4 ring-emerald-400 ring-offset-2',
  )

  if (!file) {
    const badge = PLACEHOLDER_BADGE[expression]
    return (
      <div aria-hidden className={cn('relative', className)}>
        <div
          className={cn(
            '@container flex size-full items-center justify-center rounded-full bg-gradient-to-br from-brand-300 to-brand-600 font-semibold text-white shadow-inner select-none',
            motion,
          )}
        >
          <span className="text-[40cqw] leading-none">{initial}</span>
        </div>
        {badge && (
          <span className="animate-fade-in absolute -right-1 -bottom-1 flex size-[45%] max-h-8 max-w-8 items-center justify-center rounded-full bg-white text-sm leading-none shadow ring-1 ring-brand-100">
            {badge}
          </span>
        )}
      </div>
    )
  }

  return (
    <img
      // A new key per image gives a soft fade when the expression changes.
      key={file}
      src={src(file)}
      alt=""
      draggable={false}
      className={cn('animate-fade-in aspect-square rounded-full object-cover select-none', motion, className)}
    />
  )
}

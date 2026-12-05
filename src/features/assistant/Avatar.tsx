import { useEffect, useState } from 'react'
import { cn } from '@/lib/cn'

export type Mood = 'idle' | 'listening' | 'thinking' | 'speaking'

type Frame = 'closed' | 'half' | 'open' | 'blink'

const FRAMES: Frame[] = ['closed', 'half', 'open', 'blink']
const src = (frame: Frame) => `/avatar/${frame}.png`

/** Which frame files exist in public/avatar. Checked once per page load and shared. */
let availability: Promise<Record<Frame, boolean>> | null = null

function checkFrames(): Promise<Record<Frame, boolean>> {
  availability ??= Promise.all(
    FRAMES.map(
      (frame) =>
        new Promise<[Frame, boolean]>((resolve) => {
          // Loading each image here also preloads it, so frame swaps never flicker.
          const img = new Image()
          img.onload = () => resolve([frame, true])
          img.onerror = () => resolve([frame, false])
          img.src = src(frame)
        }),
    ),
  ).then((entries) => Object.fromEntries(entries) as Record<Frame, boolean>)
  return availability
}

function useFrames() {
  const [frames, setFrames] = useState<Record<Frame, boolean> | null>(null)
  useEffect(() => {
    let alive = true
    void checkFrames().then((f) => alive && setFrames(f))
    return () => {
      alive = false
    }
  }, [])
  return frames
}

const MOUTH_CYCLE: Frame[] = ['half', 'open', 'half', 'closed']

interface AvatarProps {
  mood: Mood
  /** Letter shown while no avatar images have been added yet. */
  initial?: string
  className?: string
}

/**
 * Kelly's avatar. With closed/half/open images in public/avatar it moves its mouth while speaking
 * and blinks when idle; without them it shows a placeholder circle that pulses instead.
 */
export function Avatar({ mood, initial = 'K', className }: AvatarProps) {
  const frames = useFrames()
  const [frame, setFrame] = useState<Frame>('closed')
  const canTalk = !!frames?.closed && !!frames.half && !!frames.open

  // Swap mouth frames every 120 ms while speaking. Real lip-sync isn't possible because the
  // browser doesn't expose the voice audio, but at this speed it reads as talking.
  useEffect(() => {
    if (mood !== 'speaking' || !canTalk) {
      setFrame('closed')
      return
    }
    let i = 0
    const id = setInterval(() => setFrame(MOUTH_CYCLE[i++ % MOUTH_CYCLE.length]), 120)
    return () => clearInterval(id)
  }, [mood, canTalk])

  // Blink every few seconds while idle, if a blink frame exists.
  useEffect(() => {
    if (mood !== 'idle' || !frames?.blink) return
    let timeout: ReturnType<typeof setTimeout>
    const schedule = () => {
      timeout = setTimeout(
        () => {
          setFrame('blink')
          timeout = setTimeout(() => {
            setFrame('closed')
            schedule()
          }, 150)
        },
        2500 + Math.random() * 3000,
      )
    }
    schedule()
    return () => clearTimeout(timeout)
  }, [mood, frames?.blink])

  const motion = cn(
    mood === 'idle' && 'animate-avatar-breathe',
    mood === 'thinking' && 'animate-pulse',
    // Without mouth frames, a gentle pulse stands in for talking.
    mood === 'speaking' && !canTalk && 'animate-avatar-talk',
    mood === 'listening' && 'ring-4 ring-emerald-400 ring-offset-2',
  )

  if (!frames?.closed) {
    return (
      <div
        aria-hidden
        className={cn(
          '@container flex aspect-square items-center justify-center rounded-full bg-gradient-to-br from-brand-300 to-brand-600 font-semibold text-white shadow-inner select-none',
          motion,
          className,
        )}
      >
        <span className="text-[40cqw] leading-none">{initial}</span>
      </div>
    )
  }

  return (
    <img
      src={src(frame)}
      alt=""
      draggable={false}
      className={cn('aspect-square rounded-full object-cover select-none', motion, className)}
    />
  )
}

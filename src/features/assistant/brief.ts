import { db } from '@/db/db'
import { dayKey, fmtTime, todayKey } from '@/lib/dates'
import i18n from '@/lib/i18n'

export interface Brief {
  /** Short lines, shown in the panel one per row. */
  lines: string[]
  /** The same lines joined, for reading aloud. */
  text: string
}

function greetingKey(hour: number): string {
  return hour < 12 ? 'dashboard.morning' : hour < 18 ? 'dashboard.afternoon' : 'dashboard.evening'
}

/**
 * Today's summary, built from the local database with plain templates.
 * No AI call: it is instant, free, works offline and can't make things up.
 */
export async function buildBrief(name?: string): Promise<Brief> {
  const t = i18n.t.bind(i18n)
  const now = new Date()
  const today = todayKey()

  const [sessions, appointments, tasks] = await Promise.all([
    db.sessions.toArray(),
    db.appointments.toArray(),
    db.tasks.toArray(),
  ])

  const todaySessions = sessions.filter((s) => s.status !== 'cancelled' && dayKey(s.start) === today)
  const todayAppointments = appointments.filter((a) => a.status !== 'cancelled' && dayKey(a.start) === today)
  const openTasks = tasks.filter((task) => task.column !== 'done' && task.dueDate)
  const dueToday = openTasks.filter((task) => task.dueDate === today).length
  const overdue = openTasks.filter((task) => task.dueDate! < today).length

  const greeting = t(greetingKey(now.getHours()))
  const lines: string[] = [name ? t('assistant.brief.hello', { greeting, name }) : `${greeting}!`]

  const parts: string[] = []
  if (todaySessions.length) parts.push(t('assistant.brief.sessions', { count: todaySessions.length }))
  if (todayAppointments.length) parts.push(t('assistant.brief.appointments', { count: todayAppointments.length }))

  if (parts.length === 0) {
    lines.push(t('assistant.brief.freeDay'))
  } else {
    const list = new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(parts)
    lines.push(t('assistant.brief.today', { list }))

    // The next thing still ahead today, so the brief stays useful after the first class.
    const next = [
      ...todaySessions.map((s) => ({ start: s.start, title: s.title })),
      ...todayAppointments.map((a) => ({ start: a.start, title: a.title })),
    ]
      .filter((item) => new Date(item.start) >= now)
      .sort((x, y) => x.start.localeCompare(y.start))[0]
    if (next) lines.push(t('assistant.brief.next', { time: fmtTime(next.start), title: next.title }))
  }

  if (dueToday) lines.push(t('assistant.brief.tasksDue', { count: dueToday }))
  if (overdue) lines.push(t('assistant.brief.tasksOverdue', { count: overdue }))

  return { lines, text: lines.join(' ') }
}

const HEARD_KEY = 'assistant-brief-heard'

/** True when today's brief has not been played yet; drives the dot on the bubble. */
export function briefPending(): boolean {
  try {
    return localStorage.getItem(HEARD_KEY) !== todayKey()
  } catch {
    return false
  }
}

export function markBriefHeard(): void {
  try {
    localStorage.setItem(HEARD_KEY, todayKey())
  } catch {
    // Private mode: the dot simply shows again next visit.
  }
}

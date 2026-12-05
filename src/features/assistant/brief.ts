import { addDays, format, startOfDay } from 'date-fns'
import { db } from '@/db/db'
import { dayKey, fmtTime, todayKey } from '@/lib/dates'
import i18n from '@/lib/i18n'

/** Points at one record in the local database, so the chat can show it as a card. */
export interface ItemRef {
  kind: 'session' | 'appointment' | 'task'
  id: string
}

export interface Brief {
  /** Short lines, shown in the panel one per row. */
  lines: string[]
  /** The same lines joined, for reading aloud. */
  text: string
  /** Today's sessions and appointments, then tasks due today or overdue. */
  cards: ItemRef[]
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

  const cards: ItemRef[] = [
    ...[
      ...todaySessions.map((s) => ({ start: s.start, ref: { kind: 'session', id: s.id } as ItemRef })),
      ...todayAppointments.map((a) => ({ start: a.start, ref: { kind: 'appointment', id: a.id } as ItemRef })),
    ]
      .sort((x, y) => x.start.localeCompare(y.start))
      .map((x) => x.ref),
    ...openTasks
      .filter((task) => task.dueDate! <= today)
      .sort((x, y) => x.dueDate!.localeCompare(y.dueDate!))
      .map((task): ItemRef => ({ kind: 'task', id: task.id })),
  ]

  return { lines, text: lines.join(' '), cards }
}

/** How far ahead the AI can see, so "what about next week?" has an answer. */
const CONTEXT_DAYS = 14

export interface ChatContext {
  /** Plain lines for the AI. Each item starts with a short tag like [s1] it can point back to. */
  text: string
  /** What each tag means, so the reply's tags can become cards. Ids never leave the device. */
  refs: Record<string, ItemRef>
}

/**
 * The next two weeks as plain lines for the AI, so Kelly can ask "what's after lunch?" or
 * "am I free next Friday?". Titles, times, student names and places only: notes never leave the device.
 */
export async function buildContext(): Promise<ChatContext> {
  const today = todayKey()
  const start = startOfDay(new Date())
  const lastDay = dayKey(addDays(start, CONTEXT_DAYS - 1))
  const [sessions, appointments, tasks, students] = await Promise.all([
    db.sessions.toArray(),
    db.appointments.toArray(),
    db.tasks.toArray(),
    db.students.toArray(),
  ])
  const studentName = new Map(students.map((s) => [s.id, s.name]))
  const refs: Record<string, ItemRef> = {}
  const tag = (prefix: 's' | 'a' | 't', ref: ItemRef) => {
    const key = `${prefix}${Object.keys(refs).filter((k) => k[0] === prefix).length + 1}`
    refs[key] = ref
    return `[${key}]`
  }

  const items = [
    ...sessions
      .filter((s) => s.status !== 'cancelled')
      .map((s) => ({
        start: s.start,
        ref: { kind: 'session', id: s.id } as ItemRef,
        line: [
          `${fmtTime(s.start)}-${fmtTime(s.end)} yoga: ${s.title}`,
          s.studentId && studentName.get(s.studentId) ? `with ${studentName.get(s.studentId)}` : '',
          s.role === 'attending' ? '(attending as a student)' : '',
          s.status === 'tbc' ? '(to be confirmed)' : '',
          s.location ? `at ${s.location}` : '',
        ],
      })),
    ...appointments
      .filter((a) => a.status !== 'cancelled')
      .map((a) => ({
        start: a.start,
        ref: { kind: 'appointment', id: a.id } as ItemRef,
        line: [
          `${fmtTime(a.start)}-${fmtTime(a.end)} appointment: ${a.title} at ${a.provider}`,
          a.status === 'tbc' ? '(to be confirmed)' : '',
        ],
      })),
  ]
    .filter((i) => dayKey(i.start) >= today && dayKey(i.start) <= lastDay)
    .sort((x, y) => x.start.localeCompare(y.start))

  // One heading per day, in English so the model reads dates reliably; it replies in Kelly's language.
  const lines: string[] = [`Schedule for the next ${CONTEXT_DAYS} days (days not listed are free):`]
  let current = ''
  for (const item of items) {
    const key = dayKey(item.start)
    if (key !== current) {
      current = key
      const label = format(new Date(item.start), 'EEEE d MMMM')
      lines.push(key === today ? `${label} (today):` : `${label}:`)
    }
    const prefix = item.ref.kind === 'session' ? 's' : 'a'
    lines.push(`- ${tag(prefix, item.ref)} ${item.line.filter(Boolean).join(' ')}`)
  }
  if (items.length === 0) lines.push('- nothing booked')

  const openTasks = tasks
    .filter((task) => task.column !== 'done' && task.dueDate && task.dueDate <= lastDay)
    .sort((x, y) => x.dueDate!.localeCompare(y.dueDate!))
  lines.push('Open tasks with due dates:')
  for (const task of openTasks) {
    const when = task.dueDate! < today ? `overdue since ${task.dueDate}` : `due ${task.dueDate}`
    lines.push(`- ${tag('t', { kind: 'task', id: task.id })} ${task.title} (${when}, ${task.priority} priority)`)
  }
  if (openTasks.length === 0) lines.push('- none')

  return { text: lines.join('\n'), refs }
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

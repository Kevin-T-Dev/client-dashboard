import { addDays, format, startOfDay } from 'date-fns'
import { db } from '@/db/db'
import { dayKey, fmtTime, todayKey } from '@/lib/dates'
import { sessionsRemaining } from '@/lib/packages'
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
    const list = new Intl.ListFormat('zh-CN', { type: 'conjunction' }).format(parts)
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

/** How far ahead the AI can see, so "plan my 25 Dec" or "am I free next month?" has an answer. */
const CONTEXT_DAYS = 60
/** How far back, so "when did Mei last come?" has an answer. */
const PAST_DAYS = 60
/** Keeps the context small enough for the server: newest past items first. */
const MAX_PAST_ITEMS = 60

export interface ChatContext {
  /** Plain lines for the AI. Each item starts with a short tag like [s1] it can point back to. */
  text: string
  /** What each tag means, so the reply's tags can become cards. Ids never leave the device. */
  refs: Record<string, ItemRef>
}

const STATUS_NOTE: Record<string, string> = {
  tbc: '(to be confirmed)',
  done: '(done)',
  cancelled: '(cancelled)',
}

/**
 * Kelly's schedule as plain lines for the AI: the next two weeks, the past two months, open tasks and
 * beauty packages. Titles, times, student names, places and counts only: notes never leave the device.
 */
export async function buildContext(): Promise<ChatContext> {
  const today = todayKey()
  const start = startOfDay(new Date())
  const lastDay = dayKey(addDays(start, CONTEXT_DAYS - 1))
  const firstPastDay = dayKey(addDays(start, -PAST_DAYS))
  const [sessions, appointments, tasks, students, packages] = await Promise.all([
    db.sessions.toArray(),
    db.appointments.toArray(),
    db.tasks.toArray(),
    db.students.toArray(),
    db.packages.toArray(),
  ])
  const studentName = new Map(students.map((s) => [s.id, s.name]))
  const refs: Record<string, ItemRef> = {}
  const tag = (prefix: 's' | 'a' | 't', ref: ItemRef) => {
    const key = `${prefix}${Object.keys(refs).filter((k) => k[0] === prefix).length + 1}`
    refs[key] = ref
    return `[${key}]`
  }

  const items = [
    ...sessions.map((s) => ({
      start: s.start,
      status: s.status,
      ref: { kind: 'session', id: s.id } as ItemRef,
      text: [
        `${fmtTime(s.start)}-${fmtTime(s.end)} yoga: ${s.title}`,
        s.studentId && studentName.get(s.studentId) ? `with ${studentName.get(s.studentId)}` : '',
        s.role === 'attending' ? '(attending as a student)' : '',
        STATUS_NOTE[s.status] ?? '',
        s.location ? `at ${s.location}` : '',
      ],
    })),
    ...appointments.map((a) => ({
      start: a.start,
      status: a.status,
      ref: { kind: 'appointment', id: a.id } as ItemRef,
      text: [
        `${fmtTime(a.start)}-${fmtTime(a.end)} appointment: ${a.title} at ${a.provider}`,
        STATUS_NOTE[a.status] ?? '',
      ],
    })),
  ]

  /** One heading per day, in English so the model reads dates reliably; it replies in Chinese. */
  const writeDays = (list: typeof items) => {
    let current = ''
    for (const item of list) {
      const key = dayKey(item.start)
      if (key !== current) {
        current = key
        const label = `${format(new Date(item.start), 'EEEE d MMMM')} (${key})`
        lines.push(key === today ? `${label}, today:` : `${label}:`)
      }
      const prefix = item.ref.kind === 'session' ? 's' : 'a'
      lines.push(`- ${tag(prefix, item.ref)} ${item.text.filter(Boolean).join(' ')}`)
    }
  }

  const lines: string[] = [
    `Today is ${today} (${format(start, 'EEEE')}).`,
    `Students: ${students.map((s) => s.name).join(', ') || 'none yet'}.`,
    `Schedule for the next ${CONTEXT_DAYS} days (days not listed are free; cancelled items are left out):`,
  ]
  const upcoming = items
    .filter((i) => i.status !== 'cancelled' && dayKey(i.start) >= today && dayKey(i.start) <= lastDay)
    .sort((x, y) => x.start.localeCompare(y.start))
  writeDays(upcoming)
  if (upcoming.length === 0) lines.push('- nothing booked')

  const past = items
    .filter((i) => dayKey(i.start) < today && dayKey(i.start) >= firstPastDay)
    .sort((x, y) => y.start.localeCompare(x.start))
    .slice(0, MAX_PAST_ITEMS)
    .reverse()
  lines.push(`Past ${PAST_DAYS} days (oldest first${past.length === MAX_PAST_ITEMS ? `, latest ${MAX_PAST_ITEMS} only` : ''}):`)
  writeDays(past)
  if (past.length === 0) lines.push('- nothing')

  const openTasks = tasks
    .filter((task) => task.column !== 'done' && task.dueDate && task.dueDate <= lastDay)
    .sort((x, y) => x.dueDate!.localeCompare(y.dueDate!))
  const taskLine = (task: (typeof tasks)[number], when?: string) =>
    `- ${tag('t', { kind: 'task', id: task.id })} ${task.title} (${[
      when,
      `${task.priority} priority`,
      task.column === 'doing' ? 'in progress' : '',
    ]
      .filter(Boolean)
      .join(', ')})`
  lines.push('Open tasks with due dates:')
  for (const task of openTasks) {
    lines.push(taskLine(task, task.dueDate! < today ? `overdue since ${task.dueDate}` : `due ${task.dueDate}`))
  }
  if (openTasks.length === 0) lines.push('- none')

  // Open tasks without a due date, so "mark the mats task done" can find them too.
  const undated = tasks.filter((task) => task.column !== 'done' && !task.dueDate).slice(0, 30)
  if (undated.length) {
    lines.push('Open tasks without a due date:')
    for (const task of undated) lines.push(taskLine(task))
  }

  // Read-only: the AI can answer "how many facials do I have left?" but can't change packages.
  if (packages.length) {
    lines.push('Beauty packages (read-only):')
    for (const p of packages) {
      const left = p.sessionsTotal !== undefined ? `${sessionsRemaining(p)} of ${p.sessionsTotal} sessions left` : ''
      const expiry = p.expiresAt ? (p.expiresAt < today ? `expired ${p.expiresAt}` : `expires ${p.expiresAt}`) : ''
      lines.push(`- ${p.name} at ${p.provider} (${[p.category, left, expiry].filter(Boolean).join(', ')})`)
    }
  }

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

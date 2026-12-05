import { useLiveQuery } from 'dexie-react-hooks'
import { CalendarHeart, ChevronRight, Flower2, ListTodo } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'
import { db } from '@/db/db'
import { cn } from '@/lib/cn'
import { fmtDate, fmtDayLabel, fmtRange, todayKey } from '@/lib/dates'
import type { ItemRef } from './brief'

interface Card {
  key: string
  kind: ItemRef['kind']
  title: string
  when: string
  overdue?: boolean
  detail?: string
  badges: string[]
  done?: boolean
  to: string
}

const KIND_STYLE: Record<ItemRef['kind'], { icon: typeof Flower2; chip: string; bar: string }> = {
  session: { icon: Flower2, chip: 'bg-brand-50 text-brand-600', bar: 'bg-brand-400' },
  appointment: { icon: CalendarHeart, chip: 'bg-accent-50 text-accent-600', bar: 'bg-accent-400' },
  task: { icon: ListTodo, chip: 'bg-amber-50 text-amber-600', bar: 'bg-amber-400' },
}

/**
 * The sessions, appointments and tasks a reply talks about, as a grid of cards read from the
 * local database. They stay live: finishing a task elsewhere updates its card here.
 */
export function ScheduleCards({ items }: { items: ItemRef[] }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const key = items.map((r) => `${r.kind}:${r.id}`).join(',')

  const cards = useLiveQuery(async (): Promise<Card[]> => {
    const ids = (kind: ItemRef['kind']) => items.filter((r) => r.kind === kind).map((r) => r.id)
    const [sessions, appointments, tasks, students] = await Promise.all([
      db.sessions.bulkGet(ids('session')),
      db.appointments.bulkGet(ids('appointment')),
      db.tasks.bulkGet(ids('task')),
      db.students.toArray(),
    ])
    const studentName = new Map(students.map((s) => [s.id, s.name]))
    const byId = new Map<string, Card>()
    const today = todayKey()

    for (const s of sessions) {
      if (!s) continue
      byId.set(`session:${s.id}`, {
        key: `session:${s.id}`,
        kind: 'session',
        title: s.title,
        when: `${fmtDayLabel(s.start)} · ${fmtRange(s.start, s.end)}`,
        detail: [s.studentId && studentName.get(s.studentId), s.location].filter(Boolean).join(' · ') || undefined,
        badges: [
          s.role === 'attending' ? t('assistant.cards.attending') : '',
          s.status === 'tbc' ? t('assistant.cards.tbc') : '',
          s.status === 'cancelled' ? t('assistant.cards.cancelled') : '',
        ].filter(Boolean),
        done: s.status === 'done',
        to: '/yoga/schedule',
      })
    }
    for (const a of appointments) {
      if (!a) continue
      byId.set(`appointment:${a.id}`, {
        key: `appointment:${a.id}`,
        kind: 'appointment',
        title: a.title,
        when: `${fmtDayLabel(a.start)} · ${fmtRange(a.start, a.end)}`,
        detail: [a.provider, a.location].filter(Boolean).join(' · ') || undefined,
        badges: [
          a.status === 'tbc' ? t('assistant.cards.tbc') : '',
          a.status === 'cancelled' ? t('assistant.cards.cancelled') : '',
        ].filter(Boolean),
        done: a.status === 'done',
        to: '/appointments/schedule',
      })
    }
    for (const task of tasks) {
      if (!task) continue
      const overdue = task.column !== 'done' && !!task.dueDate && task.dueDate < today
      byId.set(`task:${task.id}`, {
        key: `task:${task.id}`,
        kind: 'task',
        title: task.title,
        when: !task.dueDate
          ? t('assistant.cards.noDue')
          : overdue
            ? t('assistant.cards.overdue', { date: fmtDate(task.dueDate) })
            : t('assistant.cards.due', { date: fmtDayLabel(task.dueDate) }),
        overdue,
        badges: [task.priority === 'high' && task.column !== 'done' ? t('assistant.cards.high') : ''].filter(Boolean),
        done: task.column === 'done',
        to: '/tasks',
      })
    }
    // Keep the order the AI (or the brief) gave; records deleted since are skipped.
    return items.map((r) => byId.get(`${r.kind}:${r.id}`)).filter((c): c is Card => !!c)
  }, [key, t])

  if (!cards?.length) return null

  return (
    <div className="grid grid-cols-1 gap-2 min-[400px]:grid-cols-2">
      {cards.map((card) => {
        const style = KIND_STYLE[card.kind]
        const Icon = style.icon
        return (
          <button
            key={card.key}
            type="button"
            onClick={() => navigate(card.to)}
            title={t('assistant.cards.open')}
            className="group relative flex min-w-0 flex-col gap-1 overflow-hidden rounded-xl border border-stone-200 bg-white py-2.5 pr-2.5 pl-3.5 text-left transition hover:border-brand-200 hover:shadow-sm focus-visible:outline-2 focus-visible:outline-brand-500"
          >
            <span aria-hidden className={cn('absolute inset-y-0 left-0 w-1', style.bar)} />
            <div className="flex items-start gap-2">
              <span className={cn('flex size-6 shrink-0 items-center justify-center rounded-md', style.chip)}>
                <Icon size={14} aria-hidden />
              </span>
              <span
                className={cn(
                  'line-clamp-2 min-w-0 flex-1 text-[13px] leading-snug font-medium text-stone-900',
                  card.done && 'text-stone-400 line-through',
                )}
              >
                {card.title}
              </span>
              <ChevronRight
                size={14}
                aria-hidden
                className="mt-1 shrink-0 text-stone-300 transition group-hover:translate-x-0.5 group-hover:text-brand-400"
              />
            </div>
            <span className={cn('text-xs', card.overdue ? 'font-medium text-red-600' : 'text-stone-500')}>
              {card.when}
            </span>
            {card.detail && <span className="truncate text-xs text-stone-500">{card.detail}</span>}
            {card.badges.length > 0 && (
              <span className="flex flex-wrap gap-1">
                {card.badges.map((b) => (
                  <span key={b} className="rounded-full bg-stone-100 px-2 py-0.5 text-[11px] text-stone-600">
                    {b}
                  </span>
                ))}
              </span>
            )}
          </button>
        )
      })}
    </div>
  )
}

import { appointmentsApi, sessionsApi, tasksApi } from '@/db/api'
import { db } from '@/db/db'
import type {
  Appointment,
  AppointmentCategory,
  SessionKind,
  SessionRole,
  Task,
  TaskArea,
  TaskPriority,
  YogaSession,
} from '@/db/types'
import { buildRange, fmtDayLabel, fmtRange, splitRange } from '@/lib/dates'
import i18n from '@/lib/i18n'
import type { ItemRef } from './brief'

/** A change the AI asked for, already shape-checked by the server. */
export interface AssistantAction {
  type:
    | 'create_task'
    | 'complete_task'
    | 'create_session'
    | 'create_appointment'
    | 'reschedule'
    | 'update'
    | 'cancel'
    | 'delete'
  ref?: string
  title?: string
  date?: string
  time?: string
  durationMinutes?: number
  priority?: TaskPriority
  area?: TaskArea
  sessionKind?: SessionKind
  role?: SessionRole
  studentName?: string
  location?: string
  provider?: string
  category?: AppointmentCategory
  status?: 'todo' | 'doing' | 'done' | 'planned' | 'tbc' | 'cancelled' | 'upcoming'
  /** Optional fields Kelly chose to leave empty (the server stops asking for them). */
  skipped?: 'location'[]
}

export interface ActionResult {
  /** One line for the chat, e.g. "已添加待办：买瑜伽垫". */
  summary: string
  ok: boolean
  /** The record that was created or changed, to show as a card. */
  item?: ItemRef
  /** Reverses the change. Present only when it succeeded. */
  undo?: () => Promise<void>
  /** Set for deletes: nothing has changed yet; calling this deletes and returns the final result. */
  confirm?: () => Promise<ActionResult>
}

const DEFAULT_MINUTES = 60
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(key, options)
const when = (start: string, end: string) => `${fmtDayLabel(start)} ${fmtRange(start, end)}`

async function findStudentId(name?: string): Promise<{ id?: string; unmatched?: string }> {
  if (!name) return {}
  const wanted = name.trim().toLowerCase()
  const students = await db.students.toArray()
  const exact = students.filter((s) => s.name.trim().toLowerCase() === wanted)
  const partial = exact.length ? exact : students.filter((s) => s.name.toLowerCase().includes(wanted))
  // Only link when exactly one student matches; otherwise keep the name in the title instead.
  return partial.length === 1 ? { id: partial[0].id } : { unmatched: name }
}

/** The same fields the dashboard's forms insist on (the server checks too; this is a last guard). */
const REQUIRED: Partial<Record<AssistantAction['type'], (keyof AssistantAction)[]>> = {
  create_task: ['title'],
  create_session: ['title', 'date', 'time'],
  create_appointment: ['title', 'provider', 'date', 'time'],
}

async function run(action: AssistantAction, refs: Record<string, ItemRef>): Promise<ActionResult> {
  if (REQUIRED[action.type]?.some((field) => !action[field])) return { ok: false, summary: t('assistant.actions.failed') }
  switch (action.type) {
    case 'create_task': {
      const title = action.title!
      const last = await db.tasks.where('column').equals('todo').sortBy('order')
      const id = await tasksApi.create({
        title,
        column: 'todo',
        priority: action.priority ?? 'medium',
        area: action.area ?? 'others',
        dueDate: action.date,
        order: (last.at(-1)?.order ?? -1) + 1,
      })
      return {
        ok: true,
        summary: action.date
          ? t('assistant.actions.createdTaskDue', { title, date: fmtDayLabel(action.date) })
          : t('assistant.actions.createdTask', { title }),
        item: { kind: 'task', id },
        undo: () => tasksApi.remove(id),
      }
    }

    case 'complete_task': {
      const ref = refs[action.ref!]
      const task = ref?.kind === 'task' ? await db.tasks.get(ref.id) : undefined
      if (!task) return { ok: false, summary: t('assistant.actions.notFound') }
      const before = task.column
      await tasksApi.update(task.id, { column: 'done' })
      return {
        ok: true,
        summary: t('assistant.actions.completedTask', { title: task.title }),
        item: { kind: 'task', id: task.id },
        undo: async () => void (await tasksApi.update(task.id, { column: before })),
      }
    }

    case 'create_session': {
      const student = await findStudentId(action.studentName)
      const title = student.unmatched ? `${action.title} · ${student.unmatched}` : action.title!
      const range = buildRange(action.date!, action.time!, action.durationMinutes ?? DEFAULT_MINUTES)
      const id = await sessionsApi.create({
        title,
        kind: action.sessionKind ?? (student.id ? 'one-on-one' : 'group-class'),
        role: action.role ?? 'teaching',
        start: range.start,
        end: range.end,
        studentId: student.id,
        location: action.location,
        status: 'planned',
      })
      return {
        ok: true,
        summary: t('assistant.actions.createdSession', { title, when: when(range.start, range.end) }),
        item: { kind: 'session', id },
        undo: () => sessionsApi.remove(id),
      }
    }

    case 'create_appointment': {
      const range = buildRange(action.date!, action.time!, action.durationMinutes ?? DEFAULT_MINUTES)
      const id = await appointmentsApi.create({
        title: action.title!,
        category: action.category ?? 'other',
        provider: action.provider!,
        location: action.location,
        start: range.start,
        end: range.end,
        status: 'upcoming',
      })
      return {
        ok: true,
        summary: t('assistant.actions.createdAppointment', {
          title: action.title,
          when: when(range.start, range.end),
        }),
        item: { kind: 'appointment', id },
        undo: () => appointmentsApi.remove(id),
      }
    }

    case 'reschedule': {
      const ref = refs[action.ref!]
      if (!ref) return { ok: false, summary: t('assistant.actions.notFound') }

      if (ref.kind === 'task') {
        const task = await db.tasks.get(ref.id)
        if (!task || !action.date) return { ok: false, summary: t('assistant.actions.notFound') }
        const before = task.dueDate
        await tasksApi.update(task.id, { dueDate: action.date })
        return {
          ok: true,
          summary: t('assistant.actions.movedTask', { title: task.title, date: fmtDayLabel(action.date) }),
          item: ref,
          undo: async () => void (await tasksApi.update(task.id, { dueDate: before })),
        }
      }

      const api = ref.kind === 'session' ? sessionsApi : appointmentsApi
      const record = ref.kind === 'session' ? await db.sessions.get(ref.id) : await db.appointments.get(ref.id)
      if (!record) return { ok: false, summary: t('assistant.actions.notFound') }
      // Keep whatever she didn't change: the day, the time or the length.
      const old = splitRange(record.start, record.end)
      const range = buildRange(
        action.date ?? old.dateKey,
        action.time ?? old.time,
        action.durationMinutes ?? old.durationMinutes,
      )
      const before = { start: record.start, end: record.end }
      await api.update(record.id, range)
      return {
        ok: true,
        summary: t('assistant.actions.moved', { title: record.title, when: when(range.start, range.end) }),
        item: ref,
        undo: async () => void (await api.update(record.id, before)),
      }
    }

    case 'update': {
      const ref = refs[action.ref!]
      if (!ref) return { ok: false, summary: t('assistant.actions.notFound') }
      const fields: string[] = []

      if (ref.kind === 'task') {
        const task = await db.tasks.get(ref.id)
        if (!task) return { ok: false, summary: t('assistant.actions.notFound') }
        const patch: Partial<Task> = {}
        if (action.title) patch.title = action.title
        if (action.priority) patch.priority = action.priority
        if (action.area) patch.area = action.area
        if (action.status === 'todo' || action.status === 'doing' || action.status === 'done') patch.column = action.status
        return applyUpdate(ref, task, patch, tasksApi, fields)
      }

      if (ref.kind === 'session') {
        const session = await db.sessions.get(ref.id)
        if (!session) return { ok: false, summary: t('assistant.actions.notFound') }
        const patch: Partial<YogaSession> = {}
        if (action.title) patch.title = action.title
        if (action.location) patch.location = action.location
        if (action.sessionKind) patch.kind = action.sessionKind
        if (action.role) patch.role = action.role
        if (action.status && ['planned', 'tbc', 'done', 'cancelled'].includes(action.status)) {
          patch.status = action.status as YogaSession['status']
        }
        if (action.studentName) {
          const student = await findStudentId(action.studentName)
          if (!student.id) return { ok: false, summary: t('assistant.actions.studentNotFound', { name: action.studentName }) }
          patch.studentId = student.id
        }
        return applyUpdate(ref, session, patch, sessionsApi, fields)
      }

      const appointment = await db.appointments.get(ref.id)
      if (!appointment) return { ok: false, summary: t('assistant.actions.notFound') }
      const patch: Partial<Appointment> = {}
      if (action.title) patch.title = action.title
      if (action.provider) patch.provider = action.provider
      if (action.location) patch.location = action.location
      if (action.category) patch.category = action.category
      if (action.status && ['upcoming', 'tbc', 'done', 'cancelled'].includes(action.status)) {
        patch.status = action.status as Appointment['status']
      }
      return applyUpdate(ref, appointment, patch, appointmentsApi, fields)
    }

    case 'cancel': {
      const ref = refs[action.ref!]
      if (!ref || ref.kind === 'task') return { ok: false, summary: t('assistant.actions.notFound') }
      const record = ref.kind === 'session' ? await db.sessions.get(ref.id) : await db.appointments.get(ref.id)
      if (!record) return { ok: false, summary: t('assistant.actions.notFound') }
      const api: UpdateApi = ref.kind === 'session' ? sessionsApi : appointmentsApi
      const before = record.status
      await api.update(record.id, { status: 'cancelled' })
      return {
        ok: true,
        summary: t('assistant.actions.cancelled', { title: record.title }),
        item: ref,
        undo: async () => void (await api.update(record.id, { status: before })),
      }
    }

    case 'delete': {
      const ref = refs[action.ref!]
      if (!ref) return { ok: false, summary: t('assistant.actions.notFound') }
      // One branch per table: Dexie tables of different record types can't be called through a union.
      const load = async (): Promise<Task | YogaSession | Appointment | undefined> =>
        ref.kind === 'task'
          ? db.tasks.get(ref.id)
          : ref.kind === 'session'
            ? db.sessions.get(ref.id)
            : db.appointments.get(ref.id)
      const remove = (): Promise<void> =>
        ref.kind === 'task'
          ? tasksApi.remove(ref.id)
          : ref.kind === 'session'
            ? sessionsApi.remove(ref.id)
            : appointmentsApi.remove(ref.id)
      const restore = async (row: Task | YogaSession | Appointment): Promise<void> => {
        if (ref.kind === 'task') await db.tasks.add(row as Task)
        else if (ref.kind === 'session') await db.sessions.add(row as YogaSession)
        else await db.appointments.add(row as Appointment)
      }

      const record = await load()
      if (!record) return { ok: false, summary: t('assistant.actions.notFound') }
      // Nothing is deleted until Kelly taps the confirm button in the chat.
      return {
        ok: true,
        summary: t('assistant.actions.confirmDelete', { title: record.title }),
        item: ref,
        confirm: async () => {
          const snapshot = await load()
          if (!snapshot) return { ok: false, summary: t('assistant.actions.notFound') }
          await remove()
          return {
            ok: true,
            summary: t('assistant.actions.deleted', { title: snapshot.title }),
            // Putting the same record back (same id) also syncs it back to Supabase.
            undo: () => restore(snapshot),
          }
        },
      }
    }
  }
}

type Updatable = { id: string; title: string }
type UpdateApi = { update(id: string, patch: object): Promise<number> }

/** Applies a field patch, remembering the old values so Undo can put them back exactly. */
async function applyUpdate<T extends Updatable>(
  ref: ItemRef,
  record: T,
  patch: Partial<T>,
  api: UpdateApi,
  fields: string[],
): Promise<ActionResult> {
  const keys = (Object.keys(patch) as (keyof T)[]).filter((k) => patch[k] !== record[k])
  if (!keys.length) return { ok: false, summary: t('assistant.actions.nothingToChange', { title: record.title }) }
  const before = Object.fromEntries(keys.map((k) => [k, record[k]]))
  const after = Object.fromEntries(keys.map((k) => [k, patch[k]]))
  await api.update(record.id, after)
  for (const k of keys) fields.push(t(`assistant.fields.${String(k)}`))
  return {
    ok: true,
    summary: t('assistant.actions.updated', {
      title: (patch.title as string | undefined) ?? record.title,
      fields: fields.join('、'),
    }),
    item: ref,
    undo: async () => void (await api.update(record.id, before)),
  }
}

/**
 * Applies the AI's changes one by one through the dashboard's own save functions, so they sync
 * to Supabase exactly like Kelly's own edits. One failing change doesn't stop the others.
 */
export async function runActions(actions: AssistantAction[], refs: Record<string, ItemRef>): Promise<ActionResult[]> {
  const results: ActionResult[] = []
  for (const action of actions) {
    try {
      results.push(await run(action, refs))
    } catch (err) {
      console.error('Assistant action failed', action, err)
      results.push({ ok: false, summary: t('assistant.actions.failed') })
    }
  }
  return results
}

import { Type } from 'npm:@google/genai@^1'

/**
 * Changes the AI may ask the dashboard to make. The server only checks their shape;
 * the dashboard looks up the records, applies the change and offers Undo.
 * `delete` is never applied straight away: the dashboard asks Kelly to confirm first.
 */
export const ACTION_TYPES = [
  'create_task',
  'complete_task',
  'create_session',
  'create_appointment',
  'reschedule',
  'update',
  'cancel',
  'delete',
] as const
export type ActionType = (typeof ACTION_TYPES)[number]

const PRIORITIES = ['low', 'medium', 'high'] as const
const AREAS = ['yoga', 'appointments', 'others'] as const
const SESSION_KINDS = ['one-on-one', 'group-class', 'workshop', 'self-practice'] as const
const ROLES = ['teaching', 'attending'] as const
const CATEGORIES = ['facial', 'hair', 'nails', 'massage', 'body', 'medical', 'other'] as const
/** Task: todo, doing, done. Session: planned, tbc, done, cancelled. Appointment: upcoming, tbc, done, cancelled. */
const STATUSES = ['todo', 'doing', 'done', 'planned', 'tbc', 'cancelled', 'upcoming'] as const

export interface Action {
  type: ActionType
  /** Tag of an existing item ("t3", "s1", "a2") for complete_task and reschedule. */
  ref?: string
  title?: string
  /** yyyy-MM-dd */
  date?: string
  /** HH:mm, 24-hour */
  time?: string
  durationMinutes?: number
  priority?: (typeof PRIORITIES)[number]
  area?: (typeof AREAS)[number]
  sessionKind?: (typeof SESSION_KINDS)[number]
  role?: (typeof ROLES)[number]
  studentName?: string
  location?: string
  provider?: string
  category?: (typeof CATEGORIES)[number]
  status?: (typeof STATUSES)[number]
}

const str = { type: Type.STRING }
const oneOf = (values: readonly string[]) => ({ type: Type.STRING, enum: [...values] })

/** Gemini response schema for one action. Every field but `type` is optional. */
export const ACTION_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    type: oneOf(ACTION_TYPES),
    ref: str,
    title: str,
    date: { type: Type.STRING, description: 'yyyy-MM-dd' },
    time: { type: Type.STRING, description: 'HH:mm, 24-hour' },
    durationMinutes: { type: Type.INTEGER },
    priority: oneOf(PRIORITIES),
    area: oneOf(AREAS),
    sessionKind: oneOf(SESSION_KINDS),
    role: oneOf(ROLES),
    studentName: str,
    location: str,
    provider: str,
    category: oneOf(CATEGORIES),
    status: oneOf(STATUSES),
  },
  required: ['type'],
}

export const ACTION_RULES = [
  'You can change her data by adding entries to "actions". Only do it when her latest message clearly asks',
  'for that change; never for a question, a maybe, or something said earlier that was already handled.',
  'Available actions and what each needs:',
  '- create_task: title (required); date = due date if she gives one; priority (default medium);',
  '  area: yoga, appointments or others (default others).',
  '- complete_task: ref = the task tag (t#) from the schedule.',
  '- create_session (a yoga class): date and time (required); title (name it yourself if she does not,',
  '  short and in her language, e.g. "瑜伽课" or "私教课 · Amy"); durationMinutes (default 60);',
  '  sessionKind (one-on-one with a student, group-class, workshop, self-practice); role: teaching (default)',
  '  or attending when she joins as a student; studentName if she names one; location if given.',
  '- create_appointment (beauty or health): provider (shop, salon or clinic), date and time (required);',
  '  title (name it yourself if she does not, e.g. "做脸");',
  '  durationMinutes (default 60); category (facial, hair, nails, massage, body, medical, other); location if given.',
  '- reschedule: ref = tag of the session (s#), appointment (a#) or task (t#); the new date and/or time.',
  '  Keep the old time when she only changes the day; durationMinutes only if she changes the length.',
  '- update: ref = tag of the item to edit, plus only the fields she wants changed. Tasks: title, priority,',
  '  area, status (todo, doing, done). Sessions: title, location, studentName, sessionKind, role,',
  '  status (planned, tbc, done, cancelled). Appointments: title, provider, location, category,',
  '  status (upcoming, tbc, done, cancelled). Use reschedule, not update, for a new date or time.',
  '- cancel: ref = tag of a session (s#) or appointment (a#) that is called off but should stay on record.',
  '- delete: ref = tag of a session, appointment or task she wants removed completely. The app asks her',
  '  to confirm before anything is deleted, so in "reply" say you will remove it once she confirms.',
  '  Prefer cancel for sessions and appointments unless she clearly says delete or remove.',
  'Turn relative dates ("next Wednesday", "tomorrow") into yyyy-MM-dd using today\'s date from the schedule.',
  'If a required detail is missing or unclear (no time, which of two students, which task), do not guess:',
  'ask one short question in "reply" and leave "actions" empty.',
  'Items in the past (from the "Past" section) can be updated, cancelled or deleted too.',
  'Beauty packages are read-only: answer questions about them, but you cannot change them.',
  'When you do make changes, say briefly what you did in "reply" (the app shows an Undo button), and put',
  'the tags of any existing items you changed in "items".',
  'Never say in "reply" that something was added, changed, cancelled or removed unless the matching',
  'action is in "actions" with every required field filled in. Saying it without the action is a lie to Kelly.',
].join('\n')

/** Titles used when the AI leaves one out, so a clear request isn't dropped over a missing name. */
const DEFAULT_SESSION_TITLE = '瑜伽课'
const DEFAULT_APPOINTMENT_TITLES: Record<(typeof CATEGORIES)[number], string> = {
  facial: '做脸',
  hair: '做头发',
  nails: '做指甲',
  massage: '按摩',
  body: '身体护理',
  medical: '看诊',
  other: '预约',
}

const DATE = /^\d{4}-\d{2}-\d{2}$/
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/
const REF = /^[sat]\d{1,3}$/

function text(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const v = value.trim().slice(0, max)
  return v || undefined
}

function pick<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  return allowed.includes(value as T) ? (value as T) : undefined
}

/**
 * Keeps only well-formed actions with what each type needs. Anything malformed is dropped
 * rather than half-applied; at most 5 per reply.
 */
export function cleanActions(raw: unknown): Action[] {
  if (!Array.isArray(raw)) return []
  const out: Action[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const a = item as Record<string, unknown>
    const type = pick(a.type, ACTION_TYPES)
    if (!type) continue
    const date = typeof a.date === 'string' && DATE.test(a.date) ? a.date : undefined
    const time = typeof a.time === 'string' && TIME.test(a.time) ? a.time : undefined
    const ref = typeof a.ref === 'string' && REF.test(a.ref) ? a.ref : undefined
    const duration =
      typeof a.durationMinutes === 'number' && a.durationMinutes >= 5 && a.durationMinutes <= 600
        ? Math.round(a.durationMinutes)
        : undefined
    const action: Action = {
      type,
      ref,
      title: text(a.title, 120),
      date,
      time,
      durationMinutes: duration,
      priority: pick(a.priority, PRIORITIES),
      area: pick(a.area, AREAS),
      sessionKind: pick(a.sessionKind, SESSION_KINDS),
      role: pick(a.role, ROLES),
      studentName: text(a.studentName, 60),
      location: text(a.location, 120),
      provider: text(a.provider, 80),
      category: pick(a.category, CATEGORIES),
    }

    if (!action.title && type === 'create_session') action.title = DEFAULT_SESSION_TITLE
    if (!action.title && type === 'create_appointment') action.title = DEFAULT_APPOINTMENT_TITLES[action.category ?? 'other']

    const status = pick(a.status, STATUSES)
    action.status = status
    const editFields = [
      action.title, action.priority, action.area, action.sessionKind, action.role,
      action.studentName, action.location, action.provider, action.category, status,
    ]
    const valid =
      (type === 'create_task' && action.title) ||
      (type === 'complete_task' && ref?.startsWith('t')) ||
      (type === 'create_session' && action.title && date && time) ||
      (type === 'create_appointment' && action.title && action.provider && date && time) ||
      (type === 'reschedule' && ref && (date || time)) ||
      (type === 'update' && ref && editFields.some((f) => f !== undefined)) ||
      (type === 'cancel' && ref && /^[sa]/.test(ref)) ||
      (type === 'delete' && ref)
    if (!valid) {
      // Logged so a dropped request shows up in the function logs (no personal data beyond the action).
      console.warn('Dropped an incomplete action:', JSON.stringify(a).slice(0, 300))
      continue
    }

    // Drop undefined fields and exact duplicates in the same reply.
    const clean = Object.fromEntries(Object.entries(action).filter(([, v]) => v !== undefined)) as unknown as Action
    const key = JSON.stringify(clean)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(clean)
    if (out.length === 5) break
  }
  return out
}

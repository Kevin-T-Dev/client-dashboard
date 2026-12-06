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
  /** Optional fields Kelly said to leave empty ("不用地点"), so the app stops asking for them. */
  skipped?: SkippableField[]
}

/**
 * What each new item must have before it is created, mirroring the dashboard's own forms
 * (SessionDialog, AppointmentDialog, TaskDialog) plus the date and time the form fills in itself.
 * `location` is optional in the yoga form, but Kelly wants to be asked; she can say "不用" to skip it.
 */
export type Field = 'title' | 'date' | 'time' | 'location' | 'provider'
const SKIPPABLE = ['location'] as const
type SkippableField = (typeof SKIPPABLE)[number]

export const REQUIRED_FIELDS: Partial<Record<ActionType, Field[]>> = {
  create_session: ['date', 'time', 'title', 'location'],
  create_appointment: ['date', 'time', 'title', 'provider'],
  create_task: ['title'],
}

/** A new item that is still missing required details; the app asks Kelly for them. */
export interface Draft {
  action: Action
  missing: Field[]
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
    endTime: { ...str, description: 'HH:mm, when she gives an end time ("9点到10点" → time 09:00, endTime 10:00)' },
    priority: oneOf(PRIORITIES),
    area: oneOf(AREAS),
    sessionKind: oneOf(SESSION_KINDS),
    role: oneOf(ROLES),
    studentName: str,
    location: str,
    provider: str,
    category: oneOf(CATEGORIES),
    status: oneOf(STATUSES),
    skipped: { type: Type.ARRAY, items: oneOf(SKIPPABLE) },
  },
  required: ['type'],
}

export const ACTION_RULES = [
  'You can change her data by adding entries to "actions". Only do it when her latest message clearly asks',
  'for that change; never for a question, a maybe, or something said earlier that was already handled.',
  'Fill each field with only its own detail, copied from her words. Never put the whole request, a',
  'sentence or other details into "title" or "location". title = a short name of 2 to 12 characters;',
  'location = only the place; time = the start in 24-hour HH:mm; endTime = the end if she gives one.',
  'Examples (today 2026-12-06, a Sunday):',
  '- "帮我create一个yoga课 地点在eco botanic的yoga pelangi 早上9点开始到早上10点" →',
  '  {"type":"create_session","title":"Yoga课","location":"Eco Botanic Yoga Pelangi","time":"09:00",',
  '  "endTime":"10:00"} (no day given: leave date out; the app will ask)',
  '- "下星期三下午3点在 Glow 做脸" → {"type":"create_appointment","title":"做脸","provider":"Glow",',
  '  "category":"facial","date":"2026-12-09","time":"15:00"}',
  '- "提醒我买瑜伽垫" → {"type":"create_task","title":"买瑜伽垫"}',
  'Available actions and what each needs:',
  '- create_task: title (required); date = due date if she gives one; priority (default medium);',
  '  area: yoga, appointments or others (default others).',
  '- complete_task: ref = the task tag (t#) from the schedule.',
  '- create_session (a yoga class): title, date, time and location (all required); durationMinutes (default 60);',
  '  sessionKind (one-on-one with a student, group-class, workshop, self-practice); role: teaching (default)',
  '  or attending when she joins as a student; studentName if she names one; location if given.',
  '- create_appointment (beauty or health): title, provider (shop, salon or clinic), date and time (all required);',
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
  'Adding something new is a short conversation, like filling in the form together:',
  '- Always put the create action in "actions" with every detail she has given so far, even when some',
  '  required ones are missing. Never invent a missing title, location, shop, date or time. The app checks',
  '  the action against the form and, if anything is missing, asks her for it and keeps the rest.',
  '- If she says she does not need a location ("不用地点", "没有地点"), put "location" in "skipped".',
  'For other changes, if it is unclear which item she means (which of two students, which task),',
  'ask one short question in "reply" and leave "actions" empty.',
  'Items in the past (from the "Past" section) can be updated, cancelled or deleted too.',
  'Beauty packages are read-only: answer questions about them, but you cannot change them.',
  'When you do make changes, say briefly what you did in "reply" (the app shows an Undo button), and put',
  'the tags of any existing items you changed in "items".',
  'Never say in "reply" that something was added, changed, cancelled or removed unless the matching',
  'action is in "actions" with every required field filled in. Saying it without the action is a lie to Kelly.',
].join('\n')

const DATE = /^\d{4}-\d{2}-\d{2}$/
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/
const REF = /^[sat]\d{1,3}$/

/** "2026-12-13", "2026-12-13T09:00:00Z" or "2026-12-3" → "2026-12-13"-style date, else undefined. */
function normDate(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const m = value.match(/(\d{4})-(\d{1,2})-(\d{1,2})/)
  if (!m) return undefined
  const v = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`
  return DATE.test(v) ? v : undefined
}

/** "9:00", "09:00:00" or "2026-12-13T09:00:00Z" → "09:00", else undefined. */
function normTime(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const m = value.match(/(?:^|T|\s)(\d{1,2}):(\d{2})/)
  if (!m) return undefined
  const v = `${m[1].padStart(2, '0')}:${m[2]}`
  return TIME.test(v) ? v : undefined
}

/** Minutes from start to end on the same day ("09:00" → "10:30" = 90), if that's a sensible length. */
function minutesBetween(start: string, end: string): number | undefined {
  const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3))
  const diff = toMin(end) - toMin(start)
  return diff >= 5 && diff <= 600 ? diff : undefined
}

/**
 * A title or place, rejected when the AI has stuffed a sentence into it ("瑜伽课观摩或练习，待定主题，
 * 地点在…"). Rejected means missing, so the app asks Kelly for it instead of saving a paragraph.
 */
function shortName(value: unknown, max = 40): string | undefined {
  // Weaker models sometimes glue a date onto the name ("测试瑜伽课S2026-12-13T09:00:00Z"): cut it off.
  const v = text(typeof value === 'string' ? value.replace(/\s*[A-Z]?\d{4}-\d{1,2}-\d{1,2}.*$/, '') : value, 200)
  if (!v) return undefined
  const sentence = /[，。；！？,;!?]/.test(v) && v.length > 15
  return v.length > max || sentence ? undefined : v
}

/**
 * A place or address. Commas are normal in an address ("C01-04, Sky Trees, Jalan Indah 15/2"), so only
 * a full sentence (。！？) or something far too long counts as the AI stuffing other details in.
 */
function placeName(value: unknown): string | undefined {
  const v = text(value, 300)
  if (!v) return undefined
  return v.length > 150 || /[。！？!?]/.test(v) ? undefined : v
}

function text(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const v = value.trim().slice(0, max)
  return v || undefined
}

function pick<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  return allowed.includes(value as T) ? (value as T) : undefined
}

/** Which required fields an action still lacks (only for new items; see REQUIRED_FIELDS). */
export function missingFields(action: Action): Field[] {
  const skipped = new Set<string>(action.skipped ?? [])
  return (REQUIRED_FIELDS[action.type] ?? []).filter((f) => action[f] === undefined && !skipped.has(f))
}

export interface CleanResult {
  /** Complete, valid actions the dashboard can apply now. */
  actions: Action[]
  /** The first new item that still needs details from Kelly, if any. */
  draft: Draft | null
  /** Actions thrown away as malformed. */
  dropped: number
}

/**
 * Checks each action against what the dashboard's forms require. Complete ones are kept (at most 5);
 * a new item with details missing becomes the draft so the app can ask for them; anything else
 * malformed is dropped rather than half-applied. `draft`, when given, is the item already being
 * filled in: its details are carried into a new action of the same type the AI forgot to repeat.
 */
export function cleanActions(raw: unknown, draft?: Draft | null): CleanResult {
  const result: CleanResult = { actions: [], draft: null, dropped: 0 }
  if (!Array.isArray(raw)) return result
  const out = result.actions
  const seen = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const a = item as Record<string, unknown>
    const type = pick(a.type, ACTION_TYPES)
    if (!type) continue
    const date = normDate(a.date)
    const time = normTime(a.time)
    const ref = typeof a.ref === 'string' && REF.test(a.ref) ? a.ref : undefined
    const endTime = normTime(a.endTime)
    const duration =
      typeof a.durationMinutes === 'number' && a.durationMinutes >= 5 && a.durationMinutes <= 600
        ? Math.round(a.durationMinutes)
        : time && endTime
          ? minutesBetween(time, endTime)
          : undefined
    const action: Action = {
      type,
      ref,
      title: shortName(a.title),
      date,
      time,
      durationMinutes: duration,
      priority: pick(a.priority, PRIORITIES),
      area: pick(a.area, AREAS),
      sessionKind: pick(a.sessionKind, SESSION_KINDS),
      role: pick(a.role, ROLES),
      studentName: text(a.studentName, 60),
      location: placeName(a.location),
      provider: text(a.provider, 80),
      category: pick(a.category, CATEGORIES),
    }
    const skipped = Array.isArray(a.skipped) ? a.skipped.filter((f): f is SkippableField => SKIPPABLE.includes(f)) : []
    if (skipped.length) action.skipped = [...new Set(skipped)]
    // A location given explicitly overrides an earlier "skip".
    if (action.location && action.skipped) action.skipped = action.skipped.filter((f) => f !== 'location')
    // Carry over what Kelly already gave for the item being filled in, if the AI didn't repeat it.
    // Not into a different new item of the same kind (another name), which starts fresh.
    if (draft && draft.action.type === type && (!action.title || !draft.action.title || action.title === draft.action.title)) {
      for (const [key, value] of Object.entries(draft.action)) {
        const k = key as keyof Action
        if (action[k] === undefined) (action as unknown as Record<string, unknown>)[k] = value
      }
    }

    // New items: compare with the form. Missing details make it a draft instead of dropping it.
    if (REQUIRED_FIELDS[type]) {
      const missing = missingFields(action)
      if (missing.length) {
        if (!result.draft) {
          const clean = Object.fromEntries(Object.entries(action).filter(([, v]) => v !== undefined)) as unknown as Action
          result.draft = { action: clean, missing }
        } else result.dropped++
        continue
      }
    }

    const status = pick(a.status, STATUSES)
    action.status = status
    const editFields = [
      action.title, action.priority, action.area, action.sessionKind, action.role,
      action.studentName, action.location, action.provider, action.category, status,
    ]
    const valid =
      (type === 'create_task' && action.title) ||
      (type === 'complete_task' && ref?.startsWith('t')) ||
      (type === 'create_session' && action.title && action.date && action.time) ||
      (type === 'create_appointment' && action.title && action.provider && action.date && action.time) ||
      (type === 'reschedule' && ref && (date || time)) ||
      (type === 'update' && ref && editFields.some((f) => f !== undefined)) ||
      (type === 'cancel' && ref && /^[sa]/.test(ref)) ||
      (type === 'delete' && ref)
    if (!valid) {
      // Logged so a dropped request shows up in the function logs (no personal data beyond the action).
      console.warn('Dropped an incomplete action:', JSON.stringify(a).slice(0, 300))
      result.dropped++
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
  return result
}

/** Checks a draft sent back by the app, so only well-formed fields are trusted. */
export function cleanDraft(raw: unknown): Draft | null {
  if (!raw || typeof raw !== 'object') return null
  const { draft } = cleanActions([(raw as { action?: unknown }).action])
  return draft
}

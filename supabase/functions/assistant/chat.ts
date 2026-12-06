import { GoogleGenAI, Type } from 'npm:@google/genai@^1'
import { ACTION_RULES, ACTION_SCHEMA, cleanActions, cleanDraft, type Action, type Draft, type Field } from './actions.ts'
import { extractDetails } from './extract.ts'
import { config as env } from './config.ts'

// Created on first use, so a missing key is reported clearly instead of crashing at start-up.
let ai: GoogleGenAI | null = null
const gemini = () => (ai ??= new GoogleGenAI({ apiKey: env.geminiKey }))

export interface ChatMessage {
  role: 'user' | 'assistant'
  text: string
}

export interface ChatRequest {
  messages: ChatMessage[]
  lang: 'zh' | 'en'
  /** Local date and time on Kelly's device, e.g. "Saturday, 5 December 2026, 16:52". */
  now: string
  /** The next two weeks as plain text (titles and times only), so she can ask about them. */
  context?: string
  /** A new item Kelly is part-way through adding, from the previous reply. */
  draft?: Draft | null
}

const MAX_MESSAGES = 20
const MAX_TEXT = 1000
const MAX_CONTEXT = 20000

/** Checks the request body and returns a clean copy, or an error message. */
export function parseChatRequest(body: unknown): ChatRequest | string {
  if (!body || typeof body !== 'object') return 'Body must be JSON.'
  const b = body as Record<string, unknown>
  if (!Array.isArray(b.messages) || b.messages.length === 0) return 'messages is required.'
  const messages: ChatMessage[] = []
  for (const m of b.messages.slice(-MAX_MESSAGES)) {
    const role = (m as ChatMessage)?.role
    const text = (m as ChatMessage)?.text
    if ((role !== 'user' && role !== 'assistant') || typeof text !== 'string' || !text.trim()) {
      return 'Each message needs a role (user or assistant) and text.'
    }
    messages.push({ role, text: text.trim().slice(0, MAX_TEXT) })
  }
  if (messages[messages.length - 1].role !== 'user') return 'The last message must be from the user.'
  return {
    messages,
    lang: b.lang === 'en' ? 'en' : 'zh',
    now: typeof b.now === 'string' ? b.now.slice(0, 100) : new Date().toISOString(),
    context: typeof b.context === 'string' ? b.context.slice(0, MAX_CONTEXT) : undefined,
    draft: cleanDraft(b.draft),
  }
}

/** Tells the AI which item is being filled in, so her answer ("在 Just Yoga，叫晨练") completes it. */
function draftNote(draft: Draft | null | undefined): string {
  if (!draft) return ''
  const { type, ...given } = draft.action
  return [
    `IN PROGRESS: Kelly is adding a ${type}. Details so far: ${JSON.stringify(given)}.`,
    `Still missing: ${draft.missing.join(', ')}. If her latest message gives any of them (or says to skip the`,
    `location), return the ${type} action again with ALL details (the ones above plus the new ones).`,
    'If she cancels ("算了", "不用了") or clearly changes the subject, leave it out of "actions".',
  ].join('\n')
}

function systemPrompt({ lang, now, context, draft }: ChatRequest): string {
  return [
    "You are Kelly's friendly personal assistant inside her dashboard. Kelly is a yoga instructor;",
    'the dashboard holds her yoga sessions, students, lesson plans, beauty appointments, packages and tasks.',
    'Your reply is read aloud, and the app shows the items you point to as cards under it. So:',
    '- "reply": one to three short spoken sentences, plain text only (no markdown, lists, emoji, links or tags).',
    '- When the answer involves specific sessions, appointments or tasks, summarise in the reply',
    '  (for example "Next week you have three classes and one facial.") instead of reading out every item,',
    '  and put their tags from the schedule (like "s1", "a2", "t3") in "items", in time order, at most 12.',
    '- Leave "items" empty when no specific item is relevant.',
    'When she asks for advice ("what time do you reckon", "when should I book", "plan my day"):',
    '- Look at what is already booked that day and the days around it, and suggest one or two concrete',
    '  times that leave breathing room for travel and rest. Mention public holidays and likely traffic',
    '  or crowds when relevant (she lives around Johor Bahru, Malaysia).',
    '- Give the reason in a few words, then offer to add it. Do not create anything until she agrees,',
    '  unless she has clearly asked you to add it already.',
    `- Reply in ${lang === 'zh' ? 'Simplified Chinese' : 'English'}, unless she writes in another language; then match her.`,
    ACTION_RULES,
    draftNote(draft),
    "If you don't know something about her schedule, say so; never invent sessions, names, times or tags.",
    `Current local time: ${now}.`,
    context ?? 'Her schedule was not provided.',
  ].join('\n')
}

export interface ChatReply {
  reply: string
  /** Tags from the schedule context ("s1", "a2", "t3") for the app to show as cards. */
  items: string[]
  /** Changes for the dashboard to apply, each with an Undo. */
  actions: Action[]
  /** A new item still missing details; the reply asks Kelly for them. */
  draft: Draft | null
}

const RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    reply: { type: Type.STRING },
    items: { type: Type.ARRAY, items: { type: Type.STRING } },
    actions: { type: Type.ARRAY, items: ACTION_SCHEMA },
  },
  required: ['reply', 'items', 'actions'],
}

/**
 * A reply that says a change was made ("已为您安排", "已添加", "帮你取消了"…). Used to catch the AI
 * claiming it did something when no usable action came with the reply.
 */
const DONE_VERBS = '(添加|安排|排上|排好|排了|加上|加入|加了|加到|放上|放进|放好|订好|约好|创建|新增|设定|设置|改|更新|调整|移到|改到|取消|删除|移除|完成|标记)'
const CLAIMS_DONE = new RegExp(
  [
    `已(经)?(为|帮|给)(您|你)[^。！？?!]{0,30}?${DONE_VERBS}`, // 已为您将…排上了
    `我[^。！？?!]{0,4}已(经)?[^。！？?!]{0,30}?${DONE_VERBS}`, // 我已经把…加上了
    `帮(您|你)[^。！？?!吗]{0,30}?${DONE_VERBS}[^。！？?!吗]{0,10}了`, // 帮你…加上了
    "I('ve| have) (added|scheduled|booked|created|moved|updated|cancelled|deleted|removed)",
  ].join('|'),
  'i',
)

const NOT_DONE_ZH = '抱歉，刚才这一项我其实没能完成。请再说一次日期、时间和名称，我马上帮你加上。'

/** How to ask for each missing detail, per kind of item. */
const ASK: Record<string, Partial<Record<Field, string>>> = {
  create_session: {
    date: '是哪一天',
    time: '几点开始',
    title: '叫什么名字',
    location: '在哪里上课（不需要地点的话说“不用”）',
  },
  create_appointment: { date: '是哪一天', time: '几点', title: '是做什么项目', provider: '是哪家店' },
  create_task: { title: '要做的事情是什么' },
}
const ITEM_NAME: Record<string, string> = {
  create_session: '这节瑜伽课',
  create_appointment: '这个预约',
  create_task: '这个待办',
}

/** One question listing everything still missing, e.g. "好的！这节瑜伽课叫什么名字，在哪里上课？". */
export function askFor(draft: Draft): string {
  const asks = draft.missing.map((f) => ASK[draft.action.type]?.[f] ?? f)
  return `好的！${ITEM_NAME[draft.action.type] ?? ''}${asks.join('，')}？`
}

const ASKS_BACK = /[？?]\s*$/

const CREATES = new Set(['create_session', 'create_appointment'])
const isTime = (v: unknown) => typeof v === 'string' && /^\d{2}:\d{2}$/.test(v)
const isDate = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)

/**
 * Safety net: fills in the date, time, end time and place of a new class or appointment from Kelly's
 * latest message when the AI left them out or garbled them. Never overrides a valid value the AI gave.
 * If she is answering the app's question but the AI returned nothing, the answer is still applied.
 */
function fillFromMessage(raw: unknown, previous: Draft | null, request: ChatRequest): unknown[] {
  const list = Array.isArray(raw) ? raw.filter((a) => a && typeof a === 'object').map((a) => ({ ...a })) : []
  const latest = [...request.messages].reverse().find((m) => m.role === 'user')?.text ?? ''
  const found = extractDetails(latest, request.now)
  if (!Object.keys(found).length) return list

  let creates = list.filter((a) => CREATES.has(String((a as Record<string, unknown>).type)))
  // Only treat it as an answer when it isn't a question or a "never mind" ("明天有什么安排？" must not
  // turn the half-filled class into one booked for tomorrow).
  const answering = !/[？?]|吗|什么|哪|几时|多少|算了|不用了|取消/.test(latest)
  if (!creates.length && answering && previous && CREATES.has(previous.action.type)) {
    const answer: Record<string, unknown> = { type: previous.action.type }
    list.push(answer)
    creates = [answer]
  }
  for (const action of creates as Record<string, unknown>[]) {
    if (found.date && !isDate(action.date)) action.date = found.date
    if (found.time && !isTime(action.time)) action.time = found.time
    // An explicit range in her words ("9点到11点") decides the length, even over a default the AI filled in.
    if (found.endTime && found.time && (action.time === undefined || action.time === found.time)) {
      action.endTime = found.endTime
      delete action.durationMinutes
    }
    if (found.location) {
      const placeKey = action.type === 'create_appointment' ? 'provider' : 'location'
      if (typeof action[placeKey] !== 'string' || !action[placeKey]) action[placeKey] = found.location
    }
  }
  return list
}

/**
 * Reads Gemini's JSON answer; falls back to plain text if it isn't valid JSON.
 * `previous` is the draft that was in progress before this message.
 */
export function parseReply(raw: string, previous: Draft | null = null, request?: ChatRequest): ChatReply {
  try {
    const data = JSON.parse(raw) as { reply?: unknown; items?: unknown; actions?: unknown }
    // Logged (trimmed) so a wrong field can be traced back to what the AI actually sent.
    console.log('AI actions:', JSON.stringify(data.actions ?? []).slice(0, 600))
    if (request) data.actions = fillFromMessage(data.actions, previous, request)
    let reply = typeof data.reply === 'string' ? data.reply.trim() : ''
    const items = Array.isArray(data.items)
      ? [...new Set(data.items.filter((i): i is string => typeof i === 'string' && /^[sat]\d{1,3}$/.test(i)))].slice(0, 12)
      : []
    const cleaned = cleanActions(data.actions, previous)
    const { actions } = cleaned
    let { draft } = cleaned
    const asked = Array.isArray(data.actions) ? data.actions.length : 0
    // The AI is still asking about the item in progress without repeating it: keep it alive.
    if (!draft && previous && asked === 0 && ASKS_BACK.test(reply)) draft = previous

    if (draft) {
      // Something is still missing: ask for exactly what the form needs. The AI's own question is kept
      // when it has one; otherwise (or if it wrongly claims the item was added) the app's question is used.
      // The app's own question always matches the card exactly (the AI's wording could ask for things
      // she already gave). Anything else that was done in the same reply is kept in front of it.
      reply = actions.length > 0 && !ASKS_BACK.test(reply) ? `${reply} ${askFor(draft)}` : askFor(draft)
    } else if (ASKS_BACK.test(reply) && actions.some((x) => x.type.startsWith('create_'))) {
      // The item was completed (often from her answer to the app's question) but the AI is still asking:
      // confirm what was added instead, so the reply matches the green card.
      reply = actions
        .filter((x) => x.type.startsWith('create_'))
        .map((x) => `好的，已帮你加上「${x.title}」${x.date ? `（${x.date.slice(5).replace('-', '月')}日${x.time ? ` ${x.time}` : ''}）` : ''}。`)
        .join('')
    } else if (reply && actions.length === 0 && CLAIMS_DONE.test(reply)) {
      // Never let Kelly believe something was saved when it wasn't.
      console.warn(`Reply claims a change but none of the ${asked} actions were usable`)
      reply = NOT_DONE_ZH
    } else if (actions.length > 0 && cleaned.dropped > 0) {
      console.warn(`${asked - actions.length} of ${asked} actions were unusable`)
      reply = `${reply}（另外有一项没能完成，请再说一次。）`
    }
    // Valid JSON with an empty reply counts as a failed answer (the caller returns an error).
    return { reply, items, actions, draft }
  } catch {
    // Not JSON: use the text as is.
    return { reply: raw.trim(), items: [], actions: [], draft: previous }
  }
}

export class GeminiBusyError extends Error {}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Longest one model may take before the next one is tried (Gemini sometimes hangs instead of failing). */
const MODEL_TIMEOUT_MS = 15_000
/** Stop trying more models after this, so the app (which waits 50 s) always gets an answer. */
const TOTAL_BUDGET_MS = 38_000

class ModelTimeoutError extends Error {}

async function generate(request: ChatRequest, model: string, timeoutMs: number): Promise<ChatReply> {
  const started = Date.now()
  // A plain timer (kept alive, unlike AbortSignal.timeout's) that aborts the call when time is up.
  const controller = new AbortController()
  const timeout = controller.signal
  const clock = setTimeout(() => controller.abort(), timeoutMs)
  const call = gemini().models.generateContent({
    model,
    contents: request.messages.map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.text }],
    })),
    config: {
      systemInstruction: systemPrompt(request),
      // Lower than chat usually needs: dates and times must come out exactly right.
      temperature: 0.3,
      responseMimeType: 'application/json',
      responseSchema: RESPONSE_SCHEMA,
      abortSignal: timeout,
      // 2.5 Flash "thinks" before answering by default, which is slow; this task doesn't need it.
      ...(/^gemini-2\.5-flash/.test(model) ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
    },
  })
  // Belt and braces: give up even if the SDK ignores the abort signal.
  const timer = new Promise<never>((_, reject) =>
    timeout.addEventListener('abort', () => reject(new ModelTimeoutError(`${model} took over ${timeoutMs} ms`))),
  )
  try {
    const result = await Promise.race([call, timer])
    console.log(`Gemini ${model} answered in ${Date.now() - started} ms`)
    return parseReply(result.text ?? '', request.draft ?? null, request)
  } catch (err) {
    if (timeout.aborted) throw new ModelTimeoutError(`${model} took over ${timeoutMs} ms`)
    throw err
  } finally {
    clearTimeout(clock)
  }
}

/**
 * Models that just failed are skipped for a while, so every message doesn't wait 15 s on a model that
 * is overloaded or out of quota. Kept per server instance (warm instances serve many messages).
 */
const benchedUntil = new Map<string, number>()
const BENCH_MS = { timeout: 5 * 60_000, overloaded: 5 * 60_000, quota: 30 * 60_000, retired: 24 * 3600_000 }

function bench(model: string, why: keyof typeof BENCH_MS) {
  benchedUntil.set(model, Date.now() + BENCH_MS[why])
}

/**
 * Tries the main model, then each fallback in turn when the one before times out, is overloaded (503,
 * after one retry), has used up its free quota (429), no longer exists (404) or fails another way.
 * Kelly only sees "busy" once every model has failed or about 38 seconds have passed.
 */
export async function reply(request: ChatRequest): Promise<ChatReply> {
  const all = [...new Set([env.geminiModel, ...env.geminiFallbackModels])]
  const available = all.filter((m) => (benchedUntil.get(m) ?? 0) < Date.now())
  // If every model is benched, try them all anyway rather than refuse outright.
  const models = available.length ? available : all
  const deadline = Date.now() + TOTAL_BUDGET_MS
  for (const [i, model] of models.entries()) {
    for (let attempt = 1; ; attempt++) {
      const left = deadline - Date.now()
      // Out of time: answer "busy" now rather than let the app give up with "can't connect".
      if (left < 4_000) {
        console.warn(`Gave up after ${TOTAL_BUDGET_MS} ms without an answer (last tried ${model})`)
        throw new GeminiBusyError()
      }
      const last = i === models.length - 1
      try {
        return await generate(request, model, Math.min(MODEL_TIMEOUT_MS, left))
      } catch (err) {
        if (err instanceof ModelTimeoutError) {
          bench(model, 'timeout')
          console.warn(`${err.message}; ${last ? 'no more models to try' : `switching to ${models[i + 1]}`}`)
          if (last) throw new GeminiBusyError()
          break
        }
        const status = (err as { status?: number }).status
        const message = err instanceof Error ? err.message : String(err)
        if (status === 503 && attempt > 1) bench(model, 'overloaded')
        if (status === 429) bench(model, 'quota')
        if (status === 404) bench(model, 'retired')
        if (status === 503 && attempt === 1) {
          console.warn(`Gemini overloaded (503) on ${model}, retrying in 2 s`)
          await sleep(2000)
          continue
        }
        if (status === 429 && !last) {
          console.warn(`Free quota used up for ${model} (429); switching to ${models[i + 1]}`)
          break
        }
        if (status === 503 && !last) {
          console.warn(`Gemini still overloaded (503) on ${model}; switching to ${models[i + 1]}`)
          break
        }
        if (status === 404 && !last) {
          console.warn(`Model ${model} not found (404, probably retired); switching to ${models[i + 1]}`)
          break
        }
        if (status === 404) {
          console.warn(`Model ${model} not found (404, probably retired); no more models to try`)
          throw new GeminiBusyError()
        }
        if (!last && status !== 401 && status !== 403) {
          // Any other failure on one model (a bad answer, a setting it doesn't support): try the next.
          console.warn(`Gemini ${model} failed (${status ?? 'no status'}): ${message.slice(0, 300)}; switching to ${models[i + 1]}`)
          break
        }
        if (status === 429 || status === 503) {
          console.warn(
            status === 429
              ? `Gemini free quota used up for ${model} (429): ${message.slice(0, 600)}`
              : `Gemini still overloaded (503) on ${model} after a retry`,
          )
          throw new GeminiBusyError()
        }
        throw err
      }
    }
  }
  throw new GeminiBusyError()
}

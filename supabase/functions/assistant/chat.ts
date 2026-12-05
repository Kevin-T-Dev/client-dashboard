import { GoogleGenAI, Type } from 'npm:@google/genai@^1'
import { ACTION_RULES, ACTION_SCHEMA, cleanActions, type Action } from './actions.ts'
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
  }
}

function systemPrompt({ lang, now, context }: ChatRequest): string {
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

/** Reads Gemini's JSON answer; falls back to plain text if it isn't valid JSON. */
function parseReply(raw: string): ChatReply {
  try {
    const data = JSON.parse(raw) as { reply?: unknown; items?: unknown; actions?: unknown }
    const reply = typeof data.reply === 'string' ? data.reply.trim() : ''
    const items = Array.isArray(data.items)
      ? [...new Set(data.items.filter((i): i is string => typeof i === 'string' && /^[sat]\d{1,3}$/.test(i)))].slice(0, 12)
      : []
    // Valid JSON with an empty reply counts as a failed answer (the caller returns an error).
    return { reply, items, actions: cleanActions(data.actions) }
  } catch {
    // Not JSON: use the text as is.
    return { reply: raw.trim(), items: [], actions: [] }
  }
}

export class GeminiBusyError extends Error {}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function generate(request: ChatRequest, model: string): Promise<ChatReply> {
  const result = await gemini().models.generateContent({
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
    },
  })
  return parseReply(result.text ?? '')
}

/**
 * Tries the main model, and when its free quota is used up (429) switches to the lighter fallback
 * model, so Kelly gets the better answers while they last and never a "busy" message for quota alone.
 * A 503 (temporarily overloaded) gets one retry on the same model after 2 seconds.
 */
export async function reply(request: ChatRequest): Promise<ChatReply> {
  const models = [...new Set([env.geminiModel, env.geminiFallbackModel])]
  for (const [i, model] of models.entries()) {
    const last = i === models.length - 1
    for (let attempt = 1; ; attempt++) {
      try {
        return await generate(request, model)
      } catch (err) {
        const status = (err as { status?: number }).status
        const message = err instanceof Error ? err.message : String(err)
        if (status === 503 && attempt === 1) {
          console.warn(`Gemini overloaded (503) on ${model}, retrying in 2 s`)
          await sleep(2000)
          continue
        }
        if (status === 429 && !last) {
          console.warn(`Free quota used up for ${model} (429); switching to ${models[i + 1]}`)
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

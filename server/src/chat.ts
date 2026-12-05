import { GoogleGenAI, Type } from '@google/genai'
import { ACTION_RULES, ACTION_SCHEMA, cleanActions, type Action } from './actions.ts'
import { env } from './env.ts'

const ai = new GoogleGenAI({ apiKey: env.geminiKey })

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
const MAX_CONTEXT = 14000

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

async function generate(request: ChatRequest): Promise<ChatReply> {
  const result = await ai.models.generateContent({
    model: env.geminiModel,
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
 * Gemini answers 503 when it is overloaded (common on the free tier) and 429 when a free-tier
 * limit is reached. A 503 usually clears within seconds, so try once more before giving up.
 */
export async function reply(request: ChatRequest): Promise<ChatReply> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await generate(request)
    } catch (err) {
      const status = (err as { status?: number }).status
      const message = err instanceof Error ? err.message : String(err)
      if (status === 503 && attempt === 1) {
        console.warn('Gemini overloaded (503), retrying in 2 s')
        await sleep(2000)
        continue
      }
      if (status === 429 || status === 503) {
        console.warn(
          status === 429
            ? `Gemini free-tier limit reached (429) for model ${env.geminiModel}: ${message.slice(0, 300)}`
            : 'Gemini still overloaded (503) after a retry',
        )
        throw new GeminiBusyError()
      }
      throw err
    }
  }
}

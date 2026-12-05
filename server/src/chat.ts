import { GoogleGenAI } from '@google/genai'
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
const MAX_CONTEXT = 6000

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
    'Your replies are read aloud, so:',
    '- Answer in one to three short sentences unless she asks for more.',
    '- Plain text only: no markdown, lists, emoji or links.',
    `- Reply in ${lang === 'zh' ? 'Simplified Chinese' : 'English'}, unless she writes in another language; then match her.`,
    'You cannot change her data yet. If she asks you to add, move or delete something,',
    'say kindly that this is coming soon and she can do it in the dashboard for now.',
    "If you don't know something about her schedule, say so; never invent sessions, names or times.",
    `Current local time: ${now}.`,
    context ?? 'Her schedule was not provided.',
  ].join('\n')
}

export class GeminiBusyError extends Error {}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function generate(request: ChatRequest): Promise<string> {
  const result = await ai.models.generateContent({
    model: env.geminiModel,
    contents: request.messages.map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.text }],
    })),
    config: { systemInstruction: systemPrompt(request), temperature: 0.6 },
  })
  return result.text?.trim() ?? ''
}

/**
 * Gemini answers 503 when it is overloaded (common on the free tier) and 429 when a free-tier
 * limit is reached. A 503 usually clears within seconds, so try once more before giving up.
 */
export async function reply(request: ChatRequest): Promise<string> {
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

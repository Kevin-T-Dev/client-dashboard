import { getSupabase, isSupabaseConfigured } from '@/lib/supabase'
import type { AssistantAction } from './actions'
import type { ChatContext, ItemRef } from './brief'

export interface ChatMessage {
  role: 'user' | 'assistant'
  text: string
}

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL?.trim().replace(/\/$/, '')
const publishableKey = (
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? import.meta.env.VITE_SUPABASE_ANON_KEY
)?.trim()

/** Where the assistant runs: the "assistant" Supabase Edge Function. */
const BASE = supabaseUrl ? `${supabaseUrl}/functions/v1/assistant` : ''

/** Chat needs somewhere to send messages and a signed-in Supabase user. */
export function chatAvailable(): boolean {
  return !!BASE && isSupabaseConfigured()
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export type ChatErrorCode =
  | 'signed-out'
  | 'not-approved'
  | 'rate-limited'
  | 'busy'
  | 'offline'
  | 'failed'

export class ChatError extends Error {
  code: ChatErrorCode
  constructor(code: ChatErrorCode) {
    super(code)
    this.code = code
  }
}

const STATUS_CODES: Record<number, ChatErrorCode> = {
  401: 'signed-out',
  403: 'not-approved',
  429: 'rate-limited',
  503: 'busy',
}

/** A new item Kelly is part-way through adding; the server asks her for the `missing` details. */
export interface ChatDraft {
  action: AssistantAction
  missing: ('title' | 'date' | 'time' | 'location' | 'provider')[]
}

export interface ChatAnswer {
  reply: string
  /** Schedule items the reply talks about, shown as cards under it. */
  cards: ItemRef[]
  /** Changes the AI asked the dashboard to make. */
  actions: AssistantAction[]
  /** Set while a new item still needs details; send it back with the next message. */
  draft: ChatDraft | null
}

/** Sends the conversation to the server and returns the assistant's reply and its cards. */
export async function sendChat(
  messages: ChatMessage[],
  context: ChatContext,
  draft: ChatDraft | null = null,
): Promise<ChatAnswer> {
  if (!chatAvailable()) throw new ChatError('offline')
  const { data } = await getSupabase().auth.getSession()
  const token = data.session?.access_token
  if (!token) throw new ChatError('signed-out')

  const now = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'full', timeStyle: 'short' }).format(new Date())

  const send = () =>
    fetch(`${BASE}/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        ...(publishableKey ? { apikey: publishableKey } : {}),
      },
      body: JSON.stringify({ messages: messages.slice(-20), lang: 'zh', now, context: context.text, draft }),
      // The server gives up and answers "busy" after about 40 s, so this only trips if the network drops.
      signal: AbortSignal.timeout(50_000),
    })

  // A request can get lost on the way (a network blip, or Supabase's gateway answering 5xx before the
  // function runs). Try once more after a short pause. Safe: nothing is changed until a reply arrives.
  // Not retried: timeouts, and real answers such as 401, 403, 429 or 503 (busy, already retried server-side).
  let res: Response | undefined
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      res = await send()
      if (attempt === 1 && (res.status === 500 || res.status === 502 || res.status === 504 || res.status >= 520)) {
        await sleep(1200)
        continue
      }
      break
    } catch (err) {
      const timedOut = err instanceof DOMException && err.name === 'TimeoutError'
      if (timedOut || attempt === 2) throw new ChatError('offline')
      await sleep(1200)
    }
  }
  if (!res) throw new ChatError('offline')
  if (!res.ok) throw new ChatError(STATUS_CODES[res.status] ?? 'failed')
  const body = (await res.json()) as {
    reply?: string
    items?: string[]
    actions?: AssistantAction[]
    draft?: ChatDraft | null
  }
  if (!body.reply) throw new ChatError('failed')
  // Tags the AI made up, or that point outside this context, are dropped.
  const cards = (body.items ?? []).map((tag) => context.refs[tag]).filter((ref): ref is ItemRef => !!ref)
  return {
    reply: body.reply,
    cards,
    actions: Array.isArray(body.actions) ? body.actions : [],
    draft: body.draft && Array.isArray(body.draft.missing) ? body.draft : null,
  }
}

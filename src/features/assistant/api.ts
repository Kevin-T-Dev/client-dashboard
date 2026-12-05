import { getSupabase, isSupabaseConfigured } from '@/lib/supabase'
import type { AssistantAction } from './actions'
import type { ChatContext, ItemRef } from './brief'

export interface ChatMessage {
  role: 'user' | 'assistant'
  text: string
}

/** The assistant server. In local dev it defaults to the server's own port. */
const BASE = (
  import.meta.env.VITE_ASSISTANT_API_URL?.trim() || (import.meta.env.DEV ? 'http://localhost:3000' : '')
).replace(/\/$/, '')

/** Chat needs the server URL and a signed-in Supabase user. */
export function chatAvailable(): boolean {
  return !!BASE && isSupabaseConfigured()
}

/**
 * Render's free plan puts the server to sleep after 15 idle minutes and takes about a minute to
 * wake. Pinging when the dashboard opens means it is usually awake by the time Kelly talks.
 */
export function wakeServer(): void {
  if (BASE) void fetch(`${BASE}/health`).catch(() => {})
}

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

export interface ChatAnswer {
  reply: string
  /** Schedule items the reply talks about, shown as cards under it. */
  cards: ItemRef[]
  /** Changes the AI asked the dashboard to make. */
  actions: AssistantAction[]
}

/** Sends the conversation to the server and returns the assistant's reply and its cards. */
export async function sendChat(messages: ChatMessage[], context: ChatContext): Promise<ChatAnswer> {
  if (!chatAvailable()) throw new ChatError('offline')
  const { data } = await getSupabase().auth.getSession()
  const token = data.session?.access_token
  if (!token) throw new ChatError('signed-out')

  const now = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'full', timeStyle: 'short' }).format(new Date())

  let res: Response
  try {
    res = await fetch(`${BASE}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ messages: messages.slice(-20), lang: 'zh', now, context: context.text }),
      // Long enough to ride out a cold start on Render's free plan.
      signal: AbortSignal.timeout(75_000),
    })
  } catch {
    throw new ChatError('offline')
  }
  if (!res.ok) throw new ChatError(STATUS_CODES[res.status] ?? 'failed')
  const body = (await res.json()) as { reply?: string; items?: string[]; actions?: AssistantAction[] }
  if (!body.reply) throw new ChatError('failed')
  // Tags the AI made up, or that point outside this context, are dropped.
  const cards = (body.items ?? []).map((tag) => context.refs[tag]).filter((ref): ref is ItemRef => !!ref)
  return { reply: body.reply, cards, actions: Array.isArray(body.actions) ? body.actions : [] }
}

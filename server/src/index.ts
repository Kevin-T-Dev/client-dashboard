import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { authenticate } from './auth.ts'
import { GeminiBusyError, parseChatRequest, reply } from './chat.ts'
import { env } from './env.ts'
import { allow } from './rateLimit.ts'

const MAX_BODY = 64 * 1024

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers })
  res.end(JSON.stringify(body))
}

/** Only the dashboard's own origins may call this API from a browser. */
function applyCors(req: IncomingMessage, res: ServerResponse): boolean {
  const origin = req.headers.origin?.replace(/\/$/, '')
  if (!origin) return true // Not a browser request (curl, Render's health check).
  if (!env.allowedOrigins.includes(origin)) return false
  res.setHeader('Access-Control-Allow-Origin', origin)
  res.setHeader('Vary', 'Origin')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type')
  res.setHeader('Access-Control-Max-Age', '86400')
  return true
}

function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BODY) {
        reject(new Error('too-large'))
        req.destroy()
      } else chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        resolve(null)
      }
    })
    req.on('error', reject)
  })
}

async function handleChat(req: IncomingMessage, res: ServerResponse) {
  const auth = await authenticate(req.headers.authorization)
  if (!auth.ok) return send(res, auth.status, { error: auth.error })

  const limit = allow(auth.userId)
  if (!limit.ok) {
    return send(res, 429, { error: 'rate-limited' }, { 'Retry-After': String(limit.retryAfterSec) })
  }

  let body: unknown
  try {
    body = await readJson(req)
  } catch {
    return send(res, 413, { error: 'too-large' })
  }
  const request = parseChatRequest(body)
  if (typeof request === 'string') return send(res, 400, { error: 'bad-request', message: request })

  try {
    const answer = await reply(request)
    if (!answer.reply) return send(res, 502, { error: 'ai-failed' })
    send(res, 200, answer)
  } catch (err) {
    if (err instanceof GeminiBusyError) return send(res, 503, { error: 'busy' })
    console.error('Gemini request failed:', err)
    send(res, 502, { error: 'ai-failed' })
  }
}

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost')

  if (!applyCors(req, res)) return send(res, 403, { error: 'origin-not-allowed' })
  if (req.method === 'OPTIONS') {
    res.writeHead(204)
    return res.end()
  }

  if (req.method === 'GET' && url.pathname === '/health') return send(res, 200, { ok: true })
  if (req.method === 'POST' && url.pathname === '/chat') {
    return void handleChat(req, res).catch((err) => {
      console.error('Unexpected error:', err)
      if (!res.headersSent) send(res, 500, { error: 'server-error' })
    })
  }
  send(res, 404, { error: 'not-found' })
})

server.listen(env.port, () => {
  console.log(`Assistant API on http://localhost:${env.port} (model: ${env.geminiModel})`)
})

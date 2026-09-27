export interface Env {
  DB: D1Database
  TURNSTILE_SITE_KEY: string
  APP_ORIGIN: string
  EMAIL_FROM: string
  RESEND_API_KEY: string
  TURNSTILE_SECRET_KEY: string
  SESSION_SECRET: string
  RESEND_WEBHOOK_SECRET: string
}

const enc = new TextEncoder()

async function hmacKey(secret: string | ArrayBuffer, usage: 'sign' | 'verify') {
  const raw = typeof secret === 'string' ? enc.encode(secret) : secret
  return crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, [usage])
}

async function sign(secret: string, data: string): Promise<ArrayBuffer> {
  return crypto.subtle.sign('HMAC', await hmacKey(secret, 'sign'), enc.encode(data))
}

// crypto.subtle.verify is constant-time, unlike a string compare
async function verify(secret: string | ArrayBuffer, sig: ArrayBuffer, data: string): Promise<boolean> {
  return crypto.subtle.verify('HMAC', await hmacKey(secret, 'verify'), sig, enc.encode(data))
}

const toHex = (buf: ArrayBuffer) =>
  [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('')
const fromHex = (hex: string) =>
  new Uint8Array(hex.match(/../g)?.map(h => parseInt(h, 16)) ?? []).buffer
const fromB64 = (b64: string) => Uint8Array.from(atob(b64), c => c.charCodeAt(0)).buffer

const SESSION_DAYS = 30

// Stateless session: "uid.expiry.hmac", no sessions table, logout clears the cookie
export async function makeSessionCookie(userId: string, secret: string): Promise<string> {
  const exp = Date.now() + SESSION_DAYS * 86400_000
  const payload = `${userId}.${exp}`
  const sig = toHex(await sign(secret, payload))
  return `session=${payload}.${sig}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}`
}

export const clearSessionCookie = () =>
  'session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0'

export async function getSessionUserId(req: Request, secret: string): Promise<string | null> {
  const m = (req.headers.get('Cookie') ?? '').match(/(?:^|;\s*)session=([^;]+)/)
  if (!m) return null
  const [uid, exp, sigHex, extra] = m[1].split('.')
  if (!uid || !exp || !sigHex || extra !== undefined) return null
  if (!/^\d+$/.test(exp) || Number(exp) < Date.now()) return null
  let ok = false
  try {
    ok = await verify(secret, fromHex(sigHex), `${uid}.${exp}`)
  } catch {}
  return ok ? uid : null
}

export async function verifyTurnstile(
  secret: string,
  token: string | undefined,
  ip: string | null,
): Promise<boolean> {
  if (!token) return false
  const form = new FormData()
  form.set('secret', secret)
  form.set('response', token)
  if (ip) form.set('remoteip', ip)
  try {
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(8000),
    })
    if (!res.ok) return false
    const j = (await res.json()) as { success?: boolean }
    return j.success === true
  } catch {
    return false
  }
}

// Where sign-in returns to. Arrives from the browser and rides in the
// emailed link, so it is attacker-controllable: resolve it against a
// dummy origin and keep it only if it stays on that origin. That catches
// "//evil", "/\evil" and tab/newline tricks the URL parser normalises.
export function safeNext(next: unknown): string {
  if (typeof next !== 'string' || !next.startsWith('/')) return '/'
  try {
    const u = new URL(next, 'http://x')
    return u.origin === 'http://x' ? u.pathname + u.search + u.hash : '/'
  } catch {
    return '/'
  }
}

// Resend webhooks use Svix signatures: HMAC-SHA256 over "id.timestamp.body",
// base64, listed space-separated as "v1,<sig>" in the svix-signature header.
export async function verifyWebhook(secret: string, req: Request, body: string): Promise<boolean> {
  const id = req.headers.get('svix-id')
  const ts = req.headers.get('svix-timestamp')
  const sigs = req.headers.get('svix-signature')
  if (!id || !ts || !sigs) return false
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false
  let key: ArrayBuffer
  try {
    key = fromB64(secret.replace(/^whsec_/, ''))
  } catch {
    return false
  }
  for (const part of sigs.split(' ')) {
    const [version, sig] = part.split(',')
    if (version !== 'v1' || !sig) continue
    try {
      if (await verify(key, fromB64(sig), `${id}.${ts}.${body}`)) return true
    } catch {}
  }
  return false
}

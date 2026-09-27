// The security-bearing primitives: session cookies, webhook signatures,
// HTML escaping. Run with: npm test (Node 22.6+ strips types natively).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeSessionCookie, getSessionUserId, safeNext, verifyWebhook } from '../src/auth.ts'
import { escapeHtml } from '../src/pages.ts'

const SECRET = 'test-secret'

const reqWithCookie = (value: string) =>
  new Request('http://x/', { headers: { Cookie: `session=${value}` } })

const cookieValue = (setCookie: string) => setCookie.split(';')[0].replace('session=', '')

test('session cookie round-trips', async () => {
  const cookie = await makeSessionCookie('user-123', SECRET)
  const uid = await getSessionUserId(reqWithCookie(cookieValue(cookie)), SECRET)
  assert.equal(uid, 'user-123')
})

test('tampered session is rejected', async () => {
  const cookie = cookieValue(await makeSessionCookie('user-123', SECRET))
  const [uid, exp, sig] = cookie.split('.')
  const forged = [`user-456`, exp, sig].join('.')
  assert.equal(await getSessionUserId(reqWithCookie(forged), SECRET), null)
})

test('session signed with another secret is rejected', async () => {
  const cookie = cookieValue(await makeSessionCookie('user-123', 'other-secret'))
  assert.equal(await getSessionUserId(reqWithCookie(cookie), SECRET), null)
})

test('malformed cookies are rejected', async () => {
  for (const bad of ['', 'a.b', 'a.b.c.d', 'user.notanumber.deadbeef']) {
    assert.equal(await getSessionUserId(reqWithCookie(bad), SECRET), null)
  }
})

// --- webhook signatures (Svix scheme used by Resend) ---

const WH_KEY = new TextEncoder().encode('webhook-test-key')
const WH_SECRET = 'whsec_' + btoa('webhook-test-key')

async function svixSig(id: string, ts: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', WH_KEY, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${id}.${ts}.${body}`))
  return btoa(String.fromCharCode(...new Uint8Array(mac)))
}

const whReq = (headers: Record<string, string>) => new Request('http://x/', { headers })

test('valid webhook signature verifies', async () => {
  const body = '{"type":"email.delivered"}'
  const ts = String(Math.floor(Date.now() / 1000))
  const sig = await svixSig('msg_1', ts, body)
  const ok = await verifyWebhook(
    WH_SECRET,
    whReq({ 'svix-id': 'msg_1', 'svix-timestamp': ts, 'svix-signature': `v1,${sig}` }),
    body,
  )
  assert.equal(ok, true)
})

test('bad webhook signature is rejected', async () => {
  const body = '{"type":"email.delivered"}'
  const ts = String(Math.floor(Date.now() / 1000))
  const ok = await verifyWebhook(
    WH_SECRET,
    whReq({ 'svix-id': 'msg_1', 'svix-timestamp': ts, 'svix-signature': 'v1,AAAA' + 'A'.repeat(39) + '=' }),
    body,
  )
  assert.equal(ok, false)
})

test('stale webhook timestamp is rejected (replay window)', async () => {
  const body = '{}'
  const ts = String(Math.floor(Date.now() / 1000) - 3600)
  const sig = await svixSig('msg_1', ts, body)
  const ok = await verifyWebhook(
    WH_SECRET,
    whReq({ 'svix-id': 'msg_1', 'svix-timestamp': ts, 'svix-signature': `v1,${sig}` }),
    body,
  )
  assert.equal(ok, false)
})

// --- sign-in return path ---

test('safeNext keeps same-origin paths', () => {
  assert.equal(safeNext('/?reply=abc&to=Ann'), '/?reply=abc&to=Ann')
  assert.equal(safeNext('/history'), '/history')
})

test('safeNext refuses anything that leaves the origin', () => {
  for (const bad of ['//evil.com', '/\\evil.com', '/\t/evil.com', 'https://evil.com', 'evil.com', '', null, 42])
    assert.equal(safeNext(bad), '/', String(bad))
})

// --- escaping ---

test('escapeHtml neutralises injection characters', () => {
  assert.equal(
    escapeHtml(`<img src=x onerror="alert('1')">&`),
    '&lt;img src=x onerror=&quot;alert(&#39;1&#39;)&quot;&gt;&amp;',
  )
})

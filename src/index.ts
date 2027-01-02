import {
  Env,
  clearSessionCookie,
  getSessionUserId,
  makeSessionCookie,
  safeNext,
  verifyTurnstile,
  verifyWebhook,
} from './auth'
import { CardRow, REPLIES_PER_CARD, ReplyRow, cardPage, confirmLoginPage, escapeHtml, historyPage, messagePage, notFoundPage } from './pages'
import { MUSEUMS } from '../public/museums.js'
import { MAX_MESSAGE, MAX_SETS, Recipient, isEmail, linkRecipient, normaliseRecipients, normaliseSetName, personalise, reopenMessage } from './recipients'

const GLOBAL_DAILY = 90 // Resend free tier is 100/day; keep headroom
const USER_DAILY = 10
const RECIPIENT_DAILY = 3
const LOGIN_HOURLY = 3

const HTML = { 'Content-Type': 'text/html; charset=utf-8' }
// personal content: keep intermediaries and shared browser caches out of it
const HTML_PRIVATE = { ...HTML, 'Cache-Control': 'private, no-store' }
// link-preview crawlers, corporate email link scanners, bare HTTP clients:
// none of them are the recipient, so none may count as the first view
const BOT_RE =
  /bot|crawler|spider|preview|facebookexternalhit|whatsapp|telegram|slack|discord|skype|linkedin|proofpoint|mimecast|barracuda|urldefense|curl|wget|python|go-http|okhttp|headless/i

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' },
  })

// every third-party call gets a deadline so a hung API cannot hang us
const TIMEOUT = () => AbortSignal.timeout(8000)

async function readJson<T>(req: Request): Promise<T | null> {
  try {
    return (await req.json()) as T
  } catch {
    return null
  }
}

async function count(db: D1Database, sql: string, ...binds: unknown[]): Promise<number> {
  const r = await db.prepare(sql).bind(...binds).first<{ n: number }>()
  return r?.n ?? 0
}

// Emails actually sent today (cards use sent_at, so scheduled cards count
// on their delivery day) share the Resend 100/day budget with logins.
// ponytail: check-then-act, not atomic; concurrent sends can overshoot the
// cap by a request or two, which the 10-email headroom under 100 absorbs
const globalDaily = (db: D1Database) =>
  count(
    db,
    `SELECT (SELECT count(*) FROM cards WHERE sent_at > date('now'))
          + (SELECT count(*) FROM login_tokens WHERE created_at > date('now'))
          + (SELECT count(*) FROM replies WHERE created_at > date('now')) AS n`,
  )

async function sendEmail(
  env: Env,
  to: string,
  subject: string,
  html: string,
  text: string,
): Promise<string | null> {
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: env.EMAIL_FROM, to: [to], subject, html, text }),
      signal: TIMEOUT(),
    })
    if (!res.ok) {
      console.error('resend error', res.status, await res.text())
      return null
    }
    const j = (await res.json()) as { id?: string }
    return j.id ?? null
  } catch (e) {
    console.error('resend unreachable', e)
    return null
  }
}

// Email HTML rules apply: table layout, inline styles, system fonts only
// (webfonts are stripped by most clients). Colours mirror the site:
// near-black masthead, mat-white panel, vermilion button; the postage
// stamp in the corner sets the postcard tone from the first contact.
const emailShell = (heading: string, bodyHtml: string, cta: { label: string; link: string }, origin: string) => `<!doctype html>
<html>
<body style="margin:0;padding:0;background-color:#f0efe9">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#f0efe9">
<tr><td align="center" style="padding:32px 16px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px">
    <tr><td align="center" style="background-color:#161513;padding:18px;font-family:Helvetica,Arial,sans-serif;font-size:13px;letter-spacing:5px;color:#ebe8dd">
      POSTAPAINT
    </td></tr>
    <tr><td style="background-color:#fbfaf6;padding:30px 40px 36px;font-family:Georgia,'Times New Roman',serif;color:#1b1b16">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
        <tr>
          <td style="font-family:Georgia,'Times New Roman',serif;color:#1b1b16"><h1 style="margin:14px 0 16px;font-size:24px;font-weight:normal;line-height:1.3">${heading}</h1></td>
          <td width="76" align="right" valign="top"><img src="${origin}/stamp.png" width="68" height="68" alt="" style="display:block"></td>
        </tr>
      </table>
      ${bodyHtml}
      <table role="presentation" cellpadding="0" cellspacing="0" style="margin:28px 0 8px">
        <tr><td style="background-color:#c2321e;border-radius:2px">
          <a href="${cta.link}" style="display:inline-block;padding:13px 26px;font-family:Helvetica,Arial,sans-serif;font-size:13px;letter-spacing:2px;color:#fbfaf6;text-decoration:none">${cta.label.toUpperCase()}</a>
        </td></tr>
      </table>
      <p style="margin:16px 0 0;font-size:13px;color:#6e6a60;word-break:break-all">Or copy this link into your browser:<br>${cta.link}</p>
    </td></tr>
    <tr><td style="padding:20px 40px;font-family:Helvetica,Arial,sans-serif;font-size:12px;line-height:1.6;color:#8a867c">
      You received this because someone entered your address at
      <a href="${origin}" style="color:#8a867c">PostaPaint</a>, a free site for sending
      public-domain art as e-cards. If this was unwanted, reply to this email and we will
      make sure it does not happen again.
    </td></tr>
  </table>
</td></tr>
</table>
</body>
</html>`

const loginEmailHtml = (link: string, origin: string) =>
  emailShell(
    'Sign in to PostaPaint',
    `<p style="margin:0 0 12px;font-size:16px;line-height:1.6">Click the button below and you are in.
     The link is valid for 15 minutes and works once.</p>
     <p style="margin:0;font-size:14px;line-height:1.6;color:#6e6a60">If you did not request this,
     you can safely ignore this email.</p>`,
    { label: 'Sign in', link },
    origin,
  )

// Teaser + link only: the user's message never goes in the email body,
// which protects sender reputation from spammy user-generated content.
// The artwork details are server-verified facts, safe to include, and
// give the email enough legitimate specifics not to read as a bare link.
// Deliberately no artwork image: the card page's reveal is the moment.
// `back` marks a card sent in reply to one you sent: the heading and the
// note line say so, closing the loop for the original sender.
const cardEmailHtml = (sender: string, art: Artwork, museum: string, link: string, origin: string, back = false) =>
  emailShell(
    `${escapeHtml(sender)} sent you a card${back ? ' back' : ''}`,
    `<p style="margin:0 0 12px;font-size:16px;line-height:1.6">On the front:
     <em>${escapeHtml(art.title)}</em> by ${escapeHtml(art.artist)}, from the open-access
     collection of ${escapeHtml(museum)}.</p>
     <p style="margin:0;font-size:16px;line-height:1.6">${
       back
         ? `${escapeHtml(sender)} read the card you sent and wrote one back.`
         : `${escapeHtml(sender)} wrote you a personal note on the back.`
     }</p>`,
    { label: 'Open your card', link },
    origin,
  )

const cardEmailText = (sender: string, art: Artwork, museum: string, link: string, back = false) =>
  `${sender} sent you a card${back ? ' back' : ''} on PostaPaint, featuring "${art.title}" by ${art.artist} ` +
  `(${museum}, public domain). ${back ? `${sender} read the card you sent and wrote one back.` : `${sender} wrote you a personal note on the back.`} ` +
  `Open your card: ${link}`

// Same teaser-plus-link discipline as the card email: the reply text
// itself never travels in the email, it waits on the card page.
// direction-neutral: this goes to whichever correspondent did not write it
const replyEmailHtml = (replier: string, link: string, origin: string) =>
  emailShell(
    `${escapeHtml(replier)} wrote back`,
    `<p style="margin:0;font-size:16px;line-height:1.6">${escapeHtml(replier)} left a note
     on your card. It is waiting for you there.</p>`,
    { label: 'Read the note', link },
    origin,
  )

const replyEmailText = (replier: string, link: string) =>
  `${replier} left a note on your PostaPaint card. Read it here: ${link}`

interface Artwork {
  title: string
  artist: string
  imageUrl: string
  about: string | null // JSON {meta, desc, tags[]}, shown on the card when the sender opts in
}

// desc arrives already HTML-stripped and clipped by the museum adapter
function makeAbout(date?: string, medium?: string, desc?: string, tags?: string[]): string | null {
  const about = {
    meta: [date, medium].filter(Boolean).join(' · ') || undefined,
    desc: desc || undefined,
    tags: tags?.length ? tags.slice(0, 8) : undefined,
  }
  return about.meta || about.desc || about.tags ? JSON.stringify(about) : null
}

// Workers fetch sends no User-Agent by default and the AIC API 403s
// UA-less requests. The AIC also asks API clients to say who they are in
// its own AIC-User-Agent header (api.artic.edu/docs); only the Worker
// sends it, since from a browser it would force a CORS preflight.
const museumHeaders = (source: string): Record<string, string> =>
  source === 'aic'
    ? { 'User-Agent': 'PostaPaint/1.0', 'AIC-User-Agent': 'PostaPaint (https://postapaint.flying-ant.uk)' }
    : { 'User-Agent': 'PostaPaint/1.0 (https://postapaint.flying-ant.uk)' }

// curated card message styles; anything outside these sets falls back to
// the default rather than reaching the database or the rendered HTML
const FONT_KEYS = ['serif', 'garamond', 'script', 'sans']
const COLOR_KEYS = ['ivory', 'gold', 'rose', 'blue']

// The client only ever supplies {source, artworkId}. Everything else is
// re-fetched via the shared museum adapter and openness is enforced
// server-side on the adapter's publicDomain flag (the V&A adapter, whose
// API has no such flag, accepts records with museum attribution).
//
// null: the museum says there is no such open work. 'unavailable': it could
// not be asked (blocked, rate limited, down, too slow), which says nothing
// about the artwork and must not be reported as if it did.
async function fetchArtwork(env: Env, source: string, id: string): Promise<Artwork | null | 'unavailable'> {
  for (let attempt = 1; ; attempt++) {
    try {
      const rec = await MUSEUMS[source].artwork(id, { headers: museumHeaders(source), signal: TIMEOUT() })
      if (!rec?.publicDomain || !rec.imageUrl) return null
      return {
        title: rec.title,
        artist: rec.artist,
        imageUrl: rec.imageUrl,
        about: makeAbout(rec.date, rec.medium, rec.desc, rec.tags),
      }
    } catch (e) {
      console.error('museum api error', source, id, e)
      // one more go for a passing server error; a refusal (4xx) or a
      // timeout would only repeat itself while the sender waits
      if (attempt === 1 && ((e as { status?: number }).status ?? 0) >= 500) continue
      break
    }
  }
  // An earlier card of the same work holds details this check has already
  // passed, so it can stand in while the museum is not answering.
  const known = await env.DB.prepare(
    `SELECT artwork_title, artwork_artist, image_url, artwork_about FROM cards
     WHERE artwork_source = ?1 AND artwork_id = ?2
     ORDER BY artwork_about IS NULL, created_at DESC LIMIT 1`,
  )
    .bind(source, id)
    .first<Pick<CardRow, 'artwork_title' | 'artwork_artist' | 'image_url' | 'artwork_about'>>()
  if (!known) return 'unavailable'
  return {
    title: known.artwork_title,
    artist: known.artwork_artist,
    imageUrl: known.image_url,
    about: known.artwork_about ?? null,
  }
}

async function login(req: Request, env: Env, origin: string): Promise<Response> {
  const body = await readJson<{ email?: string; turnstileToken?: string; next?: string }>(req)
  const email = (body?.email ?? '').trim().toLowerCase()
  if (!isEmail(email)) return json({ error: 'Enter a valid email address.' }, 400)
  const ip = req.headers.get('CF-Connecting-IP')
  if (!(await verifyTurnstile(env.TURNSTILE_SECRET_KEY, body?.turnstileToken, ip)))
    return json({ error: 'Human verification failed, please retry.' }, 403)
  const recent = await count(
    env.DB,
    `SELECT count(*) n FROM login_tokens WHERE email = ?1 AND created_at > datetime('now', '-1 hour')`,
    email,
  )
  if (recent >= LOGIN_HOURLY)
    return json({ error: 'Too many sign-in emails. Try again in an hour.' }, 429)
  if ((await globalDaily(env.DB)) >= GLOBAL_DAILY)
    return json({ error: 'PostaPaint reached its daily email limit. Please come back tomorrow.' }, 429)
  // opportunistic hygiene: the table would otherwise grow forever
  await env.DB.prepare(`DELETE FROM login_tokens WHERE expires_at < datetime('now', '-1 day')`).run()
  const token = crypto.randomUUID()
  await env.DB.prepare(
    `INSERT INTO login_tokens (token, email, expires_at) VALUES (?1, ?2, datetime('now', '+15 minutes'))`,
  )
    .bind(token, email)
    .run()
  // the page they were on when asked to sign in (a card back's ?reply=
  // context, say) rides in the link, so the round trip lands them back there
  const next = safeNext(body?.next)
  const link = `${origin}/api/login/verify?token=${token}${next === '/' ? '' : `&next=${encodeURIComponent(next)}`}`
  // Local dev only: skip email, hand the link straight back to the browser.
  // Safe because production traffic can never arrive with a localhost origin.
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(origin)) {
    console.log(`[dev] magic link for ${email}: ${link}`)
    return json({ ok: true, devLink: link })
  }
  const id = await sendEmail(
    env,
    email,
    'Sign in to PostaPaint',
    loginEmailHtml(link, origin),
    `Sign in to PostaPaint (link valid for 15 minutes): ${link}`,
  )
  if (!id) return json({ error: 'Could not send the sign-in email. Try again later.' }, 502)
  return json({ ok: true })
}

const expiredLoginPage = () =>
  new Response(
    messagePage('Link expired', 'This sign-in link is invalid or has expired. Request a new one.'),
    { status: 400, headers: HTML },
  )

async function tokenIsLive(env: Env, token: string): Promise<boolean> {
  const row = await env.DB.prepare(
    `SELECT 1 FROM login_tokens WHERE token = ?1 AND used = 0 AND expires_at > datetime('now')`,
  )
    .bind(token)
    .first()
  return !!row
}

// GET, but deliberately does not consume the token: mail clients (Gmail's
// link scanner especially) fetch emailed links automatically, which would
// burn a single-use token before the user ever taps it.
async function loginVerify(env: Env, url: URL): Promise<Response> {
  const token = url.searchParams.get('token') ?? ''
  if (!(await tokenIsLive(env, token))) return expiredLoginPage()
  return new Response(confirmLoginPage(token, safeNext(url.searchParams.get('next'))), { headers: HTML })
}

async function loginConfirm(env: Env, url: URL): Promise<Response> {
  const token = url.searchParams.get('token') ?? ''
  const row = await env.DB.prepare(
    `SELECT email FROM login_tokens WHERE token = ?1 AND used = 0 AND expires_at > datetime('now')`,
  )
    .bind(token)
    .first<{ email: string }>()
  if (!row) return expiredLoginPage()
  await env.DB.prepare(`UPDATE login_tokens SET used = 1 WHERE token = ?1`).bind(token).run()
  const user = await env.DB.prepare(
    `INSERT INTO users (id, email) VALUES (?1, ?2)
     ON CONFLICT(email) DO UPDATE SET email = excluded.email RETURNING id`,
  )
    .bind(crypto.randomUUID(), row.email)
    .first<{ id: string }>()
  return new Response(null, {
    status: 302,
    headers: {
      Location: safeNext(url.searchParams.get('next')),
      'Set-Cookie': await makeSessionCookie(user!.id, env.SESSION_SECRET),
    },
  })
}

async function me(req: Request, env: Env): Promise<Response> {
  const uid = await getSessionUserId(req, env.SESSION_SECRET)
  const email = uid
    ? ((await env.DB.prepare(`SELECT email FROM users WHERE id = ?1`).bind(uid).first<{ email: string }>())
        ?.email ?? null)
    : null
  return json({ email, sitekey: env.TURNSTILE_SITE_KEY })
}

async function recipients(req: Request, env: Env): Promise<Response> {
  const uid = await getSessionUserId(req, env.SESSION_SECRET)
  if (!uid) return json({ recipients: [], sets: [] })
  const [people, sets, members] = await env.DB.batch([
    env.DB.prepare(
      `SELECT name, email FROM recipients WHERE user_id = ?1 ORDER BY last_used_at DESC LIMIT 20`,
    ).bind(uid),
    env.DB.prepare(`SELECT id, name FROM recipient_sets WHERE user_id = ?1 ORDER BY name COLLATE NOCASE`).bind(uid),
    env.DB.prepare(
      `SELECT m.set_id, m.name, m.email FROM recipient_set_members m
       JOIN recipient_sets s ON s.id = m.set_id WHERE s.user_id = ?1 ORDER BY m.name COLLATE NOCASE`,
    ).bind(uid),
  ])
  const bySet = new Map<string, Recipient[]>()
  for (const m of members.results as { set_id: string; name: string; email: string }[]) {
    if (!bySet.has(m.set_id)) bySet.set(m.set_id, [])
    bySet.get(m.set_id)!.push({ name: m.name, email: m.email })
  }
  return json({
    recipients: people.results,
    sets: (sets.results as { id: string; name: string }[]).map(s => ({ ...s, members: bySet.get(s.id) ?? [] })),
  })
}

// Create a set, or replace the members of the set with that name.
async function saveSet(req: Request, env: Env): Promise<Response> {
  const uid = await getSessionUserId(req, env.SESSION_SECRET)
  if (!uid) return json({ error: 'Sign in first.' }, 401)
  const body = await readJson<{ name?: string; members?: unknown }>(req)
  const name = normaliseSetName(body?.name)
  if (typeof name !== 'string') return json(name, 400)
  const members = normaliseRecipients(body?.members)
  if (!Array.isArray(members)) return json(members, 400)
  if (members.length < 2) return json({ error: 'A set needs at least two people.' }, 400)
  const existing = await env.DB.prepare(`SELECT id FROM recipient_sets WHERE user_id = ?1 AND name = ?2`)
    .bind(uid, name)
    .first<{ id: string }>()
  if (!existing && (await count(env.DB, `SELECT count(*) n FROM recipient_sets WHERE user_id = ?1`, uid)) >= MAX_SETS)
    return json({ error: `You can keep up to ${MAX_SETS} sets. Delete one first.` }, 400)
  const id = existing?.id ?? crypto.randomUUID()
  await env.DB.batch([
    ...(existing ? [] : [env.DB.prepare(`INSERT INTO recipient_sets (id, user_id, name) VALUES (?1, ?2, ?3)`).bind(id, uid, name)]),
    env.DB.prepare(`DELETE FROM recipient_set_members WHERE set_id = ?1`).bind(id),
    ...members.map(m =>
      env.DB.prepare(`INSERT INTO recipient_set_members (set_id, email, name) VALUES (?1, ?2, ?3)`).bind(id, m.email, m.name),
    ),
  ])
  return json({ set: { id, name, members } })
}

async function deleteSet(req: Request, env: Env, id: string): Promise<Response> {
  const uid = await getSessionUserId(req, env.SESSION_SECRET)
  if (!uid) return json({ error: 'Sign in first.' }, 401)
  const owned = await env.DB.prepare(`SELECT id FROM recipient_sets WHERE id = ?1 AND user_id = ?2`).bind(id, uid).first()
  if (!owned) return json({ error: 'Set not found.' }, 404)
  // members first: no reliance on foreign-key cascades being switched on
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM recipient_set_members WHERE set_id = ?1`).bind(id),
    env.DB.prepare(`DELETE FROM recipient_sets WHERE id = ?1`).bind(id),
  ])
  return json({ ok: true })
}

// Send the email for an existing card row and record the outcome.
// Shared by immediate sends, the cron dispatcher, and manual resends.
async function dispatchCard(env: Env, card: CardRow, origin: string): Promise<boolean> {
  const art = { title: card.artwork_title, artist: card.artwork_artist, imageUrl: card.image_url, about: null }
  const museum = MUSEUMS[card.artwork_source]?.name ?? 'the museum'
  const link = `${origin}/c/${card.id}`
  const back = !!card.reply_to_card_id
  const emailId = await sendEmail(
    env,
    card.recipient_email,
    `${card.sender_name} sent you a card${back ? ' back' : ''}`,
    cardEmailHtml(card.sender_name, art, museum, link, origin, back),
    cardEmailText(card.sender_name, art, museum, link, back),
  )
  if (!emailId) {
    await env.DB.prepare(`UPDATE cards SET email_status = 'failed' WHERE id = ?1`).bind(card.id).run()
    return false
  }
  await env.DB.prepare(
    `UPDATE cards SET resend_email_id = ?1, email_status = 'sent', sent_at = datetime('now') WHERE id = ?2`,
  )
    .bind(emailId, card.id)
    .run()
  return true
}

// datetime-local in the browser is converted to a UTC ISO string client-side
function parseDeliverAt(iso: string): string | { error: string } {
  const d = new Date(iso)
  if (isNaN(d.getTime())) return { error: 'That delivery date is not valid.' }
  if (d.getTime() < Date.now() + 60_000) return { error: 'The delivery time must be in the future.' }
  if (d.getTime() > Date.now() + 366 * 86400_000)
    return { error: 'Delivery can be scheduled up to a year ahead.' }
  return d.toISOString().slice(0, 19).replace('T', ' ')
}

// One card row per recipient: each person gets their own link, their own
// delivery status, and their own name wherever the message says {name}.
// With delivery 'link' there is one card and no email: the sender passes
// the link on themselves. Such a row has an empty recipient_email, status
// 'link' and no sent_at, so it never counts against the email budget.
async function createCard(req: Request, env: Env, origin: string): Promise<Response> {
  const uid = await getSessionUserId(req, env.SESSION_SECRET)
  if (!uid) return json({ error: 'Sign in to send cards.' }, 401)
  const body = await readJson<{
    source?: string
    artworkId?: string
    senderName?: string
    message?: string
    recipients?: unknown
    recipientName?: string
    recipientEmail?: string
    deliverAt?: string
    includeAbout?: boolean
    messageFont?: string
    messageColor?: string
    replyTo?: string
    delivery?: string // 'link', or email by default
  }>(req)
  const source = String(body?.source ?? '')
  const artworkId = String(body?.artworkId ?? '')
  const senderName = (body?.senderName ?? '').trim()
  const message = (body?.message ?? '').trim()
  let to: Recipient[]
  // "Send a card back": the client names only the original card; the
  // recipient is resolved here so the sender's email never reaches the
  // replier's browser.
  const replyTo = /^[0-9a-f-]{36}$/.test(body?.replyTo ?? '') ? body!.replyTo! : null
  const byLink = body?.delivery === 'link'
  if (byLink && (body?.replyTo || body?.deliverAt))
    return json({ error: 'A card shared by link cannot be scheduled or sent as a reply.' }, 400)
  if (byLink) {
    const one = linkRecipient(body?.recipientName, message)
    if ('error' in one) return json(one, 400)
    to = [one]
  } else if (replyTo) {
    const orig = await env.DB.prepare(
      `SELECT c.sender_name, u.email FROM cards c JOIN users u ON u.id = c.user_id WHERE c.id = ?1`,
    )
      .bind(replyTo)
      .first<{ sender_name: string; email: string }>()
    if (!orig) return json({ error: 'The card you are replying to no longer exists.' }, 400)
    to = [{ name: orig.sender_name, email: orig.email }]
  } else {
    // a list, or the older single name + email pair
    const parsed = normaliseRecipients(
      body?.recipients ?? [{ name: body?.recipientName, email: body?.recipientEmail }],
    )
    if (!Array.isArray(parsed)) return json(parsed, 400)
    to = parsed
  }
  const messageFont = FONT_KEYS.includes(body?.messageFont ?? '') ? body!.messageFont! : 'serif'
  const messageColor = COLOR_KEYS.includes(body?.messageColor ?? '') ? body!.messageColor! : 'ivory'
  if (!(source in MUSEUMS)) return json({ error: 'Unknown artwork source.' }, 400)
  // Met/AIC ids are numeric; SMK uses e.g. KMS1258, the V&A O131646
  if (!/^[\w.-]{1,40}$/.test(artworkId)) return json({ error: 'Invalid artwork id.' }, 400)
  if (!senderName || senderName.length > 100)
    return json({ error: 'Your name is required (100 characters max).' }, 400)
  if (!message || message.length > MAX_MESSAGE)
    return json({ error: 'A message is required (1,000 characters max).' }, 400)
  if (to.some(r => personalise(message, r.name).length > MAX_MESSAGE))
    return json({ error: 'With the names filled in, the message runs past 1,000 characters.' }, 400)
  let deliverAt: string | null = null
  if (body?.deliverAt) {
    const parsed = parseDeliverAt(body.deliverAt)
    if (typeof parsed !== 'string') return json({ error: parsed.error }, 400)
    deliverAt = parsed
  }

  // limits are checked for the whole batch up front: half a batch going
  // out and half refused would be worse than a clear "no" before sending
  const sentToday = await count(
    env.DB,
    `SELECT count(*) n FROM cards WHERE user_id = ?1 AND created_at > date('now')`,
    uid,
  )
  if (sentToday + to.length > USER_DAILY) {
    const left = Math.max(0, USER_DAILY - sentToday)
    return json(
      {
        error: left
          ? `That is ${to.length} cards, and you have ${left} of your ${USER_DAILY} left today.`
          : `You have reached your ${USER_DAILY} cards for today.`,
      },
      429,
    )
  }
  for (const r of byLink ? [] : to)
    if (
      (await count(
        env.DB,
        `SELECT count(*) n FROM cards WHERE recipient_email = ?1 AND created_at > date('now')`,
        r.email,
      )) >= RECIPIENT_DAILY
    )
      return json(
        { error: to.length > 1 ? `${r.name} has already received several cards today.` : 'That recipient has already received several cards today.' },
        429,
      )
  // scheduled cards consume the email budget on their delivery day (the
  // cron dispatcher enforces it), so only immediate sends are checked here
  if (!byLink && !deliverAt && (await globalDaily(env.DB)) + to.length > GLOBAL_DAILY)
    return json({ error: 'PostaPaint reached its daily email limit. Please come back tomorrow.' }, 429)

  const artwork = await fetchArtwork(env, source, artworkId)
  if (artwork === 'unavailable')
    return json(
      {
        error: `${MUSEUMS[source].name} is not answering us right now, so we could not check this artwork. Your note is still here: try again in a minute, or pick a work from another museum.`,
      },
      503,
    )
  if (!artwork) return json({ error: 'Artwork not found or not in the public domain.' }, 400)

  const rows = to.map(r => ({ ...r, id: crypto.randomUUID() }))
  await env.DB.batch(
    rows.flatMap(r => [
      env.DB.prepare(
        `INSERT INTO cards (id, user_id, artwork_source, artwork_id, artwork_title, artwork_artist,
                            image_url, sender_name, message, recipient_email, email_status, deliver_at,
                            artwork_about, message_font, message_color, reply_to_card_id)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)`,
      ).bind(
        r.id, uid, source, artworkId, artwork.title, artwork.artist, artwork.imageUrl,
        senderName, personalise(message, r.name), r.email,
        byLink ? 'link' : deliverAt ? 'scheduled' : 'sent', deliverAt,
        body?.includeAbout ? artwork.about : null, messageFont, messageColor, replyTo,
      ),
      // remembered for one-click reuse in compose; name is refreshed each
      // send. Not for card-backs: the resolved address must stay out of
      // the replier's recipient chips, which would expose it. Nor for
      // link cards, which have no address to remember.
      ...(replyTo || byLink
        ? []
        : [
            env.DB.prepare(
              `INSERT INTO recipients (user_id, email, name, last_used_at) VALUES (?1, ?2, ?3, datetime('now'))
               ON CONFLICT(user_id, email) DO UPDATE SET name = excluded.name, last_used_at = excluded.last_used_at`,
            ).bind(uid, r.email, r.name),
          ]),
    ]),
  )

  // Apart from the insert on purpose: CI deploys without applying
  // migrations, and a database still short of 0007 must go on making
  // cards, whose fronts just say "to you" until the column exists.
  const named = rows.filter(r => r.name)
  if (named.length)
    await env.DB.batch(
      named.map(r => env.DB.prepare(`UPDATE cards SET recipient_name = ?1 WHERE id = ?2`).bind(r.name, r.id)),
    ).catch(e => console.error('recipient_name not saved, is migration 0007 applied?', e))

  if (byLink) return json({ id: rows[0].id, link: true })

  // card-backs never echo the resolved address to the replier's browser
  const out = (r: (typeof rows)[number], extra: { failed?: boolean } = {}) => ({
    id: r.id,
    name: r.name,
    ...(replyTo ? {} : { email: r.email }),
    ...extra,
  })
  if (deliverAt) return json({ id: rows[0].id, scheduled: true, deliverAt, cards: rows.map(r => out(r)) })

  const cards = []
  for (const r of rows) {
    const card = await env.DB.prepare(`SELECT * FROM cards WHERE id = ?1`).bind(r.id).first<CardRow>()
    cards.push(out(r, (await dispatchCard(env, card!, origin)) ? {} : { failed: true }))
  }
  const failed = cards.filter(c => c.failed).length
  if (failed === cards.length)
    return json(
      {
        id: rows[0].id,
        cards,
        error:
          cards.length > 1
            ? 'The cards were created but the emails could not be sent. You can retry from Your cards, or share the links yourself.'
            : 'The card was created but the email could not be sent. You can retry from Your cards, or share the link yourself.',
      },
      502,
    )
  return json({ id: rows[0].id, cards })
}

// A card the user already sent, as a starting point for sending it to
// other people. Compose fills itself in from this and the new cards go
// through createCard like any others, limits and artwork check included.
async function reuseCard(req: Request, env: Env, id: string): Promise<Response> {
  const uid = await getSessionUserId(req, env.SESSION_SECRET)
  if (!uid) return json({ error: 'Sign in first.' }, 401)
  // a card back has no recipients row; its addressee is the name on the
  // card it answered
  const card = await env.DB.prepare(
    `SELECT c.*, coalesce(o.sender_name, r.name, '') AS looked_up_name FROM cards c
     LEFT JOIN cards o ON o.id = c.reply_to_card_id
     LEFT JOIN recipients r ON r.user_id = c.user_id AND r.email = c.recipient_email
     WHERE c.id = ?1 AND c.user_id = ?2`,
  )
    .bind(id, uid)
    .first<CardRow & { looked_up_name: string }>()
  if (!card) return json({ error: 'Card not found.' }, 404)
  const name = card.recipient_name || card.looked_up_name
  const { message, mentions } = reopenMessage(card.message, name)
  return json({
    work: {
      source: card.artwork_source,
      id: card.artwork_id,
      img: card.image_url,
      title: card.artwork_title,
      artist: card.artwork_artist,
    },
    senderName: card.sender_name,
    message,
    mentions: mentions ? name : null,
    includeAbout: !!card.artwork_about,
    messageFont: card.message_font,
    messageColor: card.message_color,
  })
}

async function resendCard(req: Request, env: Env, id: string, origin: string): Promise<Response> {
  const uid = await getSessionUserId(req, env.SESSION_SECRET)
  if (!uid) return json({ error: 'Sign in first.' }, 401)
  const card = await env.DB.prepare(`SELECT * FROM cards WHERE id = ?1 AND user_id = ?2`)
    .bind(id, uid)
    .first<CardRow>()
  if (!card) return json({ error: 'Card not found.' }, 404)
  if (card.email_status !== 'failed' && card.email_status !== 'bounced')
    return json({ error: 'This card does not need resending.' }, 400)
  if ((await globalDaily(env.DB)) >= GLOBAL_DAILY)
    return json({ error: 'PostaPaint reached its daily email limit. Please come back tomorrow.' }, 429)
  if (!(await dispatchCard(env, card, origin)))
    return json({ error: 'The email could not be sent. Try again later.' }, 502)
  return json({ ok: true })
}

async function cancelCard(req: Request, env: Env, id: string): Promise<Response> {
  const uid = await getSessionUserId(req, env.SESSION_SECRET)
  if (!uid) return json({ error: 'Sign in first.' }, 401)
  const r = await env.DB.prepare(
    `DELETE FROM cards WHERE id = ?1 AND user_id = ?2 AND email_status = 'scheduled'`,
  )
    .bind(id, uid)
    .run()
  if (!r.meta.changes) return json({ error: 'Only scheduled cards can be cancelled.' }, 400)
  return json({ ok: true })
}

// Written reply on a card. Unauthenticated by design: holding the card
// link is the proof you belong to the correspondence. The note is stored
// and shown on the card page; the other party gets a teaser email with a
// link. Anonymous writers are the recipient, so the sender is notified;
// the signed-in sender's notes go the other way, to the recipient.
async function replyToCard(req: Request, env: Env, id: string, origin: string): Promise<Response> {
  const body = await readJson<{ name?: string; message?: string }>(req)
  const name = (body?.name ?? '').trim()
  const message = (body?.message ?? '').trim()
  if (!name || name.length > 100) return json({ error: 'Your name is required (100 characters max).' }, 400)
  if (!message || message.length > 500)
    return json({ error: 'A note is required (500 characters max).' }, 400)
  const card = await env.DB.prepare(
    `SELECT c.id, c.user_id, c.recipient_email, u.email AS sender_email FROM cards c
     JOIN users u ON u.id = c.user_id WHERE c.id = ?1 AND c.email_status != 'scheduled'`,
  )
    .bind(id)
    .first<{ id: string; user_id: string; recipient_email: string; sender_email: string }>()
  if (!card) return json({ error: 'Card not found.' }, 404)
  if ((await count(env.DB, `SELECT count(*) n FROM replies WHERE card_id = ?1`, id)) >= REPLIES_PER_CARD)
    return json({ error: 'This card already carries as many notes as it can hold.' }, 429)
  await env.DB.prepare(`INSERT INTO replies (id, card_id, name, message) VALUES (?1, ?2, ?3, ?4)`)
    .bind(crypto.randomUUID(), id, name, message)
    .run()
  const uid = await getSessionUserId(req, env.SESSION_SECRET)
  const notify = uid && uid === card.user_id ? card.recipient_email : card.sender_email
  // Notify the other party if there is an address (a card shared by link
  // has none for its recipient) and the budget allows; the note is already on
  // the card either way, and the history page shows a reply badge.
  let emailed = false
  if (notify && (await globalDaily(env.DB)) < GLOBAL_DAILY) {
    const link = `${origin}/c/${id}#replies`
    emailed = !!(await sendEmail(
      env,
      notify,
      `${name} wrote back`,
      replyEmailHtml(name, link, origin),
      replyEmailText(name, link),
    ))
  }
  // emailed drives the confirmation wording: never claim we told the sender
  // when the budget was spent or Resend refused the send
  return json({ ok: true, emailed })
}

async function cardView(req: Request, env: Env, id: string, origin: string): Promise<Response> {
  const card = await env.DB.prepare(`SELECT * FROM cards WHERE id = ?1`).bind(id).first<CardRow>()
  if (!card) return new Response(notFoundPage(), { status: 404, headers: HTML })
  const uid = await getSessionUserId(req, env.SESSION_SECRET)
  // "Opened" = first human view of the hosted card; no tracking pixel needed.
  // The sender checking their own card (likely, when they are about to share
  // its link) is not a view.
  if (!card.opened_at && uid !== card.user_id && !BOT_RE.test(req.headers.get('User-Agent') ?? '')) {
    await env.DB.prepare(
      `UPDATE cards SET opened_at = datetime('now') WHERE id = ?1 AND opened_at IS NULL`,
    )
      .bind(id)
      .run()
  }
  const { results: replies } = await env.DB.prepare(
    `SELECT name, message, created_at FROM replies WHERE card_id = ?1 ORDER BY created_at`,
  )
    .bind(id)
    .all<ReplyRow>()
  // Both correspondents share this link. Anonymous viewers are treated as
  // the recipient and write back to the sender; the signed-in sender
  // writes back the other way, addressed by the name they used at compose.
  let backTo = { name: card.sender_name, isSender: false }
  if (uid && uid === card.user_id) {
    const r = await env.DB.prepare(`SELECT name FROM recipients WHERE user_id = ?1 AND email = ?2`)
      .bind(uid, card.recipient_email)
      .first<{ name: string }>()
    backTo = { name: card.recipient_name || r?.name || (card.email_status === 'link' ? 'whoever has the link' : 'your recipient'), isSender: true }
  }
  return new Response(cardPage(card, replies, origin, backTo), { headers: HTML_PRIVATE })
}

async function history(req: Request, env: Env): Promise<Response> {
  const uid = await getSessionUserId(req, env.SESSION_SECRET)
  if (!uid) return new Response(null, { status: 302, headers: { Location: '/' } })
  const user = await env.DB.prepare(`SELECT email FROM users WHERE id = ?1`)
    .bind(uid)
    .first<{ email: string }>()
  if (!user) return new Response(null, { status: 302, headers: { Location: '/' } })
  const { results } = await env.DB.prepare(
    `SELECT *,
       (SELECT count(*) FROM replies r WHERE r.card_id = cards.id) AS reply_count,
       (SELECT b.id FROM cards b WHERE b.reply_to_card_id = cards.id ORDER BY b.created_at DESC LIMIT 1) AS reply_card_id
     FROM cards WHERE user_id = ?1 ORDER BY created_at DESC LIMIT 100`,
  )
    .bind(uid)
    .all<CardRow>()
  return new Response(historyPage(results, user.email), { headers: HTML_PRIVATE })
}

async function webhook(req: Request, env: Env): Promise<Response> {
  const body = await req.text()
  if (!(await verifyWebhook(env.RESEND_WEBHOOK_SECRET, req, body)))
    return json({ error: 'Bad signature.' }, 401)
  const evt = JSON.parse(body) as { type?: string; data?: { email_id?: string } }
  const status = (
    {
      'email.delivered': 'delivered',
      'email.bounced': 'bounced',
      'email.complained': 'complained',
    } as Record<string, string>
  )[evt.type ?? '']
  if (status && evt.data?.email_id)
    // webhooks can arrive out of order: never downgrade a terminal
    // bounce/complaint back to delivered
    await env.DB.prepare(
      `UPDATE cards SET email_status = ?1
       WHERE resend_email_id = ?2 AND email_status NOT IN ('bounced', 'complained')`,
    )
      .bind(status, evt.data.email_id)
      .run()
  return json({ ok: true })
}

// Cron dispatcher for scheduled cards. Respects the daily email budget;
// anything over the cap stays scheduled and goes out on a later tick.
async function dispatchDue(env: Env): Promise<void> {
  const { results } = await env.DB.prepare(
    `SELECT * FROM cards WHERE email_status = 'scheduled' AND deliver_at <= datetime('now')
     ORDER BY deliver_at LIMIT 20`,
  ).all<CardRow>()
  for (const card of results) {
    if ((await globalDaily(env.DB)) >= GLOBAL_DAILY) break
    await dispatchCard(env, card, env.APP_ORIGIN)
  }
}

export default {
  async fetch(req, env): Promise<Response> {
    const url = new URL(req.url)
    const p = url.pathname
    try {
      if (p === '/api/login' && req.method === 'POST') return await login(req, env, url.origin)
      if (p === '/api/login/verify') return await loginVerify(env, url)
      if (p === '/api/login/confirm') return await loginConfirm(env, url)
      if (p === '/api/logout' && req.method === 'POST')
        // 303 works for both fetch() calls and plain form posts
        return new Response(null, {
          status: 303,
          headers: { Location: '/', 'Set-Cookie': clearSessionCookie() },
        })
      if (p === '/api/me') return await me(req, env)
      if (p === '/api/recipients') return await recipients(req, env)
      if (p === '/api/sets' && req.method === 'POST') return await saveSet(req, env)
      const set = p.match(/^\/api\/sets\/([0-9a-f-]{36})$/)
      if (set && req.method === 'DELETE') return await deleteSet(req, env, set[1])
      if (p === '/api/cards' && req.method === 'POST') return await createCard(req, env, url.origin)
      const reuse = p.match(/^\/api\/cards\/([0-9a-f-]{36})$/)
      if (reuse && req.method === 'GET') return await reuseCard(req, env, reuse[1])
      const action = p.match(/^\/api\/cards\/([0-9a-f-]{36})\/(resend|cancel|reply)$/)
      if (action && req.method === 'POST')
        return action[2] === 'resend'
          ? await resendCard(req, env, action[1], url.origin)
          : action[2] === 'cancel'
            ? await cancelCard(req, env, action[1])
            : await replyToCard(req, env, action[1], url.origin)
      if (p === '/api/webhooks/resend' && req.method === 'POST') return await webhook(req, env)
      if (p.startsWith('/c/')) return await cardView(req, env, p.slice(3), url.origin)
      if (p === '/history') return await history(req, env)
      return new Response(notFoundPage(), { status: 404, headers: HTML })
    } catch (e) {
      console.error(e)
      return json({ error: 'Something went wrong.' }, 500)
    }
  },

  async scheduled(_controller, env): Promise<void> {
    await dispatchDue(env)
  },
} satisfies ExportedHandler<Env>

import { MUSEUMS } from '../public/museums.js'

// a card link can only hold so many notes; index.ts enforces this cap
export const REPLIES_PER_CARD = 5

export interface ReplyRow {
  name: string
  message: string
  created_at: string
}

export interface CardRow {
  id: string
  user_id: string
  artwork_source: string
  artwork_id: string
  artwork_title: string
  artwork_artist: string
  image_url: string
  sender_name: string
  message: string
  recipient_email: string
  resend_email_id?: string | null
  artwork_about?: string | null
  message_font?: string
  message_color?: string
  reply_to_card_id?: string | null
  reply_count?: number
  reply_card_id?: string | null // id of a card sent back in answer to this one
  email_status: string
  deliver_at: string | null
  sent_at: string | null
  opened_at: string | null
  created_at: string
}

export const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

const layout = (title: string, body: string, head = '') => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<meta name="theme-color" media="(prefers-color-scheme: light)" content="#ffffff">
<meta name="theme-color" media="(prefers-color-scheme: dark)" content="#161513">
<script>try { const t = localStorage.theme; if (t) document.documentElement.dataset.theme = t } catch {}</script>
<link rel="icon" href="/icon-192.png" type="image/png">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Libre+Caslon+Display&family=Libre+Caslon+Text:ital@0;1&family=Archivo:wdth,wght@62..125,100..900&family=EB+Garamond&family=Caveat:wght@600&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/style.css">
${head}
</head>
<body>${body}</body>
</html>`

const artworkUrl = (card: CardRow) =>
  MUSEUMS[card.artwork_source]?.page(card.artwork_id) ?? '/'

// Curated message styles, mirroring the client's set. Values here are
// fixed internal constants, never user input, so building an inline
// style string from a map lookup carries no injection risk.
const FONT_STYLES: Record<string, { family: string; italic: boolean }> = {
  serif: { family: "'Libre Caslon Text', Georgia, serif", italic: true },
  garamond: { family: "'EB Garamond', Georgia, serif", italic: false },
  script: { family: "'Caveat', cursive", italic: false },
  sans: { family: "'Archivo', Helvetica, sans-serif", italic: false },
}
const COLOR_HEX: Record<string, string> = { ivory: '#ebe8dd', gold: '#e0bd80', rose: '#e37a63', blue: '#93b3d9' }
const messageStyle = (card: CardRow) => {
  const font = FONT_STYLES[card.message_font ?? ''] ?? FONT_STYLES.serif
  const color = COLOR_HEX[card.message_color ?? ''] ?? COLOR_HEX.ivory
  return `font-family:${font.family};font-style:${font.italic ? 'italic' : 'normal'};color:${color}`
}

// Optional museum notes, snapshotted at send when the sender opts in.
// Collapsed by default so it never competes with the personal message.
function aboutBlock(card: CardRow): string {
  let about: { meta?: string; desc?: string; tags?: string[] } | null = null
  try {
    about = card.artwork_about ? JSON.parse(card.artwork_about) : null
  } catch {}
  if (!about) return ''
  return `
      <details class="card-about">
        <summary>About this artwork</summary>
        ${about.meta ? `<p>${escapeHtml(about.meta)}</p>` : ''}
        ${about.desc ? `<p>${escapeHtml(about.desc)}</p>` : ''}
        ${about.tags?.length ? `<p class="about-tags">${about.tags.map(t => escapeHtml(t)).join(' · ')}</p>` : ''}
      </details>`
}

// Replies live on the same wall as the card, like notes pinned beside it.
// Everything here is server-stored text, escaped on the way out.
const replyLi = (r: ReplyRow) => `
    <li class="reply">
      <p class="reply-text">${escapeHtml(r.message).replace(/\n/g, '<br>')}</p>
      <p class="reply-from">— ${escapeHtml(r.name)} · ${friendlyDate(r.created_at)}</p>
    </li>`

// Who the viewer writes back to. The card link is shared by both sides
// of the correspondence: the recipient (or anyone anonymous) writes back
// to the sender; the signed-in sender writes back to their recipient.
export interface BackTo {
  name: string
  isSender: boolean // viewer is the card's sender
}

function writeBackBlock(card: CardRow, replies: ReplyRow[], backTo: BackTo): string {
  const cardBackHref = escapeHtml(
    `/?reply=${card.id}&to=${encodeURIComponent(card.sender_name)}`,
  )
  // Two peer buttons, told apart by colour: vermilion posts the note
  // here, gold opens the composer for a card back (which needs a
  // sign-in; the hint under the buttons says so). The sender gets no
  // card-back button: it would address a card to themselves.
  const cardBackLink = `<a class="reply-card" href="${cardBackHref}">send a card back</a>`
  const cardBackHint = 'choose your own artwork, you sign in first'
  return `
  <section class="card-replies" id="replies">
    <ul class="reply-list" id="reply-list">${replies.map(replyLi).join('')}</ul>
    ${
      replies.length >= REPLIES_PER_CARD
        ? `<p class="write-back-label">This card carries all the notes it can hold${backTo.isSender ? '.' : `, but you can still ${cardBackLink} (${cardBackHint}).`}</p>`
        : `
    <p class="write-back-label" id="write-back-label">Write back to ${escapeHtml(backTo.name)}</p>
    <form id="reply-form" novalidate>
      <textarea id="reply-message" required maxlength="500" rows="3" placeholder="A short note…" aria-label="Your note"></textarea>
      <input id="reply-name" required maxlength="100" placeholder="Your name" autocomplete="name" aria-label="Your name"${backTo.isSender ? ` value="${escapeHtml(card.sender_name)}"` : ''}>
      <div class="reply-actions">
        <button class="send" type="submit">Send the note</button>
        ${backTo.isSender ? '' : `<a class="send send-card" href="${cardBackHref}">Send a card back</a>`}
      </div>
      ${backTo.isSender ? '' : `<p class="reply-or-hint">A card back opens the gallery: ${cardBackHint}.</p>`}
      <p class="form-error" id="reply-error" role="alert"></p>
    </form>`
    }
  </section>`
}

export function cardPage(card: CardRow, replies: ReplyRow[], origin: string, backTo: BackTo): string {
  const title = `${card.sender_name} sent you a card`
  // the write-back target's name, made safe to embed inside the inline script
  const backToJs = JSON.stringify(backTo.name).replace(/</g, '\\u003c')
  const og = `
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="A personal note is waiting on the back.">
<meta property="og:image" content="${escapeHtml(`${origin}/og.png`)}">
<meta property="og:url" content="${escapeHtml(`${origin}/c/${card.id}`)}">
<meta property="og:type" content="website">`
  // IIIF sources can serve the lightbox at double resolution
  const bigImage = MUSEUMS[card.artwork_source]?.lightboxImage(card.image_url) ?? card.image_url
  return layout(
    title,
    `
<div class="cover" id="cover">
  <button class="postcard-back" id="open-card">
    <span class="cover-left">
      <span class="cover-eyebrow">postapaint</span>
      ${
        backTo.isSender
          ? `<span class="cover-title">The card<br>you sent</span>
      <span class="cover-tease">Turn it over to read the correspondence.</span>`
          : `<span class="cover-title">You've been sent<br>a masterpiece</span>
      <span class="cover-tease">A picture, and a note written just for you.</span>`
      }
    </span>
    <span class="cover-right">
      <img class="postage" src="/stamp.png" alt="">
      <span class="cover-address">
      ${
        backTo.isSender
          ? `<span>to <strong>${escapeHtml(backTo.name)}</strong></span>
        <span>from you, ${escapeHtml(card.sender_name)}</span>`
          : `<span>to <strong>you</strong></span>
        <span>from ${escapeHtml(card.sender_name)}</span>`
      }
      </span>
      <span class="cover-turn">Turn over</span>
    </span>
  </button>
</div>
<noscript><style>
.cover { display: none; }
.card-view.sealed .card-art img, .card-view.sealed figcaption, .card-view.sealed .card-message,
.card-view.sealed .card-replies, .card-view.sealed .card-footer { animation-play-state: running !important; }
</style></noscript>
<main class="card-view sealed">
  <figure class="card-art">
    <button class="art-zoom" aria-label="View the artwork larger">
      <img src="${escapeHtml(card.image_url)}" alt="${escapeHtml(card.artwork_title)}">
    </button>
    <figcaption>
      <cite>${escapeHtml(card.artwork_title)}</cite>
      <span>${escapeHtml(card.artwork_artist)}</span>
      <a href="${escapeHtml(artworkUrl(card))}" target="_blank" rel="noopener">${MUSEUMS[card.artwork_source]?.name ?? ''}</a>${aboutBlock(card)}
    </figcaption>
  </figure>
  <section class="card-message">
    <p class="card-text" style="${messageStyle(card)}">${escapeHtml(card.message).replace(/\n/g, '<br>')}</p>
    <p class="card-from">— ${escapeHtml(card.sender_name)}</p>
  </section>
  ${writeBackBlock(card, replies, backTo)}
  <footer class="card-footer">
    <a class="wordmark" href="/">postapaint</a>
    <span>send your own card, free</span>
  </footer>
</main>
<dialog id="lightbox" class="lightbox" aria-label="${escapeHtml(card.artwork_title)}, enlarged">
  <img src="${escapeHtml(bigImage)}" alt="${escapeHtml(card.artwork_title)}">
</dialog>
<script>
(() => {
  // storage-blocked browsers throw on localStorage access; degrade to no
  // remembered name rather than breaking the reply form and lightbox
  const ls = {
    get(k) { try { return localStorage.getItem(k) } catch { return null } },
    set(k, v) { try { localStorage.setItem(k, v) } catch {} },
  }
  const box = document.getElementById('lightbox')
  // body.zoomed hands the view-transition-name from the framed image to
  // the lightbox image, so the browser morphs one into the other
  const swap = open => {
    document.body.classList.toggle('zoomed', open)
    open ? box.showModal() : box.close()
  }
  const go = open =>
    document.startViewTransition ? document.startViewTransition(() => swap(open)) : swap(open)
  document.querySelector('.art-zoom').addEventListener('click', () => go(true))
  box.addEventListener('click', () => go(false))
  box.addEventListener('cancel', e => { e.preventDefault(); go(false) })
  box.addEventListener('close', () => document.body.classList.remove('zoomed'))

  // Opening ceremony: the reveal animations sit paused behind the
  // postcard's address side; turning it over lets them play. A postcard
  // gets turned over, every visit.
  const cover = document.getElementById('cover')
  document.getElementById('open-card').addEventListener('click', () => {
    document.querySelector('.card-view').classList.remove('sealed')
    cover.classList.add('opening')
    setTimeout(() => cover.remove(), 1000)
    // the sender's "read the reply" email links to #replies; honour it
    // once the card is open (the fixed cover swallows the initial jump)
    if (location.hash === '#replies')
      setTimeout(() => document.getElementById('replies').scrollIntoView({ behavior: 'smooth' }), 900)
  }, { once: true })

  // Write back: post the note, pin it to the wall in place, thank the writer
  const form = document.getElementById('reply-form')
  if (form) {
    const name = document.getElementById('reply-name')
    const note = document.getElementById('reply-message')
    // the sender's name arrives server-rendered (it is on the card);
    // only the recipient side falls back to this browser's remembered name
    const serverNamed = !!name.value
    if (!serverNamed) name.value = ls.get('replyName') || ''
    form.addEventListener('submit', async e => {
      e.preventDefault()
      if (!form.reportValidity()) return
      const btn = form.querySelector('.send')
      const err = document.getElementById('reply-error')
      err.textContent = ''
      btn.disabled = true
      btn.textContent = 'Sending…'
      try {
        const res = await fetch('/api/cards/${card.id}/reply', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: name.value, message: note.value }),
        }).catch(() => null)
        const j = res ? await res.json().catch(() => ({})) : {}
        if (!res || !res.ok) {
          btn.disabled = false
          btn.textContent = 'Send the note'
          err.textContent = j.error || 'The note could not be sent. Try again.'
          return
        }
        // never store the sender's server-known name: on a shared browser
        // it would resurface as the other correspondent's default
        if (!serverNamed) ls.set('replyName', name.value)
        const li = document.createElement('li')
        li.className = 'reply'
        const text = Object.assign(document.createElement('p'), { className: 'reply-text', textContent: note.value })
        text.style.whiteSpace = 'pre-line'
        const from = Object.assign(document.createElement('p'), { className: 'reply-from', textContent: '— ' + name.value })
        li.append(text, from)
        document.getElementById('reply-list').append(li)
        document.getElementById('write-back-label').remove()
        form.replaceWith(Object.assign(document.createElement('p'), {
          className: 'write-back-label',
          textContent: j.emailed
            ? 'Your note is pinned to the card, and ' + ${backToJs} + ' has been told by email.'
            : 'Your note is pinned to the card. ' + ${backToJs} + ' will see it next time they open it.',
        }))
      } catch {
        btn.disabled = false
        btn.textContent = 'Send the note'
        err.textContent = 'The note could not be sent. Try again.'
      }
    })
  }
})()
</script>`,
    og,
  )
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
// "2026-07-02 09:30:00" -> "2 Jul 2026"
const friendlyDate = (sqlite: string) => {
  const [y, m, d] = sqlite.slice(0, 10).split('-')
  return `${Number(d)} ${MONTHS[Number(m) - 1]} ${y}`
}

export function historyPage(cards: CardRow[], email: string): string {
  const rows = cards
    .map(c => {
      const scheduled = c.email_status === 'scheduled'
      const statusLabel = scheduled
        ? `scheduled for ${friendlyDate(c.deliver_at ?? '')}`
        : c.email_status === 'failed'
          ? 'not sent'
          : c.email_status
      const actions = [
        `<button class="row-action" data-copy="/c/${c.id}">Copy link</button>`,
        c.email_status === 'failed' || c.email_status === 'bounced'
          ? `<button class="row-action" data-resend="${c.id}">Send again</button>`
          : '',
        scheduled ? `<button class="row-action" data-cancel="${c.id}">Cancel</button>` : '',
      ].join('')
      return `
  <li class="history-item">
    <a href="/c/${c.id}"><img src="${escapeHtml(c.image_url)}" alt="" loading="lazy"></a>
    <div class="history-meta">
      <strong>${escapeHtml(c.recipient_email)}</strong>
      <span>${escapeHtml(c.artwork_title)}</span>
      <span class="history-date">${friendlyDate(c.created_at)}</span>
      <span class="history-actions">${actions}</span>
    </div>
    <div class="history-status">
      <span class="badge badge-${escapeHtml(c.email_status)}">${escapeHtml(statusLabel)}</span>
      ${scheduled ? '' : `<span class="badge ${c.opened_at ? 'badge-opened' : 'badge-unopened'}">${c.opened_at ? 'card viewed' : 'not viewed yet'}</span>`}
      ${c.reply_count ? `<a class="badge badge-replied" href="/c/${c.id}#replies">${c.reply_count} ${c.reply_count === 1 ? 'reply' : 'replies'}</a>` : ''}
      ${c.reply_to_card_id ? `<a class="badge badge-inreply" href="/c/${escapeHtml(c.reply_to_card_id)}">in reply to their card</a>` : ''}
      ${c.reply_card_id ? `<a class="badge badge-cameback" href="/c/${escapeHtml(c.reply_card_id)}">a card came back</a>` : ''}
    </div>
  </li>`
    })
    .join('')
  return layout(
    'Your cards — PostaPaint',
    `
<header class="site-header">
  <a class="wordmark" href="/"><img class="logo" src="/icon-192.png" alt="">postapaint</a>
  <nav>
    <a href="/">Send a card</a>
    <span class="me">${escapeHtml(email)}</span>
    <form method="post" action="/api/logout" class="inline-form"><button>Sign out</button></form>
  </nav>
</header>
<main class="history">
  <h1>Your cards</h1>
  ${cards.length ? `<ul class="history-list">${rows}</ul>` : '<p class="empty">No cards yet. <a href="/">Send your first one.</a></p>'}
</main>
<script>
document.querySelectorAll('.row-action').forEach(b => b.addEventListener('click', async () => {
  if (b.dataset.copy) {
    await navigator.clipboard.writeText(location.origin + b.dataset.copy)
    b.textContent = 'Copied'
    return
  }
  const id = b.dataset.resend || b.dataset.cancel
  const verb = b.dataset.resend ? 'resend' : 'cancel'
  b.disabled = true
  const res = await fetch('/api/cards/' + id + '/' + verb, { method: 'POST' }).catch(() => null)
  if (res && res.ok) location.reload()
  else {
    b.disabled = false
    b.textContent = 'Failed, retry?'
  }
}))
</script>`,
  )
}

export const messagePage = (title: string, text: string) =>
  layout(
    `${title} — PostaPaint`,
    `
<main class="notice">
  <h1>${escapeHtml(title)}</h1>
  <p>${escapeHtml(text)}</p>
  <p><a href="/">Back to PostaPaint</a></p>
</main>`,
  )

export const notFoundPage = () =>
  messagePage('Not found', 'This card does not exist, or the link is incomplete.')

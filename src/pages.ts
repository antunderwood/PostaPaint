export interface CardRow {
  id: string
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
<script>const t = localStorage.theme; if (t) document.documentElement.dataset.theme = t</script>
<link rel="icon" href="data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 100 100%22><text y=%22.9em%22 font-size=%2290%22>🖼</text></svg>">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Libre+Caslon+Display&family=Libre+Caslon+Text:ital@0;1&family=Archivo:wdth,wght@62..125,100..900&family=EB+Garamond&family=Caveat:wght@600&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/style.css">
${head}
</head>
<body>${body}</body>
</html>`

export const SOURCE_NAME: Record<string, string> = {
  met: 'The Metropolitan Museum of Art',
  aic: 'Art Institute of Chicago',
  smk: 'SMK, the National Gallery of Denmark',
  vam: 'Victoria and Albert Museum',
}

const ARTWORK_URL: Record<string, (id: string) => string> = {
  met: id => `https://www.metmuseum.org/art/collection/search/${id}`,
  aic: id => `https://www.artic.edu/artworks/${id}`,
  smk: id => `https://open.smk.dk/en/artwork/image/${id}`,
  vam: id => `https://collections.vam.ac.uk/item/${id}`,
}

const artworkUrl = (card: CardRow) =>
  (ARTWORK_URL[card.artwork_source] ?? (() => '/'))(card.artwork_id)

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

export function cardPage(card: CardRow, origin: string): string {
  const title = `${card.sender_name} sent you a card`
  const og = `
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="A personal note is waiting on the back.">
<meta property="og:image" content="${escapeHtml(`${origin}/og.png`)}">
<meta property="og:url" content="${escapeHtml(`${origin}/c/${card.id}`)}">
<meta property="og:type" content="website">`
  // IIIF sources can serve the lightbox at double resolution
  const bigImage = card.image_url
    .replace('/843,/', '/1686,/') // AIC
    .replace('!1024,', '!2048,') // SMK
    .replace('!800,800', '!1600,1600') // V&A
  return layout(
    title,
    `
<div class="envelope" id="envelope">
  <button class="card-front" id="open-card">
    <span class="envelope-eyebrow">postapaint</span>
    <span class="envelope-title">You've been sent<br>a masterpiece</span>
    <span class="envelope-from">from ${escapeHtml(card.sender_name)}</span>
    <span class="seal">Open</span>
  </button>
</div>
<noscript><style>
.envelope { display: none; }
.card-view.sealed .card-art img, .card-view.sealed figcaption,
.card-view.sealed .card-message, .card-view.sealed .card-footer { animation-play-state: running !important; }
</style></noscript>
<main class="card-view sealed">
  <figure class="card-art">
    <button class="art-zoom" aria-label="View the artwork larger">
      <img src="${escapeHtml(card.image_url)}" alt="${escapeHtml(card.artwork_title)}">
    </button>
    <figcaption>
      <cite>${escapeHtml(card.artwork_title)}</cite>
      <span>${escapeHtml(card.artwork_artist)}</span>
      <a href="${escapeHtml(artworkUrl(card))}" target="_blank" rel="noopener">${SOURCE_NAME[card.artwork_source] ?? ''}</a>${aboutBlock(card)}
    </figcaption>
  </figure>
  <section class="card-message">
    <p class="card-text" style="${messageStyle(card)}">${escapeHtml(card.message).replace(/\n/g, '<br>')}</p>
    <p class="card-from">— ${escapeHtml(card.sender_name)}</p>
  </section>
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

  // Opening ceremony: the reveal animations sit paused behind a sealed
  // card front; opening swings it away and lets them play. A card opens
  // like a card, every visit.
  const envelope = document.getElementById('envelope')
  document.getElementById('open-card').addEventListener('click', () => {
    document.querySelector('.card-view').classList.remove('sealed')
    envelope.classList.add('opening')
    setTimeout(() => envelope.remove(), 1000)
  }, { once: true })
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
    </div>
  </li>`
    })
    .join('')
  return layout(
    'Your cards — PostaPaint',
    `
<header class="site-header">
  <a class="wordmark" href="/">postapaint</a>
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

/* PostaPaint browse + compose. Museum APIs are CORS-open, so the browser
   searches them directly; the Worker only ever sees {source, artworkId}. */

const $ = id => document.getElementById(id)
const TERMS = ['flowers', 'the sea', 'portrait', 'paris', 'dogs', 'cats', 'moonlight', 'garden', 'music', 'birds', 'winter', 'dance', 'mountains', 'japan']

let me = { email: null, sitekey: '' }
let selected = null
let turnstileWidget = null
let turnstileToken = ''
let turnstileReady = false
let wantTurnstile = false

// Turnstile calls this once api.js is fully ready (see ?onload= below).
// Polling for window.turnstile is not enough: the object exists before
// turnstile.render does, which throws and leaves the widget unmounted.
// We only mount once the login dialog is open (wantTurnstile), because
// rendering into a hidden <dialog> produces a blank widget.
window.onTurnstileLoad = () => {
  turnstileReady = true
  if (wantTurnstile) mountTurnstile()
}

init()

async function init() {
  try {
    me = await (await fetch('/api/me')).json()
  } catch {
    // the app still browses without a session; sending will prompt sign-in
    $('status').textContent = 'Could not reach the server. Browsing works; refresh to sign in.'
  }
  renderNav()
  renderChips()
  if (!me.email) loadTurnstileScript()
  search(TERMS[Math.floor(Math.random() * TERMS.length)])

  $('search-form').addEventListener('submit', e => {
    e.preventDefault()
    const q = $('search-input').value.trim()
    if (q) search(q)
  })
  $('compose-form').addEventListener('submit', showPreview)
  $('preview-send').addEventListener('click', sendCard)
  $('preview-back').addEventListener('click', () => {
    $('compose-preview').hidden = true
    $('compose-form').hidden = false
  })
  $('message').addEventListener('input', () => {
    const n = $('message').value.length
    $('char-count').textContent = n > 800 ? `${n}/1000` : ''
  })
  $('deliver-later').addEventListener('change', () => {
    const on = $('deliver-later').checked
    const dt = $('deliver-at')
    dt.hidden = !on
    if (on && !dt.value) {
      // default: tomorrow morning at 09:00 local
      const d = new Date(Date.now() + 86400_000)
      d.setHours(9, 0, 0, 0)
      dt.value = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
    }
  })
  $('login-form').addEventListener('submit', requestLoginLink)
  $('copy-link').addEventListener('click', () =>
    navigator.clipboard.writeText($('done-link').href).then(() => {
      $('copy-link').textContent = 'Copied'
    }),
  )
  document.querySelectorAll('[data-close]').forEach(b =>
    b.addEventListener('click', () => $(b.dataset.close).close()),
  )
  io = new IntersectionObserver(entries => entries[0].isIntersecting && loadMore(false), {
    rootMargin: '800px',
  })
  io.observe($('sentinel'))
}

function themeToggle() {
  const isDark = () =>
    (document.documentElement.dataset.theme ||
      (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')) === 'dark'
  const b = Object.assign(document.createElement('button'), { className: 'theme-toggle' })
  b.setAttribute('aria-label', 'Toggle dark mode')
  const paint = () => {
    b.textContent = isDark() ? '☀' : '☾'
    b.title = isDark() ? 'Lights on' : 'Lights off'
  }
  b.addEventListener('click', () => {
    const next = isDark() ? 'light' : 'dark'
    document.documentElement.dataset.theme = next
    localStorage.theme = next
    paint()
  })
  paint()
  return b
}

function renderNav() {
  const nav = $('nav')
  nav.replaceChildren(themeToggle())
  if (me.email) {
    const hist = Object.assign(document.createElement('a'), { href: '/history', textContent: 'Your cards' })
    const who = Object.assign(document.createElement('span'), { className: 'me', textContent: me.email })
    const out = Object.assign(document.createElement('button'), { textContent: 'Sign out' })
    out.addEventListener('click', async () => {
      await fetch('/api/logout', { method: 'POST' })
      location.reload()
    })
    nav.append(hist, who, out)
  } else {
    const btn = Object.assign(document.createElement('button'), { textContent: 'Sign in' })
    btn.addEventListener('click', openLogin)
    nav.append(btn)
  }
}

function renderChips() {
  for (const t of TERMS) {
    const b = Object.assign(document.createElement('button'), { textContent: t, className: 'chip' })
    b.addEventListener('click', () => {
      $('search-input').value = t
      search(t)
    })
    $('chips').append(b)
  }
}

/* ---------- search (paginated, infinite scroll) ---------- */

let searchSeq = 0
let state = null // per-search pagination state
let io = null
const BATCH = 12

async function search(q) {
  state = {
    q,
    seq: ++searchSeq,
    aicPage: 0,
    aicScoped: true, // scoped tier first; description tier once it runs dry
    aicDone: false,
    metIds: null, // Met returns the full id list up front; we page through it
    metIdx: 0,
    seen: new Set(), // dedupe across pages: paginated results can overlap
    loading: false,
    shown: 0,
  }
  $('status').textContent = 'Searching the collections…'
  $('grid').replaceChildren(...Array.from({ length: 8 }, skeleton))
  await loadMore(true)
}

function exhausted() {
  return state.aicDone && state.metIds !== null && state.metIdx >= state.metIds.length
}

async function loadMore(first) {
  if (!state || state.loading || (!first && exhausted())) return
  state.loading = true
  const seq = state.seq
  const placeholders = first ? [] : Array.from({ length: 4 }, skeleton)
  placeholders.forEach(p => $('grid').append(p))
  try {
    const [aic, met] = await Promise.all([nextAic().catch(() => []), nextMet().catch(() => [])])
    if (seq !== searchSeq) return
    placeholders.forEach(p => p.remove())
    const works = interleave(aic, met).filter(w => {
      const k = `${w.source}:${w.id}`
      if (state.seen.has(k) || state.seen.has(w.img)) return false
      state.seen.add(k)
      state.seen.add(w.img)
      return true
    })
    if (first) $('grid').replaceChildren()
    works.forEach(w => $('grid').append(workCard(w)))
    state.shown += works.length
    $('status').textContent = state.shown ? '' : `Nothing found for “${state.q}”. Try another search.`
  } finally {
    if (seq === searchSeq) state.loading = false
  }
  // if the sentinel never left the observer margin there is no new
  // intersection transition, so force a re-check after each batch
  if (seq === searchSeq && io) {
    io.unobserve($('sentinel'))
    io.observe($('sentinel'))
  }
}

function skeleton() {
  const s = document.createElement('span')
  s.className = 'work'
  const f = document.createElement('span')
  f.className = 'frame loading'
  s.append(f)
  return s
}

async function nextAic() {
  if (state.aicDone) return []
  const page = ++state.aicPage
  // Two strict tiers. Scoped tier: multi_match on title/subject/artist
  // (plain q also matches provenance etc. and floods results with junk).
  // Description tier: only once the scoped tier is exhausted, so a
  // description mention can never outrank a real match; the seen-set in
  // loadMore drops any overlap. Public domain is filtered client-side
  // because the query slot is taken.
  const queryParams = state.aicScoped
    ? [
        ['query[multi_match][query]', state.q],
        ['query[multi_match][fields][]', 'title^5'],
        ['query[multi_match][fields][]', 'subject_titles^3'],
        ['query[multi_match][fields][]', 'artist_title'],
      ]
    : [['query[match][description]', state.q]]
  const p = new URLSearchParams([
    ...queryParams,
    ['fields', 'id,title,artist_display,image_id,is_public_domain'],
    ['limit', String(BATCH)],
    ['page', String(page)],
  ])
  const j = await (await fetch(`https://api.artic.edu/api/v1/artworks/search?${p}`)).json()
  const data = j.data || []
  if (data.length < BATCH) {
    if (state.aicScoped) {
      state.aicScoped = false
      state.aicPage = 0
    } else {
      state.aicDone = true
    }
  }
  return data
    .filter(d => d.image_id && d.is_public_domain)
    .map(d => ({
      source: 'aic',
      id: String(d.id),
      title: d.title || 'Untitled',
      artist: (d.artist_display || 'Unknown artist').split('\n')[0],
      img: `https://www.artic.edu/iiif/2/${d.image_id}/full/400,/0/default.jpg`,
    }))
}

async function nextMet() {
  const base = 'https://collectionapi.metmuseum.org/public/collection/v1'
  if (state.metIds === null) {
    // Three scoped searches, most specific first: tags (pictures OF the
    // query), title, then artistOrCulture (catches "japan", "egyptian",
    // artist names). Plain q is deliberately absent: it matches any
    // metadata (descriptions, provenance) and floods results with junk.
    // hasImages is omitted because it nulls out combined with tags=true;
    // images and public domain are enforced on the object fetch below.
    const enc = encodeURIComponent(state.q)
    const lists = await Promise.all(
      // plain q (full-text: descriptions, provenance) is the LAST tier:
      // its matches only surface after every scoped match is shown
      ['tags=true', 'title=true', 'artistOrCulture=true', 'hasImages=true'].map(flag =>
        fetch(`${base}/search?${flag}&q=${enc}`)
          .then(r => r.json())
          .then(j => j.objectIDs || [])
          .catch(() => []),
      ),
    )
    const seen = new Set()
    state.metIds = lists.flat().filter(id => !seen.has(id) && seen.add(id))
  }
  const ids = state.metIds.slice(state.metIdx, state.metIdx + BATCH)
  state.metIdx += BATCH
  const objects = await Promise.all(
    ids.map(id => fetch(`${base}/objects/${id}`).then(r => (r.ok ? r.json() : null)).catch(() => null)),
  )
  return objects
    .filter(o => o && o.isPublicDomain && (o.primaryImageSmall || o.primaryImage))
    .map(o => ({
      source: 'met',
      id: String(o.objectID),
      title: o.title || 'Untitled',
      artist: o.artistDisplayName || 'Unknown artist',
      img: o.primaryImageSmall || o.primaryImage,
    }))
}

const interleave = (a, b) => {
  const out = []
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i]) out.push(a[i])
    if (b[i]) out.push(b[i])
  }
  return out
}

function workCard(w) {
  const btn = document.createElement('button')
  btn.className = 'work'
  const frame = document.createElement('span')
  frame.className = 'frame loading'
  const img = Object.assign(document.createElement('img'), {
    src: w.img,
    alt: w.title,
    loading: 'lazy',
    decoding: 'async',
  })
  // fade in only once decoded; drop works whose image 404s
  img.addEventListener('load', () => frame.classList.remove('loading'), { once: true })
  img.addEventListener('error', () => btn.remove(), { once: true })
  frame.append(img)
  const cap = document.createElement('span')
  cap.className = 'work-caption'
  const title = Object.assign(document.createElement('cite'), { textContent: w.title })
  const artist = Object.assign(document.createElement('span'), { textContent: w.artist })
  const src = Object.assign(document.createElement('span'), {
    className: 'work-source',
    textContent: w.source === 'met' ? 'The Met' : 'Art Institute of Chicago',
  })
  cap.append(title, artist, src)
  btn.append(frame, cap)
  btn.addEventListener('click', () => pick(w))
  return btn
}

/* ---------- compose ---------- */

function pick(w) {
  if (!me.email) return openLogin()
  selected = w
  $('compose-thumb').src = w.img
  $('compose-thumb').alt = w.title
  $('compose-caption').textContent = `${w.title} — ${w.artist}`
  $('compose-error').textContent = ''
  $('sender').value ||= localStorage.senderName || ''
  $('compose-form').hidden = false
  $('compose-preview').hidden = true
  $('compose-done').hidden = true
  $('compose').showModal()
}

// what the recipient will receive: whoever sends a gift should see it first
function showPreview(e) {
  e.preventDefault()
  if (!$('compose-form').reportValidity()) return
  if ($('deliver-later').checked && !$('deliver-at').value) {
    $('compose-error').textContent = 'Pick a delivery date, or untick "Send later".'
    return
  }
  $('preview-img').src = selected.img
  $('preview-img').alt = selected.title
  $('preview-text').textContent = $('message').value
  $('preview-from').textContent = `— ${$('sender').value}`
  $('preview-note').textContent = $('deliver-later').checked
    ? `To ${$('recipient').value}, delivered ${new Date($('deliver-at').value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}`
    : `To ${$('recipient').value}, delivered now`
  $('preview-error').textContent = ''
  $('compose-form').hidden = true
  $('compose-preview').hidden = false
}

async function sendCard() {
  const btn = $('preview-send')
  const err = $('preview-error')
  err.textContent = ''
  btn.disabled = true
  btn.textContent = 'Sending…'
  try {
    const body = {
      source: selected.source,
      artworkId: selected.id,
      senderName: $('sender').value,
      message: $('message').value,
      recipientEmail: $('recipient').value,
    }
    if ($('deliver-later').checked)
      body.deliverAt = new Date($('deliver-at').value).toISOString()
    const res = await fetch('/api/cards', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).catch(() => null)
    if (!res) {
      err.textContent = 'Network problem. Your card was not sent; try again.'
      return
    }
    const j = await res.json()
    if (res.status === 401) {
      $('compose').close()
      return openLogin()
    }
    if (!res.ok && !j.id) {
      err.textContent = j.error || 'Something went wrong.'
      return
    }
    localStorage.senderName = $('sender').value
    const link = `${location.origin}/c/${j.id}`
    // three honest outcomes: sent, scheduled, or created-but-email-failed
    if (j.scheduled) {
      $('done-heading').textContent = 'Card scheduled'
      $('done-detail').innerHTML = ''
      $('done-detail').append(
        `We will email ${$('recipient').value} on `,
        Object.assign(document.createElement('strong'), {
          textContent: new Date($('deliver-at').value).toLocaleString(undefined, { dateStyle: 'long', timeStyle: 'short' }),
        }),
        '. You can cancel from Your cards until then.',
      )
    } else if (j.error) {
      $('done-heading').textContent = 'Card created, but the email failed'
      $('done-detail').textContent =
        `We could not email ${$('recipient').value}. Retry from Your cards, or share the link below yourself.`
    } else {
      $('done-heading').textContent = 'Card sent'
      $('done-detail').innerHTML = ''
      $('done-detail').append(
        'We emailed ',
        Object.assign(document.createElement('strong'), { textContent: $('recipient').value }),
        '. You can also share the link yourself:',
      )
    }
    $('compose-preview').hidden = true
    $('compose-done').hidden = false
    $('done-link').href = link
    $('done-link').textContent = link
    $('copy-link').textContent = 'Copy link'
    $('message').value = ''
    $('deliver-later').checked = false
    $('deliver-at').hidden = true
  } finally {
    btn.disabled = false
    btn.textContent = 'Send card'
  }
}

/* ---------- login ---------- */

function loadTurnstileScript() {
  const s = document.createElement('script')
  s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=onTurnstileLoad'
  s.async = true
  s.defer = true
  s.onerror = turnstileFailed
  document.head.append(s)
  setTimeout(() => turnstileReady || turnstileFailed(), 8000)
}

function turnstileFailed() {
  if (turnstileReady) return
  $('login-error').textContent =
    'The human check could not load. If you use an ad blocker, allow challenges.cloudflare.com and reload the page.'
}

function mountTurnstile() {
  if (!turnstileReady || turnstileWidget !== null) return
  // The button stays clickable; submit validates the token and explains
  // if it is missing. Disabling on a missing token dead-ends anyone whose
  // browser blocks the challenge script.
  turnstileWidget = turnstile.render('#ts-widget', {
    sitekey: me.sitekey,
    callback: t => (turnstileToken = t),
    'expired-callback': () => (turnstileToken = ''),
    'error-callback': () => {
      turnstileToken = ''
      $('login-error').textContent = 'The human check hit an error. Reload the page and try again.'
    },
  })
}

function openLogin() {
  $('login-error').textContent = ''
  $('login-done').hidden = true
  $('login-form').hidden = false
  $('login').showModal()
  wantTurnstile = true
  mountTurnstile()
}

async function requestLoginLink(e) {
  e.preventDefault()
  const err = $('login-error')
  err.textContent = ''
  const token =
    turnstileToken ||
    (turnstileWidget !== null && window.turnstile ? turnstile.getResponse(turnstileWidget) : '')
  if (!token) {
    err.textContent = 'Please complete the human check and try again.'
    return
  }
  const res = await fetch('/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: $('login-email').value, turnstileToken: token }),
  })
  const j = await res.json()
  if (!res.ok) {
    err.textContent = j.error || 'Something went wrong.'
    if (window.turnstile && turnstileWidget !== null) turnstile.reset(turnstileWidget)
    return
  }
  $('login-form').hidden = true
  $('login-done').hidden = false
  if (j.devLink) {
    $('login-done').replaceChildren('Local dev, no email sent. ')
    const a = Object.assign(document.createElement('a'), { href: j.devLink, textContent: 'Sign in here' })
    $('login-done').append(a, '.')
  }
}

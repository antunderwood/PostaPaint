/* Kanvagram browse + compose. Museum APIs are CORS-open, so the browser
   searches them directly; the Worker only ever sees {source, artworkId}. */

const $ = id => document.getElementById(id)
const TERMS = ['flowers', 'the sea', 'portrait', 'paris', 'dogs', 'moonlight', 'garden', 'music']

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
  me = await (await fetch('/api/me')).json()
  renderNav()
  renderChips()
  if (!me.email) loadTurnstileScript()
  search(TERMS[Math.floor(Math.random() * TERMS.length)])

  $('search-form').addEventListener('submit', e => {
    e.preventDefault()
    const q = $('search-input').value.trim()
    if (q) search(q)
  })
  $('compose-form').addEventListener('submit', sendCard)
  $('login-form').addEventListener('submit', requestLoginLink)
  $('copy-link').addEventListener('click', () =>
    navigator.clipboard.writeText($('done-link').href).then(() => {
      $('copy-link').textContent = 'Copied'
    }),
  )
  document.querySelectorAll('[data-close]').forEach(b =>
    b.addEventListener('click', () => $(b.dataset.close).close()),
  )
}

function renderNav() {
  const nav = $('nav')
  nav.replaceChildren()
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

/* ---------- search ---------- */

let searchSeq = 0

async function search(q) {
  const seq = ++searchSeq
  $('status').textContent = 'Searching the collections…'
  $('grid').replaceChildren()
  const [aic, met] = await Promise.all([searchAic(q).catch(() => []), searchMet(q).catch(() => [])])
  if (seq !== searchSeq) return
  const works = interleave(aic, met)
  $('status').textContent = works.length ? '' : `Nothing found for “${q}”. Try another search.`
  for (const w of works) $('grid').append(workCard(w))
}

async function searchAic(q) {
  const url =
    'https://api.artic.edu/api/v1/artworks/search?q=' + encodeURIComponent(q) +
    '&query[term][is_public_domain]=true&fields=id,title,artist_display,image_id&limit=24'
  const j = await (await fetch(url)).json()
  return (j.data || [])
    .filter(d => d.image_id)
    .map(d => ({
      source: 'aic',
      id: String(d.id),
      title: d.title || 'Untitled',
      artist: (d.artist_display || 'Unknown artist').split('\n')[0],
      img: `https://www.artic.edu/iiif/2/${d.image_id}/full/400,/0/default.jpg`,
    }))
}

async function searchMet(q) {
  const base = 'https://collectionapi.metmuseum.org/public/collection/v1'
  const s = await (await fetch(`${base}/search?q=${encodeURIComponent(q)}&hasImages=true`)).json()
  const ids = (s.objectIDs || []).slice(0, 12)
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
  const img = Object.assign(document.createElement('img'), { src: w.img, alt: w.title, loading: 'lazy' })
  const cap = document.createElement('span')
  cap.className = 'work-caption'
  const title = Object.assign(document.createElement('cite'), { textContent: w.title })
  const artist = Object.assign(document.createElement('span'), { textContent: w.artist })
  const src = Object.assign(document.createElement('span'), {
    className: 'work-source',
    textContent: w.source === 'met' ? 'The Met' : 'Art Institute of Chicago',
  })
  cap.append(title, artist, src)
  btn.append(img, cap)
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
  $('compose-form').hidden = false
  $('compose-done').hidden = true
  $('compose').showModal()
}

async function sendCard(e) {
  e.preventDefault()
  const btn = e.target.querySelector('.send')
  const err = $('compose-error')
  err.textContent = ''
  btn.disabled = true
  btn.textContent = 'Sending…'
  try {
    const res = await fetch('/api/cards', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source: selected.source,
        artworkId: selected.id,
        senderName: $('sender').value,
        message: $('message').value,
        recipientEmail: $('recipient').value,
      }),
    })
    const j = await res.json()
    if (res.status === 401) {
      $('compose').close()
      return openLogin()
    }
    if (!res.ok && !j.id) {
      err.textContent = j.error || 'Something went wrong.'
      return
    }
    $('compose-form').hidden = true
    $('compose-done').hidden = false
    $('done-recipient').textContent = $('recipient').value
    const link = `${location.origin}/c/${j.id}`
    $('done-link').href = link
    $('done-link').textContent = link
    $('copy-link').textContent = 'Copy link'
    if (j.error) err.textContent = j.error
    $('message').value = ''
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
  document.head.append(s)
}

function mountTurnstile() {
  if (!turnstileReady || turnstileWidget !== null) return
  turnstileWidget = turnstile.render('#turnstile', {
    sitekey: me.sitekey,
    callback: t => (turnstileToken = t),
    'expired-callback': () => (turnstileToken = ''),
    'error-callback': () => (turnstileToken = ''),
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
}

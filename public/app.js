/* PostaPaint browse + compose. Museum APIs are CORS-open, so the browser
   searches them directly; the Worker only ever sees {source, artworkId}.
   Everything museum-specific lives in museums.js, shared with the Worker. */

import { BATCH, MUSEUMS } from './museums.js'

const $ = id => document.getElementById(id)

// localStorage access throws in storage-blocked browsers (locked-down
// profiles, some embedded webviews); treat storage as absent rather than
// letting this module fail to evaluate and leave a blank page
const store = {
  get(k) { try { return localStorage.getItem(k) } catch { return null } },
  set(k, v) { try { localStorage.setItem(k, v) } catch {} },
  del(k) { try { localStorage.removeItem(k) } catch {} },
}

const TERMS = ['flowers', 'the sea', 'portrait', 'paris', 'dogs', 'cats', 'moonlight', 'garden', 'music', 'birds', 'winter', 'dance', 'mountains', 'japan']

let me = { email: null, sitekey: '' }
let recipients = [] // previously sent-to {name, email}, for one-click reuse in compose
let sets = [] // the user's named groups {id, name, members: [{name, email}]}
let chosen = [] // who this card goes to, beyond whoever is typed in the fields
let byLink = false // no email: the sender gets a link to pass on themselves
let autoGreeting = '' // the "Dear …," we wrote, so we may rewrite it but never theirs

// "Send a card back": /?reply=<cardId>&to=<senderName>. The name is
// display-only; the server resolves the real address from the card id,
// so the original sender's email never reaches this browser.
const replyCtx = (() => {
  const p = new URLSearchParams(location.search)
  const id = p.get('reply')
  return id && /^[0-9a-f-]{36}$/.test(id) ? { id, to: (p.get('to') || 'the sender').slice(0, 100) } : null
})()

// "Send to others" on Your cards: /?again=<cardId> opens compose with that
// card's picture and note already in place and nobody addressed yet
const againId = (() => {
  const id = new URLSearchParams(location.search).get('again')
  return !replyCtx && id && /^[0-9a-f-]{36}$/.test(id) ? id : null
})()
let mentions = null // the first recipient's name, if the old note still uses it

// curated card styles: fonts pair a family with whether it wants italic;
// colours are pre-checked for contrast against the card's dark wall
const FONT_STYLES = {
  serif: { family: "'Libre Caslon Text', Georgia, serif", italic: true },
  garamond: { family: "'EB Garamond', Georgia, serif", italic: false },
  script: { family: "'Caveat', cursive", italic: false },
  sans: { family: "'Archivo', Helvetica, sans-serif", italic: false },
}
const COLOR_HEX = { ivory: '#ebe8dd', gold: '#e0bd80', rose: '#e37a63', blue: '#93b3d9' }
// the same colours, darkened for legibility on the editing box's white
// paper (the wall-tuned hues above are unreadable there); ivory's paper
// equivalent is just the page's own ink, since ivory means "no colour"
const PAPER_COLOR_HEX = { ivory: '#1b1b16', gold: '#8a6a2b', rose: '#a8402c', blue: '#345f8f' }
let messageFont = store.get('messageFont') in FONT_STYLES ? store.get('messageFont') : 'serif'
let messageColor = store.get('messageColor') in COLOR_HEX ? store.get('messageColor') : 'ivory'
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

// Fetch all four card fonts as soon as the page loads, well before compose
// is likely to open. Without this, the textarea can briefly render with a
// fallback font that swaps to the real one after paint (display=swap).
// On iOS Safari that swap leaves the text caret positioned from the old
// font's metrics, visibly off the line, until the field is blurred.
for (const key in FONT_STYLES) {
  const f = FONT_STYLES[key]
  document.fonts.load(`${f.italic ? 'italic ' : ''}16px ${f.family}`).catch(() => {})
}

async function init() {
  try {
    me = await (await fetch('/api/me')).json()
    if (me.email) {
      const r = await (await fetch('/api/recipients')).json()
      recipients = r.recipients || []
      sets = r.sets || []
    }
  } catch {
    // the app still browses without a session; sending will prompt sign-in
    $('status').textContent = 'Could not reach the server. You can still browse. Reload the page to sign in.'
  }
  renderNav()
  renderChips()
  if (replyCtx) {
    const b = $('reply-banner')
    b.hidden = false
    const who = Object.assign(document.createElement('strong'), { textContent: replyCtx.to })
    // a card back needs an account, but only at Send: the draft survives
    // the sign-in, so say so now rather than surprise them later
    b.append(
      'You are sending a card back to ', who,
      '. Pick an artwork below and write your note; we know where it is going.',
      me.email ? '' : " You'll sign in when you send it.",
    )
  }
  if (!me.email) loadTurnstileScript()
  search(TERMS[Math.floor(Math.random() * TERMS.length)])

  $('search-form').addEventListener('submit', e => {
    e.preventDefault()
    const q = $('search-input').value.trim()
    if (q) search(q)
  })
  $('kind').addEventListener('change', () => {
    if (state?.q) search(state.q)
  })
  $('art-compose').addEventListener('click', () => {
    $('artwork').close()
    pick(selected)
  })
  $('compose-form').addEventListener('submit', e => {
    e.preventDefault()
    syncRequired()
    if (!$('compose-form').reportValidity()) return
    if (isLater() && !$('deliver-at').value) {
      $('compose-error').textContent = 'Pick a delivery date, or untick "Send later".'
      return
    }
    sendCard()
  })
  // every keystroke and toggle redraws the wall: one listener for the lot
  $('compose-form').addEventListener('input', renderWall)
  $('compose-form').addEventListener('change', renderWall)
  document.querySelectorAll('[name=delivery]').forEach(r =>
    r.addEventListener('change', () => setDelivery(r.value === 'link')),
  )
  $('recipient-name').addEventListener('input', syncRequired)
  $('recipient').addEventListener('input', syncRequired)
  $('add-recipient').addEventListener('click', addTyped)
  $('save-set-btn').addEventListener('click', saveSet)
  $('set-name').addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault() // not a card send
      saveSet()
    }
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
  document.querySelectorAll('.style-font').forEach(b =>
    b.addEventListener('click', () => {
      messageFont = b.dataset.font
      store.set('messageFont', messageFont)
      refreshStylePicker()
    }),
  )
  document.querySelectorAll('.style-color').forEach(b =>
    b.addEventListener('click', () => {
      messageColor = b.dataset.color
      store.set('messageColor', messageColor)
      refreshStylePicker()
    }),
  )
  $('login-form').addEventListener('submit', requestLoginLink)
  // the phone's own share sheet (messages, mail, whatever they use)
  // where the browser has one; Copy link stays for everyone else
  $('share-link').hidden = !navigator.share
  $('share-link').addEventListener('click', () =>
    navigator.share({ url: $('done-link').href }).catch(() => {}), // dismissing the sheet rejects
  )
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
  const draft = takeDraft()
  if (draft) restoreDraft(draft)
  else if (againId) reuseCard()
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
    store.set('theme', next)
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
      store.del('draft')
      await fetch('/api/logout', { method: 'POST' })
      location.reload()
    })
    nav.append(hist, who, out)
  } else {
    const btn = Object.assign(document.createElement('button'), { textContent: 'Sign in' })
    btn.addEventListener('click', () => openLogin())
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

async function search(q) {
  state = {
    q,
    seq: ++searchSeq,
    // per-museum pagination state, owned and mutated by each adapter
    m: Object.fromEntries(Object.keys(MUSEUMS).map(k => [k, {}])),
    seen: new Set(), // dedupe across pages: paginated results can overlap
    loading: false,
    shown: 0,
  }
  $('status').textContent = 'Searching the collections…'
  $('grid').replaceChildren(...Array.from({ length: 8 }, skeleton))
  await loadMore(true)
}

const SEARCH_TIMEOUT = 8000
const WALL_WAIT = 2500
const withTimeout = (p, ms) => {
  let t
  return Promise.race([
    p,
    new Promise((_, reject) => (t = setTimeout(() => reject(new Error('timeout')), ms))),
  ]).finally(() => clearTimeout(t))
}

const exhausted = () => Object.values(state.m).every(s => s.done)

async function loadMore(first) {
  if (!state || state.loading || (!first && exhausted())) return
  state.loading = true
  const seq = state.seq
  const placeholders = first ? [] : Array.from({ length: 4 }, skeleton)
  placeholders.forEach(p => $('grid').append(p))
  try {
    const kindKey = $('kind').value === 'all' ? null : $('kind').value
    // null marks a museum that failed, so an unreachable network is not
    // reported back as "nothing found for your search". One that hangs
    // (SMK has taken 40s to fail) must not hold up the others: each gets
    // SEARCH_TIMEOUT, and one that fails or times out sits out the rest
    // of this search. The wall draws what has arrived after WALL_WAIT and
    // appends any later museum's works as they land.
    const lists = Object.entries(state.m).map(([src, s]) => {
      const entry = { list: undefined }
      entry.p = withTimeout(MUSEUMS[src].search(state.q, kindKey, s), SEARCH_TIMEOUT)
        .catch(() => {
          s.done = true
          return null
        })
        .then(l => (entry.list = l))
      return entry
    })
    const all = Promise.all(lists.map(e => e.p))
    await Promise.race([all, new Promise(r => setTimeout(r, WALL_WAIT))])
    if (seq !== searchSeq) return
    placeholders.forEach(p => p.remove())
    if (first) $('grid').replaceChildren()
    const draw = arrived => {
      const works = interleave(arrived.map(l => l || [])).filter(w => {
        const k = `${w.source}:${w.id}`
        if (state.seen.has(k) || state.seen.has(w.img)) return false
        state.seen.add(k)
        state.seen.add(w.img)
        return true
      })
      if (first && !state.shown && works.length) dressHeroCard(works)
      works.forEach((w, i) => $('grid').append(workCard(w, i)))
      state.shown += works.length
    }
    const ready = lists.filter(e => e.list !== undefined)
    draw(ready.map(e => e.list))
    if (ready.length < lists.length) {
      if (!state.shown) $('status').textContent = 'Searching the collections…'
      await Promise.all(
        lists
          .filter(e => e.list === undefined)
          .map(e => e.p.then(l => seq === searchSeq && draw([l]))),
      )
      if (seq !== searchSeq) return
    }
    const allFailed = lists.every(e => e.list === null)
    $('status').textContent = state.shown
      ? ''
      : allFailed
        ? 'Could not reach the collections. Check your connection and search again.'
        : `Nothing found for “${state.q}”. Try another search.`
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

// The hero's sample postcard wears the first work of each new search
// whose picture loads (museum images do fail: the grid drops those
// tiles, and the card moves on to the next of the first few).
// Wide screens only (CSS hides it on narrow ones, so a phone skips the
// fetch). The first time a picture lands it turns over once by itself,
// to show there is an address side; after that, hover turns it.
let heroDemoed = false
function dressHeroCard(works, i = 0) {
  if (!matchMedia('(min-width: 900px)').matches || i >= Math.min(works.length, 6)) return
  const w = works[i]
  const card = $('hero-card')
  const img = $('hero-img')
  img.onerror = () => dressHeroCard(works, i + 1)
  img.onload = () => {
    card.classList.add('ready')
    if (heroDemoed || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    heroDemoed = true
    setTimeout(() => card.classList.remove('turned'), 1400)
    setTimeout(() => card.classList.add('turned'), 3800)
  }
  img.src = MUSEUMS[w.source].detailImage(w.img)
}

function skeleton() {
  const s = document.createElement('span')
  s.className = 'work'
  const f = document.createElement('span')
  f.className = 'frame loading'
  s.append(f)
  return s
}

const interleave = lists => {
  const out = []
  const longest = Math.max(...lists.map(l => l.length))
  for (let i = 0; i < longest; i++) for (const l of lists) if (l[i]) out.push(l[i])
  return out
}

function workCard(w, i) {
  const btn = document.createElement('button')
  btn.className = 'work'
  // each batch arrives in a quick ripple rather than all at once
  btn.style.setProperty('--i', Math.min(i, 12))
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
    textContent: MUSEUMS[w.source].label,
  })
  cap.append(title, artist, src)
  btn.append(frame, cap)
  btn.addEventListener('click', () => openArtwork(w, img))
  return btn
}

/* ---------- artwork detail ---------- */

// The tile's picture grows into the dialog's: a view transition, with the
// name handed from one to the other inside the update. Browsers without
// view transitions just open the dialog; reduced motion is handled in CSS.
// ponytail: opening only; closing fades rather than shrinking back to the
// tile, which would need Escape, the close chip and the backdrop intercepted
function morphOpen(from, to, open) {
  if (!document.startViewTransition) return open()
  from.style.viewTransitionName = 'artwork'
  document.startViewTransition(() => {
    from.style.viewTransitionName = ''
    to.style.viewTransitionName = 'artwork'
    open()
  }).finished.finally(() => (to.style.viewTransitionName = ''))
}

async function openArtwork(w, from) {
  selected = w
  const art = $('art-img')
  // open on the grid image, already decoded, so the morph never waits on
  // the network; --ar sizes it as the detail image will be, so the swap
  // to more pixels once they arrive does not shift the layout
  art.src = w.img
  art.alt = w.title
  art.style.setProperty('--ar', from.naturalWidth ? from.naturalWidth / from.naturalHeight : '')
  const detail = MUSEUMS[w.source].detailImage(w.img)
  if (detail !== w.img) {
    const hi = new Image()
    hi.src = detail
    hi.decode().then(() => selected === w && (art.src = detail)).catch(() => {})
  }
  $('art-title').textContent = w.title
  $('art-artist').textContent = w.artist
  $('art-meta').textContent = ''
  $('art-desc').textContent = ''
  $('art-tags').replaceChildren()
  const link = $('art-link')
  link.href = MUSEUMS[w.source].page(w.id)
  link.textContent = `View at ${MUSEUMS[w.source].label}`
  morphOpen(from, art, () => $('artwork').showModal())
  try {
    const d = await MUSEUMS[w.source].artwork(w.id)
    if (!d) return
    w.about = d // cached for the compose wall, which reuses this fetch
    if (selected !== w) return // another artwork was opened meanwhile
    if ($('compose').open) renderWall() // compose was quicker than the museum
    $('art-meta').textContent = [d.date, d.medium].filter(Boolean).join(' · ')
    $('art-desc').textContent = d.desc || ''
    for (const t of (d.tags || []).slice(0, 8)) {
      const b = Object.assign(document.createElement('button'), { className: 'chip tag', textContent: t })
      b.addEventListener('click', () => {
        $('artwork').close()
        $('search-input').value = t
        search(t)
      })
      $('art-tags').append(b)
    }
  } catch {} // details are garnish: the dialog works without them
}

/* ---------- compose ---------- */

// open to everyone: sign-in is asked for at Send, once the card is written
function pick(w) {
  selected = w
  // the wall shows the front: the picture and its credit, as the card
  // page prints them (the museum's name, like a real postcard's credit)
  $('preview-img').src = w.img
  $('preview-img').alt = w.title
  $('wall-title').textContent = w.title
  $('wall-artist').textContent = w.artist
  $('wall-museum').textContent = MUSEUMS[w.source].name
  $('compose-error').textContent = ''
  // remembered per signed-in account, not per browser: two accounts (or
  // two people) sharing a device must never inherit each other's name
  if (me.email) $('sender').value ||= store.get(`senderName:${me.email}`) || ''
  if (replyCtx) {
    // the address side is already written: hide the fields (disabled
    // inputs are skipped by form validation) and show who it goes to
    $('recipient-name').hidden = $('recipient').hidden = $('email-label').hidden = true
    $('delivery').hidden = true // the server knows the address, so it is emailed
    $('recipient-name').disabled = $('recipient').disabled = true
    $('reply-to-line').hidden = false
    $('reply-to-line').textContent = `${replyCtx.to}, in answer to the card they sent you`
    $('message').value ||= `Dear ${replyCtx.to},\n\n`
  }
  renderRecipients()
  $('compose-form').hidden = false
  $('compose-done').hidden = true
  $('compose').showModal()
  refreshStylePicker() // after showModal: it focuses the textarea
}

// The wall beside the postcard back: the recipient's card page in
// miniature, redrawn on every change, so what is sent is what is shown.
function renderWall() {
  const f = FONT_STYLES[messageFont]
  const list = replyCtx || byLink ? [] : allRecipients()
  const first = replyCtx ? replyCtx.to : list[0]?.name || $('recipient-name').value.trim()
  const text = $('preview-text')
  // the wall shows the first person's card, name filled in
  text.textContent = first ? $('message').value.replaceAll('{name}', first) : $('message').value
  text.style.fontFamily = f.family
  text.style.fontStyle = f.italic ? 'italic' : 'normal'
  text.style.color = COLOR_HEX[messageColor]
  $('preview-from').textContent = $('sender').value
  fillPreviewAbout()
  $('wall-label').textContent =
    list.length > 1 ? `What ${first} will see (each person gets their own card)` : `What ${first || 'they'} will see`
  // who and when in words, beside the button that commits to it
  const email = $('recipient').value.trim()
  const name = $('recipient-name').value.trim()
  const to = replyCtx
    ? replyCtx.to
    : list.length > 1
      ? listNames(list.map(r => r.name))
      : list.length === 1
        ? `${list[0].name} <${list[0].email}>`
        : [name, email && `<${email}>`].filter(Boolean).join(' ') || 'them'
  const later = isLater() && $('deliver-at').value
  const when = later
    ? `on ${new Date($('deliver-at').value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}`
    : 'now'
  $('send-summary').textContent = byLink
    ? 'We make the card and give you its link. No email is sent.'
    : `To ${to}, delivered ${when}.`
  // a note with {name} in it (any card reopened by "Send to others") needs one
  $('to-label').textContent = !byLink
    ? 'To'
    : $('message').value.includes('{name}') ? 'Their name' : 'Their name, for the front of the card (optional)'
  $('privacy-hint').textContent = byLink
    ? 'Anyone who has the link can open the card and read your note.'
    : 'Your note stays private: it appears only on the card, never in the email.'
  const cards = list.length > 1 ? `${list.length} cards` : 'card'
  if (!$('compose-send').disabled) $('compose-send').textContent = byLink ? 'Get the link' : later ? `Schedule ${cards}` : `Send ${cards}`
  $('name-hint').hidden = list.length < 2 && !$('message').value.includes('{name}')
  $('mentions-hint').hidden = !mentions || !$('message').value.includes(mentions)
  $('mentions-hint').textContent = `This note still mentions ${mentions}, who it was first written to.`
}

// the textarea sits on light paper, so only the font changes there; the
// actual colour only makes sense against the card's dark wall (the live
// wall beside it, and the card)
function refreshStylePicker() {
  renderWall()
  // aria-pressed alongside the class: a red ring is not a state a screen
  // reader can read, and there is no other cue for which style is chosen
  const mark = (b, on) => {
    b.classList.toggle('selected', on)
    b.setAttribute('aria-pressed', String(on))
  }
  document.querySelectorAll('.style-font').forEach(b => mark(b, b.dataset.font === messageFont))
  document.querySelectorAll('.style-color').forEach(b => mark(b, b.dataset.color === messageColor))
  const f = FONT_STYLES[messageFont]
  const msg = $('message')
  msg.style.fontFamily = f.family
  msg.style.fontStyle = f.italic ? 'italic' : 'normal'
  msg.style.color = PAPER_COLOR_HEX[messageColor]
  // iOS Safari can leave the text caret positioned from the previous
  // font's metrics after a live font-family change. By the time this
  // runs, clicking the style button has already moved focus away from
  // the textarea, so `msg.focus()` always re-enters it (harmless: it's
  // the natural next thing to do after picking a style) and forces
  // Safari to recompute the caret against the newly applied font.
  const { selectionStart, selectionEnd } = msg
  msg.focus()
  msg.setSelectionRange(selectionStart, selectionEnd)
}

/* ---------- recipients: pick several, or a whole set ---------- */

const sameEmail = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase()
const isChosen = email => chosen.some(c => sameEmail(c.email, email))

// "Ann", "Ann and Bo", "Ann, Bo and Cy", "Ann, Bo and 3 others"
function listNames(names) {
  if (names.length <= 1) return names[0] || ''
  if (names.length > 3) return `${names.slice(0, 2).join(', ')} and ${names.length - 2} others`
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
}

// everyone this card goes to: the chosen list, plus a fully typed person
function allRecipients() {
  const name = $('recipient-name').value.trim()
  if (byLink) return name ? [{ name, email: '' }] : []
  const email = $('recipient').value.trim()
  const list = [...chosen]
  if (name && email && !isChosen(email)) list.push({ name, email })
  return list
}

// the typed fields are the recipient until someone is chosen; after
// that they are optional, unless half filled in
function syncRequired() {
  const typed = !!($('recipient-name').value.trim() || $('recipient').value.trim())
  const need = !replyCtx && !byLink && (chosen.length === 0 || typed)
  $('recipient-name').required = $('recipient').required = need
  // by link a name is optional, unless the note has a {name} to fill in
  if (byLink) $('recipient-name').required = $('message').value.includes('{name}')
}

// "Send later" is an email promise; its tick is kept, but means nothing
// while the card is going out as a link
const isLater = () => !byLink && $('deliver-later').checked

// Switching hides the email side without clearing it, so changing your
// mind costs nothing.
function setDelivery(link) {
  byLink = link
  for (const r of document.querySelectorAll('[name=delivery]')) r.checked = (r.value === 'link') === link
  $('recipient').hidden = $('email-label').hidden = $('recipient').disabled = link
  $('later-label').hidden = link
  $('deliver-at').hidden = !isLater()
  syncGreeting()
  renderRecipients()
  renderWall()
}

// one person: "Dear Ann,"; several: "Dear {name}," filled per card.
// Only ever replaces an empty message or the greeting we wrote last.
function syncGreeting() {
  const list = allRecipients()
  const want = list.length === 0 ? '' : list.length === 1 ? `Dear ${list[0].name},\n\n` : 'Dear {name},\n\n'
  const msg = $('message')
  if (msg.value === '' || msg.value === autoGreeting) {
    msg.value = want
    autoGreeting = want
  }
}

function setChosen(next) {
  chosen = next
  syncGreeting()
  renderRecipients()
  renderWall() // set in code, so no input event fires
}

function addTyped() {
  const name = $('recipient-name')
  const email = $('recipient')
  name.required = email.required = true
  if (!name.reportValidity() || !email.reportValidity()) return
  if (!isChosen(email.value)) chosen = [...chosen, { name: name.value.trim(), email: email.value.trim() }]
  name.value = email.value = ''
  setChosen(chosen)
  name.focus()
}

function renderRecipients() {
  syncRequired()
  const off = !!replyCtx || byLink
  const pressed = (b, on) => b.setAttribute('aria-pressed', String(on))

  const setBox = $('set-chips')
  setBox.replaceChildren()
  setBox.hidden = off || sets.length === 0
  for (const st of sets) {
    const all = st.members.length > 0 && st.members.every(m => isChosen(m.email))
    const b = Object.assign(document.createElement('button'), {
      type: 'button',
      className: 'chip set-chip' + (all ? ' selected' : ''),
      textContent: `${st.name} (${st.members.length})`,
      title: st.members.map(m => m.name).join(', '),
    })
    pressed(b, all)
    // a whole set in or out; members already chosen by hand stay put on "in"
    b.addEventListener('click', () =>
      setChosen(
        all
          ? chosen.filter(c => !st.members.some(m => sameEmail(m.email, c.email)))
          : [...chosen, ...st.members.filter(m => !isChosen(m.email))],
      ),
    )
    // two clicks to delete, no browser confirm dialog
    const del = Object.assign(document.createElement('button'), {
      type: 'button',
      className: 'set-del',
      textContent: '×',
    })
    del.setAttribute('aria-label', `Delete set ${st.name}`)
    del.addEventListener('click', async () => {
      if (!del.dataset.armed) {
        del.dataset.armed = '1'
        del.textContent = 'Delete?'
        return
      }
      const res = await fetch(`/api/sets/${st.id}`, { method: 'DELETE' }).catch(() => null)
      if (!res?.ok) {
        $('compose-error').textContent = 'Could not delete that set. Try again.'
        return
      }
      sets = sets.filter(x => x.id !== st.id)
      renderRecipients()
    })
    const wrap = Object.assign(document.createElement('span'), { className: 'set-wrap' })
    wrap.append(b, del)
    setBox.append(wrap)
  }

  const box = $('recipient-chips')
  box.replaceChildren()
  box.hidden = off || recipients.length === 0
  for (const r of recipients) {
    const on = isChosen(r.email)
    const b = Object.assign(document.createElement('button'), {
      type: 'button',
      className: 'chip' + (on ? ' selected' : ''),
      textContent: r.name,
      title: r.email,
    })
    pressed(b, on)
    b.addEventListener('click', () => {
      setChosen(on ? chosen.filter(c => !sameEmail(c.email, r.email)) : [...chosen, r])
      const msg = $('message')
      msg.focus()
      msg.setSelectionRange(msg.value.length, msg.value.length)
    })
    box.append(b)
  }

  const ul = $('recipient-list')
  ul.replaceChildren()
  ul.hidden = off || chosen.length === 0
  for (const c of chosen) {
    const li = document.createElement('li')
    const x = Object.assign(document.createElement('button'), { type: 'button', textContent: '×' })
    x.setAttribute('aria-label', `Remove ${c.name}`)
    x.addEventListener('click', () => setChosen(chosen.filter(o => o !== c)))
    li.append(
      Object.assign(document.createElement('span'), { className: 'rl-name', textContent: c.name }),
      Object.assign(document.createElement('span'), { className: 'rl-email', textContent: c.email }),
      x,
    )
    ul.append(li)
  }
  $('add-recipient').hidden = off
  $('save-set').hidden = off || chosen.length < 2
  $('save-set-btn').textContent = `Save these ${chosen.length} as a set`
}

async function saveSet() {
  const err = $('compose-error')
  const name = $('set-name').value.trim()
  err.textContent = ''
  if (!name) {
    err.textContent = 'Give the set a name first.'
    $('set-name').focus()
    return
  }
  const res = await fetch('/api/sets', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, members: chosen }),
  }).catch(() => null)
  if (res?.status === 401) return signInToSend()
  const j = res ? await res.json().catch(() => ({})) : {}
  if (!res?.ok) {
    err.textContent = j.error || 'Could not save the set. Try again.'
    return
  }
  sets = [...sets.filter(x => x.id !== j.set.id), j.set].sort((a, b) => a.name.localeCompare(b.name))
  $('set-name').value = ''
  renderRecipients()
}

// Mirrors what the server will attach to the card: reuses the details
// already fetched for the artwork dialog, no extra network call.
function fillPreviewAbout() {
  const about = $('include-about').checked ? selected.about : null
  const meta = about ? [about.date, about.medium].filter(Boolean).join(' · ') : ''
  // four subjects, comma-separated: eight middle-dotted ones read as a
  // decorative strip rather than a list of what the picture is about
  const tags = (about?.tags || []).slice(0, 4).join(', ')
  $('preview-about-meta').textContent = meta
  $('preview-about-meta').hidden = !meta
  $('preview-about-desc').textContent = about?.desc || ''
  $('preview-about-desc').hidden = !about?.desc
  $('preview-about-tags').textContent = tags
  $('preview-about-tags').hidden = !tags
  $('preview-about').hidden = !(meta || about?.desc || tags)
}

async function sendCard() {
  if (!me.email) return signInToSend()
  const btn = $('compose-send')
  const err = $('compose-error')
  err.textContent = ''
  btn.disabled = true
  btn.textContent = byLink ? 'Making your card…' : 'Sending…'
  try {
    const body = {
      source: selected.source,
      artworkId: selected.id,
      senderName: $('sender').value,
      message: $('message').value,
      includeAbout: $('include-about').checked,
      messageFont,
      messageColor,
    }
    const list = replyCtx ? [] : allRecipients()
    if (replyCtx) body.replyTo = replyCtx.id
    else if (byLink) {
      body.delivery = 'link'
      body.recipientName = $('recipient-name').value
    } else body.recipients = list
    if (isLater())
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
    if (res.status === 401) return signInToSend() // session expired mid-compose
    if (!res.ok && !j.id) {
      err.textContent = j.error || 'Something went wrong.'
      return
    }
    store.set(`senderName:${me.email}`, $('sender').value)
    store.del('draft')
    if (!replyCtx && !byLink) {
      // the server upserted these recipients regardless of email outcome;
      // mirror that locally so they show as chips without a re-fetch
      recipients = [...list, ...recipients.filter(r => !list.some(l => sameEmail(l.email, r.email)))].slice(0, 20)
    }
    const many = list.length > 1
    // in reply mode this browser only ever knows the sender's name
    const toWhom = replyCtx ? replyCtx.to : many ? listNames(list.map(r => r.name)) : list[0]?.email
    const link = `${location.origin}/c/${j.id}`
    const failed = (j.cards || []).filter(c => c.failed)
    // honest outcomes: a link, sent, scheduled, or created-but-email-failed
    if (j.link) {
      $('done-heading').textContent = 'Your card is ready'
      $('done-detail').textContent =
        'Share this link however you like. Anyone who has it can open the card. It is also kept in Your cards.'
    } else if (j.scheduled) {
      $('done-heading').textContent = 'Card scheduled'
      $('done-detail').innerHTML = ''
      $('done-detail').append(
        `We will email ${toWhom} on `,
        Object.assign(document.createElement('strong'), {
          textContent: new Date($('deliver-at').value).toLocaleString(undefined, { dateStyle: 'long', timeStyle: 'short' }),
        }),
        '. You can cancel from Your cards until then.',
      )
      if (many) $('done-heading').textContent = `${list.length} cards scheduled`
    } else if (j.error) {
      $('done-heading').textContent = many ? 'Cards created, but the emails failed' : 'Card created, but the email failed'
      $('done-detail').textContent =
        `We could not email ${toWhom}. Retry from Your cards, or share the link${many ? 's' : ''} below yourself.`
    } else if (many) {
      $('done-heading').textContent = `${list.length - failed.length} of ${list.length} cards sent`
      if (!failed.length) $('done-heading').textContent = `${list.length} cards sent`
      $('done-detail').innerHTML = ''
      $('done-detail').append(
        'We emailed ',
        Object.assign(document.createElement('strong'), { textContent: toWhom }),
        failed.length
          ? `, but could not email ${listNames(failed.map(c => c.name))}: retry from Your cards. Each card has its own link:`
          : '. Each card has its own link:',
      )
    } else {
      $('done-heading').textContent = replyCtx ? 'Your card is on its way back' : 'Card sent'
      $('done-detail').innerHTML = ''
      $('done-detail').append(
        'We emailed ',
        Object.assign(document.createElement('strong'), { textContent: toWhom }),
        '. You can also share the link yourself:',
      )
    }
    $('compose-form').hidden = true
    $('compose-done').hidden = false
    $('done-link').href = link
    $('done-link').textContent = link
    $('copy-link').textContent = 'Copy link'
    // several cards: one link per person instead of the single link row
    document.querySelector('.done-link-row').hidden = many
    const links = $('done-links')
    links.replaceChildren()
    links.hidden = !many
    if (many)
      for (const c of j.cards) {
        const url = `${location.origin}/c/${c.id}`
        const li = document.createElement('li')
        li.append(`${c.name}${c.failed ? ' (email failed)' : ''}: `, Object.assign(document.createElement('a'), { href: url, textContent: url }))
        links.append(li)
      }
    $('message').value = ''
    autoGreeting = ''
    mentions = null
    if (!replyCtx) {
      chosen = []
      $('recipient-name').value = $('recipient').value = ''
      renderRecipients()
    }
    $('deliver-later').checked = false
    $('deliver-at').hidden = true
  } finally {
    btn.disabled = false
    renderWall() // also restores the button's label
  }
}

/* ---------- send an old card to someone new ---------- */

async function reuseCard() {
  if (!me.email) return openLogin() // the link lands back here, ?again= and all
  const res = await fetch(`/api/cards/${againId}`).catch(() => null)
  const c = res?.ok ? await res.json().catch(() => null) : null
  if (!c || !MUSEUMS[c.work.source]) {
    $('status').textContent = 'Could not open that card. Go back to Your cards and try again.'
    return
  }
  // one-shot: a reload after sending must not offer the same card again
  window.history.replaceState(null, '', '/')
  mentions = c.mentions
  restoreDraft({ ...c, sender: c.senderName, recipientName: '', recipientEmail: '', chosen: [], deliverAt: '' })
}

/* ---------- draft: survives the sign-in round trip ---------- */

// Signing in is a trip to the inbox, and the magic link usually opens a
// new tab, so the card in progress waits in localStorage (sessionStorage
// is per tab). It holds a third party's address, so it lives an hour at
// most, is restored once, and is cleared on send and sign-out.
const DRAFT_TTL = 3600_000

function signInToSend() {
  const { source, id, img, title, artist } = selected
  store.set('draft', JSON.stringify({
    at: Date.now(),
    reply: replyCtx?.id ?? null,
    work: { source, id, img, title, artist },
    message: $('message').value,
    sender: $('sender').value,
    recipientName: $('recipient-name').value,
    recipientEmail: $('recipient').value,
    chosen,
    byLink,
    messageFont,
    messageColor,
    includeAbout: $('include-about').checked,
    deliverAt: $('deliver-later').checked ? $('deliver-at').value : '',
  }))
  $('compose').close()
  openLogin(true)
}

// ponytail: restores into whichever account signs in next; a draft
// written signed out has no account to scope it to. It carries the typed
// sender name too: one-shot and an hour old at most, it cannot become a
// lasting default the way a browser-wide stored name would.
function takeDraft() {
  let d = null
  try { d = JSON.parse(store.get('draft')) } catch {}
  if (!d || !(Date.now() - d.at < DRAFT_TTL)) {
    store.del('draft')
    return null
  }
  if (!me.email) return null // keep it until the sign-in lands
  store.del('draft')
  // a card back drafted on one reply link is not restored onto another
  return d.reply === (replyCtx?.id ?? null) && MUSEUMS[d.work?.source] ? d : null
}

function restoreDraft(d) {
  if (d.messageFont in FONT_STYLES) messageFont = d.messageFont
  if (d.messageColor in COLOR_HEX) messageColor = d.messageColor
  $('message').value = d.message
  $('sender').value = d.sender || '' // pick() only fills an empty field
  $('recipient-name').value = d.recipientName
  $('recipient').value = d.recipientEmail
  chosen = Array.isArray(d.chosen) ? d.chosen.filter(c => c?.name && c?.email) : []
  $('include-about').checked = d.includeAbout
  $('deliver-later').checked = !!d.deliverAt
  $('deliver-at').value = d.deliverAt
  $('deliver-at').hidden = !d.deliverAt
  selected = d.work // the wall redraws from it, before pick() opens compose
  setDelivery(!!d.byLink)
  // the museum notes feed the preview; refetched rather than stored
  MUSEUMS[d.work.source].artwork(d.work.id).then(a => {
    d.work.about = a
    if (selected === d.work) renderWall()
  }).catch(() => {})
  pick(d.work)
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
    // the normal widget is a fixed 300px; with large text on a phone the
    // dialog is narrower than that, so fall back to the compact one
    size: $('ts-widget').clientWidth < 300 ? 'compact' : 'normal',
    callback: t => (turnstileToken = t),
    'expired-callback': () => (turnstileToken = ''),
    'error-callback': () => {
      turnstileToken = ''
      $('login-error').textContent = 'The human check hit an error. Reload the page and try again.'
    },
  })
}

function openLogin(saved = false) {
  $('login-draft').hidden = !saved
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
    // the link lands back on this page (a card back keeps its ?reply=)
    body: JSON.stringify({ email: $('login-email').value, turnstileToken: token, next: location.pathname + location.search }),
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

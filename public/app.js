/* PostaPaint browse + compose. Museum APIs are CORS-open, so the browser
   searches them directly; the Worker only ever sees {source, artworkId}. */

const $ = id => document.getElementById(id)
const TERMS = ['flowers', 'the sea', 'portrait', 'paris', 'dogs', 'cats', 'moonlight', 'garden', 'music', 'birds', 'winter', 'dance', 'mountains', 'japan']

let me = { email: null, sitekey: '' }
let recipients = [] // previously sent-to {name, email}, for one-click reuse in compose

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
let messageFont = localStorage.messageFont in FONT_STYLES ? localStorage.messageFont : 'serif'
let messageColor = localStorage.messageColor in COLOR_HEX ? localStorage.messageColor : 'ivory'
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
// fallback font that swaps to the real one after paint (display=swap) —
// on iOS Safari that swap leaves the text caret positioned from the old
// font's metrics, visibly off the line, until the field is blurred.
for (const key in FONT_STYLES) {
  const f = FONT_STYLES[key]
  document.fonts.load(`${f.italic ? 'italic ' : ''}16px ${f.family}`).catch(() => {})
}

async function init() {
  try {
    me = await (await fetch('/api/me')).json()
    if (me.email) recipients = (await (await fetch('/api/recipients')).json()).recipients || []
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
  $('kind').addEventListener('change', () => {
    if (state?.q) search(state.q)
  })
  $('art-compose').addEventListener('click', () => {
    $('artwork').close()
    pick(selected)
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
  document.querySelectorAll('.style-font').forEach(b =>
    b.addEventListener('click', () => {
      messageFont = b.dataset.font
      localStorage.messageFont = messageFont
      refreshStylePicker()
    }),
  )
  document.querySelectorAll('.style-color').forEach(b =>
    b.addEventListener('click', () => {
      messageColor = b.dataset.color
      localStorage.messageColor = messageColor
      refreshStylePicker()
    }),
  )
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

// Work-type filter, mapped per museum. SMK and V&A filter server-side;
// the Met and AIC APIs cannot combine type filters with our scoped
// queries, so those two filter client-side on fields we fetch anyway.
const KINDS = {
  painting: { met: /painting/i, aic: ['Painting'], smk: 'maleri', vam: 'Painting' },
  print: { met: /print|drawing/i, aic: ['Print', 'Drawing and Watercolor'], smk: 'grafik', vam: 'Print' },
  photo: { met: /photograph/i, aic: ['Photograph'], smk: 'fotografi', vam: 'Photograph' },
}
const kind = () => KINDS[$('kind').value] || null

async function search(q) {
  state = {
    q,
    seq: ++searchSeq,
    aicPage: 0,
    aicScoped: true, // scoped tier first; description tier once it runs dry
    aicDone: false,
    metIds: null, // Met returns the full id list up front; we page through it
    metIdx: 0,
    smkPage: 0,
    smkDone: false,
    vamTier: 0,
    vamPage: 0,
    vamDone: false,
    seen: new Set(), // dedupe across pages: paginated results can overlap
    loading: false,
    shown: 0,
  }
  $('status').textContent = 'Searching the collections…'
  $('grid').replaceChildren(...Array.from({ length: 8 }, skeleton))
  await loadMore(true)
}

function exhausted() {
  return (
    state.aicDone &&
    state.metIds !== null &&
    state.metIdx >= state.metIds.length &&
    state.smkDone &&
    state.vamDone
  )
}

async function loadMore(first) {
  if (!state || state.loading || (!first && exhausted())) return
  state.loading = true
  const seq = state.seq
  const placeholders = first ? [] : Array.from({ length: 4 }, skeleton)
  placeholders.forEach(p => $('grid').append(p))
  try {
    const lists = await Promise.all(
      [nextAic, nextMet, nextSmk, nextVam].map(fn => fn().catch(() => [])),
    )
    if (seq !== searchSeq) return
    placeholders.forEach(p => p.remove())
    const works = interleave(lists).filter(w => {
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
    ['fields', 'id,title,artist_display,image_id,is_public_domain,artwork_type_title'],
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
  const k = kind()
  return data
    .filter(d => d.image_id && d.is_public_domain && (!k || k.aic.includes(d.artwork_type_title)))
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
  const k = kind()
  return objects
    .filter(
      o =>
        o &&
        o.isPublicDomain &&
        (o.primaryImageSmall || o.primaryImage) &&
        (!k || k.met.test(`${o.classification || ''} ${o.objectName || ''}`)),
    )
    .map(o => ({
      source: 'met',
      id: String(o.objectID),
      title: o.title || 'Untitled',
      artist: o.artistDisplayName || 'Unknown artist',
      img: o.primaryImageSmall || o.primaryImage,
    }))
}

// SMK, Copenhagen: CC0 works, native public-domain and type filters
async function nextSmk() {
  if (state.smkDone) return []
  const offset = state.smkPage * BATCH
  state.smkPage++
  const k = kind()
  const filters = ['[public_domain:true]', '[has_image:true]', ...(k ? [`[object_names:${k.smk}]`] : [])].join(',')
  // no lang param: it silently empties results
  const p = new URLSearchParams([
    ['keys', state.q],
    ['filters', filters],
    ['offset', String(offset)],
    ['rows', String(BATCH)],
  ])
  const j = await (await fetch(`https://api.smk.dk/api/v1/art/search?${p}`)).json()
  const items = j.items || []
  if (items.length < BATCH || offset + items.length >= (j.found || 0)) state.smkDone = true
  return items
    .filter(i => i.image_thumbnail)
    .map(i => ({
      source: 'smk',
      id: i.object_number,
      title: (i.titles && i.titles[0] && i.titles[0].title) || 'Untitled',
      artist: (i.artist && i.artist[0]) || 'Unknown artist',
      img: i.image_thumbnail,
    }))
}

// V&A, London: native type filter; images served over IIIF.
// General q matches materials too ("lino cut on japan paper" for "japan"),
// so scoped fields run as tiers first and full-text q is strictly last;
// the seen-set in loadMore drops overlap between tiers. q_place_name was
// tried and dropped: it filters, but misses records that plainly have a
// matching placesOfOrigin (verified against a Hokusai work tagged Japan),
// so it silently buried real matches behind an unreliably small tier.
const VAM_TIERS = ['q_object_title', 'q_actor', 'q']
async function nextVam() {
  if (state.vamDone) return []
  const page = ++state.vamPage
  const k = kind()
  const p = new URLSearchParams([
    [VAM_TIERS[state.vamTier], state.q],
    ['images_exist', '1'],
    ['page_size', String(BATCH)],
    ['page', String(page)],
    ...(k ? [['kw_object_type', k.vam]] : []),
  ])
  const j = await (await fetch(`https://api.vam.ac.uk/v2/objects/search?${p}`)).json()
  const recs = j.records || []
  if (recs.length < BATCH) {
    if (state.vamTier < VAM_TIERS.length - 1) {
      state.vamTier++
      state.vamPage = 0
    } else {
      state.vamDone = true
    }
  }
  return recs
    .filter(r => r._primaryImageId)
    .map(r => ({
      source: 'vam',
      id: r.systemNumber,
      title: r._primaryTitle || r.objectType || 'Untitled',
      artist: (r._primaryMaker && r._primaryMaker.name) || 'Unknown artist',
      img: `https://framemark.vam.ac.uk/collections/${r._primaryImageId}/full/!400,400/0/default.jpg`,
    }))
}

const interleave = lists => {
  const out = []
  const longest = Math.max(...lists.map(l => l.length))
  for (let i = 0; i < longest; i++) for (const l of lists) if (l[i]) out.push(l[i])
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
    textContent: { met: 'The Met', aic: 'Art Institute of Chicago', smk: 'SMK Copenhagen', vam: 'V&A London' }[w.source],
  })
  cap.append(title, artist, src)
  btn.append(frame, cap)
  btn.addEventListener('click', () => openArtwork(w))
  return btn
}

/* ---------- artwork detail ---------- */

const MUSEUM_PAGE = {
  met: id => `https://www.metmuseum.org/art/collection/search/${id}`,
  aic: id => `https://www.artic.edu/artworks/${id}`,
  smk: id => `https://open.smk.dk/en/artwork/image/${id}`,
  vam: id => `https://collections.vam.ac.uk/item/${id}`,
}
const MUSEUM_LABEL = { met: 'The Met', aic: 'Art Institute of Chicago', smk: 'SMK Copenhagen', vam: 'V&A London' }

const stripHtml = html => new DOMParser().parseFromString(html || '', 'text/html').body.textContent || ''
const clip = (s, n = 340) => (s.length > n ? s.slice(0, n).replace(/\s+\S*$/, '') + '…' : s)

// per-museum detail fetchers: {date, medium, desc, tags[]}
const DETAILS = {
  met: async id => {
    const o = await (await fetch(`https://collectionapi.metmuseum.org/public/collection/v1/objects/${id}`)).json()
    return {
      date: o.objectDate,
      medium: o.medium,
      desc: [o.objectName, o.culture].filter(Boolean).join(', '),
      tags: (o.tags || []).map(t => t.term),
    }
  },
  aic: async id => {
    const j = await (await fetch(`https://api.artic.edu/api/v1/artworks/${id}?fields=date_display,medium_display,subject_titles,short_description,description`)).json()
    const d = j.data || {}
    return {
      date: d.date_display,
      medium: d.medium_display,
      desc: clip(stripHtml(d.short_description || d.description)),
      tags: d.subject_titles || [],
    }
  },
  smk: async id => {
    const j = await (await fetch(`https://api.smk.dk/api/v1/art?object_number=${encodeURIComponent(id)}`)).json()
    const i = (j.items || [])[0] || {}
    return {
      date: i.production_date && i.production_date[0] && i.production_date[0].period,
      medium: (i.techniques || []).join(', '),
      desc: '',
      tags: (i.object_names || []).map(n => n.name),
    }
  },
  vam: async id => {
    const j = await (await fetch(`https://api.vam.ac.uk/v2/museumobject/${encodeURIComponent(id)}`)).json()
    const r = j.record || {}
    return {
      date: r.productionDates && r.productionDates[0] && r.productionDates[0].date && r.productionDates[0].date.text,
      medium: r.materialsAndTechniques,
      desc: clip(stripHtml(r.summaryDescription || r.briefDescription)),
      tags: [...(r.styles || []), ...(r.categories || [])].map(s => s.text).filter(Boolean),
    }
  },
}

// grid images are small; the detail view deserves more pixels
const detailImage = w =>
  w.img.replace('/full/400,/', '/full/843,/').replace('!400,400', '!800,800')

async function openArtwork(w) {
  selected = w
  $('art-img').src = detailImage(w)
  $('art-img').alt = w.title
  $('art-title').textContent = w.title
  $('art-artist').textContent = w.artist
  $('art-meta').textContent = ''
  $('art-desc').textContent = ''
  $('art-tags').replaceChildren()
  const link = $('art-link')
  link.href = MUSEUM_PAGE[w.source](w.id)
  link.textContent = `View at ${MUSEUM_LABEL[w.source]}`
  $('artwork').showModal()
  try {
    const d = await DETAILS[w.source](w.id)
    w.about = d // cached for the compose preview, which reuses this fetch
    if (selected !== w) return // another artwork was opened meanwhile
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

function pick(w) {
  if (!me.email) return openLogin()
  selected = w
  $('compose-thumb').src = w.img
  $('compose-thumb').alt = w.title
  $('compose-caption').textContent = `${w.title} — ${w.artist}`
  $('compose-error').textContent = ''
  $('sender').value ||= localStorage.senderName || ''
  renderRecipientChips()
  refreshStylePicker()
  $('compose-form').hidden = false
  $('compose-preview').hidden = true
  $('compose-done').hidden = true
  $('compose').showModal()
}

// the textarea sits on light paper, so only the font changes there; the
// actual colour only makes sense against the card's dark wall (preview + card)
function refreshStylePicker() {
  document.querySelectorAll('.style-font').forEach(b => b.classList.toggle('selected', b.dataset.font === messageFont))
  document.querySelectorAll('.style-color').forEach(b => b.classList.toggle('selected', b.dataset.color === messageColor))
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

function renderRecipientChips() {
  const box = $('recipient-chips')
  box.replaceChildren()
  box.hidden = recipients.length === 0
  for (const r of recipients) {
    const b = Object.assign(document.createElement('button'), { type: 'button', className: 'chip', textContent: r.name })
    b.addEventListener('click', () => {
      $('recipient-name').value = r.name
      $('recipient').value = r.email
      $('message').value = `Dear ${r.name},\n\n`
      $('message').focus()
      $('message').setSelectionRange($('message').value.length, $('message').value.length)
    })
    box.append(b)
  }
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
  const chosenFont = FONT_STYLES[messageFont]
  $('preview-text').style.fontFamily = chosenFont.family
  $('preview-text').style.fontStyle = chosenFont.italic ? 'italic' : 'normal'
  $('preview-text').style.color = COLOR_HEX[messageColor]
  $('preview-from').textContent = `— ${$('sender').value}`
  const to = `${$('recipient-name').value} <${$('recipient').value}>`
  $('preview-note').textContent = $('deliver-later').checked
    ? `To ${to}, delivered ${new Date($('deliver-at').value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}`
    : `To ${to}, delivered now`
  fillPreviewAbout()
  $('preview-error').textContent = ''
  $('compose-form').hidden = true
  $('compose-preview').hidden = false
}

// Mirrors what the server will attach to the card: reuses the details
// already fetched for the artwork dialog, no extra network call.
function fillPreviewAbout() {
  const about = $('include-about').checked ? selected.about : null
  const meta = about ? [about.date, about.medium].filter(Boolean).join(' · ') : ''
  const tags = (about?.tags || []).slice(0, 8).join(' · ')
  $('preview-about-meta').textContent = meta
  $('preview-about-meta').hidden = !meta
  $('preview-about-desc').textContent = about?.desc || ''
  $('preview-about-desc').hidden = !about?.desc
  $('preview-about-tags').textContent = tags
  $('preview-about-tags').hidden = !tags
  $('preview-about').hidden = !(meta || about?.desc || tags)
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
      recipientName: $('recipient-name').value,
      recipientEmail: $('recipient').value,
      includeAbout: $('include-about').checked,
      messageFont,
      messageColor,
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
    // the server upserted this recipient regardless of email outcome;
    // mirror that locally so it shows as a chip without a re-fetch
    recipients = recipients.filter(r => r.email !== $('recipient').value)
    recipients.unshift({ name: $('recipient-name').value, email: $('recipient').value })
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

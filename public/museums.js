/* PostaPaint museum adapters: the single place a museum is described.
   Shared verbatim by the browser (search + detail dialog, as an ES module)
   and the Worker (server-side verification and card pages, bundled by
   wrangler from the same file). Adding a museum means adding one adapter
   here, plus a KINDS column if it supports type filters; nothing outside
   this file needs to change.

   Each adapter provides:
   - name / label: full attribution name, short grid label
   - page(id): the museum's own page for a work
   - search(q, kindKey, s): one page of search results as
     {source, id, title, artist, img}[]. s is the museum's private
     pagination state, owned and mutated by the adapter, which sets
     s.done once the collection is exhausted for this query.
   - artwork(id, init): one work, fully described: the public-domain
     flag, a card-size imageUrl, and the about fields (date, medium,
     desc, tags). The Worker passes init (User-Agent + timeout signal);
     the browser omits it. null means the museum has no such open
     work; it throws when the museum could not be asked.
   - detailImage / lightboxImage: upscale a grid / card image URL.
     The string replacements must match the URL patterns emitted by
     search() and artwork() above; all three live here on purpose, so
     a size change cannot silently break the upscaling. */

// Per-museum page size. Seven museums interleave, so each contributes a
// modest slice per scroll batch; the IntersectionObserver's 800px margin
// prefetches the next batch before the visitor reaches the bottom.
export const BATCH = 8

// Ids fetched per Met search tier (see the Met adapter's search).
const MET_ID_CAP = 200

const stripTags = s => s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
const clip = (s, n = 600) => (s.length > n ? s.slice(0, n).replace(/\s+\S*$/, '') + '…' : s)

// "No such work" and "the museum would not answer" are different facts:
// null for the first, a throw carrying the HTTP status for the second, so
// a block, rate limit or outage is never reported as a missing artwork.
async function getJson(url, init) {
  const res = await fetch(url, init)
  if ([400, 404, 422].includes(res.status)) return null
  if (!res.ok) throw Object.assign(new Error(`${new URL(url).host} answered ${res.status}`), { status: res.status })
  return res.json()
}

// Work-type filter, one column per museum. SMK, V&A, CMA, Wellcome and
// the Rijksmuseum filter server-side; the Met and AIC APIs cannot
// combine type filters with our scoped queries, so those two filter
// client-side on fields the search fetches anyway.
const KINDS = {
  painting: { met: /painting/i, aic: ['Painting'], smk: 'maleri', vam: 'Painting', cma: 'Painting', wellcome: 'Paintings', rijks: 'painting' },
  print: { met: /print|drawing/i, aic: ['Print', 'Drawing and Watercolor'], smk: 'grafik', vam: 'Print', cma: 'Print', wellcome: 'Prints,Etchings,Engravings,Lithographs', rijks: 'print' },
  photo: { met: /photograph/i, aic: ['Photograph'], smk: 'fotografi', vam: 'Photograph', cma: 'Photograph', wellcome: 'Photographs', rijks: 'photograph' },
}

/* ---- Rijksmuseum Linked Art plumbing ----
   The search API returns bare object ids; each work resolves in three
   small hops: object (title, creator, date, description, all inline) ->
   visual item (the licence) -> digital object (the IIIF image URL).
   English content is marked with the Getty AAT language id. */
const RIJKS_EN = '300388277'
// strict: English only, undefined if the record has no English form (used
// for the title, so a Dutch-only work is dropped like SMK's). Non-strict
// falls back to the first form (used for dates, which read the same in
// either language).
const rijksName = (names, strict) => {
  const named = (names || []).filter(n => n.type === 'Name')
  const en = named.find(n => (n.language || []).some(l => (l.id || '').includes(RIJKS_EN)))
  return en?.content ?? (strict ? undefined : named[0]?.content)
}
const rijksLd = (url, init) =>
  getJson(url, { ...init, headers: { ...(init && init.headers), Accept: 'application/ld+json' } })

/** Resolve one Rijksmuseum object id; null unless public domain with an image. */
async function rijksResolve(id, init) {
  const o = await rijksLd(`https://id.rijksmuseum.nl/${id}`, init)
  const visual = o?.shows?.[0]?.id ? await rijksLd(o.shows[0].id, init) : null
  // ponytail: licence check by substring; classified_as carries a
  // creativecommons.org/publicdomain/... id when the image is open
  if (!visual || !JSON.stringify(visual.subject_to || []).includes('publicdomain')) return null
  const digital = visual.digitally_shown_by?.[0]?.id ? await rijksLd(visual.digitally_shown_by[0].id, init) : null
  const imgMax = digital?.access_point?.[0]?.id // .../full/max/0/default.jpg
  if (!imgMax) return null
  // English title required, as for SMK: a Dutch-only work is dropped
  const title = rijksName(o.identified_by, true)
  if (!title) return null
  const parts = o.produced_by ? [o.produced_by, ...(o.produced_by.part || [])] : []
  const creator = parts.flatMap(p => p?.carried_out_by || [])[0]
  const notation =
    (creator?.notation || []).find(n => n['@language'] === 'en') || (creator?.notation || [])[0]
  const descParts = (o.subject_of || []).flatMap(su => su.part || [])
  // English description only; a Dutch-only note would clash with the title
  const desc = descParts.find(p => (p.language || []).some(l => (l.id || '').includes(RIJKS_EN)))?.content
  return {
    publicDomain: true, // enforced above
    title,
    artist: notation?.['@value'] || 'Unknown artist',
    img: imgMax.replace('/full/max/', '/full/400,/'),
    imageUrl: imgMax.replace('/full/max/', '/full/843,/'),
    date: rijksName(o.produced_by?.timespan?.identified_by),
    medium: (o.made_of || []).map(m => m._label).filter(Boolean).join(', '),
    desc: clip(stripTags(desc || '')),
    tags: [],
  }
}

// V&A scoped fields run as tiers first and full-text q is strictly last:
// general q matches materials too ("lino cut on japan paper" for "japan").
// The caller's seen-set drops overlap between tiers. q_place_name was
// tried and dropped: it filters, but misses records that plainly have a
// matching placesOfOrigin (verified against a Hokusai work tagged Japan),
// so it silently buried real matches behind an unreliably small tier.
const VAM_TIERS = ['q_object_title', 'q_actor', 'q']

/**
 * @typedef {{ source: string, id: string, title: string, artist: string, img: string }} Work
 * @typedef {{ publicDomain: boolean, title: string, artist: string, imageUrl: string,
 *             date?: string, medium?: string, desc?: string, tags?: string[] }} ArtworkRecord
 * @typedef {{ name: string, label: string,
 *             page: (id: string) => string,
 *             detailImage: (url: string) => string,
 *             lightboxImage: (url: string) => string,
 *             search: (q: string, kindKey: string | null, s: any) => Promise<Work[]>,
 *             artwork: (id: string, init?: any) => Promise<ArtworkRecord | null> }} Museum
 */

/** @type {Record<string, Museum>} */
export const MUSEUMS = {
  // key order is the interleave order of the results grid

  aic: {
    name: 'Art Institute of Chicago',
    label: 'Art Institute of Chicago',
    page: id => `https://www.artic.edu/artworks/${id}`,
    detailImage: url => url.replace('/full/400,/', '/full/843,/'),
    lightboxImage: url => url.replace('/843,/', '/1686,/'),

    async search(q, kindKey, s) {
      if (s.done) return []
      s.scoped ??= true // scoped tier first; description tier once it runs dry
      s.page = (s.page ?? 0) + 1
      // Two strict tiers. Scoped tier: multi_match on title/subject/artist
      // (plain q also matches provenance etc. and floods results with junk).
      // Description tier: only once the scoped tier is exhausted, so a
      // description mention can never outrank a real match; the caller's
      // seen-set drops any overlap. Public domain is filtered client-side
      // because the query slot is taken.
      const queryParams = s.scoped
        ? [
            ['query[multi_match][query]', q],
            ['query[multi_match][fields][]', 'title^5'],
            ['query[multi_match][fields][]', 'subject_titles^3'],
            ['query[multi_match][fields][]', 'artist_title'],
          ]
        : [['query[match][description]', q]]
      const p = new URLSearchParams([
        ...queryParams,
        ['fields', 'id,title,artist_display,image_id,is_public_domain,artwork_type_title'],
        ['limit', String(BATCH)],
        ['page', String(s.page)],
      ])
      const j = await (await fetch(`https://api.artic.edu/api/v1/artworks/search?${p}`)).json()
      const data = j.data || []
      if (data.length < BATCH) {
        if (s.scoped) {
          s.scoped = false
          s.page = 0
        } else {
          s.done = true
        }
      }
      const types = kindKey && KINDS[kindKey].aic
      return data
        .filter(d => d.image_id && d.is_public_domain && (!types || types.includes(d.artwork_type_title)))
        .map(d => ({
          source: 'aic',
          id: String(d.id),
          title: d.title || 'Untitled',
          artist: (d.artist_display || 'Unknown artist').split('\n')[0],
          img: `https://www.artic.edu/iiif/2/${d.image_id}/full/400,/0/default.jpg`,
        }))
    },

    async artwork(id, init) {
      const j = await getJson(
        `https://api.artic.edu/api/v1/artworks/${id}?fields=title,artist_display,image_id,is_public_domain,date_display,medium_display,subject_titles,short_description,description`,
        init,
      )
      const d = j?.data
      if (!d?.image_id) return null
      return {
        publicDomain: !!d.is_public_domain,
        title: d.title || 'Untitled',
        // AIC appends nationality/dates on a second line
        artist: (d.artist_display || 'Unknown artist').split('\n')[0],
        imageUrl: `https://www.artic.edu/iiif/2/${d.image_id}/full/843,/0/default.jpg`,
        date: d.date_display,
        medium: d.medium_display,
        desc: clip(stripTags(d.short_description || d.description || '')),
        tags: d.subject_titles || [],
      }
    },
  },

  met: {
    name: 'The Metropolitan Museum of Art',
    label: 'The Met',
    page: id => `https://www.metmuseum.org/art/collection/search/${id}`,
    // the Met serves fixed pre-rendered sizes, no IIIF: nothing to upscale
    detailImage: url => url,
    lightboxImage: url => url,

    async search(q, kindKey, s) {
      if (s.done) return []
      const base = 'https://collectionapi.metmuseum.org/public/collection/v1'
      if (!s.ids) {
        // One id list up front per query, paged through locally. The old
        // /v1/search (every matching id in one response) was retired on
        // 2026-10-01 and now answers 410; /v1.1/search pages by
        // offset/limit (at most 500), so each tier asks for its first
        // ID_CAP ids, which is far more than anyone scrolls through.
        // Three scoped searches, most specific first: tags (pictures OF
        // the query), title, then artistOrCulture (catches "japan",
        // "egyptian", artist names). Plain q (full-text: descriptions,
        // provenance) is the LAST tier: its matches only surface after
        // every scoped match is shown. hasImages is omitted from the
        // scoped tiers because it nulls out combined with tags=true;
        // images and public domain are enforced on the object fetch below.
        const enc = encodeURIComponent(q)
        const lists = await Promise.all(
          ['tags=true', 'title=true', 'artistOrCulture=true', 'hasImages=true'].map(flag =>
            fetch(`${base}.1/search?${flag}&q=${enc}&limit=${MET_ID_CAP}&offset=0`)
              .then(r => r.json())
              .then(j => j.objectIDs || [])
              .catch(() => []),
          ),
        )
        const seen = new Set()
        s.ids = lists.flat().filter(id => !seen.has(id) && seen.add(id))
        s.idx = 0
      }
      const ids = s.ids.slice(s.idx, s.idx + BATCH)
      s.idx += BATCH
      if (s.idx >= s.ids.length) s.done = true
      const objects = await Promise.all(
        ids.map(id => fetch(`${base}/objects/${id}`).then(r => (r.ok ? r.json() : null)).catch(() => null)),
      )
      const re = kindKey && KINDS[kindKey].met
      return objects
        .filter(
          o =>
            o &&
            o.isPublicDomain &&
            (o.primaryImageSmall || o.primaryImage) &&
            (!re || re.test(`${o.classification || ''} ${o.objectName || ''}`)),
        )
        .map(o => ({
          source: 'met',
          id: String(o.objectID),
          title: o.title || 'Untitled',
          artist: o.artistDisplayName || 'Unknown artist',
          img: o.primaryImageSmall || o.primaryImage,
        }))
    },

    async artwork(id, init) {
      const o = await getJson(
        `https://collectionapi.metmuseum.org/public/collection/v1/objects/${id}`,
        init,
      )
      if (!o) return null
      const imageUrl = o.primaryImageSmall || o.primaryImage
      if (!imageUrl) return null
      return {
        publicDomain: !!o.isPublicDomain,
        title: o.title || 'Untitled',
        artist: o.artistDisplayName || 'Unknown artist',
        imageUrl,
        date: o.objectDate,
        medium: o.medium,
        desc: [o.objectName, o.culture].filter(Boolean).join(', '),
        tags: (o.tags || []).map(t => t.term).filter(Boolean),
      }
    },
  },

  // SMK, Copenhagen: CC0 works, native public-domain and type filters
  smk: {
    name: 'SMK, the National Gallery of Denmark',
    label: 'SMK Copenhagen',
    page: id => `https://open.smk.dk/en/artwork/image/${id}`,
    detailImage: url => url, // the thumbnail is already generous
    lightboxImage: url => url.replace('!1024,', '!2048,'),

    async search(q, kindKey, s) {
      if (s.done) return []
      const offset = (s.page ?? 0) * BATCH
      s.page = (s.page ?? 0) + 1
      const filters = [
        '[public_domain:true]',
        '[has_image:true]',
        ...(kindKey ? [`[object_names:${KINDS[kindKey].smk}]`] : []),
      ].join(',')
      // lang=en scopes matching to English content (no more Danish
      // stemming surprises) and returns English titles where they exist
      const p = new URLSearchParams([
        ['keys', q],
        ['lang', 'en'],
        ['filters', filters],
        ['offset', String(offset)],
        ['rows', String(BATCH)],
      ])
      const j = await (await fetch(`https://api.smk.dk/api/v1/art/search?${p}`)).json()
      const items = j.items || []
      if (items.length < BATCH || offset + items.length >= (j.found || 0)) s.done = true
      return items
        // works without an English title are dropped entirely: with
        // lang=en the API returns one when the catalogue has it
        .filter(i => i.image_thumbnail && i.titles?.[0]?.language === 'engelsk')
        .map(i => ({
          source: 'smk',
          id: i.object_number,
          title: i.titles[0].title,
          artist: (i.artist && i.artist[0]) || 'Unknown artist',
          img: i.image_thumbnail,
        }))
    },

    async artwork(id, init) {
      const j = await getJson(`https://api.smk.dk/api/v1/art?object_number=${encodeURIComponent(id)}&lang=en`, init)
      const i = j?.items?.[0]
      // same English-title rule as search, so a Danish-only work cannot
      // arrive on a card through the API either
      if (!i?.image_thumbnail || i.titles?.[0]?.language !== 'engelsk') return null
      return {
        publicDomain: !!i.public_domain,
        title: i.titles[0].title,
        artist: i.artist?.[0] || 'Unknown artist',
        imageUrl: i.image_thumbnail,
        date: i.production_date?.[0]?.period,
        medium: (i.techniques || []).join(', '),
        desc: '',
        tags: (i.object_names || []).map(n => n.name).filter(Boolean),
      }
    },
  },

  // V&A, London: native type filter; images served over IIIF
  vam: {
    name: 'Victoria and Albert Museum',
    label: 'V&A London',
    page: id => `https://collections.vam.ac.uk/item/${id}`,
    detailImage: url => url.replace('!400,400', '!800,800'),
    lightboxImage: url => url.replace('!800,800', '!1600,1600'),

    async search(q, kindKey, s) {
      if (s.done) return []
      s.tier ??= 0
      s.page = (s.page ?? 0) + 1
      const p = new URLSearchParams([
        [VAM_TIERS[s.tier], q],
        ['images_exist', '1'],
        ['page_size', String(BATCH)],
        ['page', String(s.page)],
        ...(kindKey ? [['kw_object_type', KINDS[kindKey].vam]] : []),
      ])
      const j = await (await fetch(`https://api.vam.ac.uk/v2/objects/search?${p}`)).json()
      const recs = j.records || []
      if (recs.length < BATCH) {
        if (s.tier < VAM_TIERS.length - 1) {
          s.tier++
          s.page = 0
        } else {
          s.done = true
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
    },

    async artwork(id, init) {
      const j = await getJson(`https://api.vam.ac.uk/v2/museumobject/${encodeURIComponent(id)}`, init)
      const r = j?.record
      const iiif = j?.meta?.images?._iiif_image
      if (!r || !iiif) return null
      return {
        // the V&A API has no public-domain flag; its records are accepted
        // with museum attribution (see the site footer)
        publicDomain: true,
        title: r.titles?.[0]?.title || r.objectType || 'Untitled',
        artist: r.artistMakerPerson?.[0]?.name?.text || 'Unknown artist',
        imageUrl: `${iiif.replace(/\/$/, '')}/full/!800,800/0/default.jpg`,
        date: r.productionDates?.[0]?.date?.text,
        medium: r.materialsAndTechniques,
        desc: clip(stripTags(r.summaryDescription || r.briefDescription || '')),
        tags: [...(r.styles || []), ...(r.categories || [])].map(t => t.text).filter(Boolean),
      }
    },
  },

  // Cleveland Museum of Art: CC0-only and has-image filters are native,
  // and the accession number doubles as the public page slug
  cma: {
    name: 'The Cleveland Museum of Art',
    label: 'Cleveland Museum of Art',
    page: id => `https://www.clevelandart.org/art/${id}`,
    // the CDN serves fixed renditions: web (~900px) covers grid and card
    detailImage: url => url,
    lightboxImage: url => url.replace('_web.jpg', '_print.jpg'),

    async search(q, kindKey, s) {
      if (s.done) return []
      // Scoped tiers, not full-text q: q also matches citations, where
      // "cat." (catalogue) and cross-references to other works ("Cat and
      // Butterfly") turned up unrelated pieces. Title first, then artist;
      // the caller's seen-set drops the small overlap.
      const TIERS = ['title', 'artists']
      s.tier ??= 0
      const skip = (s.page ?? 0) * BATCH
      s.page = (s.page ?? 0) + 1
      const p = new URLSearchParams([
        [TIERS[s.tier], q],
        ['has_image', '1'],
        ['cc0_only', '1'],
        ['limit', String(BATCH)],
        ['skip', String(skip)],
        // only the fields the grid needs: keeps each page small
        ['fields', 'accession_number,title,creators,images'],
        ...(kindKey ? [['type', KINDS[kindKey].cma]] : []),
      ])
      const j = await (await fetch(`https://openaccess-api.clevelandart.org/api/artworks/?${p}`)).json()
      const data = j.data || []
      if (data.length < BATCH || skip + data.length >= (j.info?.total ?? 0)) {
        if (s.tier < TIERS.length - 1) {
          s.tier++
          s.page = 0
        } else {
          s.done = true
        }
      }
      return data
        .filter(d => d.images?.web?.url && d.accession_number)
        .map(d => ({
          source: 'cma',
          id: d.accession_number,
          title: d.title || 'Untitled',
          // creators arrive as "Name (nationality, dates)": keep the name
          artist: (d.creators?.[0]?.description || 'Unknown artist').replace(/\s*\(.*$/, ''),
          img: d.images.web.url,
        }))
    },

    async artwork(id, init) {
      const j = await getJson(
        `https://openaccess-api.clevelandart.org/api/artworks/${encodeURIComponent(id)}`,
        init,
      )
      const d = j?.data
      if (!d?.images?.web?.url) return null
      return {
        publicDomain: d.share_license_status === 'CC0',
        title: d.title || 'Untitled',
        artist: (d.creators?.[0]?.description || 'Unknown artist').replace(/\s*\(.*$/, ''),
        imageUrl: d.images.web.url,
        date: d.creation_date,
        medium: d.technique,
        desc: clip(stripTags(d.description || '')),
        tags: [d.culture].flat().filter(Boolean),
      }
    },
  },

  // Wellcome Collection, London: scientific and medical illustration,
  // natural history, maps. The images endpoint carries a licence per
  // image; only Public Domain Mark works are requested.
  wellcome: {
    name: 'Wellcome Collection',
    label: 'Wellcome Collection',
    // id is "{imageId}_{workId}": the image id drives the API and IIIF,
    // the work id builds the public page
    page: id => {
      const [img, work] = id.split('_')
      return `https://wellcomecollection.org/works/${work}/images?id=${img}`
    },
    detailImage: url => url.replace('/!400,400/', '/!800,800/'),
    lightboxImage: url => url.replace('/!800,800/', '/!1600,1600/'),

    async search(q, kindKey, s) {
      if (s.done) return []
      // query is full-text and matches notes too, where "cat." (catalogue)
      // in a citation surfaced unrelated works. Keep only results whose
      // TITLE or a SUBJECT/GENRE label carries the term (subjects alone
      // are too narrow: "portrait" and "moonlight" live in titles, not the
      // subject taxonomy). A buffer holds survivors so scroll batches still
      // fill when a term filters heavily; the wider pageSize means one
      // request feeds several batches rather than one fetch per work.
      s.page ??= 0
      s.buf ??= []
      const terms = q
        .toLowerCase()
        .split(/\s+/)
        .filter(w => w.length > 2)
        .map(w => w.replace(/s$/, '')) // loose singular/plural
      const onTopic = r => {
        if (!terms.length) return true
        const src = r.source
        const hay = [src.title, ...(src.subjects || []), ...(src.genres || [])]
          .map(x => (typeof x === 'string' ? x : x.label) || '')
          .join(' ')
          .toLowerCase()
        return terms.some(t => hay.includes(t))
      }
      while (s.buf.length < BATCH && !s.apiDone) {
        s.page++
        const p = new URLSearchParams([
          ['query', q],
          ['locations.license', 'pdm'],
          ['pageSize', String(BATCH * 4)],
          ['page', String(s.page)],
          ['include', 'source.contributors,source.subjects,source.genres'],
          ...(kindKey ? [['source.genres.label', KINDS[kindKey].wellcome]] : []),
        ])
        const j = await (await fetch(`https://api.wellcomecollection.org/catalogue/v2/images?${p}`)).json()
        if (s.page >= (j.totalPages ?? 1)) s.apiDone = true
        s.buf.push(
          ...(j.results || []).filter(onTopic).map(r => ({
            source: 'wellcome',
            id: `${r.id}_${r.source.id}`,
            title: r.source.title || 'Untitled',
            artist: r.source.contributors?.[0]?.agent?.label || 'Unknown artist',
            img: r.thumbnail.url.replace('/info.json', '/full/!400,400/0/default.jpg'),
          })),
        )
      }
      const out = s.buf.splice(0, BATCH)
      if (!out.length && s.apiDone) s.done = true
      return out
    },

    async artwork(id, init) {
      const imgId = id.split('_')[0]
      const r = await getJson(
        `https://api.wellcomecollection.org/catalogue/v2/images/${encodeURIComponent(imgId)}?include=source.contributors,source.genres,source.subjects`,
        init,
      )
      if (!r) return null
      const base = r.thumbnail?.url?.replace('/info.json', '')
      if (!base) return null
      return {
        publicDomain: ['pdm', 'cc0'].includes(r.thumbnail.license?.id),
        title: r.source?.title || 'Untitled',
        artist: r.source?.contributors?.[0]?.agent?.label || 'Unknown artist',
        imageUrl: `${base}/full/!800,800/0/default.jpg`,
        medium: (r.source?.genres || []).map(g => g.label).join(', '),
        desc: '',
        tags: (r.source?.subjects || []).map(t => t.label).filter(Boolean),
      }
    },
  },

  // Rijksmuseum, Amsterdam. The search API is fielded (no free-text q),
  // so the query runs as tiers like the V&A: title, then creator, then
  // description; the caller's seen-set drops overlap. Each search page
  // holds 100 bare ids, so one cheap fetch feeds many batches; only
  // BATCH works are resolved per call (three small hops each, see
  // rijksResolve above), which keeps scrolling smooth without bulk
  // fetching works the visitor may never reach.
  rijks: {
    name: 'The Rijksmuseum, Amsterdam',
    label: 'Rijksmuseum',
    // serves JSON to the API and 303s browsers to the museum's own page
    page: id => `https://id.rijksmuseum.nl/${id}`,
    detailImage: url => url.replace('/full/400,/', '/full/843,/'),
    lightboxImage: url => url.replace('/843,/', '/1686,/'),

    async search(q, kindKey, s) {
      if (s.done) return []
      const TIERS = ['title', 'creator', 'description']
      s.tier ??= 0
      s.queue ??= []
      // top up the id queue from the current tier's pages
      while (s.queue.length < BATCH && s.tier < TIERS.length) {
        const url =
          s.next ??
          `https://data.rijksmuseum.nl/search/collection?${new URLSearchParams([
            [TIERS[s.tier], q],
            ['imageAvailable', 'true'],
            ...(kindKey ? [['type', KINDS[kindKey].rijks]] : []),
          ])}`
        const j = await (await fetch(url)).json()
        s.queue.push(...(j.orderedItems || []).map(i => String(i.id).split('/').pop()))
        s.next = j.next?.id ?? null
        if (!s.next) s.tier++
      }
      if (!s.queue.length) {
        s.done = true
        return []
      }
      const ids = s.queue.splice(0, BATCH)
      const works = await Promise.all(
        ids.map(id =>
          rijksResolve(id)
            .then(w => w && { source: 'rijks', id, title: w.title, artist: w.artist, img: w.img })
            .catch(() => null),
        ),
      )
      return works.filter(Boolean)
    },

    async artwork(id, init) {
      const w = await rijksResolve(id, init)
      if (!w) return null
      const { img, ...record } = w
      return record
    },
  },
}

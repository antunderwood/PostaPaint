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
     the browser omits it.
   - detailImage / lightboxImage: upscale a grid / card image URL.
     The string replacements must match the URL patterns emitted by
     search() and artwork() above; all three live here on purpose, so
     a size change cannot silently break the upscaling. */

export const BATCH = 12

const stripTags = s => s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
const clip = (s, n = 600) => (s.length > n ? s.slice(0, n).replace(/\s+\S*$/, '') + '…' : s)

// Work-type filter, one column per museum. SMK and V&A filter
// server-side; the Met and AIC APIs cannot combine type filters with
// our scoped queries, so those two filter client-side on fields the
// search fetches anyway.
const KINDS = {
  painting: { met: /painting/i, aic: ['Painting'], smk: 'maleri', vam: 'Painting' },
  print: { met: /print|drawing/i, aic: ['Print', 'Drawing and Watercolor'], smk: 'grafik', vam: 'Print' },
  photo: { met: /photograph/i, aic: ['Photograph'], smk: 'fotografi', vam: 'Photograph' },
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
      const res = await fetch(
        `https://api.artic.edu/api/v1/artworks/${id}?fields=title,artist_display,image_id,is_public_domain,date_display,medium_display,subject_titles,short_description,description`,
        init,
      )
      if (!res.ok) return null
      const d = (await res.json()).data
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
        // The Met returns the full id list up front; we page through it.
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
            fetch(`${base}/search?${flag}&q=${enc}`)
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
      const res = await fetch(
        `https://collectionapi.metmuseum.org/public/collection/v1/objects/${id}`,
        init,
      )
      if (!res.ok) return null
      const o = await res.json()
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
      // no lang param: it silently empties results
      const p = new URLSearchParams([
        ['keys', q],
        ['filters', filters],
        ['offset', String(offset)],
        ['rows', String(BATCH)],
      ])
      const j = await (await fetch(`https://api.smk.dk/api/v1/art/search?${p}`)).json()
      const items = j.items || []
      if (items.length < BATCH || offset + items.length >= (j.found || 0)) s.done = true
      return items
        .filter(i => i.image_thumbnail)
        .map(i => ({
          source: 'smk',
          id: i.object_number,
          title: (i.titles && i.titles[0] && i.titles[0].title) || 'Untitled',
          artist: (i.artist && i.artist[0]) || 'Unknown artist',
          img: i.image_thumbnail,
        }))
    },

    async artwork(id, init) {
      const res = await fetch(`https://api.smk.dk/api/v1/art?object_number=${encodeURIComponent(id)}`, init)
      if (!res.ok) return null
      const i = (await res.json()).items?.[0]
      if (!i?.image_thumbnail) return null
      return {
        publicDomain: !!i.public_domain,
        title: i.titles?.[0]?.title || 'Untitled',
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
      const res = await fetch(`https://api.vam.ac.uk/v2/museumobject/${encodeURIComponent(id)}`, init)
      if (!res.ok) return null
      const j = await res.json()
      const r = j.record
      const iiif = j.meta?.images?._iiif_image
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
}

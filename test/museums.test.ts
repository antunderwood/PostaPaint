// "No such work" must stay distinguishable from "the museum would not
// answer": a blocked API was once reported as artwork not in the public domain.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MUSEUMS } from '../public/museums.js'

const answering = async (status: number, body: unknown, run: () => Promise<void>) => {
  const real = globalThis.fetch
  globalThis.fetch = async () => new Response(JSON.stringify(body), { status })
  try {
    await run()
  } finally {
    globalThis.fetch = real
  }
}

for (const source of Object.keys(MUSEUMS)) {
  test(`${source}: a missing work is null, a refusal or outage throws its status`, async () => {
    await answering(404, {}, async () => assert.equal(await MUSEUMS[source].artwork('1'), null))
    for (const status of [403, 410, 429, 503])
      await answering(status, {}, () => assert.rejects(MUSEUMS[source].artwork('1'), { status }))
  })
}

test('a good record still parses', async () => {
  const data = { title: 'Nighthawks', artist_display: 'Edward Hopper\nAmerican', image_id: 'abc', is_public_domain: false }
  await answering(200, { data }, async () => {
    const r = await MUSEUMS.aic.artwork('111628')
    assert.deepEqual([r?.title, r?.artist, r?.publicDomain], ['Nighthawks', 'Edward Hopper', false])
  })
})

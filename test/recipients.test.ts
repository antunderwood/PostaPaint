// Multi-recipient sends and sets: list validation and {name} filling.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MAX_BATCH, normaliseRecipients, normaliseSetName, personalise } from '../src/recipients.ts'

test('recipients are trimmed, lowercased and de-duplicated by email', () => {
  assert.deepEqual(
    normaliseRecipients([
      { name: ' Ann ', email: ' Ann@Example.com ' },
      { name: 'Bo', email: 'bo@example.com' },
      { name: 'Annie', email: 'ann@example.com' },
    ]),
    [
      { name: 'Ann', email: 'ann@example.com' },
      { name: 'Bo', email: 'bo@example.com' },
    ],
  )
})

test('an empty or missing list is refused', () => {
  assert.ok('error' in (normaliseRecipients([]) as object))
  assert.ok('error' in (normaliseRecipients(undefined) as object))
})

test('one bad entry refuses the whole list', () => {
  assert.ok('error' in (normaliseRecipients([{ name: 'Ann', email: 'ann@example.com' }, { name: 'Bo', email: 'nope' }]) as object))
  assert.ok('error' in (normaliseRecipients([{ name: '', email: 'ann@example.com' }]) as object))
})

test('a batch larger than the cap is refused', () => {
  const many = Array.from({ length: MAX_BATCH + 1 }, (_, i) => ({ name: `P${i}`, email: `p${i}@example.com` }))
  assert.ok('error' in (normaliseRecipients(many) as object))
  assert.equal((normaliseRecipients(many.slice(0, MAX_BATCH)) as unknown[]).length, MAX_BATCH)
})

test('{name} becomes each recipient name, every occurrence', () => {
  assert.equal(personalise('Dear {name},\n\nLove to {name}!', 'Bo'), 'Dear Bo,\n\nLove to Bo!')
  assert.equal(personalise('No placeholder', 'Bo'), 'No placeholder')
})

test('set names are trimmed and bounded', () => {
  assert.equal(normaliseSetName('  Family '), 'Family')
  assert.ok(typeof normaliseSetName('') !== 'string')
  assert.ok(typeof normaliseSetName('x'.repeat(41)) !== 'string')
})

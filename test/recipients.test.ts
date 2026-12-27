// Multi-recipient sends and sets: list validation and {name} filling.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MAX_BATCH, linkRecipient, normaliseRecipients, normaliseSetName, personalise, reopenMessage } from '../src/recipients.ts'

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

test('reopening a sent note turns its greeting back into {name}', () => {
  const open = (m: string, n = 'Ann') => reopenMessage(m, n)
  assert.deepEqual(open('Dear Ann,\n\nHello'), { message: 'Dear {name},\n\nHello', mentions: false })
  assert.equal(open('Happy birthday Ann!').message, 'Happy birthday {name}!')
  assert.equal(open('Dear J. (Jo) Smith,', 'J. (Jo) Smith').message, 'Dear {name},')
  // part of a longer name is not the name
  assert.deepEqual(open('Dear Anna,'), { message: 'Dear Anna,', mentions: false })
})

test('a name beyond the greeting is reported, not rewritten', () => {
  assert.deepEqual(reopenMessage('Dear Ann,\n\nLove to Ann!', 'Ann'), {
    message: 'Dear {name},\n\nLove to Ann!',
    mentions: true,
  })
})

test('reopening never pushes a note past the limit, and needs a name', () => {
  const full = 'Dear Bo,\n'.padEnd(1000, 'x')
  assert.equal(reopenMessage(full, 'Bo').message, full)
  assert.deepEqual(reopenMessage('Dear Ann,', ''), { message: 'Dear Ann,', mentions: false })
})

test('set names are trimmed and bounded', () => {
  assert.equal(normaliseSetName('  Family '), 'Family')
  assert.ok(typeof normaliseSetName('') !== 'string')
  assert.ok(typeof normaliseSetName('x'.repeat(41)) !== 'string')
})

test('a card shared by link needs no name, unless the note uses {name}', () => {
  assert.deepEqual(linkRecipient(undefined, 'Hello'), { name: '', email: '' })
  assert.deepEqual(linkRecipient(' Ann ', 'Dear {name},'), { name: 'Ann', email: '' })
  assert.ok('error' in linkRecipient('  ', 'Dear {name},'))
  assert.ok('error' in linkRecipient('x'.repeat(101), 'Hello'))
})

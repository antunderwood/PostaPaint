// Pure helpers for multi-recipient sends and recipient sets. No D1, no
// fetch: everything here is unit-tested in test/recipients.test.ts.

// One send can go to at most this many people. It equals the per-user
// daily cap, so a batch can never be larger than a day's allowance.
export const MAX_BATCH = 10
export const MAX_SETS = 20
export const MAX_MESSAGE = 1000

export type Recipient = { name: string; email: string }

export const isEmail = (s: string) => s.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)

// Trims, lowercases emails, drops exact duplicates (by email, first name
// wins) and validates. Returns the clean list or a user-facing error.
export function normaliseRecipients(raw: unknown): Recipient[] | { error: string } {
  if (!Array.isArray(raw) || raw.length === 0) return { error: 'Add at least one recipient.' }
  const seen = new Set<string>()
  const out: Recipient[] = []
  for (const r of raw) {
    const name = String((r as Recipient)?.name ?? '').trim()
    const email = String((r as Recipient)?.email ?? '').trim().toLowerCase()
    if (!name || name.length > 100)
      return { error: "Every recipient needs a name (100 characters max)." }
    if (!isEmail(email)) return { error: `"${email || name}" is not a valid email address.` }
    if (seen.has(email)) continue
    seen.add(email)
    out.push({ name, email })
  }
  if (out.length > MAX_BATCH) return { error: `A card can go to at most ${MAX_BATCH} people at once.` }
  return out
}

// {name} in the message becomes each recipient's own name, so one note
// can open "Dear Ann," on Ann's card and "Dear Bo," on Bo's.
export const personalise = (message: string, name: string) => message.replaceAll('{name}', name)

// The reverse, for sending an old card to someone new: cards are stored
// with the name filled in, so "Dear Ann," goes back to "Dear {name},".
// Only a greeting in the first line is touched; a name further down may be
// about that person rather than to them, so it is reported, not rewritten.
export function reopenMessage(message: string, name: string): { message: string; mentions: boolean } {
  if (!name) return { message, mentions: false }
  const word = `(?<![\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`
  const [first, ...rest] = message.split('\n')
  const opened = [first.replace(new RegExp(`${word}(?=\\s*([,!:.]|$))`, 'u'), '{name}'), ...rest].join('\n')
  const out = opened.length > MAX_MESSAGE ? message : opened
  return { message: out, mentions: new RegExp(word, 'u').test(out) }
}

// A card shared by link has no address, and naming who it is for is
// optional, unless the note leans on {name}: with nobody to fill it in,
// the reader would see the bare placeholder.
export function linkRecipient(rawName: unknown, message: string): Recipient | { error: string } {
  const name = String(rawName ?? '').trim()
  if (name.length > 100) return { error: 'Their name can be 100 characters at most.' }
  if (!name && message.includes('{name}'))
    return { error: 'Your message uses {name}. Add their name, or take {name} out.' }
  return { name, email: '' }
}

export function normaliseSetName(raw: unknown): string | { error: string } {
  const name = String(raw ?? '').trim()
  if (!name || name.length > 40) return { error: 'Give the set a name (40 characters max).' }
  return name
}

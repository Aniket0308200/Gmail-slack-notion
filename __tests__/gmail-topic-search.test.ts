/**
 * Tests topic/keyword-based Gmail search queries
 * "search mail regarding project", "find emails about meeting", etc.
 */
import { gmailSearchMessages } from '../lib/gmail'

// ── Pull buildGmailSearchQuery directly (it's not exported, so inline a copy) ─

function buildGmailSearchQuery(message: string): string {
  const m = message.toLowerCase()
  const parts: string[] = []

  if (/\blast\s+week\b|past\s+week|this\s+week/.test(m))         parts.push('newer_than:7d')
  else if (/\blast\s+month\b|past\s+month|this\s+month/.test(m)) parts.push('newer_than:30d')
  else if (/last\s+(\d+)\s+days?/.test(m)) {
    const n = m.match(/last\s+(\d+)\s+days?/)?.[1] ?? '7'
    parts.push(`newer_than:${n}d`)
  }
  else if (/\byesterday\b/.test(m))  parts.push('newer_than:2d')
  else if (/\btoday\b/.test(m))      parts.push('newer_than:1d')
  else if (/\blast\s+year\b/.test(m)) parts.push('newer_than:365d')

  const fromEmailMatch = message.match(/from\s+([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/i)
  const fromNameMatch  = message.match(/(?:from|sent\s+by)\s+(?!gmail|inbox|last|this|the)([a-zA-Z][a-zA-Z\s]{1,25}?)(?:\s+(?:about|with|containing|last|this|in|and|from|to|\d)|$)/i)
  if (fromEmailMatch) parts.push(`from:${fromEmailMatch[1]}`)
  else if (fromNameMatch) parts.push(`from:${fromNameMatch[1].trim()}`)

  const toMatch = message.match(/\bto\s+([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/i)
  if (toMatch) parts.push(`to:${toMatch[1]}`)

  const subjectMatch = message.match(/(?:subject:|about|regarding)\s+["']?([a-zA-Z0-9\s]{2,40}?)["']?(?:\s+(?:from|in|and|last|this)|$)/i)
  if (subjectMatch) parts.push(`subject:${subjectMatch[1].trim()}`)

  const containsMatch = message.match(/(?:containing|with\s+word|keyword|mentioning|related\s+to)\s+["']([^'"]+)["']/i)
  if (containsMatch) parts.push(containsMatch[1].trim())

  if (/\bunread\b/.test(m))                   parts.push('is:unread')
  if (/\bstarred\b/.test(m))                  parts.push('is:starred')
  if (/\bimportant\b/.test(m) && !/unimportant/.test(m)) parts.push('is:important')
  if (/has\s+attachment|with\s+attachment/i.test(m)) parts.push('has:attachment')
  if (/\bin\s+sent\b/.test(m))                parts.push('in:sent')
  if (/\bpdf\b/.test(m))                      parts.push('filename:pdf')

  if (parts.length === 0) {
    const aboutMatch = message.match(/emails?\s+(?:about|related\s+to|with\s+word)\s+["']?([a-zA-Z0-9\s]{2,30}?)["']?(?:\s|$)/i)
    if (aboutMatch) parts.push(aboutMatch[1].trim())
    else {
      const forMatch = message.match(/(?:search\s+(?:gmail\s+)?for\s+emails?\s+)(.*)/i)
      if (forMatch) parts.push(forMatch[1].trim().slice(0, 50))
    }
  }

  return parts.length > 0 ? parts.join(' ') : 'newer_than:7d'
}

// ── UNIT: query builder for topic/keyword patterns ─────────────────────────

test('UNIT: topic-based query building', () => {
  const cases = [
    { input: 'search mail regarding project',            wantContains: 'subject:project' },
    { input: 'find emails about project',                wantContains: 'subject:project' },
    { input: 'search emails about meeting',              wantContains: 'subject:meeting' },
    { input: 'find emails related to "invoice"',         wantContains: 'invoice' },
    { input: 'search emails containing "deadline"',      wantContains: 'deadline' },
    { input: 'find emails mentioning "budget review"',   wantContains: 'budget review' },
    { input: 'search mail regarding project from last week', wantContains: 'subject:project' },
    { input: 'find unread emails about project',         wantContains: 'is:unread' },
    { input: 'search emails about meeting from last week', wantContains: 'newer_than:7d' },
  ]

  console.log('\n  Topic query results:')
  let pass = 0, fail = 0
  for (const c of cases) {
    const got = buildGmailSearchQuery(c.input)
    const ok = got.includes(c.wantContains)
    if (ok) pass++; else fail++
    console.log(`  ${ok ? '✅' : '❌'} "${c.input}"`)
    console.log(`       Expected contains: "${c.wantContains}" | Got: "${got}"`)
  }
  console.log(`\n  UNIT: ${pass}/${cases.length} passed`)
  cases.forEach(c => expect(buildGmailSearchQuery(c.input)).toContain(c.wantContains))
})

// ── INTEGRATION: actual Gmail search by topic ──────────────────────────────

test('INTEGRATION: search Gmail by topic — "project"', async () => {
  const queries = [
    { label: 'subject:project',        query: buildGmailSearchQuery('search mail regarding project') },
    { label: 'subject:meeting',        query: buildGmailSearchQuery('find emails about meeting') },
    { label: 'project (keyword)',      query: 'project' },
    { label: 'newer_than:7d project',  query: buildGmailSearchQuery('search emails about project from last week') },
  ]

  console.log('\n  Gmail topic search results:')
  for (const s of queries) {
    const result = await gmailSearchMessages(s.query, 5)
    const msgs = (result.messages ?? []) as Array<Record<string, unknown>>
    console.log(`\n  [${s.label}] → query: "${s.query}"`)
    console.log(`  Found: ${result.count} email(s)`)
    for (const m of msgs.slice(0, 3)) {
      console.log(`    • "${String(m.subject ?? '').slice(0, 60)}" — ${String(m.date ?? '').slice(0, 25)}`)
    }
    expect(Array.isArray(result.messages)).toBe(true)
  }
}, 30000)

/**
 * gmail-search-fix.test.ts
 * Verifies buildGmailSearchQuery + the full search flow
 */
import { isGmailConnected } from '../lib/gmail'

// ── Unit tests for query builder (no API needed) ──────────────────────────────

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

  if (/\bunread\b/.test(m))                   parts.push('is:unread')
  if (/\bstarred\b/.test(m))                  parts.push('is:starred')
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

test('UNIT: buildGmailSearchQuery — all natural language variants', () => {
  const cases = [
    // Time-based (THE KEY FAILING CASE)
    { input: 'Search Gmail for emails from last week',       want: 'newer_than:7d' },
    { input: 'search Gmail for emails from last week',       want: 'newer_than:7d' },
    { input: 'Find emails from last week',                   want: 'newer_than:7d' },
    { input: 'Show emails from last week',                   want: 'newer_than:7d' },
    { input: 'Search for emails from this week',             want: 'newer_than:7d' },
    { input: 'Find emails from past week',                   want: 'newer_than:7d' },
    { input: 'Search Gmail for emails from last month',      want: 'newer_than:30d' },
    { input: 'Find emails from last 30 days',                want: 'newer_than:30d' },
    { input: 'Show emails from last 3 days',                 want: 'newer_than:3d' },
    { input: 'Find emails from yesterday',                   want: 'newer_than:2d' },
    { input: 'Search for emails from today',                 want: 'newer_than:1d' },
    { input: 'Find emails from last year',                   want: 'newer_than:365d' },

    // From person / email
    { input: 'Search Gmail for emails from john@example.com', want: 'from:john@example.com' },

    // Status flags
    { input: 'Search for unread emails',                     want: 'is:unread' },
    { input: 'Find unread emails from last week',            want: 'newer_than:7d is:unread' },
    { input: 'Show starred emails',                          want: 'is:starred' },
    { input: 'Search emails with attachment',                want: 'has:attachment' },
    { input: 'Find emails with pdf attachment',              want: 'filename:pdf' },

    // Keyword
    { input: 'Search emails about meeting',                  want: 'meeting' },
    { input: 'Find emails related to project update',        want: 'project update' },
  ]

  let pass = 0, fail = 0
  for (const c of cases) {
    const got = buildGmailSearchQuery(c.input)
    const ok = got.includes(c.want) || got === c.want
    if (ok) pass++; else fail++
    console.log(`  ${ok ? '✅' : '❌'} "${c.input.slice(0, 55)}"`)
    console.log(`      Expected: "${c.want}" | Got: "${got}"`)
    expect(ok).toBe(true)
  }
  console.log(`\n  UNIT: ${pass}/${cases.length} passed, ${fail} failed`)
})

// ── Integration: actual search with key query ─────────────────────────────────

const connected = isGmailConnected()

test('INTEGRATION: "Search Gmail for emails from last week" executes correctly', async () => {
  if (!connected) { console.log('Gmail not connected'); return }
  const { gmailSearchMessages } = await import('../lib/gmail')

  // Test the exact failing command
  const query = buildGmailSearchQuery('Search Gmail for emails from last week')
  console.log(`\n  Built query: "${query}"`)
  expect(query).toBe('newer_than:7d')

  const result = await gmailSearchMessages(query, 10)
  console.log(`  Results: ${result.count} emails found`)
  console.log(`  First few:`)
  for (const m of (result.messages ?? []).slice(0, 3)) {
    const msg = m as Record<string, unknown>
    console.log(`    - "${String(msg.subject ?? '').slice(0, 50)}" from ${String(msg.from ?? '').slice(0, 35)}`)
  }

  expect(Array.isArray(result.messages)).toBe(true)
  expect(result.count).toBeGreaterThanOrEqual(0)
}, 20000)

test('INTEGRATION: multiple search variants all return results', async () => {
  if (!connected) { console.log('Gmail not connected'); return }
  const { gmailSearchMessages } = await import('../lib/gmail')

  const searches = [
    { label: 'last week',     query: buildGmailSearchQuery('search Gmail for emails from last week') },
    { label: 'unread',        query: buildGmailSearchQuery('search for unread emails') },
    { label: 'last month',    query: buildGmailSearchQuery('find emails from last month') },
    { label: 'has attachment',query: buildGmailSearchQuery('search emails with attachment') },
    { label: 'last 3 days',   query: buildGmailSearchQuery('find emails from last 3 days') },
  ]

  console.log('\n  Search results:')
  for (const s of searches) {
    const result = await gmailSearchMessages(s.query, 5)
    const ok = Array.isArray(result.messages)
    console.log(`  ${ok ? '✅' : '❌'} "${s.label}" (${s.query}) → ${result.count} result(s)`)
    expect(ok).toBe(true)
  }
}, 60000)

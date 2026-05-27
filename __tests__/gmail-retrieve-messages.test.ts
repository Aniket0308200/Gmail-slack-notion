/**
 * Tests for all message retrieval patterns:
 * today, yesterday, last N days, last N hours, last N messages
 */
import { gmailSearchMessages } from '../lib/gmail'

// ── Inline copies of the helpers (not exported) ───────────────────────────────

function extractResultCount(message: string): number | null {
  const m = message.toLowerCase()
  const countMsg = m.match(/(?:last|show|get|fetch|retrieve)\s+(\d+)\s+(?:messages?|emails?|mails?)/i)
  if (countMsg) return Math.min(parseInt(countMsg[1]), 50)
  const countEnd = m.match(/\blast\s+(\d+)\s*$/)
  if (countEnd) return Math.min(parseInt(countEnd[1]), 50)
  return null
}

function buildGmailSearchQuery(message: string): string {
  const m = message.toLowerCase()
  const parts: string[] = []

  if (/\blast\s+week\b|past\s+week|this\s+week/.test(m))         parts.push('newer_than:7d')
  else if (/\blast\s+month\b|past\s+month|this\s+month/.test(m)) parts.push('newer_than:30d')
  else if (/last\s+(\d+)\s+hours?|past\s+(\d+)\s+hours?/.test(m)) {
    const n = m.match(/(?:last|past)\s+(\d+)\s+hours?/)?.[1] ?? '1'
    parts.push(`newer_than:${n}h`)
  }
  else if (/\blast\s+hour\b|past\s+hour\b/.test(m)) parts.push('newer_than:1h')
  else if (/last\s+(\d+)\s+days?/.test(m)) {
    const n = m.match(/last\s+(\d+)\s+days?/)?.[1] ?? '7'
    parts.push(`newer_than:${n}d`)
  }
  else if (/\byesterday'?s?\b/.test(m)) parts.push('newer_than:2d older_than:1d')
  else if (/\btoday'?s?\b/.test(m))     parts.push('newer_than:1d')
  else if (/\blast\s+year\b/.test(m))   parts.push('newer_than:365d')
  else if (/\blast\s+(\d+)\s+weeks?/.test(m)) {
    const n = parseInt(m.match(/last\s+(\d+)\s+weeks?/)?.[1] ?? '1')
    parts.push(`newer_than:${n * 7}d`)
  }

  const subjectMatch = message.match(/(?:subject:|about|regarding)\s+["']?([a-zA-Z0-9\s]{2,40}?)["']?(?:\s+(?:from|in|and|last|this)|$)/i)
  if (subjectMatch) parts.push(`subject:${subjectMatch[1].trim()}`)

  if (/\bunread\b/.test(m)) parts.push('is:unread')
  if (/\bstarred\b/.test(m)) parts.push('is:starred')
  if (/\bin\s+sent\b/.test(m)) parts.push('in:sent')

  if (parts.length === 0) parts.push('newer_than:7d')
  return parts.join(' ')
}

// ── UNIT: query + count extraction ───────────────────────────────────────────

test('UNIT: time-based and count-based query extraction', () => {
  const cases = [
    // Time-based queries
    { input: "show today's messages",           wantQuery: 'newer_than:1d',          wantCount: null },
    { input: "get today's emails",              wantQuery: 'newer_than:1d',          wantCount: null },
    { input: "show yesterday's messages",       wantQuery: 'newer_than:2d older_than:1d', wantCount: null },
    { input: "find yesterday emails",           wantQuery: 'newer_than:2d older_than:1d', wantCount: null },
    { input: 'show last 5 days messages',       wantQuery: 'newer_than:5d',          wantCount: null },
    { input: 'find emails from last 3 days',    wantQuery: 'newer_than:3d',          wantCount: null },
    { input: 'show last 5 hours messages',      wantQuery: 'newer_than:5h',          wantCount: null },
    { input: 'emails from last 2 hours',        wantQuery: 'newer_than:2h',          wantCount: null },
    { input: 'find emails from last hour',      wantQuery: 'newer_than:1h',          wantCount: null },
    { input: 'find emails from last week',      wantQuery: 'newer_than:7d',          wantCount: null },
    { input: 'emails from last month',          wantQuery: 'newer_than:30d',         wantCount: null },
    // Count-based
    { input: 'show last 5 messages',            wantQuery: 'newer_than:7d',          wantCount: 5  },
    { input: 'get last 10 emails',              wantQuery: 'newer_than:7d',          wantCount: 10 },
    { input: 'show last 20 messages',           wantQuery: 'newer_than:7d',          wantCount: 20 },
    { input: 'fetch last 3 mails',              wantQuery: 'newer_than:7d',          wantCount: 3  },
    // Combined
    { input: 'show last 5 messages from today', wantQuery: 'newer_than:1d',          wantCount: 5  },
  ]

  console.log('\n  Query + count extraction:')
  let pass = 0, fail = 0
  for (const c of cases) {
    const gotQuery = buildGmailSearchQuery(c.input)
    const gotCount = extractResultCount(c.input)
    const qOk = gotQuery === c.wantQuery
    const cOk = gotCount === c.wantCount
    const ok = qOk && cOk
    if (ok) pass++; else fail++
    console.log(`  ${ok ? '✅' : '❌'} "${c.input}"`)
    if (!qOk) console.log(`      Query  expected: "${c.wantQuery}" | got: "${gotQuery}"`)
    if (!cOk) console.log(`      Count  expected: ${c.wantCount} | got: ${gotCount}`)
  }
  console.log(`\n  UNIT: ${pass}/${cases.length} passed`)

  for (const c of cases) {
    expect(buildGmailSearchQuery(c.input)).toBe(c.wantQuery)
    expect(extractResultCount(c.input)).toBe(c.wantCount)
  }
})

// ── INTEGRATION: live Gmail retrieval ────────────────────────────────────────

test('INTEGRATION: retrieve messages by time range and count', async () => {
  const searches = [
    { label: "today's messages",     query: buildGmailSearchQuery("show today's messages"),     count: 10 },
    { label: "yesterday's messages", query: buildGmailSearchQuery("show yesterday's messages"), count: 10 },
    { label: 'last 5 days',          query: buildGmailSearchQuery('last 5 days messages'),      count: 10 },
    { label: 'last 5 hours',         query: buildGmailSearchQuery('last 5 hours messages'),     count: 10 },
    { label: 'last 5 messages',      query: buildGmailSearchQuery('show last 5 messages'),      count: 5  },
    { label: 'last 10 messages',     query: buildGmailSearchQuery('get last 10 emails'),        count: 10 },
    { label: 'last week',            query: buildGmailSearchQuery('emails from last week'),     count: 15 },
  ]

  console.log('\n  Gmail retrieval results:')
  for (const s of searches) {
    const result = await gmailSearchMessages(s.query, s.count)
    const msgs = (result.messages ?? []) as Array<Record<string, unknown>>
    console.log(`\n  [${s.label}]  query="${s.query}"  count=${s.count}`)
    console.log(`  ↳ Found: ${result.count} email(s)`)
    for (const m of msgs.slice(0, 3)) {
      const subject = String(m.subject ?? '(no subject)').slice(0, 50)
      const date    = String(m.date ?? '').slice(0, 22)
      console.log(`      • "${subject}"  ${date}`)
    }
    expect(Array.isArray(result.messages)).toBe(true)
  }
}, 60000)

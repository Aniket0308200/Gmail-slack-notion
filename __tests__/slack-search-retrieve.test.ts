/**
 * Slack search and retrieval:
 * keyword, today, yesterday, last N days, last N hours, last N messages, specific date
 */
import { slackSearchMessages } from '../lib/slack'

// ── Inline helpers (not exported from groq-tools) ─────────────────────────────

function isoDate(d: Date) { return d.toISOString().split('T')[0] }

function extractSlackResultCount(message: string): number | null {
  const m = message.toLowerCase()
  const countMsg = m.match(/(?:(?:show|get|fetch|retrieve)\s+)?last\s+(\d+)\s+(?:slack\s+|gmail\s+|email\s+)?(?:messages?|posts?|chats?|mails?)/i)
    ?? m.match(/(?:show|get|fetch|retrieve)\s+(\d+)\s+(?:slack\s+|gmail\s+|email\s+)?(?:messages?|posts?|chats?|mails?)/i)
  if (countMsg) return Math.min(parseInt(countMsg[1]), 50)
  const countEnd = m.match(/\blast\s+(\d+)\s*$/)
  if (countEnd) return Math.min(parseInt(countEnd[1]), 50)
  return null
}

function buildSlackSearchQuery(message: string): { query: string; count: number } {
  const m   = message.toLowerCase()
  const now = new Date()
  const parts: string[] = []

  if (/\btoday'?s?\b/.test(m)) {
    parts.push(`after:${isoDate(now)}`)
  } else if (/\byesterday'?s?\b/.test(m)) {
    parts.push(`on:${isoDate(new Date(now.getTime() - 86400000))}`)
  } else if (/last\s+(\d+)\s+hours?|past\s+(\d+)\s+hours?/.test(m)) {
    const n = parseInt(m.match(/(?:last|past)\s+(\d+)\s+hours?/)?.[1] ?? '1')
    parts.push(`after:${isoDate(new Date(now.getTime() - n * 3600000))}`)
  } else if (/\blast\s+hour\b|past\s+hour\b/.test(m)) {
    parts.push(`after:${isoDate(now)}`)
  } else if (/last\s+(\d+)\s+days?/.test(m)) {
    const n = parseInt(m.match(/last\s+(\d+)\s+days?/)?.[1] ?? '7')
    parts.push(`after:${isoDate(new Date(now.getTime() - n * 86400000))}`)
  } else if (/\blast\s+week\b|past\s+week/.test(m)) {
    parts.push(`after:${isoDate(new Date(now.getTime() - 7 * 86400000))}`)
  } else if (/\blast\s+month\b/.test(m)) {
    parts.push(`after:${isoDate(new Date(now.getTime() - 30 * 86400000))}`)
  }

  // Specific date
  const isoDateMatch = message.match(/\bon\s+(\d{4}-\d{2}-\d{2})\b/i)
  const namedDateMatch = message.match(/\bon\s+(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w*\s*(\d{4})?/i)
  if (isoDateMatch) {
    parts.push(`on:${isoDateMatch[1]}`)
  } else if (namedDateMatch) {
    const monthMap: Record<string, string> = { jan:'01',feb:'02',mar:'03',apr:'04',may:'05',jun:'06',jul:'07',aug:'08',sep:'09',oct:'10',nov:'11',dec:'12' }
    const day   = namedDateMatch[1].padStart(2, '0')
    const month = monthMap[namedDateMatch[2].toLowerCase().slice(0,3)] ?? '01'
    const year  = namedDateMatch[3] ?? String(now.getFullYear())
    parts.push(`on:${year}-${month}-${day}`)
  }

  // Channel
  const chMatch = message.match(/#([a-zA-Z0-9_-]+)/)
  if (chMatch) parts.push(`in:#${chMatch[1]}`)

  // Keyword
  const kwMatch = message.match(/(?:about|regarding|keyword|containing)\s+["']?([a-zA-Z0-9\s]{2,40}?)["']?(?:\s+(?:from|in|last|on)|$)/i)
    ?? message.match(/search\s+(?:slack\s+)?(?:for\s+)?(?:messages?\s+)?["']?([a-zA-Z0-9\s]{3,40}?)["']?(?:\s|$)/i)
  if (kwMatch && !/last\s+\d+|today|yesterday/.test(kwMatch[1])) parts.push(kwMatch[1].trim())

  const count = extractSlackResultCount(message) ?? 15
  const query = parts.length > 0 ? parts.join(' ') : `after:${isoDate(new Date(now.getTime() - 7 * 86400000))}`
  return { query, count }
}

// ── UNIT: query builder ────────────────────────────────────────────────────────

test('UNIT: Slack query builder — all patterns', () => {
  const now = new Date()
  const today     = isoDate(now)
  const yesterday = isoDate(new Date(now.getTime() - 86400000))
  const last5d    = isoDate(new Date(now.getTime() - 5 * 86400000))
  const last7d    = isoDate(new Date(now.getTime() - 7 * 86400000))

  const cases = [
    // Keyword
    { input: 'search slack for project',           wantQ: 'project',                    wantC: 15 },
    { input: 'find slack messages about project',  wantQ: 'project',                    wantC: 15 },
    { input: 'slack messages about meeting',       wantQ: 'meeting',                    wantC: 15 },
    { input: 'slack messages regarding deadline',  wantQ: 'deadline',                   wantC: 15 },
    // Time-based
    { input: "show today's slack messages",        wantQ: `after:${today}`,             wantC: 15 },
    { input: "get yesterday's messages",           wantQ: `on:${yesterday}`,            wantC: 15 },
    { input: 'show last 5 days messages in slack', wantQ: `after:${last5d}`,            wantC: 15 },
    { input: 'find slack messages from last week', wantQ: `after:${last7d}`,            wantC: 15 },
    // Count-based
    { input: 'get last 5 slack messages',          wantQ: `after:${last7d}`,            wantC: 5  },
    { input: 'show last 10 messages',              wantQ: `after:${last7d}`,            wantC: 10 },
    { input: 'fetch last 3 posts',                 wantQ: `after:${last7d}`,            wantC: 3  },
    // Specific date
    { input: 'messages on 2026-05-18',             wantQ: 'on:2026-05-18',              wantC: 15 },
    { input: 'messages on 18 may 2026',            wantQ: 'on:2026-05-18',              wantC: 15 },
    // Channel
    { input: 'messages in #general from last week',wantQ: `after:${last7d} in:#general`, wantC: 15 },
  ]

  console.log('\n  Slack query builder:')
  let pass = 0, fail = 0
  for (const c of cases) {
    const { query, count } = buildSlackSearchQuery(c.input)
    const qOk = query.includes(c.wantQ) || query === c.wantQ
    const cOk = count === c.wantC
    const ok = qOk && cOk
    if (ok) pass++; else fail++
    console.log(`  ${ok ? '✅' : '❌'} "${c.input}"`)
    if (!qOk) console.log(`      query  want: "${c.wantQ}" | got: "${query}"`)
    if (!cOk) console.log(`      count  want: ${c.wantC} | got: ${count}`)
  }
  console.log(`\n  UNIT: ${pass}/${cases.length} passed`)

  for (const c of cases) {
    const { query, count } = buildSlackSearchQuery(c.input)
    expect(query.includes(c.wantQ) || query === c.wantQ).toBe(true)
    expect(count).toBe(c.wantC)
  }
})

// ── INTEGRATION: live Slack search ────────────────────────────────────────────

test('INTEGRATION: Slack search by keyword + time + count', async () => {
  const now = new Date()
  const searches = [
    { label: 'keyword: project',      ...buildSlackSearchQuery('search slack for project') },
    { label: "today's messages",      ...buildSlackSearchQuery("show today's slack messages") },
    { label: "yesterday's messages",  ...buildSlackSearchQuery("show yesterday's messages in slack") },
    { label: 'last 5 days',           ...buildSlackSearchQuery('slack messages from last 5 days') },
    { label: 'last week',             ...buildSlackSearchQuery('find slack messages from last week') },
    { label: 'last 5 messages',       ...buildSlackSearchQuery('get last 5 slack messages') },
    { label: 'last 10 messages',      ...buildSlackSearchQuery('show last 10 messages in slack') },
    { label: 'specific date 18 May',  ...buildSlackSearchQuery('messages on 18 may 2026') },
  ]

  console.log('\n  Slack search results:')
  for (const s of searches) {
    const result = await slackSearchMessages(s.query, s.count)
    const msgs = result.results ?? []
    console.log(`\n  [${s.label}]  query="${s.query}"  count=${s.count}`)
    console.log(`  ↳ Found: ${result.count} message(s)`)
    for (const m of msgs.slice(0, 3)) {
      const ch   = m.channel_name || '?'
      const user = m.username || '?'
      const text = (m.text || '').replace(/<[^>]+>/g, '').slice(0, 60)
      const ts   = m.ts ? new Date(parseFloat(m.ts) * 1000).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' }) : '?'
      console.log(`      • [#${ch}] ${user}: "${text}" (${ts})`)
      if (m.permalink) console.log(`        🔗 ${m.permalink}`)
    }
    expect(Array.isArray(msgs)).toBe(true)
  }
}, 60000)

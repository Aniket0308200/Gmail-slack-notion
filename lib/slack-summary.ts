/**
 * slack-summary.ts
 * Parses natural-language summary requests, fetches the relevant Slack messages,
 * and generates AI summaries in multiple formats using Groq.
 */

import Groq from 'groq-sdk'

// ── Types ─────────────────────────────────────────────────────────────────────

export type SummaryFormat =
  | 'paragraph'      // flowing prose
  | 'bullets'        // bullet-point list
  | 'action_items'   // extracted action items / to-dos
  | 'decisions'      // key decisions made
  | 'meeting_notes'  // structured meeting notes
  | 'timeline'       // chronological sequence of events
  | 'highlights'     // key highlights / important points
  | 'tasks'          // task extraction
  | 'sentiment'      // tone + sentiment analysis
  | 'smart'          // AI picks best format

export type SummaryLength = 'short' | 'detailed'

export interface SummaryQuery {
  // Source
  source:       'channel' | 'dm' | 'unread' | 'pinned' | 'starred' | 'thread' | 'search'
  channelName?: string
  channelId?:   string
  username?:    string
  keyword?:     string
  // Time filter
  dateFrom?:    string   // YYYY-MM-DD
  dateTo?:      string
  timeLabel?:   string   // 'today' | 'yesterday' | 'this week' | etc.
  // Format
  format:       SummaryFormat
  length:       SummaryLength
  count:        number
}

export interface SlackMessage {
  ts:           string
  text:         string
  username:     string
  channel_name: string
}

export interface SummaryResult {
  paragraph:    string
  bullets:      string
  action_items: string
  decisions:    string
  highlights:   string
  source_label: string
  message_count: number
  date_range:   string
  format:       SummaryFormat   // preferred format from query
}

// ── Query parser ──────────────────────────────────────────────────────────────

function isoDate(d: Date) { return d.toISOString().split('T')[0] }

export function parseSummaryQuery(message: string): SummaryQuery {
  const m   = message.toLowerCase()
  const now = new Date()

  // ── Format detection ────────────────────────────────────────────────────────
  let format: SummaryFormat = 'smart'
  if (/\bbullet|point.?by.?point|list.?format/i.test(m))    format = 'bullets'
  else if (/\baction\s+items?|to.?do|todos?\b/i.test(m))    format = 'action_items'
  else if (/\bdecisions?\b/i.test(m))                       format = 'decisions'
  else if (/\bmeeting\s+notes?\b/i.test(m))                 format = 'meeting_notes'
  else if (/\btimeline\b/i.test(m))                         format = 'timeline'
  else if (/\bhighlight|key\s+points?\b/i.test(m))          format = 'highlights'
  else if (/\btasks?\s+extract|extract\s+tasks?\b/i.test(m)) format = 'tasks'
  else if (/\bsentiment\b/i.test(m))                        format = 'sentiment'
  else if (/\bparagraph|prose|narrative\b/i.test(m))        format = 'paragraph'

  // ── Length ──────────────────────────────────────────────────────────────────
  const length: SummaryLength = /\bdetailed|full|complete|comprehensive\b/i.test(m) ? 'detailed' : 'short'

  // ── Count ───────────────────────────────────────────────────────────────────
  const countMatch = m.match(/(?:last|recent)\s+(\d+)\s+messages?/i)
  const count = countMatch ? Math.min(parseInt(countMatch[1]), 100) : 50

  // ── Time range ──────────────────────────────────────────────────────────────
  let dateFrom: string | undefined
  let dateTo:   string | undefined
  let timeLabel = ''

  if (/\btoday'?s?\b/i.test(m))       { dateFrom = isoDate(now); timeLabel = "today's" }
  else if (/\byesterday'?s?\b/i.test(m)) { dateFrom = isoDate(new Date(now.getTime() - 86400000)); dateTo = isoDate(now); timeLabel = "yesterday's" }
  else if (/\bthis\s+week\b/i.test(m))   { dateFrom = isoDate(new Date(now.getTime() - 7*86400000)); timeLabel = "this week's" }
  else if (/\bthis\s+month\b/i.test(m))  { dateFrom = isoDate(new Date(now.getTime() - 30*86400000)); timeLabel = "this month's" }
  else if (/last\s+(\d+)\s+days?/i.test(m)) {
    const n = parseInt(m.match(/last\s+(\d+)\s+days?/)?.[1] ?? '7')
    dateFrom  = isoDate(new Date(now.getTime() - n*86400000))
    timeLabel = `last ${n} days`
  }

  // Date range "from X to Y" or "after X before Y"
  const afterMatch  = message.match(/(?:after|from)\s+(\d{4}-\d{2}-\d{2})/i)
  const beforeMatch = message.match(/(?:before|to)\s+(\d{4}-\d{2}-\d{2})/i)
  if (afterMatch)  dateFrom = afterMatch[1]
  if (beforeMatch) dateTo   = beforeMatch[1]

  // ── Channel ─────────────────────────────────────────────────────────────────
  const channelMatch = message.match(/#([a-zA-Z0-9_-]+)/)
  const channelName  = channelMatch?.[1]

  // ── User / by user ──────────────────────────────────────────────────────────
  const userMatch = message.match(/(?:by|from)\s+(?!channel|dm|slack)@?([a-zA-Z][a-zA-Z0-9._-]{1,30})(?:\s|$)/i)
  const username  = userMatch?.[1]

  // ── Keyword ─────────────────────────────────────────────────────────────────
  const kwMatch = message.match(/(?:about|regarding|keyword|containing|mentioning|related\s+to)\s+["']?([a-zA-Z0-9\s]{2,30}?)["']?(?:\s|$)/i)
  const keyword = kwMatch?.[1]?.trim()

  // ── Source detection ─────────────────────────────────────────────────────────
  let source: SummaryQuery['source'] = 'channel'
  if (/\bunread\b/i.test(m))                       source = 'unread'
  else if (/\bpinned\b/i.test(m))                  source = 'pinned'
  else if (/\bstarred|saved\b/i.test(m))            source = 'starred'
  else if (/\bthread\b/i.test(m))                   source = 'thread'
  else if (/\bdm|direct\s+message\b/i.test(m))      source = 'dm'
  else if (keyword || username)                     source = 'search'
  else if (channelName)                             source = 'channel'

  return { source, channelName, username, keyword, dateFrom, dateTo, timeLabel, format, length, count }
}

// ── Message fetcher ───────────────────────────────────────────────────────────

export async function fetchMessagesForSummary(query: SummaryQuery): Promise<SlackMessage[]> {
  const {
    slackSearchMessages, slackGetMessages, slackGetUnreadMessages,
    slackGetPinnedMessages, slackListStarred, slackFindChannel, slackListChannels,
  } = await import('./slack')

  const buildTimeFilter = () => {
    const parts: string[] = []
    if (query.dateFrom) parts.push(`after:${query.dateFrom}`)
    if (query.dateTo)   parts.push(`before:${query.dateTo}`)
    return parts.join(' ')
  }

  const toSlackMsg = (text: string, ts: string, username: string, channel: string): SlackMessage =>
    ({ ts, text: text.replace(/<[^>]+>/g, '').trim(), username, channel_name: channel })

  // ── Unread ──────────────────────────────────────────────────────────────────
  if (query.source === 'unread') {
    const result = await slackGetUnreadMessages(query.count)
    return result.messages.map(m => toSlackMsg(m.text, m.ts, m.user, m.channel_name))
  }

  // ── Starred ─────────────────────────────────────────────────────────────────
  if (query.source === 'starred') {
    const result = await slackListStarred(query.count)
    return result.items.map(m => toSlackMsg(m.text, m.ts, m.username, m.channel_name))
  }

  // ── Pinned ──────────────────────────────────────────────────────────────────
  if (query.source === 'pinned' && query.channelName) {
    const ch = await slackFindChannel(query.channelName)
    if (!ch.found) return []
    const result = await slackGetPinnedMessages(ch.id!)
    type PinItem = Record<string, unknown>
    return (result.pins as PinItem[]).map(p => {
      const msg = p.message as Record<string,unknown> ?? {}
      return toSlackMsg(String(msg.text ?? ''), String(msg.ts ?? ''), String(msg.user ?? ''), query.channelName!)
    })
  }

  // ── Keyword / user / search ──────────────────────────────────────────────────
  if (query.source === 'search' || query.keyword || query.username) {
    const qParts: string[] = []
    if (query.keyword)     qParts.push(query.keyword)
    if (query.username)    qParts.push(`from:@${query.username}`)
    if (query.channelName) qParts.push(`in:#${query.channelName}`)
    const timeFilter = buildTimeFilter()
    if (timeFilter) qParts.push(timeFilter)
    const q = qParts.join(' ') || buildTimeFilter() || 'newer_than:7d'
    const result = await slackSearchMessages(q, query.count)
    return result.results.map(m => toSlackMsg(m.text, m.ts, m.username, m.channel_name))
  }

  // ── Channel (default) ────────────────────────────────────────────────────────
  if (query.channelName) {
    const ch = await slackFindChannel(query.channelName)
    if (!ch.found) return []
    // If time filter, use search
    if (query.dateFrom || query.dateTo) {
      const tf  = buildTimeFilter()
      const q   = `in:#${query.channelName} ${tf}`.trim()
      const res = await slackSearchMessages(q, query.count)
      return res.results.map(m => toSlackMsg(m.text, m.ts, m.username, m.channel_name))
    }
    const result = await slackGetMessages(ch.id!, query.count)
    type HistMsg = Record<string,unknown>
    return (result.messages as HistMsg[]).map(m => toSlackMsg(String(m.text ?? ''), String(m.ts ?? ''), String(m.user ?? ''), query.channelName!))
  }

  // ── Fallback: search across all channels ─────────────────────────────────────
  const tf  = buildTimeFilter()
  const q   = tf || 'newer_than:7d'
  const res = await slackSearchMessages(q, query.count)
  return res.results.map(m => toSlackMsg(m.text, m.ts, m.username, m.channel_name))
}

// ── AI summary generator ─────────────────────────────────────────────────────

const FORMAT_PROMPTS: Record<SummaryFormat, string> = {
  paragraph:    'Write a flowing paragraph summary. Synthesize the key points into coherent prose.',
  bullets:      'Write a bullet-point summary. Use "•" for each point. Group related points together.',
  action_items: 'Extract all action items, to-dos, and tasks. Format each as:\n• [Owner if mentioned] Action item description',
  decisions:    'Extract all decisions that were made. Format each as:\n• Decision: [what was decided] — Rationale: [why, if mentioned]',
  meeting_notes:'Write structured meeting notes:\n## Agenda Topics\n## Key Discussions\n## Decisions Made\n## Action Items\n## Next Steps',
  timeline:     'Create a chronological timeline of events/discussions:\n[Time/Order] → [Event or topic discussed]',
  highlights:   'Extract the 5-8 most important highlights. Each should be a concise, standalone insight.',
  tasks:        'Extract every task, assignment, and to-do item. For each:\n• Task: [description] | Assigned to: [person or unclear] | Status: [mentioned or unclear]',
  sentiment:    'Analyze the overall tone and sentiment:\n**Overall Tone**: [positive/negative/neutral/mixed]\n**Key Themes**: ...\n**Notable Tensions or Issues**: ...\n**Team Morale Indicators**: ...',
  smart:        'Choose the most appropriate format based on the content. If it is a work discussion, use structured notes. If it is casual chat, use bullets. Always extract any clear action items at the end.',
}

export async function generateSummary(
  messages: SlackMessage[],
  query:    SummaryQuery,
  model =  'llama-3.3-70b-versatile',
): Promise<SummaryResult> {
  if (!messages.length) {
    const empty = 'No messages found for this summary request.'
    return { paragraph: empty, bullets: empty, action_items: empty, decisions: empty, highlights: empty, source_label: '', message_count: 0, date_range: '', format: query.format }
  }

  const client = new Groq({ apiKey: process.env.GROQ_API_KEY })
  const length = query.length === 'detailed' ? 'Be thorough and detailed.' : 'Be concise. Keep it brief.'

  // Build the message corpus text
  const corpus = messages
    .slice(0, 80) // cap for token budget
    .map(m => `[${m.username || 'user'} in #${m.channel_name || 'channel'}]: ${m.text}`)
    .join('\n')

  // Build source label
  const parts: string[] = []
  if (query.timeLabel)   parts.push(query.timeLabel)
  if (query.channelName) parts.push(`#${query.channelName}`)
  if (query.username)    parts.push(`by @${query.username}`)
  if (query.keyword)     parts.push(`about "${query.keyword}"`)
  const source_label = parts.join(' · ') || 'Slack messages'

  // Date range string
  const date_range = [query.dateFrom, query.dateTo].filter(Boolean).join(' → ') ||
    (query.timeLabel ? query.timeLabel : '')

  // Generate all formats in parallel for tab switching
  const formats: SummaryFormat[] = ['paragraph', 'bullets', 'action_items', 'decisions', 'highlights']

  const results = await Promise.allSettled(
    formats.map(async (fmt) => {
      const prompt = `You are a Slack conversation summarizer. ${length}

MESSAGES (${messages.length} total, showing ${Math.min(messages.length, 80)}):
${corpus}

TASK: ${FORMAT_PROMPTS[fmt]}

Return ONLY the summary. No preamble, no "Here is the summary:" prefix.`

      const res = await client.chat.completions.create({
        model,
        messages: [{ role: 'user', content: prompt }],
        temperature: 0.3,
        max_tokens: query.length === 'detailed' ? 1200 : 600,
      })
      return res.choices[0].message.content?.trim() ?? ''
    })
  )

  const [paragraph, bullets, action_items, decisions, highlights] = results.map(r =>
    r.status === 'fulfilled' ? r.value : 'Summary generation failed — please try again.'
  )

  return {
    paragraph,
    bullets,
    action_items,
    decisions,
    highlights,
    source_label,
    message_count: messages.length,
    date_range,
    format: query.format,
  }
}

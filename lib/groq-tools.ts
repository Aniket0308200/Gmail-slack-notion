// Orchestrator: wires Intent Classifier → Planner → Executor → Merger → Responder.
//
// Flow per user message:
//   1. Check connected services
//   2. Planner (Groq call #1): classify intent, build task DAG
//   3. Policy check: missing inputs → ask user; approval needed → confirm first
//   4. Executor: run DAG (parallel phases, topological order)
//   5. Merger: normalize results
//   6. Responder (Groq call #2): write natural-language reply with execution context
//
// This replaces the old "send all tools to LLM and loop 5×" approach.

import Groq from 'groq-sdk'
import { getTools, getMemorySummary, ToolCallRecord } from './memory'
import { buildPlan } from './planner'
import { executePlan } from './executor'
import { buildResponseContext } from './merger'
import { formatGmailDraft, formatSlackDraft, formatNotionEditDraft } from './tone-formatter'
import { notionOpenPage, notionSearchPages, isNotionConnected } from './notion'
import type { NotionBlock } from './notion'
import { isGmailConnected } from './gmail'
import { isSlackConnected } from './slack'
import type { GmailDraft, SlackDraft, NotionEditDraft } from './tone-formatter'
import { saveDraft } from '@/lib/draft-store'
import { v4 as uuidv4 } from 'uuid'

// ── Types ──────────────────────────────────────────────────────────────────────

export interface ChatMessage {
  role: 'user' | 'assistant'
  content: string
}

export interface NotionPageAction {
  action_type: 'notion_page'
  page_id: string
  title: string
  url: string
  blocks: NotionBlock[]
  auto_filled: boolean
  was_empty: boolean
  raw_content?: string
}

export interface DraftAction {
  action_type: 'draft_gmail' | 'draft_slack' | 'draft_notion'
  draft_id: string
  draft: GmailDraft | SlackDraft | NotionEditDraft
}

export interface NotionPagesListAction {
  action_type: 'notion_pages_list'
  pages: { id: string; title: string; url?: string; last_edited?: string }[]
  total: number
}

export interface GmailSearchResultsAction {
  action_type: 'gmail_search_results'
  query: string
  messages: { id: string; subject: string; from: string; date: string; snippet?: string }[]
  total: number
  mode?: 'search' | 'list' | 'delete'
}

export interface SlackSearchResultsAction {
  action_type: 'slack_search_results'
  query: string
  messages: { ts: string; channel_id: string; channel_name: string; text: string; permalink: string; username: string; item_id?: string }[]
  total: number
}

export interface SlackDeleteAction {
  action_type: 'slack_delete'
  kind: string
  label: string
  action: string
  params: Record<string, string | number>
  preview: string[]
}

export interface SlackEditAction {
  action_type: 'slack_edit'
  channel_id: string
  channel_name: string
  ts: string
  current_text: string
  new_text: string        // pre-filled from the prompt if user provided new text
}

export interface SlackSummaryAction {
  action_type: 'slack_summary'
  summary: import('./slack-summary').SummaryResult
  query_label: string
}

export type ActionData = NotionPageAction | DraftAction | NotionPagesListAction | GmailSearchResultsAction | SlackSearchResultsAction | SlackDeleteAction | SlackEditAction | SlackSummaryAction | null

export interface ChatResult {
  reply: string
  tool_calls: ToolCallRecord[]
  needs_connection?: string[]
  action_type?: string
  action_data?: ActionData
}

export interface GmailSendIntent {
  to: string | string[] | null
  isIntent: boolean
  bodyText: string
}

// ── Service detection ─────────────────────────────────────────────────────────

const SERVICE_KEYWORDS: Record<string, string[]> = {
  gmail: ['email', 'gmail', 'inbox', 'mail', 'draft', 'unread', 'starred', 'compose', 'send email', 'attachment',
    'reply', 'forward', 'archive', 'star email', 'mark as read', 'mark as unread', 'schedule email',
    'find contact', 'translate email', 'summarize email', 'extract tasks from email'],
  slack: ['slack', 'channel', 'workspace', 'direct message', ' dm ', '#general', '#channel',
    'post to slack', 'slack message', 'thread', 'pin message', 'unpin', 'schedule message',
    'rename channel', 'add user to channel', 'forward message', 'resend', 'slack reminder',
    'unread slack', 'translate slack', 'summarize slack', 'extract tasks from slack'],
  notion: ['notion', 'page', 'database', 'note', 'document', 'wiki', 'create a page', 'notion page', 'write a page', 'open page', 'show page'],
}

function detectNeededServices(message: string, connected: string[]): string[] {
  const lower = message.toLowerCase()
  return Object.entries(SERVICE_KEYWORDS)
    .filter(([svc, keywords]) => !connected.includes(svc) && keywords.some(k => lower.includes(k)))
    .map(([svc]) => svc)
}

// ── Intent detectors ──────────────────────────────────────────────────────────

function detectOpenPageIntent(message: string): string | null {
  const m = message.toLowerCase()
  const patterns = [
    /open(?:\s+the)?\s+(?:notion\s+)?page\s+["']?(.+?)["']?$/i,
    /show(?:\s+me)?\s+(?:the\s+)?(?:notion\s+)?page\s+["']?(.+?)["']?$/i,
    /read(?:\s+the)?\s+(?:notion\s+)?page\s+["']?(.+?)["']?$/i,
    /view(?:\s+the)?\s+(?:notion\s+)?page\s+["']?(.+?)["']?$/i,
    /open\s+["'](.+?)["']/i,
  ]
  for (const p of patterns) {
    const m2 = message.match(p)
    if (m2?.[1]) return m2[1].trim()
  }
  // Fallback: "open Daily Notes", "show Meeting Notes"
  const fallback = message.match(/^(?:open|show|read|view)\s+(.+)$/i)
  if (fallback?.[1] && !/http|slack|gmail|email/i.test(fallback[1])) {
    return fallback[1].trim()
  }
  return null
}

function detectNotionEditIntent(message: string): boolean {
  const patterns = [
    // table / section / row creation — covers add / make / create / insert / put
    /(add|make|create|insert|put)\s+(a\s+)?(table|section|heading|paragraph|checklist|image|column|database|row)/i,
    /change\s+(the\s+)?(heading|title|color|font|content|text)/i,
    /update\s+(the\s+)?(page|content|heading|section)/i,
    /rewrite|reorganize|restructure/i,
    /improve\s+(the\s+)?page/i,
    /edit\s+this\s+page|edit\s+notion\s+page/i,
    /remove\s+the|delete\s+the\s+section/i,
    /insert\s+(a\s+)?(new\s+)?/i,
    /append\s+(a\s+)?/i,
  ]
  return patterns.some(p => p.test(message))
}

// ── Gmail search query builder ───────────────────────────────────────────────
// Converts natural language → Gmail search query string
// e.g. "emails from last week" → "newer_than:7d"

// Extract "last N messages/emails" count — returns N or null if not a count request
function extractResultCount(message: string): number | null {
  const m = message.toLowerCase()
  // "last 5 messages", "last 10 emails", "show 5 mails", "get last 20 emails"
  const countMsg = m.match(/(?:last|show|get|fetch|retrieve)\s+(\d+)\s+(?:messages?|emails?|mails?)/i)
  if (countMsg) return Math.min(parseInt(countMsg[1]), 50)
  // "last 5" at end of message
  const countEnd = m.match(/\blast\s+(\d+)\s*$/)
  if (countEnd) return Math.min(parseInt(countEnd[1]), 50)
  return null
}

function parseDateToISO(dateStr: string, defaultYear?: number): string | null {
  const clean = dateStr.trim().toLowerCase().replace(/,/g, '').replace(/\b(\d+)(st|nd|rd|th)\b/g, '$1')
  
  // Try YYYY-MM-DD
  const isoMatch = clean.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (isoMatch) return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`

  const months = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']
  const shortMonths = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
  
  const getMonthIndex = (name: string): number => {
    let idx = months.indexOf(name)
    if (idx === -1) idx = shortMonths.indexOf(name)
    return idx
  }

  // Format: "DD Month YYYY" (e.g., "20 May 2026")
  const ddMonthYyyy = clean.match(/^(\d{1,2})\s+([a-z]+)\s+(\d{4})$/)
  if (ddMonthYyyy) {
    const day = ddMonthYyyy[1].padStart(2, '0')
    const mIdx = getMonthIndex(ddMonthYyyy[2])
    if (mIdx !== -1) {
      return `${ddMonthYyyy[3]}-${String(mIdx + 1).padStart(2, '0')}-${day}`
    }
  }

  // Format: "Month DD YYYY" (e.g., "May 20 2026")
  const monthDdYyyy = clean.match(/^([a-z]+)\s+(\d{1,2})\s+(\d{4})$/)
  if (monthDdYyyy) {
    const day = monthDdYyyy[2].padStart(2, '0')
    const mIdx = getMonthIndex(monthDdYyyy[1])
    if (mIdx !== -1) {
      return `${monthDdYyyy[3]}-${String(mIdx + 1).padStart(2, '0')}-${day}`
    }
  }

  // Format: "DD Month" (e.g., "20 May")
  const ddMonth = clean.match(/^(\d{1,2})\s+([a-z]+)$/)
  if (ddMonth) {
    const day = ddMonth[1].padStart(2, '0')
    const mIdx = getMonthIndex(ddMonth[2])
    if (mIdx !== -1) {
      const year = defaultYear ?? new Date().getFullYear()
      return `${year}-${String(mIdx + 1).padStart(2, '0')}-${day}`
    }
  }

  // Format: "Month DD" (e.g., "May 20")
  const monthDd = clean.match(/^([a-z]+)\s+(\d{1,2})$/)
  if (monthDd) {
    const day = monthDd[2].padStart(2, '0')
    const mIdx = getMonthIndex(monthDd[1])
    if (mIdx !== -1) {
      const year = defaultYear ?? new Date().getFullYear()
      return `${year}-${String(mIdx + 1).padStart(2, '0')}-${day}`
    }
  }

  // Fallback to JS Date parser
  const parsed = Date.parse(dateStr)
  if (!isNaN(parsed)) {
    const d = new Date(parsed)
    return d.toISOString().split('T')[0]
  }

  return null
}

function buildGmailSearchQuery(message: string): string {
  const m = message.toLowerCase()
  const parts: string[] = []
  const now = new Date()
  const formatDate = (d: Date) => d.toISOString().split('T')[0]
  const todayStr = formatDate(now)
  const yesterdayStr = formatDate(new Date(now.getTime() - 86400000))
  const twoDaysAgoStr = formatDate(new Date(now.getTime() - 2 * 86400000))

  // ── Specific Date / Date Ranges ─────────────────────────────────────────────
  // 1. "between <date> and <date>" OR "from <date> to <date>"
  const rangeMatch = m.match(/\b(?:between|from)\s+([a-zA-Z0-9\s,-]+?)\s+(?:and|to)\s+([a-zA-Z0-9\s,-]+?)(?:\s+emails?|\s+mails?|\s+inbox|\s+subject|\s+from|\s+to|$)/i)
  if (rangeMatch) {
    const isoStart = parseDateToISO(rangeMatch[1])
    const isoEnd = parseDateToISO(rangeMatch[2])
    if (isoStart && isoEnd) {
      parts.push(`after:${isoStart} before:${isoEnd}`)
    }
  } else {
    // 2. "after <date>" OR "newer than <date>" OR "from <date>"
    const afterMatch = m.match(/\b(?:after|newer\s+than|from)\s+([a-zA-Z0-9\s,-]+?)(?:\s+emails?|\s+mails?|\s+inbox|\s+subject|\s+from|\s+to|$)/i)
    if (afterMatch) {
      const iso = parseDateToISO(afterMatch[1])
      if (iso) parts.push(`after:${iso}`)
    }

    // 3. "before <date>" OR "older than <date>" OR "to <date>"
    const beforeMatch = m.match(/\b(?:before|older\s+than|to)\s+([a-zA-Z0-9\s,-]+?)(?:\s+emails?|\s+mails?|\s+inbox|\s+subject|\s+from|\s+to|$)/i)
    if (beforeMatch) {
      const iso = parseDateToISO(beforeMatch[1])
      if (iso) parts.push(`before:${iso}`)
    }
  }

  // ── Time range / relative terms ─────────────────────────────────────────────
  if (/\btoday\b/.test(m)) {
    parts.push(`after:${yesterdayStr}`)
  } else if (/\byesterday\b/.test(m)) {
    parts.push(`after:${twoDaysAgoStr} before:${todayStr}`)
  } else if (/\bthis\s+week\b/.test(m)) {
    parts.push('newer_than:7d')
  } else if (/\blast\s+week\b/.test(m)) {
    parts.push('newer_than:14d older_than:7d')
  } else if (/\bthis\s+month\b/.test(m)) {
    parts.push('newer_than:30d')
  } else if (/\blast\s+month\b/.test(m)) {
    parts.push('newer_than:60d older_than:30d')
  } else if (/\bthis\s+year\b/.test(m)) {
    parts.push(`after:${now.getFullYear()}-01-01`)
  } else if (/\bolder\b/.test(m)) {
    parts.push('older_than:30d')
  } else if (/\bnewer\b|\brecent\b/.test(m)) {
    parts.push('newer_than:7d')
  } else if (/\blast\s+7\s+days\b/.test(m)) {
    parts.push('newer_than:7d')
  } else if (/\blast\s+30\s+days\b/.test(m)) {
    parts.push('newer_than:30d')
  } else if (/\blast\s+(?:1\s+)?year\b/.test(m)) {
    parts.push('newer_than:365d')
  } else if (/\bbefore\s+today\b/.test(m)) {
    parts.push(`before:${todayStr}`)
  } else if (/\bafter\s+today\b/.test(m)) {
    parts.push(`after:${todayStr}`)
  } else if (/\bmorning\b/.test(m)) {
    parts.push(`after:${yesterdayStr}`)
  } else if (/\bevening\b/.test(m)) {
    parts.push(`after:${yesterdayStr}`)
  }

  // ── Specific day / month / year matching ─────────────────────────────────────
  // e.g. "specific year" -> "in 2025" or similar
  const specificYearMatch = m.match(/\bin\s+(\d{4})\b/) ?? m.match(/\byear\s+(\d{4})\b/)
  if (specificYearMatch) {
    const yr = parseInt(specificYearMatch[1])
    parts.push(`after:${yr - 1}-12-31 before:${yr + 1}-01-01`)
  }

  // e.g. "specific month" -> "in May" or similar
  const monthNames = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december', 'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
  const monthRegex = new RegExp(`\\b(?:in|during|for)\\s+(${monthNames.join('|')})\\b`, 'i')
  const specificMonthMatch = m.match(monthRegex)
  if (specificMonthMatch) {
    const monthIndex = monthNames.indexOf(specificMonthMatch[1].toLowerCase()) % 12
    const currentYear = now.getFullYear()
    const monthStart = `${currentYear}-${String(monthIndex + 1).padStart(2, '0')}-01`
    const monthEnd = `${currentYear}-${String((monthIndex + 1) % 12 + 1).padStart(2, '0')}-01`
    parts.push(`after:${monthStart} before:${monthEnd}`)
  }

  // standard "last N hours/days/weeks/months" matching
  const hoursMatch = m.match(/last\s+(\d+)\s+hours?/i) ?? m.match(/past\s+(\d+)\s+hours?/i)
  if (hoursMatch) {
    parts.push(`newer_than:${hoursMatch[1]}h`)
  }
  const daysMatch = m.match(/last\s+(\d+)\s+days?/i) ?? m.match(/past\s+(\d+)\s+days?/i)
  if (daysMatch && !/\b(7|30)\b/.test(daysMatch[1])) {
    parts.push(`newer_than:${daysMatch[1]}d`)
  }
  const weeksMatch = m.match(/last\s+(\d+)\s+weeks?/i) ?? m.match(/past\s+(\d+)\s+weeks?/i)
  if (weeksMatch) {
    parts.push(`newer_than:${parseInt(weeksMatch[1]) * 7}d`)
  }

  // ── Size Scoping ────────────────────────────────────────────────────────────
  if (/\blarge\b|\bover\s+\d+\s*mb|larger/i.test(m)) parts.push('larger:1M')
  if (/\bsmall\b|smaller/i.test(m)) parts.push('smaller:10K')

  // ── Labels / flags ──────────────────────────────────────────────────────────
  if (/\bunread\b/i.test(m)) parts.push('is:unread')
  if (/\bread\b/i.test(m) && !/\bunread\b/i.test(m)) parts.push('is:read')
  if (/\bstarred\b/i.test(m)) parts.push('is:starred')
  if (/\bimportant\b/i.test(m)) parts.push('is:important')
  if (/has\s+attachment|with\s+attachment/i.test(m)) parts.push('has:attachment')
  if (/\bin\s+inbox\b/i.test(m) || /\binbox\b/i.test(m)) parts.push('in:inbox')
  if (/\bin\s+sent\b/i.test(m) || /\bsent\b/i.test(m)) parts.push('in:sent')
  if (/\bin\s+trash\b/i.test(m) || /\btrash\b/i.test(m)) parts.push('in:trash')
  if (/\bin\s+drafts?\b/i.test(m) || /\bdrafts?\b/i.test(m)) parts.push('in:drafts')
  if (/\bspam\b/i.test(m)) parts.push('in:spam')
  if (/\bpdf\b/i.test(m)) parts.push('filename:pdf')
  if (/\bimage\b/i.test(m)) parts.push('has:image')

  // ── Folder scoping ──────────────────────────────────────────────────────────
  if (/\bpromotion(s|al)?\b/i.test(m)) parts.push('category:promotions')
  if (/\bsocial\b/i.test(m)) parts.push('category:social')
  if (/\bforum\b/i.test(m)) parts.push('category:forums')
  if (/\bupdate(s)?\b/i.test(m) && !/need\s+update|status\s+update/i.test(m)) parts.push('category:updates')

  // ── Fallback: extract bare keyword from "emails about/related to X" ─────────
  if (parts.length === 0) {
    const aboutMatch = message.match(/emails?\s+(?:about|related\s+to|with\s+word)\s+["']?([a-zA-Z0-9\s]{2,30}?)["']?(?:\s|$)/i)
    if (aboutMatch) parts.push(aboutMatch[1].trim())
    else {
      // Last resort: extract anything after "for emails" or "for email" or "delete"
      const forMatch = message.match(/(?:search\s+(?:gmail\s+)?for\s+emails?\s+|delete\s+(?:all\s+)?(?:gmail\s+)?(?:emails?\s+|mails?\s+)?)(.*)/i)
      if (forMatch) {
        const keyword = forMatch[1].trim().replace(/(?:in\s+)?gmail|email|mail/i, '').trim()
        if (keyword) parts.push(keyword)
      }
    }
  }

  // Default if nothing matched
  return parts.length > 0 ? parts.join(' ') : 'newer_than:7d'
}

// ── Slack search query builder ────────────────────────────────────────────────
// Converts natural language → Slack search query string (date modifiers + keywords)
// Slack search supports: after:YYYY-MM-DD  before:YYYY-MM-DD  on:YYYY-MM-DD
//                        in:#channel  from:@user  keyword

function isoDate(d: Date) { return d.toISOString().split('T')[0] }

function extractSlackResultCount(message: string): number | null {
  const m = message.toLowerCase()
  // "last 5 messages", "get last 5 messages", "show last 10 posts"
  const countMsg = m.match(/(?:(?:show|get|fetch|retrieve)\s+)?last\s+(\d+)\s+(?:slack\s+|gmail\s+|email\s+)?(?:messages?|posts?|chats?|mails?)/i)
    ?? m.match(/(?:show|get|fetch|retrieve)\s+(\d+)\s+(?:slack\s+|gmail\s+|email\s+)?(?:messages?|posts?|chats?|mails?)/i)
  if (countMsg) return Math.min(parseInt(countMsg[1]), 50)
  const countEnd = m.match(/\blast\s+(\d+)\s*$/)
  if (countEnd) return Math.min(parseInt(countEnd[1]), 50)
  return null
}

function buildSlackSearchQuery(message: string): { query: string; count: number; oldestUnix?: number; latestUnix?: number } {
  const m = message.toLowerCase()
  const now = new Date()
  const parts: string[] = []
  let oldestUnix: number | undefined
  let latestUnix: number | undefined

  // ── Time range ───────────────────────────────────────────────────────────────
  // NOTE: Slack `after:DATE` means strictly AFTER that day (excludes the day itself).
  //       Use `on:DATE` for today/specific-day; use `after:YESTERDAY` for "since yesterday".
  if (/\btoday'?s?\b/.test(m)) {
    parts.push(`on:${isoDate(now)}`)                                         // today only
  } else if (/\byesterday'?s?\b/.test(m)) {
    parts.push(`on:${isoDate(new Date(now.getTime() - 86400000))}`)          // yesterday only
  } else if (/last\s+(\d+)\s+hours?|past\s+(\d+)\s+hours?/.test(m)) {
    const n = parseInt(m.match(/(?:last|past)\s+(\d+)\s+hours?/)?.[1] ?? '1')
    oldestUnix = Math.floor((now.getTime() - n * 3600000) / 1000)
    // hours < 24 → still today; use on:today so we don't miss current-day msgs
    parts.push(n < 24 ? `on:${isoDate(now)}` : `after:${isoDate(new Date(now.getTime() - n * 3600000))}`)
  } else if (/\blast\s+hour\b|past\s+hour\b/.test(m)) {
    oldestUnix = Math.floor((now.getTime() - 3600000) / 1000)
    parts.push(`on:${isoDate(now)}`)
  } else if (/last\s+(\d+)\s+days?/.test(m)) {
    const n = parseInt(m.match(/last\s+(\d+)\s+days?/)?.[1] ?? '7')
    // after:N_days_ago includes everything from that day onward up to today
    parts.push(`after:${isoDate(new Date(now.getTime() - n * 86400000))}`)
  } else if (/\blast\s+week\b|past\s+week/.test(m)) {
    parts.push(`after:${isoDate(new Date(now.getTime() - 7 * 86400000))}`)
  } else if (/\blast\s+month\b|past\s+month/.test(m)) {
    parts.push(`after:${isoDate(new Date(now.getTime() - 30 * 86400000))}`)
  }

  // ── Specific date: "on 15 May" / "on 2026-05-15" ─────────────────────────────
  const isoDateMatch = message.match(/\bon\s+(\d{4}-\d{2}-\d{2})\b/i)
  const namedDateMatch = message.match(/\bon\s+(\d{1,2})\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s*(\d{4})?/i)
  if (isoDateMatch) {
    parts.push(`on:${isoDateMatch[1]}`)
  } else if (namedDateMatch) {
    const monthMap: Record<string, string> = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' }
    const day = namedDateMatch[1].padStart(2, '0')
    const month = monthMap[namedDateMatch[2].toLowerCase().slice(0, 3)] ?? '01'
    const year = namedDateMatch[3] ?? String(now.getFullYear())
    parts.push(`on:${year}-${month}-${day}`)
  }

  // ── Channel filter ───────────────────────────────────────────────────────────
  const channelMatch = message.match(/#([a-zA-Z0-9_-]+)/)
  if (channelMatch) parts.push(`in:#${channelMatch[1]}`)

  // ── User filter ──────────────────────────────────────────────────────────────
  const fromMatch = message.match(/from\s+@?([a-zA-Z][a-zA-Z0-9._-]{1,30})(?:\s|$)/i)
  if (fromMatch && !/slack|gmail|email|last|this|the/.test(fromMatch[1].toLowerCase())) {
    parts.push(`from:@${fromMatch[1]}`)
  }

  // ── Keyword / topic ──────────────────────────────────────────────────────────
  const kwMatch = message.match(/(?:about|regarding|keyword|containing|mentioning|with word)\s+["']?([a-zA-Z0-9\s]{2,40}?)["']?(?:\s+(?:from|in|last|on)|$)/i)
    ?? message.match(/search\s+(?:slack\s+)?(?:for\s+)?(?:messages?\s+)?["']?([a-zA-Z0-9\s]{3,40}?)["']?(?:\s+(?:from|in|last|on)|$)/i)
  if (kwMatch && !/last\s+\d+|today|yesterday|this\s+week/.test(kwMatch[1])) {
    parts.push(kwMatch[1].trim())
  }

  // User-specified count (e.g. "last 5 messages") respected; otherwise fetch up to 100 for full pagination
  const count = extractSlackResultCount(message) ?? 100
  const query = parts.length > 0 ? parts.join(' ') : `after:${isoDate(new Date(now.getTime() - 7 * 86400000))}`
  return { query, count, oldestUnix, latestUnix }
}

// Detect "undo delete / restore deleted page" intent
function detectUndoDeleteIntent(message: string): boolean {
  const patterns = [
    /^undo$/i,
    /undo\s+(the\s+)?(last\s+)?(page\s+)?delete/i,
    /restore\s+(the\s+)?(deleted\s+|last\s+)?(notion\s+)?page/i,
    /bring\s+back\s+(the\s+)?(deleted\s+)?page/i,
    /recover\s+(the\s+)?(deleted\s+)?page/i,
    /undelete\s+(the\s+)?page/i,
    /undo\s+(the\s+)?archive/i,
    /i\s+(didn'?t|did not)\s+mean\s+to\s+delete/i,
  ]
  return patterns.some(p => p.test(message.trim()))
}

// Detect "list all notion pages" intent
function detectListPagesIntent(message: string): boolean {
  const patterns = [
    /list\s+(all\s+)?(the\s+)?(available\s+)?(notion\s+)?pages?/i,
    /show\s+(all\s+)?(the\s+)?(available\s+)?(notion\s+)?pages?/i,
    /get\s+(all\s+)?(the\s+)?(notion\s+)?pages?/i,
    /what\s+pages?\s+(are\s+)?(available|accessible|there|in\s+notion)/i,
    /all\s+(notion\s+)?pages?\s*(available|accessible|list)?/i,
    /notion\s+pages?\s*list/i,
    /pages?\s+(in\s+)?(my\s+)?notion/i,
  ]
  return patterns.some(p => p.test(message))
}

// Extract explicit page title + instruction from command
// e.g. 'Edit Notion page "Meeting Notes": make a table'
//   → { pageTitle: "Meeting Notes", instruction: "make a table" }
function extractPageEditCommand(message: string): { pageTitle: string | null; instruction: string } {
  const patterns = [
    // ASCII double quotes
    /(?:edit|update|modify|change)\s+(?:notion\s+)?page\s+"([^"]+)"\s*:?\s*(.*)/i,
    // ASCII single quotes
    /(?:edit|update|modify|change)\s+(?:notion\s+)?page\s+'([^']+)'\s*:?\s*(.*)/i,
    // Unicode left/right double quotes " "
    /(?:edit|update|modify|change)\s+(?:notion\s+)?page\s+“([^”]+)”\s*:?\s*(.*)/i,
    // Unicode left/right single quotes ' '
    /(?:edit|update|modify|change)\s+(?:notion\s+)?page\s+‘([^’]+)’\s*:?\s*(.*)/i,
    // No quotes — takes everything up to a colon as the title
    /(?:edit|update|modify|change)\s+(?:notion\s+)?page\s+([^:]+):\s*(.*)/i,
  ]
  for (const p of patterns) {
    const m = message.match(p)
    if (m?.[1]) {
      return {
        pageTitle: m[1].trim(),
        instruction: m[2]?.trim() || message,
      }
    }
  }
  return { pageTitle: null, instruction: message }
}

const EMAIL_ADDRESS_PATTERN = '([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,})'

export function detectGmailSendIntent(message: string): GmailSendIntent {
  const trimmed = message.trim()
  const composeCommand = /^(?:send|write|compose)\s+(?:(?:an?|the)\s+)*(?:email|mail|gmail)\b/i
  const directAddressCommand = new RegExp(`^(?:email|mail|gmail)\\s+(?:to\\s+)?${EMAIL_ADDRESS_PATTERN}\\b`, 'i')

  const isIntent = composeCommand.test(trimmed) || directAddressCommand.test(trimmed)
  if (!isIntent) return { to: null, isIntent: false, bodyText: '' }

  const emailRegex = /\b[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\b/g
  const emails = trimmed.match(emailRegex)

  if (emails && emails.length > 0) {
    const toRecipients = [...new Set(emails.map(e => e.trim()))]

    let lastEmailIndex = 0
    let match;
    emailRegex.lastIndex = 0
    while ((match = emailRegex.exec(trimmed)) !== null) {
      lastEmailIndex = match.index + match[0].length
    }

    let bodyText = trimmed.slice(lastEmailIndex).trim()
    bodyText = bodyText.replace(/^[,;\s]*(?:and|saying|with|subject|body)*[,;\s]*/i, '').trim()

    const toResult = toRecipients.length === 1 ? toRecipients[0] : toRecipients
    return { to: toResult, isIntent: true, bodyText }
  }

  return { to: null, isIntent: true, bodyText: '' }
}

function detectSlackSendIntent(message: string): { channel: string | null; isIntent: boolean; bodyText: string } {
  const trimmed = message.trim()
  const m = trimmed.toLowerCase()

  // If the prompt is about renaming, updating, or editing the channel name itself,
  // we do NOT treat this as a standard Slack message send intent.
  const isRenameIntent = /\brename\b/i.test(trimmed) ||
    (/\b(?:edit|update|change)\b/i.test(trimmed) && /\b(?:channel|name)\b/i.test(trimmed))
  if (isRenameIntent) return { channel: null, isIntent: false, bodyText: '' }

  const pattern = /^(?:send\s+(?:an?\s+)?slack\s+message\s+(?:to\s+)?|post\s+(?:a\s+message\s+)?(?:to\s+)?(?:slack\s+|channel\s+)?|message\s+(?:to\s+)?)\b/i
  const isIntent = pattern.test(trimmed) || (/#([a-zA-Z0-9_-]+)/i.test(trimmed) && /slack|message|post/i.test(trimmed))

  if (!isIntent) return { channel: null, isIntent: false, bodyText: '' }

  const chMatch = trimmed.match(/#([a-zA-Z0-9_-]+)/i)
  const channel = chMatch?.[1] ?? null

  let bodyText = ''
  if (chMatch) {
    const channelEndIndex = (chMatch.index ?? 0) + chMatch[0].length
    bodyText = trimmed.slice(channelEndIndex).trim()
    bodyText = bodyText.replace(/^[,\s:]*(?:saying|with|to)\s*/i, '').trim()
  } else {
    bodyText = trimmed.replace(pattern, '').trim()
  }

  return { channel, isIntent: true, bodyText }
}

// Detect "send [person name] [message] in/on/via slack" — Slack DM to a person
function detectSlackDMIntent(message: string): boolean {
  const m = message.toLowerCase()
  const hasSlackRef = /\bin\s+slack\b|\bon\s+slack\b|\bvia\s+slack\b|\bslack\s+dm\b/i.test(m)
  const hasSendVerb = /^\s*(?:send|message|dm|slack|ping|text)\b/i.test(m)
  const hasChannel = /#[a-zA-Z0-9_-]+/.test(m)  // already handled by channel intent
  return hasSlackRef && hasSendVerb && !hasChannel
}

// Extract DM recipient name and message content from command
// e.g. "send aniket chouhan how project going in friendly tone in slack"
//   → { recipientName: "aniket chouhan", content: "how project going", tone: "friendly" }
function extractSlackDMParts(message: string): {
  recipientName: string | null
  content: string
  tone: string
} {
  // Normalize: strip "in slack" / "on slack" suffix
  let m = message.replace(/\s+(?:in|on|via)\s+slack\s*$/i, '').trim()

  // Extract tone phrase
  let tone = 'friendly'
  const toneMatch = m.match(/\bin\s+(professional|formal|casual|friendly|urgent)\s+tone\b/i)
  if (toneMatch) {
    tone = toneMatch[1].toLowerCase()
    m = m.replace(toneMatch[0], '').trim()
  }

  // Strip leading verb (send / message / dm / ping / text)
  m = m.replace(/^\s*(?:send|message|dm|slack|ping|text)\s+(?:to\s+)?/i, '').trim()

  // Heuristic: name = first 2-3 words, message = rest
  // Message content often starts with question words or verbs
  const MSG_STARTERS = ['how', 'what', 'when', 'where', 'why', 'can', 'could', 'please',
    'that', 'if', 'about', 'regarding', 'asking', 'let', 'just',
    'need', 'want', 'would', 'say', 'tell', 'inform', 'update',
    'check', 'ask', 'remind', 'the', 'is', 'are']
  const words = m.split(/\s+/)

  // Name ends when we hit a message-starter word (look at words 1–4)
  let nameEndIdx = Math.min(2, words.length)  // default: first 2 words = name
  for (let i = 1; i < Math.min(5, words.length); i++) {
    if (MSG_STARTERS.includes(words[i].toLowerCase())) {
      nameEndIdx = i
      break
    }
  }

  const recipientName = words.slice(0, nameEndIdx).join(' ').trim() || null
  const content = words.slice(nameEndIdx).join(' ').trim() || m

  return { recipientName, content, tone }
}

// ── Multi-recipient Slack parser ──────────────────────────────────────────────
//
// Works for any number of recipients:
//   "send to #ch1, #ch2 and #ch3 message here"
//   "send to #ch1, @user1 and Vivek: message here"
//   "send a message to #general, #management and testing-term: hello"

interface ParsedSlackMulti {
  recipients: string[]   // e.g. ["#general", "#management", "Vivek"]
  content: string
  tone: string
  isMulti: boolean
}

function parseMultiRecipientSlack(message: string): ParsedSlackMulti | null {
  // Must contain a send-type verb
  if (!/^(?:send|post|message|dm|ping|tell|text)\b/i.test(message.trim())) return null

  // Extract tone if specified
  let tone = 'friendly'
  let clean = message
  const toneMatch = message.match(/\bin\s+(professional|formal|casual|friendly|urgent)\s+tone\b/i)
  if (toneMatch) { tone = toneMatch[1].toLowerCase(); clean = clean.replace(toneMatch[0], '').trim() }

  // Strip leading verb + optional articles + optional "slack" + optional "message" + "to"
  clean = clean
    .replace(/^\s*(?:send|post|message|dm|ping|tell|text)\s+(?:(?:a|an|the)\s+)?(?:slack\s+)?(?:message\s+)?(?:to\s+)?/i, '')
    .replace(/^to\s+/i, '')
    .replace(/\s+(?:in|on|via)\s+slack\s*$/i, '')
    .trim()

  // ── Strategy: anchor on explicit #channel and @user tokens ──────────────────
  // These are unambiguous; the message content is everything after the LAST token.

  // Collect all #channel positions
  const channelTokens: { name: string; end: number }[] = []
  for (const m of clean.matchAll(/#([a-zA-Z0-9_-]+)/g)) {
    channelTokens.push({ name: '#' + m[1], end: m.index! + m[0].length })
  }

  // Collect all @user positions
  const userTokens: { name: string; end: number }[] = []
  for (const m of clean.matchAll(/@([a-zA-Z][a-zA-Z0-9._-]{1,30})/g)) {
    userTokens.push({ name: '@' + m[1], end: m.index! + m[0].length })
  }

  // Need at least one explicit #channel or @user
  if (channelTokens.length === 0 && userTokens.length === 0) {
    // Fall back: try colon-separated "to X, Y: message"
    const colonMatch = clean.match(/^(.+?):\s*(.+)$/i)
    if (colonMatch) {
      const recipients = splitRecipients(colonMatch[1])
      const content = colonMatch[2].trim()
      if (recipients.length >= 1 && content) return { recipients, content, tone, isMulti: recipients.length > 1 }
    }
    return null
  }

  // All tokens sorted by position (end index)
  const allTokens = [...channelTokens, ...userTokens].sort((a, b) => a.end - b.end)
  const lastEnd = allTokens[allTokens.length - 1].end

  // Message = everything after the last token, stripping leading ", and :" separators
  const content = clean.slice(lastEnd).replace(/^\s*[,\s]*(?:and\s+)?:?\s*/i, '').trim()

  // Also look for bare names (no # or @) in the recipient zone (before first token)
  // These appear between commas/ands alongside channel names
  const recipientZone = clean.slice(0, lastEnd)
  const bareNames: string[] = []
  // Remove channel/user tokens from zone, then split on commas/ands to find remaining names
  const zoneStripped = recipientZone
    .replace(/#[a-zA-Z0-9_-]+/g, '\x00')
    .replace(/@[a-zA-Z][a-zA-Z0-9._-]*/g, '\x00')
  zoneStripped.split(/\x00/).forEach(segment => {
    const cleaned = segment.replace(/\s*,\s*|\s+and\s+|\s+&\s+/gi, ' ').trim()
    if (cleaned && cleaned.length > 1 && !/^\s*$/.test(cleaned)) {
      // Could be a bare user name if it looks like a name (words, not numbers/symbols)
      const parts = cleaned.split(/\s+/).filter(w => /^[a-zA-Z][a-zA-Z0-9_-]*$/.test(w) && w.length > 1)
      bareNames.push(...parts.map(p => p.trim()).filter(Boolean))
    }
  })

  if (!content) return null

  const recipients = [
    ...allTokens.map(t => t.name),
    ...bareNames,
  ].filter((v, i, a) => v && a.indexOf(v) === i)  // deduplicate

  return { recipients, content, tone, isMulti: recipients.length > 1 }
}

function splitRecipients(str: string): string[] {
  return str
    .split(/\s*,\s*|\s+and\s+|\s+&\s+/i)
    .map(r => r.replace(/\bin\s+\w+\s+tone\b/i, '').trim())
    .filter(r => r.length > 0)
}

// Resolve a raw recipient string → { id, name, is_dm }
async function resolveSlackRecipient(
  raw: string
): Promise<import('./tone-formatter').SlackRecipient | null> {
  const { slackFindChannel, slackFindUser, slackCreateDM } = await import('./slack')

  // Channel: starts with "#" or is known channel name
  if (raw.startsWith('#') || /^[a-z0-9_-]+$/.test(raw)) {
    const ch = await slackFindChannel(raw.replace(/^#/, '')).catch(() => null)
    if (ch?.found) return { id: ch.id!, name: `#${ch.name}`, is_dm: false }
  }

  // User: starts with "@" or is a name
  const userQuery = raw.replace(/^@/, '')
  const user = await slackFindUser(userQuery).catch(() => null)
  if (user?.found && user.id) {
    // Open DM to get channel ID
    const dm = await slackCreateDM(user.id, '').catch(() => null) as Record<string, unknown> | null
    const dmId = (dm as Record<string, unknown> | null)?.channel as string | undefined
    // slackCreateDM sends immediately — we just want the channel; use conversations.open instead
    const { WebClient } = await import('@slack/web-api')
    const fs = await import('fs')
    const path = await import('path')
    const creds = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'credentials', 'slack_credentials.json'), 'utf-8')) as { admin_token?: string; token: string }
    const client = new WebClient(creds.admin_token ?? creds.token)
    const opened = await client.conversations.open({ users: user.id }).catch(() => null)
    const channelId = (opened?.channel as Record<string, unknown>)?.id as string ?? user.id
    return { id: channelId, name: user.real_name ?? userQuery, is_dm: true }
  }

  return null
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function groq() {
  return new Groq({ apiKey: process.env.GROQ_API_KEY })
}

// Words that count as explicit confirmation for destructive actions
const DESTRUCTIVE_CONFIRM_WORDS = [
  'delete', 'remove', 'permanently', 'trash', 'archive',
  'yes', 'confirm', 'go ahead', 'do it',
]

function userConfirmedDestructive(message: string): boolean {
  const lower = message.toLowerCase()
  return DESTRUCTIVE_CONFIRM_WORDS.some(w => lower.includes(w))
}

interface SlackSendIntentResult {
  isSendIntent: boolean
  recipients: string[]
  content: string
  tone: string
}

async function parseSlackSendIntentLLM(
  message: string,
  model = 'llama-3.3-70b-versatile'
): Promise<SlackSendIntentResult> {
  const prompt = `You are a Slack message intent parser. Analyze the user request and determine if the user intends to send/post a message to one or more recipients (channels, users, DMs) on Slack.

USER REQUEST: "${message}"

RECIPIENT TYPES:
- Channel: Starts with # or is a channel name (e.g. #general, general, announcements)
- DM / User: Starts with @ or is a person's name (e.g. @Vivek, Vivek, Aniket Chouhan)

RULES:
1. "isSendIntent" must be true ONLY if the user explicitly wants to send, post, DM, or message someone/some channel on Slack.
2. If the user wants to list channels, search messages, summarize, rename, delete, add/invite a user, create/make a channel, or anything else, "isSendIntent" must be false.
3. Extract ALL intended recipients in the "recipients" array. Deduplicate them. If the user specifies names or channels without prefix, keep them clean (e.g. "Vivek", "general").
4. Extract the message "content" exactly as intended, removing the send/post verbs, recipient names, and tone instructions. Do not summarize or change the core message.
5. Detect the tone ('professional' | 'formal' | 'casual' | 'friendly' | 'urgent').

Return ONLY valid JSON:
{
  "isSendIntent": true/false,
  "recipients": ["#recipient1", "@recipient2", ...],
  "content": "message content",
  "tone": "friendly"
}`

  try {
    const res = await groq().chat.completions.create({
      model,
      messages: [{ role: 'user', content: prompt }],
      response_format: { type: 'json_object' },
      temperature: 0,
      max_tokens: 1000,
    })

    const raw = JSON.parse(res.choices[0].message.content ?? '{}') as SlackSendIntentResult
    return {
      isSendIntent: !!raw.isSendIntent,
      recipients: Array.isArray(raw.recipients) ? raw.recipients.map(r => r.trim()).filter(Boolean) : [],
      content: raw.content?.trim() ?? '',
      tone: raw.tone ?? 'friendly',
    }
  } catch (err) {
    console.error('[parseSlackSendIntentLLM] error:', err)
    return { isSendIntent: false, recipients: [], content: '', tone: 'friendly' }
  }
}

// ── Main chat function ────────────────────────────────────────────────────────

export async function runChat(
  userMessage: string,
  history: ChatMessage[],
  model: string = 'llama-3.3-70b-versatile',
): Promise<ChatResult> {

  // ── Step 1: connected services ──
  const toolsIndex = getTools()
  const memorySummary = getMemorySummary()

  const connectedServices = Object.entries(toolsIndex)
    .filter(([, v]) => v.connected)
    .map(([k]) => k)

  const toolsStatusLine = Object.values(toolsIndex)
    .map(v => `${v.name}: ${v.connected ? `connected (${Object.values(v.metadata).filter(Boolean).join(', ')})` : 'not connected'}`)
    .join(' | ')

  const recentContext = memorySummary.recent_pages
    .map(p => `"${p.title}" (page_id: ${p.page_id})`)
    .join('\n')

  // ── Step 2: detect disconnected services the user is asking about ──
  const neededButMissing = detectNeededServices(userMessage, connectedServices)
  if (neededButMissing.length > 0) {
    return { reply: '', tool_calls: [], needs_connection: neededButMissing }
  }

  // ── Step 2-platform-search: intercept explicit queries like "search (word) in Gmail/Email/Slack/Notion" ──
  const PLATFORM_SEARCH_RE = /^search\s+(?:for\s+)?["']?([^"'\n]+?)["']?\s+in\s+(gmail|email|slack|notion)\b/i
  const searchMatch = userMessage.trim().match(PLATFORM_SEARCH_RE)

  // ── Step 2-platform-list: intercept explicit queries like "list (something) in Gmail/Email/Slack/Notion" ──
  const PLATFORM_LIST_RE = /^list\s+(?:all\s+)?(?:for\s+)?["']?([^"'\n]+?)["']?\s+in\s+(gmail|email|slack|notion)\b/i
  const listMatch = userMessage.trim().match(PLATFORM_LIST_RE)

  if (searchMatch) {
    const query = searchMatch[1].trim()
    let platform = searchMatch[2].toLowerCase()
    if (platform === 'email') platform = 'gmail'

    if (platform === 'gmail') {
      if (!isGmailConnected()) {
        return { reply: '', tool_calls: [], needs_connection: ['gmail'] }
      }

      // "Search" category: Intelligent keyword/content-based searching
      let gmailQuery = query

      // Smart extraction for common prefixes:
      // "subject deployment done" -> "subject:(deployment done)"
      const subjectMatch = query.match(/^subject\s+(.+)$/i)
      if (subjectMatch) {
        gmailQuery = `subject:(${subjectMatch[1].trim()})`
      } else {
        const fromMatch = query.match(/^from\s+(.+)$/i)
        if (fromMatch) {
          gmailQuery = `from:${fromMatch[1].trim()}`
        } else {
          const toMatch = query.match(/^to\s+(.+)$/i)
          if (toMatch) {
            gmailQuery = `to:${toMatch[1].trim()}`
          }
        }
      }

      const { gmailSearchMessages } = await import('./gmail')
      const result = await gmailSearchMessages(gmailQuery, 50)
      const msgs = result.messages ?? []
      const structured = msgs.map((m: Record<string, unknown>) => ({
        id: String(m.id ?? ''),
        subject: String(m.subject ?? '(no subject)'),
        from: String(m.from ?? ''),
        date: String(m.date ?? ''),
        snippet: String(m.snippet ?? ''),
      }))
      return {
        reply: `Here are the search results for **"${query}"** in Gmail.`,
        tool_calls: [],
        action_type: 'gmail_search_results',
        action_data: {
          action_type: 'gmail_search_results',
          query: gmailQuery,
          messages: structured,
          total: msgs.length,
        } as GmailSearchResultsAction,
      }
    }

    if (platform === 'slack') {
      if (!isSlackConnected()) {
        return { reply: '', tool_calls: [], needs_connection: ['slack'] }
      }
      const { slackSearchMessages } = await import('./slack')
      const result = await slackSearchMessages(query, 100)
      const msgs = result.results ?? []
      return {
        reply: `Here are the search results for **"${query}"** in Slack.`,
        tool_calls: [],
        action_type: 'slack_search_results',
        action_data: {
          action_type: 'slack_search_results',
          query,
          messages: msgs,
          total: msgs.length,
        } as SlackSearchResultsAction,
      }
    }

    if (platform === 'notion') {
      if (!isNotionConnected()) {
        return { reply: '', tool_calls: [], needs_connection: ['notion'] }
      }
      const { notionSearchPages } = await import('./notion')
      const result = await notionSearchPages(query)
      const pages = result.pages ?? []
      return {
        reply: `Here are the search results for **"${query}"** in Notion.`,
        tool_calls: [],
        action_type: 'notion_pages_list',
        action_data: {
          action_type: 'notion_pages_list',
          pages: pages.map(p => ({
            id: p.id,
            title: p.title,
            url: p.url ?? undefined,
            last_edited: p.last_edited ?? undefined,
          })),
          total: pages.length,
        } as NotionPagesListAction,
      }
    }
  } else if (listMatch) {
    const query = listMatch[1].trim()
    let platform = listMatch[2].toLowerCase()
    if (platform === 'email') platform = 'gmail'

    if (platform === 'gmail') {
      if (!isGmailConnected()) {
        return { reply: '', tool_calls: [], needs_connection: ['gmail'] }
      }

      // "List" category: category/type/filter-based listing operations
      let gmailQuery = 'in:inbox' // default fallback
      const lowerQuery = query.toLowerCase().trim()

      if (lowerQuery === 'inbox' || lowerQuery === 'all inbox' || lowerQuery === 'inboxes' || lowerQuery === 'all inbox mails') {
        gmailQuery = 'in:inbox'
      } else if (lowerQuery === 'star messages' || lowerQuery === 'starred messages' || lowerQuery === 'star' || lowerQuery === 'starred' || lowerQuery === 'favorites' || lowerQuery === 'all starred') {
        gmailQuery = 'is:starred'
      } else if (lowerQuery === 'pdf files' || lowerQuery === 'pdf file' || lowerQuery === 'pdfs' || lowerQuery === 'pdf') {
        gmailQuery = 'filename:pdf'
      } else if (lowerQuery === 'attachment' || lowerQuery === 'attachments' || lowerQuery === 'files') {
        gmailQuery = 'has:attachment'
      } else if (lowerQuery === 'spam' || lowerQuery === 'spam mails' || lowerQuery === 'all spam') {
        gmailQuery = 'in:spam'
      } else if (lowerQuery === 'drafts' || lowerQuery === 'draft' || lowerQuery === 'draft messages' || lowerQuery === 'all drafts') {
        gmailQuery = 'in:drafts'
      } else if (lowerQuery === 'sent' || lowerQuery === 'sent messages' || lowerQuery === 'sent mails' || lowerQuery === 'all sent') {
        gmailQuery = 'in:sent'
      } else if (lowerQuery === 'trash' || lowerQuery === 'deleted' || lowerQuery === 'deleted messages' || lowerQuery === 'all trash') {
        gmailQuery = 'in:trash'
      } else if (lowerQuery === 'unread' || lowerQuery === 'unread messages' || lowerQuery === 'all unread') {
        gmailQuery = 'is:unread'
      } else if (lowerQuery === 'read' || lowerQuery === 'read messages' || lowerQuery === 'all read') {
        gmailQuery = 'is:read'
      } else if (lowerQuery === 'important' || lowerQuery === 'important messages' || lowerQuery === 'all important') {
        gmailQuery = 'is:important'
      } else if (lowerQuery === 'all mail' || lowerQuery === 'all mails' || lowerQuery === 'all email' || lowerQuery === 'all emails' || lowerQuery === 'all data') {
        gmailQuery = 'in:anywhere'
      } else if (lowerQuery === 'social' || lowerQuery === 'social mails' || lowerQuery === 'social messages') {
        gmailQuery = 'category:social'
      } else if (lowerQuery === 'promo' || lowerQuery === 'promo mails' || lowerQuery === 'promotions' || lowerQuery === 'promo messages') {
        gmailQuery = 'category:promotions'
      } else if (lowerQuery === 'updates' || lowerQuery === 'updates mails' || lowerQuery === 'update messages') {
        gmailQuery = 'category:updates'
      } else if (lowerQuery === 'primary' || lowerQuery === 'primary mails' || lowerQuery === 'primary messages') {
        gmailQuery = 'category:primary'
      } else if (lowerQuery === 'image' || lowerQuery === 'images' || lowerQuery === 'jpg' || lowerQuery === 'png') {
        gmailQuery = 'filename:jpg OR filename:png'
      } else if (lowerQuery === 'doc' || lowerQuery === 'docs' || lowerQuery === 'document' || lowerQuery === 'docx') {
        gmailQuery = 'filename:docx OR filename:doc'
      } else if (lowerQuery === 'sheet' || lowerQuery === 'sheets' || lowerQuery === 'spreadsheet' || lowerQuery === 'xlsx') {
        gmailQuery = 'filename:xlsx OR filename:xls'
      } else if (lowerQuery === 'presentation' || lowerQuery === 'presentations' || lowerQuery === 'ppt') {
        gmailQuery = 'filename:ppt OR filename:pptx'
      } else if (lowerQuery === 'drive' || lowerQuery === 'drive files') {
        gmailQuery = 'has:drive'
      }

      const { gmailSearchMessages } = await import('./gmail')
      const result = await gmailSearchMessages(gmailQuery, 50)
      const msgs = result.messages ?? []
      const structured = msgs.map((m: Record<string, unknown>) => ({
        id: String(m.id ?? ''),
        subject: String(m.subject ?? '(no subject)'),
        from: String(m.from ?? ''),
        date: String(m.date ?? ''),
        snippet: String(m.snippet ?? ''),
      }))
      return {
        reply: `Here are the listed items for **"${query}"** in Gmail.`,
        tool_calls: [],
        action_type: 'gmail_search_results',
        action_data: {
          action_type: 'gmail_search_results',
          query: gmailQuery,
          messages: structured,
          total: msgs.length,
        } as GmailSearchResultsAction,
      }
    }
  }

  // ── Step 2a-gmail-search: intercept natural language Gmail search ─────────────
  // ── Permanently delete trash direct command ──
  if (isGmailConnected() && /empty\s+trash|permanently\s+delete\s+trash/i.test(userMessage)) {
    const { gmailListMessages, gmailBatchDelete } = await import('./gmail')
    const list = await gmailListMessages('trash', 100)
    const ids = (list.messages ?? []).map(m => String(m.id)).filter(Boolean)
    if (ids.length === 0) {
      return { reply: 'Your Trash bin is already empty.', tool_calls: [] }
    }
    await gmailBatchDelete(ids)
    return {
      reply: `Successfully emptied Trash! Permanently deleted **${ids.length} email(s)**.`,
      tool_calls: [],
    }
  }

  const GMAIL_SEARCH_RE = /list\s+|search\s+(gmail|mail|emails?|for\s+emails?)|find\s+(emails?|mail)|look\s+for\s+(emails?|mail)|show\s+(me\s+)?(emails?|mail|messages?)|get\s+(emails?|mail|messages?)|emails?\s+(about|regarding|related\s+to|from|today|yesterday)|mail\s+(about|regarding|related\s+to)|(?:today'?s?|yesterday'?s?)\s+(emails?|mail|messages?)|last\s+\d+\s+(emails?|mail|messages?)|delete\s+|bulk\s+delete\s+/i
  if (isGmailConnected() && GMAIL_SEARCH_RE.test(userMessage)) {
    const count = extractResultCount(userMessage) ?? 50   // fetch up to 50 for pagination
    const query = buildGmailSearchQuery(userMessage)
    const { gmailSearchMessages } = await import('./gmail')
    const result = await gmailSearchMessages(query, count)
    const msgs = result.messages ?? []

    if (!msgs.length) {
      return {
        reply: `No emails found for **\`${query}\`**.`,
        tool_calls: [],
      }
    }

    const structured = msgs.map((m: Record<string, unknown>) => ({
      id: String(m.id ?? ''),
      subject: String(m.subject ?? '(no subject)'),
      from: String(m.from ?? ''),
      date: String(m.date ?? ''),
      snippet: String(m.snippet ?? ''),
    }))

    const isDeleteIntent = /delete|trash/i.test(userMessage)
    const mode = isDeleteIntent ? 'delete' : 'search'

    const label = count !== 15 ? `last ${count}` : `${msgs.length}`
    return {
      reply: isDeleteIntent
        ? `Found **${msgs.length} email(s)** matching \`${query}\` to select for deletion.`
        : `Found **${msgs.length} email(s)** matching \`${query}\`.`,
      tool_calls: [],
      action_type: 'gmail_search_results',
      action_data: {
        action_type: 'gmail_search_results',
        query,
        messages: structured,
        total: msgs.length,
        mode,
      } as GmailSearchResultsAction,
    }
  }

  // ── Step 2a-slack-summary: intercept summary requests ───────────────────────────
  const SLACK_SUMMARY_RE = /(?:summarize?|summary\s+of|give\s+(?:me\s+a?\s+)?summary|create\s+(?:a\s+)?summary|generate\s+(?:a\s+)?summary|make\s+(?:a\s+)?summary|show\s+(?:me\s+)?summary|extract\s+(?:action\s+items?|tasks?|decisions?)|meeting\s+notes?|key\s+(?:points?|highlights?|takeaways?))\s+(?:of\s+|for\s+|from\s+|about\s+)?(?:slack\s+|the\s+)?/i
  if (isSlackConnected() && SLACK_SUMMARY_RE.test(userMessage)) {
    const { parseSummaryQuery, fetchMessagesForSummary, generateSummary } = await import('./slack-summary')
    const summaryQuery = parseSummaryQuery(userMessage)

    const messages = await fetchMessagesForSummary(summaryQuery)

    if (!messages.length) {
      const what = summaryQuery.channelName ? `#${summaryQuery.channelName}` : summaryQuery.timeLabel || 'the requested scope'
      return {
        reply: `No Slack messages found for **${what}**. Try a different channel, time range, or keyword.`,
        tool_calls: [],
      }
    }

    const summary = await generateSummary(messages, summaryQuery)

    const qLabel = [
      summaryQuery.timeLabel,
      summaryQuery.channelName ? `#${summaryQuery.channelName}` : '',
      summaryQuery.username ? `@${summaryQuery.username}` : '',
      summaryQuery.keyword ? `"${summaryQuery.keyword}"` : '',
    ].filter(Boolean).join(' · ') || 'Slack messages'

    return {
      reply: `Here is the **${qLabel}** summary (${messages.length} messages analysed).`,
      tool_calls: [],
      action_type: 'slack_summary',
      action_data: {
        action_type: 'slack_summary',
        summary,
        query_label: qLabel,
      } as SlackSummaryAction,
    }
  }

  // ── Step 2a-slack-create-channel: intercept create/make channel commands ──────────
  // This MUST come before SLACK_DELETE_RE and SLACK_SEARCH_RE because those regexes
  // also match the word "channel" and would swallow create-channel prompts.
  const SLACK_CREATE_CHANNEL_RE = /(?:create|make|set\s+up|start|add|open)\s+(?:a\s+)?(?:new\s+)?(?:slack\s+)?(?:public\s+|private\s+)?(?:channel|chan)\s*(?:(?:named|called|with\s+(?:the\s+)?name)\s+)?(?:#?([a-zA-Z0-9][a-zA-Z0-9_-]*))?/i
  const SLACK_CREATE_CHANNEL_RE2 = /(?:create|make)\s+(?:a\s+)?(?:new\s+)?(?:slack\s+)?#([a-zA-Z0-9][a-zA-Z0-9_-]*)\s*(?:channel)?/i
  if (isSlackConnected() && (SLACK_CREATE_CHANNEL_RE.test(userMessage) || SLACK_CREATE_CHANNEL_RE2.test(userMessage))) {
    const slack = await import('./slack')
    const um = userMessage

    // Extract channel name from the command
    let channelName: string | null = null
    let isPrivate = false

    // Try format 2 first: "create #channel-name"
    const m2 = um.match(SLACK_CREATE_CHANNEL_RE2)
    if (m2?.[1]) {
      channelName = m2[1]
    }

    // Try format 1: "create a channel named channel-name"
    if (!channelName) {
      const m1 = um.match(SLACK_CREATE_CHANNEL_RE)
      if (m1?.[1]) {
        channelName = m1[1]
      }
    }

    // Fallback: extract #channel-name or last meaningful word after "channel"
    if (!channelName) {
      const hashMatch = um.match(/#([a-zA-Z0-9][a-zA-Z0-9_-]*)/)
      if (hashMatch) {
        channelName = hashMatch[1]
      } else {
        // Last resort: grab everything after "channel" keyword, strip common filler
        const afterChannel = um.match(/channel\s+(?:named?\s+|called?\s+|with\s+(?:the\s+)?name\s+)?[#"]?([a-zA-Z0-9][a-zA-Z0-9_\s-]*)/i)
        if (afterChannel) {
          channelName = afterChannel[1].trim().replace(/["\s]+$/, '').replace(/\s+/g, '-')
        }
      }
    }

    // Detect private
    if (/\bprivate\b/i.test(um)) isPrivate = true

    if (!channelName) {
      return {
        reply: 'Please specify a channel name. Example: **"Create a Slack channel named my-new-channel"**',
        tool_calls: [],
      }
    }

    try {
      const result = await slack.slackCreateChannel(channelName, isPrivate)
      if (result.status === 'already_exists') {
        return {
          reply: `The channel **#${result.channel_name}** already exists in your workspace (ID: \`${result.channel_id}\`).`,
          tool_calls: [{
            tool: 'slack',
            function: 'create_channel',
            args: { name: channelName, is_private: isPrivate },
            result,
            error: null,
            executed_at: new Date().toISOString(),
          }],
        }
      }
      return {
        reply: `✅ Successfully created ${result.is_private ? 'private' : 'public'} channel **#${result.channel_name}** (ID: \`${result.channel_id}\`).`,
        tool_calls: [{
          tool: 'slack',
          function: 'create_channel',
          args: { name: channelName, is_private: isPrivate },
          result,
          error: null,
          executed_at: new Date().toISOString(),
        }],
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      return {
        reply: `❌ Failed to create channel **#${channelName}**: ${msg}`,
        tool_calls: [],
      }
    }
  }

  // ── Step 2a-slack-add-remove-user: intercept add/remove user commands ────────
  const SLACK_ADD_USER_RE = /(?:add|invite)\s+(?:user\s+)?@?([a-zA-Z0-9_\-\.]+)\s+to\s+(?:the\s+)?(?:slack\s+)?(?:channel\s+)?#?([a-zA-Z0-9_\-]+)/i
  const SLACK_REMOVE_USER_RE = /(?:remove|kick)\s+(?:user\s+)?@?([a-zA-Z0-9_\-\.]+)\s+from\s+(?:the\s+)?(?:slack\s+)?(?:channel\s+)?#?([a-zA-Z0-9_\-]+)/i

  if (isSlackConnected() && (SLACK_ADD_USER_RE.test(userMessage) || SLACK_REMOVE_USER_RE.test(userMessage))) {
    const slack = await import('./slack')
    const addMatch = userMessage.match(SLACK_ADD_USER_RE)
    const removeMatch = userMessage.match(SLACK_REMOVE_USER_RE)

    if (addMatch) {
      const userName = addMatch[1]
      const channelName = addMatch[2]
      try {
        const result = await slack.slackAddUserToChannel(channelName, userName)
        return {
          reply: `✅ Successfully added user **@${userName}** to **#${channelName}**.`,
          tool_calls: [{
            tool: 'slack',
            function: 'add_user_to_channel',
            args: { channel_id: channelName, user_id: userName },
            result,
            error: null,
            executed_at: new Date().toISOString(),
          }],
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err)
        return {
          reply: `❌ Failed to add user **@${userName}** to **#${channelName}**: ${msg}`,
          tool_calls: [],
        }
      }
    } else if (removeMatch) {
      const userName = removeMatch[1]
      const channelName = removeMatch[2]
      return {
        reply: `Please confirm before I remove **@${userName}** from **#${channelName}**.`,
        tool_calls: [],
        action_type: 'slack_delete',
        action_data: {
          action_type: 'slack_delete',
          kind: 'user_from_channel',
          label: `user @${userName} from #${channelName}`,
          action: 'kick_user_from_channel',
          params: { channel_id: channelName, user_id: userName },
          preview: [`User: @${userName}`, `Channel: #${channelName}`]
        },
      }
    }
  }

  // ── Step 2a-slack-rename: intercept rename channel commands ──────────────────
  // Patterns: "rename #general to #general-discussion"
  //           "rename slack channel general to general-discussion"
  //           "change channel name from #old to #new"
  //           "update channel name #general to general-discussion"
  const SLACK_RENAME_RE = /(?:rename|change\s+(?:the\s+)?(?:channel\s+)?name(?:\s+of)?|update\s+(?:the\s+)?channel\s+name)\s+(?:slack\s+)?(?:channel\s+)?#?([a-zA-Z0-9_-]+)\s+(?:to|as|into)\s+#?([a-zA-Z0-9_-]+)/i
  if (isSlackConnected() && SLACK_RENAME_RE.test(userMessage)) {
    const renameMatch = userMessage.match(SLACK_RENAME_RE)!
    const oldName = renameMatch[1].trim()
    const newName = renameMatch[2].trim()

    const { slackFindChannel, slackRenameChannel } = await import('./slack')

    // Resolve the channel
    const chRes = await slackFindChannel(oldName)
    if (!chRes.found || !chRes.id) {
      return {
        reply: `I couldn't find a Slack channel named **#${oldName}**. Please check the channel name and try again.`,
        tool_calls: [],
      }
    }

    try {
      const result = await slackRenameChannel(chRes.id, newName)
      return {
        reply: `✅ Successfully renamed **#${oldName}** to **#${result.new_name}**.`,
        tool_calls: [{
          tool: 'slack',
          function: 'slack_rename_channel',
          args: { channel_id: chRes.id, new_name: newName },
          result,
          error: null,
          executed_at: new Date().toISOString(),
        }],
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      return {
        reply: `❌ Failed to rename **#${oldName}**: ${msg}`,
        tool_calls: [],
      }
    }
  }

  // ── Step 2a-slack-edit: intercept edit/update commands → show edit card ──────────
  // Patterns: "edit last message in #general to: new text"
  //           "update my last message in #testing-term: new text"
  //           "change last message in #ch: new text"
  //           "edit last message in #ch"  (no new text → open edit card pre-filled)
  const SLACK_EDIT_RE = /(?:edit|update|change|modify|rewrite)\s+(?:my\s+)?(?:last|latest|recent|the\s+last)?\s*(?:slack\s+)?(?:message|msg)\s+(?:in|from|on|at)\s+#?([a-zA-Z0-9_-]+)(?:\s+(?:to|with|as):?\s*(.+))?/i
  if (isSlackConnected() && SLACK_EDIT_RE.test(userMessage)) {
    const editMatch = userMessage.match(SLACK_EDIT_RE)!
    const chRaw = editMatch[1].trim()
    const newText = editMatch[2]?.trim() ?? ''

    const { slackFindChannel, slackGetMessages } = await import('./slack')

    // Resolve channel
    const chRes = await slackFindChannel(chRaw)
    if (!chRes.found || !chRes.id) {
      return {
        reply: `I couldn't find a Slack channel named **#${chRaw}**. Please check the channel name and try again.`,
        tool_calls: [],
      }
    }

    // Fetch last message from that channel
    const hist = await slackGetMessages(chRes.id, 1)
    const msgs = (hist.messages ?? []) as Array<Record<string, unknown>>
    if (!msgs.length || !msgs[0].ts) {
      return {
        reply: `No messages found in **#${chRes.name ?? chRaw}** to edit.`,
        tool_calls: [],
      }
    }

    const lastMsg = msgs[0]
    const currentText = String(lastMsg.text ?? '')
    const ts = String(lastMsg.ts ?? '')

    return {
      reply: `Here is the last message in **#${chRes.name ?? chRaw}**. Edit the text below and confirm to update it in Slack.`,
      tool_calls: [],
      action_type: 'slack_edit',
      action_data: {
        action_type: 'slack_edit',
        channel_id: chRes.id,
        channel_name: chRes.name ?? chRaw,
        ts,
        current_text: currentText,
        new_text: newText || currentText,  // pre-fill with new text if provided, else current
      } as SlackEditAction,
    }
  }

  // ── Step 2a-slack-delete: intercept delete commands → show confirmation card ─────
  const SLACK_DELETE_RE = /(?:delete|remove|clear|purge|trash)\s+(?:the\s+)?(?:last\s+)?(?:\d+\s+)?(?:slack\s+)?(?:message|messages|channel|file|files|reaction|reactions|pin|reminder|scheduled|thread|dm|image|pdf|document|user\s+from|bot|duplicate|old|spam|bulk|attachment|upload)/i
  if (isSlackConnected() && SLACK_DELETE_RE.test(userMessage)) {
    const um = userMessage.toLowerCase()
    const slack = await import('./slack')

    // helper: build a delete action response
    function deleteCard(kind: SlackDeleteAction['kind'], label: string, action: string, params: Record<string, string | number>, preview: string[] = []) {
      return {
        reply: `I found **${label}**. Please confirm before I delete it.`,
        tool_calls: [] as ToolCallRecord[],
        action_type: 'slack_delete',
        action_data: { action_type: 'slack_delete', kind, label, action, params, preview } as SlackDeleteAction,
      }
    }

    // ── Delete last N messages ──────────────────────────────────────────────
    const lastNMatch = um.match(/delete\s+(?:the\s+)?(?:last\s+)?(\d+)?\s*messages?\s+(?:from\s+)?(?:in\s+)?#?([a-z0-9_-]+)?/i)
    if (/delete\s+(?:the\s+)?(?:last\s+)?(?:\d+\s+)?messages?/i.test(um)) {
      const n = parseInt(um.match(/(\d+)\s+messages?/)?.[1] ?? '1')
      const chMatch = userMessage.match(/#([a-zA-Z0-9_-]+)/)
      let channelId = 'general', channelName = 'general'
      if (chMatch) {
        const found = await slack.slackFindChannel(chMatch[1])
        if (found.found) { channelId = found.id!; channelName = found.name! }
        else channelName = chMatch[1]
      }
      // Fetch preview of messages to show
      const hist = await (await import('./slack')).slackGetMessages(channelId, n)
      const preview = (hist.messages ?? []).map((m: Record<string, unknown>) => String(m.text ?? '').slice(0, 60))
      return deleteCard('messages', `last ${n} message(s) in #${channelName}`, 'delete_last_messages', { channel: channelId, count: n }, preview)
    }

    // ── Delete scheduled messages ───────────────────────────────────────────
    if (/scheduled\s+messages?/i.test(um)) {
      const scheduled = await slack.slackListScheduledMessages()
      const preview = scheduled.messages.map(m => m.text.slice(0, 60) ?? '(no text)')
      if (!scheduled.messages.length) return { reply: 'No scheduled messages found to delete.', tool_calls: [] }
      return deleteCard('scheduled', `${scheduled.messages.length} scheduled message(s)`, 'delete_all_scheduled', {}, preview)
    }

    // ── Delete reactions ────────────────────────────────────────────────────
    if (/reactions?/i.test(um)) {
      const chMatch = userMessage.match(/#([a-zA-Z0-9_-]+)/)
      const tsMatch = userMessage.match(/\b(\d{10}\.\d+)\b/)
      if (chMatch && tsMatch) {
        return deleteCard('reactions_all', `all reactions on that message`, 'delete_all_reactions', { channel: chMatch[1], ts: tsMatch[1] })
      }
      return { reply: 'Please specify the channel and message to remove reactions from. Example: "delete reactions from #general message 1234567890.123456"', tool_calls: [] }
    }

    // ── Delete pin ──────────────────────────────────────────────────────────
    if (/pins?/i.test(um)) {
      const chMatch = userMessage.match(/#([a-zA-Z0-9_-]+)/)
      if (chMatch) {
        const ch = await slack.slackFindChannel(chMatch[1])
        const pins = await slack.slackGetPinnedMessages(ch.found ? ch.id! : chMatch[1])
        const preview = (pins.pins as Array<Record<string, unknown>>).map(p => {
          const msg = p.message as Record<string, unknown> ?? {}
          return String(msg.text ?? '').slice(0, 60)
        })
        if (!preview.length) return { reply: `No pinned messages in #${chMatch[1]}.`, tool_calls: [] }
        return deleteCard('pin', `pinned messages in #${chMatch[1]}`, 'delete_pin', { channel: ch.found ? ch.id! : chMatch[1] }, preview)
      }
      return { reply: 'Please specify a channel. Example: "delete pins from #general"', tool_calls: [] }
    }

    // ── Delete files ────────────────────────────────────────────────────────
    if (/files?|images?|pdfs?|documents?|uploads?/i.test(um)) {
      const fileType = /image/i.test(um) ? 'images' : /pdf/i.test(um) ? 'pdfs' : /doc/i.test(um) ? 'docs' : undefined
      const files = await slack.slackListFiles(fileType, 10)
      const preview = files.files.map(f => `${f.type.toUpperCase()} • ${f.name} (${f.size_kb}KB)`)
      if (!files.files.length) return { reply: 'No files found to delete.', tool_calls: [] }
      return deleteCard('files', `${files.files.length} file(s)${fileType ? ` (${fileType})` : ''}`, 'delete_files', { file_type: fileType ?? 'all' }, preview)
    }

    // ── Delete reminder ─────────────────────────────────────────────────────
    if (/reminders?/i.test(um)) {
      const reminders = await slack.slackListReminders()
      const preview = reminders.reminders.map(r => r.text.slice(0, 60))
      if (!reminders.reminders.length) return { reply: 'No reminders found.', tool_calls: [] }
      return deleteCard('reminder', `${reminders.reminders.length} reminder(s)`, 'delete_all_reminders', {}, preview)
    }

    // ── Delete channel ──────────────────────────────────────────────────────
    if (/channels?/i.test(um)) {
      const chMatch = userMessage.match(/#([a-zA-Z0-9_-]+)/)
      if (chMatch) {
        const ch = await slack.slackFindChannel(chMatch[1])
        return deleteCard('channel', `#${chMatch[1]} (will be archived)`, 'delete_channel', { channel_id: ch.found ? ch.id! : chMatch[1] })
      }
      return { reply: 'Please specify a channel. Example: "delete channel #project-test"', tool_calls: [] }
    }

    // ── Remove user from channel ────────────────────────────────────────────
    if (/user|member/i.test(um)) {
      const chMatch = userMessage.match(/#([a-zA-Z0-9_-]+)/)
      const userMatch = userMessage.match(/(?:user|member|remove)\s+@?([a-zA-Z][a-zA-Z0-9._-]{1,30})/i)
      if (chMatch && userMatch) {
        const ch = await slack.slackFindChannel(chMatch[1])
        const user = await slack.slackFindUser(userMatch[1])
        return deleteCard('user_from_channel', `@${userMatch[1]} from #${chMatch[1]}`, 'remove_user', { channel_id: ch.found ? ch.id! : chMatch[1], user_id: user.found ? user.id! : userMatch[1] })
      }
      return { reply: 'Specify a user and channel. Example: "remove user @john from #general"', tool_calls: [] }
    }

    // Fallback if none matched
    return { reply: 'Please be more specific about what to delete. E.g. "delete last message from #general" or "delete scheduled messages".', tool_calls: [] }
  }

  // ── Step 2a-slack-search: intercept ALL Slack search / listing queries ───────────
  const SLACK_SEARCH_RE = new RegExp([
    'search\\s+(?:in\\s+)?slack', 'slack\\s+search', 'find\\s+(?:in\\s+)?slack',
    '(?:list|show|get|find|search|fetch)\\s+(?:me\\s+)?(?:all\\s+)?(?:slack\\s+)?(?:private\\s+|public\\s+|archived\\s+|joined\\s+)?(?:unread\\s+|pinned\\s+|starred\\s+|saved\\s+|scheduled\\s+|deleted\\s+|edited\\s+)?(?:channels?|messages?|chats?|posts?|users?|members?|dms?|files?|images?|pdfs?|documents?|reactions?|reminders?|bots?|admins?|conversations?|threads?|replies?|mentions?|notifications?|workspaces?|groups?)',
    'search\\s+\\S+(?:\\s+in\\s+slack)?',
    '(?:slack\\s+)?(?:unread|pinned|starred|saved|scheduled|archived)\\s+(?:slack\\s+)?(?:messages?|channels?)',
    '(?:any\\s+)?new\\s+(?:slack\\s+)?messages?',
    '(?:show|list|get)\\s+(?:online|offline|all)\\s+(?:slack\\s+)?(?:users?|members?)',
    '(?:slack\\s+)?(?:files?|images?|pdfs?|documents?|uploads?)\\s*(?:shared|uploaded|in\\s+slack)?',
    '(?:slack\\s+)?(?:dms?|direct\\s+messages?|group\\s+dms?)',
    '(?:who\\s+)?mentions?(?:\\s+me)?(?:\\s+in\\s+slack)?',
    'messages?\\s+(?:from|by)\\s+\\w+(?:\\s+in\\s+slack)?',
    'messages?\\s+(?:with|containing|having)\\s+(?:file|image|pdf|link|attachment|reaction)',
    "(?:today'?s?|yesterday'?s?)\\s+(?:slack\\s+)?(?:messages?|chats?|posts?)",
    'last\\s+\\d+\\s+(?:slack\\s+)?(?:messages?|posts?|chats?)',
    '(?:slack\\s+)?messages?\\s+(?:from|about|on|today|yesterday)(?:\\s+in\\s+slack)?',
    '\\w+.*\\bin\\s+slack\\b',
  ].join('|'), 'i')

  // Helper: build table-ready action
  function slackTable(query: string, messages: SlackSearchResultsAction['messages'], label?: string) {
    if (!messages.length) return null
    return {
      reply: `${label ?? `Found **${messages.length}** result(s)`} for \`${query}\`.`,
      tool_calls: [] as ToolCallRecord[],
      action_type: 'slack_search_results',
      action_data: { action_type: 'slack_search_results', query, messages, total: messages.length } as SlackSearchResultsAction,
    }
  }

  if (isSlackConnected() && SLACK_SEARCH_RE.test(userMessage)) {
    const um = userMessage.toLowerCase()
    const slack = await import('./slack')

    // ── 1. Channels ───────────────────────────────────────────────────────────
    if (/(?:list|show|get|search|find)\s+(?:all\s+)?(?:slack\s+)?private\s+channels?|private\s+channels?\s+(?:in\s+slack|list)/i.test(userMessage)) {
      const result = await slack.slackListChannels(200)
      const rows = (result.channels ?? []).filter(c => c.is_private).map(c => ({ ts: '', channel_id: c.id ?? '', channel_name: c.name ?? '', text: `Private • ${c.member_count ?? 0} members ${c.is_member ? '✓ joined' : ''}`, permalink: `https://slack.com/app_redirect?channel=${c.id}`, username: c.topic ?? '' }))
      return slackTable('private channels', rows, `Found **${rows.length}** private channel(s)`) ?? { reply: 'No private channels found.', tool_calls: [] }
    }
    if (/(?:list|show|get|search|find)\s+(?:all\s+)?(?:slack\s+)?public\s+channels?|public\s+channels?\s+(?:in\s+slack|list)/i.test(userMessage)) {
      const result = await slack.slackListChannels(200)
      const rows = (result.channels ?? []).filter(c => !c.is_private).map(c => ({ ts: '', channel_id: c.id ?? '', channel_name: c.name ?? '', text: `Public • ${c.member_count ?? 0} members ${c.is_member ? '✓ joined' : ''}`, permalink: `https://slack.com/app_redirect?channel=${c.id}`, username: c.topic ?? '' }))
      return slackTable('public channels', rows, `Found **${rows.length}** public channel(s)`) ?? { reply: 'No public channels found.', tool_calls: [] }
    }
    if (/archived\s+channels?/i.test(userMessage)) {
      const result = await slack.slackListArchivedChannels()
      const rows = result.channels.map(c => ({ ts: '', channel_id: c.id, channel_name: c.name, text: `Archived • ${c.member_count} members`, permalink: `https://slack.com/app_redirect?channel=${c.id}`, username: c.topic ?? '' }))
      return slackTable('archived channels', rows, `Found **${rows.length}** archived channel(s)`) ?? { reply: 'No archived channels.', tool_calls: [] }
    }
    if (/joined\s+channels?/i.test(userMessage)) {
      const result = await slack.slackListChannels(200)
      const rows = (result.channels ?? []).filter(c => c.is_member).map(c => ({ ts: '', channel_id: c.id ?? '', channel_name: c.name ?? '', text: `${c.is_private ? 'Private' : 'Public'} • ${c.member_count ?? 0} members`, permalink: `https://slack.com/app_redirect?channel=${c.id}`, username: c.topic ?? '' }))
      return slackTable('joined channels', rows, `Found **${rows.length}** joined channel(s)`) ?? { reply: 'No joined channels.', tool_calls: [] }
    }
    if (/(?:list|show|get|search)\s+(?:all\s+)?(?:slack\s+)?channels?|slack\s+channels?(?!\s+message)/i.test(userMessage)) {
      const result = await slack.slackListChannels(200)
      const rows = (result.channels ?? []).map(c => ({ ts: '', channel_id: c.id ?? '', channel_name: c.name ?? '', text: `${c.is_private ? 'Private' : 'Public'} • ${c.member_count ?? 0} members ${c.is_member ? '✓ joined' : ''}`, permalink: `https://slack.com/app_redirect?channel=${c.id}`, username: c.topic ?? '' }))
      return slackTable('channels', rows, `Found **${rows.length}** channel(s)`) ?? { reply: 'No channels found.', tool_calls: [] }
    }

    // ── 2. Users ──────────────────────────────────────────────────────────────
    if (/bots?\s+(?:in\s+slack|list)|(?:list|show|get)\s+(?:slack\s+)?bots?/i.test(userMessage)) {
      const result = await slack.slackListAllUsers('bots')
      const rows = result.users.map(u => ({ ts: '', channel_id: '', channel_name: 'Bot', text: u.name, permalink: '', username: u.username }))
      return slackTable('bots', rows, `Found **${rows.length}** bot(s)`) ?? { reply: 'No bots found.', tool_calls: [] }
    }
    if (/admins?\s+(?:in\s+slack|list)|(?:list|show|get)\s+(?:slack\s+)?admins?/i.test(userMessage)) {
      const result = await slack.slackListAllUsers('admins')
      const rows = result.users.map(u => ({ ts: '', channel_id: '', channel_name: 'Admin', text: u.name, permalink: '', username: u.username }))
      return slackTable('admins', rows, `Found **${rows.length}** admin(s)`) ?? { reply: 'No admins found.', tool_calls: [] }
    }
    if (/online\s+users?|users?\s+online/i.test(userMessage)) {
      const result = await slack.slackListAllUsers('online')
      const rows = result.users.map(u => ({ ts: '', channel_id: '', channel_name: '🟢 Online', text: u.name, permalink: '', username: u.username }))
      return slackTable('online users', rows, `Found **${rows.length}** online user(s)`) ?? { reply: 'No online users found.', tool_calls: [] }
    }
    if (/offline\s+users?|users?\s+offline/i.test(userMessage)) {
      const result = await slack.slackListAllUsers('offline')
      const rows = result.users.map(u => ({ ts: '', channel_id: '', channel_name: '⚫ Offline', text: u.name, permalink: '', username: u.username }))
      return slackTable('offline users', rows, `Found **${rows.length}** offline user(s)`) ?? { reply: 'No offline users.', tool_calls: [] }
    }
    if (/(?:list|show|get|search)\s+(?:all\s+)?(?:slack\s+)?(?:users?|members?|workspace\s+members?)|workspace\s+users?/i.test(userMessage)) {
      const result = await slack.slackListAllUsers('all')
      const rows = result.users.map(u => ({ ts: '', channel_id: '', channel_name: u.is_admin ? '🔑 Admin' : '👤 Member', text: u.name, permalink: '', username: u.username }))
      return slackTable('users', rows, `Found **${rows.length}** workspace user(s)`) ?? { reply: 'No users found.', tool_calls: [] }
    }

    // ── 3. DMs ────────────────────────────────────────────────────────────────
    if (/group\s+dms?|group\s+direct/i.test(userMessage)) {
      const result = await slack.slackListDMs('group')
      const rows = result.dms.map(d => ({ ts: '', channel_id: d.id, channel_name: d.name, text: 'Group DM', permalink: `https://slack.com/app_redirect?channel=${d.id}`, username: '' }))
      return slackTable('group DMs', rows, `Found **${rows.length}** group DM(s)`) ?? { reply: 'No group DMs found.', tool_calls: [] }
    }
    if (/\bdms?\b|direct\s+messages?/i.test(userMessage) && !/send|post|write/i.test(userMessage)) {
      const result = await slack.slackListDMs('dm')
      const rows = result.dms.map(d => ({ ts: '', channel_id: d.id, channel_name: d.name, text: 'Direct Message', permalink: `https://slack.com/app_redirect?channel=${d.id}`, username: '' }))
      return slackTable('DMs', rows, `Found **${rows.length}** DM conversation(s)`) ?? { reply: 'No DMs found.', tool_calls: [] }
    }

    // ── 4. Files ──────────────────────────────────────────────────────────────
    if (/(?:list|show|get|search)\s+(?:all\s+)?(?:slack\s+)?(?:files?|images?|pdfs?|documents?|uploads?)|files?\s+(?:in\s+slack|shared|uploaded)/i.test(userMessage)) {
      const fileType = /image/i.test(um) ? 'images' : /pdf/i.test(um) ? 'pdfs' : /doc/i.test(um) ? 'docs' : undefined
      const result = await slack.slackListFiles(fileType, 20)
      const rows = result.files.map(f => ({ ts: String(f.created), channel_id: '', channel_name: f.type.toUpperCase(), text: f.name, permalink: f.permalink, username: `${f.size_kb}KB`, item_id: f.id }))
      return slackTable('files', rows, `Found **${rows.length}** file(s)`) ?? { reply: 'No files found.', tool_calls: [] }
    }

    // ── 5. Pinned messages ────────────────────────────────────────────────────
    if (/pinned\s+messages?/i.test(userMessage)) {
      const chMatch = userMessage.match(/#([a-zA-Z0-9_-]+)/)
      const chName = chMatch?.[1] ?? 'general'
      const chRes = await slack.slackFindChannel(chName)
      const channel = chRes.found ? chRes.id! : chName
      const result = await slack.slackGetPinnedMessages(channel)
      const rows = (result.pins as Array<Record<string, unknown>>).map(p => {
        const msg = p.message as Record<string, unknown> ?? {}
        return { ts: String(msg.ts ?? ''), channel_id: channel, channel_name: chName, text: String(msg.text ?? ''), permalink: '', username: String(msg.user ?? '') }
      })
      return slackTable('pinned', rows, `Found **${rows.length}** pinned message(s) in #${chName}`) ?? { reply: `No pinned messages in #${chName}.`, tool_calls: [] }
    }

    // ── 6. Starred / saved ────────────────────────────────────────────────────
    if (/starred|saved\s+messages?|has:star/i.test(userMessage)) {
      const result = await slack.slackListStarred(20)
      return slackTable('starred', result.items, `Found **${result.count}** starred message(s)`) ?? { reply: 'No starred messages.', tool_calls: [] }
    }

    // ── 7. Reactions ──────────────────────────────────────────────────────────
    if (/reactions?|emoji\s+reactions?|reacted\s+messages?/i.test(userMessage) && !/send|add|post/i.test(userMessage)) {
      const result = await slack.slackListReactions(20)
      return slackTable('reactions', result.items, `Found **${result.count}** reacted message(s)`) ?? { reply: 'No reacted messages.', tool_calls: [] }
    }

    // ── 8. Scheduled messages ─────────────────────────────────────────────────
    if (/scheduled\s+messages?/i.test(userMessage)) {
      const result = await slack.slackListScheduledMessages()
      // item_id = scheduled message ID (used for deletion), ts = post_at time (used for display)
      const rows = result.messages.map(m => ({ ...m, channel_name: m.channel_id, item_id: m.id }))
      return slackTable('scheduled', rows, `Found **${rows.length}** scheduled message(s)`) ?? { reply: 'No scheduled messages.', tool_calls: [] }
    }

    // ── 9. Reminders ──────────────────────────────────────────────────────────
    if (/reminders?/i.test(userMessage) && !/create|set|add/i.test(userMessage)) {
      const result = await slack.slackListReminders()
      // item_id = reminder ID (used for deletion), ts = scheduled time (display only)
      const rows = result.reminders.map(r => ({ ts: String(r.time), channel_id: '', channel_name: r.done ? '✅ Done' : '⏰ Pending', text: r.text, permalink: '', username: '', item_id: r.id }))
      return slackTable('reminders', rows, `Found **${rows.length}** reminder(s)`) ?? { reply: 'No reminders found.', tool_calls: [] }
    }

    // ── 10. Mentions ──────────────────────────────────────────────────────────
    if (/mentions?(?:\s+me)?|who\s+mentioned\s+me/i.test(userMessage)) {
      const result = await slack.slackGetMentions(20)
      return slackTable('mentions', result.results, `Found **${result.count}** mention(s)`) ?? { reply: 'No mentions found.', tool_calls: [] }
    }

    // ── 11. Messages by specific user ─────────────────────────────────────────
    const byUserMatch = userMessage.match(/messages?\s+(?:from|by)\s+@?([a-zA-Z][a-zA-Z0-9._-]{1,30})/i)
    if (byUserMatch && !/send|post|write/i.test(um)) {
      const result = await slack.slackSearchByUser(byUserMatch[1], 20)
      return slackTable(`from:${byUserMatch[1]}`, result.results, `Found **${result.count}** message(s) from ${byUserMatch[1]}`) ?? { reply: `No messages from ${byUserMatch[1]}.`, tool_calls: [] }
    }

    // ── 12. Messages with attachments / links / reactions ─────────────────────
    if (/messages?\s+with\s+(?:file|attachment)|has\s+attachment/i.test(userMessage)) {
      const result = await slack.slackSearchWithFilter('attachment', 20)
      return slackTable('has:attachment', result.results, `Found **${result.count}** message(s) with attachments`) ?? { reply: 'No messages with attachments.', tool_calls: [] }
    }
    if (/messages?\s+with\s+(?:link|url)|has\s+link/i.test(userMessage)) {
      const result = await slack.slackSearchWithFilter('link', 20)
      return slackTable('has:link', result.results, `Found **${result.count}** message(s) with links`) ?? { reply: 'No messages with links.', tool_calls: [] }
    }
    if (/messages?\s+with\s+reactions?|reacted/i.test(userMessage)) {
      const result = await slack.slackSearchWithFilter('reaction', 20)
      return slackTable('has:reaction', result.results, `Found **${result.count}** message(s) with reactions`) ?? { reply: 'No reacted messages.', tool_calls: [] }
    }

    // ── 13. Unread ────────────────────────────────────────────────────────────
    if (/unread|new\s+messages?/i.test(userMessage)) {
      const result = await slack.slackGetUnreadMessages(20)
      if (result.count === 0) return { reply: 'No unread Slack messages.', tool_calls: [] }
      const rows = result.messages.map(m => ({ ts: m.ts, channel_id: m.channel_id, channel_name: m.channel_name, text: m.text, permalink: '', username: m.user }))
      return slackTable('unread', rows, `Found **${result.count}** unread message(s)`)!
    }

    // ── 14. Keyword / time search (default fallback) ──────────────────────────
    const { query, count } = buildSlackSearchQuery(userMessage)
    const result = await slack.slackSearchMessages(query, count)
    const msgs = result.results ?? []
    if (!msgs.length) return { reply: `No Slack messages found for \`${query}\`.`, tool_calls: [] }
    return slackTable(query, msgs, `Found **${msgs.length}** message(s)`)!
  }

  // ── Step 2a-gmail-llm: intercept LLM-powered Gmail workflows ──────────────────
  if (isGmailConnected()) {
    const m = userMessage.toLowerCase()

    // ── Summarize email ────────────────────────────────────────────────────
    const isSummarize = /summarize?\s+(the\s+)?(last|latest|recent|this)?\s*(email|mail|message|inbox)|email\s+summary/i.test(userMessage)
    if (isSummarize) {
      const { gmailListMessages, gmailReadMessage } = await import('./gmail')
      const list = await gmailListMessages('inbox', 3)
      const msgs = list.messages ?? []
      if (msgs.length === 0) return { reply: 'Your inbox is empty — no emails to summarize.', tool_calls: [] }

      const contents = await Promise.all(
        msgs.slice(0, 3).map(async (m: Record<string, unknown>) => {
          const full = await gmailReadMessage(String(m.id))
          return `From: ${full.from}\nSubject: ${full.subject}\nBody: ${full.body.slice(0, 500)}`
        })
      )
      const groqClient = new Groq({ apiKey: process.env.GROQ_API_KEY })
      const res = await groqClient.chat.completions.create({
        model, temperature: 0.2, max_tokens: 600,
        messages: [{ role: 'user', content: `Summarize these emails in clear bullet points:\n\n${contents.join('\n\n---\n\n')}` }],
      })
      return { reply: `**Email Summary:**\n\n${res.choices[0].message.content}`, tool_calls: [] }
    }

    // ── Extract tasks from emails ──────────────────────────────────────────
    const isExtractTasks = /extract\s+(tasks?|action items?|todos?)\s+(from|in)\s+(email|inbox|mail)|email\s+(tasks?|action items?)/i.test(userMessage)
    if (isExtractTasks) {
      const { gmailListMessages, gmailReadMessage } = await import('./gmail')
      const list = await gmailListMessages('inbox', 5)
      const msgs = list.messages ?? []
      if (msgs.length === 0) return { reply: 'Inbox is empty — no tasks to extract.', tool_calls: [] }

      const contents = await Promise.all(
        msgs.slice(0, 5).map(async (m: Record<string, unknown>) => {
          const full = await gmailReadMessage(String(m.id))
          return `Subject: ${full.subject}\n${full.body.slice(0, 400)}`
        })
      )
      const groqClient = new Groq({ apiKey: process.env.GROQ_API_KEY })
      const res = await groqClient.chat.completions.create({
        model, temperature: 0.2, max_tokens: 600,
        messages: [{ role: 'user', content: `Extract all action items and tasks from these emails. Format each as "- [ ] task":\n\n${contents.join('\n---\n')}` }],
      })
      return { reply: `**Tasks Extracted from Emails:**\n\n${res.choices[0].message.content}`, tool_calls: [] }
    }

    // ── Translate email ────────────────────────────────────────────────────
    const translateMatch = userMessage.match(/translate\s+(the\s+)?(last|latest)?\s*(email|mail)\s+(?:to\s+)?([a-zA-Z]+)/i)
    if (translateMatch) {
      const targetLang = translateMatch[4] ?? 'Hindi'
      const { gmailListMessages, gmailReadMessage } = await import('./gmail')
      const list = await gmailListMessages('inbox', 1)
      const msgs = list.messages ?? []
      if (msgs.length === 0) return { reply: 'No emails found to translate.', tool_calls: [] }
      const full = await gmailReadMessage(String((msgs[0] as Record<string, unknown>).id))
      const groqClient = new Groq({ apiKey: process.env.GROQ_API_KEY })
      const res = await groqClient.chat.completions.create({
        model, temperature: 0.2, max_tokens: 600,
        messages: [{ role: 'user', content: `Translate this email to ${targetLang}:\n\nSubject: ${full.subject}\n\n${full.body.slice(0, 1000)}` }],
      })
      return {
        reply: `**Translated to ${targetLang}:**\n\n${res.choices[0].message.content}\n\n**Original Subject:** ${full.subject}`,
        tool_calls: [],
      }
    }

    // ── Mark all unread as read ────────────────────────────────────────────
    const isMarkAllRead = /mark\s+all\s+(?:emails?\s+as\s+|)(?:read|seen)|mark\s+all\s+unread\s+as\s+read/i.test(m)
    if (isMarkAllRead) {
      const { gmailBatchMarkRead } = await import('./gmail')
      const result = await gmailBatchMarkRead('inbox', 50)
      return {
        reply: `Marked **${(result as { count?: number }).count ?? 0}** emails as read.`,
        tool_calls: [],
      }
    }

    // ── Star important emails ─────────────────────────────────────────────
    const isStarImportant = /star\s+(all\s+)?(the\s+)?important\s+(emails?|messages?)|star\s+(?:my\s+)?(unread|latest)\s+emails?/i.test(m)
    if (isStarImportant) {
      const { gmailSearchMessages, gmailStarMessage } = await import('./gmail')
      const res = await gmailSearchMessages('is:unread is:important', 10)
      const msgs = res.messages ?? []
      if (msgs.length === 0) return { reply: 'No important unread emails found to star.', tool_calls: [] }
      await Promise.all(msgs.map((msg: Record<string, unknown>) => gmailStarMessage(String(msg.id))))
      return { reply: `Starred **${msgs.length}** important email(s).`, tool_calls: [] }
    }

    // ── Open Gmail shortcut ───────────────────────────────────────────────
    const isOpenGmail = /^open\s+gmail|^go\s+to\s+gmail|^launch\s+gmail/i.test(userMessage.trim())
    if (isOpenGmail) {
      const { gmailGetUrl } = await import('./gmail')
      const { url } = gmailGetUrl('inbox')
      return { reply: `Open your Gmail inbox here: [Gmail Inbox](${url})`, tool_calls: [] }
    }

    // ── Categorize emails into work/personal/other ────────────────────────
    const isCategorize = /categori[sz]e?\s+(emails?|inbox|messages?)\s+into|sort\s+emails?\s+by\s+(category|type)/i.test(m)
    if (isCategorize) {
      const { gmailListMessages } = await import('./gmail')
      const list = await gmailListMessages('inbox', 10)
      const msgs = list.messages ?? []
      if (!msgs.length) return { reply: 'Inbox is empty — nothing to categorize.', tool_calls: [] }
      const lines = msgs.map((msg: Record<string, unknown>) =>
        `From: ${msg.from ?? '?'} | Subject: ${String(msg.subject ?? '(no subject)').slice(0, 60)}`
      ).join('\n')
      const groqClient = new Groq({ apiKey: process.env.GROQ_API_KEY })
      const res = await groqClient.chat.completions.create({
        model, temperature: 0.2, max_tokens: 600,
        messages: [{ role: 'user', content: `Categorize each of these emails as Work, Personal, or Other. Show: Category | Subject | From\n\n${lines}` }],
      })
      return { reply: `**Email Categories:**\n\n${res.choices[0].message.content}`, tool_calls: [] }
    }

    // ── Identify urgent / attention-needed emails ─────────────────────────
    const isIdentifyUrgent = /identify\s+(which\s+)?(emails?|messages?)\s+(require|need)\s+(immediate\s+)?attention|urgent\s+emails?|priority\s+emails?/i.test(m)
    if (isIdentifyUrgent) {
      const { gmailListMessages } = await import('./gmail')
      const list = await gmailListMessages('inbox', 10)
      const msgs = list.messages ?? []
      if (!msgs.length) return { reply: 'Inbox is empty.', tool_calls: [] }
      const lines = msgs.map((msg: Record<string, unknown>) =>
        `Subject: ${String(msg.subject ?? '(no subject)').slice(0, 60)} | From: ${msg.from ?? '?'} | Snippet: ${String(msg.snippet ?? '').slice(0, 80)}`
      ).join('\n')
      const groqClient = new Groq({ apiKey: process.env.GROQ_API_KEY })
      const res = await groqClient.chat.completions.create({
        model, temperature: 0.2, max_tokens: 500,
        messages: [{ role: 'user', content: `Identify which emails require immediate attention and briefly explain why.\n\n${lines}` }],
      })
      return { reply: `**Emails Requiring Attention:**\n\n${res.choices[0].message.content}`, tool_calls: [] }
    }

    // ── Rewrite / improve latest draft ────────────────────────────────────
    const isRewriteDraft = /(?:rewrite|improve|make\s+(?:it\s+)?more\s+professional|improve\s+clarity)\s+(?:the\s+)?(latest\s+)?(?:draft|email\s+draft)/i.test(m)
    if (isRewriteDraft) {
      const { gmailListMessages, gmailReadMessage } = await import('./gmail')
      const list = await gmailListMessages('drafts', 1)
      const msgs = list.messages ?? []
      if (!msgs.length) return { reply: 'No drafts found in your Gmail.', tool_calls: [] }
      const draft = await gmailReadMessage(String((msgs[0] as Record<string, unknown>).id))
      const groqClient = new Groq({ apiKey: process.env.GROQ_API_KEY })
      const res = await groqClient.chat.completions.create({
        model, temperature: 0.3, max_tokens: 800,
        messages: [{ role: 'user', content: `Rewrite this email draft to be professional, clear, and well-structured. Keep the original intent:\n\nSubject: ${draft.subject}\n\n${draft.body.slice(0, 1000)}` }],
      })
      return { reply: `**Rewritten Draft:**\n\nSubject: ${draft.subject}\n\n${res.choices[0].message.content}`, tool_calls: [] }
    }

    // ── Short summary of last N emails ────────────────────────────────────
    const summaryNMatch = m.match(/(?:get|show|list)\s+(?:last\s+)?(\d+)\s+emails?\s+.*(?:summary|summarize|short)/i)
    if (summaryNMatch) {
      const n = parseInt(summaryNMatch[1]) || 5
      const { gmailListMessages, gmailReadMessage } = await import('./gmail')
      const list = await gmailListMessages('inbox', n)
      const msgs = list.messages ?? []
      if (!msgs.length) return { reply: 'Inbox is empty.', tool_calls: [] }
      const contents = await Promise.all(msgs.slice(0, n).map(async (msg: Record<string, unknown>) => {
        const full = await gmailReadMessage(String(msg.id))
        return `Subject: ${full.subject} | From: ${full.from} | ${full.body.slice(0, 200)}`
      }))
      const groqClient = new Groq({ apiKey: process.env.GROQ_API_KEY })
      const res = await groqClient.chat.completions.create({
        model, temperature: 0.2, max_tokens: 500,
        messages: [{ role: 'user', content: `Create a short summary of each email (1 line each):\n\n${contents.join('\n---\n')}` }],
      })
      return { reply: `**Summary of ${msgs.length} emails:**\n\n${res.choices[0].message.content}`, tool_calls: [] }
    }

    // ── Last N emails simple format ───────────────────────────────────────
    const simpleNMatch = m.match(/(?:get|show|list)\s+(?:last\s+)?(\d+)\s+emails?\s+(?:from\s+inbox\s+)?(?:in\s+)?simple\s+format/i)
    if (simpleNMatch) {
      const n = parseInt(simpleNMatch[1]) || 3
      const { gmailListMessages } = await import('./gmail')
      const list = await gmailListMessages('inbox', n)
      const msgs = list.messages ?? []
      const lines = msgs.map((msg: Record<string, unknown>, i: number) =>
        `${i + 1}. **${String(msg.subject ?? '(no subject)').slice(0, 50)}** — From: ${String(msg.from ?? '?').slice(0, 40)}`
      ).join('\n')
      return { reply: `**Last ${msgs.length} Inbox Emails:**\n\n${lines}`, tool_calls: [] }
    }

    // ── Get important emails ──────────────────────────────────────────────
    const isImportant = /(?:get|show|list)\s+important\s+emails?\s+(?:from\s+inbox\s+)?(?:and\s+)?(?:list|show)\s+(?:their\s+)?(?:subject|sender)/i.test(m)
    if (isImportant) {
      const { gmailSearchMessages } = await import('./gmail')
      const res = await gmailSearchMessages('is:important', 5)
      const msgs = res.messages ?? []
      const lines = msgs.map((msg: Record<string, unknown>, i: number) =>
        `${i + 1}. **${String(msg.subject ?? '(no subject)').slice(0, 50)}** — From: ${String(msg.from ?? '?').slice(0, 40)}`
      ).join('\n')
      return { reply: `**Important Emails (${msgs.length}):**\n\n${lines}`, tool_calls: [] }
    }
  }

  // ── Step 2a-slack-llm: intercept LLM-powered Slack workflows ─────────────────
  if (isSlackConnected()) {
    const m = userMessage.toLowerCase()

    // ── Summarize conversation ──────────────────────────────────────────────
    const isSummarize = /summarize?\s+(this\s+)?(slack\s+)?(chat|conversation|channel|thread|messages?)|(slack\s+)?(chat|channel|conversation)\s+summary/i.test(userMessage)

    if (isSummarize) {
      // Extract channel name if mentioned
      const chMatch = userMessage.match(/#([a-zA-Z0-9_-]+)/i)
      const chName = chMatch?.[1] ?? null
      const { slackListChannels, slackGetMessages } = await import('./slack')

      let channel = chName
      if (!channel) {
        // Use first joined channel as default
        const { channels } = await slackListChannels(5)
        channel = channels[0]?.id ?? null
      } else {
        // Find channel by name
        const { channels } = await slackListChannels(50)
        const found = channels.find(c => c.name?.toLowerCase() === channel!.toLowerCase())
        channel = found?.id ?? null
      }

      if (channel) {
        const { messages } = await slackGetMessages(channel, 30)
        const text = messages.map(m => `• ${m.text ?? ''}`).join('\n')
        const groqClient = new Groq({ apiKey: process.env.GROQ_API_KEY })
        const res = await groqClient.chat.completions.create({
          model, temperature: 0.2, max_tokens: 600,
          messages: [{ role: 'user', content: `Summarize these Slack messages in 5-8 bullet points:\n${text}` }],
        })
        return { reply: `**Slack Conversation Summary:**\n\n${res.choices[0].message.content}`, tool_calls: [] }
      }
    }

    // ── Extract tasks ──────────────────────────────────────────────────────
    const isExtractTasks = /extract\s+(tasks?|action items?|todos?|to-dos?)\s+(from|in)\s+(this\s+)?(slack|chat|channel|conversation)/i.test(userMessage) ||
      /(slack|channel|chat)\s+(tasks?|action items?|todos?)/i.test(userMessage)

    if (isExtractTasks) {
      const chMatch = userMessage.match(/#([a-zA-Z0-9_-]+)/i)
      const { slackListChannels, slackGetMessages } = await import('./slack')
      let channelId: string | null = chMatch?.[1] ?? null
      if (!channelId) {
        const { channels } = await slackListChannels(5)
        channelId = channels[0]?.id ?? null
      }
      if (channelId) {
        const { messages } = await slackGetMessages(channelId, 30)
        const text = messages.map(msg => msg.text ?? '').join('\n')
        const groqClient = new Groq({ apiKey: process.env.GROQ_API_KEY })
        const res = await groqClient.chat.completions.create({
          model, temperature: 0.2, max_tokens: 600,
          messages: [{ role: 'user', content: `Extract all action items, tasks, and to-dos from these Slack messages. Format each as "- [ ] task description":\n${text}` }],
        })
        return { reply: `**Extracted Tasks from Slack:**\n\n${res.choices[0].message.content}`, tool_calls: [] }
      }
    }

    // ── Translate message ──────────────────────────────────────────────────
    const translateMatch = userMessage.match(/translate\s+(this\s+)?(?:slack\s+)?message\s+(?:to\s+)?([a-zA-Z]+)|translate\s+to\s+([a-zA-Z]+)/i)
    if (translateMatch) {
      const targetLang = (translateMatch[2] ?? translateMatch[3] ?? 'English').trim()
      const chMatch = userMessage.match(/#([a-zA-Z0-9_-]+)/i)
      const { slackListChannels, slackGetMessages } = await import('./slack')
      let channelId: string | null = chMatch?.[1] ?? null
      if (!channelId) {
        const { channels } = await slackListChannels(5)
        channelId = channels[0]?.id ?? null
      }
      if (channelId) {
        const { messages } = await slackGetMessages(channelId, 5)
        const lastMsg = messages[0]?.text ?? ''
        const groqClient = new Groq({ apiKey: process.env.GROQ_API_KEY })
        const res = await groqClient.chat.completions.create({
          model, temperature: 0.2, max_tokens: 400,
          messages: [{ role: 'user', content: `Translate this Slack message to ${targetLang}:\n\n"${lastMsg}"` }],
        })
        return {
          reply: `**Translation to ${targetLang}:**\n\n${res.choices[0].message.content}\n\n**Original:**\n> ${lastMsg}`,
          tool_calls: [],
        }
      }
    }

    // ── Schedule message intent ────────────────────────────────────────────
    const scheduleMatch = userMessage.match(/schedule\s+(?:a\s+)?(?:slack\s+)?message\s+(?:to\s+#?([a-zA-Z0-9_-]+)\s+)?(?:saying\s+)?["']?(.+?)["']?\s+(?:for|at|on|tomorrow)/i)
    if (scheduleMatch) {
      // Fall through to planner — it has the schedule_message tool
    }

  }

  // ── Step 2a0: intercept — "undo delete" → restore last deleted page ──
  if (isNotionConnected() && detectUndoDeleteIntent(userMessage)) {
    const { getLastDeletedPage, clearDeletedPage } = await import('./deleted-pages-store')
    const { notionUnarchivePage } = await import('./notion')
    const deleted = getLastDeletedPage()
    if (!deleted) {
      return {
        reply: 'No recently deleted page found to restore. Pages can only be undone within 24 hours of deletion.',
        tool_calls: [],
      }
    }
    try {
      await notionUnarchivePage(deleted.page_id)
      clearDeletedPage(deleted.page_id)
      return {
        reply: `Page **"${deleted.title}"** has been restored from trash. You can open it or list pages to see it again.`,
        tool_calls: [],
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Restore failed'
      return {
        reply: `Could not restore **"${deleted.title}"**: ${msg}. Try opening Notion trash to restore it manually.`,
        tool_calls: [],
      }
    }
  }

  // ── Step 2d: intercept — Slack send (single OR multi-recipient) ──────────────
  if (isSlackConnected()) {
    const slackIntent = await parseSlackSendIntentLLM(userMessage, model)
    if (slackIntent.isSendIntent && slackIntent.recipients.length > 0) {
      // Resolve all recipients in parallel
      const resolved = (await Promise.all(
        slackIntent.recipients.map(r => resolveSlackRecipient(r))
      )).filter(Boolean) as import('./tone-formatter').SlackRecipient[]

      if (resolved.length === 0) {
        return {
          reply: `I couldn't find any of the recipients: **${slackIntent.recipients.join(', ')}**. Please check the names/channels and try again.`,
          tool_calls: [],
        }
      }

      const { formatSlackDraft: fmtSlack } = await import('./tone-formatter')
      const targetName = resolved[0].name
      const slackDraft = await fmtSlack(slackIntent.content, targetName, model)
      if (slackIntent.tone !== 'friendly') (slackDraft as { tone: string }).tone = slackIntent.tone

      const multiDraft = {
        ...slackDraft,
        channel: resolved[0].id,
        display_name: resolved[0].name,
        is_dm: resolved[0].is_dm,
        recipients: resolved,
      }

      const draftId = `draft_${uuidv4().slice(0, 8)}`
      saveDraft(draftId, multiDraft)

      const recipientList = resolved.map(r => `**${r.name}**`).join(', ')
      const isMulti = resolved.length > 1
      const replyMsg = isMulti
        ? `I've formatted your Slack message for ${recipientList} in *${slackDraft.tone}* tone. Review the draft below — confirm to send to all ${resolved.length} recipient(s).`
        : `I've formatted your Slack message for **${resolved[0].name}** in *${slackDraft.tone}* tone. Review the draft below — confirm to post.`

      return {
        reply: replyMsg,
        tool_calls: [],
        action_type: 'draft_slack',
        action_data: { action_type: 'draft_slack', draft_id: draftId, draft: multiDraft } as DraftAction,
      }
    }
  }

  // ── Step 2a: intercept — "open page" → render Notion page viewer ──
  const openPageTitle = isNotionConnected() ? detectOpenPageIntent(userMessage) : null
  if (openPageTitle) {
    const pageData = await notionOpenPage(openPageTitle)
    if (pageData.page_id) {
      let reply: string
      if (pageData.created) {
        reply = `The page **"${openPageTitle}"** didn't exist in your Notion workspace, so I created it and filled it with sample content. You can edit it using the bar below.`
      } else if (pageData.auto_filled) {
        reply = `Here is the Notion page **"${pageData.title}"** — it was empty, so I auto-generated sample content for you. Use the edit bar below to customise it.`
      } else {
        reply = `Here is the Notion page **"${pageData.title}"**. Use the edit bar below to make changes.`
      }
      return {
        reply,
        tool_calls: [],
        action_type: 'notion_page',
        action_data: {
          action_type: 'notion_page',
          page_id: pageData.page_id,
          title: pageData.title,
          url: pageData.url,
          blocks: pageData.blocks,
          auto_filled: pageData.auto_filled,
          was_empty: pageData.was_empty,
          raw_content: pageData.raw_content,
        } as NotionPageAction,
      }
    }
    // No page at all (edge case) — fall through to normal flow
  }

  // ── Step 2a2: intercept — "list all notion pages" ──────────────────────────
  if (isNotionConnected() && detectListPagesIntent(userMessage)) {
    const result = await notionSearchPages('')
    const pages = result.pages

    if (pages.length === 0) {
      return {
        reply: 'No pages found in your Notion workspace. Make sure you have shared at least one page with the integration.',
        tool_calls: [],
      }
    }

    return {
      reply: `Found **${pages.length} page(s)** in your Notion workspace. Click any page to open it.`,
      tool_calls: [],
      action_type: 'notion_pages_list',
      action_data: {
        action_type: 'notion_pages_list',
        pages: pages.map(p => ({
          id: p.id,
          title: p.title,
          url: p.url ?? undefined,
          last_edited: p.last_edited ?? undefined,
        })),
        total: pages.length,
      } as NotionPagesListAction,
    }
  }

  // ── Step 2b: intercept — Notion edit instruction → draft preview ──
  const isEditIntent = isNotionConnected() && detectNotionEditIntent(userMessage)
  if (isEditIntent) {
    // Priority 1: extract page title directly from the user's command
    const { pageTitle: cmdPageTitle, instruction: editInstruction } = extractPageEditCommand(userMessage)

    // Priority 2: fall back to the last opened page in conversation history
    let resolvedTitle: string | null = cmdPageTitle
    if (!resolvedTitle) {
      const lastPageMsg = [...history].reverse().find(
        m => m.role === 'assistant' && (m.content.includes('Notion page') || m.content.includes('notion page'))
      )
      if (lastPageMsg) {
        const match =
          lastPageMsg.content.match(/\*\*"([^"]+)"\*\*/) ??
          lastPageMsg.content.match(/"([^"]+)"/)
        resolvedTitle = match?.[1] ?? null
      }
    }

    if (resolvedTitle) {
      const searchRes = await notionSearchPages(resolvedTitle)

      // Best-match: prefer pages whose title contains the query
      const ql = resolvedTitle.toLowerCase()
      const page =
        searchRes.pages.find(p => p.title.toLowerCase() === ql) ??
        searchRes.pages.find(p => p.title.toLowerCase().includes(ql)) ??
        searchRes.pages.find(p => ql.includes(p.title.toLowerCase())) ??
        searchRes.pages[0]

      if (page) {
        const { notionGetPageContent } = await import('./notion')
        const content = await notionGetPageContent(page.id)
        const editDraft = await formatNotionEditDraft(
          editInstruction,   // the isolated instruction, not the full message
          page.id,
          page.title,
          content.content,
          model,
        )
        const draftId = `draft_${uuidv4().slice(0, 8)}`
        saveDraft(draftId, editDraft)
        return {
          reply: `Here is a preview of the changes for **"${page.title}"**. Review the draft below — confirm to apply it or reject to discard.`,
          tool_calls: [],
          action_type: 'draft_notion',
          action_data: { action_type: 'draft_notion', draft_id: draftId, draft: editDraft } as DraftAction,
        }
      }

      // Page not found — tell user clearly
      return {
        reply: `I couldn't find a Notion page matching **"${resolvedTitle}"**. Check the exact title and try again, or say "open [page name]" first.`,
        tool_calls: [],
      }
    }
  }

  // ── Step 2c: intercept — Gmail send → tone-formatted draft ──
  const gmailIntent = isGmailConnected() ? detectGmailSendIntent(userMessage) : { isIntent: false, to: null, bodyText: '' }
  if (gmailIntent.isIntent && gmailIntent.to) {
    const contentToFormat = gmailIntent.bodyText.trim() || userMessage
    const toRecipient = Array.isArray(gmailIntent.to) ? gmailIntent.to.join(', ') : gmailIntent.to
    const gmailDraft = await formatGmailDraft(contentToFormat, toRecipient, model)
    const draftId = `draft_${uuidv4().slice(0, 8)}`
    saveDraft(draftId, gmailDraft)
    return {
      reply: `I've formatted your email for **${gmailDraft.to}** in a *${gmailDraft.tone}* tone. Review the draft below and confirm to send, or edit first.`,
      tool_calls: [],
      action_type: 'draft_gmail',
      action_data: { action_type: 'draft_gmail', draft_id: draftId, draft: gmailDraft } as DraftAction,
    }
  }

  // ── Step 2d: intercept — Slack send (single OR multi-recipient) ──────────────
  if (isSlackConnected()) {
    // ── Multi-recipient: "send to #ch1, #ch2 and Vivek: message" ────────────
    const multiParsed = parseMultiRecipientSlack(userMessage)
    if (multiParsed && multiParsed.recipients.length >= 1) {
      // Resolve all recipients in parallel
      const resolved = (await Promise.all(
        multiParsed.recipients.map(r => resolveSlackRecipient(r))
      )).filter(Boolean) as import('./tone-formatter').SlackRecipient[]

      if (resolved.length === 0) {
        return {
          reply: `I couldn't find any of the recipients: **${multiParsed.recipients.join(', ')}**. Please check the names/channels and try again.`,
          tool_calls: [],
        }
      }

      const { formatSlackDraft: fmtSlack } = await import('./tone-formatter')
      const slackDraft = await fmtSlack(multiParsed.content, resolved[0].name, model)
      if (multiParsed.tone !== 'friendly') (slackDraft as { tone: string }).tone = multiParsed.tone

      const multiDraft = {
        ...slackDraft,
        channel: resolved[0].id,
        display_name: resolved[0].name,
        is_dm: resolved[0].is_dm,
        recipients: resolved,
      }

      const draftId = `draft_${uuidv4().slice(0, 8)}`
      saveDraft(draftId, multiDraft)

      const recipientList = resolved.map(r => `**${r.name}**`).join(', ')
      return {
        reply: `I've formatted your Slack message for ${recipientList} in *${slackDraft.tone}* tone. Review the draft below — confirm to send to all ${resolved.length} recipient(s).`,
        tool_calls: [],
        action_type: 'draft_slack',
        action_data: { action_type: 'draft_slack', draft_id: draftId, draft: multiDraft } as DraftAction,
      }
    }

    // ── Single channel send ──────────────────────────────────────────────────
    const slackIntent = detectSlackSendIntent(userMessage)
    if (slackIntent.isIntent && slackIntent.channel) {
      const { formatSlackDraft: fmtSlack } = await import('./tone-formatter')
      const contentToFormat = slackIntent.bodyText.trim() || userMessage
      const slackDraft = await fmtSlack(contentToFormat, slackIntent.channel, model)
      const draftId = `draft_${uuidv4().slice(0, 8)}`
      const single = { ...slackDraft, display_name: `#${slackDraft.channel}`, is_dm: false, recipients: [{ id: slackDraft.channel, name: `#${slackDraft.channel}`, is_dm: false }] }
      saveDraft(draftId, single)
      return {
        reply: `I've formatted your Slack message for **#${slackDraft.channel}** in a *${slackDraft.tone}* tone. Review the draft below — confirm to post or edit first.`,
        tool_calls: [],
        action_type: 'draft_slack',
        action_data: { action_type: 'draft_slack', draft_id: draftId, draft: single } as DraftAction,
      }
    }

    // ── Single DM by name ────────────────────────────────────────────────────
    const isSlackDM = detectSlackDMIntent(userMessage)
    if (isSlackDM) {
      const { recipientName, content, tone: detectedTone } = extractSlackDMParts(userMessage)
      if (recipientName) {
        const { slackListUsers } = await import('./slack')
        const { users } = await slackListUsers(100)
        const ql = recipientName.toLowerCase()
        const matched = users.find(u =>
          (u.real_name ?? '').toLowerCase().includes(ql) ||
          (u.name ?? '').toLowerCase().includes(ql) ||
          ql.split(' ').every(part => (u.real_name ?? '').toLowerCase().includes(part))
        )
        if (!matched) {
          const userList = users.slice(0, 8).map(u => `• ${u.real_name ?? u.name}`).join('\n')
          return { reply: `I couldn't find a Slack user matching **"${recipientName}"**.\n\nAvailable users:\n${userList}`, tool_calls: [] }
        }

        const resolved = await resolveSlackRecipient(matched.real_name ?? matched.name ?? recipientName)
        const { formatSlackDraft: fmtSlack } = await import('./tone-formatter')
        const slackDraft = await fmtSlack(content || userMessage, matched.real_name ?? matched.name ?? 'them', model)
        if (detectedTone !== 'friendly') (slackDraft as { tone: string }).tone = detectedTone

        const dmChannel = resolved?.id ?? matched.id!
        const dmDraft = {
          ...slackDraft,
          channel: dmChannel,
          display_name: matched.real_name ?? matched.name ?? 'User',
          is_dm: true,
          recipients: [{ id: dmChannel, name: matched.real_name ?? matched.name ?? 'User', is_dm: true }],
        }
        const draftId = `draft_${uuidv4().slice(0, 8)}`
        saveDraft(draftId, dmDraft)
        return {
          reply: `I've formatted a DM for **${dmDraft.display_name}** in *${slackDraft.tone}* tone. Review the draft below — confirm to send.`,
          tool_calls: [],
          action_type: 'draft_slack',
          action_data: { action_type: 'draft_slack', draft_id: draftId, draft: dmDraft } as DraftAction,
        }
      }
    }
  }

  // ── Step 3: plan ──
  const plan = await buildPlan(userMessage, connectedServices, recentContext)

  let executionContext = ''
  let toolCallRecords: ToolCallRecord[] = []

  if (plan.tasks.length > 0) {

    // ── Step 4a: missing required inputs → ask user ──
    if (plan.missing_inputs.length > 0) {
      const missing = plan.missing_inputs
        .map(m => {
          const [tool, field] = m.split(':')
          return `**${field}** (for ${tool})`
        })
        .join(', ')

      return {
        reply: `To complete this, I need a bit more information:\n\n${missing}\n\nCould you provide those details?`,
        tool_calls: [],
      }
    }

    // ── Step 4b: approval for destructive actions ──
    if (plan.requires_approval && !userConfirmedDestructive(userMessage)) {
      const destructiveTools = plan.tasks
        .filter(t => t.requires_approval)
        .map(t => `**${t.tool}** — ${t.reason}`)
        .join('\n')

      return {
        reply: `This request includes a destructive action that can't be undone:\n\n${destructiveTools}\n\nReply with "yes, proceed" or repeat your request with explicit action words to confirm.`,
        tool_calls: [],
      }
    }

    // ── Step 5: execute plan ──
    const { results, toolCallRecords: records } = await executePlan(plan)
    toolCallRecords = records

    // ── Step 5b: intercept — notion_get_page_content result → page viewer ──
    const pageContentResult = results.find(
      r => r.tool === 'notion.get_page_content' && r.status === 'done' && r.result
    )
    if (pageContentResult) {
      const res = pageContentResult.result as { page_id: string; content: string }
      if (res.page_id && res.content) {
        // Find the page title from the search result if available
        const searchResult = results.find(r => r.tool === 'notion.search_pages' && r.status === 'done')
        let pageTitle = 'Notion Page'
        let pageUrl = ''
        if (searchResult?.result) {
          const sr = searchResult.result as { pages?: { id: string; title: string; url?: string }[] }
          const match = sr.pages?.find(p => p.id === res.page_id)
          if (match) { pageTitle = match.title; pageUrl = match.url ?? '' }
        }
        // Convert markdown content → UI blocks
        const uiBlocks = markdownToUiBlocks(res.content)
        return {
          reply: `Here is **"${pageTitle}"**. Click any block to edit it directly, or use the prompt bar below for AI-driven changes.`,
          tool_calls: toolCallRecords,
          action_type: 'notion_page',
          action_data: {
            action_type: 'notion_page',
            page_id: res.page_id,
            title: pageTitle,
            url: pageUrl,
            blocks: uiBlocks,
            auto_filled: false,
            was_empty: !res.content.trim(),
            raw_content: res.content,
          } as NotionPageAction,
        }
      }
    }

    // ── Step 6: merge ──
    executionContext = buildResponseContext(plan, results)
  }

  // ── Step 7: generate final natural-language response ──
  const systemPrompt = buildSystemPrompt(toolsStatusLine, executionContext, memorySummary.projects)

  const messages: Groq.Chat.Completions.ChatCompletionMessageParam[] = [
    { role: 'system', content: systemPrompt },
    ...history.map(m => ({ role: m.role as 'user' | 'assistant', content: m.content })),
    { role: 'user', content: userMessage },
  ]

  const response = await groq().chat.completions.create({
    model,
    messages,
    temperature: 0.3,
    max_tokens: 2048,
  })

  const reply = response.choices[0].message.content ?? 'Done.'
  return { reply, tool_calls: toolCallRecords }
}

// ── System prompt builder ─────────────────────────────────────────────────────

function buildSystemPrompt(
  toolsStatus: string,
  executionContext: string,
  projects: { name: string }[],
): string {
  const parts: string[] = [
    'You are a helpful AI assistant with access to Gmail, Slack, and Notion.',
    '',
    `Tool status: ${toolsStatus}`,
  ]

  if (projects.length > 0) {
    parts.push(`Projects: ${projects.map(p => p.name).join(', ')}`)
  }

  if (executionContext) {
    parts.push(
      '',
      '── ACTIONS COMPLETED ──',
      executionContext,
      '',
      'Based on the actions above, write a clear and concise response to the user.',
      'Include any relevant IDs, URLs, or counts from the results.',
      'If something failed, explain what went wrong and what they can try instead.',
    )
  } else {
    parts.push(
      '',
      'No tool actions were performed for this message.',
      'Answer the user helpfully. If they need a tool that is not connected, explain how to connect it.',
    )
  }

  return parts.join('\n')
}

// ── Markdown → NotionBlock[] (client-side, no API call needed) ────────────────

export function markdownToUiBlocks(markdown: string): NotionBlock[] {
  const blocks: NotionBlock[] = []
  const lines = markdown.split('\n')
  let listCounter = 0

  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) continue

    if (trimmed.startsWith('# ')) { blocks.push({ type: 'heading_1', text: trimmed.slice(2) }); listCounter = 0 }
    else if (trimmed.startsWith('## ')) { blocks.push({ type: 'heading_2', text: trimmed.slice(3) }); listCounter = 0 }
    else if (trimmed.startsWith('### ')) { blocks.push({ type: 'heading_3', text: trimmed.slice(4) }); listCounter = 0 }
    else if (trimmed.startsWith('- [x] ')) { blocks.push({ type: 'to_do', text: trimmed.slice(6), checked: true }); listCounter = 0 }
    else if (trimmed.startsWith('- [ ] ')) { blocks.push({ type: 'to_do', text: trimmed.slice(6), checked: false }); listCounter = 0 }
    else if (trimmed.startsWith('>> ')) { blocks.push({ type: 'callout', text: trimmed.slice(3) }); listCounter = 0 }
    else if (trimmed.startsWith('> ')) { blocks.push({ type: 'quote', text: trimmed.slice(2) }); listCounter = 0 }
    else if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) { blocks.push({ type: 'bulleted_list_item', text: trimmed.slice(2) }); listCounter = 0 }
    else if (/^\d+\. /.test(trimmed)) { listCounter++; blocks.push({ type: 'numbered_list_item', text: trimmed.replace(/^\d+\. /, ''), number: listCounter }) }
    else if (trimmed === '---') { blocks.push({ type: 'divider', text: '' }); listCounter = 0 }
    else if (trimmed.startsWith('| ') && trimmed.endsWith('|')) {
      // Table row — collect and batch
      if (blocks.length > 0 && blocks[blocks.length - 1].type === 'table') {
        const cells = trimmed.split('|').slice(1, -1).map(c => c.trim())
        if (!cells.every(c => /^[-:]+$/.test(c))) { // skip separator row
          blocks[blocks.length - 1].rows = [...(blocks[blocks.length - 1].rows ?? []), cells]
        }
      } else {
        const cells = trimmed.split('|').slice(1, -1).map(c => c.trim())
        blocks.push({ type: 'table', text: '', rows: [cells] })
      }
      listCounter = 0
    }
    else { blocks.push({ type: 'paragraph', text: trimmed }); listCounter = 0 }
  }
  return blocks
}

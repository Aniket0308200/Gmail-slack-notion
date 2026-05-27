'use client'

import { Mail, MessageSquare, FileText, ExternalLink, Link2, Copy, Pencil, type LucideIcon } from 'lucide-react'
import ToolResultCard from './ToolResultCard'
import NotionPageViewer from './NotionPageViewer'
import DraftConfirmCard from './DraftConfirmCard'
import NotionPagesListCard from './NotionPagesListCard'
import GmailSearchResultsCard from './GmailSearchResultsCard'
import SlackSearchResultsCard from './SlackSearchResultsCard'
import ConfirmDeleteCard from './ConfirmDeleteCard'
import ConfirmEditCard from './ConfirmEditCard'
import SlackSummaryCard from './SlackSummaryCard'
import type { SummaryResult } from '@/lib/slack-summary'
import type { NotionBlock } from '@/lib/notion'
import type { AnyDraft } from './DraftConfirmCard'
import type { GmailSearchResult } from './GmailSearchResultsCard'
import type { SlackSearchResult } from './SlackSearchResultsCard'

// ── Types ─────────────────────────────────────────────────────────────────────

interface ToolCallRecord {
  tool: string
  function: string
  args: Record<string, unknown>
  result: unknown
  error: string | null
  executed_at: string
}

interface NotionPageActionData {
  action_type: 'notion_page'
  page_id: string
  title: string
  url: string
  blocks: NotionBlock[]
  auto_filled: boolean
  was_empty: boolean
  raw_content?: string
}

interface DraftActionData {
  action_type: 'draft_gmail' | 'draft_slack' | 'draft_notion'
  draft_id: string
  draft: AnyDraft
}

interface NotionPagesListActionData {
  action_type: 'notion_pages_list'
  pages: { id: string; title: string; url?: string; last_edited?: string }[]
  total: number
}

interface GmailSearchResultsActionData {
  action_type: 'gmail_search_results'
  query: string
  messages: GmailSearchResult[]
  total: number
}

interface SlackSearchResultsActionData {
  action_type: 'slack_search_results'
  query: string
  messages: SlackSearchResult[]
  total: number
}

interface SlackDeleteActionData {
  action_type: 'slack_delete'
  kind: string
  label: string
  action: string
  params: Record<string, string | number>
  preview: string[]
}

interface SlackEditActionData {
  action_type:  'slack_edit'
  channel_id:   string
  channel_name: string
  ts:           string
  current_text: string
  new_text:     string
}

interface SlackSummaryActionData {
  action_type: 'slack_summary'
  summary:     SummaryResult
  query_label: string
}

type ActionData = NotionPageActionData | DraftActionData | NotionPagesListActionData | GmailSearchResultsActionData | SlackSearchResultsActionData | SlackDeleteActionData | SlackEditActionData | SlackSummaryActionData | null

export interface Message {
  role: 'user' | 'assistant'
  content: string
  tool_calls?: ToolCallRecord[]
  timestamp?: string
  needs_connection?: string[]
  action_type?: string | null
  action_data?: ActionData
}

// ── Service config ────────────────────────────────────────────────────────────

const SERVICE_META: Record<string, { label: string; Icon: LucideIcon; color: string; bg: string; border: string; href: string; tagline: string }> = {
  gmail:  { label: 'Gmail',  Icon: Mail,          color: 'text-red-400',    bg: 'bg-red-500/10',    border: 'border-red-500/30',    href: '/api/auth/gmail',  tagline: 'Connect to send & read emails' },
  slack:  { label: 'Slack',  Icon: MessageSquare, color: 'text-purple-400', bg: 'bg-purple-500/10', border: 'border-purple-500/30', href: '/api/auth/slack',  tagline: 'Connect to message channels & users' },
  notion: { label: 'Notion', Icon: FileText,      color: 'text-blue-400',   bg: 'bg-blue-500/10',   border: 'border-blue-500/30',   href: '/api/auth/notion', tagline: 'Connect to create & search pages' },
}

// ── Action links extractor ────────────────────────────────────────────────────

interface ActionLink { label: string; url: string; service: string }

function extractActionLinks(toolCalls: ToolCallRecord[]): ActionLink[] {
  const links: ActionLink[] = []

  for (const tc of toolCalls) {
    if (!tc.result || tc.error) continue
    const result = tc.result as Record<string, unknown>
    const service = tc.tool.split('.')[0]

    // Notion page URL
    if (typeof result.url === 'string' && result.url.includes('notion.so')) {
      const title = typeof result.title === 'string' ? result.title.slice(0, 40) : 'Notion page'
      links.push({ label: title, url: result.url, service: 'notion' })
    }

    // Gmail message → inbox link
    if (typeof result.message_id === 'string' && service === 'gmail') {
      const label = typeof result.subject === 'string'
        ? `"${result.subject.slice(0, 35)}"`
        : 'View sent email'
      links.push({
        label,
        url: `https://mail.google.com/mail/u/0/#sent/${result.message_id}`,
        service: 'gmail',
      })
    }

    // Slack message → archive link
    if (result.message_ts && result.channel) {
      const ts = String(result.message_ts).replace('.', '')
      const ch = String(result.channel)
      links.push({
        label: `#${(result.channel_name ?? ch) as string}`,
        url: `https://slack.com/archives/${ch}/p${ts}`,
        service: 'slack',
      })
    }

    // Slack new channel
    if (typeof result.channel_id === 'string' && typeof result.channel_name === 'string' && service === 'slack') {
      links.push({
        label: `#${result.channel_name}`,
        url: `https://slack.com/channels/${result.channel_id}`,
        service: 'slack',
      })
    }

    // Draft confirm link
    if (typeof result.link === 'string') {
      links.push({
        label: (result.link_label as string) ?? 'View result',
        url: result.link,
        service,
      })
    }
  }

  // Deduplicate by URL
  return links.filter((l, i, arr) => arr.findIndex(x => x.url === l.url) === i)
}

// ── Action links bar ──────────────────────────────────────────────────────────

function ActionLinksBar({ toolCalls }: { toolCalls: ToolCallRecord[] }) {
  const links = extractActionLinks(toolCalls)
  if (links.length === 0) return null

  const iconFor = (svc: string) => {
    if (svc === 'gmail')  return <Mail size={11} className="text-red-400 flex-shrink-0" />
    if (svc === 'slack')  return <MessageSquare size={11} className="text-purple-400 flex-shrink-0" />
    if (svc === 'notion') return <FileText size={11} className="text-blue-400 flex-shrink-0" />
    return <Link2 size={11} className="text-text-muted flex-shrink-0" />
  }

  return (
    <div className="flex flex-wrap gap-1.5 mt-2">
      {links.map((link, i) => (
        <a
          key={i}
          href={link.url}
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center gap-1.5 text-[11px] px-2.5 py-1.5 rounded-lg border border-border bg-bg-tertiary hover:border-accent-purple/50 hover:bg-bg-card text-text-secondary hover:text-text-primary transition-all group"
          title={link.url}
        >
          {iconFor(link.service)}
          <span className="max-w-[180px] truncate">{link.label}</span>
          <ExternalLink size={9} className="opacity-50 group-hover:opacity-100 flex-shrink-0 transition-opacity" />
        </a>
      ))}
    </div>
  )
}

// ─────────────────────────────────────────────────────────────────────────────

function ConnectCard({ service }: { service: string }) {
  const meta = SERVICE_META[service]
  if (!meta) return null
  const { label, Icon, color, bg, border, href, tagline } = meta
  return (
    <div className={`flex items-center gap-3 ${bg} border ${border} rounded-xl px-4 py-3`}>
      <div className={`w-8 h-8 rounded-lg ${bg} border ${border} flex items-center justify-center flex-shrink-0`}>
        <Icon size={16} className={color} />
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-sm font-medium text-text-primary">{label} not connected</p>
        <p className="text-[11px] text-text-muted">{tagline}</p>
      </div>
      <a href={href} className={`flex items-center gap-1.5 text-[11px] font-semibold px-3 py-1.5 rounded-lg ${bg} border ${border} ${color} hover:opacity-80 transition-opacity flex-shrink-0`}>
        Connect <ExternalLink size={10} />
      </a>
    </div>
  )
}

// ── Content renderer ──────────────────────────────────────────────────────────

function formatContent(text: string) {
  // Split on code blocks, inline code, bold, italic
  const parts = text.split(/(```[\s\S]*?```|`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*)/g)
  return parts.map((part, i) => {
    if (part.startsWith('```')) {
      const lines = part.slice(3, -3).split('\n')
      const lang = lines[0]
      const code = lines.slice(1).join('\n')
      return (
        <pre key={i} className="bg-bg-primary rounded-lg p-3 my-2 overflow-x-auto text-xs font-mono text-green-300 border border-border">
          {lang && <span className="text-text-muted block mb-1 text-[10px]">{lang}</span>}
          {code}
        </pre>
      )
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return <code key={i} className="bg-bg-primary px-1.5 py-0.5 rounded text-xs font-mono text-purple-300">{part.slice(1, -1)}</code>
    }
    if (part.startsWith('**') && part.endsWith('**')) {
      return <strong key={i} className="text-text-primary font-semibold">{part.slice(2, -2)}</strong>
    }
    if (part.startsWith('*') && part.endsWith('*')) {
      return <em key={i} className="text-text-secondary italic">{part.slice(1, -1)}</em>
    }
    return <span key={i}>{part}</span>
  })
}

// ── MessageBubble ─────────────────────────────────────────────────────────────

interface MessageBubbleProps {
  message: Message
  onEditPage?: (instruction: string, pageId: string, pageTitle: string) => void
  onEditMessage?: (text: string) => void
}

export default function MessageBubble({ message, onEditPage, onEditMessage }: MessageBubbleProps) {
  const isUser = message.role === 'user'

  if (isUser) {
    return (
      <div className="flex justify-end mb-4">
        <div className="max-w-[75%]">
          <div className="bg-accent-purple text-white rounded-2xl rounded-tr-sm px-4 py-3 text-sm leading-relaxed">
            <div>{message.content}</div>
            <div className="flex items-center gap-1.5 mt-2 pt-1 border-t border-white/20 text-white/70 opacity-80 hover:opacity-100 transition-opacity">
              <button
                onClick={() => navigator.clipboard.writeText(message.content)}
                className="flex items-center gap-1 text-[10px] hover:text-white px-1.5 py-0.5 rounded hover:bg-white/10 transition-colors"
                title="Copy message"
              >
                <Copy size={11} /> Copy
              </button>
              <button
                onClick={() => onEditMessage?.(message.content)}
                className="flex items-center gap-1 text-[10px] hover:text-white px-1.5 py-0.5 rounded hover:bg-white/10 transition-colors"
                title="Edit message"
              >
                <Pencil size={11} /> Edit
              </button>
            </div>
          </div>
          {message.timestamp && (
            <p className="text-[10px] text-text-muted mt-1 text-right select-none">
              {new Date(message.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
            </p>
          )}
        </div>
      </div>
    )
  }

  const hasConnectCards = message.needs_connection && message.needs_connection.length > 0

  // ── Draft card ──
  const isDraft = message.action_type === 'draft_gmail' || message.action_type === 'draft_slack' || message.action_type === 'draft_notion'
  const draftData = isDraft ? message.action_data as DraftActionData | null : null

  // ── Notion page viewer ──
  const isNotionPage = message.action_type === 'notion_page'
  const notionPageData = isNotionPage ? message.action_data as NotionPageActionData | null : null

  return (
    <div className="flex gap-3 mb-4">
      <div className="w-7 h-7 rounded-full bg-gradient-to-br from-accent-purple to-blue-500 flex-shrink-0 flex items-center justify-center text-xs font-bold text-white mt-1">
        AI
      </div>
      <div className="flex-1 min-w-0 space-y-3">

        {/* Tool call results */}
        {message.tool_calls && message.tool_calls.length > 0 && (
          <div>
            <p className="text-[10px] text-text-muted uppercase tracking-wide mb-2">
              {message.tool_calls.length} tool{message.tool_calls.length > 1 ? 's' : ''} executed
            </p>
            {message.tool_calls.map((tc, i) => <ToolResultCard key={i} toolCall={tc} />)}
          </div>
        )}

        {/* Connection cards */}
        {hasConnectCards && (
          <div className="space-y-2">
            <p className="text-xs text-text-muted">To do this I need access to:</p>
            {message.needs_connection!.map(svc => <ConnectCard key={svc} service={svc} />)}
          </div>
        )}

        {/* Regular text + action links */}
        {message.content && (
          <div className="bg-bg-card text-text-primary rounded-2xl rounded-tl-sm px-4 py-3 text-sm leading-relaxed relative group">
            {formatContent(message.content)}
            {/* Action links bar — shows clickable links for every tool result */}
            {message.tool_calls && message.tool_calls.length > 0 && (
              <ActionLinksBar toolCalls={message.tool_calls} />
            )}
            {/* Copy and Edit actions */}
            <div className="flex items-center gap-1.5 mt-2 pt-1 border-t border-border/20 text-text-muted opacity-65 hover:opacity-100 transition-opacity">
              <button
                onClick={() => navigator.clipboard.writeText(message.content)}
                className="flex items-center gap-1 text-[10px] hover:text-text-primary px-1.5 py-0.5 rounded hover:bg-bg-tertiary transition-colors"
                title="Copy message"
              >
                <Copy size={11} /> Copy
              </button>
              <button
                onClick={() => onEditMessage?.(message.content)}
                className="flex items-center gap-1 text-[10px] hover:text-text-primary px-1.5 py-0.5 rounded hover:bg-bg-tertiary transition-colors"
                title="Edit message"
              >
                <Pencil size={11} /> Edit
              </button>
            </div>
          </div>
        )}

        {/* Notion page viewer */}
        {isNotionPage && notionPageData && (
          <NotionPageViewer
            pageId={notionPageData.page_id}
            title={notionPageData.title}
            url={notionPageData.url}
            blocks={notionPageData.blocks}
            autoFilled={notionPageData.auto_filled}
            wasEmpty={notionPageData.was_empty}
            rawContent={notionPageData.raw_content}
            onEdit={instruction => onEditPage?.(instruction, notionPageData.page_id, notionPageData.title)}
          />
        )}

        {/* Slack summary card */}
        {message.action_type === 'slack_summary' && message.action_data && (() => {
          const d = message.action_data as SlackSummaryActionData
          return <SlackSummaryCard summary={d.summary} queryLabel={d.query_label} />
        })()}

        {/* Slack edit card — prompt-based editing */}
        {message.action_type === 'slack_edit' && message.action_data && (() => {
          const d = message.action_data as SlackEditActionData
          return (
            <ConfirmEditCard
              target={d}
              onConfirmed={() => {}}
              onCancelled={() => {}}
            />
          )
        })()}

        {/* Slack delete confirmation */}
        {message.action_type === 'slack_delete' && message.action_data && (() => {
          const d = message.action_data as SlackDeleteActionData
          return (
            <ConfirmDeleteCard
              target={{ kind: d.kind as import('./ConfirmDeleteCard').DeleteTarget['kind'], label: d.label, action: d.action, params: d.params, preview: d.preview }}
              onConfirmed={() => {}}
              onCancelled={() => {}}
            />
          )
        })()}

        {/* Slack search results table */}
        {message.action_type === 'slack_search_results' && message.action_data && (
          <SlackSearchResultsCard
            query={(message.action_data as SlackSearchResultsActionData).query}
            messages={(message.action_data as SlackSearchResultsActionData).messages}
            total={(message.action_data as SlackSearchResultsActionData).total}
          />
        )}

        {/* Gmail search results table */}
        {message.action_type === 'gmail_search_results' && message.action_data && (
          <GmailSearchResultsCard
            query={(message.action_data as GmailSearchResultsActionData).query}
            messages={(message.action_data as GmailSearchResultsActionData).messages}
            total={(message.action_data as GmailSearchResultsActionData).total}
            mode={(message.action_data as any).mode}
          />
        )}

        {/* Notion pages list */}
        {message.action_type === 'notion_pages_list' && message.action_data && (
          <NotionPagesListCard
            pages={(message.action_data as NotionPagesListActionData).pages}
            total={(message.action_data as NotionPagesListActionData).total}
            onOpenPage={title => onEditPage?.(`open-page:${title}`, '', title)}
          />
        )}

        {/* Draft confirm card */}
        {isDraft && draftData && (
          <DraftConfirmCard
            draft={draftData.draft}
            draftId={draftData.draft_id}
            onConfirm={async (draftId, editedContent, inlineDraft) => {
              const res = await fetch('/api/draft', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  action: 'confirm',
                  draft_id: draftId,
                  edited_content: editedContent,
                  inline_draft: inlineDraft ?? draftData.draft,
                }),
              })
              const data = await res.json() as { error?: string; result?: Record<string, unknown> }
              if (!res.ok) throw new Error(data.error ?? 'Confirm failed')
              // Return link info so the card can show a clickable result link
              return data.result as import('./DraftConfirmCard').ConfirmResult | undefined
            }}
            onReject={(draftId) => {
              fetch('/api/draft', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'reject', draft_id: draftId }),
              })
            }}
          />
        )}

        {message.timestamp && (
          <p className="text-[10px] text-text-muted">
            {new Date(message.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
          </p>
        )}
      </div>
    </div>
  )
}

'use client'

import { useState } from 'react'
import {
  Check, X, Edit3, Mail, MessageSquare, FileText, Loader2,
  ChevronDown, ChevronUp, Eye, GitCompare, Pencil, AlertCircle, ExternalLink,
} from 'lucide-react'
import type { GmailDraft, SlackDraft, NotionEditDraft } from '@/lib/tone-formatter'

export type AnyDraft = GmailDraft | SlackDraft | NotionEditDraft

export interface ConfirmResult {
  status: string
  link?: string
  link_label?: string
  message_id?: string
  page_id?: string
}

interface DraftConfirmCardProps {
  draft: AnyDraft
  draftId: string
  onConfirm: (draftId: string, editedContent?: string, inlineDraft?: AnyDraft) => Promise<ConfirmResult | void>
  onReject: (draftId: string) => void
}

const TONE_COLORS: Record<string, string> = {
  professional: 'bg-blue-500/20 text-blue-400 border-blue-500/30',
  formal:       'bg-indigo-500/20 text-indigo-400 border-indigo-500/30',
  casual:       'bg-green-500/20 text-green-400 border-green-500/30',
  friendly:     'bg-yellow-500/20 text-yellow-400 border-yellow-500/30',
  urgent:       'bg-red-500/20 text-red-400 border-red-500/30',
}

// ═══════════════════════════════════════════════════════════════════════════
// Markdown → React preview renderer
// ═══════════════════════════════════════════════════════════════════════════

function renderInline(text: string) {
  // Bold **text**, italic *text*, code `text`
  const parts = text.split(/(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g)
  return parts.map((p, i) => {
    if (p.startsWith('**') && p.endsWith('**'))
      return <strong key={i} className="font-semibold text-text-primary">{p.slice(2, -2)}</strong>
    if (p.startsWith('*') && p.endsWith('*') && p.length > 2)
      return <em key={i} className="italic text-text-secondary">{p.slice(1, -1)}</em>
    if (p.startsWith('`') && p.endsWith('`'))
      return <code key={i} className="bg-bg-primary px-1 rounded text-[10px] font-mono text-green-300">{p.slice(1, -1)}</code>
    return <span key={i}>{p}</span>
  })
}

function renderMarkdownPreview(markdown: string): React.ReactNode {
  const lines = markdown.split('\n')
  const elements: React.ReactNode[] = []
  let i = 0

  while (i < lines.length) {
    const raw  = lines[i]
    const line = raw.trim()

    // Table — collect all rows
    if (line.startsWith('|') && line.endsWith('|')) {
      const rows: string[][] = []
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        const cells = lines[i].trim().split('|').slice(1, -1).map(c => c.trim())
        if (!cells.every(c => /^[-:]+$/.test(c))) rows.push(cells)
        i++
      }
      if (rows.length > 0) {
        elements.push(
          <div key={elements.length} className="my-2 overflow-x-auto">
            <table className="text-[11px] border-collapse w-full">
              <thead>
                <tr>{rows[0].map((c, ci) => (
                  <th key={ci} className="text-left px-2 py-1.5 bg-bg-tertiary border border-border text-text-primary font-medium">
                    {renderInline(c)}
                  </th>
                ))}</tr>
              </thead>
              <tbody>
                {rows.slice(1).map((row, ri) => (
                  <tr key={ri} className="hover:bg-bg-tertiary/30 transition-colors">
                    {row.map((c, ci) => (
                      <td key={ci} className="px-2 py-1 border border-border text-text-secondary">
                        {renderInline(c)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      }
      continue
    }

    if (!line) { elements.push(<div key={i} className="h-1.5" />); i++; continue }

    if (line.startsWith('# '))
      elements.push(<h1 key={i} className="text-lg font-bold text-text-primary mt-4 mb-1 pb-1 border-b border-border/40">{renderInline(line.slice(2))}</h1>)
    else if (line.startsWith('## '))
      elements.push(<h2 key={i} className="text-base font-semibold text-text-primary mt-3 mb-1">{renderInline(line.slice(3))}</h2>)
    else if (line.startsWith('### '))
      elements.push(<h3 key={i} className="text-sm font-medium text-text-secondary mt-2 mb-0.5">{renderInline(line.slice(4))}</h3>)
    else if (line.startsWith('- [x] ') || line.startsWith('* [x] '))
      elements.push(<div key={i} className="flex gap-2 text-[11px] text-text-muted line-through my-0.5 ml-2"><span className="text-green-400 flex-shrink-0">☑</span><span>{renderInline(line.slice(6))}</span></div>)
    else if (line.startsWith('- [ ] ') || line.startsWith('* [ ] '))
      elements.push(<div key={i} className="flex gap-2 text-[11px] text-text-secondary my-0.5 ml-2"><span className="text-text-muted flex-shrink-0">☐</span><span>{renderInline(line.slice(6))}</span></div>)
    else if (line.startsWith('>> '))
      elements.push(<div key={i} className="flex gap-2 bg-accent-purple/10 border border-accent-purple/20 rounded px-2 py-1.5 text-[11px] text-text-secondary my-1"><span>💡</span><span>{renderInline(line.slice(3))}</span></div>)
    else if (line.startsWith('> '))
      elements.push(<div key={i} className="border-l-2 border-accent-purple pl-2 text-[11px] text-text-muted italic my-0.5">{renderInline(line.slice(2))}</div>)
    else if (line.match(/^[-*] /))
      elements.push(<div key={i} className="flex gap-2 text-[11px] text-text-secondary my-0.5 ml-2"><span className="text-accent-purple flex-shrink-0">•</span><span>{renderInline(line.slice(2))}</span></div>)
    else if (line.match(/^\d+\. /))
      elements.push(<div key={i} className="flex gap-2 text-[11px] text-text-secondary my-0.5 ml-2"><span className="text-accent-purple font-mono flex-shrink-0 w-4">{line.match(/^\d+/)?.[0]}.</span><span>{renderInline(line.replace(/^\d+\. /, ''))}</span></div>)
    else if (line === '---')
      elements.push(<hr key={i} className="my-2 border-border" />)
    else if (line.startsWith('```'))
      elements.push(<div key={i} className="bg-bg-primary border border-border rounded px-2 py-1.5 text-[10px] font-mono text-green-300 my-1">{line.slice(3) || 'code'}</div>)
    else
      elements.push(<p key={i} className="text-[11px] text-text-secondary my-0.5">{renderInline(line)}</p>)

    i++
  }
  return <>{elements}</>
}

// ═══════════════════════════════════════════════════════════════════════════
// Section-aware diff
// ═══════════════════════════════════════════════════════════════════════════

interface PageSection {
  heading: string
  level: number
  lines: string[]
}

function parseSections(content: string): PageSection[] {
  const lines = content.split('\n')
  const sections: PageSection[] = []
  let current: PageSection = { heading: '(preamble)', level: 0, lines: [] }

  for (const line of lines) {
    const hMatch = line.match(/^(#{1,3})\s+(.+)/)
    if (hMatch) {
      if (current.lines.some(l => l.trim())) sections.push(current)
      current = { heading: hMatch[2].trim(), level: hMatch[1].length, lines: [line] }
    } else {
      current.lines.push(line)
    }
  }
  if (current.lines.some(l => l.trim()) || sections.length === 0) sections.push(current)
  return sections
}

function sectionBodyEqual(a: PageSection, b: PageSection): boolean {
  return a.lines.join('\n').trim() === b.lines.join('\n').trim()
}

// ── Diff renderer ─────────────────────────────────────────────────────────────

function DiffSections({ original, updated }: { original: string; updated: string }) {
  const origSections = parseSections(original)
  const newSections  = parseSections(updated)

  // Match sections by heading, identify changed ones
  const allHeadings = [...new Set([
    ...origSections.map(s => s.heading),
    ...newSections.map(s => s.heading),
  ])]

  const changeCount = allHeadings.filter(h => {
    const o = origSections.find(s => s.heading === h)
    const n = newSections.find(s => s.heading === h)
    if (!o) return true     // added section
    if (!n) return true     // removed section
    return !sectionBodyEqual(o, n)
  }).length

  return (
    <div className="space-y-3">
      <div className="text-[10px] text-text-muted px-1">
        <span className="text-amber-400 font-medium">{changeCount} section(s) changed</span>
        {' · '}unchanged sections shown in grey
      </div>

      {allHeadings.map(heading => {
        const o = origSections.find(s => s.heading === heading)
        const n = newSections.find(s => s.heading === heading)
        const changed = !o || !n || !sectionBodyEqual(o, n)

        if (!changed) {
          // Unchanged — show collapsed
          return (
            <div key={heading} className="text-[10px] text-text-muted px-2 py-1 rounded bg-bg-tertiary/30 border border-border/30">
              <span className="font-mono">{o ? '#'.repeat(o.level) : '##'}</span> {heading}
              <span className="ml-2 text-[9px] opacity-50">— unchanged</span>
            </div>
          )
        }

        // Changed — show before/after
        const origBody = o ? o.lines.slice(1).join('\n') : ''
        const newBody  = n ? n.lines.slice(1).join('\n') : ''

        return (
          <div key={heading} className="rounded-lg border border-amber-500/30 overflow-hidden">
            {/* Section label */}
            <div className="px-3 py-1.5 bg-amber-500/10 border-b border-amber-500/20 flex items-center gap-2">
              <span className="text-[10px] text-amber-400 font-medium">
                {o ? '#'.repeat(o.level) : n ? '#'.repeat(n.level) : '##'} {heading}
              </span>
              {!o && <span className="text-[9px] bg-green-500/20 text-green-400 px-1.5 rounded">NEW</span>}
              {!n && <span className="text-[9px] bg-red-500/20 text-red-400 px-1.5 rounded">REMOVED</span>}
              {o && n && <span className="text-[9px] bg-amber-500/20 text-amber-400 px-1.5 rounded">MODIFIED</span>}
            </div>

            <div className="grid grid-cols-2 divide-x divide-border">
              {/* Before */}
              <div className="bg-red-500/5">
                <div className="px-2 py-1 text-[9px] text-red-400 border-b border-border/30 font-medium">BEFORE</div>
                <div className="px-2 py-2 max-h-48 overflow-y-auto">
                  {origBody.trim()
                    ? <div className="text-[11px] text-red-300/80">{renderMarkdownPreview(origBody)}</div>
                    : <span className="text-[10px] text-text-muted italic">(empty)</span>
                  }
                </div>
              </div>
              {/* After */}
              <div className="bg-green-500/5">
                <div className="px-2 py-1 text-[9px] text-green-400 border-b border-border/30 font-medium">AFTER</div>
                <div className="px-2 py-2 max-h-48 overflow-y-auto">
                  {newBody.trim()
                    ? <div className="text-[11px] text-green-300/80">{renderMarkdownPreview(newBody)}</div>
                    : <span className="text-[10px] text-text-muted italic">(empty)</span>
                  }
                </div>
              </div>
            </div>
          </div>
        )
      })}
    </div>
  )
}

// ═══════════════════════════════════════════════════════════════════════════
// Notion edit draft — 3-tab view
// ═══════════════════════════════════════════════════════════════════════════

function NotionEditDraftView({ draft, onEdit }: { draft: NotionEditDraft; onEdit: (v: string) => void }) {
  const [tab, setTab] = useState<'preview' | 'changes' | 'edit'>('preview')
  const [editValue, setEditValue] = useState(draft.new_content)

  const origSections = parseSections(draft.original_content)
  const newSections  = parseSections(draft.new_content)
  const changedCount = newSections.filter(n => {
    const o = origSections.find(s => s.heading === n.heading)
    return !o || !sectionBodyEqual(o, n)
  }).length + origSections.filter(o => !newSections.find(n => n.heading === o.heading)).length

  const TAB_BTN = (id: typeof tab, label: string, icon: React.ReactNode, badge?: number) => (
    <button
      onClick={() => setTab(id)}
      className={`flex items-center gap-1.5 px-3 py-1.5 text-[11px] rounded-lg border transition-colors ${
        tab === id
          ? 'bg-accent-purple/20 border-accent-purple/40 text-accent-purple'
          : 'border-border text-text-muted hover:text-text-primary hover:border-border/80'
      }`}
    >
      {icon} {label}
      {badge !== undefined && badge > 0 && (
        <span className="ml-1 bg-amber-500/30 text-amber-400 text-[9px] rounded-full px-1.5">{badge}</span>
      )}
    </button>
  )

  return (
    <div className="space-y-3">
      {/* Header */}
      <div className="text-xs bg-bg-tertiary rounded-lg px-3 py-2 space-y-1">
        <div><span className="text-text-muted">Page: </span><span className="text-text-primary font-medium">{draft.page_title}</span></div>
        <div><span className="text-text-muted">Edit: </span><span className="text-text-secondary">{draft.instruction}</span></div>
      </div>

      {/* Tabs */}
      <div className="flex gap-2">
        {TAB_BTN('preview', 'Preview', <Eye size={11} />)}
        {TAB_BTN('changes', 'Changes', <GitCompare size={11} />, changedCount)}
        {TAB_BTN('edit',    'Edit',    <Pencil size={11} />)}
      </div>

      {/* ── Preview tab ── */}
      {tab === 'preview' && (
        <div className="border border-border rounded-lg overflow-hidden">
          <div className="px-3 py-1.5 bg-bg-tertiary border-b border-border flex items-center gap-1.5">
            <Eye size={11} className="text-text-muted" />
            <span className="text-[11px] text-text-muted">How it will look in Notion after applying</span>
          </div>
          <div className="px-4 py-3 max-h-80 overflow-y-auto bg-bg-primary">
            {renderMarkdownPreview(editValue)}
          </div>
        </div>
      )}

      {/* ── Changes tab ── */}
      {tab === 'changes' && (
        <div className="max-h-96 overflow-y-auto pr-1">
          <DiffSections original={draft.original_content} updated={editValue} />
        </div>
      )}

      {/* ── Edit tab ── */}
      {tab === 'edit' && (
        <div className="border border-border rounded-lg overflow-hidden">
          <div className="flex items-center gap-1.5 px-3 py-1.5 bg-bg-tertiary border-b border-border">
            <Pencil size={11} className="text-text-muted" />
            <span className="text-[11px] text-text-muted">Edit markdown directly · changes reflected in Preview and Changes tabs</span>
          </div>
          <textarea
            value={editValue}
            onChange={e => { setEditValue(e.target.value); onEdit(e.target.value) }}
            rows={12}
            className="w-full bg-bg-primary text-text-secondary text-xs leading-relaxed p-3 resize-none focus:outline-none focus:ring-1 focus:ring-accent-purple/50 transition-colors font-mono"
          />
        </div>
      )}
    </div>
  )
}

// ═══════════════════════════════════════════════════════════════════════════
// Gmail draft
// ═══════════════════════════════════════════════════════════════════════════

function GmailDraftView({ draft, onEdit }: { draft: GmailDraft; onEdit: (v: string) => void }) {
  const [expanded, setExpanded] = useState(true)
  const [body, setBody] = useState(draft.body ?? '')

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-[60px_1fr] gap-x-3 gap-y-1.5 text-xs">
        <span className="text-text-muted font-medium pt-0.5">To:</span>
        <span className="text-text-primary font-mono bg-bg-tertiary rounded px-2 py-1">{draft.to}</span>
        <span className="text-text-muted font-medium pt-0.5">Subject:</span>
        <span className="text-text-primary bg-bg-tertiary rounded px-2 py-1">{draft.subject || '(No subject)'}</span>
      </div>
      <div className="border border-border rounded-lg overflow-hidden">
        <button
          onClick={() => setExpanded(e => !e)}
          className="w-full flex items-center justify-between px-3 py-2 text-[11px] text-text-muted bg-bg-tertiary hover:bg-bg-tertiary/80 transition-colors"
        >
          <span>Message body</span>
          {expanded ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
        </button>
        {expanded && (
          <textarea
            value={body}
            onChange={e => { setBody(e.target.value); onEdit(e.target.value) }}
            rows={8}
            className="w-full bg-bg-primary text-text-secondary text-xs leading-relaxed p-3 resize-none focus:outline-none focus:ring-1 focus:ring-accent-purple/50 transition-colors font-mono"
          />
        )}
      </div>
    </div>
  )
}

// ═══════════════════════════════════════════════════════════════════════════
// Slack draft
// ═══════════════════════════════════════════════════════════════════════════

function SlackDraftView({ draft, onEdit }: { draft: SlackDraft; onEdit: (v: string) => void }) {
  const [text, setText] = useState(draft.text ?? '')

  // Use recipients array if present, otherwise fall back to single-recipient display
  const recipients = draft.recipients && draft.recipients.length > 0
    ? draft.recipients
    : [{ id: draft.channel, name: draft.display_name ?? draft.channel, is_dm: draft.is_dm ?? false }]

  const isMulti = recipients.length > 1

  return (
    <div className="space-y-3">
      {/* Recipients */}
      <div className="space-y-1.5">
        <span className="text-[11px] text-text-muted font-medium">
          {isMulti ? `Recipients (${recipients.length}):` : recipients[0].is_dm ? 'DM to:' : 'Channel:'}
        </span>
        <div className="flex flex-wrap gap-1.5">
          {recipients.map((r, i) => (
            <span
              key={i}
              className="inline-flex items-center gap-1 text-[11px] text-accent-purple font-mono bg-bg-tertiary rounded px-2 py-1 border border-border"
            >
              {r.is_dm ? '👤' : '#'} {r.name.replace(/^#/, '')}
            </span>
          ))}
        </div>
        {isMulti && (
          <p className="text-[10px] text-text-muted">
            The same message will be sent to all {recipients.length} recipients simultaneously.
          </p>
        )}
      </div>

      {/* Message editor */}
      <div className="border border-border rounded-lg overflow-hidden">
        <div className="flex items-center gap-1.5 px-3 py-1.5 bg-bg-tertiary border-b border-border">
          <MessageSquare size={11} className="text-text-muted" />
          <span className="text-[11px] text-text-muted">Message preview — edit below</span>
        </div>
        <textarea
          value={text}
          onChange={e => { setText(e.target.value); onEdit(e.target.value) }}
          rows={6}
          className="w-full bg-bg-primary text-text-secondary text-xs leading-relaxed p-3 resize-none focus:outline-none focus:ring-1 focus:ring-accent-purple/50 transition-colors"
        />
      </div>
    </div>
  )
}

// ═══════════════════════════════════════════════════════════════════════════
// Main DraftConfirmCard
// ═══════════════════════════════════════════════════════════════════════════

export default function DraftConfirmCard({ draft, draftId, onConfirm, onReject }: DraftConfirmCardProps) {
  // Pre-fill editedContent from draft so Confirm always sends correct content
  const initialContent =
    draft.kind === 'gmail'       ? draft.body :
    draft.kind === 'slack'       ? draft.text :
    draft.kind === 'notion_edit' ? draft.new_content : ''
  const [editedContent, setEditedContent] = useState<string>(initialContent)
  const [confirming, setConfirming]         = useState(false)
  const [rejected, setRejected]             = useState(false)
  const [confirmed, setConfirmed]           = useState(false)
  const [confirmResult, setConfirmResult]   = useState<ConfirmResult | null>(null)
  const [confirmError, setConfirmError]     = useState<string | null>(null)

  const tone = 'tone' in draft ? draft.tone : undefined

  const slackIsDM = draft.kind === 'slack' &&
    (draft.is_dm || draft.channel.startsWith('U') || draft.channel.startsWith('W'))

  const headerMeta = {
    gmail:       { label: 'Email Draft',        Icon: Mail,          color: 'text-red-400',    border: 'border-red-500/20',    bg: 'bg-red-500/10' },
    slack:       { label: slackIsDM ? `DM Draft — ${draft.kind === 'slack' ? (draft.display_name ?? 'User') : ''}` : 'Slack Draft',
                   Icon: MessageSquare, color: 'text-purple-400', border: 'border-purple-500/20', bg: 'bg-purple-500/10' },
    notion_edit: { label: 'Notion Edit Preview', Icon: FileText,      color: 'text-blue-400',   border: 'border-blue-500/20',   bg: 'bg-blue-500/10' },
  }[draft.kind]

  async function handleConfirm() {
    setConfirming(true)
    setConfirmError(null)
    try {
      const res = await onConfirm(draftId, editedContent, draft)
      setConfirmResult(res ?? null)
      setConfirmed(true)
    } catch (err) {
      setConfirmError(err instanceof Error ? err.message : 'Something went wrong. Please try again.')
    } finally {
      setConfirming(false)
    }
  }

  function handleReject() {
    setRejected(true)
    onReject(draftId)
  }

  if (confirmed) {
    const isMultiSlack = draft.kind === 'slack' && draft.recipients && draft.recipients.length > 1
    const label = draft.kind === 'gmail'
      ? 'Email sent successfully'
      : draft.kind === 'slack'
      ? isMultiSlack
        ? `Sent to ${draft.recipients!.length} recipient(s)`
        : 'Slack message posted'
      : 'Notion page updated'

    // Show per-recipient delivery if multi-send result
    const deliveredList = (confirmResult as Record<string,unknown> | null)?.delivered as string[] | undefined
    const failedList    = (confirmResult as Record<string,unknown> | null)?.failed    as string[] | undefined

    return (
      <div className="bg-green-500/10 border border-green-500/30 rounded-xl px-4 py-3 space-y-2">
        <div className="flex items-center gap-2 text-sm text-green-400">
          <Check size={15} />
          <span>{label}</span>
        </div>
        {/* Multi-recipient delivery report */}
        {deliveredList && deliveredList.length > 0 && (
          <div className="space-y-1">
            {deliveredList.map((name, i) => (
              <div key={i} className="flex items-center gap-1.5 text-[11px] text-green-300">
                <Check size={10} /> Sent to <span className="font-medium">{name}</span>
              </div>
            ))}
            {failedList && failedList.map((name, i) => (
              <div key={i} className="flex items-center gap-1.5 text-[11px] text-red-400">
                <AlertCircle size={10} /> Failed: <span className="font-medium">{name}</span>
              </div>
            ))}
          </div>
        )}
        {confirmResult?.link && (
          <a
            href={confirmResult.link}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-2 text-[12px] bg-green-500/10 hover:bg-green-500/20 border border-green-500/30 rounded-lg px-3 py-2 text-green-300 hover:text-green-200 transition-colors w-fit"
          >
            {draft.kind === 'gmail'       && <Mail size={12} />}
            {draft.kind === 'slack'       && <MessageSquare size={12} />}
            {draft.kind === 'notion_edit' && <FileText size={12} />}
            {confirmResult.link_label ?? 'Open'}
            <ExternalLink size={10} className="opacity-70" />
          </a>
        )}
      </div>
    )
  }

  if (rejected) {
    return (
      <div className="flex items-center gap-2 bg-bg-tertiary border border-border rounded-xl px-4 py-3 text-sm text-text-muted">
        <X size={15} /> Draft discarded — no changes made
      </div>
    )
  }

  return (
    <div className={`rounded-2xl border ${headerMeta.border} bg-bg-card overflow-hidden w-full`}>
      {/* ── Header ── */}
      <div className={`flex items-center justify-between px-4 py-2.5 ${headerMeta.bg} border-b ${headerMeta.border}`}>
        <div className="flex items-center gap-2">
          <headerMeta.Icon size={14} className={headerMeta.color} />
          <span className={`text-sm font-semibold ${headerMeta.color}`}>{headerMeta.label}</span>
          {tone && (
            <span className={`text-[10px] border rounded-full px-2 py-0.5 ${TONE_COLORS[tone] ?? ''}`}>
              {tone}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          <Edit3 size={11} className="text-text-muted" />
          <span className="text-[10px] text-text-muted">Review · edit · confirm</span>
        </div>
      </div>

      {/* ── Original message ── */}
      {'original' in draft && draft.original && (
        <div className="px-4 pt-3">
          <p className="text-[10px] text-text-muted mb-1">Your request:</p>
          <p className="text-xs text-text-muted italic bg-bg-tertiary rounded px-2 py-1.5">&ldquo;{draft.original}&rdquo;</p>
        </div>
      )}

      {/* ── Draft content ── */}
      <div className="px-4 py-3">
        {draft.kind === 'gmail' && (
          <GmailDraftView draft={draft} onEdit={v => setEditedContent(v)} />
        )}
        {draft.kind === 'slack' && (
          <SlackDraftView draft={draft} onEdit={v => setEditedContent(v)} />
        )}
        {draft.kind === 'notion_edit' && (
          <NotionEditDraftView draft={draft} onEdit={v => setEditedContent(v)} />
        )}
      </div>

      {/* ── Action buttons ── */}
      <div className="flex items-center gap-2 px-4 py-3 border-t border-border bg-bg-tertiary/50">
        <button
          onClick={handleConfirm}
          disabled={confirming}
          className="flex items-center gap-1.5 px-4 py-2 bg-green-600 hover:bg-green-500 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-semibold rounded-lg transition-colors"
        >
          {confirming
            ? <><Loader2 size={12} className="animate-spin" /> Applying…</>
            : <><Check size={12} /> Confirm &amp; Apply</>
          }
        </button>
        <button
          onClick={handleReject}
          className="flex items-center gap-1.5 px-4 py-2 bg-bg-tertiary hover:bg-red-900/20 border border-border hover:border-red-500/40 text-text-muted hover:text-red-400 text-xs font-medium rounded-lg transition-colors"
        >
          <X size={12} /> Reject
        </button>
        <span className="text-[10px] text-text-muted ml-auto">
          {draft.kind === 'gmail' && 'Will send via Gmail'}
          {draft.kind === 'slack' && 'Will post to Slack'}
          {draft.kind === 'notion_edit' && 'Will update Notion page'}
        </span>
      </div>

      {/* ── Error feedback ── */}
      {confirmError && (
        <div className="flex items-center gap-2 px-4 py-2.5 bg-red-500/10 border-t border-red-500/20 text-xs text-red-400">
          <AlertCircle size={12} className="flex-shrink-0" />
          <span className="flex-1">{confirmError}</span>
          <button onClick={handleConfirm} className="text-[11px] underline hover:no-underline flex-shrink-0">
            Retry
          </button>
        </div>
      )}
    </div>
  )
}

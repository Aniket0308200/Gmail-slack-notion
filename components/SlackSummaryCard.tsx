'use client'

import { useState } from 'react'
import { MessageSquare, FileText, CheckSquare, Flag, Star, Clock, Brain, Copy, Check, type LucideIcon } from 'lucide-react'
import type { SummaryResult, SummaryFormat } from '@/lib/slack-summary'

interface SlackSummaryCardProps {
  summary:     SummaryResult
  queryLabel:  string
}

// ── Tab configuration ─────────────────────────────────────────────────────────

const TABS: { id: SummaryFormat; label: string; Icon: LucideIcon }[] = [
  { id: 'smart',        label: 'Smart',         Icon: Brain },
  { id: 'bullets',      label: 'Bullets',       Icon: FileText },
  { id: 'paragraph',    label: 'Paragraph',     Icon: MessageSquare },
  { id: 'action_items', label: 'Action Items',  Icon: CheckSquare },
  { id: 'decisions',    label: 'Decisions',     Icon: Flag },
  { id: 'highlights',   label: 'Highlights',    Icon: Star },
]

// ── Simple markdown renderer ──────────────────────────────────────────────────

function renderSummary(text: string) {
  if (!text) return <p className="text-text-muted text-[11px]">Nothing to show.</p>

  const lines = text.split('\n')
  const elements: React.ReactNode[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i].trim()
    if (!line) { i++; continue }

    if (line.startsWith('## ')) {
      elements.push(<h3 key={i} className="text-xs font-semibold text-text-primary mt-3 mb-1 pb-0.5 border-b border-border/40">{line.slice(3)}</h3>)
    } else if (line.startsWith('# ')) {
      elements.push(<h2 key={i} className="text-sm font-bold text-text-primary mt-3 mb-1">{line.slice(2)}</h2>)
    } else if (line.startsWith('**') && line.endsWith('**')) {
      elements.push(<p key={i} className="text-[11px] font-semibold text-text-primary mt-2">{line.slice(2, -2)}</p>)
    } else if (/^[•\-\*]\s/.test(line)) {
      elements.push(
        <div key={i} className="flex gap-2 text-[11px] text-text-secondary my-0.5 ml-1">
          <span className="text-accent-purple flex-shrink-0 mt-0.5">•</span>
          <span dangerouslySetInnerHTML={{ __html: line.replace(/^[•\-\*]\s/, '').replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>') }} />
        </div>
      )
    } else if (/^\d+\.\s/.test(line)) {
      const num = line.match(/^(\d+)\./)?.[1]
      elements.push(
        <div key={i} className="flex gap-2 text-[11px] text-text-secondary my-0.5 ml-1">
          <span className="text-accent-purple font-mono flex-shrink-0 w-4">{num}.</span>
          <span dangerouslySetInnerHTML={{ __html: line.replace(/^\d+\.\s/, '').replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>') }} />
        </div>
      )
    } else {
      elements.push(
        <p key={i} className="text-[11px] text-text-secondary leading-relaxed"
           dangerouslySetInnerHTML={{ __html: line.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/\*(.+?)\*/g, '<em>$1</em>') }} />
      )
    }
    i++
  }
  return <>{elements}</>
}

// ── Main component ────────────────────────────────────────────────────────────

export default function SlackSummaryCard({ summary, queryLabel }: SlackSummaryCardProps) {
  const initialTab: SummaryFormat = summary.format !== 'smart' ? summary.format : 'bullets'
  const [activeTab, setActiveTab] = useState<SummaryFormat>(initialTab)
  const [copied, setCopied]       = useState(false)

  const contentMap: Record<SummaryFormat, string> = {
    smart:        summary.bullets || summary.paragraph,
    paragraph:    summary.paragraph,
    bullets:      summary.bullets,
    action_items: summary.action_items,
    decisions:    summary.decisions,
    highlights:   summary.highlights,
    meeting_notes: summary.paragraph,
    timeline:     summary.paragraph,
    tasks:        summary.action_items,
    sentiment:    summary.paragraph,
  }

  const activeContent = contentMap[activeTab] || summary.bullets

  function copyToClipboard() {
    navigator.clipboard.writeText(activeContent).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    })
  }

  return (
    <div className="rounded-2xl border border-purple-500/20 bg-bg-card overflow-hidden w-full">

      {/* ── Header ── */}
      <div className="flex items-center justify-between px-4 py-2.5 bg-purple-500/10 border-b border-purple-500/20">
        <div className="flex items-center gap-2">
          <Brain size={14} className="text-purple-400" />
          <span className="text-sm font-semibold text-purple-400">Slack Summary</span>
          <span className="text-[10px] bg-purple-500/20 text-purple-300 border border-purple-500/30 rounded-full px-2 py-0.5">
            {summary.message_count} messages
          </span>
        </div>
        <div className="flex items-center gap-2">
          {summary.date_range && (
            <span className="flex items-center gap-1 text-[10px] text-text-muted">
              <Clock size={9} /> {summary.date_range}
            </span>
          )}
          <span className="text-[10px] text-text-muted truncate max-w-[140px]">{queryLabel}</span>
        </div>
      </div>

      {/* ── Format tabs ── */}
      <div className="flex items-center gap-1 px-4 py-2 border-b border-border/50 bg-bg-tertiary/30 overflow-x-auto">
        {TABS.map(({ id, label, Icon }) => (
          <button
            key={id}
            onClick={() => setActiveTab(id)}
            className={`flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10px] border whitespace-nowrap transition-colors flex-shrink-0 ${
              activeTab === id
                ? 'bg-purple-500/20 border-purple-500/40 text-purple-300 font-semibold'
                : 'border-border text-text-muted hover:text-text-primary hover:border-purple-500/30'
            }`}
          >
            <Icon size={9} />
            {label}
          </button>
        ))}

        {/* Copy button */}
        <button
          onClick={copyToClipboard}
          className="ml-auto flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10px] border border-border text-text-muted hover:text-text-primary transition-colors flex-shrink-0"
          title="Copy summary"
        >
          {copied ? <><Check size={9} /> Copied</> : <><Copy size={9} /> Copy</>}
        </button>
      </div>

      {/* ── Summary content ── */}
      <div className="px-4 py-4 max-h-[480px] overflow-y-auto space-y-1">
        {renderSummary(activeContent)}
      </div>

      {/* ── Footer ── */}
      <div className="px-4 py-2 border-t border-border/40 bg-bg-tertiary/20 flex items-center gap-3">
        <span className="text-[10px] text-text-muted">
          {summary.source_label}
        </span>
        <span className="text-[10px] text-text-muted ml-auto">
          AI-generated · always verify important information
        </span>
      </div>
    </div>
  )
}

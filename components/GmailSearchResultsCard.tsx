'use client'

import { useState, Fragment } from 'react'
import { Mail, ExternalLink, Search, ChevronLeft, ChevronRight, Trash2, AlertTriangle, Loader2, CheckCircle } from 'lucide-react'

const PAGE_SIZE = 15

// ── Row-level delete state ─────────────────────────────────────────────────────
type RowDeleteState = 'idle' | 'confirming' | 'deleting' | 'done' | 'error'

function useRowDelete() {
  const [rowStates, setRowStates] = useState<Record<string, RowDeleteState>>({})
  const [errors, setErrors]       = useState<Record<string, string>>({})

  function ask(key: string)   { setRowStates(s => ({ ...s, [key]: 'confirming' })) }
  function cancel(key: string){ setRowStates(s => ({ ...s, [key]: 'idle' })) }

  async function confirm(key: string, messageId: string) {
    setRowStates(s => ({ ...s, [key]: 'deleting' }))
    try {
      const res  = await fetch('/api/gmail/trash', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message_id: messageId }),
      })
      const data = await res.json() as { error?: string }
      if (!res.ok) throw new Error(data.error ?? 'Failed to trash email')
      setRowStates(s => ({ ...s, [key]: 'done' }))
    } catch (err) {
      setErrors(e => ({ ...e, [key]: err instanceof Error ? err.message : 'Failed' }))
      setRowStates(s => ({ ...s, [key]: 'error' }))
    }
  }
  return { rowStates, errors, ask, cancel, confirm }
}

export interface GmailSearchResult {
  id: string
  subject: string
  from: string
  date: string
  snippet?: string
}

interface GmailSearchResultsCardProps {
  query: string
  messages: GmailSearchResult[]
  total: number
}

function gmailLink(id: string) {
  return `https://mail.google.com/mail/u/0/#all/${id}`
}

function shortDate(raw: string) {
  if (!raw) return '—'
  try {
    const d = new Date(raw)
    if (isNaN(d.getTime())) return raw.slice(0, 11)
    return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: '2-digit' })
  } catch { return raw.slice(0, 11) }
}

function shortFrom(raw: string) {
  const nameMatch = raw.match(/^([^<]+?)\s*</)
  if (nameMatch) return nameMatch[1].trim()
  const emailMatch = raw.match(/([a-zA-Z0-9._%+-]+)@/)
  if (emailMatch) return emailMatch[1]
  return raw.slice(0, 25)
}

export default function GmailSearchResultsCard({ query, messages, total }: GmailSearchResultsCardProps) {
  const [page, setPage]   = useState(0)
  const [items, setItems] = useState(messages)
  const { rowStates, errors, ask, cancel, confirm } = useRowDelete()

  const totalPages  = Math.max(1, Math.ceil(items.length / PAGE_SIZE))
  const pageItems   = items.slice(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE)
  const globalStart = page * PAGE_SIZE

  function removeRow(key: string) {
    setItems(prev => prev.filter(m => m.id !== key))
  }

  function pageChips() {
    if (totalPages <= 7) return Array.from({ length: totalPages }, (_, i) => i)
    const around = new Set([0, totalPages - 1, page, page - 1, page + 1].filter(p => p >= 0 && p < totalPages))
    return [...around].sort((a, b) => a - b)
  }

  if (!messages.length) {
    return (
      <div className="rounded-2xl border border-border bg-bg-card overflow-hidden w-full">
        <div className="flex items-center gap-2 px-4 py-3 bg-red-500/10 border-b border-red-500/20">
          <Search size={14} className="text-red-400" />
          <span className="text-sm font-semibold text-red-400">Gmail Search</span>
          <span className="text-[11px] text-text-muted ml-2 font-mono">{query}</span>
        </div>
        <p className="px-4 py-6 text-sm text-text-muted text-center">No emails found for this query.</p>
      </div>
    )
  }

  return (
    <div className="rounded-2xl border border-red-500/20 bg-bg-card overflow-hidden w-full">

      {/* Header */}
      <div className="flex items-center justify-between px-4 py-2.5 bg-red-500/10 border-b border-red-500/20">
        <div className="flex items-center gap-2">
          <Mail size={14} className="text-red-400" />
          <span className="text-sm font-semibold text-red-400">Gmail Search Results</span>
          <span className="text-[10px] bg-red-500/20 text-red-300 border border-red-500/30 rounded-full px-2 py-0.5">
            {messages.length} found
          </span>
        </div>
        <span className="text-[10px] text-text-muted font-mono truncate max-w-[160px]">{query}</span>
      </div>

      {/* Table */}
      <div className="overflow-x-auto">
        <table className="w-full text-[11px]">
          <thead>
            <tr className="border-b border-border bg-bg-tertiary/60">
              <th className="text-left px-3 py-2 text-text-muted font-medium w-6">#</th>
              <th className="text-left px-3 py-2 text-text-muted font-medium">Subject</th>
              <th className="text-left px-3 py-2 text-text-muted font-medium hidden sm:table-cell">From</th>
              <th className="text-left px-3 py-2 text-text-muted font-medium hidden md:table-cell">Date</th>
              <th className="text-right px-3 py-2 text-text-muted font-medium">Open</th>
              <th className="text-center px-3 py-2 text-text-muted font-medium">Delete</th>
            </tr>
          </thead>
          <tbody>
            {pageItems.map((m, i) => {
              const rowKey   = m.id
              const rowState = rowStates[rowKey] ?? 'idle'

              if (rowState === 'done') {
                return (
                  <tr key={rowKey} className="border-b border-border/50 bg-green-500/5">
                    <td colSpan={6} className="px-3 py-2.5">
                      <div className="flex items-center gap-2 text-[11px] text-green-400">
                        <CheckCircle size={12} /> Moved to Trash.
                      </div>
                    </td>
                  </tr>
                )
              }

              if (rowState === 'confirming' || rowState === 'deleting' || rowState === 'error') {
                return (
                  <tr key={rowKey} className="border-b border-border/50 bg-red-500/5">
                    <td colSpan={6} className="px-3 py-3">
                      <div className="flex items-center gap-3 flex-wrap">
                        <AlertTriangle size={13} className="text-red-400 flex-shrink-0" />
                        <span className="text-[11px] text-text-primary">
                          Move <span className="font-medium text-red-300">&ldquo;{(m.subject || '(no subject)').slice(0, 45)}&rdquo;</span> to Trash?
                        </span>
                        {rowState === 'error' && <span className="text-[10px] text-red-400">{errors[rowKey]}</span>}
                        <div className="flex items-center gap-2 ml-auto">
                          <button
                            onClick={() => confirm(rowKey, m.id).then(() => setTimeout(() => removeRow(rowKey), 800))}
                            disabled={rowState === 'deleting'}
                            className="flex items-center gap-1 px-3 py-1 rounded-lg bg-red-600 hover:bg-red-500 disabled:opacity-50 text-white text-[10px] font-semibold transition-colors"
                          >
                            {rowState === 'deleting' ? <><Loader2 size={10} className="animate-spin" /> Moving…</> : <><Trash2 size={10} /> Yes, Trash</>}
                          </button>
                          <button
                            onClick={() => cancel(rowKey)}
                            disabled={rowState === 'deleting'}
                            className="px-3 py-1 rounded-lg border border-border text-text-muted hover:text-text-primary text-[10px] transition-colors"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    </td>
                  </tr>
                )
              }

              return (
                <tr key={rowKey} className="border-b border-border/50 hover:bg-bg-tertiary/30 transition-colors group">
                  <td className="px-3 py-2 text-text-muted">{globalStart + i + 1}</td>
                  <td className="px-3 py-2 max-w-[200px]">
                    <div className="text-text-primary font-medium truncate">{m.subject || '(no subject)'}</div>
                    {m.snippet && (
                      <div className="text-text-muted truncate mt-0.5 text-[10px]">{m.snippet.slice(0, 60)}</div>
                    )}
                  </td>
                  <td className="px-3 py-2 text-text-secondary hidden sm:table-cell truncate max-w-[140px]">
                    {shortFrom(m.from)}
                  </td>
                  <td className="px-3 py-2 text-text-muted hidden md:table-cell whitespace-nowrap">
                    {shortDate(m.date)}
                  </td>
                  <td className="px-3 py-2 text-right">
                    <a
                      href={gmailLink(m.id)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-red-500/10 hover:bg-red-500/20 border border-red-500/20 hover:border-red-500/40 text-red-400 hover:text-red-300 transition-colors"
                      title="Open in Gmail"
                    >
                      <ExternalLink size={10} />
                      <span className="hidden sm:inline">Open</span>
                    </a>
                  </td>
                  <td className="px-2 py-2 text-center">
                    <button
                      onClick={() => ask(rowKey)}
                      title="Move to Trash"
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-red-500/10 hover:bg-red-500/20 border border-red-500/20 hover:border-red-500/40 text-red-400 hover:text-red-300 transition-colors opacity-0 group-hover:opacity-100 focus:opacity-100"
                    >
                      <Trash2 size={10} />
                      <span className="hidden sm:inline text-[10px]">Del</span>
                    </button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {/* Pagination footer */}
      <div className="px-4 py-2.5 border-t border-border bg-bg-tertiary/30 flex items-center justify-between gap-2 flex-wrap">

        {/* Left: count */}
        <span className="text-[10px] text-text-muted whitespace-nowrap">
          Showing <span className="text-text-secondary font-medium">{globalStart + 1}–{Math.min(globalStart + PAGE_SIZE, items.length)}</span> of <span className="text-text-secondary font-medium">{items.length}</span> emails
        </span>

        {/* Centre: pages */}
        {totalPages > 1 && (
          <div className="flex items-center gap-1">
            <button
              onClick={() => setPage(p => Math.max(0, p - 1))}
              disabled={page === 0}
              className="flex items-center gap-0.5 px-2 py-1 rounded-lg text-[10px] border border-border text-text-muted hover:text-text-primary hover:border-red-500/40 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
            >
              <ChevronLeft size={10} /> Prev
            </button>

            {pageChips().map((pg, idx, arr) => (
              <Fragment key={pg}>
                {idx > 0 && arr[idx] - arr[idx - 1] > 1 && (
                  <span className="text-[10px] text-text-muted px-1">…</span>
                )}
                <button
                  onClick={() => setPage(pg)}
                  className={`min-w-[26px] h-6 rounded-lg text-[10px] border transition-colors ${
                    pg === page
                      ? 'bg-red-500/20 border-red-500/50 text-red-300 font-semibold'
                      : 'border-border text-text-muted hover:text-text-primary hover:border-red-500/40'
                  }`}
                >
                  {pg + 1}
                </button>
              </Fragment>
            ))}

            <button
              onClick={() => setPage(p => Math.min(totalPages - 1, p + 1))}
              disabled={page >= totalPages - 1}
              className="flex items-center gap-0.5 px-2 py-1 rounded-lg text-[10px] border border-border text-text-muted hover:text-text-primary hover:border-red-500/40 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
            >
              Next <ChevronRight size={10} />
            </button>
          </div>
        )}

        {/* Right: open in Gmail */}
        <a
          href={`https://mail.google.com/mail/u/0/#search/${encodeURIComponent(query)}`}
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center gap-1 text-[10px] text-red-400 hover:text-red-300 transition-colors whitespace-nowrap"
        >
          View all in Gmail <ExternalLink size={9} />
        </a>
      </div>
    </div>
  )
}

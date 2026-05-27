'use client'

import { useState, Fragment } from 'react'
import {
  Mail, ExternalLink, Search, ChevronLeft, ChevronRight, Trash2,
  AlertTriangle, Loader2, CheckCircle, Star, Archive, Reply, Forward,
  Send, X, Check, Eye
} from 'lucide-react'

const PAGE_SIZE = 15

// ── Row-level delete state ─────────────────────────────────────────────────────
type RowDeleteState = 'idle' | 'confirming' | 'trashing' | 'deleting' | 'done_trash' | 'done_delete' | 'error'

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
  mode?: 'search' | 'list' | 'delete'
}

function gmailLink(id: string) {
  return `https://mail.google.com/mail/u/0/#all/${id}`
}

function formatDateTime(raw: string) {
  if (!raw) return '—'
  try {
    const d = new Date(raw)
    if (isNaN(d.getTime())) return raw.slice(0, 16)
    return d.toLocaleDateString('en-IN', {
      day: 'numeric',
      month: 'short',
      year: '2-digit',
      hour: '2-digit',
      minute: '2-digit'
    })
  } catch { return raw.slice(0, 16) }
}

function shortFrom(raw: string) {
  const nameMatch = raw.match(/^([^<]+?)\s*</)
  if (nameMatch) return nameMatch[1].trim()
  const emailMatch = raw.match(/([a-zA-Z0-9._%+-])@/)
  if (emailMatch) return emailMatch[1]
  const basicMatch = raw.match(/^([^@]+)@/)
  if (basicMatch) return basicMatch[1].trim()
  return raw.slice(0, 25)
}

export default function GmailSearchResultsCard({ query, messages, total, mode = 'search' }: GmailSearchResultsCardProps) {
  const [page, setPage]   = useState(0)
  const [items, setItems] = useState(messages)

  // ── Action States ──
  const [rowStates, setRowStates] = useState<Record<string, RowDeleteState>>({})
  const [errors, setErrors]       = useState<Record<string, string>>({})
  
  const [starredIds, setStarredIds] = useState<Record<string, boolean>>({})
  const [archivedIds, setArchivedIds] = useState<Record<string, boolean>>({})
  const [readIds, setReadIds] = useState<Record<string, boolean>>({})

  // Reply States
  const [replyingToId, setReplyingToId] = useState<string | null>(null)
  const [replyText, setReplyText] = useState('')
  const [replyingStatus, setReplyingStatus] = useState<Record<string, 'idle' | 'sending' | 'success' | 'error'>>({})

  // Forward States
  const [forwardingToId, setForwardingToId] = useState<string | null>(null)
  const [forwardEmail, setForwardEmail] = useState('')
  const [forwardNote, setForwardNote] = useState('')
  const [forwardingStatus, setForwardingStatus] = useState<Record<string, 'idle' | 'sending' | 'success' | 'error'>>({})

  // Bulk Actions State
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [bulkState, setBulkState] = useState<'idle' | 'confirming' | 'trashing' | 'deleting' | 'success' | 'error'>('idle')
  const [bulkError, setBulkError] = useState<string | null>(null)

  // Row Delete Methods
  function askDelete(key: string)   { setRowStates(s => ({ ...s, [key]: 'confirming' })) }
  function cancelDelete(key: string){ setRowStates(s => ({ ...s, [key]: 'idle' })) }

  async function trashIndividual(key: string, messageId: string) {
    setRowStates(s => ({ ...s, [key]: 'trashing' }))
    try {
      const res  = await fetch('/api/gmail/trash', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message_id: messageId }),
      })
      const data = await res.json() as { error?: string }
      if (!res.ok) throw new Error(data.error ?? 'Failed to trash email')
      setRowStates(s => ({ ...s, [key]: 'done_trash' }))
      setTimeout(() => removeRow(key), 1200)
    } catch (err) {
      setErrors(e => ({ ...e, [key]: err instanceof Error ? err.message : 'Failed' }))
      setRowStates(s => ({ ...s, [key]: 'error' }))
    }
  }

  async function deleteIndividual(key: string, messageId: string) {
    setRowStates(s => ({ ...s, [key]: 'deleting' }))
    try {
      const res  = await fetch('/api/gmail/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message_id: messageId }),
      })
      const data = await res.json() as { error?: string }
      if (!res.ok) throw new Error(data.error ?? 'Failed to delete email permanently')
      setRowStates(s => ({ ...s, [key]: 'done_delete' }))
      setTimeout(() => removeRow(key), 1200)
    } catch (err) {
      setErrors(e => ({ ...e, [key]: err instanceof Error ? err.message : 'Failed' }))
      setRowStates(s => ({ ...s, [key]: 'error' }))
    }
  }

  // Bulk operations
  async function trashBulk() {
    setBulkState('trashing')
    setBulkError(null)
    try {
      const res = await fetch('/api/gmail/trash', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message_ids: selectedIds }),
      })
      const data = await res.json() as { error?: string; count?: number }
      if (!res.ok) throw new Error(data.error ?? 'Bulk trashing failed')
      setBulkState('success')
      setItems(prev => prev.filter(item => !selectedIds.includes(item.id)))
      setSelectedIds([])
      setBulkState('idle')
    } catch (err) {
      setBulkError(err instanceof Error ? err.message : 'Bulk trashing failed')
      setBulkState('error')
    }
  }

  async function deleteBulk() {
    setBulkState('deleting')
    setBulkError(null)
    try {
      const res = await fetch('/api/gmail/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message_ids: selectedIds }),
      })
      const data = await res.json() as { error?: string; count?: number }
      if (!res.ok) throw new Error(data.error ?? 'Bulk permanent deletion failed')
      setBulkState('success')
      setItems(prev => prev.filter(item => !selectedIds.includes(item.id)))
      setSelectedIds([])
      setBulkState('idle')
    } catch (err) {
      setBulkError(err instanceof Error ? err.message : 'Bulk permanent deletion failed')
      setBulkState('error')
    }
  }

  // Star / Favorite Action
  async function toggleStar(messageId: string) {
    const isCurrentlyStarred = !!starredIds[messageId]
    const nextStarredState = !isCurrentlyStarred

    setStarredIds(prev => ({ ...prev, [messageId]: nextStarredState }))

    try {
      const res = await fetch('/api/gmail/star', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message_id: messageId,
          action: nextStarredState ? 'star' : 'unstar'
        })
      })
      if (!res.ok) throw new Error('Failed to update star state')
    } catch (err) {
      setStarredIds(prev => ({ ...prev, [messageId]: isCurrentlyStarred }))
    }
  }

  // Archive Action
  async function handleArchive(messageId: string) {
    try {
      const res = await fetch('/api/gmail/archive', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message_id: messageId })
      })
      if (!res.ok) throw new Error('Failed to archive')
      setArchivedIds(prev => ({ ...prev, [messageId]: true }))
      setTimeout(() => removeRow(messageId), 1000)
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Failed to archive email')
    }
  }

  // Reply Action
  async function submitReply(messageId: string) {
    if (!replyText.trim()) return
    setReplyingStatus(prev => ({ ...prev, [messageId]: 'sending' }))
    try {
      const res = await fetch('/api/gmail/reply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message_id: messageId, body: replyText })
      })
      if (!res.ok) throw new Error('Failed to reply')
      setReplyingStatus(prev => ({ ...prev, [messageId]: 'success' }))
      setReplyText('')
      setTimeout(() => {
        setReplyingToId(null)
        setReplyingStatus(prev => ({ ...prev, [messageId]: 'idle' }))
      }, 1500)
    } catch (err) {
      setReplyingStatus(prev => ({ ...prev, [messageId]: 'error' }))
    }
  }

  // Forward Action
  async function submitForward(messageId: string) {
    if (!forwardEmail.trim()) return
    setForwardingStatus(prev => ({ ...prev, [messageId]: 'sending' }))
    try {
      const res = await fetch('/api/gmail/forward', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message_id: messageId, to: forwardEmail, note: forwardNote })
      })
      if (!res.ok) throw new Error('Failed to forward')
      setForwardingStatus(prev => ({ ...prev, [messageId]: 'success' }))
      setForwardEmail('')
      setForwardNote('')
      setTimeout(() => {
        setForwardingToId(null)
        setForwardingStatus(prev => ({ ...prev, [messageId]: 'idle' }))
      }, 1500)
    } catch (err) {
      setForwardingStatus(prev => ({ ...prev, [messageId]: 'error' }))
    }
  }

  // Read State Toggle
  async function toggleRead(messageId: string) {
    const isCurrentlyRead = !!readIds[messageId]
    const nextReadState = !isCurrentlyRead
    setReadIds(prev => ({ ...prev, [messageId]: nextReadState }))
    try {
      await fetch('/api/gmail/mark_read', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message_id: messageId,
          action: nextReadState ? 'read' : 'unread'
        })
      })
    } catch (err) {
      setReadIds(prev => ({ ...prev, [messageId]: isCurrentlyRead }))
    }
  }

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

  const isList = mode === 'list'
  const isDelete = mode === 'delete'
  const columnCount = isDelete ? 6 : 7 // Delete mode has no star column

  return (
    <div className={`rounded-2xl border bg-bg-card overflow-hidden w-full shadow-lg ${
      isDelete ? 'border-amber-500/20 shadow-amber-500/5' : isList ? 'border-blue-500/20 shadow-blue-500/5' : 'border-red-500/20 shadow-red-500/5'
    }`}>

      {/* Header */}
      <div className={`flex items-center justify-between px-4 py-3 border-b ${
        isDelete
          ? 'bg-gradient-to-r from-amber-500/10 to-amber-500/5 border-amber-500/20'
          : isList
          ? 'bg-gradient-to-r from-blue-500/10 to-blue-500/5 border-blue-500/20'
          : 'bg-gradient-to-r from-red-500/10 to-red-500/5 border-red-500/20'
      }`}>
        <div className="flex items-center gap-2">
          <Mail size={16} className={`${isDelete ? 'text-amber-400' : isList ? 'text-blue-400' : 'text-red-400 animate-pulse'}`} />
          <span className={`text-sm font-bold tracking-wide uppercase ${isDelete ? 'text-amber-400' : isList ? 'text-blue-400' : 'text-red-400'}`}>
            {isDelete ? 'Gmail Bulk Deletion Review' : isList ? 'Gmail Folder List' : 'Gmail Inbox Search'}
          </span>
          <span className={`text-[10px] border rounded-full px-2 py-0.5 font-semibold ${
            isDelete
              ? 'bg-amber-500/20 text-amber-300 border-amber-500/30'
              : isList
              ? 'bg-blue-500/20 text-blue-300 border-blue-500/30'
              : 'bg-red-500/20 text-red-300 border-red-500/30'
          }`}>
            {items.length} {isDelete ? 'to delete' : isList ? 'listed' : 'matches'}
          </span>
        </div>
        <span className="text-[10px] text-text-muted font-mono bg-bg-tertiary px-2.5 py-1 rounded-md border border-border max-w-[200px] truncate">{query}</span>
      </div>

      {/* Bulk Actions Panel */}
      {isDelete && selectedIds.length > 0 && (
        <div className="flex flex-col gap-2.5 px-4 py-3 bg-amber-500/10 border-b border-amber-500/20 transition-all duration-300">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <span className="text-xs font-semibold text-amber-400">
              Selected <span className="font-mono text-xs bg-amber-500/20 px-2 py-0.5 rounded-md text-amber-300 font-bold">{selectedIds.length}</span> email(s) for bulk actions
            </span>
            {bulkState === 'idle' && (
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setBulkState('confirming')}
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-red-600 hover:bg-red-500 text-white font-bold text-xs rounded-xl transition-colors shadow-md shadow-red-950/20"
                >
                  <Trash2 size={12} /> Bulk Delete Selected...
                </button>
                <button
                  onClick={() => setSelectedIds([])}
                  className="px-3 py-1.5 border border-border hover:border-text-primary text-text-muted hover:text-text-primary text-xs rounded-xl transition-colors bg-bg-card"
                >
                  Deselect All
                </button>
              </div>
            )}
          </div>

          {bulkState !== 'idle' && (
            <div className="p-3 bg-bg-card rounded-xl border border-red-500/20 flex flex-col gap-2.5 max-w-xl mx-auto shadow-inner w-full mt-1">
              <div className="flex items-center gap-2 text-xs font-bold text-red-400">
                <AlertTriangle size={14} className="animate-bounce" />
                <span>Confirm bulk actions on {selectedIds.length} emails?</span>
              </div>
              {bulkError && <p className="text-[11px] text-red-400">{bulkError}</p>}
              <div className="flex items-center gap-2 justify-end">
                <button
                  onClick={trashBulk}
                  disabled={bulkState === 'trashing' || bulkState === 'deleting'}
                  className="flex items-center gap-1.5 px-3.5 py-1.5 bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white text-xs font-bold rounded-xl transition-colors shadow shadow-amber-950/20"
                  title="Move selected to Bin"
                >
                  {bulkState === 'trashing' ? <Loader2 size={11} className="animate-spin" /> : null}
                  Bin Selected
                </button>
                <button
                  onClick={deleteBulk}
                  disabled={bulkState === 'trashing' || bulkState === 'deleting'}
                  className="flex items-center gap-1.5 px-3.5 py-1.5 bg-red-600 hover:bg-red-500 disabled:opacity-50 text-white text-xs font-bold rounded-xl transition-colors shadow shadow-red-950/20"
                  title="Permanently Delete Selected (Irreversible)"
                >
                  {bulkState === 'deleting' ? <Loader2 size={11} className="animate-spin" /> : null}
                  Permanently Delete Selected
                </button>
                <button
                  onClick={() => {
                    setBulkState('idle')
                    setBulkError(null)
                  }}
                  disabled={bulkState === 'trashing' || bulkState === 'deleting'}
                  className="px-3.5 py-1.5 border border-border text-text-muted text-xs font-semibold rounded-xl hover:bg-bg-tertiary transition-colors"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Table */}
      <div className="overflow-x-auto">
        <table className="w-full text-xs text-left">
          <thead>
            <tr className="border-b border-border bg-bg-tertiary/70 text-text-muted font-semibold">
              <th className="px-3 py-3 w-8 text-center">#</th>
              {!isDelete && <th className="px-3 py-3 w-10 text-center"><Star size={12} /></th>}
              <th className="px-3 py-3 w-40">Sent By</th>
              <th className="px-3 py-3 w-60">Subject</th>
              <th className="px-3 py-3">Email Content</th>
              <th className="px-3 py-3 w-32 hidden md:table-cell">Date & Time</th>
              <th className={`px-3 py-3 text-center ${isDelete ? 'w-44' : 'w-56'}`}>
                {isDelete ? (
                  <div className="flex items-center justify-center gap-2">
                    <input
                      type="checkbox"
                      className="rounded border-border text-red-500 focus:ring-red-500/50 bg-bg-card h-3.5 w-3.5 cursor-pointer accent-red-500"
                      checked={pageItems.length > 0 && pageItems.every(m => selectedIds.includes(m.id))}
                      onChange={e => {
                        const checked = e.target.checked
                        const pageIds = pageItems.map(m => m.id)
                        if (checked) {
                          setSelectedIds(prev => [...new Set([...prev, ...pageIds])])
                        } else {
                          setSelectedIds(prev => prev.filter(id => !pageIds.includes(id)))
                        }
                      }}
                    />
                    <span>Select / Delete</span>
                  </div>
                ) : (
                  <span>Actions</span>
                )}
              </th>
            </tr>
          </thead>
          <tbody>
            {pageItems.map((m, i) => {
              const rowKey   = m.id
              const rowState = rowStates[rowKey] ?? 'idle'
              const isStarred = !!starredIds[rowKey]
              const isArchived = !!archivedIds[rowKey]

              if (rowState === 'done_trash') {
                return (
                  <tr key={rowKey} className="border-b border-border/50 bg-green-500/5 transition-all duration-300">
                    <td colSpan={columnCount} className="px-4 py-4 text-center font-medium text-green-400">
                      <div className="flex items-center justify-center gap-2">
                        <CheckCircle size={14} className="animate-bounce" /> Moved to Bin/Trash successfully.
                      </div>
                    </td>
                  </tr>
                )
              }

              if (rowState === 'done_delete') {
                return (
                  <tr key={rowKey} className="border-b border-border/50 bg-red-500/5 transition-all duration-300">
                    <td colSpan={columnCount} className="px-4 py-4 text-center font-medium text-red-400">
                      <div className="flex items-center justify-center gap-2">
                        <Trash2 size={14} className="animate-bounce" /> Permanently deleted successfully.
                      </div>
                    </td>
                  </tr>
                )
              }

              if (isArchived) {
                return (
                  <tr key={rowKey} className="border-b border-border/50 bg-blue-500/5 transition-all duration-300">
                    <td colSpan={columnCount} className="px-4 py-4 text-center font-medium text-blue-400">
                      <div className="flex items-center justify-center gap-2">
                        <Archive size={14} className="animate-bounce" /> Successfully archived email message.
                      </div>
                    </td>
                  </tr>
                )
              }

              if (rowState === 'confirming' || rowState === 'trashing' || rowState === 'deleting' || rowState === 'error') {
                return (
                  <tr key={rowKey} className="border-b border-border/50 bg-red-500/5 transition-all">
                    <td colSpan={columnCount} className="px-4 py-4">
                      <div className="flex items-center gap-3 justify-center flex-wrap">
                        <AlertTriangle size={15} className="text-red-400 animate-bounce flex-shrink-0" />
                        <span className="text-sm font-semibold text-text-primary text-center">
                          “Do you want to delete this mail?”
                        </span>
                        {rowState === 'error' && <span className="text-xs text-red-400">({errors[rowKey]})</span>}
                        <div className="flex items-center gap-2.5 ml-auto">
                          <button
                            onClick={() => trashIndividual(rowKey, m.id)}
                            disabled={rowState === 'trashing' || rowState === 'deleting'}
                            className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white font-bold text-xs transition-colors shadow-md shadow-amber-950/20"
                            title="Move to Bin/Trash"
                          >
                            {rowState === 'trashing' ? <><Loader2 size={12} className="animate-spin" /> Trashing…</> : 'Bin'}
                          </button>
                          <button
                            onClick={() => deleteIndividual(rowKey, m.id)}
                            disabled={rowState === 'trashing' || rowState === 'deleting'}
                            className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-red-600 hover:bg-red-500 disabled:opacity-50 text-white font-bold text-xs transition-colors shadow-md shadow-red-950/20"
                            title="Permanently Delete (Irreversible)"
                          >
                            {rowState === 'deleting' ? <><Loader2 size={12} className="animate-spin" /> Deleting…</> : 'Permanently Delete'}
                          </button>
                          <button
                            onClick={() => cancelDelete(rowKey)}
                            disabled={rowState === 'trashing' || rowState === 'deleting'}
                            className="px-3.5 py-1.5 rounded-xl border border-border text-text-muted hover:text-text-primary text-xs transition-colors bg-bg-card"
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
                <Fragment key={rowKey}>
                  <tr className={`border-b border-border/50 hover:bg-bg-tertiary/20 transition-colors group ${readIds[rowKey] ? 'font-normal' : 'font-semibold'}`}>
                    {/* Index */}
                    <td className="px-3 py-3.5 text-center text-text-secondary font-mono">{globalStart + i + 1}</td>

                    {/* Star Column (only for Search/List) */}
                    {!isDelete && (
                      <td className="px-3 py-3.5 text-center">
                        <button
                          onClick={() => toggleStar(m.id)}
                          className="focus:outline-none transition-transform hover:scale-125"
                          title={isStarred ? 'Starred' : 'Not Starred'}
                        >
                          <Star
                            size={15}
                            className={`${isStarred ? 'fill-yellow-400 text-yellow-400 drop-shadow-md' : 'text-text-secondary group-hover:text-text-primary'}`}
                          />
                        </button>
                      </td>
                    )}

                    {/* Sent By */}
                    <td className={`px-3 py-3.5 truncate max-w-[140px] ${readIds[rowKey] ? 'text-text-secondary' : 'text-text-primary font-bold'}`} title={m.from}>
                      {shortFrom(m.from)}
                    </td>

                    {/* Subject */}
                    <td className={`px-3 py-3.5 max-w-[200px] truncate ${readIds[rowKey] ? 'text-text-secondary' : 'text-text-primary font-bold'}`} title={m.subject}>
                      {m.subject || '(no subject)'}
                    </td>

                    {/* Content Snippet */}
                    <td className={`px-3 py-3.5 max-w-[320px] truncate ${readIds[rowKey] ? 'text-text-muted' : 'text-text-secondary font-medium'}`}>
                      {m.snippet || '—'}
                    </td>

                    {/* Date */}
                    <td className={`px-3 py-3.5 hidden md:table-cell whitespace-nowrap ${readIds[rowKey] ? 'text-text-muted' : 'text-text-secondary'}`}>
                      {formatDateTime(m.date)}
                    </td>

                    {/* Action / Select Panel at the end */}
                    <td className="px-3 py-3.5 text-center whitespace-nowrap">
                      {isDelete ? (
                        <div className="flex items-center justify-center gap-3">
                          <input
                            type="checkbox"
                            className="rounded border-border text-red-500 focus:ring-red-500/50 bg-bg-card h-3.5 w-3.5 cursor-pointer accent-red-500"
                            checked={selectedIds.includes(m.id)}
                            onChange={e => {
                              const checked = e.target.checked
                              if (checked) {
                                setSelectedIds(prev => [...prev, m.id])
                              } else {
                                setSelectedIds(prev => prev.filter(id => id !== m.id))
                              }
                            }}
                          />
                          <button
                            onClick={() => askDelete(rowKey)}
                            className="p-1.5 rounded-lg border border-border bg-bg-card text-text-secondary hover:text-red-500 hover:bg-red-500/10 transition-all"
                            title="Delete this email"
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-center justify-center gap-1">
                          {/* Open in Gmail */}
                          <a
                            href={gmailLink(m.id)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="p-1.5 rounded-lg border border-border bg-bg-card hover:bg-bg-tertiary text-text-secondary hover:text-text-primary transition-all"
                            title="Open full email in Gmail (opens in a new tab)"
                          >
                            <Eye size={13} />
                          </a>

                          {/* Archive */}
                          <button
                            onClick={() => handleArchive(m.id)}
                            className="p-1.5 rounded-lg border border-border bg-bg-card text-text-secondary hover:text-blue-400 hover:bg-blue-400/10 transition-all"
                            title="Archive Mail"
                          >
                            <Archive size={13} />
                          </button>

                          {/* Reply */}
                          <button
                            onClick={() => {
                              setReplyingToId(replyingToId === m.id ? null : m.id)
                              setForwardingToId(null)
                            }}
                            className={`p-1.5 rounded-lg border transition-all ${replyingToId === m.id ? 'bg-red-500/25 border-red-500/50 text-red-400' : 'border-border bg-bg-card text-text-secondary hover:text-red-400'}`}
                            title="Reply to Sender"
                          >
                            <Reply size={13} />
                          </button>

                          {/* Forward */}
                          <button
                            onClick={() => {
                              setForwardingToId(forwardingToId === m.id ? null : m.id)
                              setReplyingToId(null)
                            }}
                            className={`p-1.5 rounded-lg border transition-all ${forwardingToId === m.id ? 'bg-purple-500/25 border-purple-500/50 text-purple-400' : 'border-border bg-bg-card text-text-secondary hover:text-purple-400'}`}
                            title="Forward Mail"
                          >
                            <Forward size={13} />
                          </button>

                          {/* Delete / Bin (Unified 3-option flow) */}
                          <button
                            onClick={() => askDelete(rowKey)}
                            className="p-1.5 rounded-lg border border-border bg-bg-card text-text-secondary hover:text-red-500 hover:bg-red-500/10 transition-all"
                            title="Delete this email"
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>

                  {/* Inline Reply Panel */}
                  {replyingToId === m.id && (
                    <tr className="bg-red-500/[0.02]">
                      <td colSpan={columnCount} className="px-4 py-3 border-b border-border/40">
                        <div className="flex flex-col gap-2 max-w-2xl mx-auto bg-bg-card p-3 rounded-xl border border-red-500/20 shadow-inner">
                          <div className="flex items-center justify-between border-b border-border pb-1.5 mb-1">
                            <span className="text-xs font-semibold text-red-400 flex items-center gap-1.5">
                              <Reply size={12} /> Reply to {shortFrom(m.from)}
                            </span>
                            <button onClick={() => setReplyingToId(null)} className="text-text-muted hover:text-text-primary"><X size={12} /></button>
                          </div>
                          
                          {replyingStatus[m.id] === 'success' ? (
                            <div className="py-4 text-center text-green-400 flex items-center justify-center gap-1.5 text-xs font-semibold">
                              <Check size={14} className="animate-bounce" /> Reply sent successfully!
                            </div>
                          ) : replyingStatus[m.id] === 'error' ? (
                            <div className="py-2 text-center text-red-400 text-xs font-semibold">
                              Failed to send reply. Please try again.
                            </div>
                          ) : (
                            <>
                              <textarea
                                value={replyText}
                                onChange={e => setReplyText(e.target.value)}
                                placeholder="Type your reply here..."
                                rows={3}
                                className="w-full text-xs bg-bg-tertiary border border-border rounded-lg p-2.5 text-text-primary focus:outline-none focus:border-red-500/40 resize-none"
                              />
                              <div className="flex justify-end gap-2 mt-1">
                                <button
                                  onClick={() => setReplyingToId(null)}
                                  className="px-3 py-1 rounded-lg border border-border text-[11px] text-text-muted hover:bg-bg-tertiary"
                                >
                                  Cancel
                                </button>
                                <button
                                  onClick={() => submitReply(m.id)}
                                  disabled={!replyText.trim() || replyingStatus[m.id] === 'sending'}
                                  className="flex items-center gap-1 px-4 py-1 rounded-lg bg-red-600 hover:bg-red-500 text-white font-semibold text-[11px] disabled:opacity-40"
                                >
                                  {replyingStatus[m.id] === 'sending' ? <><Loader2 size={10} className="animate-spin" /> Sending...</> : <><Send size={10} /> Send Reply</>}
                                </button>
                              </div>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  )}

                  {/* Inline Forward Panel */}
                  {forwardingToId === m.id && (
                    <tr className="bg-purple-500/[0.02]">
                      <td colSpan={columnCount} className="px-4 py-3 border-b border-border/40">
                        <div className="flex flex-col gap-2.5 max-w-2xl mx-auto bg-bg-card p-3 rounded-xl border border-purple-500/20 shadow-inner">
                          <div className="flex items-center justify-between border-b border-border pb-1.5 mb-1">
                            <span className="text-xs font-semibold text-purple-400 flex items-center gap-1.5">
                              <Forward size={12} /> Forward Email
                            </span>
                            <button onClick={() => setForwardingToId(null)} className="text-text-muted hover:text-text-primary"><X size={12} /></button>
                          </div>

                          {forwardingStatus[m.id] === 'success' ? (
                            <div className="py-4 text-center text-green-400 flex items-center justify-center gap-1.5 text-xs font-semibold">
                              <Check size={14} className="animate-bounce" /> Forwarded successfully!
                            </div>
                          ) : forwardingStatus[m.id] === 'error' ? (
                            <div className="py-2 text-center text-red-400 text-xs font-semibold">
                              Failed to forward email. Check email address and try again.
                            </div>
                          ) : (
                            <div className="space-y-2">
                              <input
                                type="email"
                                value={forwardEmail}
                                onChange={e => setForwardEmail(e.target.value)}
                                placeholder="Recipient's email address (e.g. name@domain.com)..."
                                className="w-full text-xs bg-bg-tertiary border border-border rounded-lg px-2.5 py-1.5 text-text-primary focus:outline-none focus:border-purple-500/40"
                              />
                              <textarea
                                value={forwardNote}
                                onChange={e => setForwardNote(e.target.value)}
                                placeholder="Add an optional note to include (optional)..."
                                rows={2}
                                className="w-full text-xs bg-bg-tertiary border border-border rounded-lg p-2 text-text-primary focus:outline-none focus:border-purple-500/40 resize-none"
                              />
                              <div className="flex justify-end gap-2 mt-1">
                                <button
                                  onClick={() => setForwardingToId(null)}
                                  className="px-3 py-1 rounded-lg border border-border text-[11px] text-text-muted hover:bg-bg-tertiary"
                                >
                                  Cancel
                                </button>
                                <button
                                  onClick={() => submitForward(m.id)}
                                  disabled={!forwardEmail.trim() || forwardingStatus[m.id] === 'sending'}
                                  className="flex items-center gap-1 px-4 py-1 rounded-lg bg-purple-600 hover:bg-purple-500 text-white font-semibold text-[11px] disabled:opacity-40"
                                >
                                  {forwardingStatus[m.id] === 'sending' ? <><Loader2 size={10} className="animate-spin" /> Forwarding...</> : <><Send size={10} /> Forward</>}
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              )
            })}
          </tbody>
        </table>
      </div>

      {/* Pagination footer */}
      <div className="px-4 py-3 border-t border-border bg-bg-tertiary/40 flex items-center justify-between gap-2 flex-wrap text-[11px]">

        {/* Left: count */}
        <span className="text-text-muted whitespace-nowrap">
          Showing <span className="text-text-secondary font-semibold">{globalStart + 1}–{Math.min(globalStart + PAGE_SIZE, items.length)}</span> of <span className="text-text-secondary font-semibold">{items.length}</span> emails
        </span>

        {/* Centre: pages */}
        {totalPages > 1 && (
          <div className="flex items-center gap-1">
            <button
              onClick={() => setPage(p => Math.max(0, p - 1))}
              disabled={page === 0}
              className="flex items-center gap-0.5 px-2 py-1 rounded-lg border border-border text-text-muted hover:text-text-primary hover:border-red-500/40 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
            >
              <ChevronLeft size={12} /> Prev
            </button>

            {pageChips().map((pg, idx, arr) => (
              <Fragment key={pg}>
                {idx > 0 && arr[idx] - arr[idx - 1] > 1 && (
                  <span className="text-text-muted px-1">…</span>
                )}
                <button
                  onClick={() => setPage(pg)}
                  className={`min-w-[26px] h-6 rounded-lg border transition-colors ${
                    pg === page
                      ? 'bg-red-500/20 border-red-500/50 text-red-300 font-bold'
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
              className="flex items-center gap-0.5 px-2 py-1 rounded-lg border border-border text-text-muted hover:text-text-primary hover:border-red-500/40 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
            >
              Next <ChevronRight size={12} />
            </button>
          </div>
        )}

        {/* Right: open in Gmail */}
        <a
          href={`https://mail.google.com/mail/u/0/#search/${encodeURIComponent(query)}`}
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center gap-1 text-red-400 hover:text-red-300 font-semibold transition-colors whitespace-nowrap"
        >
          View all in Gmail <ExternalLink size={10} />
        </a>
      </div>
    </div>
  )
}

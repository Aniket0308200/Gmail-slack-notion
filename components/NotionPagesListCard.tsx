'use client'

import { useState, useMemo, useEffect, useCallback } from 'react'
import {
  FileText, ExternalLink, Search, ChevronRight, Clock,
  BookOpen, Trash2, RotateCcw, Loader2, AlertCircle, CheckCircle2, EyeOff,
} from 'lucide-react'

interface NotionPage {
  id: string
  title: string
  url?: string
  last_edited?: string
}

interface DeleteState {
  page_id: string
  title: string
  url?: string
  countdown: number     // seconds remaining
  restoring: boolean
  restored: boolean
  error: string | null
  // workspace_page = true means Notion API blocked it; user must delete manually
  workspace_page?: boolean
  // hide_only = user chose to hide from list without Notion deletion
  hidden?: boolean
}

interface NotionPagesListCardProps {
  pages: NotionPage[]
  total: number
  onOpenPage?: (title: string) => void
}

const UNDO_SECONDS = 10

export default function NotionPagesListCard({ pages: initialPages, total, onOpenPage }: NotionPagesListCardProps) {
  const [pages, setPages] = useState<NotionPage[]>(initialPages)
  const [query, setQuery] = useState('')
  const [showAll, setShowAll] = useState(false)
  const PAGE_SIZE = 8

  // Map of page_id → DeleteState for in-progress deletes
  const [deleteStates, setDeleteStates] = useState<Record<string, DeleteState>>({})
  const [deleting, setDeleting] = useState<Record<string, boolean>>({})

  // Filtered view
  const filtered = useMemo(() => {
    const q = query.toLowerCase().trim()
    return q ? pages.filter(p => p.title.toLowerCase().includes(q)) : pages
  }, [pages, query])

  const visible = showAll ? filtered : filtered.slice(0, PAGE_SIZE)
  const hasMore = filtered.length > PAGE_SIZE && !showAll

  function formatDate(iso?: string): string {
    if (!iso) return '—'
    try {
      return new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
    } catch { return '—' }
  }

  // ── Countdown ticker ──────────────────────────────────────────────────────

  useEffect(() => {
    const ids = Object.keys(deleteStates).filter(
      id => deleteStates[id].countdown > 0 && !deleteStates[id].restored
    )
    if (ids.length === 0) return

    const timer = setInterval(() => {
      setDeleteStates(prev => {
        const next = { ...prev }
        for (const id of ids) {
          if (!next[id]) continue
          if (next[id].countdown <= 1) {
            // Time's up — delete is confirmed, remove from UI
            const { [id]: _, ...rest } = next
            return rest
          }
          next[id] = { ...next[id], countdown: next[id].countdown - 1 }
        }
        return next
      })
    }, 1000)

    return () => clearInterval(timer)
  }, [deleteStates])

  // ── Delete a page (archive in Notion) ─────────────────────────────────────

  const handleDelete = useCallback(async (page: NotionPage) => {
    // Optimistically remove from list
    setPages(prev => prev.filter(p => p.id !== page.id))
    setDeleting(prev => ({ ...prev, [page.id]: true }))

    try {
      const res = await fetch('/api/notion/archive', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ page_id: page.id, title: page.title, url: page.url, action: 'archive' }),
      })

      const data = await res.json() as {
        status?: string; error?: string; code?: string; hint?: string; url?: string
      }

      if (!res.ok) {
        // Restore page to list
        setPages(prev => [page, ...prev])

        if (data.code === 'workspace_page') {
          // Notion API limitation — show "delete manually" UI instead of generic error
          setDeleteStates(prev => ({
            ...prev,
            [page.id]: {
              page_id:        page.id,
              title:          page.title,
              url:            page.url,
              countdown:      0,
              restoring:      false,
              restored:       false,
              error:          null,
              workspace_page: true,
            },
          }))
        } else {
          setDeleteStates(prev => ({
            ...prev,
            [page.id]: {
              page_id: page.id, title: page.title, url: page.url,
              countdown: 0, restoring: false, restored: false,
              error: data.error ?? 'Delete failed',
            },
          }))
        }
        return
      }

      // Success — start countdown UI
      setDeleteStates(prev => ({
        ...prev,
        [page.id]: {
          page_id: page.id,
          title:   page.title,
          url:     page.url,
          countdown: UNDO_SECONDS,
          restoring: false,
          restored:  false,
          error:     null,
        },
      }))
    } catch (err) {
      // Restore to list on network/unexpected error
      setPages(prev => [page, ...prev])
      setDeleteStates(prev => ({
        ...prev,
        [page.id]: {
          page_id: page.id,
          title:   page.title,
          url:     page.url,
          countdown: 0,
          restoring: false,
          restored:  false,
          error: err instanceof Error ? err.message : 'Delete failed',
        },
      }))
    } finally {
      setDeleting(prev => { const n = { ...prev }; delete n[page.id]; return n })
    }
  }, [])

  // ── Undo delete (unarchive) ───────────────────────────────────────────────

  const handleUndo = useCallback(async (state: DeleteState) => {
    setDeleteStates(prev => ({
      ...prev,
      [state.page_id]: { ...prev[state.page_id], restoring: true, error: null },
    }))

    try {
      const res = await fetch('/api/notion/archive', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          page_id: state.page_id,
          title: state.title,
          action: 'restore',
        }),
      })
      if (!res.ok) throw new Error('Restore failed')

      // Add page back to list
      setPages(prev => [{ id: state.page_id, title: state.title }, ...prev])
      setDeleteStates(prev => ({
        ...prev,
        [state.page_id]: { ...prev[state.page_id], restoring: false, restored: true, countdown: 0 },
      }))

      // Remove the undo bar after 2s
      setTimeout(() => {
        setDeleteStates(prev => {
          const { [state.page_id]: _, ...rest } = prev
          return rest
        })
      }, 2000)
    } catch (err) {
      setDeleteStates(prev => ({
        ...prev,
        [state.page_id]: {
          ...prev[state.page_id],
          restoring: false,
          error: err instanceof Error ? err.message : 'Restore failed',
        },
      }))
    }
  }, [])

  return (
    <div className="w-full rounded-2xl border border-border bg-bg-card overflow-hidden">

      {/* ── Header ── */}
      <div className="flex items-center justify-between px-4 py-3 bg-bg-tertiary border-b border-border">
        <div className="flex items-center gap-2">
          <BookOpen size={15} className="text-blue-400" />
          <span className="text-sm font-semibold text-text-primary">Notion Workspace</span>
          <span className="text-[11px] bg-blue-500/20 text-blue-400 border border-blue-500/30 rounded-full px-2 py-0.5">
            {pages.length} page{pages.length !== 1 ? 's' : ''}
          </span>
        </div>
        <span className="text-[10px] text-text-muted">
          Click page to open · 🗑 to delete (with undo)
        </span>
      </div>

      {/* ── Notifications (undo / workspace-page error / generic error / restored) ── */}
      {Object.values(deleteStates).map(state => {

        // ── Restored ──
        if (state.restored) return (
          <div key={state.page_id} className="flex items-center gap-3 px-4 py-2.5 border-b border-green-500/20 bg-green-500/10 text-xs">
            <CheckCircle2 size={13} className="text-green-400 flex-shrink-0" />
            <span className="text-green-400 flex-1"><strong>&ldquo;{state.title}&rdquo;</strong> restored successfully</span>
          </div>
        )

        // ── Workspace-level page — Notion API limitation ──
        if (state.workspace_page) return (
          <div key={state.page_id} className="px-4 py-3 border-b border-orange-500/20 bg-orange-500/8 text-xs space-y-2">
            <div className="flex items-start gap-2">
              <AlertCircle size={13} className="text-orange-400 flex-shrink-0 mt-0.5" />
              <div className="flex-1 space-y-1">
                <p className="text-orange-300 font-medium">
                  &ldquo;{state.title}&rdquo; — can&apos;t delete via API
                </p>
                <p className="text-text-muted leading-relaxed">
                  This page is at the Notion workspace root. The Notion API does not allow archiving
                  workspace-level pages programmatically. You must delete it directly in Notion.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              {state.url && (
                <a
                  href={state.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-orange-500/20 hover:bg-orange-500/30 border border-orange-500/30 text-orange-300 rounded-lg transition-colors text-[11px] font-medium"
                >
                  <ExternalLink size={10} /> Open in Notion to delete
                </a>
              )}
              <button
                onClick={() => {
                  // Hide from list (page stays in Notion but removed from this UI)
                  setPages(prev => prev.filter(p => p.id !== state.page_id))
                  setDeleteStates(prev => { const { [state.page_id]: _, ...r } = prev; return r })
                }}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-bg-tertiary hover:bg-bg-card border border-border text-text-muted hover:text-text-primary rounded-lg transition-colors text-[11px]"
              >
                <EyeOff size={10} /> Hide from list
              </button>
              <button
                onClick={() => setDeleteStates(prev => { const { [state.page_id]: _, ...r } = prev; return r })}
                className="text-text-muted hover:text-text-primary text-[10px] ml-auto"
              >
                Dismiss
              </button>
            </div>
          </div>
        )

        // ── Generic API error ──
        if (state.error) return (
          <div key={state.page_id} className="flex items-center gap-3 px-4 py-2.5 border-b border-red-500/20 bg-red-500/10 text-xs">
            <AlertCircle size={13} className="text-red-400 flex-shrink-0" />
            <span className="text-red-400 flex-1">{state.error}</span>
            <button
              onClick={() => setDeleteStates(prev => { const { [state.page_id]: _, ...r } = prev; return r })}
              className="text-red-400 hover:text-red-300 text-[10px] flex-shrink-0"
            >
              Dismiss
            </button>
          </div>
        )

        // ── Successful delete with undo countdown ──
        return (
          <div key={state.page_id} className="flex items-center gap-3 px-4 py-2.5 border-b border-amber-500/20 bg-amber-500/10 text-xs">
            <Trash2 size={13} className="text-amber-400 flex-shrink-0" />
            <span className="text-amber-300 flex-1 truncate">
              <strong>&ldquo;{state.title}&rdquo;</strong> moved to Notion trash
            </span>
            <button
              onClick={() => handleUndo(state)}
              disabled={state.restoring}
              className="flex items-center gap-1.5 flex-shrink-0 px-2.5 py-1 bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-300 rounded-lg transition-colors disabled:opacity-50 text-[11px] font-medium"
            >
              {state.restoring
                ? <><Loader2 size={10} className="animate-spin" /> Restoring…</>
                : <><RotateCcw size={10} /> Undo ({state.countdown}s)</>
              }
            </button>
          </div>
        )
      })}

      {/* ── Search ── */}
      <div className="px-4 py-2.5 border-b border-border/50 bg-bg-tertiary/30">
        <div className="flex items-center gap-2 bg-bg-primary border border-border rounded-lg px-3 py-1.5 focus-within:border-accent-purple transition-colors">
          <Search size={11} className="text-text-muted flex-shrink-0" />
          <input
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Filter pages…"
            className="flex-1 bg-transparent text-xs text-text-primary placeholder:text-text-muted focus:outline-none"
          />
          {query && (
            <button onClick={() => setQuery('')} className="text-text-muted hover:text-text-primary text-[10px]">✕</button>
          )}
        </div>
      </div>

      {/* ── Page list ── */}
      <div className="divide-y divide-border/40">
        {visible.length === 0 ? (
          <div className="px-4 py-6 text-center text-sm text-text-muted">
            {query ? `No pages matching "${query}"` : 'All pages have been deleted'}
          </div>
        ) : (
          visible.map((page, i) => (
            <div key={page.id} className="flex items-center gap-3 px-4 py-2.5 hover:bg-bg-tertiary transition-colors group">

              {/* Index */}
              <span className="text-[10px] text-text-muted font-mono w-5 flex-shrink-0 text-right">
                {i + 1}
              </span>

              {/* Icon */}
              <div className="w-7 h-7 rounded-lg bg-blue-500/10 border border-blue-500/20 flex items-center justify-center flex-shrink-0">
                <FileText size={13} className="text-blue-400" />
              </div>

              {/* Title + date — clickable to open */}
              <button
                className="flex-1 min-w-0 text-left"
                onClick={() => onOpenPage?.(page.title)}
              >
                <p className="text-sm text-text-primary font-medium truncate group-hover:text-accent-purple transition-colors">
                  {page.title}
                </p>
                {page.last_edited && (
                  <p className="flex items-center gap-1 text-[10px] text-text-muted mt-0.5">
                    <Clock size={9} />
                    Edited {formatDate(page.last_edited)}
                  </p>
                )}
              </button>

              {/* Actions row */}
              <div className="flex items-center gap-1 flex-shrink-0">
                {/* Open in Notion */}
                {page.url && (
                  <a
                    href={page.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="p-1.5 rounded-lg text-text-muted hover:text-blue-400 hover:bg-blue-500/10 transition-colors"
                    title="Open in Notion"
                  >
                    <ExternalLink size={11} />
                  </a>
                )}

                {/* Open in viewer */}
                <button
                  onClick={() => onOpenPage?.(page.title)}
                  className="p-1.5 rounded-lg text-text-muted hover:text-accent-purple hover:bg-accent-purple/10 transition-colors"
                  title="Open page in viewer"
                >
                  <ChevronRight size={13} />
                </button>

                {/* ── Delete button ── */}
                <button
                  onClick={() => handleDelete(page)}
                  disabled={!!deleting[page.id]}
                  className="p-1.5 rounded-lg text-text-muted hover:text-red-400 hover:bg-red-500/10 disabled:opacity-40 transition-colors"
                  title="Delete page (move to Notion trash · undoable)"
                >
                  {deleting[page.id]
                    ? <Loader2 size={12} className="animate-spin" />
                    : <Trash2 size={12} />
                  }
                </button>
              </div>
            </div>
          ))
        )}
      </div>

      {/* ── Footer ── */}
      <div className="px-4 py-2.5 border-t border-border/50 bg-bg-tertiary/20 flex items-center justify-between">
        <span className="text-[10px] text-text-muted">
          {query
            ? `${filtered.length} of ${pages.length} pages match`
            : `Showing ${visible.length} of ${pages.length}`}
          {' · '}
          <span className="text-text-muted/60">deleted pages go to Notion trash · type "undo" to restore</span>
        </span>
        {hasMore && (
          <button onClick={() => setShowAll(true)} className="text-[11px] text-accent-purple hover:text-accent-purpleHover transition-colors">
            Show all {filtered.length} →
          </button>
        )}
        {showAll && filtered.length > PAGE_SIZE && (
          <button onClick={() => setShowAll(false)} className="text-[11px] text-text-muted hover:text-text-primary transition-colors">
            Show fewer ↑
          </button>
        )}
      </div>
    </div>
  )
}

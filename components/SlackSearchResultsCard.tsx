'use client'

import { useState, Fragment } from 'react'
import { MessageSquare, ExternalLink, Hash, User, ChevronLeft, ChevronRight, Trash2, Pencil, Check, X, AlertTriangle, Loader2, CheckCircle, Plus, Minus } from 'lucide-react'

const PAGE_SIZE = 15

// ── Inline row-level delete confirmation ──────────────────────────────────────
type RowDeleteState = 'idle' | 'confirming' | 'deleting' | 'done' | 'error'

function useRowDelete() {
  const [rowStates, setRowStates] = useState<Record<string, RowDeleteState>>({})
  const [errors, setErrors]       = useState<Record<string, string>>({})

  function ask(key: string)   { setRowStates(s => ({ ...s, [key]: 'confirming' })) }
  function cancel(key: string){ setRowStates(s => ({ ...s, [key]: 'idle' })) }

  async function confirm(key: string, action: string, params: Record<string, string>) {
    setRowStates(s => ({ ...s, [key]: 'deleting' }))
    try {
      const res  = await fetch('/api/slack/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, params }),
      })
      const data = await res.json() as { error?: string }
      if (!res.ok) throw new Error(data.error ?? 'Delete failed')
      setRowStates(s => ({ ...s, [key]: 'done' }))
    } catch (err) {
      setErrors(e => ({ ...e, [key]: err instanceof Error ? err.message : 'Failed' }))
      setRowStates(s => ({ ...s, [key]: 'error' }))
    }
  }

  return { rowStates, errors, ask, cancel, confirm }
}

// ── Inline row-level edit ──────────────────────────────────────────────────────
type RowEditState = 'idle' | 'editing' | 'saving' | 'done' | 'error'

function useRowEdit() {
  const [editStates, setEditStates] = useState<Record<string, RowEditState>>({})
  const [editValues, setEditValues] = useState<Record<string, string>>({})
  const [editErrors, setEditErrors] = useState<Record<string, string>>({})

  function startEdit(key: string, currentText: string) {
    setEditValues(v => ({ ...v, [key]: currentText }))
    setEditStates(s => ({ ...s, [key]: 'editing' }))
  }
  function cancelEdit(key: string) { setEditStates(s => ({ ...s, [key]: 'idle' })) }
  function updateValue(key: string, val: string) { setEditValues(v => ({ ...v, [key]: val })) }

  async function saveEdit(key: string, channel: string, ts: string, onSuccess: (newText: string) => void, action?: 'rename_channel') {
    const text = editValues[key]?.trim()
    if (!text) return
    setEditStates(s => ({ ...s, [key]: 'saving' }))
    setEditErrors(e => ({ ...e, [key]: '' }))
    try {
      const res  = await fetch('/api/slack/edit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, channel, ts, text }),
      })
      const data = await res.json() as { error?: string; new_text?: string }
      if (!res.ok) throw new Error(data.error ?? 'Edit failed')
      setEditStates(s => ({ ...s, [key]: 'done' }))
      onSuccess(data.new_text ?? text)
      setTimeout(() => setEditStates(s => ({ ...s, [key]: 'idle' })), 1500)
    } catch (err) {
      setEditErrors(e => ({ ...e, [key]: err instanceof Error ? err.message : 'Failed' }))
      setEditStates(s => ({ ...s, [key]: 'error' }))
    }
  }

  return { editStates, editValues, editErrors, startEdit, cancelEdit, updateValue, saveEdit }
}

export interface SlackSearchResult {
  ts: string
  channel_id: string
  channel_name: string
  text: string
  permalink: string
  username: string
  item_id?: string   // actual API ID for files (file_id), reminders, scheduled messages
}

interface SlackSearchResultsCardProps {
  query: string
  messages: SlackSearchResult[]
  total: number
}

// Determine display mode from query label
function getMode(query: string): 'message' | 'channel' | 'user' | 'file' | 'reminder' {
  if (/channel/.test(query))  return 'channel'
  if (/user|member|admin|bot|online|offline/.test(query)) return 'user'
  if (/file|image|pdf|doc/.test(query))   return 'file'
  if (/reminder/.test(query))             return 'reminder'
  return 'message'
}

function formatTs(ts: string) {
  if (!ts) return '—'
  try {
    const d = new Date(parseFloat(ts) * 1000)
    if (isNaN(d.getTime())) return '—'
    return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: '2-digit' })
      + ' ' + d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
  } catch { return '—' }
}

function cleanText(text: string) {
  return (text || '')
    .replace(/<[^>]+>/g, '')     // strip Slack block kit tags
    .replace(/\*([^*]+)\*/g, '$1') // strip bold
    .replace(/`([^`]+)`/g, '$1')   // strip code
    .trim()
}

function channelLabel(name: string, id: string) {
  if (!name && !id) return '—'
  // DM channels have IDs starting with D
  if (id.startsWith('D') || id.startsWith('U') || id.startsWith('W')) return name || id
  return `#${name || id}`
}

function isDM(channel_id: string) {
  return channel_id.startsWith('D') || channel_id.startsWith('U') || channel_id.startsWith('W')
}

// Column configs per mode
const COLS: Record<ReturnType<typeof getMode>, { head: string[]; row: (m: SlackSearchResult) => (string | React.ReactNode)[] }> = {
  message:  { head: ['#', 'Channel / DM', 'Sent By', 'Message', 'Time', 'Link'], row: () => [] },
  channel:  { head: ['#', 'Channel',      'Type',    'Details', 'User', 'Open'], row: () => [] },
  user:     { head: ['#', 'Status',       'Name',    'Username','',     ''    ], row: () => [] },
  file:     { head: ['#', 'Type',         'Size',    'File Name','Date','Open'], row: () => [] },
  reminder: { head: ['#', 'Status',       '',        'Reminder','Due',  ''    ], row: () => [] },
}

export default function SlackSearchResultsCard({ query, messages, total }: SlackSearchResultsCardProps) {
  const mode = getMode(query)
  const cols = COLS[mode].head
  const [page, setPage]     = useState(0)
  const [items, setItems]   = useState(messages)
  const { rowStates, errors, ask, cancel, confirm } = useRowDelete()
  const { editStates, editValues, editErrors, startEdit, cancelEdit, updateValue, saveEdit } = useRowEdit()

  // -- User management states & actions --
  const [userAction, setUserAction] = useState<Record<string, {
    type: 'add' | 'remove'
    step: 'input' | 'confirm' | 'submitting' | 'done' | 'error'
    username: string
    error?: string
  }>>({})

  function startUserAction(key: string, type: 'add' | 'remove') {
    setUserAction(prev => ({
      ...prev,
      [key]: { type, step: 'input', username: '' }
    }))
  }

  function cancelUserAction(key: string) {
    setUserAction(prev => {
      const copy = { ...prev }
      delete copy[key]
      return copy
    })
  }

  function updateUserActionUsername(key: string, username: string) {
    setUserAction(prev => {
      if (!prev[key]) return prev
      return {
        ...prev,
        [key]: { ...prev[key], username }
      }
    })
  }

  function proceedToRemoveConfirm(key: string) {
    setUserAction(prev => {
      const curr = prev[key]
      if (!curr || !curr.username.trim()) return prev
      return {
        ...prev,
        [key]: { ...curr, step: 'confirm', error: undefined }
      }
    })
  }

  async function executeUserAction(key: string, channelId: string) {
    const curr = userAction[key]
    if (!curr) return
    const username = curr.username.trim()
    if (!username) return

    setUserAction(prev => ({
      ...prev,
      [key]: { ...curr, step: 'submitting', error: undefined }
    }))

    try {
      const res = await fetch('/api/slack/manage_user', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: curr.type,
          channel: channelId,
          user: username
        })
      })
      const data = await res.json() as { error?: string }
      if (!res.ok) throw new Error(data.error ?? `${curr.type === 'add' ? 'Add' : 'Remove'} user failed`)
      
      setUserAction(prev => ({
        ...prev,
        [key]: { ...curr, step: 'done' }
      }))
      
      setTimeout(() => {
        cancelUserAction(key)
      }, 2000)
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'An error occurred'
      setUserAction(prev => ({
        ...prev,
        [key]: { ...curr, step: 'error', error: errMsg }
      }))
    }
  }

  const totalPages  = Math.max(1, Math.ceil(items.length / PAGE_SIZE))
  const pageItems   = items.slice(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE)
  const globalStart = page * PAGE_SIZE

  function removeRow(key: string) {
    setItems(prev => prev.filter((_, i) => `${prev[i]?.ts}-${i}` !== key && `row-${i}` !== key))
  }

  // Update a row's text after successful edit
  function updateRowText(key: string, newText: string, targetMode: string) {
    setItems(prev => prev.map((m, i) => {
      const k = `${m.ts || 'row'}-${i}`
      if (k === key) {
        if (targetMode === 'channel') {
          return { ...m, channel_name: newText }
        }
        return { ...m, text: newText }
      }
      return m
    }))
  }

  const headerTitle: Record<ReturnType<typeof getMode>, string> = {
    message: 'Slack Messages', channel: 'Slack Channels', user: 'Slack Users',
    file: 'Slack Files', reminder: 'Reminders',
  }

  // Page number chips — show at most 7 (with ellipsis)
  function pageChips() {
    if (totalPages <= 7) return Array.from({ length: totalPages }, (_, i) => i)
    const around = new Set([0, totalPages - 1, page, page - 1, page + 1].filter(p => p >= 0 && p < totalPages))
    return [...around].sort((a, b) => a - b)
  }

  return (
    <div className="rounded-2xl border border-purple-500/20 bg-bg-card overflow-hidden w-full">

      {/* ── Header ── */}
      <div className="flex items-center justify-between px-4 py-2.5 bg-purple-500/10 border-b border-purple-500/20">
        <div className="flex items-center gap-2">
          <MessageSquare size={14} className="text-purple-400" />
          <span className="text-sm font-semibold text-purple-400">{headerTitle[mode]}</span>
          <span className="text-[10px] bg-purple-500/20 text-purple-300 border border-purple-500/30 rounded-full px-2 py-0.5">
            {messages.length} result{messages.length !== 1 ? 's' : ''}
          </span>
        </div>
        <span className="text-[10px] text-text-muted font-mono truncate max-w-[180px]">{query}</span>
      </div>

      {/* ── Table ── */}
      {messages.length === 0 ? (
        <p className="px-4 py-6 text-sm text-text-muted text-center">No results found.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-[11px] border-collapse">
            <thead>
              <tr className="bg-bg-tertiary/70 border-b border-border">
                {cols.map((h, ci) => (
                  <th key={ci} className={`text-left px-3 py-2 text-text-muted font-semibold tracking-wide uppercase text-[10px] ${ci === 0 ? 'w-6' : ''} ${ci >= 4 && mode === 'message' ? 'hidden md:table-cell' : ''}`}>
                    {h}
                  </th>
                ))}
                <th className="text-center px-3 py-2 text-text-muted font-semibold tracking-wide uppercase text-[10px]">Edit</th>
                <th className="text-center px-3 py-2 text-text-muted font-semibold tracking-wide uppercase text-[10px]">Delete</th>
              </tr>
            </thead>
            <tbody>
              {pageItems.map((m, i) => {
                const globalIdx = globalStart + i
                const rowKey    = `${m.ts || 'row'}-${globalIdx}`
                const rowState  = rowStates[rowKey] ?? 'idle'
                const dm    = isDM(m.channel_id)
                const label = channelLabel(m.channel_name, m.channel_id)
                const text  = cleanText(m.text)

                // Build delete action based on mode — uses item_id for files/reminders/scheduled
                function getDeleteAction() {
                  if (mode === 'channel')  return { action: 'delete_channel',           params: { channel_id: m.channel_id || m.channel_name },                    label: `#${m.channel_name}` }
                  if (mode === 'file')     return { action: 'delete_file',              params: { file_id: m.item_id || m.ts },                                    label: text }
                  if (mode === 'reminder') return { action: 'delete_reminder',          params: { reminder_id: m.item_id || m.ts },                                label: text }
                  if ((mode as string) === 'scheduled') return {
                    action: 'delete_scheduled_message',
                    params: { channel: m.channel_id, scheduled_message_id: m.item_id || m.ts },
                    label: text
                  }
                  // Messages (default) — requires channel_id + ts from Slack
                  const ch = m.channel_id || (m.permalink ? m.permalink.match(/archives\/([A-Z0-9]+)\//)?.[1] ?? '' : '')
                  return { action: 'delete_single_message', params: { channel: ch, ts: m.ts }, label: `"${text.slice(0, 40)}..."` }
                }
                const del = getDeleteAction()

                const editState = editStates[rowKey] ?? 'idle'

                // ── Inline edit row ───────────────────────────────────────────
                if (editState === 'editing' || editState === 'saving' || editState === 'error') {
                  return (
                    <tr key={rowKey} className="border-b border-border/40 bg-blue-500/5">
                      <td colSpan={cols.length + 2} className="px-3 py-3">
                        <div className="space-y-2">
                          <div className="flex items-center gap-2">
                            <Pencil size={12} className="text-blue-400 flex-shrink-0" />
                            <span className="text-[11px] text-blue-300 font-medium">
                              {mode === 'channel' ? 'Rename Slack channel — changes will be applied to real Slack' : 'Edit message — changes will be applied to real Slack'}
                            </span>
                          </div>
                          {mode === 'channel' ? (
                            <input
                              type="text"
                              value={editValues[rowKey] ?? m.channel_name}
                              onChange={e => updateValue(rowKey, e.target.value)}
                              disabled={editState === 'saving'}
                              placeholder="new-channel-name"
                              className="w-full bg-bg-primary border border-blue-500/30 rounded-lg text-[11px] text-text-primary px-3 py-2 focus:outline-none focus:ring-1 focus:ring-blue-400/50 transition-colors disabled:opacity-50"
                              onKeyDown={e => {
                                if (e.key === 'Enter' && editValues[rowKey]?.trim()) {
                                  saveEdit(rowKey, m.channel_id, '', newText => updateRowText(rowKey, newText, 'channel'), 'rename_channel')
                                }
                              }}
                            />
                          ) : (
                            <textarea
                              value={editValues[rowKey] ?? text}
                              onChange={e => updateValue(rowKey, e.target.value)}
                              rows={3}
                              disabled={editState === 'saving'}
                              className="w-full bg-bg-primary border border-blue-500/30 rounded-lg text-[11px] text-text-primary p-2 resize-none focus:outline-none focus:ring-1 focus:ring-blue-400/50 transition-colors disabled:opacity-50"
                            />
                          )}
                          {editState === 'error' && (
                            <p className="text-[10px] text-red-400 flex items-center gap-1">
                              <AlertTriangle size={10} /> {editErrors[rowKey]}
                            </p>
                          )}
                          <div className="flex items-center gap-2">
                            <button
                              onClick={() => {
                                if (mode === 'channel') {
                                  saveEdit(rowKey, m.channel_id, '', newText => updateRowText(rowKey, newText, 'channel'), 'rename_channel')
                                } else {
                                  saveEdit(rowKey, m.channel_id, m.ts, newText => updateRowText(rowKey, newText, 'message'))
                                }
                              }}
                              disabled={editState === 'saving' || !editValues[rowKey]?.trim()}
                              className="flex items-center gap-1 px-3 py-1 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-[10px] font-semibold transition-colors"
                            >
                              {editState === 'saving'
                                ? <><Loader2 size={10} className="animate-spin" /> Saving…</>
                                : <><Check size={10} /> Save in Slack</>
                              }
                            </button>
                            <button
                              onClick={() => cancelEdit(rowKey)}
                              disabled={editState === 'saving'}
                              className="flex items-center gap-1 px-3 py-1 rounded-lg border border-border text-text-muted hover:text-text-primary text-[10px] transition-colors"
                            >
                              <X size={10} /> Cancel
                            </button>
                          </div>
                        </div>
                      </td>
                    </tr>
                  )
                }

                if (editState === 'done') {
                  return (
                    <tr key={rowKey} className="border-b border-border/40 bg-blue-500/5">
                      <td colSpan={cols.length + 2} className="px-3 py-2.5">
                        <div className="flex items-center gap-2 text-[11px] text-blue-300">
                          <CheckCircle size={12} /> {mode === 'channel' ? 'Channel renamed successfully in Slack.' : 'Message updated in Slack.'}
                        </div>
                      </td>
                    </tr>
                  )
                }

                if (rowState === 'done') {
                  return (
                    <tr key={rowKey} className="border-b border-border/40 bg-green-500/5">
                      <td colSpan={cols.length + 2} className="px-3 py-2.5">
                        <div className="flex items-center gap-2 text-[11px] text-green-400">
                          <CheckCircle size={12} /> Deleted successfully.
                        </div>
                      </td>
                    </tr>
                  )
                }

                if (rowState === 'confirming' || rowState === 'deleting' || rowState === 'error') {
                  return (
                    <tr key={rowKey} className="border-b border-border/40 bg-red-500/5">
                      <td colSpan={cols.length + 2} className="px-3 py-3">
                        <div className="flex items-center gap-3 flex-wrap">
                          <AlertTriangle size={13} className="text-red-400 flex-shrink-0" />
                          <span className="text-[11px] text-text-primary">
                            Delete <span className="font-medium text-red-300">{del.label}</span>?
                          </span>
                          {rowState === 'error' && (
                            <span className="text-[10px] text-red-400">{errors[rowKey]}</span>
                          )}
                          <div className="flex items-center gap-2 ml-auto">
                            <button
                              onClick={() => confirm(rowKey, del.action, del.params as unknown as Record<string,string>).then(() => setTimeout(() => removeRow(rowKey), 800))}
                              disabled={rowState === 'deleting'}
                              className="flex items-center gap-1 px-3 py-1 rounded-lg bg-red-600 hover:bg-red-500 disabled:opacity-50 text-white text-[10px] font-semibold transition-colors"
                            >
                              {rowState === 'deleting' ? <><Loader2 size={10} className="animate-spin" /> Deleting…</> : <><Trash2 size={10} /> Yes, Delete</>}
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

                const actionState = userAction[rowKey]

                if (actionState) {
                  if (actionState.step === 'input') {
                    return (
                      <tr key={rowKey} className="border-b border-border/40 bg-purple-500/5">
                        <td colSpan={cols.length + 2} className="px-3 py-3">
                          <div className="space-y-2">
                            <div className="flex items-center gap-2">
                              <span className="text-[11px] text-purple-300 font-medium">
                                {actionState.type === 'add' ? 'Add user to channel' : 'Remove user from channel'}
                              </span>
                            </div>
                            <div className="flex items-center gap-2 max-w-md">
                              <span className="text-text-muted text-[11px]">@</span>
                              <input
                                type="text"
                                placeholder="username (e.g. Rahul)"
                                value={actionState.username}
                                onChange={e => updateUserActionUsername(rowKey, e.target.value)}
                                className="bg-bg-primary border border-purple-500/30 rounded-lg text-[11px] text-text-primary px-2.5 py-1.5 focus:outline-none focus:ring-1 focus:ring-purple-400/50 transition-colors w-full"
                                onKeyDown={e => {
                                  if (e.key === 'Enter') {
                                    if (actionState.type === 'remove') {
                                      proceedToRemoveConfirm(rowKey)
                                    } else {
                                      executeUserAction(rowKey, m.channel_id)
                                    }
                                  }
                                }}
                              />
                              <button
                                onClick={() => {
                                  if (actionState.type === 'remove') {
                                    proceedToRemoveConfirm(rowKey)
                                  } else {
                                    executeUserAction(rowKey, m.channel_id)
                                  }
                                }}
                                disabled={!actionState.username.trim()}
                                className="px-3 py-1.5 rounded-lg bg-purple-600 hover:bg-purple-500 disabled:opacity-50 text-white text-[10px] font-semibold transition-colors flex-shrink-0"
                              >
                                {actionState.type === 'add' ? 'Add' : 'Next'}
                              </button>
                              <button
                                onClick={() => cancelUserAction(rowKey)}
                                className="px-3 py-1.5 rounded-lg border border-border text-text-muted hover:text-text-primary text-[10px] transition-colors flex-shrink-0"
                              >
                                Cancel
                              </button>
                            </div>
                            {actionState.error && (
                              <p className="text-[10px] text-red-400 flex items-center gap-1">
                                <AlertTriangle size={10} /> {actionState.error}
                              </p>
                            )}
                          </div>
                        </td>
                      </tr>
                    )
                  }

                  if (actionState.step === 'confirm') {
                    return (
                      <tr key={rowKey} className="border-b border-border/40 bg-red-500/5">
                        <td colSpan={cols.length + 2} className="px-3 py-3">
                          <div className="flex items-center gap-3 flex-wrap">
                            <AlertTriangle size={13} className="text-red-400 flex-shrink-0" />
                            <div className="text-[11px] text-text-primary font-medium">
                              Do you want to remove this user from this account/channel?
                              <div className="text-[10px] text-text-muted mt-0.5">
                                User: <span className="text-red-300 font-semibold">@{actionState.username}</span> from <span className="text-red-300 font-semibold">#{m.channel_name}</span>
                              </div>
                            </div>
                            <div className="flex items-center gap-2 ml-auto">
                              <button
                                onClick={() => executeUserAction(rowKey, m.channel_id)}
                                className="flex items-center gap-1 px-3 py-1 rounded-lg bg-red-600 hover:bg-red-500 text-white text-[10px] font-semibold transition-colors"
                              >
                                Yes
                              </button>
                              <button
                                onClick={() => cancelUserAction(rowKey)}
                                className="px-3 py-1 rounded-lg border border-border text-text-muted hover:text-text-primary text-[10px] transition-colors"
                              >
                                No
                              </button>
                            </div>
                          </div>
                        </td>
                      </tr>
                    )
                  }

                  if (actionState.step === 'submitting') {
                    return (
                      <tr key={rowKey} className="border-b border-border/40 bg-purple-500/5">
                        <td colSpan={cols.length + 2} className="px-3 py-2.5">
                          <div className="flex items-center gap-2 text-[11px] text-purple-300">
                            <Loader2 size={12} className="animate-spin" />
                            {actionState.type === 'add' ? `Adding @${actionState.username}…` : `Removing @${actionState.username}…`}
                          </div>
                        </td>
                      </tr>
                    )
                  }

                  if (actionState.step === 'done') {
                    return (
                      <tr key={rowKey} className="border-b border-border/40 bg-green-500/5">
                        <td colSpan={cols.length + 2} className="px-3 py-2.5">
                          <div className="flex items-center gap-2 text-[11px] text-green-400">
                            <CheckCircle size={12} />
                            {actionState.type === 'add'
                              ? `User @${actionState.username} added successfully.`
                              : `User @${actionState.username} removed successfully.`}
                          </div>
                        </td>
                      </tr>
                    )
                  }

                  if (actionState.step === 'error') {
                    return (
                      <tr key={rowKey} className="border-b border-border/40 bg-red-500/5">
                        <td colSpan={cols.length + 2} className="px-3 py-3">
                          <div className="space-y-2">
                            <div className="flex items-center gap-2 text-red-400">
                              <AlertTriangle size={13} />
                              <span className="text-[11px] font-medium">Error: {actionState.error}</span>
                            </div>
                            <div className="flex items-center gap-2">
                              <button
                                onClick={() => {
                                  setUserAction(prev => ({
                                    ...prev,
                                    [rowKey]: { ...actionState, step: 'input', error: undefined }
                                  }))
                                }}
                                className="px-3 py-1 rounded-lg bg-bg-secondary hover:bg-bg-tertiary border border-border text-text-primary text-[10px] transition-colors"
                              >
                                Try Again
                              </button>
                              <button
                                onClick={() => cancelUserAction(rowKey)}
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
                }

                return (
                  <tr key={rowKey} className="border-b border-border/40 hover:bg-purple-500/5 transition-colors group">
                    {/* # — global index */}
                    <td className="px-3 py-2.5 text-text-muted text-center">{globalIdx + 1}</td>

                    {mode === 'message' && <>
                      {/* Channel / DM */}
                      <td className="px-3 py-2.5">
                        <div className="flex items-center gap-1.5">
                          {dm ? <User size={10} className="text-purple-400 flex-shrink-0" />
                              : <Hash size={10} className="text-purple-400 flex-shrink-0" />}
                          <span className="text-text-primary font-medium truncate max-w-[100px]">{label}</span>
                        </div>
                      </td>
                      {/* Sent By */}
                      <td className="px-3 py-2.5"><span className="text-text-secondary truncate max-w-[80px] block">{m.username || '—'}</span></td>
                      {/* Message */}
                      <td className="px-3 py-2.5 max-w-[240px]"><span className="text-text-primary block truncate" title={text}>{text || '(empty)'}</span></td>
                      {/* Time */}
                      <td className="px-3 py-2.5 text-text-muted whitespace-nowrap hidden md:table-cell">{formatTs(m.ts)}</td>
                      {/* Link */}
                      <td className="px-3 py-2.5 text-center">
                        {m.permalink
                          ? <a href={m.permalink} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-purple-500/10 hover:bg-purple-500/25 border border-purple-500/25 text-purple-400 hover:text-purple-300 transition-colors"><ExternalLink size={10} /><span className="hidden sm:inline text-[10px]">Open</span></a>
                          : <span className="text-text-muted">—</span>}
                      </td>
                    </>}

                    {mode === 'channel' && <>
                      {/* Channel name */}
                      <td className="px-3 py-2.5">
                        <div className="flex items-center gap-1.5 group/ch">
                          <Hash size={10} className="text-purple-400 flex-shrink-0" />
                          <span
                            onClick={() => startEdit(rowKey, m.channel_name)}
                            title="Click to rename"
                            className="text-text-primary font-medium hover:text-blue-400 transition-colors cursor-pointer"
                          >
                            {m.channel_name || '—'}
                          </span>
                          <button
                            onClick={() => startEdit(rowKey, m.channel_name)}
                            title="Rename channel"
                            className="text-text-muted hover:text-blue-400 transition-colors md:opacity-0 md:group-hover/ch:opacity-100 ml-1"
                          >
                            <Pencil size={10} />
                          </button>
                        </div>
                      </td>
                      {/* Type */}
                      <td className="px-3 py-2.5 text-text-secondary">{text.includes('Private') ? '🔒 Private' : '🌐 Public'}</td>
                      {/* Details */}
                      <td className="px-3 py-2.5 text-text-muted truncate max-w-[180px]">{text}</td>
                      {/* User Column */}
                      <td className="px-3 py-2.5 text-center">
                        <div className="inline-flex rounded-lg overflow-hidden border border-border/40 shadow-sm">
                          <button
                            onClick={() => startUserAction(rowKey, 'add')}
                            title="Add user"
                            className="bg-green-500/10 hover:bg-green-500/25 border-r border-border/30 text-green-400 hover:text-green-300 px-2.5 py-1.5 transition-colors flex items-center justify-center"
                          >
                            <Plus size={10} className="stroke-[3]" />
                          </button>
                          <button
                            onClick={() => startUserAction(rowKey, 'remove')}
                            title="Remove user"
                            className="bg-red-500/10 hover:bg-red-500/25 text-red-400 hover:text-red-300 px-2.5 py-1.5 transition-colors flex items-center justify-center"
                          >
                            <Minus size={10} className="stroke-[3]" />
                          </button>
                        </div>
                      </td>
                      {/* Open */}
                      <td className="px-3 py-2.5 text-center">
                        {m.permalink
                          ? <a href={m.permalink} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-purple-500/10 hover:bg-purple-500/25 border border-purple-500/25 text-purple-400 hover:text-purple-300 transition-colors"><ExternalLink size={10} /><span className="hidden sm:inline text-[10px]">Open</span></a>
                          : <span className="text-text-muted">—</span>}
                      </td>
                    </>}

                    {mode === 'user' && <>
                      {/* Status */}
                      <td className="px-3 py-2.5 text-text-secondary">{m.channel_name || '👤'}</td>
                      {/* Name */}
                      <td className="px-3 py-2.5 text-text-primary font-medium">{text}</td>
                      {/* Username */}
                      <td className="px-3 py-2.5 text-text-muted">@{m.username || '—'}</td>
                      <td className="px-3 py-2.5"></td>
                      <td className="px-3 py-2.5"></td>
                    </>}

                    {mode === 'file' && <>
                      {/* Type */}
                      <td className="px-3 py-2.5"><span className="bg-purple-500/15 text-purple-300 px-1.5 py-0.5 rounded text-[10px] font-mono">{m.channel_name || 'FILE'}</span></td>
                      {/* Size */}
                      <td className="px-3 py-2.5 text-text-muted">{m.username || '—'}</td>
                      {/* Name */}
                      <td className="px-3 py-2.5 text-text-primary truncate max-w-[200px]">{text}</td>
                      {/* Date */}
                      <td className="px-3 py-2.5 text-text-muted hidden md:table-cell">{formatTs(m.ts)}</td>
                      {/* Open */}
                      <td className="px-3 py-2.5 text-center">
                        {m.permalink
                          ? <a href={m.permalink} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-purple-500/10 hover:bg-purple-500/25 border border-purple-500/25 text-purple-400 hover:text-purple-300 transition-colors"><ExternalLink size={10} /><span className="hidden sm:inline text-[10px]">Open</span></a>
                          : <span className="text-text-muted">—</span>}
                      </td>
                    </>}

                    {mode === 'reminder' && <>
                      {/* Status */}
                      <td className="px-3 py-2.5 text-text-secondary">{m.channel_name || '⏰'}</td>
                      <td className="px-3 py-2.5"></td>
                      {/* Text */}
                      <td className="px-3 py-2.5 text-text-primary truncate max-w-[260px]">{text}</td>
                      {/* Due */}
                      <td className="px-3 py-2.5 text-text-muted">{m.ts ? new Date(parseInt(m.ts) * 1000).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' }) : '—'}</td>
                      <td className="px-3 py-2.5"></td>
                    </>}

                    {/* ── Edit button ── */}
                    <td className="px-2 py-2.5 text-center">
                      {(mode === 'message' || mode === 'channel') && (
                        <button
                          onClick={() => startEdit(rowKey, mode === 'channel' ? m.channel_name : text)}
                          title={mode === 'channel' ? 'Rename this channel in Slack' : 'Edit this message in Slack'}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-blue-500/10 hover:bg-blue-500/20 border border-blue-500/20 hover:border-blue-500/40 text-blue-400 hover:text-blue-300 transition-colors"
                        >
                          <Pencil size={10} />
                          <span className="hidden sm:inline text-[10px]">{mode === 'channel' ? 'Rename' : 'Edit'}</span>
                        </button>
                      )}
                    </td>

                    {/* ── Delete button ── */}
                    <td className="px-2 py-2.5 text-center">
                      <button
                        onClick={() => ask(rowKey)}
                        title="Delete this item"
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-red-500/10 hover:bg-red-500/20 border border-red-500/20 hover:border-red-500/40 text-red-400 hover:text-red-300 transition-colors"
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
      )}

      {/* ── Pagination footer ── */}
      <div className="px-4 py-2.5 border-t border-border/50 bg-bg-tertiary/20 flex items-center justify-between gap-2 flex-wrap">

        {/* Left: count info */}
        <span className="text-[10px] text-text-muted whitespace-nowrap">
          {items.length === 0 ? 'No results' : (
            <>Showing <span className="text-text-secondary font-medium">{globalStart + 1}–{Math.min(globalStart + PAGE_SIZE, items.length)}</span> of <span className="text-text-secondary font-medium">{items.length}</span> results</>
          )}
        </span>

        {/* Centre: page controls */}
        {totalPages > 1 && (
          <div className="flex items-center gap-1">
            {/* Prev */}
            <button
              onClick={() => setPage(p => Math.max(0, p - 1))}
              disabled={page === 0}
              className="flex items-center gap-0.5 px-2 py-1 rounded-lg text-[10px] border border-border text-text-muted hover:text-text-primary hover:border-purple-500/40 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
            >
              <ChevronLeft size={10} /> Prev
            </button>

            {/* Page chips */}
            {pageChips().map((pg, idx, arr) => (
              <Fragment key={`chip-group-${pg}`}>
                {idx > 0 && arr[idx] - arr[idx - 1] > 1 && (
                  <span key={`dots-${idx}`} className="text-[10px] text-text-muted px-1">…</span>
                )}
                <button
                  key={`page-btn-${pg}`}
                  onClick={() => setPage(pg)}
                  className={`min-w-[26px] h-6 rounded-lg text-[10px] border transition-colors ${
                    pg === page
                      ? 'bg-purple-500/20 border-purple-500/50 text-purple-300 font-semibold'
                      : 'border-border text-text-muted hover:text-text-primary hover:border-purple-500/40'
                  }`}
                >
                  {pg + 1}
                </button>
              </Fragment>
            ))}

            {/* Next */}
            <button
              onClick={() => setPage(p => Math.min(totalPages - 1, p + 1))}
              disabled={page >= totalPages - 1}
              className="flex items-center gap-0.5 px-2 py-1 rounded-lg text-[10px] border border-border text-text-muted hover:text-text-primary hover:border-purple-500/40 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
            >
              Next <ChevronRight size={10} />
            </button>
          </div>
        )}

        {/* Right: open in Slack */}
        <a
          href={`https://slack.com/app_redirect?channel=search&query=${encodeURIComponent(query)}`}
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center gap-1 text-[10px] text-purple-400 hover:text-purple-300 transition-colors whitespace-nowrap"
        >
          Open in Slack <ExternalLink size={9} />
        </a>
      </div>
    </div>
  )
}

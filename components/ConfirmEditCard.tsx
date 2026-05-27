'use client'

import { useState } from 'react'
import { Pencil, Check, X, AlertCircle, Loader2, CheckCircle, Hash } from 'lucide-react'

export interface SlackEditTarget {
  channel_id:   string
  channel_name: string
  ts:           string
  current_text: string
  new_text:     string   // pre-filled (may equal current_text if no new text in prompt)
}

interface ConfirmEditCardProps {
  target: SlackEditTarget
  onConfirmed: () => void
  onCancelled: () => void
}

export default function ConfirmEditCard({ target, onConfirmed, onCancelled }: ConfirmEditCardProps) {
  const [editedText, setEditedText] = useState(target.new_text || target.current_text)
  const [state, setState]           = useState<'idle' | 'saving' | 'done' | 'error'>('idle')
  const [errorMsg, setErrorMsg]     = useState('')

  const unchanged = editedText.trim() === target.current_text.trim()

  async function handleSave() {
    if (!editedText.trim()) return
    setState('saving')
    setErrorMsg('')
    try {
      const res = await fetch('/api/slack/edit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channel: target.channel_id,
          ts:      target.ts,
          text:    editedText.trim(),
        }),
      })
      const data = await res.json() as { error?: string }
      if (!res.ok) throw new Error(data.error ?? 'Edit failed')
      setState('done')
      onConfirmed()
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Something went wrong.')
      setState('error')
    }
  }

  if (state === 'done') {
    return (
      <div className="flex items-center gap-3 bg-blue-500/10 border border-blue-500/30 rounded-xl px-4 py-3 text-sm text-blue-300">
        <CheckCircle size={16} />
        <span>Message updated in <span className="font-semibold">#{target.channel_name}</span> on Slack.</span>
      </div>
    )
  }

  return (
    <div className="rounded-2xl border border-blue-500/20 bg-bg-card overflow-hidden w-full">

      {/* Header */}
      <div className="flex items-center gap-2 px-4 py-2.5 bg-blue-500/10 border-b border-blue-500/20">
        <Pencil size={14} className="text-blue-400" />
        <span className="text-sm font-semibold text-blue-400">Edit Slack Message</span>
        <div className="flex items-center gap-1 ml-2 text-[11px] text-text-muted">
          <Hash size={10} />
          <span>{target.channel_name}</span>
        </div>
      </div>

      <div className="px-4 py-4 space-y-3">

        {/* Current message */}
        <div className="space-y-1">
          <p className="text-[10px] text-text-muted uppercase tracking-wide font-medium">Current message</p>
          <div className="bg-bg-tertiary rounded-lg px-3 py-2 text-[11px] text-text-muted border border-border line-through decoration-text-muted/40">
            {target.current_text || '(empty)'}
          </div>
        </div>

        {/* New message editor */}
        <div className="space-y-1">
          <p className="text-[10px] text-text-muted uppercase tracking-wide font-medium">New message</p>
          <textarea
            value={editedText}
            onChange={e => setEditedText(e.target.value)}
            rows={4}
            disabled={state === 'saving'}
            placeholder="Type the new message text…"
            className="w-full bg-bg-primary border border-blue-500/30 rounded-lg text-xs text-text-primary p-3 resize-none focus:outline-none focus:ring-1 focus:ring-blue-400/50 transition-colors disabled:opacity-50"
          />
          {unchanged && (
            <p className="text-[10px] text-amber-400">Text unchanged — edit the message before saving.</p>
          )}
        </div>

        {/* Error */}
        {state === 'error' && (
          <div className="flex items-center gap-2 text-[11px] text-red-400 bg-red-500/10 rounded-lg px-3 py-2 border border-red-500/20">
            <AlertCircle size={12} className="flex-shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

      </div>

      {/* Actions */}
      <div className="flex items-center gap-2 px-4 py-3 border-t border-border bg-bg-tertiary/50">
        <button
          onClick={handleSave}
          disabled={state === 'saving' || !editedText.trim() || unchanged}
          className="flex items-center gap-1.5 px-4 py-2 bg-blue-600 hover:bg-blue-500 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-semibold rounded-lg transition-colors"
        >
          {state === 'saving'
            ? <><Loader2 size={12} className="animate-spin" /> Updating in Slack…</>
            : <><Check size={12} /> Update in Slack</>
          }
        </button>
        <button
          onClick={onCancelled}
          disabled={state === 'saving'}
          className="flex items-center gap-1.5 px-4 py-2 bg-bg-tertiary hover:bg-bg-tertiary/80 border border-border text-text-muted hover:text-text-primary text-xs rounded-lg transition-colors"
        >
          <X size={12} /> Cancel
        </button>
        <span className="text-[10px] text-text-muted ml-auto">Will update the real Slack message</span>
      </div>
    </div>
  )
}

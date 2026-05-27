'use client'

import { useState } from 'react'
import { Trash2, X, AlertTriangle, Loader2, CheckCircle } from 'lucide-react'

export interface DeleteTarget {
  kind: 'message' | 'messages' | 'channel' | 'file' | 'files' | 'reaction' | 'pin' | 'reminder' | 'scheduled' | 'user_from_channel' | 'reactions_all'
  label: string          // human-readable: "the last message in #general"
  // payload passed to /api/slack/delete
  action: string
  params: Record<string, string | number>
  // preview rows shown in the confirmation card (optional)
  preview?: string[]
}

interface ConfirmDeleteCardProps {
  target: DeleteTarget
  onConfirmed: () => void
  onCancelled: () => void
}

const KIND_COLOR: Record<DeleteTarget['kind'], string> = {
  message:          'red',
  messages:         'red',
  channel:          'orange',
  file:             'amber',
  files:            'amber',
  reaction:         'yellow',
  reactions_all:    'yellow',
  pin:              'blue',
  reminder:         'purple',
  scheduled:        'purple',
  user_from_channel:'orange',
}

// Static class maps — Tailwind requires full class names to be present in source
const COLOR_CLASSES: Record<string, {
  border: string; bg: string; text: string; btnBg: string; iconColor: string
}> = {
  red:    { border: 'border-red-500/30',    bg: 'bg-red-500/10',    text: 'text-red-400',    btnBg: 'bg-red-600 hover:bg-red-500',       iconColor: 'text-red-400'    },
  orange: { border: 'border-orange-500/30', bg: 'bg-orange-500/10', text: 'text-orange-400', btnBg: 'bg-orange-600 hover:bg-orange-500', iconColor: 'text-orange-400' },
  amber:  { border: 'border-amber-500/30',  bg: 'bg-amber-500/10',  text: 'text-amber-400',  btnBg: 'bg-amber-600 hover:bg-amber-500',   iconColor: 'text-amber-400'  },
  yellow: { border: 'border-yellow-500/30', bg: 'bg-yellow-500/10', text: 'text-yellow-400', btnBg: 'bg-yellow-600 hover:bg-yellow-500', iconColor: 'text-yellow-400' },
  blue:   { border: 'border-blue-500/30',   bg: 'bg-blue-500/10',   text: 'text-blue-400',   btnBg: 'bg-blue-600 hover:bg-blue-500',     iconColor: 'text-blue-400'   },
  purple: { border: 'border-purple-500/30', bg: 'bg-purple-500/10', text: 'text-purple-400', btnBg: 'bg-purple-600 hover:bg-purple-500', iconColor: 'text-purple-400' },
}

export default function ConfirmDeleteCard({ target, onConfirmed, onCancelled }: ConfirmDeleteCardProps) {
  const [state, setState] = useState<'idle' | 'loading' | 'done' | 'error'>('idle')
  const [errorMsg, setErrorMsg] = useState('')
  const [resultMsg, setResultMsg] = useState('')

  const color = KIND_COLOR[target.kind] ?? 'red'
  const colorCls = COLOR_CLASSES[color] ?? COLOR_CLASSES.red

  async function handleDelete() {
    setState('loading')
    setErrorMsg('')
    try {
      const res = await fetch('/api/slack/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: target.action, params: target.params }),
      })
      const data = await res.json() as { error?: string; deleted?: number; status?: string; message?: string }
      if (!res.ok) throw new Error(data.error ?? 'Delete failed')
      const msg = data.message ?? (data.deleted !== undefined ? `Deleted ${data.deleted} item(s).` : data.status ?? 'Done.')
      setResultMsg(msg)
      setState('done')
      onConfirmed()
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Something went wrong.')
      setState('error')
    }
  }

  if (state === 'done') {
    return (
      <div className="flex items-center gap-3 bg-green-500/10 border border-green-500/30 rounded-xl px-4 py-3 text-sm text-green-400">
        <CheckCircle size={16} />
        <span>{resultMsg}</span>
      </div>
    )
  }

  return (
    <div className={`rounded-2xl border ${colorCls.border} bg-bg-card overflow-hidden w-full`}>

      {/* Header */}
      <div className={`flex items-center gap-2 px-4 py-2.5 ${colorCls.bg} border-b ${colorCls.border}`}>
        <AlertTriangle size={14} className={colorCls.iconColor} />
        <span className={`text-sm font-semibold ${colorCls.text}`}>
          {target.kind === 'user_from_channel' ? 'Confirm Removal' : 'Confirm Delete'}
        </span>
      </div>

      {/* Body */}
      <div className="px-4 py-4 space-y-3">
        {target.kind === 'user_from_channel' ? (
          <p className="text-sm text-text-primary leading-relaxed">
            Do you want to remove this user from this account/channel?
          </p>
        ) : (
          <p className="text-sm text-text-primary leading-relaxed">
            Are you sure you want to delete{' '}
            <span className="font-semibold text-text-primary">{target.label}</span>?
          </p>
        )}
        <p className="text-[11px] text-text-muted">This action cannot be undone.</p>

        {/* Preview rows */}
        {target.preview && target.preview.length > 0 && (
          <div className="border border-border rounded-lg overflow-hidden">
            <div className="px-3 py-1.5 bg-bg-tertiary border-b border-border text-[10px] text-text-muted font-medium uppercase tracking-wide">
              {target.kind === 'user_from_channel' ? 'User Details' : `Items to be deleted (${target.preview.length})`}
            </div>
            <div className="max-h-40 overflow-y-auto divide-y divide-border/40">
              {target.preview.map((row, i) => (
                <div key={i} className="px-3 py-1.5 text-[11px] text-text-secondary truncate">
                  {target.kind === 'user_from_channel' ? row : `${i + 1}. ${row}`}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Error */}
      {state === 'error' && (
        <div className="flex items-center gap-2 px-4 py-2 bg-red-500/10 border-t border-red-500/20 text-xs text-red-400">
          <AlertTriangle size={12} />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Actions */}
      <div className="flex items-center gap-2 px-4 py-3 border-t border-border bg-bg-tertiary/50">
        <button
          onClick={handleDelete}
          disabled={state === 'loading'}
          className={`flex items-center gap-1.5 px-4 py-2 ${colorCls.btnBg} disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-semibold rounded-lg transition-colors`}
        >
          {state === 'loading'
            ? <><Loader2 size={12} className="animate-spin" /> {target.kind === 'user_from_channel' ? 'Removing…' : 'Deleting…'}</>
            : target.kind === 'user_from_channel' ? 'Yes' : <><Trash2 size={12} /> Yes, Delete</>
          }
        </button>
        <button
          onClick={onCancelled}
          disabled={state === 'loading'}
          className="flex items-center gap-1.5 px-4 py-2 bg-bg-tertiary hover:bg-bg-tertiary/80 border border-border text-text-muted hover:text-text-primary text-xs font-medium rounded-lg transition-colors"
        >
          {target.kind === 'user_from_channel' ? 'No' : <><X size={12} /> Cancel</>}
        </button>
        <span className="text-[10px] text-text-muted ml-auto">This cannot be undone</span>
      </div>
    </div>
  )
}

'use client'

import { useState, useEffect, useCallback } from 'react'
import { Brain, FileText, FolderOpen, MessageCircle, RefreshCw } from 'lucide-react'

interface MemorySummary {
  index: {
    stats: {
      total_conversations: number
      total_pages: number
      total_projects: number
      tool_calls_made: number
    }
    last_updated: string
  }
  recent_pages: { page_id: string; title: string; project_id: string | null; tool_id: string }[]
  projects: { project_id: string; name: string; tools_used: string[] }[]
  recent_conversations: { conversation_id: string; title: string; updated_at: string; message_count: number }[]
}

export default function MemoryPanel({ onSelectConversation }: { onSelectConversation: (id: string) => void }) {
  const [data, setData] = useState<MemorySummary | null>(null)
  const [tab, setTab] = useState<'pages' | 'projects' | 'chats'>('chats')

  const refresh = useCallback(async () => {
    try {
      const res = await fetch('/api/memory?type=summary')
      if (!res.ok) throw new Error(`Server error ${res.status}`)
      setData(await res.json() as MemorySummary)
    } catch {
      // Silently fail — the panel just stays empty rather than crashing
    }
  }, [])

  useEffect(() => { refresh() }, [refresh])

  if (!data) return (
    <div className="text-xs text-text-muted p-3 flex items-center gap-2">
      <Brain size={12} /> Loading memory…
    </div>
  )

  const { stats } = data.index

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-[10px] text-text-muted uppercase tracking-widest">Memory Index</p>
        <button onClick={refresh} className="text-text-muted hover:text-text-primary transition-colors">
          <RefreshCw size={10} />
        </button>
      </div>

      {/* Stats grid */}
      <div className="grid grid-cols-2 gap-1.5">
        {[
          { label: 'Chats', value: stats.total_conversations, icon: MessageCircle },
          { label: 'Pages', value: stats.total_pages, icon: FileText },
          { label: 'Projects', value: stats.total_projects, icon: FolderOpen },
          { label: 'Tool Calls', value: stats.tool_calls_made, icon: Brain },
        ].map(({ label, value, icon: Icon }) => (
          <div key={label} className="bg-bg-tertiary border border-border rounded-lg p-2 text-center">
            <Icon size={10} className="text-accent-purple mx-auto mb-0.5" />
            <p className="text-sm font-semibold text-text-primary">{value}</p>
            <p className="text-[9px] text-text-muted">{label}</p>
          </div>
        ))}
      </div>

      {/* Tabs */}
      <div className="flex gap-1">
        {(['chats', 'pages', 'projects'] as const).map(t => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`flex-1 text-[10px] py-1 rounded capitalize transition-colors ${tab === t ? 'bg-accent-purple/20 text-accent-purple' : 'text-text-muted hover:text-text-secondary'}`}
          >
            {t}
          </button>
        ))}
      </div>

      {/* Tab content */}
      <div className="space-y-1 max-h-48 overflow-y-auto">
        {tab === 'chats' && data.recent_conversations.map(c => (
          <button
            key={c.conversation_id}
            onClick={() => onSelectConversation(c.conversation_id)}
            className="w-full text-left bg-bg-tertiary border border-border rounded px-2 py-1.5 hover:border-accent-purple/40 transition-colors"
          >
            <p className="text-[11px] text-text-primary truncate">{c.title}</p>
            <p className="text-[9px] text-text-muted">{c.message_count} msgs · {new Date(c.updated_at).toLocaleDateString()}</p>
          </button>
        ))}

        {tab === 'pages' && data.recent_pages.map(p => (
          <div key={p.page_id} className="bg-bg-tertiary border border-border rounded px-2 py-1.5">
            <p className="text-[11px] text-text-primary truncate">{p.title}</p>
            <p className="text-[9px] text-text-muted font-mono">{p.page_id.slice(0, 16)}…</p>
          </div>
        ))}

        {tab === 'projects' && (data.projects.length === 0
          ? <p className="text-[11px] text-text-muted text-center py-2">No projects yet</p>
          : data.projects.map(p => (
            <div key={p.project_id} className="bg-bg-tertiary border border-border rounded px-2 py-1.5">
              <p className="text-[11px] text-text-primary">{p.name}</p>
              <p className="text-[9px] text-text-muted">{p.tools_used.join(', ') || 'no tools'}</p>
            </div>
          ))
        )}
      </div>
    </div>
  )
}

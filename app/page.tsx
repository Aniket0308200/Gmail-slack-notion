'use client'

import { useState } from 'react'
import { Bot, ChevronLeft, ChevronRight } from 'lucide-react'
import ConnectionPanel from '@/components/ConnectionPanel'
import MemoryPanel from '@/components/MemoryPanel'
import ChatInterface from '@/components/ChatInterface'

export default function Home() {
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [activeConversationId, setActiveConversationId] = useState<string | undefined>()

  return (
    <div className="flex h-screen bg-bg-primary overflow-hidden">
      {/* Sidebar */}
      <aside
        className={`flex-shrink-0 bg-bg-secondary border-r border-border flex flex-col transition-all duration-300 ${sidebarOpen ? 'w-64' : 'w-0 overflow-hidden'}`}
      >
        <div className="flex items-center gap-2 px-4 py-4 border-b border-border">
          <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-accent-purple to-blue-500 flex items-center justify-center flex-shrink-0">
            <Bot size={14} className="text-white" />
          </div>
          <div>
            <p className="text-sm font-semibold text-text-primary leading-none">AI Assistant</p>
            <p className="text-[10px] text-text-muted mt-0.5">Groq · llama-3.3-70b</p>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-3 py-4 space-y-6">
          <ConnectionPanel onStatusChange={() => {}} />
          <div className="border-t border-border pt-4">
            <MemoryPanel onSelectConversation={id => setActiveConversationId(id)} />
          </div>
        </div>

        <div className="px-4 py-3 border-t border-border">
          <p className="text-[10px] text-text-muted text-center">
            Powered by{' '}
            <span className="text-accent-purple">Groq</span>
            {' · '}
            <a href="https://console.groq.com" target="_blank" rel="noreferrer" className="hover:text-text-secondary transition-colors">groq.com</a>
          </p>
        </div>
      </aside>

      {/* Toggle sidebar button */}
      <button
        onClick={() => setSidebarOpen(o => !o)}
        className="absolute left-0 top-1/2 -translate-y-1/2 z-10 w-5 h-10 bg-bg-card border border-border rounded-r-lg flex items-center justify-center text-text-muted hover:text-text-primary hover:border-accent-purple/40 transition-all"
        style={{ left: sidebarOpen ? '256px' : '0px' }}
      >
        {sidebarOpen ? <ChevronLeft size={12} /> : <ChevronRight size={12} />}
      </button>

      {/* Main chat area */}
      <main className="flex-1 flex flex-col min-w-0">
        <ChatInterface
          conversationId={activeConversationId}
          onConversationCreated={id => setActiveConversationId(id)}
        />
      </main>
    </div>
  )
}

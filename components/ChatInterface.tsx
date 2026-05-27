'use client'

import { useState, useRef, useEffect, useCallback } from 'react'
import { Send, Loader2, Plus, Zap } from 'lucide-react'
import MessageBubble, { type Message } from './MessageBubble'

const MODELS = [
  { id: 'llama-3.3-70b-versatile', label: 'Llama 3.3 70B' },
  { id: 'llama-3.1-8b-instant', label: 'Llama 3.1 8B (Fast)' },
  { id: 'mixtral-8x7b-32768', label: 'Mixtral 8x7B' },
  { id: 'gemma2-9b-it', label: 'Gemma 2 9B' },
]

const EXAMPLE_PROMPTS = [
  'Show me my unread emails',
  'List all Slack channels',
  'Create a Notion page titled "Meeting Notes" with today\'s date',
  'Search Gmail for emails from last week',
  'Send a Slack message to #general saying "Hello team!"',
  'Search Notion for pages about "project"',
]

interface ChatInterfaceProps {
  conversationId?: string
  onConversationCreated?: (id: string) => void
}

export default function ChatInterface({ conversationId, onConversationCreated }: ChatInterfaceProps) {
  const [messages, setMessages] = useState<Message[]>([])
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(false)
  const [model, setModel] = useState(MODELS[0].id)
  const [convId, setConvId] = useState<string | undefined>(conversationId)
  const [error, setError] = useState<string | null>(null)
  const bottomRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)

  const loadConversation = useCallback(async (id: string) => {
    const res = await fetch(`/api/memory?type=conversation&id=${id}`)
    if (!res.ok) return
    const data = await res.json() as { messages: Message[] }
    setMessages(data.messages.map(m => ({
      role: m.role,
      content: m.content,
      tool_calls: m.tool_calls,
      timestamp: m.timestamp,
    })))
  }, [])

  useEffect(() => {
    if (conversationId && conversationId !== convId) {
      setConvId(conversationId)
      loadConversation(conversationId)
    }
  }, [conversationId, convId, loadConversation])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages])

  useEffect(() => {
    const handleSelectPrompt = (e: Event) => {
      const customEvent = e as CustomEvent<string>
      setInput(customEvent.detail)
      inputRef.current?.focus()
    }
    window.addEventListener('select-prompt', handleSelectPrompt)
    return () => window.removeEventListener('select-prompt', handleSelectPrompt)
  }, [])

  function newChat() {
    setMessages([])
    setConvId(undefined)
    setError(null)
    inputRef.current?.focus()
  }

  async function sendMessage(text: string = input) {
    const msg = text.trim()
    if (!msg || loading) return
    setInput('')
    setError(null)

    const userMsg: Message = { role: 'user', content: msg, timestamp: new Date().toISOString() }
    setMessages(prev => [...prev, userMsg])
    setLoading(true)

    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: msg, conversation_id: convId, model }),
      })

      const data = await res.json() as {
        reply?: string
        user_message?: string
        tool_calls?: Message['tool_calls']
        conversation_id?: string
        needs_connection?: string[]
        action_type?: string | null
        action_data?: Message['action_data']
        error?: string
      }

      if (!res.ok || data.error) throw new Error(data.error ?? 'Request failed')

      // Dynamically update the user's chat bubble with the polished, spell-checked version
      if (data.user_message) {
        setMessages(prev => {
          const next = [...prev]
          // Find the last user message to update it
          const lastUserIdx = next.map(m => m.role).lastIndexOf('user')
          if (lastUserIdx !== -1) {
            next[lastUserIdx] = { ...next[lastUserIdx], content: data.user_message! }
          }
          return next
        })
      }

      if (data.conversation_id && !convId) {
        setConvId(data.conversation_id)
        onConversationCreated?.(data.conversation_id)
      }

      const assistantMsg: Message = {
        role: 'assistant',
        content: data.reply ?? '',
        tool_calls: data.tool_calls ?? [],
        needs_connection: data.needs_connection ?? [],
        action_type: data.action_type ?? null,
        action_data: data.action_data ?? undefined,
        timestamp: new Date().toISOString(),
      }
      setMessages(prev => [...prev, assistantMsg])
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong')
      setMessages(prev => prev.slice(0, -1))
    } finally {
      setLoading(false)
      inputRef.current?.focus()
    }
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      sendMessage()
    }
  }

  const isEmpty = messages.length === 0

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-border flex-shrink-0">
        <div className="flex items-center gap-2">
          <Zap size={16} className="text-accent-purple" />
          <h1 className="text-sm font-semibold text-text-primary">AI Assistant</h1>
          {convId && <span className="text-[10px] text-text-muted font-mono">{convId}</span>}
        </div>
        <div className="flex items-center gap-2">
          <select
            value={model}
            onChange={e => setModel(e.target.value)}
            className="text-[11px] bg-bg-tertiary border border-border text-text-secondary rounded px-2 py-1 focus:outline-none focus:border-accent-purple"
          >
            {MODELS.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
          <button
            onClick={newChat}
            className="flex items-center gap-1 text-[11px] text-text-muted hover:text-text-primary border border-border hover:border-accent-purple/40 rounded px-2 py-1 transition-colors"
          >
            <Plus size={11} /> New
          </button>
        </div>
      </div>

      {/* Messages */}
      <div className="flex-1 overflow-y-auto px-4 py-4">
        {isEmpty ? (
          <div className="flex flex-col items-center justify-center h-full text-center pb-8">
            <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-accent-purple to-blue-500 flex items-center justify-center mb-4 shadow-lg shadow-accent-purple/20">
              <Zap size={28} className="text-white" />
            </div>
            <h2 className="text-lg font-semibold text-text-primary mb-1">What can I help you with?</h2>
            <p className="text-sm text-text-secondary mb-6">Connect Gmail, Slack, and Notion — then ask anything.</p>
            <div className="grid grid-cols-2 gap-2 w-full max-w-lg">
              {EXAMPLE_PROMPTS.map(p => (
                <button
                  key={p}
                  onClick={() => sendMessage(p)}
                  className="text-left text-xs bg-bg-card border border-border hover:border-accent-purple/50 rounded-xl px-3 py-2.5 text-text-secondary hover:text-text-primary transition-all hover:bg-bg-tertiary"
                >
                  {p}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div>
            {messages.map((msg, i) => (
              <MessageBubble
                key={i}
                message={msg}
                onEditMessage={(text) => {
                  setInput(text)
                  inputRef.current?.focus()
                }}
                onEditPage={(instruction, _pageId, pageTitle) => {
                  if (instruction.startsWith('open-page:')) {
                    // User clicked a page in the pages list — open it
                    sendMessage(`open ${pageTitle}`)
                  } else {
                    // User typed an edit instruction in the page viewer bar
                    sendMessage(`Edit Notion page "${pageTitle}": ${instruction}`)
                  }
                }}
              />
            ))}
            {loading && (
              <div className="flex gap-3 mb-4">
                <div className="w-7 h-7 rounded-full bg-gradient-to-br from-accent-purple to-blue-500 flex-shrink-0 flex items-center justify-center text-xs font-bold text-white mt-1">
                  AI
                </div>
                <div className="bg-bg-card rounded-2xl rounded-tl-sm px-4 py-3 flex items-center gap-2">
                  <Loader2 size={14} className="animate-spin text-accent-purple" />
                  <span className="text-sm text-text-muted">Thinking…</span>
                </div>
              </div>
            )}
            <div ref={bottomRef} />
          </div>
        )}
      </div>

      {/* Error banner */}
      {error && (
        <div className="mx-4 mb-2 px-3 py-2 bg-red-900/20 border border-red-500/30 rounded-lg text-xs text-red-400">
          {error}
        </div>
      )}

      {/* Input */}
      <div className="px-4 pb-4 flex-shrink-0">
        <div className="flex items-end gap-2 bg-bg-tertiary border border-border rounded-2xl px-4 py-3 focus-within:border-accent-purple transition-colors">
          <textarea
            ref={inputRef}
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Ask anything — send email, post to Slack, create Notion page…"
            rows={1}
            className="flex-1 bg-transparent text-text-primary text-sm placeholder:text-text-muted resize-none focus:outline-none max-h-32"
            style={{ lineHeight: '1.5' }}
          />
          <button
            onClick={() => sendMessage()}
            disabled={!input.trim() || loading}
            className="w-8 h-8 rounded-xl bg-accent-purple hover:bg-accent-purpleHover disabled:opacity-30 disabled:cursor-not-allowed flex items-center justify-center transition-colors flex-shrink-0"
          >
            {loading ? <Loader2 size={14} className="animate-spin text-white" /> : <Send size={14} className="text-white" />}
          </button>
        </div>
        <p className="text-[10px] text-text-muted mt-1.5 text-center">Enter to send · Shift+Enter for new line</p>
      </div>
    </div>
  )
}

'use client'

import { useState } from 'react'
import { ChevronDown, ChevronRight, Mail, MessageSquare, FileText, AlertCircle, CheckCircle } from 'lucide-react'

interface ToolCallRecord {
  tool: string
  function: string
  args: Record<string, unknown>
  result: unknown
  error: string | null
  executed_at: string
}

const toolIcons: Record<string, React.ElementType> = {
  gmail: Mail,
  slack: MessageSquare,
  notion: FileText,
}

const toolColors: Record<string, string> = {
  gmail: 'text-red-400 border-red-400/30 bg-red-400/5',
  slack: 'text-purple-400 border-purple-400/30 bg-purple-400/5',
  notion: 'text-blue-400 border-blue-400/30 bg-blue-400/5',
}

function formatFunctionName(name: string | undefined): string {
  if (!name) return 'Unknown Action'
  return name.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase())
}

function ResultDisplay({ result }: { result: unknown }) {
  if (result === null || result === undefined) return <span className="text-text-muted">null</span>
  if (typeof result === 'object') {
    const obj = result as Record<string, unknown>
    return (
      <div className="space-y-1">
        {Object.entries(obj).map(([k, v]) => (
          <div key={k} className="flex gap-2 text-xs">
            <span className="text-text-secondary min-w-[80px] flex-shrink-0">{k}:</span>
            <span className="text-text-primary break-all">
              {Array.isArray(v)
                ? `[${(v as unknown[]).length} items]`
                : typeof v === 'object' && v !== null
                ? JSON.stringify(v).slice(0, 120)
                : String(v)}
            </span>
          </div>
        ))}
      </div>
    )
  }
  return <span className="text-text-primary text-xs">{String(result)}</span>
}

export default function ToolResultCard({ toolCall }: { toolCall: ToolCallRecord }) {
  const [expanded, setExpanded] = useState(false)
  const Icon = toolIcons[toolCall.tool] ?? FileText
  const colorClass = toolColors[toolCall.tool] ?? 'text-gray-400 border-gray-400/30 bg-gray-400/5'
  const hasError = !!toolCall.error

  return (
    <div className={`border rounded-lg overflow-hidden mb-2 ${colorClass}`}>
      <button
        onClick={() => setExpanded(e => !e)}
        className="w-full flex items-center gap-2 px-3 py-2 hover:bg-white/5 transition-colors"
      >
        <Icon size={14} />
        <span className="text-xs font-medium flex-1 text-left">{formatFunctionName(toolCall.function)}</span>
        {hasError
          ? <AlertCircle size={12} className="text-red-400" />
          : <CheckCircle size={12} className="text-green-400" />
        }
        {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
      </button>

      {expanded && (
        <div className="px-3 pb-3 space-y-2 border-t border-current/10">
          <div>
            <p className="text-[10px] text-text-muted uppercase tracking-wide mt-2 mb-1">Input</p>
            <div className="bg-black/20 rounded p-2">
              {Object.entries(toolCall.args).map(([k, v]) => (
                <div key={k} className="flex gap-2 text-xs">
                  <span className="text-text-secondary min-w-[60px]">{k}:</span>
                  <span className="text-text-primary break-all">{String(v).slice(0, 200)}</span>
                </div>
              ))}
            </div>
          </div>
          <div>
            <p className="text-[10px] text-text-muted uppercase tracking-wide mb-1">
              {hasError ? 'Error' : 'Result'}
            </p>
            <div className={`rounded p-2 ${hasError ? 'bg-red-900/20' : 'bg-black/20'}`}>
              {hasError
                ? <span className="text-red-400 text-xs">{toolCall.error}</span>
                : <ResultDisplay result={toolCall.result} />
              }
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

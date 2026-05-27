'use client'

import { useState, useRef, useCallback } from 'react'
import {
  ExternalLink, FileText, CheckSquare, Square, ChevronDown, ChevronRight,
  Code2, Quote, Minus, Wand2, Save, X, Plus, Trash2, Type, List,
  ListOrdered, CheckSquare as CheckIcon, AlignLeft, Loader2
} from 'lucide-react'
import type { NotionBlock } from '@/lib/notion'

// ── Types ─────────────────────────────────────────────────────────────────────

interface EditableBlock extends NotionBlock {
  _id: string          // local stable key
  _dirty: boolean      // has unsaved edits
  _deleted: boolean    // marked for deletion
}

interface Props {
  pageId: string
  title: string
  url: string
  blocks: NotionBlock[]
  autoFilled?: boolean
  wasEmpty?: boolean
  rawContent?: string                       // current markdown — passed to AI for section-aware edits
  onEdit?: (instruction: string) => void   // AI-prompt edit
}

// ── Block-type menu items ─────────────────────────────────────────────────────

const BLOCK_TYPES: { type: NotionBlock['type']; label: string; icon: React.ReactNode; prefix: string }[] = [
  { type: 'heading_1',          label: 'Heading 1',  icon: <span className="font-bold text-sm">H1</span>, prefix: '# ' },
  { type: 'heading_2',          label: 'Heading 2',  icon: <span className="font-bold text-xs">H2</span>, prefix: '## ' },
  { type: 'heading_3',          label: 'Heading 3',  icon: <span className="font-bold text-xs">H3</span>, prefix: '### ' },
  { type: 'paragraph',          label: 'Text',       icon: <Type size={12} />, prefix: '' },
  { type: 'bulleted_list_item', label: 'Bullet',     icon: <List size={12} />, prefix: '- ' },
  { type: 'numbered_list_item', label: 'Numbered',   icon: <ListOrdered size={12} />, prefix: '1. ' },
  { type: 'to_do',              label: 'Checkbox',   icon: <CheckIcon size={12} />, prefix: '- [ ] ' },
  { type: 'quote',              label: 'Quote',      icon: <Quote size={12} />, prefix: '> ' },
  { type: 'callout',            label: 'Callout',    icon: <span className="text-xs">💡</span>, prefix: '>> ' },
  { type: 'divider',            label: 'Divider',    icon: <Minus size={12} />, prefix: '---' },
  { type: 'code',               label: 'Code',       icon: <Code2 size={12} />, prefix: '```\n' },
]

// ── Helpers ───────────────────────────────────────────────────────────────────

function uid() { return Math.random().toString(36).slice(2, 9) }

function blocksToMarkdown(blocks: EditableBlock[]): string {
  return blocks
    .filter(b => !b._deleted)
    .map(b => {
      switch (b.type) {
        case 'heading_1':          return `# ${b.text}`
        case 'heading_2':          return `## ${b.text}`
        case 'heading_3':          return `### ${b.text}`
        case 'bulleted_list_item': return `- ${b.text}`
        case 'numbered_list_item': return `${b.number ?? 1}. ${b.text}`
        case 'to_do':              return `- [${b.checked ? 'x' : ' '}] ${b.text}`
        case 'quote':              return `> ${b.text}`
        case 'callout':            return `>> ${b.text}`
        case 'code':               return `\`\`\`${b.language ?? ''}\n${b.text}\n\`\`\``
        case 'divider':            return `---`
        case 'table':              return b.rows?.map(r => `| ${r.join(' | ')} |`).join('\n') ?? ''
        default:                   return b.text
      }
    })
    .join('\n\n')
}

function toEditable(block: NotionBlock): EditableBlock {
  return { ...block, _id: uid(), _dirty: false, _deleted: false }
}

// ── Inline block editor ───────────────────────────────────────────────────────

interface BlockEditorProps {
  block: EditableBlock
  index: number
  total: number
  onChange: (id: string, updates: Partial<EditableBlock>) => void
  onDelete: (id: string) => void
  onAddAfter: (index: number, type: NotionBlock['type']) => void
}

function BlockEditor({ block, index, onChange, onDelete, onAddAfter }: BlockEditorProps) {
  const [isEditing, setIsEditing] = useState(false)
  const [showTypeMenu, setShowTypeMenu] = useState(false)
  const [showAddMenu, setShowAddMenu] = useState(false)
  const [toggleOpen, setToggleOpen] = useState(true)
  const inputRef = useRef<HTMLTextAreaElement>(null)

  function startEdit() {
    if (block.type === 'divider') return
    setIsEditing(true)
    setTimeout(() => inputRef.current?.focus(), 50)
  }

  function commitEdit(newText: string) {
    onChange(block._id, { text: newText.trim(), _dirty: true })
    setIsEditing(false)
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Escape') { setIsEditing(false) }
    if (e.key === 'Enter' && !e.shiftKey && block.type !== 'code') {
      e.preventDefault()
      commitEdit((e.target as HTMLTextAreaElement).value)
    }
  }

  const dirtyDot = block._dirty
    ? <span className="absolute -top-1 -right-1 w-2 h-2 bg-amber-400 rounded-full" title="Unsaved" />
    : null

  // ── Edit textarea ──
  if (isEditing && block.type !== 'divider' && block.type !== 'table') {
    return (
      <div className="relative group my-0.5">
        <textarea
          ref={inputRef}
          defaultValue={block.text}
          onBlur={e => commitEdit(e.target.value)}
          onKeyDown={handleKeyDown}
          rows={block.type === 'code' ? 4 : block.type === 'paragraph' ? 3 : 1}
          className={`w-full bg-bg-tertiary border border-accent-purple/60 rounded-lg px-3 py-2 text-text-primary resize-none focus:outline-none focus:ring-1 focus:ring-accent-purple/40 transition-colors
            ${block.type === 'heading_1' ? 'text-xl font-bold' : ''}
            ${block.type === 'heading_2' ? 'text-lg font-semibold' : ''}
            ${block.type === 'heading_3' ? 'text-base font-medium' : ''}
            ${block.type === 'code' ? 'font-mono text-xs text-green-300 bg-bg-primary' : 'text-sm'}
          `}
          autoFocus
        />
        <span className="text-[10px] text-text-muted mt-0.5 block">Enter to save · Esc to cancel · Shift+Enter for new line</span>
      </div>
    )
  }

  // ── Display mode ──
  const hoverCls = 'relative group cursor-pointer hover:bg-bg-tertiary rounded-lg px-2 py-0.5 transition-colors'

  const ActionBar = () => (
    <div className="absolute right-1 top-1/2 -translate-y-1/2 hidden group-hover:flex items-center gap-0.5 bg-bg-card border border-border rounded-md px-1 py-0.5 shadow-sm z-10">
      {/* Type switcher */}
      <div className="relative">
        <button
          onClick={e => { e.stopPropagation(); setShowTypeMenu(v => !v) }}
          className="text-[10px] text-text-muted hover:text-text-primary px-1.5 py-0.5 rounded hover:bg-bg-tertiary transition-colors"
          title="Change block type"
        >
          <Type size={10} />
        </button>
        {showTypeMenu && (
          <div className="absolute right-0 top-6 bg-bg-card border border-border rounded-lg shadow-lg p-1 z-20 w-36">
            {BLOCK_TYPES.map(bt => (
              <button
                key={bt.type}
                onClick={e => {
                  e.stopPropagation()
                  onChange(block._id, { type: bt.type, _dirty: true })
                  setShowTypeMenu(false)
                }}
                className={`flex items-center gap-2 w-full text-left text-[11px] px-2 py-1 rounded hover:bg-bg-tertiary transition-colors ${block.type === bt.type ? 'text-accent-purple' : 'text-text-secondary'}`}
              >
                {bt.icon} {bt.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Add block after */}
      <div className="relative">
        <button
          onClick={e => { e.stopPropagation(); setShowAddMenu(v => !v) }}
          className="text-[10px] text-text-muted hover:text-green-400 px-1.5 py-0.5 rounded hover:bg-bg-tertiary transition-colors"
          title="Add block below"
        >
          <Plus size={10} />
        </button>
        {showAddMenu && (
          <div className="absolute right-0 top-6 bg-bg-card border border-border rounded-lg shadow-lg p-1 z-20 w-36">
            {BLOCK_TYPES.map(bt => (
              <button
                key={bt.type}
                onClick={e => {
                  e.stopPropagation()
                  onAddAfter(index, bt.type)
                  setShowAddMenu(false)
                }}
                className="flex items-center gap-2 w-full text-left text-[11px] px-2 py-1 rounded hover:bg-bg-tertiary transition-colors text-text-secondary"
              >
                {bt.icon} {bt.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Delete */}
      <button
        onClick={e => { e.stopPropagation(); onDelete(block._id) }}
        className="text-[10px] text-text-muted hover:text-red-400 px-1.5 py-0.5 rounded hover:bg-bg-tertiary transition-colors"
        title="Delete block"
      >
        <Trash2 size={10} />
      </button>
    </div>
  )

  switch (block.type) {
    case 'heading_1':
      return (
        <div className={`${hoverCls} mt-5 mb-1.5`} onClick={startEdit}>
          {dirtyDot}
          <h1 className="text-xl font-bold text-text-primary border-b border-border/50 pb-1 pr-16">{block.text || <span className="text-text-muted italic">Heading 1…</span>}</h1>
          <ActionBar />
        </div>
      )
    case 'heading_2':
      return (
        <div className={`${hoverCls} mt-4 mb-1`} onClick={startEdit}>
          {dirtyDot}
          <h2 className="text-lg font-semibold text-text-primary pr-16">{block.text || <span className="text-text-muted italic">Heading 2…</span>}</h2>
          <ActionBar />
        </div>
      )
    case 'heading_3':
      return (
        <div className={`${hoverCls} mt-3 mb-0.5`} onClick={startEdit}>
          {dirtyDot}
          <h3 className="text-base font-medium text-text-secondary pr-16">{block.text || <span className="text-text-muted italic">Heading 3…</span>}</h3>
          <ActionBar />
        </div>
      )
    case 'paragraph':
      return (
        <div className={`${hoverCls} my-0.5`} onClick={startEdit}>
          {dirtyDot}
          <p className="text-sm text-text-secondary leading-relaxed pr-16">{block.text || <span className="text-text-muted italic">Empty paragraph — click to edit</span>}</p>
          <ActionBar />
        </div>
      )
    case 'bulleted_list_item':
      return (
        <div className={`${hoverCls} my-0.5 flex gap-2`} onClick={startEdit}>
          {dirtyDot}
          <span className="text-accent-purple mt-1.5 text-xs flex-shrink-0">•</span>
          <p className="text-sm text-text-secondary leading-relaxed pr-16 flex-1">{block.text}</p>
          <ActionBar />
        </div>
      )
    case 'numbered_list_item':
      return (
        <div className={`${hoverCls} my-0.5 flex gap-2`} onClick={startEdit}>
          {dirtyDot}
          <span className="text-accent-purple text-xs flex-shrink-0 font-mono mt-0.5 w-5">{block.number}.</span>
          <p className="text-sm text-text-secondary leading-relaxed pr-16 flex-1">{block.text}</p>
          <ActionBar />
        </div>
      )
    case 'to_do':
      return (
        <div className={`${hoverCls} my-0.5 flex gap-2 items-start`}>
          {dirtyDot}
          <button
            onClick={e => { e.stopPropagation(); onChange(block._id, { checked: !block.checked, _dirty: true }) }}
            className="flex-shrink-0 mt-0.5 hover:scale-110 transition-transform"
          >
            {block.checked
              ? <CheckSquare size={15} className="text-green-400" />
              : <Square size={15} className="text-text-muted" />
            }
          </button>
          <p
            className={`text-sm leading-relaxed pr-16 flex-1 ${block.checked ? 'line-through text-text-muted' : 'text-text-secondary'}`}
            onClick={startEdit}
          >
            {block.text}
          </p>
          <ActionBar />
        </div>
      )
    case 'quote':
      return (
        <div className={`${hoverCls} my-1 flex gap-3`} onClick={startEdit}>
          {dirtyDot}
          <div className="w-0.5 bg-accent-purple rounded-full flex-shrink-0 min-h-[20px]" />
          <Quote size={11} className="text-text-muted flex-shrink-0 mt-1" />
          <p className="text-sm text-text-muted italic leading-relaxed pr-16 flex-1">{block.text}</p>
          <ActionBar />
        </div>
      )
    case 'callout':
      return (
        <div className={`${hoverCls} my-1.5 bg-accent-purple/10 border border-accent-purple/20 rounded-lg px-3 py-2`} onClick={startEdit}>
          {dirtyDot}
          <div className="flex gap-3">
            <span className="text-sm flex-shrink-0">💡</span>
            <p className="text-sm text-text-secondary leading-relaxed pr-16 flex-1">{block.text}</p>
          </div>
          <ActionBar />
        </div>
      )
    case 'toggle':
      return (
        <div className="my-0.5">
          <button onClick={() => setToggleOpen(v => !v)} className="flex items-center gap-2 text-sm text-text-secondary hover:text-text-primary w-full text-left px-2 py-0.5 rounded hover:bg-bg-tertiary transition-colors">
            {toggleOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            <span className="font-medium">{block.text}</span>
          </button>
          {toggleOpen && <div className="ml-5 mt-1 border-l border-border pl-3 text-xs text-text-muted">(toggle content)</div>}
        </div>
      )
    case 'code':
      return (
        <div className={`${hoverCls} my-2`} onClick={startEdit}>
          {dirtyDot}
          {block.language && (
            <div className="flex items-center gap-1.5 bg-bg-primary border border-border border-b-0 rounded-t-lg px-3 py-1">
              <Code2 size={11} className="text-text-muted" />
              <span className="text-[10px] text-text-muted font-mono">{block.language}</span>
            </div>
          )}
          <pre className="bg-bg-primary border border-border rounded-b-lg px-3 py-2.5 text-xs font-mono text-green-300 overflow-x-auto pr-16">{block.text}</pre>
          <ActionBar />
        </div>
      )
    case 'divider':
      return <hr className="my-3 border-border" />
    case 'table':
      if (!block.rows?.length) return null
      return (
        <div className="my-2 overflow-x-auto relative group">
          <table className="text-xs w-full border-collapse">
            <thead>
              <tr>{block.rows[0].map((cell, ci) => (
                <th key={ci} className="text-left px-3 py-2 bg-bg-tertiary border border-border text-text-primary font-medium">{cell}</th>
              ))}</tr>
            </thead>
            <tbody>
              {block.rows.slice(1).map((row, ri) => (
                <tr key={ri} className="hover:bg-bg-tertiary/50 transition-colors">
                  {row.map((cell, ci) => (
                    <td key={ci} className="px-3 py-2 border border-border text-text-secondary">{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <div className="absolute right-1 top-1 hidden group-hover:flex items-center gap-1 bg-bg-card border border-border rounded-md px-1 py-0.5">
            <span className="text-[10px] text-text-muted">Edit table via AI prompt below</span>
            <button onClick={() => onDelete(block._id)} className="text-text-muted hover:text-red-400 ml-1"><Trash2 size={9} /></button>
          </div>
        </div>
      )
    default:
      return block.text ? <p className="text-sm text-text-secondary my-0.5 px-2">{block.text}</p> : null
  }
}

// ── Main viewer ───────────────────────────────────────────────────────────────

export default function NotionPageViewer({ pageId, title, url, blocks: initialBlocks, autoFilled, wasEmpty, rawContent, onEdit }: Props) {
  const [blocks, setBlocks] = useState<EditableBlock[]>(() => initialBlocks.map(toEditable))
  const [pageTitle, setPageTitle] = useState(title)
  const [editingTitle, setEditingTitle] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveMsg, setSaveMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null)
  const [aiInstruction, setAiInstruction] = useState('')

  const hasDirty = blocks.some(b => b._dirty || b._deleted)
  const dirtyCount = blocks.filter(b => b._dirty).length + blocks.filter(b => b._deleted).length

  // ── Block mutations ──

  const onChange = useCallback((id: string, updates: Partial<EditableBlock>) => {
    setBlocks(prev => prev.map(b => b._id === id ? { ...b, ...updates } : b))
  }, [])

  const onDelete = useCallback((id: string) => {
    setBlocks(prev => prev.map(b => b._id === id ? { ...b, _deleted: true, _dirty: true } : b))
  }, [])

  const onAddAfter = useCallback((index: number, type: NotionBlock['type']) => {
    const newBlock: EditableBlock = { _id: uid(), type, text: '', _dirty: true, _deleted: false }
    if (type === 'to_do') newBlock.checked = false
    setBlocks(prev => {
      const next = [...prev]
      next.splice(index + 1, 0, newBlock)
      return next
    })
  }, [])

  // ── Save to Notion ──

  async function saveToNotion() {
    setSaving(true)
    setSaveMsg(null)
    try {
      const markdown = blocksToMarkdown(blocks)
      const res = await fetch('/api/notion/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          page_id: pageId,
          content: markdown,
          new_title: pageTitle !== title ? pageTitle : undefined,
        }),
      })
      if (!res.ok) throw new Error('Save failed')
      // Mark all blocks as clean
      setBlocks(prev => prev.filter(b => !b._deleted).map(b => ({ ...b, _dirty: false })))
      setSaveMsg({ type: 'success', text: `Saved to Notion — ${new Date().toLocaleTimeString()}` })
    } catch (err) {
      setSaveMsg({ type: 'error', text: err instanceof Error ? err.message : 'Save failed' })
    } finally {
      setSaving(false)
    }
  }

  function discardChanges() {
    setBlocks(initialBlocks.map(toEditable))
    setPageTitle(title)
    setSaveMsg(null)
  }

  function handleAiEdit(e: React.FormEvent) {
    e.preventDefault()
    if (!aiInstruction.trim()) return
    onEdit?.(aiInstruction.trim())
    setAiInstruction('')
  }

  const visibleBlocks = blocks.filter(b => !b._deleted)

  const stats = {
    tasks: visibleBlocks.filter(b => b.type === 'to_do').length,
    done:  visibleBlocks.filter(b => b.type === 'to_do' && b.checked).length,
  }

  return (
    <div className="w-full rounded-2xl border border-border bg-bg-card overflow-hidden">

      {/* ── Header ── */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-border bg-bg-tertiary">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <FileText size={15} className="text-blue-400 flex-shrink-0" />
          {editingTitle ? (
            <input
              autoFocus
              defaultValue={pageTitle}
              onBlur={e => { setPageTitle(e.target.value); setEditingTitle(false) }}
              onKeyDown={e => { if (e.key === 'Enter') { setPageTitle((e.target as HTMLInputElement).value); setEditingTitle(false) } if (e.key === 'Escape') setEditingTitle(false) }}
              className="text-sm font-semibold bg-bg-primary border border-accent-purple/50 rounded px-2 py-0.5 text-text-primary focus:outline-none flex-1"
            />
          ) : (
            <button onClick={() => setEditingTitle(true)} className="text-sm font-semibold text-text-primary hover:text-accent-purple truncate transition-colors text-left" title="Click to rename">
              {pageTitle}
            </button>
          )}
          {autoFilled && (
            <span className="flex items-center gap-1 text-[10px] bg-amber-500/20 text-amber-400 border border-amber-500/30 rounded-full px-2 py-0.5 flex-shrink-0">
              <Wand2 size={9} /> Auto-filled
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 flex-shrink-0">
          {stats.tasks > 0 && (
            <span className="text-[10px] text-text-muted">{stats.done}/{stats.tasks} tasks</span>
          )}
          {url && (
            <a href={url} target="_blank" rel="noopener noreferrer"
              className="flex items-center gap-1 text-[10px] text-blue-400 hover:text-blue-300 transition-colors">
              Notion <ExternalLink size={9} />
            </a>
          )}
        </div>
      </div>

      {/* ── Unsaved changes bar ── */}
      {hasDirty && (
        <div className="flex items-center justify-between px-4 py-2 bg-amber-500/10 border-b border-amber-500/20">
          <span className="text-[11px] text-amber-400">{dirtyCount} unsaved change(s)</span>
          <div className="flex items-center gap-2">
            <button onClick={discardChanges} className="flex items-center gap-1 text-[11px] text-text-muted hover:text-red-400 transition-colors">
              <X size={10} /> Discard
            </button>
            <button
              onClick={saveToNotion}
              disabled={saving}
              className="flex items-center gap-1.5 text-[11px] bg-green-600 hover:bg-green-500 disabled:opacity-50 text-white px-2.5 py-1 rounded-lg transition-colors"
            >
              {saving ? <Loader2 size={10} className="animate-spin" /> : <Save size={10} />}
              Save to Notion
            </button>
          </div>
        </div>
      )}

      {/* ── Save status ── */}
      {saveMsg && (
        <div className={`px-4 py-2 text-[11px] border-b ${saveMsg.type === 'success' ? 'bg-green-500/10 border-green-500/20 text-green-400' : 'bg-red-500/10 border-red-500/20 text-red-400'}`}>
          {saveMsg.type === 'success' ? '✅' : '❌'} {saveMsg.text}
        </div>
      )}

      {/* ── How to edit hint (shown once) ── */}
      <div className="flex items-center gap-2 px-4 py-1.5 bg-bg-tertiary/30 border-b border-border/40">
        <span className="text-[10px] text-text-muted">💡 Click any block to edit · Hover for block controls · Use AI bar below for complex changes</span>
      </div>

      {/* ── Content ── */}
      <div className="px-4 py-3 max-h-[500px] overflow-y-auto">
        {visibleBlocks.length === 0 ? (
          <p className="text-sm text-text-muted italic text-center py-8">
            Empty page — use the + button or AI bar below to add content
          </p>
        ) : (
          visibleBlocks.map((block, i) => (
            <BlockEditor
              key={block._id}
              block={block}
              index={i}
              total={visibleBlocks.length}
              onChange={onChange}
              onDelete={onDelete}
              onAddAfter={onAddAfter}
            />
          ))
        )}

        {/* Add block at end */}
        <button
          onClick={() => onAddAfter(visibleBlocks.length - 1, 'paragraph')}
          className="flex items-center gap-2 text-[11px] text-text-muted hover:text-text-primary mt-3 px-2 py-1.5 rounded-lg hover:bg-bg-tertiary transition-colors w-full"
        >
          <Plus size={11} /> Add a block
        </button>
      </div>

      {/* ── AI prompt edit bar ── */}
      {onEdit && (
        <div className="border-t border-border bg-bg-tertiary/50">
          {/* Section quick-pick chips */}
          {(() => {
            const headings = visibleBlocks.filter(b => b.type.startsWith('heading')).map(b => b.text)
            if (headings.length === 0) return null
            return (
              <div className="px-4 pt-2.5 pb-1 flex flex-wrap gap-1.5">
                <span className="text-[10px] text-text-muted mr-1">Sections:</span>
                {headings.map((h, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => setAiInstruction(`update the "${h}" section — `)}
                    className="text-[10px] bg-bg-primary border border-border hover:border-accent-purple/50 text-text-muted hover:text-accent-purple px-2 py-0.5 rounded-full transition-colors"
                  >
                    {h}
                  </button>
                ))}
              </div>
            )
          })()}

        <form onSubmit={handleAiEdit} className="px-4 py-3 flex gap-2">
          <div className="flex items-center gap-1.5 flex-shrink-0">
            <Wand2 size={13} className="text-accent-purple" />
            <span className="text-[11px] text-text-muted font-medium">AI Edit:</span>
          </div>
          <input
            value={aiInstruction}
            onChange={e => setAiInstruction(e.target.value)}
            placeholder='e.g. "add employee table", "update the Attendees section", "mark task 1 done"'
            className="flex-1 bg-bg-primary border border-border rounded-lg px-3 py-1.5 text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:border-accent-purple transition-colors"
          />
          <button
            type="submit"
            disabled={!aiInstruction.trim()}
            className="px-3 py-1.5 bg-accent-purple hover:bg-accent-purpleHover disabled:opacity-40 text-white text-xs rounded-lg transition-colors flex-shrink-0"
          >
            Preview
          </button>
        </form>
        </div>
      )}
    </div>
  )
}

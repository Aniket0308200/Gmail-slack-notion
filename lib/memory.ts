import fs from 'fs'
import path from 'path'
import { v4 as uuidv4 } from 'uuid'

const MEMORY_DIR = path.join(process.cwd(), 'memory')
const CREDS_DIR = path.join(process.cwd(), 'credentials')

export function ensureDirs() {
  ;[MEMORY_DIR, CREDS_DIR].forEach(d => {
    if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true })
  })
}

function readJson<T>(file: string, fallback: T): T {
  const p = path.join(MEMORY_DIR, file)
  try {
    if (!fs.existsSync(p)) return fallback
    return JSON.parse(fs.readFileSync(p, 'utf-8')) as T
  } catch {
    return fallback
  }
}

function writeJson(file: string, data: unknown) {
  ensureDirs()
  fs.writeFileSync(path.join(MEMORY_DIR, file), JSON.stringify(data, null, 2))
}

export function readCreds<T>(file: string, fallback: T): T {
  const p = path.join(CREDS_DIR, file)
  try {
    if (!fs.existsSync(p)) return fallback
    return JSON.parse(fs.readFileSync(p, 'utf-8')) as T
  } catch {
    return fallback
  }
}

export function writeCreds(file: string, data: unknown) {
  ensureDirs()
  fs.writeFileSync(path.join(CREDS_DIR, file), JSON.stringify(data, null, 2))
}

// ── Types ────────────────────────────────────────────────────────────────────

export interface ToolRecord {
  tool_id: string
  name: string
  type: 'email' | 'messaging' | 'docs'
  connected: boolean
  connected_at: string | null
  metadata: Record<string, string>
}

export interface ToolsIndex {
  gmail: ToolRecord
  slack: ToolRecord
  notion: ToolRecord
}

export interface PageRecord {
  page_id: string
  title: string
  project_id: string | null
  tool_id: string
  created_at: string
  url: string | null
}

export interface ProjectRecord {
  project_id: string
  name: string
  created_at: string
  updated_at: string
  tools_used: string[]
  page_ids: string[]
  conversation_ids: string[]
}

export interface ToolCallRecord {
  tool: string
  function: string
  args: Record<string, unknown>
  result: unknown
  error: string | null
  executed_at: string
}

export interface MessageRecord {
  message_id: string
  role: 'user' | 'assistant'
  content: string
  timestamp: string
  tool_calls: ToolCallRecord[]
}

export interface ConversationRecord {
  conversation_id: string
  project_id: string | null
  started_at: string
  updated_at: string
  title: string
  messages: MessageRecord[]
}

export interface MemoryIndex {
  version: string
  last_updated: string
  stats: {
    total_conversations: number
    total_pages: number
    total_projects: number
    tool_calls_made: number
  }
}

// ── Defaults ─────────────────────────────────────────────────────────────────

const defaultTools: ToolsIndex = {
  gmail: { tool_id: 'tool_gmail_001', name: 'Gmail', type: 'email', connected: false, connected_at: null, metadata: {} },
  slack: { tool_id: 'tool_slack_001', name: 'Slack', type: 'messaging', connected: false, connected_at: null, metadata: {} },
  notion: { tool_id: 'tool_notion_001', name: 'Notion', type: 'docs', connected: false, connected_at: null, metadata: {} },
}

const defaultIndex: MemoryIndex = {
  version: '1.0',
  last_updated: new Date().toISOString(),
  stats: { total_conversations: 0, total_pages: 0, total_projects: 0, tool_calls_made: 0 },
}

// ── Tools ────────────────────────────────────────────────────────────────────

export function getTools(): ToolsIndex {
  return readJson('tools.json', defaultTools)
}

export function updateTool(tool: keyof ToolsIndex, patch: Partial<ToolRecord>) {
  const tools = getTools()
  tools[tool] = { ...tools[tool], ...patch }
  writeJson('tools.json', tools)
}

export function disconnectTool(tool: keyof ToolsIndex) {
  updateTool(tool, { connected: false, connected_at: null, metadata: {} })
}

// ── Pages ────────────────────────────────────────────────────────────────────

export function getPages(): PageRecord[] {
  return readJson<{ pages: PageRecord[] }>('pages.json', { pages: [] }).pages
}

export function addPage(page: Omit<PageRecord, 'page_id' | 'created_at'> & { page_id?: string }): PageRecord {
  const pages = getPages()
  const record: PageRecord = {
    page_id: page.page_id || uuidv4(),
    title: page.title,
    project_id: page.project_id,
    tool_id: page.tool_id,
    created_at: new Date().toISOString(),
    url: page.url,
  }
  pages.push(record)
  writeJson('pages.json', { pages })
  updateIndex({ total_pages: getPages().length })
  return record
}

// ── Projects ─────────────────────────────────────────────────────────────────

export function getProjects(): ProjectRecord[] {
  return readJson<{ projects: ProjectRecord[] }>('projects.json', { projects: [] }).projects
}

export function getOrCreateProject(name: string): ProjectRecord {
  const projects = getProjects()
  const existing = projects.find(p => p.name.toLowerCase() === name.toLowerCase())
  if (existing) return existing
  const project: ProjectRecord = {
    project_id: `proj_${uuidv4().slice(0, 8)}`,
    name,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    tools_used: [],
    page_ids: [],
    conversation_ids: [],
  }
  projects.push(project)
  writeJson('projects.json', { projects })
  updateIndex({ total_projects: projects.length })
  return project
}

export function updateProject(project_id: string, patch: Partial<ProjectRecord>) {
  const projects = getProjects()
  const idx = projects.findIndex(p => p.project_id === project_id)
  if (idx === -1) return
  projects[idx] = { ...projects[idx], ...patch, updated_at: new Date().toISOString() }
  writeJson('projects.json', { projects })
}

// ── Conversations ─────────────────────────────────────────────────────────────

export function getConversations(): ConversationRecord[] {
  return readJson<{ conversations: ConversationRecord[] }>('conversations.json', { conversations: [] }).conversations
}

export function getConversation(id: string): ConversationRecord | null {
  return getConversations().find(c => c.conversation_id === id) ?? null
}

export function createConversation(title?: string): ConversationRecord {
  const conversations = getConversations()
  const conv: ConversationRecord = {
    conversation_id: `conv_${uuidv4().slice(0, 8)}`,
    project_id: null,
    started_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    title: title || `Conversation ${conversations.length + 1}`,
    messages: [],
  }
  conversations.push(conv)
  writeJson('conversations.json', { conversations })
  updateIndex({ total_conversations: conversations.length })
  return conv
}

export function appendMessage(conversation_id: string, msg: Omit<MessageRecord, 'message_id' | 'timestamp'>) {
  const conversations = getConversations()
  const idx = conversations.findIndex(c => c.conversation_id === conversation_id)
  if (idx === -1) return
  const message: MessageRecord = {
    message_id: uuidv4(),
    ...msg,
    timestamp: new Date().toISOString(),
  }
  conversations[idx].messages.push(message)
  conversations[idx].updated_at = new Date().toISOString()

  // auto-title from first user message
  if (msg.role === 'user' && conversations[idx].messages.filter(m => m.role === 'user').length === 1) {
    conversations[idx].title = msg.content.slice(0, 60) + (msg.content.length > 60 ? '…' : '')
  }

  writeJson('conversations.json', { conversations })

  if (msg.tool_calls.length > 0) {
    const index = getIndex()
    updateIndex({ tool_calls_made: index.stats.tool_calls_made + msg.tool_calls.length })
  }
}

// ── Index ────────────────────────────────────────────────────────────────────

export function getIndex(): MemoryIndex {
  return readJson('index.json', defaultIndex)
}

function updateIndex(stats: Partial<MemoryIndex['stats']>) {
  const index = getIndex()
  index.stats = { ...index.stats, ...stats }
  index.last_updated = new Date().toISOString()
  writeJson('index.json', index)
}

// ── Full dump for context ─────────────────────────────────────────────────────

export function getMemorySummary() {
  return {
    index: getIndex(),
    tools: getTools(),
    recent_pages: getPages().slice(-10),
    projects: getProjects(),
    recent_conversations: getConversations()
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
      .slice(0, 5)
      .map(c => ({ conversation_id: c.conversation_id, title: c.title, updated_at: c.updated_at, message_count: c.messages.length })),
  }
}

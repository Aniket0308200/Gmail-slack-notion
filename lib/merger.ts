// Layer 4 (Formatting): normalizes all task results into a structured summary
// and builds the context string that the final Groq call uses to generate a
// natural-language response for the user.

import { Plan } from './planner'
import { TaskResult } from './executor'

// ── Types ─────────────────────────────────────────────────────────────────────

export type WorkflowStatus = 'success' | 'partial' | 'failed' | 'no_tools' | 'needs_input' | 'needs_approval'

export interface WorkflowResult {
  status: WorkflowStatus
  intent: string
  completed: number
  total: number
  key_outputs: Record<string, unknown>   // page_url, message_id, ts, etc.
  by_service: Record<string, ServiceSummary>
  failed_tasks: FailedTask[]
}

interface ServiceSummary {
  success_count: number
  failure_count: number
  actions: ActionRecord[]
}

interface ActionRecord {
  tool: string
  success: boolean
  output: unknown
  error: string | null
}

interface FailedTask {
  tool: string
  error: string
}

// ── Result merger ─────────────────────────────────────────────────────────────

export function mergeResults(plan: Plan, results: TaskResult[]): WorkflowResult {
  const done    = results.filter(r => r.status === 'done')
  const failed  = results.filter(r => r.status === 'failed')

  let status: WorkflowStatus
  if (plan.missing_inputs.length > 0)      status = 'needs_input'
  else if (plan.requires_approval)          status = 'needs_approval'
  else if (plan.tasks.length === 0)         status = 'no_tools'
  else if (done.length === plan.tasks.length) status = 'success'
  else if (done.length > 0)                status = 'partial'
  else                                      status = 'failed'

  // Extract high-value outputs (URLs, IDs) for easy display
  const key_outputs: Record<string, unknown> = {}
  for (const r of done) {
    const res = r.result as Record<string, unknown> | null
    if (!res) continue
    const label = r.tool.replace(/\./g, '_')
    if (res.url)         key_outputs[`${label}_url`]        = res.url
    if (res.page_id)     key_outputs[`${label}_page_id`]    = res.page_id
    if (res.message_id)  key_outputs[`${label}_message_id`] = res.message_id
    if (res.ts)          key_outputs[`${label}_ts`]         = res.ts
    if (res.channel_id)  key_outputs[`${label}_channel_id`] = res.channel_id
    if (res.draft_id)    key_outputs[`${label}_draft_id`]   = res.draft_id
  }

  // Group by service
  const by_service: Record<string, ServiceSummary> = {}
  for (const r of results) {
    const svc = r.tool.split('.')[0]
    if (!by_service[svc]) by_service[svc] = { success_count: 0, failure_count: 0, actions: [] }
    const entry = by_service[svc]
    if (r.status === 'done') entry.success_count++
    else                      entry.failure_count++
    entry.actions.push({ tool: r.tool, success: r.status === 'done', output: r.result, error: r.error })
  }

  return {
    status,
    intent: plan.intent,
    completed: done.length,
    total: plan.tasks.length,
    key_outputs,
    by_service,
    failed_tasks: failed.map(r => ({ tool: r.tool, error: r.error ?? 'Unknown error' })),
  }
}

// ── Context builder for the final Groq call ───────────────────────────────────

// Builds a compact text block the responder LLM reads to write the final reply.
export function buildResponseContext(plan: Plan, results: TaskResult[]): string {
  if (results.length === 0) return ''

  const lines: string[] = [`User goal: ${plan.intent}`, '']

  for (const r of results) {
    lines.push(`[${r.status.toUpperCase()}] ${r.tool}`)

    if (r.status === 'done' && r.result) {
      const res = r.result as Record<string, unknown>

      // Extract the most relevant fields instead of dumping the full object
      const highlights: string[] = []
      if (res.url)        highlights.push(`url: ${res.url}`)
      if (res.page_id)    highlights.push(`page_id: ${res.page_id}`)
      if (res.message_id) highlights.push(`message_id: ${res.message_id}`)
      if (res.ts)         highlights.push(`ts: ${res.ts}`)
      if (res.channel_id) highlights.push(`channel_id: ${res.channel_id}`)
      if (res.draft_id)   highlights.push(`draft_id: ${res.draft_id}`)
      if (res.recipient)  highlights.push(`to: ${res.recipient}`)
      if (res.subject)    highlights.push(`subject: ${res.subject}`)

      if (highlights.length > 0) {
        lines.push(`  → ${highlights.join(' | ')}`)
      } else {
        // For list results, include first few items
        const summary = compactSummary(res)
        if (summary) lines.push(`  → ${summary}`)
      }
    }

    if (r.error) lines.push(`  ✗ ${r.error}`)
  }

  return lines.join('\n')
}

function compactSummary(res: Record<string, unknown>): string {
  if (Array.isArray(res.messages) && res.messages.length > 0) {
    const count = res.messages.length
    const first = (res.messages[0] as Record<string, unknown>)
    const preview = first.subject ?? first.text ?? first.body_preview ?? ''
    return `${count} message(s), first: "${String(preview).slice(0, 80)}"`
  }
  if (Array.isArray(res.pages) && res.pages.length > 0) {
    const titles = (res.pages as Record<string, unknown>[]).slice(0, 3).map(p => p.title).join(', ')
    return `${res.pages.length} page(s): ${titles}`
  }
  if (Array.isArray(res.channels) && res.channels.length > 0) {
    const names = (res.channels as Record<string, unknown>[]).slice(0, 5).map(p => `#${p.name}`).join(', ')
    return `${res.channels.length} channel(s): ${names}`
  }
  if (Array.isArray(res.users) && res.users.length > 0) {
    return `${res.users.length} user(s)`
  }
  if (Array.isArray(res.databases) && res.databases.length > 0) {
    const titles = (res.databases as Record<string, unknown>[]).slice(0, 3).map(p => p.title).join(', ')
    return `${res.databases.length} database(s): ${titles}`
  }
  if (typeof res.content === 'string' && res.content) {
    return `content: "${res.content.slice(0, 100)}"`
  }
  return ''
}

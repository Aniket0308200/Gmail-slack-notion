// Layer 3 (Execution): topological DAG executor.
// Runs tasks in phases — all tasks with no unresolved dependencies run in parallel.
// Each completed task injects its output into the shared context for downstream tasks.

import { Plan, PlannedTask } from './planner'
import { getToolById } from './tool-registry'
import { ToolCallRecord } from './memory'
import {
  gmailSendEmail, gmailCreateDraft, gmailListMessages, gmailSearchMessages,
  gmailReadMessage, gmailTrashMessage, gmailDeleteMessage,
  gmailReplyEmail, gmailForwardEmail, gmailArchiveMessage,
  gmailStarMessage, gmailUnstarMessage, gmailMarkAsRead, gmailMarkAsUnread,
  gmailFindContact, gmailScheduleEmail, gmailBatchTrash, gmailBatchMarkRead,
} from './gmail'
import {
  slackSendMessage, slackListChannels, slackListUsers, slackGetMessages,
  slackSearchMessages, slackCreateChannel, slackDeleteMessage, slackUpdateMessage,
  slackAddReaction, slackCreateDM,
  slackReplyToThread, slackGetThreadReplies, slackForwardMessage, slackCopyAndResend,
  slackPinMessage, slackUnpinMessage, slackRenameChannel, slackAddUserToChannel, slackKickUserFromChannel,
  slackArchiveChannel, slackGetUnreadMessages, slackScheduleMessage,
  slackCreateReminder, slackGetPinnedMessages, slackGetLastMessages,
} from './slack'
import {
  notionCreatePage, notionSearchPages, notionGetPageContent, notionUpdatePageTitle,
  notionUpdatePageContent, notionArchivePage, notionListDatabases,
  notionGetDatabaseItems, notionDuplicatePage,
} from './notion'

// ── Types ─────────────────────────────────────────────────────────────────────

export interface TaskResult {
  task_id: string
  tool: string
  status: 'done' | 'failed' | 'skipped'
  result: unknown
  error: string | null
  inputs_used: Record<string, unknown>
  executed_at: string
  duration_ms: number
}

// Shared result map: task_id → raw output
type Context = Record<string, unknown>

// ── Input resolution ──────────────────────────────────────────────────────────

// Field-name mappings: when a downstream task needs `targetInput`, try these
// keys on the upstream result before falling back to stringification.
const FIELD_MAP: Record<string, string[]> = {
  content:     ['content', 'body', 'text', 'formatted_output'],
  body:        ['body', 'content', 'text', 'formatted_output'],
  text:        ['text', 'content', 'body', 'formatted_output'],
  page_id:     ['page_id', 'id'],
  message_id:  ['message_id', 'id'],
  database_id: ['database_id', 'id'],
  channel:     ['channel_id', 'id', 'name'],
  channel_id:  ['channel_id', 'id'],
  user_id:     ['user_id', 'id'],
  ts:          ['ts', 'timestamp'],
}

function extractField(result: unknown, targetInput: string): unknown {
  if (result === null || result === undefined) return null
  if (typeof result !== 'object') return String(result)

  const r = result as Record<string, unknown>

  // Direct match
  if (r[targetInput] !== undefined) return r[targetInput]

  // Mapped alternatives
  for (const key of FIELD_MAP[targetInput] ?? []) {
    if (r[key] !== undefined) return r[key]
  }

  // Array results: render as a readable text block
  if (Array.isArray(r.messages)) {
    return (r.messages as Record<string, unknown>[])
      .map(m =>
        [
          m.from_email || m.user ? `From: ${m.from_email || m.user}` : null,
          m.subject ? `Subject: ${m.subject}` : null,
          m.body_full || m.body || m.text || m.preview || null,
        ]
          .filter(Boolean)
          .join('\n')
      )
      .join('\n\n---\n\n')
  }

  if (Array.isArray(r.pages)) {
    return (r.pages as Record<string, unknown>[])
      .map(p => `${p.title} (id: ${p.id ?? p.page_id})`)
      .join('\n')
  }

  if (Array.isArray(r.channels)) {
    return (r.channels as Record<string, unknown>[])
      .map(c => `#${c.name} (id: ${c.id})`)
      .join('\n')
  }

  if (Array.isArray(r.users)) {
    return (r.users as Record<string, unknown>[])
      .map(u => `${u.name} (id: ${u.id})`)
      .join('\n')
  }

  // If the upstream produced a first-item shortcut for page_id
  if (targetInput === 'page_id' && Array.isArray(r.pages) && r.pages.length > 0) {
    const p = (r.pages as Record<string, unknown>[])[0]
    return p.id ?? p.page_id
  }

  return JSON.stringify(result, null, 2)
}

function resolveInputs(task: PlannedTask, context: Context): Record<string, unknown> {
  const resolved: Record<string, unknown> = { ...task.inputs }

  for (const [inputName, sourceTaskId] of Object.entries(task.input_refs)) {
    const sourceResult = context[sourceTaskId]
    if (sourceResult !== undefined) {
      resolved[inputName] = extractField(sourceResult, inputName)
    }
  }

  return resolved
}

// ── Tool dispatcher ───────────────────────────────────────────────────────────

async function dispatch(groqFn: string, inp: Record<string, unknown>): Promise<unknown> {
  switch (groqFn) {
    // Gmail
    case 'gmail_send_email':      return gmailSendEmail(inp.to as string, inp.subject as string, inp.body as string, inp.cc as string | undefined)
    case 'gmail_create_draft':    return gmailCreateDraft(inp.to as string, inp.subject as string, inp.body as string)
    case 'gmail_list_messages':   return gmailListMessages(inp.folder as string, inp.max as number | undefined)
    case 'gmail_search_messages': return gmailSearchMessages(inp.query as string, inp.max as number | undefined)
    case 'gmail_read_message':    return gmailReadMessage(inp.message_id as string)
    case 'gmail_trash_message':   return gmailTrashMessage(inp.message_id as string)
    case 'gmail_delete_message':   return gmailDeleteMessage(inp.message_id as string)
    // Gmail — extended workflows
    case 'gmail_reply_email':      return gmailReplyEmail(inp.message_id as string, inp.body as string)
    case 'gmail_forward_email':    return gmailForwardEmail(inp.message_id as string, inp.to as string, inp.note as string | undefined)
    case 'gmail_archive_message':  return gmailArchiveMessage(inp.message_id as string)
    case 'gmail_star_message':     return gmailStarMessage(inp.message_id as string)
    case 'gmail_unstar_message':   return gmailUnstarMessage(inp.message_id as string)
    case 'gmail_mark_as_read':     return gmailMarkAsRead(inp.message_ids as string[])
    case 'gmail_mark_as_unread':   return gmailMarkAsUnread(inp.message_ids as string[])
    case 'gmail_find_contact':     return gmailFindContact(inp.name as string)
    case 'gmail_schedule_email':   return gmailScheduleEmail(inp.to as string, inp.subject as string, inp.body as string, inp.send_at as string)
    case 'gmail_batch_trash':      return gmailBatchTrash(inp.message_ids as string[])
    case 'gmail_batch_mark_read':  return gmailBatchMarkRead(inp.folder as string | undefined, inp.max as number | undefined)
    // Slack
    case 'slack_send_message':    return slackSendMessage(inp.channel as string, inp.text as string)
    case 'slack_list_channels':   return slackListChannels(inp.limit as number | undefined)
    case 'slack_list_users':      return slackListUsers(inp.limit as number | undefined)
    case 'slack_get_messages':    return slackGetMessages(inp.channel as string, inp.limit as number | undefined)
    case 'slack_search_messages': return slackSearchMessages(inp.query as string)
    case 'slack_create_channel':  return slackCreateChannel(inp.name as string, inp.is_private as boolean | undefined)
    case 'slack_delete_message':  return slackDeleteMessage(inp.channel as string, inp.ts as string)
    case 'slack_update_message':  return slackUpdateMessage(inp.channel as string, inp.ts as string, inp.text as string)
    case 'slack_add_reaction':    return slackAddReaction(inp.channel as string, inp.ts as string, inp.emoji as string)
    case 'slack_send_dm':             return slackCreateDM(inp.user_id as string, inp.text as string)
    // Slack — extended workflows
    case 'slack_reply_to_thread':     return slackReplyToThread(inp.channel as string, inp.thread_ts as string, inp.text as string)
    case 'slack_get_thread_replies':  return slackGetThreadReplies(inp.channel as string, inp.thread_ts as string)
    case 'slack_forward_message':     return slackForwardMessage(inp.from_channel as string, inp.message_ts as string, inp.to_channel as string)
    case 'slack_copy_resend':         return slackCopyAndResend(inp.channel as string, inp.message_ts as string, inp.to_channel as string)
    case 'slack_pin_message':         return slackPinMessage(inp.channel as string, inp.ts as string)
    case 'slack_unpin_message':       return slackUnpinMessage(inp.channel as string, inp.ts as string)
    case 'slack_rename_channel':      return slackRenameChannel(inp.channel_id as string, inp.new_name as string)
    case 'slack_add_user_to_channel': return slackAddUserToChannel(inp.channel_id as string, inp.user_id as string)
    case 'slack_remove_user_from_channel': return slackKickUserFromChannel(inp.channel_id as string, inp.user_id as string)
    case 'slack_archive_channel':     return slackArchiveChannel(inp.channel_id as string)
    case 'slack_get_unread_messages': return slackGetUnreadMessages(inp.limit as number | undefined)
    case 'slack_schedule_message':    return slackScheduleMessage(inp.channel as string, inp.text as string, inp.post_at as string)
    case 'slack_create_reminder':     return slackCreateReminder(inp.text as string, inp.time as string)
    case 'slack_get_pinned_messages': return slackGetPinnedMessages(inp.channel as string)
    case 'slack_get_last_messages':   return slackGetLastMessages(inp.channel as string, inp.count as number | undefined)
    // Notion
    case 'notion_create_page':        return notionCreatePage(inp.title as string, inp.content as string, inp.parent_page_id as string | undefined, inp.project_id as string | undefined)
    case 'notion_search_pages':       return notionSearchPages(inp.query as string)
    case 'notion_get_page_content':   return notionGetPageContent(inp.page_id as string)
    case 'notion_update_page_title':  return notionUpdatePageTitle(inp.page_id as string, inp.new_title as string)
    case 'notion_update_page_content':return notionUpdatePageContent(inp.page_id as string, inp.content as string)
    case 'notion_archive_page':       return notionArchivePage(inp.page_id as string)
    case 'notion_list_databases':     return notionListDatabases()
    case 'notion_get_database_items': return notionGetDatabaseItems(inp.database_id as string)
    case 'notion_duplicate_page':     return notionDuplicatePage(inp.page_id as string)
    default: throw new Error(`Unknown tool: ${groqFn}`)
  }
}

// ── Single-task runner ────────────────────────────────────────────────────────

async function runTask(task: PlannedTask, context: Context): Promise<TaskResult> {
  const spec = getToolById(task.tool)
  if (!spec) {
    return {
      task_id: task.task_id, tool: task.tool, status: 'failed', result: null,
      error: `Unknown tool "${task.tool}"`, inputs_used: {}, executed_at: new Date().toISOString(), duration_ms: 0,
    }
  }

  const inputs = resolveInputs(task, context)
  const t0 = Date.now()

  try {
    const result = await dispatch(spec.groq_fn, inputs)
    return {
      task_id: task.task_id, tool: task.tool, status: 'done', result,
      error: null, inputs_used: inputs,
      executed_at: new Date().toISOString(), duration_ms: Date.now() - t0,
    }
  } catch (err) {
    return {
      task_id: task.task_id, tool: task.tool, status: 'failed', result: null,
      error: err instanceof Error ? err.message : String(err),
      inputs_used: inputs, executed_at: new Date().toISOString(), duration_ms: Date.now() - t0,
    }
  }
}

// ── Topological executor ──────────────────────────────────────────────────────

export interface ExecutionOutput {
  results: TaskResult[]
  toolCallRecords: ToolCallRecord[]
}

export async function executePlan(plan: Plan): Promise<ExecutionOutput> {
  const allResults: TaskResult[] = []
  const toolCallRecords: ToolCallRecord[] = []
  const context: Context = {}

  const completed = new Set<string>()
  const failed    = new Set<string>()

  // Work queue: mutable copy
  const remaining = new Map(plan.tasks.map(t => [t.task_id, t]))

  while (remaining.size > 0) {
    // ── Collect tasks whose dependencies are fully satisfied ──
    const ready: PlannedTask[] = []

    for (const [id, task] of remaining) {
      const depFailed = task.depends_on.some(d => failed.has(d))
      const depsDone  = task.depends_on.every(d => completed.has(d))

      if (depFailed) {
        // Dependency failed: skip immediately
        remaining.delete(id)
        failed.add(id)
        allResults.push({
          task_id: id, tool: task.tool, status: 'skipped', result: null,
          error: 'Upstream dependency failed', inputs_used: {},
          executed_at: new Date().toISOString(), duration_ms: 0,
        })
      } else if (depsDone) {
        ready.push(task)
      }
    }

    // Guard against infinite loops (e.g. circular deps or all tasks stuck)
    if (ready.length === 0) break

    // Remove from queue before running (prevent double-execution)
    for (const t of ready) remaining.delete(t.task_id)

    // ── Execution rules: run the ready batch in parallel ──
    const batchResults = await Promise.all(ready.map(t => runTask(t, context)))

    // ── Persist results and update context ──
    for (const r of batchResults) {
      allResults.push(r)
      context[r.task_id] = r.result

      if (r.status === 'done') completed.add(r.task_id)
      else                      failed.add(r.task_id)

      toolCallRecords.push({
        tool:        r.tool.split('.')[0],
        function:    r.tool,
        args:        r.inputs_used,
        result:      r.result,
        error:       r.error,
        executed_at: r.executed_at,
      })
    }
  }

  return { results: allResults, toolCallRecords }
}

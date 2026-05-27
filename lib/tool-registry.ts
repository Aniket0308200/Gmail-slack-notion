// Layer 1 (Policy) + Layer 2 (Routing): tool registry with full capability metadata.
// Every tool lives here exactly once. Executor, planner, and router all read from this.

export type ServiceName = 'gmail' | 'slack' | 'notion'

export interface ToolSpec {
  id: string               // "gmail.send_email"
  service: ServiceName
  groq_fn: string          // executor switch-case key
  description: string
  inputs: string[]         // required
  optional_inputs: string[]
  produces: string[]       // output keys downstream tasks can consume
  resource: string         // resource type for parallel-safety check
  can_write: boolean
  is_destructive: boolean
  requires_approval: boolean
}

export const TOOL_REGISTRY: Record<string, ToolSpec> = {
  // ── Gmail ──────────────────────────────────────────────────────────────────
  'gmail.send_email': {
    id: 'gmail.send_email', service: 'gmail', groq_fn: 'gmail_send_email',
    description: 'Send an email via Gmail',
    inputs: ['to', 'subject', 'body'], optional_inputs: ['cc'],
    produces: ['message_id', 'recipient'], resource: 'email',
    can_write: true, is_destructive: false, requires_approval: false,
  },
  'gmail.create_draft': {
    id: 'gmail.create_draft', service: 'gmail', groq_fn: 'gmail_create_draft',
    description: 'Save an email as a draft without sending',
    inputs: ['to', 'subject', 'body'], optional_inputs: [],
    produces: ['draft_id'], resource: 'email_draft',
    can_write: true, is_destructive: false, requires_approval: false,
  },
  'gmail.list_messages': {
    id: 'gmail.list_messages', service: 'gmail', groq_fn: 'gmail_list_messages',
    description: 'List emails from inbox, sent, drafts, unread, starred, or trash',
    inputs: ['folder'], optional_inputs: ['max'],
    produces: ['messages', 'formatted_output'], resource: 'email',
    can_write: false, is_destructive: false, requires_approval: false,
  },
  'gmail.search_messages': {
    id: 'gmail.search_messages', service: 'gmail', groq_fn: 'gmail_search_messages',
    description: 'Search Gmail using query syntax (from:, subject:, after:, etc.)',
    inputs: ['query'], optional_inputs: ['max'],
    produces: ['messages', 'formatted_output'], resource: 'email',
    can_write: false, is_destructive: false, requires_approval: false,
  },
  'gmail.read_message': {
    id: 'gmail.read_message', service: 'gmail', groq_fn: 'gmail_read_message',
    description: 'Read the full content of an email by its message ID',
    inputs: ['message_id'], optional_inputs: [],
    produces: ['message_content', 'formatted_output'], resource: 'email',
    can_write: false, is_destructive: false, requires_approval: false,
  },
  'gmail.trash_message': {
    id: 'gmail.trash_message', service: 'gmail', groq_fn: 'gmail_trash_message',
    description: 'Move an email to trash (recoverable for 30 days)',
    inputs: ['message_id'], optional_inputs: [],
    produces: [], resource: 'email',
    can_write: true, is_destructive: true, requires_approval: true,
  },
  'gmail.delete_message': {
    id: 'gmail.delete_message', service: 'gmail', groq_fn: 'gmail_delete_message',
    description: 'Permanently delete an email — cannot be recovered',
    inputs: ['message_id'], optional_inputs: [],
    produces: [], resource: 'email',
    can_write: true, is_destructive: true, requires_approval: true,
  },

  // ── Gmail — extended workflows ────────────────────────────────────────────────
  'gmail.reply_email': {
    id: 'gmail.reply_email', service: 'gmail', groq_fn: 'gmail_reply_email',
    description: 'Reply to an email by message ID',
    inputs: ['message_id', 'body'], optional_inputs: [],
    produces: ['message_id', 'thread_id'], resource: 'email',
    can_write: true, is_destructive: false, requires_approval: false,
  },
  'gmail.forward_email': {
    id: 'gmail.forward_email', service: 'gmail', groq_fn: 'gmail_forward_email',
    description: 'Forward an email to another recipient',
    inputs: ['message_id', 'to'], optional_inputs: ['note'],
    produces: ['message_id'], resource: 'email',
    can_write: true, is_destructive: false, requires_approval: false,
  },
  'gmail.archive_message': {
    id: 'gmail.archive_message', service: 'gmail', groq_fn: 'gmail_archive_message',
    description: 'Archive an email — removes from inbox but keeps in All Mail',
    inputs: ['message_id'], optional_inputs: [],
    produces: [], resource: 'email',
    can_write: true, is_destructive: false, requires_approval: false,
  },
  'gmail.star_message': {
    id: 'gmail.star_message', service: 'gmail', groq_fn: 'gmail_star_message',
    description: 'Star an email to mark it as important',
    inputs: ['message_id'], optional_inputs: [],
    produces: [], resource: 'email',
    can_write: true, is_destructive: false, requires_approval: false,
  },
  'gmail.unstar_message': {
    id: 'gmail.unstar_message', service: 'gmail', groq_fn: 'gmail_unstar_message',
    description: 'Remove the star from an email',
    inputs: ['message_id'], optional_inputs: [],
    produces: [], resource: 'email',
    can_write: true, is_destructive: false, requires_approval: false,
  },
  'gmail.mark_as_read': {
    id: 'gmail.mark_as_read', service: 'gmail', groq_fn: 'gmail_mark_as_read',
    description: 'Mark one or more emails as read',
    inputs: ['message_ids'], optional_inputs: [],
    produces: [], resource: 'email',
    can_write: true, is_destructive: false, requires_approval: false,
  },
  'gmail.mark_as_unread': {
    id: 'gmail.mark_as_unread', service: 'gmail', groq_fn: 'gmail_mark_as_unread',
    description: 'Mark one or more emails as unread',
    inputs: ['message_ids'], optional_inputs: [],
    produces: [], resource: 'email',
    can_write: true, is_destructive: false, requires_approval: false,
  },
  'gmail.find_contact': {
    id: 'gmail.find_contact', service: 'gmail', groq_fn: 'gmail_find_contact',
    description: 'Find a contact\'s email address by searching Gmail history',
    inputs: ['name'], optional_inputs: [],
    produces: ['email', 'formatted_output'], resource: 'email',
    can_write: false, is_destructive: false, requires_approval: false,
  },
  'gmail.schedule_email': {
    id: 'gmail.schedule_email', service: 'gmail', groq_fn: 'gmail_schedule_email',
    description: 'Schedule an email to be sent at a specific time (saved as draft)',
    inputs: ['to', 'subject', 'body', 'send_at'], optional_inputs: [],
    produces: ['draft_id', 'scheduled_at'], resource: 'email_draft',
    can_write: true, is_destructive: false, requires_approval: false,
  },
  'gmail.batch_mark_read': {
    id: 'gmail.batch_mark_read', service: 'gmail', groq_fn: 'gmail_batch_mark_read',
    description: 'Mark all emails in a folder as read',
    inputs: [], optional_inputs: ['folder', 'max'],
    produces: [], resource: 'email',
    can_write: true, is_destructive: false, requires_approval: false,
  },
  'gmail.batch_trash': {
    id: 'gmail.batch_trash', service: 'gmail', groq_fn: 'gmail_batch_trash',
    description: 'Move multiple emails to trash at once',
    inputs: ['message_ids'], optional_inputs: [],
    produces: [], resource: 'email',
    can_write: true, is_destructive: true, requires_approval: true,
  },

  // ── Slack ──────────────────────────────────────────────────────────────────
  'slack.send_message': {
    id: 'slack.send_message', service: 'slack', groq_fn: 'slack_send_message',
    description: 'Send a message to a Slack channel',
    inputs: ['channel', 'text'], optional_inputs: [],
    produces: ['ts', 'message_id'], resource: 'slack_message',
    can_write: true, is_destructive: false, requires_approval: false,
  },
  'slack.list_channels': {
    id: 'slack.list_channels', service: 'slack', groq_fn: 'slack_list_channels',
    description: 'List Slack channels in the workspace',
    inputs: [], optional_inputs: ['limit'],
    produces: ['channels', 'formatted_output'], resource: 'slack_channel',
    can_write: false, is_destructive: false, requires_approval: false,
  },
  'slack.list_users': {
    id: 'slack.list_users', service: 'slack', groq_fn: 'slack_list_users',
    description: 'List members in the Slack workspace',
    inputs: [], optional_inputs: ['limit'],
    produces: ['users', 'formatted_output'], resource: 'slack_user',
    can_write: false, is_destructive: false, requires_approval: false,
  },
  'slack.get_messages': {
    id: 'slack.get_messages', service: 'slack', groq_fn: 'slack_get_messages',
    description: 'Get recent messages from a Slack channel',
    inputs: ['channel'], optional_inputs: ['limit'],
    produces: ['messages', 'formatted_output'], resource: 'slack_message',
    can_write: false, is_destructive: false, requires_approval: false,
  },
  'slack.search_messages': {
    id: 'slack.search_messages', service: 'slack', groq_fn: 'slack_search_messages',
    description: 'Search messages across the entire Slack workspace',
    inputs: ['query'], optional_inputs: [],
    produces: ['messages', 'formatted_output'], resource: 'slack_message',
    can_write: false, is_destructive: false, requires_approval: false,
  },
  'slack.create_channel': {
    id: 'slack.create_channel', service: 'slack', groq_fn: 'slack_create_channel',
    description: 'Create a new Slack channel',
    inputs: ['name'], optional_inputs: ['is_private'],
    produces: ['channel_id', 'channel_name'], resource: 'slack_channel',
    can_write: true, is_destructive: false, requires_approval: false,
  },
  'slack.delete_message': {
    id: 'slack.delete_message', service: 'slack', groq_fn: 'slack_delete_message',
    description: 'Permanently delete a Slack message',
    inputs: ['channel', 'ts'], optional_inputs: [],
    produces: [], resource: 'slack_message',
    can_write: true, is_destructive: true, requires_approval: true,
  },
  'slack.update_message': {
    id: 'slack.update_message', service: 'slack', groq_fn: 'slack_update_message',
    description: 'Edit an existing Slack message',
    inputs: ['channel', 'ts', 'text'], optional_inputs: [],
    produces: [], resource: 'slack_message',
    can_write: true, is_destructive: false, requires_approval: false,
  },
  'slack.add_reaction': {
    id: 'slack.add_reaction', service: 'slack', groq_fn: 'slack_add_reaction',
    description: 'Add an emoji reaction to a Slack message',
    inputs: ['channel', 'ts', 'emoji'], optional_inputs: [],
    produces: [], resource: 'slack_message',
    can_write: true, is_destructive: false, requires_approval: false,
  },
  'slack.send_dm': {
    id: 'slack.send_dm', service: 'slack', groq_fn: 'slack_send_dm',
    description: 'Send a direct message to a Slack user by user ID',
    inputs: ['user_id', 'text'], optional_inputs: [],
    produces: ['ts'], resource: 'slack_message',
    can_write: true, is_destructive: false, requires_approval: false,
  },

  // ── Slack — extended workflows ────────────────────────────────────────────────
  'slack.reply_to_thread': {
    id: 'slack.reply_to_thread', service: 'slack', groq_fn: 'slack_reply_to_thread',
    description: 'Reply to a message thread in Slack',
    inputs: ['channel', 'thread_ts', 'text'], optional_inputs: [],
    produces: ['message_ts', 'ts'], resource: 'slack_message',
    can_write: true, is_destructive: false, requires_approval: false,
  },
  'slack.get_thread_replies': {
    id: 'slack.get_thread_replies', service: 'slack', groq_fn: 'slack_get_thread_replies',
    description: 'Read all replies in a Slack message thread',
    inputs: ['channel', 'thread_ts'], optional_inputs: [],
    produces: ['replies', 'formatted_output'], resource: 'slack_message',
    can_write: false, is_destructive: false, requires_approval: false,
  },
  'slack.forward_message': {
    id: 'slack.forward_message', service: 'slack', groq_fn: 'slack_forward_message',
    description: 'Forward a message from one Slack channel to another',
    inputs: ['from_channel', 'message_ts', 'to_channel'], optional_inputs: [],
    produces: ['message_ts'], resource: 'slack_message',
    can_write: true, is_destructive: false, requires_approval: false,
  },
  'slack.copy_resend': {
    id: 'slack.copy_resend', service: 'slack', groq_fn: 'slack_copy_resend',
    description: 'Copy an existing Slack message and resend it to another channel',
    inputs: ['channel', 'message_ts', 'to_channel'], optional_inputs: [],
    produces: ['message_ts'], resource: 'slack_message',
    can_write: true, is_destructive: false, requires_approval: false,
  },
  'slack.pin_message': {
    id: 'slack.pin_message', service: 'slack', groq_fn: 'slack_pin_message',
    description: 'Pin a message in a Slack channel',
    inputs: ['channel', 'ts'], optional_inputs: [],
    produces: [], resource: 'slack_message',
    can_write: true, is_destructive: false, requires_approval: false,
  },
  'slack.unpin_message': {
    id: 'slack.unpin_message', service: 'slack', groq_fn: 'slack_unpin_message',
    description: 'Unpin a message from a Slack channel',
    inputs: ['channel', 'ts'], optional_inputs: [],
    produces: [], resource: 'slack_message',
    can_write: true, is_destructive: false, requires_approval: false,
  },
  'slack.rename_channel': {
    id: 'slack.rename_channel', service: 'slack', groq_fn: 'slack_rename_channel',
    description: 'Rename a Slack channel',
    inputs: ['channel_id', 'new_name'], optional_inputs: [],
    produces: [], resource: 'slack_channel',
    can_write: true, is_destructive: false, requires_approval: false,
  },
  'slack.add_user_to_channel': {
    id: 'slack.add_user_to_channel', service: 'slack', groq_fn: 'slack_add_user_to_channel',
    description: 'Add a user to a Slack channel',
    inputs: ['channel_id', 'user_id'], optional_inputs: [],
    produces: [], resource: 'slack_channel',
    can_write: true, is_destructive: false, requires_approval: false,
  },
  'slack.remove_user_from_channel': {
    id: 'slack.remove_user_from_channel', service: 'slack', groq_fn: 'slack_remove_user_from_channel',
    description: 'Remove a user from a Slack channel',
    inputs: ['channel_id', 'user_id'], optional_inputs: [],
    produces: [], resource: 'slack_channel',
    can_write: true, is_destructive: true, requires_approval: true,
  },
  'slack.get_unread_messages': {
    id: 'slack.get_unread_messages', service: 'slack', groq_fn: 'slack_get_unread_messages',
    description: 'Fetch all unread messages across joined Slack channels',
    inputs: [], optional_inputs: ['limit'],
    produces: ['messages', 'formatted_output'], resource: 'slack_message',
    can_write: false, is_destructive: false, requires_approval: false,
  },
  'slack.schedule_message': {
    id: 'slack.schedule_message', service: 'slack', groq_fn: 'slack_schedule_message',
    description: 'Schedule a Slack message to be sent at a specific time',
    inputs: ['channel', 'text', 'post_at'], optional_inputs: [],
    produces: ['scheduled_message_id'], resource: 'slack_message',
    can_write: true, is_destructive: false, requires_approval: false,
  },
  'slack.create_reminder': {
    id: 'slack.create_reminder', service: 'slack', groq_fn: 'slack_create_reminder',
    description: 'Create a Slack reminder',
    inputs: ['text', 'time'], optional_inputs: [],
    produces: ['reminder_id'], resource: 'slack_message',
    can_write: true, is_destructive: false, requires_approval: false,
  },
  'slack.get_pinned_messages': {
    id: 'slack.get_pinned_messages', service: 'slack', groq_fn: 'slack_get_pinned_messages',
    description: 'List all pinned messages in a Slack channel',
    inputs: ['channel'], optional_inputs: [],
    produces: ['pins', 'formatted_output'], resource: 'slack_message',
    can_write: false, is_destructive: false, requires_approval: false,
  },
  'slack.archive_channel': {
    id: 'slack.archive_channel', service: 'slack', groq_fn: 'slack_archive_channel',
    description: 'Archive a Slack channel',
    inputs: ['channel_id'], optional_inputs: [],
    produces: [], resource: 'slack_channel',
    can_write: true, is_destructive: true, requires_approval: true,
  },

  // ── Notion ─────────────────────────────────────────────────────────────────
  'notion.create_page': {
    id: 'notion.create_page', service: 'notion', groq_fn: 'notion_create_page',
    description: 'Create a new Notion page with title and markdown content',
    inputs: ['title', 'content'], optional_inputs: ['parent_page_id', 'project_id'],
    produces: ['page_id', 'url'], resource: 'notion_page',
    can_write: true, is_destructive: false, requires_approval: false,
  },
  'notion.search_pages': {
    id: 'notion.search_pages', service: 'notion', groq_fn: 'notion_search_pages',
    description: 'Search Notion pages by title or keyword',
    inputs: ['query'], optional_inputs: [],
    produces: ['pages', 'page_id', 'formatted_output'], resource: 'notion_page',
    can_write: false, is_destructive: false, requires_approval: false,
  },
  'notion.get_page_content': {
    id: 'notion.get_page_content', service: 'notion', groq_fn: 'notion_get_page_content',
    description: 'Read the full content of a Notion page by its ID',
    inputs: ['page_id'], optional_inputs: [],
    produces: ['content', 'formatted_output'], resource: 'notion_page',
    can_write: false, is_destructive: false, requires_approval: false,
  },
  'notion.update_page_title': {
    id: 'notion.update_page_title', service: 'notion', groq_fn: 'notion_update_page_title',
    description: 'Rename a Notion page',
    inputs: ['page_id', 'new_title'], optional_inputs: [],
    produces: [], resource: 'notion_page',
    can_write: true, is_destructive: false, requires_approval: false,
  },
  'notion.update_page_content': {
    id: 'notion.update_page_content', service: 'notion', groq_fn: 'notion_update_page_content',
    description: 'Replace all content in a Notion page with new markdown',
    inputs: ['page_id', 'content'], optional_inputs: [],
    produces: [], resource: 'notion_page',
    can_write: true, is_destructive: false, requires_approval: false,
  },
  'notion.archive_page': {
    id: 'notion.archive_page', service: 'notion', groq_fn: 'notion_archive_page',
    description: 'Archive (trash) a Notion page',
    inputs: ['page_id'], optional_inputs: [],
    produces: [], resource: 'notion_page',
    can_write: true, is_destructive: true, requires_approval: true,
  },
  'notion.list_databases': {
    id: 'notion.list_databases', service: 'notion', groq_fn: 'notion_list_databases',
    description: 'List all accessible Notion databases',
    inputs: [], optional_inputs: [],
    produces: ['databases', 'formatted_output'], resource: 'notion_database',
    can_write: false, is_destructive: false, requires_approval: false,
  },
  'notion.get_database_items': {
    id: 'notion.get_database_items', service: 'notion', groq_fn: 'notion_get_database_items',
    description: 'Get all items/rows in a Notion database',
    inputs: ['database_id'], optional_inputs: [],
    produces: ['items', 'formatted_output'], resource: 'notion_database',
    can_write: false, is_destructive: false, requires_approval: false,
  },
  'notion.duplicate_page': {
    id: 'notion.duplicate_page', service: 'notion', groq_fn: 'notion_duplicate_page',
    description: 'Create a copy of an existing Notion page',
    inputs: ['page_id'], optional_inputs: [],
    produces: ['page_id', 'url'], resource: 'notion_page',
    can_write: true, is_destructive: false, requires_approval: false,
  },
}

// ── Helpers ───────────────────────────────────────────────────────────────────

export function getAvailableTools(connectedServices: string[]): ToolSpec[] {
  return Object.values(TOOL_REGISTRY).filter(t => connectedServices.includes(t.service))
}

export function getToolById(id: string): ToolSpec | undefined {
  return TOOL_REGISTRY[id]
}

export function getToolByGroqFn(groqFn: string): ToolSpec | undefined {
  return Object.values(TOOL_REGISTRY).find(t => t.groq_fn === groqFn)
}

// Two write tasks targeting the same resource type must run sequentially.
export function canRunParallel(a: ToolSpec, b: ToolSpec): boolean {
  if (a.can_write && b.can_write && a.resource === b.resource) return false
  return true
}

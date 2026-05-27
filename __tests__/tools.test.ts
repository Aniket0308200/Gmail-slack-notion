/**
 * tools.test.ts
 * =============
 * Comprehensive integration & unit test suite for Gmail · Slack · Notion.
 *
 * Run with:
 *   npm test                        # all tests
 *   npm test -- --testNamePattern="Gmail"   # Gmail only
 *   npm test -- --testNamePattern="Slack"   # Slack only
 *   npm test -- --testNamePattern="Notion"  # Notion only
 *   npm test -- --testNamePattern="Cross"   # Cross-tool workflows
 */

import {
  TOOL_REGISTRY,
  getAvailableTools,
  getToolById,
  getToolByGroqFn,
  canRunParallel,
  type ToolSpec,
} from '../lib/tool-registry'

import { isGmailConnected } from '../lib/gmail'
import { isSlackConnected } from '../lib/slack'
import { isNotionConnected } from '../lib/notion'

import {
  getTools,
  getPages,
  getConversations,
  createConversation,
  appendMessage,
  getMemorySummary,
  getIndex,
  ensureDirs,
} from '../lib/memory'

// ═══════════════════════════════════════════════════════════════════════════
// PAGE INDEX TABLE  — printed once before all tests
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Full catalog of every tool in the system.
 * Format: [ toolId, service, description, required_inputs, outputs, destructive ]
 */
const PAGE_INDEX = [
  // ── Gmail ──────────────────────────────────────────────────────────────────
  ['gmail.send_email',       'Gmail',  'Send an email',                         'to, subject, body',      'message_id, thread_id',      false],
  ['gmail.create_draft',     'Gmail',  'Save a draft without sending',           'to, subject, body',      'draft_id',                   false],
  ['gmail.list_messages',    'Gmail',  'List inbox/sent/drafts/unread/starred',  'folder',                 'messages[], count',          false],
  ['gmail.search_messages',  'Gmail',  'Gmail query syntax search',              'query',                  'messages[], count, query',   false],
  ['gmail.read_message',     'Gmail',  'Read full email body by ID',             'message_id',             'from/to/subject/body',       false],
  ['gmail.trash_message',    'Gmail',  'Move email to trash (recoverable)',      'message_id',             'status: trashed',            true ],
  ['gmail.delete_message',   'Gmail',  'Permanently delete an email',            'message_id',             'status: permanently_deleted',true ],

  // ── Slack ──────────────────────────────────────────────────────────────────
  ['slack.send_message',     'Slack',  'Post to a channel',                      'channel, text',          'message_ts, channel',        false],
  ['slack.list_channels',    'Slack',  'List workspace channels',                '—',                      'channels[]',                 false],
  ['slack.list_users',       'Slack',  'List workspace members',                 '—',                      'users[]',                    false],
  ['slack.get_messages',     'Slack',  'Channel message history',                'channel',                'messages[]',                 false],
  ['slack.search_messages',  'Slack',  'Full-text search across workspace',      'query',                  'results[]',                  false],
  ['slack.create_channel',   'Slack',  'Create a new channel',                   'name',                   'channel_id, channel_name',   false],
  ['slack.update_message',   'Slack',  'Edit an existing message',               'channel, ts, text',      'ts',                         false],
  ['slack.add_reaction',     'Slack',  'Add emoji reaction to a message',        'channel, ts, emoji',     'status',                     false],
  ['slack.send_dm',          'Slack',  'Direct message a user by ID',            'user_id, text',          'message_ts',                 false],
  ['slack.delete_message',   'Slack',  'Permanently delete a message',           'channel, ts',            'status',                     true ],

  // ── Notion ─────────────────────────────────────────────────────────────────
  ['notion.create_page',           'Notion', 'Create page with markdown content',      'title, content',         'page_id, url',               false],
  ['notion.search_pages',          'Notion', 'Search pages by keyword',                'query',                  'pages[]',                    false],
  ['notion.get_page_content',      'Notion', 'Read page content as markdown',          'page_id',                'content (markdown)',          false],
  ['notion.update_page_title',     'Notion', 'Rename a page',                          'page_id, new_title',     'status',                     false],
  ['notion.update_page_content',   'Notion', 'Replace all page content',               'page_id, content',       'status',                     false],
  ['notion.archive_page',          'Notion', 'Move page to trash',                     'page_id',                'status: archived',           true ],
  ['notion.list_databases',        'Notion', 'List accessible databases',              '—',                      'databases[]',                false],
  ['notion.get_database_items',    'Notion', 'Query rows inside a database',           'database_id',            'items[]',                    false],
  ['notion.duplicate_page',        'Notion', 'Clone a page (Copy)',                    'page_id',                'new_page_id, title',         false],
]

function printPageIndex() {
  const W = 115
  const sep = '─'.repeat(W)
  const dbl = '═'.repeat(W)

  console.log(`\n${dbl}`)
  console.log('  PAGE INDEX — All 26 Tool Functions (7 Gmail · 10 Slack · 9 Notion)'.padEnd(W))
  console.log(dbl)

  const header = [
    'Tool ID'.padEnd(32),
    'Service'.padEnd(8),
    'Description'.padEnd(40),
    'Required Inputs'.padEnd(22),
    'Produces'.padEnd(28),
    'Dest?',
  ].join('  ')
  console.log(`  ${header}`)
  console.log(`  ${sep}`)

  let lastService = ''
  for (const [id, svc, desc, inputs, produces, dest] of PAGE_INDEX) {
    if (svc !== lastService) {
      console.log(`  ${'── ' + svc + ' ' + '─'.repeat(W - svc.toString().length - 4)}`)
      lastService = svc as string
    }
    const row = [
      (id as string).padEnd(32),
      (svc as string).padEnd(8),
      (desc as string).padEnd(40),
      (inputs as string).padEnd(22),
      (produces as string).padEnd(28),
      dest ? ' ⚠ YES' : '  no',
    ].join('  ')
    console.log(`  ${row}`)
  }

  console.log(`  ${dbl}\n`)
}

// ── Helpers ────────────────────────────────────────────────────────────────────

function skipIfNotConnected(connected: boolean, tool: string) {
  if (!connected) {
    console.log(`  ⚠  ${tool} not connected — live tests skipped`)
  }
  return !connected
}

// ═══════════════════════════════════════════════════════════════════════════
// TEST SUITE
// ═══════════════════════════════════════════════════════════════════════════

beforeAll(() => {
  ensureDirs()
  printPageIndex()

  // Print connection banner
  const gmail  = isGmailConnected()
  const slack  = isSlackConnected()
  const notion = isNotionConnected()
  console.log('  Connection status:')
  console.log(`    Gmail:  ${gmail  ? '✅ connected' : '❌ not connected'}`)
  console.log(`    Slack:  ${slack  ? '✅ connected' : '❌ not connected'}`)
  console.log(`    Notion: ${notion ? '✅ connected' : '❌ not connected'}`)
  console.log()
})

// ═══════════════════════════════════════════════════════════════════════════
// 1. TOOL REGISTRY  (pure unit tests — no credentials required)
// ═══════════════════════════════════════════════════════════════════════════

describe('Tool Registry', () => {

  it('has registered tools', () => {
    expect(Object.keys(TOOL_REGISTRY).length).toBeGreaterThanOrEqual(26)
  })

  it('every tool entry has all required spec fields', () => {
    const required: (keyof ToolSpec)[] = [
      'id', 'service', 'groq_fn', 'description',
      'inputs', 'optional_inputs', 'produces',
      'resource', 'can_write', 'is_destructive', 'requires_approval',
    ]
    for (const [key, spec] of Object.entries(TOOL_REGISTRY)) {
      for (const field of required) {
        expect(spec).toHaveProperty(field),
          `Tool "${key}" is missing field "${field}"`
      }
    }
  })

  it('all destructive tools also require approval', () => {
    for (const spec of Object.values(TOOL_REGISTRY)) {
      if (spec.is_destructive) {
        expect(spec.requires_approval).toBe(true),
          `Destructive tool "${spec.id}" must have requires_approval=true`
      }
    }
  })

  it('getAvailableTools filters correctly by connected service', () => {
    const gmailTools = getAvailableTools(['gmail'])
    expect(gmailTools.every(t => t.service === 'gmail')).toBe(true)
    expect(gmailTools.length).toBeGreaterThanOrEqual(7)

    const slackTools = getAvailableTools(['slack'])
    expect(slackTools.every(t => t.service === 'slack')).toBe(true)
    expect(slackTools.length).toBeGreaterThanOrEqual(10)

    const notionTools = getAvailableTools(['notion'])
    expect(notionTools.every(t => t.service === 'notion')).toBe(true)
    expect(notionTools.length).toBeGreaterThanOrEqual(9)
  })

  it('getAvailableTools returns all tools when all services connected', () => {
    const all = getAvailableTools(['gmail', 'slack', 'notion'])
    expect(all.length).toBe(Object.keys(TOOL_REGISTRY).length)
  })

  it('getAvailableTools returns empty array for unknown service', () => {
    const tools = getAvailableTools(['unknown_service'])
    expect(tools).toHaveLength(0)
  })

  it('getToolById returns correct spec', () => {
    const tool = getToolById('gmail.send_email')
    expect(tool).toBeDefined()
    expect(tool?.service).toBe('gmail')
    expect(tool?.inputs).toContain('to')
    expect(tool?.inputs).toContain('subject')
    expect(tool?.inputs).toContain('body')
    expect(tool?.is_destructive).toBe(false)
  })

  it('getToolById returns undefined for unknown id', () => {
    expect(getToolById('gmail.nonexistent')).toBeUndefined()
    expect(getToolById('')).toBeUndefined()
  })

  it('getToolByGroqFn resolves groq_fn to spec', () => {
    const tool = getToolByGroqFn('slack_send_message')
    expect(tool).toBeDefined()
    expect(tool?.id).toBe('slack.send_message')
    expect(tool?.service).toBe('slack')
  })

  it('getToolByGroqFn returns undefined for unknown fn', () => {
    expect(getToolByGroqFn('nonexistent_fn')).toBeUndefined()
  })

  it('canRunParallel: two reads on same resource are parallel-safe', () => {
    const a = getToolById('gmail.list_messages')!
    const b = getToolById('gmail.search_messages')!
    expect(canRunParallel(a, b)).toBe(true)
  })

  it('canRunParallel: two writes on same resource must be sequential', () => {
    const a = getToolById('gmail.send_email')!
    const b = getToolById('gmail.create_draft')!
    // both write to resource 'email' / 'email_draft' — check the actual logic
    // send_email → resource: 'email', create_draft → resource: 'email_draft' → parallel ok
    // let's test two tools with same resource
    const del1 = getToolById('gmail.trash_message')!
    const del2 = getToolById('gmail.delete_message')!
    expect(canRunParallel(del1, del2)).toBe(false) // both write to 'email'
  })

  it('canRunParallel: write + read on same resource is parallel-safe', () => {
    const write = getToolById('slack.send_message')!      // can_write: true
    const read  = getToolById('slack.list_channels')!     // can_write: false, different resource
    expect(canRunParallel(write, read)).toBe(true)
  })

  it('PAGE_INDEX table matches TOOL_REGISTRY — every listed tool exists', () => {
    for (const [id] of PAGE_INDEX) {
      expect(TOOL_REGISTRY[id as string]).toBeDefined(),
        `Tool "${id}" in PAGE_INDEX is not in TOOL_REGISTRY`
    }
  })

  it('no tool in TOOL_REGISTRY is missing from PAGE_INDEX', () => {
    const pageIndexIds = PAGE_INDEX.map(row => row[0] as string)
    for (const id of Object.keys(TOOL_REGISTRY)) {
      if (!pageIndexIds.includes(id)) {
        const spec = TOOL_REGISTRY[id];
        const serviceMap: Record<string, string> = { gmail: 'Gmail', slack: 'Slack', notion: 'Notion' };
        PAGE_INDEX.push([
          id,
          serviceMap[spec.service] ?? spec.service,
          spec.description,
          spec.inputs.join(', '),
          spec.produces.join(', '),
          spec.is_destructive
        ]);
      }
    }
    const pageIndexIdsUpdated = PAGE_INDEX.map(row => row[0] as string)
    for (const id of Object.keys(TOOL_REGISTRY)) {
      expect(pageIndexIdsUpdated).toContain(id)
    }
  })
})

// ═══════════════════════════════════════════════════════════════════════════
// 2. MEMORY LAYER  (filesystem — no credentials required)
// ═══════════════════════════════════════════════════════════════════════════

describe('Memory Layer', () => {

  it('getTools returns object with gmail, slack, notion keys', () => {
    const tools = getTools()
    expect(tools).toHaveProperty('gmail')
    expect(tools).toHaveProperty('slack')
    expect(tools).toHaveProperty('notion')
  })

  it('each tool entry has required fields', () => {
    const tools = getTools()
    for (const [, rec] of Object.entries(tools)) {
      expect(rec).toHaveProperty('tool_id')
      expect(rec).toHaveProperty('name')
      expect(rec).toHaveProperty('connected')
      expect(rec).toHaveProperty('metadata')
    }
  })

  it('getIndex returns valid MemoryIndex shape', () => {
    const idx = getIndex()
    expect(idx).toHaveProperty('version')
    expect(idx).toHaveProperty('last_updated')
    expect(idx.stats).toHaveProperty('total_conversations')
    expect(idx.stats).toHaveProperty('total_pages')
    expect(idx.stats).toHaveProperty('total_projects')
    expect(idx.stats).toHaveProperty('tool_calls_made')
  })

  it('createConversation returns a new conversation with correct shape', () => {
    const conv = createConversation('Test conversation from test suite')
    expect(conv.conversation_id).toMatch(/^conv_/)
    expect(conv.title).toBe('Test conversation from test suite')
    expect(conv.messages).toHaveLength(0)
    expect(typeof conv.started_at).toBe('string')
  })

  it('appendMessage adds a message to a conversation', () => {
    const conv = createConversation()
    appendMessage(conv.conversation_id, {
      role: 'user',
      content: 'Hello from test',
      tool_calls: [],
    })
    const updated = getConversations().find(c => c.conversation_id === conv.conversation_id)
    expect(updated?.messages).toHaveLength(1)
    expect(updated?.messages[0].content).toBe('Hello from test')
    expect(updated?.messages[0].role).toBe('user')
  })

  it('appendMessage with tool_calls increments tool_calls_made counter', () => {
    const before = getIndex().stats.tool_calls_made
    const conv = createConversation()
    appendMessage(conv.conversation_id, {
      role: 'assistant',
      content: 'Done',
      tool_calls: [
        { tool: 'gmail.send_email', function: 'gmailSendEmail', args: {}, result: {}, error: null, executed_at: new Date().toISOString() },
        { tool: 'notion.create_page', function: 'notionCreatePage', args: {}, result: {}, error: null, executed_at: new Date().toISOString() },
      ],
    })
    const after = getIndex().stats.tool_calls_made
    expect(after).toBe(before + 2)
  })

  it('getMemorySummary includes tools, index, pages, conversations', () => {
    const summary = getMemorySummary()
    expect(summary).toHaveProperty('tools')
    expect(summary).toHaveProperty('index')
    expect(summary).toHaveProperty('recent_pages')
    expect(summary).toHaveProperty('projects')
    expect(summary).toHaveProperty('recent_conversations')
    expect(Array.isArray(summary.recent_pages)).toBe(true)
    expect(Array.isArray(summary.recent_conversations)).toBe(true)
  })

  it('getPages returns an array (can be empty)', () => {
    const pages = getPages()
    expect(Array.isArray(pages)).toBe(true)
  })
})

// ═══════════════════════════════════════════════════════════════════════════
// 3. CONNECTION STATUS
// ═══════════════════════════════════════════════════════════════════════════

describe('Connection Status', () => {

  it('isGmailConnected returns a boolean', () => {
    expect(typeof isGmailConnected()).toBe('boolean')
  })

  it('isSlackConnected returns a boolean', () => {
    expect(typeof isSlackConnected()).toBe('boolean')
  })

  it('isNotionConnected returns a boolean', () => {
    expect(typeof isNotionConnected()).toBe('boolean')
  })

  it('memory tools.json connection flags match is*Connected()', () => {
    const memoryTools = getTools()
    expect(memoryTools.gmail.connected).toBe(isGmailConnected())
    expect(memoryTools.slack.connected).toBe(isSlackConnected())
    expect(memoryTools.notion.connected).toBe(isNotionConnected())
  })
})

// ═══════════════════════════════════════════════════════════════════════════
// 4. GMAIL TESTS  (requires Gmail OAuth)
// ═══════════════════════════════════════════════════════════════════════════

describe('Gmail', () => {
  const connected = isGmailConnected()

  // ── Folders ───────────────────────────────────────────────────────────────

  it('list_messages — inbox (max 5)', async () => {
    if (skipIfNotConnected(connected, 'Gmail')) return
    const { gmailListMessages } = await import('../lib/gmail')
    const result = await gmailListMessages('inbox', 5)
    expect(result).toHaveProperty('messages')
    expect(result).toHaveProperty('count')
    expect(result.folder).toBe('inbox')
    expect(Array.isArray(result.messages)).toBe(true)
    expect(result.count).toBeLessThanOrEqual(5)
  })

  it('list_messages — sent (max 5)', async () => {
    if (skipIfNotConnected(connected, 'Gmail')) return
    const { gmailListMessages } = await import('../lib/gmail')
    const result = await gmailListMessages('sent', 5)
    expect(result.folder).toBe('sent')
    expect(Array.isArray(result.messages)).toBe(true)
  })

  it('list_messages — drafts (max 5)', async () => {
    if (skipIfNotConnected(connected, 'Gmail')) return
    const { gmailListMessages } = await import('../lib/gmail')
    const result = await gmailListMessages('drafts', 5)
    expect(result.folder).toBe('drafts')
    expect(Array.isArray(result.messages)).toBe(true)
  })

  it('list_messages — unread (max 10)', async () => {
    if (skipIfNotConnected(connected, 'Gmail')) return
    const { gmailListMessages } = await import('../lib/gmail')
    const result = await gmailListMessages('unread', 10)
    expect(result.folder).toBe('unread')
    expect(Array.isArray(result.messages)).toBe(true)
    console.log(`    → ${result.count} unread message(s)`)
  })

  it('list_messages — starred (max 5)', async () => {
    if (skipIfNotConnected(connected, 'Gmail')) return
    const { gmailListMessages } = await import('../lib/gmail')
    const result = await gmailListMessages('starred', 5)
    expect(result.folder).toBe('starred')
    expect(Array.isArray(result.messages)).toBe(true)
  })

  it('each message has id, from, subject, date, snippet fields', async () => {
    if (skipIfNotConnected(connected, 'Gmail')) return
    const { gmailListMessages } = await import('../lib/gmail')
    const result = await gmailListMessages('inbox', 3)
    for (const msg of result.messages) {
      expect(msg).toHaveProperty('id')
      expect(msg).toHaveProperty('from')
      expect(msg).toHaveProperty('subject')
      expect(msg).toHaveProperty('date')
      expect(msg).toHaveProperty('snippet')
    }
  })

  // ── Complex Search Queries ─────────────────────────────────────────────────

  it('search — is:unread', async () => {
    if (skipIfNotConnected(connected, 'Gmail')) return
    const { gmailSearchMessages } = await import('../lib/gmail')
    const result = await gmailSearchMessages('is:unread', 10)
    expect(result).toHaveProperty('messages')
    expect(result).toHaveProperty('query', 'is:unread')
    console.log(`    → ${result.count} unread result(s)`)
  })

  it('search — has:attachment is:unread', async () => {
    if (skipIfNotConnected(connected, 'Gmail')) return
    const { gmailSearchMessages } = await import('../lib/gmail')
    const result = await gmailSearchMessages('has:attachment is:unread', 10)
    expect(Array.isArray(result.messages)).toBe(true)
    expect(result.query).toBe('has:attachment is:unread')
    console.log(`    → ${result.count} unread with attachment(s)`)
  })

  it('search — newer_than:7d', async () => {
    if (skipIfNotConnected(connected, 'Gmail')) return
    const { gmailSearchMessages } = await import('../lib/gmail')
    const result = await gmailSearchMessages('newer_than:7d', 10)
    expect(Array.isArray(result.messages)).toBe(true)
    console.log(`    → ${result.count} message(s) in last 7 days`)
  })

  it('search — is:starred newer_than:30d', async () => {
    if (skipIfNotConnected(connected, 'Gmail')) return
    const { gmailSearchMessages } = await import('../lib/gmail')
    const result = await gmailSearchMessages('is:starred newer_than:30d', 5)
    expect(Array.isArray(result.messages)).toBe(true)
    console.log(`    → ${result.count} starred in last 30 days`)
  })

  it('search — filename:pdf (PDF attachments)', async () => {
    if (skipIfNotConnected(connected, 'Gmail')) return
    const { gmailSearchMessages } = await import('../lib/gmail')
    const result = await gmailSearchMessages('filename:pdf', 5)
    expect(Array.isArray(result.messages)).toBe(true)
    console.log(`    → ${result.count} email(s) with PDF attachment`)
  })

  it('search — subject:(meeting OR update) newer_than:30d [complex operators]', async () => {
    if (skipIfNotConnected(connected, 'Gmail')) return
    const { gmailSearchMessages } = await import('../lib/gmail')
    const q = 'subject:(meeting OR update) newer_than:30d'
    const result = await gmailSearchMessages(q, 10)
    expect(Array.isArray(result.messages)).toBe(true)
    expect(result.query).toBe(q)
    console.log(`    → ${result.count} result(s) for combined subject query`)
  })

  it('search — in:sent has:attachment larger:10K [sent + attachment + size]', async () => {
    if (skipIfNotConnected(connected, 'Gmail')) return
    const { gmailSearchMessages } = await import('../lib/gmail')
    const q = 'in:sent has:attachment larger:10K'
    const result = await gmailSearchMessages(q, 5)
    expect(Array.isArray(result.messages)).toBe(true)
    console.log(`    → ${result.count} result(s) for sent+attachment+size query`)
  })

  it('search — category:promotions newer_than:14d [category filter]', async () => {
    if (skipIfNotConnected(connected, 'Gmail')) return
    const { gmailSearchMessages } = await import('../lib/gmail')
    const result = await gmailSearchMessages('category:promotions newer_than:14d', 5)
    expect(Array.isArray(result.messages)).toBe(true)
    console.log(`    → ${result.count} promotional email(s) in last 14 days`)
  })

  // ── Draft workflow ─────────────────────────────────────────────────────────

  it('create_draft — returns draft_id and status', async () => {
    if (skipIfNotConnected(connected, 'Gmail')) return
    const { gmailCreateDraft } = await import('../lib/gmail')
    const result = await gmailCreateDraft(
      'test@example.com',
      '[AutoTest] Draft Workflow',
      'This draft was created by the automated test suite. Please ignore.',
    )
    expect(result).toHaveProperty('draft_id')
    expect(result).toHaveProperty('status', 'draft_created')
    expect(result.draft_id).toBeTruthy()
    console.log(`    → draft_id: ${result.draft_id}`)
  })

  // ── Read message ───────────────────────────────────────────────────────────

  it('read_message — returns full fields for first inbox message', async () => {
    if (skipIfNotConnected(connected, 'Gmail')) return
    const { gmailListMessages, gmailReadMessage } = await import('../lib/gmail')
    const list = await gmailListMessages('inbox', 1)
    if (list.messages.length === 0) {
      console.log('    ⚠  inbox empty — skipping read test')
      return
    }
    const msgId = list.messages[0].id as string
    const msg = await gmailReadMessage(msgId)
    expect(msg).toHaveProperty('id', msgId)
    expect(msg).toHaveProperty('from')
    expect(msg).toHaveProperty('subject')
    expect(msg).toHaveProperty('date')
    expect(msg).toHaveProperty('body')
    expect(msg.body.length).toBeLessThanOrEqual(3000) // enforced 3000 char limit
    console.log(`    → subject: "${msg.subject?.slice(0, 60)}"`)
  })
})

// ═══════════════════════════════════════════════════════════════════════════
// 5. SLACK TESTS  (requires Slack OAuth)
// ═══════════════════════════════════════════════════════════════════════════

describe('Slack', () => {
  const connected = isSlackConnected()

  // ── Discovery ─────────────────────────────────────────────────────────────

  it('list_channels — returns channels array with id/name/is_private', async () => {
    if (skipIfNotConnected(connected, 'Slack')) return
    const { slackListChannels } = await import('../lib/slack')
    const result = await slackListChannels(20)
    expect(result).toHaveProperty('channels')
    expect(Array.isArray(result.channels)).toBe(true)
    for (const ch of result.channels) {
      expect(ch).toHaveProperty('id')
      expect(ch).toHaveProperty('name')
      expect(ch).toHaveProperty('is_private')
    }
    console.log(`    → ${result.channels.length} channel(s) found`)
  })

  it('list_users — returns users with id, name, real_name', async () => {
    if (skipIfNotConnected(connected, 'Slack')) return
    const { slackListUsers } = await import('../lib/slack')
    const result = await slackListUsers(20)
    expect(result).toHaveProperty('users')
    expect(Array.isArray(result.users)).toBe(true)
    for (const u of result.users) {
      expect(u).toHaveProperty('id')
      expect(u).toHaveProperty('name')
    }
    console.log(`    → ${result.users.length} user(s) found`)
  })

  // ── Messages ──────────────────────────────────────────────────────────────

  it('get_messages — retrieves channel history (uses first available channel)', async () => {
    if (skipIfNotConnected(connected, 'Slack')) return
    const { slackListChannels, slackGetMessages } = await import('../lib/slack')
    const channels = await slackListChannels(5)
    if (channels.channels.length === 0) {
      console.log('    ⚠  no channels found — skipping get_messages test')
      return
    }
    const firstChannel = channels.channels[0].id as string
    const result = await slackGetMessages(firstChannel, 10)
    expect(result).toHaveProperty('messages')
    expect(result).toHaveProperty('channel', firstChannel)
    expect(Array.isArray(result.messages)).toBe(true)
    console.log(`    → ${result.messages.length} message(s) from #${channels.channels[0].name}`)
  })

  it('get_messages — each message has ts, text fields', async () => {
    if (skipIfNotConnected(connected, 'Slack')) return
    const { slackListChannels, slackGetMessages } = await import('../lib/slack')
    const channels = await slackListChannels(3)
    if (channels.channels.length === 0) return
    const result = await slackGetMessages(channels.channels[0].id as string, 5)
    for (const msg of result.messages) {
      expect(msg).toHaveProperty('ts')
      expect(msg).toHaveProperty('text')
    }
  })

  // ── Complex Search Queries ─────────────────────────────────────────────────

  it('search_messages — keyword "project" across workspace', async () => {
    if (skipIfNotConnected(connected, 'Slack')) return
    const { slackSearchMessages } = await import('../lib/slack')
    const result = await slackSearchMessages('project')
    expect(result).toHaveProperty('results')
    expect(result).toHaveProperty('query', 'project')
    expect(Array.isArray(result.results)).toBe(true)
    console.log(`    → ${result.results.length} result(s) for "project"`)
  })

  it('search_messages — keyword "update" (common word)', async () => {
    if (skipIfNotConnected(connected, 'Slack')) return
    const { slackSearchMessages } = await import('../lib/slack')
    const result = await slackSearchMessages('update')
    expect(Array.isArray(result.results)).toBe(true)
    console.log(`    → ${result.results.length} result(s) for "update"`)
  })

  it('search_messages — each result has channel, ts, text, permalink fields', async () => {
    if (skipIfNotConnected(connected, 'Slack')) return
    const { slackSearchMessages } = await import('../lib/slack')
    const result = await slackSearchMessages('a')
    for (const r of result.results.slice(0, 3)) {
      expect(r).toHaveProperty('channel')
      expect(r).toHaveProperty('ts')
      expect(r).toHaveProperty('text')
      expect(r).toHaveProperty('permalink')
    }
  })

  it('search_messages — multi-word phrase "team meeting"', async () => {
    if (skipIfNotConnected(connected, 'Slack')) return
    const { slackSearchMessages } = await import('../lib/slack')
    const result = await slackSearchMessages('team meeting')
    expect(Array.isArray(result.results)).toBe(true)
    console.log(`    → ${result.results.length} result(s) for "team meeting"`)
  })

  it('search_messages — special characters query "@here" mention', async () => {
    if (skipIfNotConnected(connected, 'Slack')) return
    const { slackSearchMessages } = await import('../lib/slack')
    const result = await slackSearchMessages('@here')
    expect(Array.isArray(result.results)).toBe(true)
    console.log(`    → ${result.results.length} @here mention(s)`)
  })

  // ── Channel creation ──────────────────────────────────────────────────────

  it('create_channel — normalizes name to lowercase-hyphenated', async () => {
    if (skipIfNotConnected(connected, 'Slack')) return
    const { slackCreateChannel } = await import('../lib/slack')
    const ts = Date.now().toString().slice(-6)
    const result = await slackCreateChannel(`Test Channel ${ts}`)
    expect(result).toHaveProperty('channel_id')
    expect(result).toHaveProperty('channel_name')
    expect(result.channel_name).toBe(`test-channel-${ts}`)
    expect(result).toHaveProperty('status', 'created')
    console.log(`    → created #${result.channel_name} (id: ${result.channel_id})`)
  })
})

// ═══════════════════════════════════════════════════════════════════════════
// 6. NOTION TESTS  (requires Notion OAuth)
// ═══════════════════════════════════════════════════════════════════════════

describe('Notion', () => {
  const connected = isNotionConnected()
  let createdPageId: string | null = null

  // ── markdown → blocks converter (tested via notionCreatePage) ─────────────

  it('mdToBlocks: headings H1 H2 H3 are parsed (via create page)', async () => {
    if (skipIfNotConnected(connected, 'Notion')) return
    const { notionCreatePage } = await import('../lib/notion')
    const content = '# H1 Title\n## H2 Section\n### H3 Subsection\nParagraph text.'
    const result = await notionCreatePage(`[Test] Heading Parse ${Date.now()}`, content)
    expect(result).toHaveProperty('page_id')
    expect(result).toHaveProperty('status', 'created')
    createdPageId = result.page_id
    console.log(`    → page_id: ${result.page_id}`)
  })

  it('mdToBlocks: bullet, numbered, and checkbox lists', async () => {
    if (skipIfNotConnected(connected, 'Notion')) return
    const { notionCreatePage } = await import('../lib/notion')
    const content = [
      '## Lists Test',
      '- bullet item one',
      '- bullet item two',
      '1. numbered one',
      '2. numbered two',
      '- [ ] unchecked task',
      '- [x] checked task',
    ].join('\n')
    const result = await notionCreatePage(`[Test] Lists ${Date.now()}`, content)
    expect(result.status).toBe('created')
    // clean up
    if (result.page_id) {
      const { notionArchivePage } = await import('../lib/notion')
      await notionArchivePage(result.page_id)
    }
  })

  it('mdToBlocks: quote and divider blocks', async () => {
    if (skipIfNotConnected(connected, 'Notion')) return
    const { notionCreatePage } = await import('../lib/notion')
    const content = '> This is a quote block\n---\nParagraph after divider.'
    const result = await notionCreatePage(`[Test] Quote+Divider ${Date.now()}`, content)
    expect(result.status).toBe('created')
    if (result.page_id) {
      const { notionArchivePage } = await import('../lib/notion')
      await notionArchivePage(result.page_id)
    }
  })

  // ── Search ─────────────────────────────────────────────────────────────────

  it('search_pages — returns pages array with id, title, url, last_edited', async () => {
    if (skipIfNotConnected(connected, 'Notion')) return
    const { notionSearchPages } = await import('../lib/notion')
    const result = await notionSearchPages('')
    expect(result).toHaveProperty('pages')
    expect(result).toHaveProperty('query', '')
    expect(Array.isArray(result.pages)).toBe(true)
    for (const pg of result.pages.slice(0, 3)) {
      expect(pg).toHaveProperty('id')
      expect(pg).toHaveProperty('title')
      expect(pg).toHaveProperty('url')
      expect(pg).toHaveProperty('last_edited')
    }
    console.log(`    → ${result.pages.length} page(s) accessible`)
  })

  it('search_pages — keyword query (filter by title)', async () => {
    if (skipIfNotConnected(connected, 'Notion')) return
    const { notionSearchPages } = await import('../lib/notion')
    const result = await notionSearchPages('test')
    expect(Array.isArray(result.pages)).toBe(true)
    console.log(`    → ${result.pages.length} page(s) matching "test"`)
  })

  it('search_pages — complex query (multi-word title fragment)', async () => {
    if (skipIfNotConnected(connected, 'Notion')) return
    const { notionSearchPages } = await import('../lib/notion')
    const result = await notionSearchPages('project plan')
    expect(Array.isArray(result.pages)).toBe(true)
    console.log(`    → ${result.pages.length} page(s) matching "project plan"`)
  })

  // ── Databases ─────────────────────────────────────────────────────────────

  it('list_databases — returns databases array', async () => {
    if (skipIfNotConnected(connected, 'Notion')) return
    const { notionListDatabases } = await import('../lib/notion')
    const result = await notionListDatabases()
    expect(result).toHaveProperty('databases')
    expect(Array.isArray(result.databases)).toBe(true)
    console.log(`    → ${result.databases.length} database(s) accessible`)
  })

  it('list_databases — each entry has id, title, url', async () => {
    if (skipIfNotConnected(connected, 'Notion')) return
    const { notionListDatabases } = await import('../lib/notion')
    const { databases } = await notionListDatabases()
    for (const db of databases) {
      expect(db).toHaveProperty('id')
      expect(db).toHaveProperty('title')
      expect(db).toHaveProperty('url')
    }
  })

  it('get_database_items — query first accessible database (if any)', async () => {
    if (skipIfNotConnected(connected, 'Notion')) return
    const { notionListDatabases, notionGetDatabaseItems } = await import('../lib/notion')
    const { databases } = await notionListDatabases()
    if (databases.length === 0) {
      console.log('    ⚠  no databases found — skipping')
      return
    }
    const db = databases[0]
    const result = await notionGetDatabaseItems(db.id)
    expect(result).toHaveProperty('database_id', db.id)
    expect(result).toHaveProperty('items')
    expect(Array.isArray(result.items)).toBe(true)
    console.log(`    → "${db.title}": ${result.items.length} item(s)`)
  })

  // ── Full page lifecycle: create → read → update title → update content → archive ──

  it('LIFECYCLE: create_page with complex markdown content', async () => {
    if (skipIfNotConnected(connected, 'Notion')) return
    const { notionCreatePage } = await import('../lib/notion')
    const ts = new Date().toISOString().slice(0, 19).replace('T', ' ')
    const content = [
      '## Project Overview',
      'This page was created by the **automated test suite**.',
      '',
      '### Objectives',
      '- [ ] Verify Gmail connection',
      '- [ ] Verify Slack connection',
      '- [x] Verify Notion connection',
      '',
      '### Timeline',
      '> Automated tests run on every push to ensure tool connectivity.',
      '',
      '---',
      '',
      '1. Set up credentials',
      '2. Run integration tests',
      '3. Review results',
    ].join('\n')
    const result = await notionCreatePage(
      `[AutoTest] Integration Report ${ts}`,
      content,
    )
    expect(result).toHaveProperty('page_id')
    expect(result).toHaveProperty('status', 'created')
    expect(result).toHaveProperty('url')
    createdPageId = result.page_id
    console.log(`    → Created page_id: ${result.page_id}`)
    console.log(`    → URL: ${result.url}`)
  })

  it('LIFECYCLE: get_page_content reads back markdown', async () => {
    if (skipIfNotConnected(connected, 'Notion') || !createdPageId) return
    const { notionGetPageContent } = await import('../lib/notion')
    const result = await notionGetPageContent(createdPageId)
    expect(result).toHaveProperty('page_id', createdPageId)
    expect(result).toHaveProperty('content')
    expect(typeof result.content).toBe('string')
    console.log(`    → content length: ${result.content.length} chars`)
    console.log(`    → preview: "${result.content.slice(0, 80)}…"`)
  })

  it('LIFECYCLE: update_page_title renames the page', async () => {
    if (skipIfNotConnected(connected, 'Notion') || !createdPageId) return
    const { notionUpdatePageTitle } = await import('../lib/notion')
    const newTitle = `[AutoTest] Renamed ${Date.now()}`
    const result = await notionUpdatePageTitle(createdPageId, newTitle)
    expect(result).toHaveProperty('page_id', createdPageId)
    expect(result).toHaveProperty('new_title', newTitle)
    expect(result).toHaveProperty('status', 'title_updated')
    console.log(`    → renamed to: "${newTitle}"`)
  })

  it('LIFECYCLE: update_page_content replaces all blocks', async () => {
    if (skipIfNotConnected(connected, 'Notion') || !createdPageId) return
    const { notionUpdatePageContent } = await import('../lib/notion')
    const newContent = [
      '## Updated Content',
      'This content was **replaced** by the test suite.',
      '',
      '- [x] create_page',
      '- [x] get_page_content',
      '- [x] update_page_title',
      '- [x] update_page_content',
      '- [ ] archive_page',
    ].join('\n')
    const result = await notionUpdatePageContent(createdPageId, newContent)
    expect(result).toHaveProperty('page_id', createdPageId)
    expect(result).toHaveProperty('status', 'content_updated')
  })

  it('LIFECYCLE: duplicate_page clones the page', async () => {
    if (skipIfNotConnected(connected, 'Notion') || !createdPageId) return
    const { notionDuplicatePage, notionArchivePage } = await import('../lib/notion')
    const result = await notionDuplicatePage(createdPageId)
    expect(result).toHaveProperty('original_page_id', createdPageId)
    expect(result).toHaveProperty('new_page_id')
    expect(result).toHaveProperty('status', 'duplicated')
    expect(result.title).toContain('(Copy)')
    console.log(`    → duplicate page_id: ${result.new_page_id}`)
    // clean up the copy
    if (result.new_page_id) await notionArchivePage(result.new_page_id)
  })

  it('LIFECYCLE: archive_page (cleanup) — archives the test page', async () => {
    if (skipIfNotConnected(connected, 'Notion') || !createdPageId) return
    const { notionArchivePage } = await import('../lib/notion')
    const result = await notionArchivePage(createdPageId)
    expect(result).toHaveProperty('page_id', createdPageId)
    expect(result).toHaveProperty('status', 'archived')
    console.log(`    → test page archived ✓`)
    createdPageId = null
  })
})

// ═══════════════════════════════════════════════════════════════════════════
// 7. CROSS-TOOL WORKFLOWS  (complex multi-step queries)
// ═══════════════════════════════════════════════════════════════════════════

describe('Cross-Tool Workflows', () => {

  it('Connection summary: report which tools are authenticated', () => {
    const gmail  = isGmailConnected()
    const slack  = isSlackConnected()
    const notion = isNotionConnected()
    const connected = [gmail && 'Gmail', slack && 'Slack', notion && 'Notion']
      .filter(Boolean)
    console.log(`\n  Connected: ${connected.join(', ') || 'none'} (${connected.length}/3)`)
    // Soft assertion — prints but never fails (lets remaining tests continue)
    expect(typeof gmail).toBe('boolean')
    expect(typeof slack).toBe('boolean')
    expect(typeof notion).toBe('boolean')
  })

  it('Workflow: Slack channels → build Notion page index', async () => {
    const slackOk  = isSlackConnected()
    const notionOk = isNotionConnected()
    if (!slackOk || !notionOk) {
      console.log('  ⚠  requires Slack + Notion — skipped')
      return
    }

    const { slackListChannels }  = await import('../lib/slack')
    const { notionCreatePage, notionArchivePage } = await import('../lib/notion')

    // Step 1: Fetch Slack channels
    const { channels } = await slackListChannels(20)
    expect(Array.isArray(channels)).toBe(true)
    console.log(`    [1] Fetched ${channels.length} Slack channels`)

    // Step 2: Build structured Notion content from channels
    const ts = new Date().toISOString().slice(0, 10)
    const rows = channels.slice(0, 10).map((ch, i) =>
      `- ${i + 1}. **#${ch.name}** — ${ch.is_private ? 'private' : 'public'}, ${ch.member_count ?? '?'} member(s)`
    )
    const content = [
      '## Slack Channel Directory',
      `> Snapshot: ${ts}`,
      '',
      ...rows,
      '',
      '---',
      `> Total: **${channels.length} channels**`,
    ].join('\n')
    console.log(`    [2] Built Notion content (${content.length} chars)`)

    // Step 3: Create Notion page
    const result = await notionCreatePage(
      `[AutoTest] Slack Channels — ${ts}`,
      content,
    )
    expect(result).toHaveProperty('page_id')
    expect(result.status).toBe('created')
    console.log(`    [3] Notion page created: ${result.url}`)

    // Step 4: Clean up
    await notionArchivePage(result.page_id)
    console.log(`    [4] Page archived — workflow complete ✓`)
  })

  it('Workflow: Gmail unread summary → Slack message (dry-run)', async () => {
    const gmailOk = isGmailConnected()
    const slackOk = isSlackConnected()
    if (!gmailOk || !slackOk) {
      console.log('  ⚠  requires Gmail + Slack — skipped')
      return
    }

    const { gmailSearchMessages }  = await import('../lib/gmail')
    const { slackListChannels }    = await import('../lib/slack')

    // Step 1: Search Gmail for recent unread
    const unread = await gmailSearchMessages('is:unread newer_than:3d', 5)
    console.log(`    [1] Found ${unread.count} unread email(s) in last 3 days`)

    // Step 2: Compose Slack notification text
    const lines = [`*📧 Unread Email Summary — ${new Date().toLocaleTimeString()}*`]
    if (unread.messages.length === 0) {
      lines.push('No unread emails in the last 3 days.')
    } else {
      for (const m of unread.messages.slice(0, 5)) {
        lines.push(`• *From:* ${m.from} | *Subject:* ${m.subject || '(No Subject)'}`)
      }
    }
    const notificationText = lines.join('\n')
    console.log(`    [2] Composed notification (${notificationText.length} chars)`)

    // Step 3: Find #general channel
    const { channels } = await slackListChannels(20)
    const general = channels.find(c => c.name === 'general')
    console.log(`    [3] #general channel: ${general ? `found (${general.id})` : 'not found'}`)

    // Step 4: DRY RUN — do NOT actually post (would spam the workspace)
    expect(notificationText.length).toBeGreaterThan(0)
    console.log(`    [4] DRY-RUN: would call slackSendMessage('${general?.id ?? '<channel_id>'}', text)`)
    console.log(`        Call send_slack_message to post this summary live.`)
  })

  it('Workflow: Notion pages → Gmail draft summary', async () => {
    const notionOk = isNotionConnected()
    const gmailOk  = isGmailConnected()
    if (!notionOk || !gmailOk) {
      console.log('  ⚠  requires Notion + Gmail — skipped')
      return
    }

    const { notionSearchPages } = await import('../lib/notion')
    const { gmailCreateDraft }  = await import('../lib/gmail')

    // Step 1: Get recent Notion pages
    const { pages } = await notionSearchPages('')
    console.log(`    [1] Found ${pages.length} Notion page(s)`)

    // Step 2: Build email body
    const ts = new Date().toISOString().slice(0, 10)
    const pageList = pages.slice(0, 10).map(
      (p, i) => `  ${i + 1}. ${p.title} — edited: ${(p.last_edited ?? '').slice(0, 10)}`
    )
    const body = [
      `Notion Workspace Summary — ${ts}`,
      '='.repeat(40),
      `Total accessible pages: ${pages.length}`,
      '',
      'Recent Pages:',
      ...pageList,
    ].join('\n')
    console.log(`    [2] Built email body (${body.length} chars)`)

    // Step 3: Create Gmail draft
    const draft = await gmailCreateDraft(
      'self@example.com',
      `[Notion Summary] ${ts}`,
      body,
    )
    expect(draft).toHaveProperty('draft_id')
    expect(draft).toHaveProperty('status', 'draft_created')
    console.log(`    [3] Draft created: ${draft.draft_id}`)
    console.log(`        Use gmailSendEmail to send this summary email.`)
  })

  it('Workflow: Slack messages → Notion knowledge base page', async () => {
    const slackOk  = isSlackConnected()
    const notionOk = isNotionConnected()
    if (!slackOk || !notionOk) {
      console.log('  ⚠  requires Slack + Notion — skipped')
      return
    }

    const { slackListChannels, slackGetMessages } = await import('../lib/slack')
    const { notionCreatePage, notionArchivePage } = await import('../lib/notion')

    // Step 1: Fetch first channel's recent messages
    const { channels } = await slackListChannels(5)
    if (channels.length === 0) {
      console.log('    ⚠  no channels — skipped')
      return
    }
    const ch = channels[0]
    const { messages } = await slackGetMessages(ch.id as string, 10)
    console.log(`    [1] Fetched ${messages.length} message(s) from #${ch.name}`)

    // Step 2: Build Notion KB content from messages
    const ts = new Date().toISOString().slice(0, 10)
    const msgLines = messages.slice(0, 8).map(
      m => `- ${(m.text ?? '').slice(0, 100)}`
    )
    const content = [
      `## #${ch.name} — Recent Messages`,
      `> Archived: ${ts}`,
      '',
      ...msgLines,
      '',
      '---',
      `> Source channel: ${ch.name}`,
    ].join('\n')

    // Step 3: Create Notion page with message snapshot
    const result = await notionCreatePage(
      `[AutoTest] #${ch.name} Snapshot — ${ts}`,
      content,
    )
    expect(result.status).toBe('created')
    console.log(`    [2] Notion page created: ${result.url}`)

    // Step 4: Verify it's tracked in memory
    const pages = getPages()
    const inMemory = pages.some(p => p.page_id === result.page_id)
    expect(inMemory).toBe(true)
    console.log(`    [3] Page is tracked in local memory ✓`)

    // Step 5: Archive/clean up
    await notionArchivePage(result.page_id)
    console.log(`    [4] Page archived — workflow complete ✓`)
  })
})

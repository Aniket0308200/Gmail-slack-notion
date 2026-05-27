import { Client } from '@notionhq/client'
import { readCreds, writeCreds, updateTool, addPage } from './memory'

interface NotionCreds {
  access_token: string
  workspace_name: string
  workspace_id: string
  bot_id: string
}

function getClient(): Client {
  const creds = readCreds<NotionCreds | null>('notion_credentials.json', null)
  if (!creds?.access_token) throw new Error('Notion not authenticated')
  return new Client({ auth: creds.access_token })
}

export function getNotionAuthUrl(): string {
  const params = new URLSearchParams({
    client_id: process.env.NOTION_CLIENT_ID!,
    response_type: 'code',
    owner: 'user',
    redirect_uri: process.env.NOTION_REDIRECT_URI!,
  })
  return `https://api.notion.com/v1/oauth/authorize?${params}`
}

export async function exchangeNotionCode(code: string): Promise<NotionCreds> {
  const credentials = Buffer.from(`${process.env.NOTION_CLIENT_ID}:${process.env.NOTION_CLIENT_SECRET}`).toString('base64')
  const res = await fetch('https://api.notion.com/v1/oauth/token', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${credentials}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ grant_type: 'authorization_code', code, redirect_uri: process.env.NOTION_REDIRECT_URI }),
  })
  if (!res.ok) throw new Error(`Notion token exchange failed: ${res.statusText}`)
  const data = await res.json()
  const creds: NotionCreds = {
    access_token: data.access_token,
    workspace_name: data.workspace_name,
    workspace_id: data.workspace_id,
    bot_id: data.bot_id,
  }
  writeCreds('notion_credentials.json', creds)
  updateTool('notion', {
    connected: true,
    connected_at: new Date().toISOString(),
    metadata: { workspace: creds.workspace_name, workspace_id: creds.workspace_id },
  })
  return creds
}

// ── Rich-text inline parser ───────────────────────────────────────────────────

function parseInlineRichText(text: string): object[] {
  // Handle **bold**, *italic*, `code` inline
  const parts: object[] = []
  const regex = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g
  let last = 0, m: RegExpExecArray | null

  while ((m = regex.exec(text)) !== null) {
    if (m.index > last) {
      parts.push({ type: 'text', text: { content: text.slice(last, m.index) } })
    }
    const raw = m[0]
    if (raw.startsWith('**'))  parts.push({ type: 'text', text: { content: raw.slice(2, -2) }, annotations: { bold: true } })
    else if (raw.startsWith('*')) parts.push({ type: 'text', text: { content: raw.slice(1, -1) }, annotations: { italic: true } })
    else                         parts.push({ type: 'text', text: { content: raw.slice(1, -1) }, annotations: { code: true } })
    last = m.index + raw.length
  }
  if (last < text.length) parts.push({ type: 'text', text: { content: text.slice(last) } })
  return parts.length ? parts : [{ type: 'text', text: { content: text } }]
}

// ── Table builder ─────────────────────────────────────────────────────────────

function buildTableBlock(rows: string[][]): object {
  const tableWidth = rows[0]?.length ?? 1
  // Normalize all rows to the same column count
  const normalized = rows.map(cells => {
    const padded = [...cells]
    while (padded.length < tableWidth) padded.push('')
    return padded.slice(0, tableWidth)
  })
  return {
    object: 'block',
    type: 'table',
    table: {
      table_width: tableWidth,
      has_column_header: true,
      children: normalized.map(cells => ({
        type: 'table_row',
        table_row: {
          cells: cells.map(cell => parseInlineRichText(cell)),
        },
      })),
    },
  }
}

function isTableSeparator(cells: string[]): boolean {
  return cells.length > 0 && cells.every(c => /^[-:]+$/.test(c.trim()))
}

// ── Main markdown → Notion blocks converter ───────────────────────────────────

function mdToBlocks(markdown: string): object[] {
  const blocks: object[] = []
  const lines = markdown.split('\n')
  let i = 0

  while (i < lines.length) {
    const line = lines[i]
    const trimmed = line.trim()

    // ── Table (multi-line collection) ─────────────────────────────────────────
    if (trimmed.startsWith('|') && trimmed.endsWith('|')) {
      const tableRows: string[][] = []

      while (i < lines.length && lines[i].trim().startsWith('|')) {
        const cells = lines[i].trim().split('|').slice(1, -1).map(c => c.trim())
        if (!isTableSeparator(cells)) tableRows.push(cells)
        i++
      }

      if (tableRows.length > 0) blocks.push(buildTableBlock(tableRows))
      continue
    }

    // ── All single-line block types ───────────────────────────────────────────
    if (!trimmed) {
      // skip blank lines (Notion handles spacing)
    } else if (trimmed.startsWith('### ')) {
      blocks.push({ object: 'block', type: 'heading_3', heading_3: { rich_text: parseInlineRichText(trimmed.slice(4)) } })
    } else if (trimmed.startsWith('## ')) {
      blocks.push({ object: 'block', type: 'heading_2', heading_2: { rich_text: parseInlineRichText(trimmed.slice(3)) } })
    } else if (trimmed.startsWith('# ')) {
      blocks.push({ object: 'block', type: 'heading_1', heading_1: { rich_text: parseInlineRichText(trimmed.slice(2)) } })
    } else if (trimmed.startsWith('- [ ] ') || trimmed.startsWith('* [ ] ')) {
      blocks.push({ object: 'block', type: 'to_do', to_do: { rich_text: parseInlineRichText(trimmed.slice(6)), checked: false } })
    } else if (trimmed.startsWith('- [x] ') || trimmed.startsWith('* [x] ')) {
      blocks.push({ object: 'block', type: 'to_do', to_do: { rich_text: parseInlineRichText(trimmed.slice(6)), checked: true } })
    } else if (trimmed.startsWith('>> ')) {
      blocks.push({ object: 'block', type: 'callout', callout: { rich_text: parseInlineRichText(trimmed.slice(3)), icon: { emoji: '💡' } } })
    } else if (trimmed.startsWith('> ')) {
      blocks.push({ object: 'block', type: 'quote', quote: { rich_text: parseInlineRichText(trimmed.slice(2)) } })
    } else if (trimmed.match(/^[-*] /)) {
      blocks.push({ object: 'block', type: 'bulleted_list_item', bulleted_list_item: { rich_text: parseInlineRichText(trimmed.slice(2)) } })
    } else if (trimmed.match(/^\d+\. /)) {
      blocks.push({ object: 'block', type: 'numbered_list_item', numbered_list_item: { rich_text: parseInlineRichText(trimmed.replace(/^\d+\. /, '')) } })
    } else if (trimmed === '---') {
      blocks.push({ object: 'block', type: 'divider', divider: {} })
    } else if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim() || 'plain text'
      const codeLines: string[] = []
      i++
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i])
        i++
      }
      blocks.push({ object: 'block', type: 'code', code: { language: lang, rich_text: [{ type: 'text', text: { content: codeLines.join('\n') } }] } })
    } else {
      blocks.push({ object: 'block', type: 'paragraph', paragraph: { rich_text: parseInlineRichText(trimmed) } })
    }

    i++
  }

  // Notion limit: 100 children per append call
  return blocks.slice(0, 100)
}

// Names that are good candidates for a "home" parent when no parent_page_id given.
const HOME_PAGE_NAMES = ['ai pages', 'ai notes', 'bot pages', 'assistant', 'home', 'workspace']

async function resolveParentPageId(client: Client, explicit?: string): Promise<{ id: string; label: string }> {
  // 1. Caller supplied an explicit parent — trust it.
  if (explicit) return { id: explicit, label: 'specified parent' }

  // 2. Search accessible pages. Prefer a "home" page by name, else use most-recent.
  const search = await client.search({
    filter: { value: 'page', property: 'object' },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    sort: { direction: 'descending', timestamp: 'last_edited_time' } as any,
    page_size: 20,
  })

  if (!search.results.length) {
    throw new Error(
      'Notion integration has no accessible pages. ' +
      'Go to Notion → open any page → click ••• → Connections → add your integration. ' +
      'Then retry.'
    )
  }

  // Try to find a named home page first.
  for (const r of search.results) {
    const t = (
      (r as Record<string, unknown>).properties as Record<string, { title?: { plain_text: string }[] }>
    )?.title?.title?.[0]?.plain_text?.toLowerCase() ?? ''
    if (HOME_PAGE_NAMES.some(h => t.includes(h))) {
      return { id: r.id, label: `"${t}" (home page)` }
    }
  }

  // Fall back to the most recently edited page.
  const first = search.results[0]
  const firstTitle = (
    (first as Record<string, unknown>).properties as Record<string, { title?: { plain_text: string }[] }>
  )?.title?.title?.[0]?.plain_text ?? 'Untitled'
  return { id: first.id, label: `"${firstTitle}" (most recent)` }
}

export async function notionCreatePage(title: string, content: string, parent_page_id?: string, project_id?: string) {
  const client = getClient()

  // Always create as a child of an accessible page so the page is
  // visible in the user's Notion sidebar. Workspace-root pages created
  // via API are hidden in the integration's private space.
  const { id: parentId, label: parentLabel } = await resolveParentPageId(client, parent_page_id)

  const res = await client.pages.create({
    parent: { type: 'page_id', page_id: parentId },
    properties: { title: { title: [{ type: 'text', text: { content: title } }] } },
    children: mdToBlocks(content) as Parameters<typeof client.pages.create>[0]['children'],
  })

  const page = addPage({
    page_id: res.id,
    title,
    project_id: project_id ?? null,
    tool_id: 'tool_notion_001',
    url: (res as { url?: string }).url ?? null,
  })

  return {
    page_id: res.id,
    title,
    url: (res as { url?: string }).url,
    status: 'created',
    parent_label: parentLabel,
    memory_page_id: page.page_id,
  }
}

export async function notionSearchPages(query: string) {
  const client = getClient()
  const res = await client.search({ query, filter: { value: 'page', property: 'object' }, page_size: 15 })
  return {
    pages: res.results.map(p => ({
      id: p.id,
      title: (p as { properties?: { title?: { title?: { plain_text: string }[] } } }).properties?.title?.title?.[0]?.plain_text ?? 'Untitled',
      url: (p as { url?: string }).url,
      last_edited: (p as { last_edited_time?: string }).last_edited_time,
    })),
    query,
  }
}

export async function notionGetPageContent(page_id: string) {
  const client = getClient()
  const blocks = await client.blocks.children.list({ block_id: page_id, page_size: 50 })
  const lines: string[] = []
  for (const block of blocks.results) {
    const b = block as Record<string, unknown>
    const type = b.type as string
    const section = b[type] as Record<string, unknown>
    if (section?.rich_text) {
      const text = (section.rich_text as { plain_text: string }[]).map(t => t.plain_text).join('')
      if (type === 'heading_1') lines.push(`# ${text}`)
      else if (type === 'heading_2') lines.push(`## ${text}`)
      else if (type === 'heading_3') lines.push(`### ${text}`)
      else if (type === 'bulleted_list_item') lines.push(`- ${text}`)
      else if (type === 'numbered_list_item') lines.push(`1. ${text}`)
      else if (type === 'to_do') lines.push(`- [${(section as { checked?: boolean }).checked ? 'x' : ' '}] ${text}`)
      else if (type === 'quote') lines.push(`> ${text}`)
      else lines.push(text)
    } else if (type === 'divider') {
      lines.push('---')
    }
  }
  return { page_id, content: lines.join('\n') }
}

export async function notionUpdatePageTitle(page_id: string, new_title: string) {
  const client = getClient()
  await client.pages.update({ page_id, properties: { title: { title: [{ type: 'text', text: { content: new_title } }] } } })
  return { page_id, new_title, status: 'title_updated' }
}

export async function notionUpdatePageContent(page_id: string, content: string) {
  const client = getClient()
  const existing = await client.blocks.children.list({ block_id: page_id })
  await Promise.all(existing.results.map(b => client.blocks.delete({ block_id: b.id })))
  await client.blocks.children.append({
    block_id: page_id,
    children: mdToBlocks(content) as Parameters<typeof client.blocks.children.append>[0]['children'],
  })
  return { page_id, status: 'content_updated' }
}

export async function notionArchivePage(page_id: string) {
  const client = getClient()

  try {
    await client.pages.update({ page_id, archived: true })
    return { page_id, status: 'archived' }
  } catch (err: unknown) {
    const e = err as { code?: string; message?: string }

    // Notion API does not support archiving workspace-root pages via API.
    // Surface a specific code so the caller can show a helpful message.
    if (e?.code === 'validation_error' && e?.message?.includes('workspace level')) {
      throw Object.assign(
        new Error('WORKSPACE_PAGE: Notion does not allow archiving workspace-root pages via API. Please delete the page directly in Notion (open it → ··· → Delete).'),
        { code: 'workspace_page' },
      )
    }

    throw err
  }
}

export async function notionUnarchivePage(page_id: string) {
  const client = getClient()
  await client.pages.update({ page_id, archived: false })
  return { page_id, status: 'restored' }
}

export async function notionListDatabases() {
  const client = getClient()
  const res = await client.search({ filter: { value: 'database', property: 'object' }, page_size: 20 })
  return {
    databases: res.results.map(d => ({
      id: d.id,
      title: (d as { title?: { plain_text: string }[] }).title?.[0]?.plain_text ?? 'Untitled',
      url: (d as { url?: string }).url,
    })),
  }
}

export async function notionGetDatabaseItems(database_id: string) {
  const client = getClient()
  const res = await client.databases.query({ database_id, page_size: 20 })
  return {
    database_id,
    items: res.results.map(item => {
      const props = (item as { properties?: Record<string, unknown> }).properties || {}
      const title = Object.values(props).find((p: unknown) => (p as { type?: string })?.type === 'title') as { title?: { plain_text: string }[] } | undefined
      return {
        id: item.id,
        title: title?.title?.[0]?.plain_text ?? 'Untitled',
        url: (item as { url?: string }).url,
        last_edited: (item as { last_edited_time?: string }).last_edited_time,
      }
    }),
  }
}

export async function notionDuplicatePage(page_id: string) {
  const client = getClient()
  const page = await client.pages.retrieve({ page_id }) as { parent?: unknown; properties?: Record<string, unknown>; url?: string }
  const blocks = await client.blocks.children.list({ block_id: page_id, page_size: 100 })
  const props = page.properties || {}
  const titleProp = Object.values(props).find((p: unknown) => (p as { type?: string })?.type === 'title') as { title?: { plain_text: string }[] } | undefined
  const originalTitle = titleProp?.title?.[0]?.plain_text ?? 'Untitled'
  const newTitle = `${originalTitle} (Copy)`

  const newPage = await client.pages.create({
    parent: page.parent as Parameters<typeof client.pages.create>[0]['parent'],
    properties: { title: { title: [{ type: 'text', text: { content: newTitle } }] } },
    children: blocks.results.slice(0, 100) as Parameters<typeof client.pages.create>[0]['children'],
  })

  addPage({ page_id: newPage.id, title: newTitle, project_id: null, tool_id: 'tool_notion_001', url: (newPage as { url?: string }).url ?? null })
  return { original_page_id: page_id, new_page_id: newPage.id, title: newTitle, status: 'duplicated' }
}

export function isNotionConnected(): boolean {
  const creds = readCreds<NotionCreds | null>('notion_credentials.json', null)
  return creds !== null && !!creds.access_token
}

// ── Rendered block type (for UI viewer) ──────────────────────────────────────

export interface NotionBlock {
  type: 'heading_1' | 'heading_2' | 'heading_3' | 'paragraph' | 'bulleted_list_item' |
        'numbered_list_item' | 'to_do' | 'quote' | 'divider' | 'code' | 'callout' | 'toggle' | 'table'
  text: string
  checked?: boolean
  language?: string
  rows?: string[][]
  number?: number
}

// ── Title-match scoring ───────────────────────────────────────────────────────

function scoreTitle(query: string, title: string): number {
  const q = query.toLowerCase().trim()
  const t = title.toLowerCase().trim()
  if (t === q)                      return 100   // exact match
  if (t.startsWith(q))              return  90   // title starts with query
  if (t.includes(q))                return  80   // title contains query
  // word overlap
  const qWords = q.split(/\s+/)
  const tWords = t.split(/\s+/)
  const overlap = qWords.filter(w => tWords.includes(w)).length
  return Math.round((overlap / Math.max(qWords.length, 1)) * 60)
}

function extractPageTitle(page: Record<string, unknown>): string {
  const props = page.properties as Record<string, { title?: { plain_text: string }[] }> | undefined
  return (
    props?.title?.title?.[0]?.plain_text ??
    props?.Name?.title?.[0]?.plain_text ??
    'Untitled'
  )
}

// ── Open page — fetch content + render blocks for UI viewer ──────────────────

export async function notionOpenPage(titleQuery: string): Promise<{
  found: boolean
  created: boolean
  page_id: string
  title: string
  url: string
  blocks: NotionBlock[]
  raw_content: string
  was_empty: boolean
  auto_filled: boolean
}> {
  const client = getClient()
  const MATCH_THRESHOLD = 40   // minimum score to consider a page a match

  // 1. Search with a larger result set so we can pick the best match
  const search = await client.search({
    query: titleQuery,
    filter: { value: 'page', property: 'object' },
    page_size: 20,
  })

  // 2. Score every result and pick the best one above threshold
  let bestPage: Record<string, unknown> | null = null
  let bestScore = 0

  for (const r of search.results) {
    const rAny = r as Record<string, unknown>
    const title = extractPageTitle(rAny)
    const score = scoreTitle(titleQuery, title)
    if (score > bestScore) { bestScore = score; bestPage = rAny }
  }

  // 3. No good match → auto-create the page instead of failing
  if (!bestPage || bestScore < MATCH_THRESHOLD) {
    const { autoFillNotionPage } = await import('./tone-formatter')
    const content = await autoFillNotionPage(titleQuery)
    const created = await notionCreatePage(titleQuery, content)

    // Fetch the newly created page blocks
    const refetch = await client.blocks.children.list({ block_id: created.page_id, page_size: 100 })
    const uiBlocks = await blocksToUiBlocks(client, refetch.results)
    const rawContent = uiBlocksToMarkdown(uiBlocks)

    return {
      found: false, created: true,
      page_id: created.page_id,
      title: titleQuery,
      url: created.url ?? '',
      blocks: uiBlocks, raw_content: rawContent,
      was_empty: true, auto_filled: true,
    }
  }

  const pageId = bestPage.id as string
  const title   = extractPageTitle(bestPage)
  const url     = (bestPage.url as string) ?? ''

  // 4. Fetch blocks
  const blocksRes = await client.blocks.children.list({ block_id: pageId, page_size: 100 })
  const rawBlocks = blocksRes.results

  // 3. Check if page is empty
  const isEmpty = rawBlocks.length === 0 || rawBlocks.every(b => {
    const bAny = b as Record<string, unknown>
    const type = bAny.type as string
    const section = bAny[type] as Record<string, unknown>
    const richText = section?.rich_text as { plain_text: string }[] | undefined
    return !richText || richText.every(t => !t.plain_text.trim())
  })

  let autoFilled = false
  let finalBlocks = rawBlocks

  // 5. Auto-fill if empty
  if (isEmpty) {
    const { autoFillNotionPage } = await import('./tone-formatter')
    const sampleContent = await autoFillNotionPage(title)
    const newBlocks = mdToBlocks(sampleContent)
    await client.blocks.children.append({
      block_id: pageId,
      children: newBlocks as Parameters<typeof client.blocks.children.append>[0]['children'],
    })
    const refetch = await client.blocks.children.list({ block_id: pageId, page_size: 100 })
    finalBlocks = refetch.results
    autoFilled = true
  }

  // 6. Convert to UI blocks + raw markdown
  const uiBlocks = await blocksToUiBlocks(client, finalBlocks)
  const rawContent = uiBlocksToMarkdown(uiBlocks)

  return {
    found: true, created: false, page_id: pageId, title, url,
    blocks: uiBlocks, raw_content: rawContent,
    was_empty: isEmpty, auto_filled: autoFilled,
  }
}

// ── Shared block-conversion helpers ───────────────────────────────────────────

async function blocksToUiBlocks(client: Client, rawBlocks: object[]): Promise<NotionBlock[]> {
  const uiBlocks: NotionBlock[] = []
  let listCounter = 0

  for (const b of rawBlocks) {
    const bAny = b as Record<string, unknown>
    const type = bAny.type as string
    const section = bAny[type] as Record<string, unknown>
    const richText = section?.rich_text as { plain_text: string }[] | undefined
    const text = richText?.map(t => t.plain_text).join('') ?? ''

    if (type === 'numbered_list_item') { listCounter++ } else { listCounter = 0 }

    switch (type) {
      case 'heading_1':
      case 'heading_2':
      case 'heading_3':
        uiBlocks.push({ type: type as NotionBlock['type'], text }); break
      case 'bulleted_list_item':
        uiBlocks.push({ type: 'bulleted_list_item', text }); break
      case 'numbered_list_item':
        uiBlocks.push({ type: 'numbered_list_item', text, number: listCounter }); break
      case 'to_do':
        uiBlocks.push({ type: 'to_do', text, checked: !!(section?.checked) }); break
      case 'quote':
        uiBlocks.push({ type: 'quote', text }); break
      case 'callout':
        uiBlocks.push({ type: 'callout', text }); break
      case 'toggle':
        uiBlocks.push({ type: 'toggle', text }); break
      case 'code':
        uiBlocks.push({ type: 'code', text, language: (section?.language as string) ?? 'plain text' }); break
      case 'divider':
        uiBlocks.push({ type: 'divider', text: '' }); break
      case 'table': {
        try {
          const tableRows = await client.blocks.children.list({ block_id: bAny.id as string, page_size: 50 })
          const rows = tableRows.results.map(row => {
            const rAny = row as Record<string, unknown>
            const cells = (rAny.table_row as { cells: { plain_text: string }[][] })?.cells ?? []
            return cells.map(cell => cell.map(t => t.plain_text).join(''))
          })
          uiBlocks.push({ type: 'table', text: '', rows })
        } catch {
          uiBlocks.push({ type: 'table', text: '(table)', rows: [] })
        }
        break
      }
      default:
        if (text.trim()) uiBlocks.push({ type: 'paragraph', text })
    }
  }
  return uiBlocks
}

function uiBlocksToMarkdown(blocks: NotionBlock[]): string {
  return blocks.map(b => {
    switch (b.type) {
      case 'heading_1':          return `# ${b.text}`
      case 'heading_2':          return `## ${b.text}`
      case 'heading_3':          return `### ${b.text}`
      case 'bulleted_list_item': return `- ${b.text}`
      case 'numbered_list_item': return `${b.number ?? '1'}. ${b.text}`
      case 'to_do':              return `- [${b.checked ? 'x' : ' '}] ${b.text}`
      case 'quote':              return `> ${b.text}`
      case 'callout':            return `>> ${b.text}`
      case 'code':               return `\`\`\`${b.language ?? ''}\n${b.text}\n\`\`\``
      case 'divider':            return `---`
      case 'table':              return b.rows?.map(r => `| ${r.join(' | ')} |`).join('\n') ?? ''
      default:                   return b.text
    }
  }).join('\n\n')
}

// ── Additional workflow functions ─────────────────────────────────────────────

export async function notionGetPageBlocks(page_id: string) {
  const client = getClient()
  const res = await client.blocks.children.list({ block_id: page_id, page_size: 100 })
  return { page_id, block_count: res.results.length, blocks: res.results }
}

export async function notionAddComment(page_id: string, comment: string) {
  const client = getClient()
  // Append as a callout block since Notion comments API requires special scope
  await client.blocks.children.append({
    block_id: page_id,
    children: [{
      object: 'block', type: 'callout',
      callout: { rich_text: [{ type: 'text', text: { content: `💬 Comment: ${comment}` } }], icon: { emoji: '💬' } },
    }] as Parameters<typeof client.blocks.children.append>[0]['children'],
  })
  return { page_id, comment, status: 'comment_added' }
}

export async function notionSharePage(page_id: string) {
  const client = getClient()
  const page = await client.pages.retrieve({ page_id })
  const url = (page as { url?: string }).url ?? ''
  return { page_id, url, status: 'share_link_ready', message: `Share this link: ${url}` }
}

export async function notionSummarizePage(page_id: string, model = 'llama-3.3-70b-versatile') {
  const content = await notionGetPageContent(page_id)
  if (!content.content.trim()) return { page_id, summary: 'Page is empty.', status: 'summarized' }

  const Groq = (await import('groq-sdk')).default
  const groq = new Groq({ apiKey: process.env.GROQ_API_KEY })
  const res = await groq.chat.completions.create({
    model,
    messages: [{
      role: 'user',
      content: `Summarize this Notion page content in 3-5 key bullet points:\n\n${content.content.slice(0, 3000)}`,
    }],
    temperature: 0.3, max_tokens: 400,
  })
  const summary = res.choices[0].message.content?.trim() ?? 'Could not summarize.'
  return { page_id, summary, status: 'summarized' }
}

export async function notionRewritePage(page_id: string, style: string, model = 'llama-3.3-70b-versatile') {
  const content = await notionGetPageContent(page_id)
  const Groq = (await import('groq-sdk')).default
  const groq = new Groq({ apiKey: process.env.GROQ_API_KEY })
  const res = await groq.chat.completions.create({
    model,
    messages: [{
      role: 'user',
      content: `Rewrite the following Notion page in a "${style}" style. Keep all the key information but improve clarity and structure. Return only the rewritten markdown content.\n\n${content.content.slice(0, 3000)}`,
    }],
    temperature: 0.4, max_tokens: 2000,
  })
  const newContent = res.choices[0].message.content?.trim() ?? content.content
  await notionUpdatePageContent(page_id, newContent)
  return { page_id, style, status: 'rewritten' }
}

export async function notionMovePageToParent(page_id: string, new_parent_id: string) {
  // Notion API doesn't support moving pages directly.
  // Workaround: duplicate under new parent, then archive original.
  const client = getClient()
  const original = await client.pages.retrieve({ page_id })
  const blocks = await client.blocks.children.list({ block_id: page_id, page_size: 100 })
  const props = (original as { properties?: Record<string, unknown> }).properties ?? {}
  const titleProp = Object.values(props).find((p: unknown) => (p as { type?: string })?.type === 'title') as { title?: { plain_text: string }[] } | undefined
  const title = titleProp?.title?.[0]?.plain_text ?? 'Moved Page'

  const newPage = await client.pages.create({
    parent: { type: 'page_id', page_id: new_parent_id },
    properties: { title: { title: [{ type: 'text', text: { content: title } }] } },
    children: blocks.results.slice(0, 100) as Parameters<typeof client.pages.create>[0]['children'],
  })
  await client.pages.update({ page_id, archived: true })
  return { original_page_id: page_id, new_page_id: newPage.id, title, status: 'moved' }
}

export async function notionCreateDatabase(title: string, parent_page_id?: string) {
  const client = getClient()
  const { id: parentId } = await resolveParentPageId(client, parent_page_id)

  const res = await client.databases.create({
    parent: { type: 'page_id', page_id: parentId },
    title: [{ type: 'text', text: { content: title } }],
    properties: {
      Name:     { title: {} },
      Status:   { select: { options: [{ name: 'To Do', color: 'red' }, { name: 'In Progress', color: 'yellow' }, { name: 'Done', color: 'green' }] } },
      Priority: { select: { options: [{ name: 'High', color: 'red' }, { name: 'Medium', color: 'yellow' }, { name: 'Low', color: 'blue' }] } },
      Deadline: { date: {} },
      Notes:    { rich_text: {} },
    },
  })

  return { database_id: res.id, title, url: (res as { url?: string }).url, status: 'database_created' }
}

export async function notionAddDatabaseItem(database_id: string, item_name: string, status?: string, priority?: string, deadline?: string) {
  const client = getClient()

  const properties: Record<string, unknown> = {
    Name: { title: [{ type: 'text', text: { content: item_name } }] },
  }
  if (status)   properties['Status']   = { select: { name: status } }
  if (priority) properties['Priority'] = { select: { name: priority } }
  if (deadline) properties['Deadline'] = { date: { start: deadline } }

  const res = await client.pages.create({
    parent: { type: 'database_id', database_id },
    properties: properties as Parameters<typeof client.pages.create>[0]['properties'],
  })

  return { item_id: res.id, item_name, database_id, status: 'item_added' }
}

export async function notionUpdateDatabaseItem(page_id: string, updates: { status?: string; priority?: string; deadline?: string; name?: string }) {
  const client = getClient()
  const properties: Record<string, unknown> = {}
  if (updates.name)     properties['Name']     = { title: [{ type: 'text', text: { content: updates.name } }] }
  if (updates.status)   properties['Status']   = { select: { name: updates.status } }
  if (updates.priority) properties['Priority'] = { select: { name: updates.priority } }
  if (updates.deadline) properties['Deadline'] = { date: { start: updates.deadline } }

  await client.pages.update({
    page_id,
    properties: properties as Parameters<typeof client.pages.update>[0]['properties'],
  })
  return { page_id, updates, status: 'item_updated' }
}

export async function notionDeleteDatabaseItem(page_id: string) {
  const client = getClient()
  await client.pages.update({ page_id, archived: true })
  return { page_id, status: 'item_deleted' }
}

export async function notionFilterDatabase(database_id: string, filter_type: 'status' | 'priority', filter_value: string) {
  const client = getClient()
  const res = await client.databases.query({
    database_id,
    filter: {
      property: filter_type === 'status' ? 'Status' : 'Priority',
      select: { equals: filter_value },
    } as Parameters<typeof client.databases.query>[0]['filter'],
    page_size: 20,
  })

  const items = res.results.map(item => {
    const props = (item as { properties?: Record<string, unknown> }).properties ?? {}
    const title = Object.values(props).find((p: unknown) => (p as { type?: string })?.type === 'title') as { title?: { plain_text: string }[] } | undefined
    return {
      id: item.id,
      name: title?.title?.[0]?.plain_text ?? 'Untitled',
      url: (item as { url?: string }).url,
    }
  })

  return { database_id, filter_type, filter_value, items, count: items.length }
}

export async function notionCompleteTask(page_id: string) {
  return notionUpdateDatabaseItem(page_id, { status: 'Done' })
}

export async function notionSortDatabaseItems(database_id: string, sort_by: 'Status' | 'Priority' | 'Deadline') {
  const client = getClient()
  const res = await client.databases.query({
    database_id,
    sorts: [{ property: sort_by, direction: 'ascending' }],
    page_size: 20,
  })

  const items = res.results.map(item => {
    const props = (item as { properties?: Record<string, unknown> }).properties ?? {}
    const title = Object.values(props).find((p: unknown) => (p as { type?: string })?.type === 'title') as { title?: { plain_text: string }[] } | undefined
    return { id: item.id, name: title?.title?.[0]?.plain_text ?? 'Untitled' }
  })

  return { database_id, sorted_by: sort_by, items }
}

export async function notionCreateDailyNotes(model = 'llama-3.3-70b-versatile') {
  const today = new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
  const { autoFillNotionPage } = await import('./tone-formatter')
  const content = await autoFillNotionPage(`Daily Notes — ${today}`, model)
  return notionCreatePage(`Daily Notes — ${today}`, content)
}

export async function notionCreateMeetingNotes(title?: string, model = 'llama-3.3-70b-versatile') {
  const pageTitle = title ?? `Meeting Notes — ${new Date().toLocaleDateString('en-IN')}`
  const { autoFillNotionPage } = await import('./tone-formatter')
  const content = await autoFillNotionPage(pageTitle, model)
  return notionCreatePage(pageTitle, content)
}

export async function notionExportPageAsText(page_id: string) {
  const content = await notionGetPageContent(page_id)
  return {
    page_id,
    text: content.content,
    word_count: content.content.split(/\s+/).filter(Boolean).length,
    char_count: content.content.length,
    status: 'exported',
  }
}

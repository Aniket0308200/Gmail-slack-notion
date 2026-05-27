/**
 * POST /api/notion/archive
 * Body: { page_id, title, action: 'archive' | 'restore', url? }
 *
 * Returns:
 *   { status, page_id, title }                     — success
 *   { error, code: 'workspace_page', url? }         — workspace-root page (Notion API block)
 *   { error, code: 'api_error' }                    — other failure
 */

import { NextRequest, NextResponse } from 'next/server'
import { notionArchivePage, notionUnarchivePage } from '@/lib/notion'
import { recordDeletedPage, clearDeletedPage } from '@/lib/deleted-pages-store'

export async function POST(req: NextRequest) {
  try {
    const body = await req.json() as {
      page_id: string
      title:   string
      action:  'archive' | 'restore'
      url?:    string
    }

    const { page_id, title, action, url } = body
    if (!page_id) return NextResponse.json({ error: 'page_id required', code: 'bad_request' }, { status: 400 })

    if (action === 'restore') {
      const result = await notionUnarchivePage(page_id)
      clearDeletedPage(page_id)
      return NextResponse.json({ status: result.status, page_id, title })
    }

    // ── archive ───────────────────────────────────────────────────────────────
    try {
      const result = await notionArchivePage(page_id)
      recordDeletedPage({ page_id, title, url })
      return NextResponse.json({ status: result.status, page_id, title })
    } catch (archiveErr: unknown) {
      const e = archiveErr as { code?: string; message?: string }

      if (e?.code === 'workspace_page' || e?.message?.startsWith('WORKSPACE_PAGE')) {
        // Specific Notion limitation — tell the client so it can show a helpful UI
        return NextResponse.json(
          {
            error: 'Notion cannot delete workspace-level pages via API.',
            code:  'workspace_page',
            url,   // page URL so the client can link to it in Notion
            hint:  'Open the page in Notion and delete it from there (click ··· → Delete).',
          },
          { status: 400 },
        )
      }

      throw archiveErr  // rethrow other errors to the outer catch
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Operation failed'
    console.error('[/api/notion/archive]', msg)
    return NextResponse.json({ error: msg, code: 'api_error' }, { status: 500 })
  }
}

import { NextRequest, NextResponse } from 'next/server'
import { notionUpdatePageContent, notionUpdatePageTitle } from '@/lib/notion'

export async function POST(req: NextRequest) {
  try {
    const body = await req.json() as {
      page_id: string
      content: string        // full markdown of the updated page
      new_title?: string     // optional title rename
    }

    if (!body.page_id || !body.content) {
      return NextResponse.json({ error: 'page_id and content required' }, { status: 400 })
    }

    if (body.new_title) {
      await notionUpdatePageTitle(body.page_id, body.new_title)
    }

    const result = await notionUpdatePageContent(body.page_id, body.content)
    return NextResponse.json({ status: result.status, page_id: body.page_id })
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Save failed'
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}

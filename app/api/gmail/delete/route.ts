import { NextRequest, NextResponse } from 'next/server'
import { gmailDeleteMessage, gmailBatchDelete } from '@/lib/gmail'

export async function POST(req: NextRequest) {
  try {
    const body = await req.json() as { message_id?: string; message_ids?: string[] }
    const { message_id, message_ids } = body

    if (message_ids && Array.isArray(message_ids)) {
      if (message_ids.length === 0) {
        return NextResponse.json({ count: 0, status: 'no_ids_provided' })
      }
      const result = await gmailBatchDelete(message_ids)
      return NextResponse.json({ deleted: true, ...result })
    }

    if (!message_id) {
      return NextResponse.json({ error: 'message_id or message_ids is required' }, { status: 400 })
    }

    const result = await gmailDeleteMessage(message_id)
    return NextResponse.json({ deleted: true, ...result })
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to delete message(s) permanently'
    console.error('[/api/gmail/delete]', msg)
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}

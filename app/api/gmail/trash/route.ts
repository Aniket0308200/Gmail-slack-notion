import { NextRequest, NextResponse } from 'next/server'
import { gmailTrashMessage } from '@/lib/gmail'

export async function POST(req: NextRequest) {
  try {
    const { message_id } = await req.json() as { message_id: string }
    if (!message_id) {
      return NextResponse.json({ error: 'message_id is required' }, { status: 400 })
    }
    const result = await gmailTrashMessage(message_id)
    return NextResponse.json({ trashed: true, ...result })
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to trash message'
    console.error('[/api/gmail/trash]', msg)
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}

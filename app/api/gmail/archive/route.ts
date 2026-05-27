import { NextRequest, NextResponse } from 'next/server'
import { gmailArchiveMessage } from '@/lib/gmail'

export async function POST(req: NextRequest) {
  try {
    const { message_id } = await req.json() as { message_id: string }
    if (!message_id) {
      return NextResponse.json({ error: 'message_id is required' }, { status: 400 })
    }

    const result = await gmailArchiveMessage(message_id)
    return NextResponse.json({ archived: true, ...result })
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to archive email'
    console.error('[/api/gmail/archive]', msg)
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}

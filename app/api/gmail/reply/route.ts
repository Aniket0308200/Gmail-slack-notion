import { NextRequest, NextResponse } from 'next/server'
import { gmailReplyEmail } from '@/lib/gmail'

export async function POST(req: NextRequest) {
  try {
    const { message_id, body } = await req.json() as { message_id: string; body: string }
    if (!message_id || !body) {
      return NextResponse.json({ error: 'message_id and body are required' }, { status: 400 })
    }

    const result = await gmailReplyEmail(message_id, body)
    return NextResponse.json({ replied: true, ...result })
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to reply to email'
    console.error('[/api/gmail/reply]', msg)
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}

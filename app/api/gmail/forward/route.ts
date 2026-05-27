import { NextRequest, NextResponse } from 'next/server'
import { gmailForwardEmail } from '@/lib/gmail'

export async function POST(req: NextRequest) {
  try {
    const { message_id, to, note } = await req.json() as { message_id: string; to: string; note?: string }
    if (!message_id || !to) {
      return NextResponse.json({ error: 'message_id and to recipient address are required' }, { status: 400 })
    }

    const result = await gmailForwardEmail(message_id, to, note)
    return NextResponse.json({ forwarded: true, ...result })
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to forward email'
    console.error('[/api/gmail/forward]', msg)
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}

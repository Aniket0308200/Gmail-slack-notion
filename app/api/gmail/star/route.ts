import { NextRequest, NextResponse } from 'next/server'
import { gmailStarMessage, gmailUnstarMessage } from '@/lib/gmail'

export async function POST(req: NextRequest) {
  try {
    const { message_id, action } = await req.json() as { message_id: string; action: 'star' | 'unstar' }
    if (!message_id) {
      return NextResponse.json({ error: 'message_id is required' }, { status: 400 })
    }

    if (action === 'unstar') {
      const result = await gmailUnstarMessage(message_id)
      return NextResponse.json({ starred: false, ...result })
    } else {
      const result = await gmailStarMessage(message_id)
      return NextResponse.json({ starred: true, ...result })
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to toggle star'
    console.error('[/api/gmail/star]', msg)
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}

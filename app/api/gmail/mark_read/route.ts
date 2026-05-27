import { NextRequest, NextResponse } from 'next/server'
import { gmailMarkAsRead, gmailMarkAsUnread } from '@/lib/gmail'

export async function POST(req: NextRequest) {
  try {
    const { message_id, action } = await req.json() as { message_id: string; action: 'read' | 'unread' }
    if (!message_id) {
      return NextResponse.json({ error: 'message_id is required' }, { status: 400 })
    }

    if (action === 'unread') {
      const result = await gmailMarkAsUnread([message_id])
      return NextResponse.json({ read: false, ...result })
    } else {
      const result = await gmailMarkAsRead([message_id])
      return NextResponse.json({ read: true, ...result })
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to mark read state'
    console.error('[/api/gmail/mark_read]', msg)
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}

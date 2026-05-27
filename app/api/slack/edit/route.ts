import { NextRequest, NextResponse } from 'next/server'
import { slackUpdateMessage, slackRenameChannel } from '@/lib/slack'

export async function POST(req: NextRequest) {
  try {
    const { action, channel, ts, text } = await req.json() as {
      action?: 'rename_channel'
      channel: string
      ts?: string
      text: string
    }

    if (!channel) return NextResponse.json({ error: 'channel is required' }, { status: 400 })
    if (!text?.trim()) return NextResponse.json({ error: 'text cannot be empty' }, { status: 400 })

    if (action === 'rename_channel') {
      console.log('[/api/slack/edit] rename channel:', channel, 'to:', text)
      const result = await slackRenameChannel(channel, text.trim())
      return NextResponse.json({ updated: true, ...result, new_text: result.new_name })
    }

    if (!ts)      return NextResponse.json({ error: 'ts (message timestamp) is required' }, { status: 400 })

    console.log('[/api/slack/edit] channel:', channel, 'ts:', ts)

    const result = await slackUpdateMessage(channel, ts, text.trim())
    return NextResponse.json({ updated: true, ...result, new_text: text.trim() })
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Edit failed'
    console.error('[/api/slack/edit]', msg)
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}

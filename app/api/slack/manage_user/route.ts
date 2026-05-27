import { NextRequest, NextResponse } from 'next/server'
import { slackAddUserToChannel, slackKickUserFromChannel } from '@/lib/slack'

export async function POST(req: NextRequest) {
  try {
    const body = await req.json() as { action: 'add' | 'remove'; channel: string; user: string }
    const { action, channel, user } = body

    if (!channel) return NextResponse.json({ error: 'channel is required' }, { status: 400 })
    if (!user) return NextResponse.json({ error: 'user is required' }, { status: 400 })

    console.log(`[/api/slack/manage_user] action: ${action} | channel: ${channel} | user: ${user}`)

    let result: Record<string, unknown> = {}

    if (action === 'add') {
      result = await slackAddUserToChannel(channel, user)
      result.message = `User @${user} added to channel.`
    } else if (action === 'remove') {
      result = await slackKickUserFromChannel(channel, user)
      result.message = `User @${user} removed from channel.`
    } else {
      return NextResponse.json({ error: `Unknown action: ${action}` }, { status: 400 })
    }

    return NextResponse.json({ status: 'ok', ...result })
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Action failed'
    console.error('[/api/slack/manage_user]', msg)
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}

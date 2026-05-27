import { NextRequest, NextResponse } from 'next/server'
import {
  slackDeleteSingleMessage,
  slackDeleteLastMessages,
  slackDeleteByKeyword,
  slackDeleteByUser,
  slackDeleteReaction,
  slackDeleteAllReactions,
  slackDeletePin,
  slackDeleteFile,
  slackDeleteFiles,
  slackDeleteReminder,
  slackDeleteScheduledMessage,
  slackDeleteChannel,
  slackKickUserFromChannel,
  slackListReminders,
  slackListScheduledMessages,
  slackGetPinnedMessages,
  slackFindChannel,
} from '@/lib/slack'

export async function POST(req: NextRequest) {
  try {
    const body = await req.json() as { action: string; params: Record<string, string | number> }
    const { action, params } = body

    if (!action) return NextResponse.json({ error: 'action is required' }, { status: 400 })

    console.log('[/api/slack/delete] action:', action, '| params:', JSON.stringify(params))

    let result: Record<string, unknown> = {}

    switch (action) {

      // ── Messages ────────────────────────────────────────────────────────────
      case 'delete_single_message': {
        const channel = String(params.channel ?? '')
        const ts      = String(params.ts      ?? '')
        if (!channel) return NextResponse.json({ error: 'channel is required for delete_single_message' }, { status: 400 })
        if (!ts)      return NextResponse.json({ error: 'ts (message timestamp) is required for delete_single_message' }, { status: 400 })
        result = await slackDeleteSingleMessage(channel, ts)
        result.message = `Message deleted from Slack.`
        break
      }

      case 'delete_last_messages': {
        const count = typeof params.count === 'number' ? params.count : parseInt(String(params.count ?? '1'))
        result = await slackDeleteLastMessages(String(params.channel), count)
        result.message = `Deleted ${(result as {deleted?:number}).deleted ?? 0} message(s).`
        break
      }

      case 'delete_by_keyword':
        result = await slackDeleteByKeyword(String(params.channel), String(params.keyword))
        result.message = `Deleted ${(result as {deleted?:number}).deleted ?? 0} message(s) matching "${params.keyword}".`
        break

      case 'delete_by_user':
        result = await slackDeleteByUser(String(params.channel), String(params.username))
        result.message = `Deleted ${(result as {deleted?:number}).deleted ?? 0} message(s) from @${params.username}.`
        break

      // ── Reactions ───────────────────────────────────────────────────────────
      case 'delete_reaction':
        result = await slackDeleteReaction(String(params.channel), String(params.ts), String(params.emoji))
        result.message = `Reaction :${params.emoji}: removed.`
        break

      case 'delete_all_reactions':
        result = await slackDeleteAllReactions(String(params.channel), String(params.ts))
        result.message = `Removed ${(result as {removed?:number}).removed ?? 0} reaction(s).`
        break

      // ── Pins ────────────────────────────────────────────────────────────────
      case 'delete_pin': {
        // Unpin all pinned messages in a channel
        const pins = await slackGetPinnedMessages(String(params.channel))
        const pinItems = pins.pins as Array<Record<string,unknown>>
        let removedPins = 0
        for (const p of pinItems) {
          const msg = p.message as Record<string,unknown> ?? {}
          if (msg.ts) {
            try { await slackDeletePin(String(params.channel), String(msg.ts)); removedPins++ } catch { /* skip */ }
          }
        }
        result = { removed: removedPins, message: `Removed ${removedPins} pin(s) from channel.` }
        break
      }

      // ── Files ───────────────────────────────────────────────────────────────
      case 'delete_file':
        result = await slackDeleteFile(String(params.file_id))
        result.message = 'File deleted.'
        break

      case 'delete_files': {
        const ft = params.file_type === 'all' ? undefined : String(params.file_type)
        result = await slackDeleteFiles(ft, 10)
        result.message = `Deleted ${(result as {deleted?:number}).deleted ?? 0} file(s).`
        break
      }

      // ── Reminders ───────────────────────────────────────────────────────────
      case 'delete_reminder':
        result = await slackDeleteReminder(String(params.reminder_id))
        result.message = 'Reminder deleted.'
        break

      case 'delete_all_reminders': {
        const reminders = await slackListReminders()
        let deletedR = 0
        for (const r of reminders.reminders) {
          try { await slackDeleteReminder(r.id); deletedR++ } catch { /* skip */ }
        }
        result = { deleted: deletedR, message: `Deleted ${deletedR} reminder(s).` }
        break
      }

      // ── Scheduled messages ──────────────────────────────────────────────────
      case 'delete_scheduled_message':
        result = await slackDeleteScheduledMessage(String(params.channel), String(params.scheduled_message_id))
        result.message = 'Scheduled message cancelled.'
        break

      case 'delete_all_scheduled': {
        const scheduled = await slackListScheduledMessages()
        let deletedS = 0
        for (const m of scheduled.messages) {
          try { await slackDeleteScheduledMessage(m.channel_id, m.id); deletedS++ } catch { /* skip */ }
        }
        result = { deleted: deletedS, message: `Cancelled ${deletedS} scheduled message(s).` }
        break
      }

      // ── Channel ─────────────────────────────────────────────────────────────
      case 'delete_channel': {
        let channelId = String(params.channel_id)
        if (!channelId.startsWith('C')) {
          const found = await slackFindChannel(channelId)
          if (found.found) channelId = found.id!
        }
        result = await slackDeleteChannel(channelId)
        result.message = `Channel archived (Slack does not allow permanent channel deletion via API).`
        break
      }

      // ── User from channel ───────────────────────────────────────────────────
      case 'kick_user_from_channel':
        result = await slackKickUserFromChannel(String(params.channel_id), String(params.user_id))
        result.message = `User removed from channel.`
        break

      default:
        return NextResponse.json({ error: `Unknown delete action: ${action}` }, { status: 400 })
    }

    return NextResponse.json({ status: 'ok', ...result })
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Delete failed'
    console.error('[/api/slack/delete]', msg)
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}

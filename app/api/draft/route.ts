/**
 * /api/draft — confirm or reject a pending draft action
 *
 * POST {
 *   action:        'confirm' | 'reject'
 *   draft_id:      string
 *   edited_content?: string           (user-edited content from textarea)
 *   inline_draft?: AnyDraft           (full draft object, fallback if store is cleared)
 * }
 *
 * The inline_draft fallback ensures this works even after a server hot-reload
 * clears the in-memory draft store.
 */

import { NextRequest, NextResponse } from 'next/server'
import { gmailSendEmail } from '@/lib/gmail'
import { slackSendMessage, slackCreateDM } from '@/lib/slack'
import { notionUpdatePageContent } from '@/lib/notion'
import { getDraft, deleteDraft } from '@/lib/draft-store'
import type { AnyDraft } from '@/components/DraftConfirmCard'

export async function POST(req: NextRequest) {
  try {
    const body = await req.json() as {
      action: 'confirm' | 'reject'
      draft_id: string
      edited_content?: string
      inline_draft?: AnyDraft          // self-contained fallback
    }

    const { action, draft_id, edited_content, inline_draft } = body

    // Resolve draft from store OR from inline payload (hot-reload safe)
    const draft: AnyDraft | undefined = getDraft(draft_id) ?? inline_draft

    if (!draft) {
      return NextResponse.json(
        { error: 'Draft not found. Please re-send the edit command and try again.' },
        { status: 404 },
      )
    }

    if (action === 'reject') {
      deleteDraft(draft_id)
      return NextResponse.json({ status: 'rejected', message: 'Draft discarded — no changes made.' })
    }

    // ── Confirm: execute the real action ──────────────────────────────────────
    let result: Record<string, unknown> = {}

    if (draft.kind === 'gmail') {
      const emailBody = (edited_content && edited_content.trim()) ? edited_content : draft.body
      if (!emailBody?.trim()) {
        return NextResponse.json({ error: 'Email body is empty. Please add content before sending.' }, { status: 400 })
      }
      const res = await gmailSendEmail(draft.to, draft.subject, emailBody)
      result = {
        message_id: res.message_id,
        status:     'sent',
        to:         draft.to,
        subject:    draft.subject,
        link:       `https://mail.google.com/mail/u/0/#sent/${res.message_id}`,
        link_label: `View sent email`,
      }
    }

    if (draft.kind === 'slack') {
      const text = (edited_content && edited_content.trim()) ? edited_content : draft.text

      // Determine recipients: use draft.recipients if present, else fall back to single channel
      type Recipient = { id: string; name: string; is_dm: boolean }
      const recipients: Recipient[] = (draft.recipients && draft.recipients.length > 0)
        ? draft.recipients as Recipient[]
        : [{ id: draft.channel, name: draft.display_name ?? draft.channel, is_dm: draft.is_dm ?? false }]

      // Send to ALL recipients simultaneously
      const sendResults = await Promise.allSettled(
        recipients.map(async (r) => {
          if (r.is_dm || r.id.startsWith('U') || r.id.startsWith('W') || r.id.startsWith('D')) {
            // DM — open conversation then post
            if (r.id.startsWith('U') || r.id.startsWith('W')) {
              return slackCreateDM(r.id, text)
            }
            return slackSendMessage(r.id, text) // already a DM channel id (D...)
          }
          return slackSendMessage(r.id, text)
        })
      )

      // Build per-recipient delivery report
      const delivered: string[] = []
      const failed:    string[] = []
      const links:     string[] = []

      sendResults.forEach((res, i) => {
        const r = recipients[i]
        if (res.status === 'fulfilled') {
          const sendRes = res.value as { message_ts?: string; channel?: string; status: string }
          const ch = String(sendRes.channel ?? r.id)
          const ts = String(sendRes.message_ts ?? '').replace('.', '')
          delivered.push(r.name)
          links.push(`https://slack.com/archives/${ch}/p${ts}`)
        } else {
          failed.push(r.name)
        }
      })

      result = {
        status:    delivered.length > 0 ? 'sent' : 'failed',
        delivered,
        failed,
        total:     recipients.length,
        // For the card link — first successful recipient
        link:      links[0] ?? '',
        link_label: delivered.length === 1
          ? `View in ${delivered[0]}`
          : delivered.length > 1
          ? `Sent to ${delivered.length} recipient(s)`
          : 'Send failed',
        // Surface delivery detail
        message: delivered.length === recipients.length
          ? `✅ Sent to ${delivered.join(', ')}`
          : delivered.length > 0
          ? `✅ Sent to: ${delivered.join(', ')}${failed.length > 0 ? `\n❌ Failed: ${failed.join(', ')}` : ''}`
          : `❌ Failed to send to all recipients.`,
      }
    }

    if (draft.kind === 'notion_edit') {
      const content = edited_content ?? draft.new_content
      const res = await notionUpdatePageContent(draft.page_id, content)
      result = {
        page_id:    draft.page_id,
        status:     res.status,
        link_label: `View "${draft.page_title}"`,
        // Notion URL pattern — direct link using page_id (no dashes)
        link: `https://www.notion.so/${draft.page_id.replace(/-/g, '')}`,
      }
    }

    deleteDraft(draft_id)

    return NextResponse.json({ status: 'confirmed', result })
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Draft execution failed'
    console.error('[/api/draft] Error:', msg)
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}

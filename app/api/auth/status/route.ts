import { NextResponse } from 'next/server'
import { getTools, updateTool } from '@/lib/memory'
import { isGmailConnected, gmailGetMyEmail } from '@/lib/gmail'
import { isSlackConnected } from '@/lib/slack'
import { isNotionConnected } from '@/lib/notion'

// Wrap a promise with a hard timeout so a slow external API never blocks the UI
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`Timed out after ${ms}ms`)), ms)
    ),
  ])
}

export async function GET() {
  try {
    const gmailConnected   = isGmailConnected()
    const slackConnected   = isSlackConnected()
    const notionConnected  = isNotionConnected()

    const tools = getTools()

    // Only fetch the Gmail address if it is not already cached in tools.json.
    // Wrap in a 5-second timeout so a slow/unreachable Google API never hangs the page.
    let gmailEmail = tools.gmail.metadata?.email ?? ''
    if (gmailConnected && !gmailEmail) {
      try {
        gmailEmail = await withTimeout(gmailGetMyEmail(), 5000)
      } catch {
        // Non-fatal — we just won't show the email address this time
      }
    }

    // Sync connection state back to tools.json
    if (tools.gmail.connected !== gmailConnected || tools.gmail.metadata?.email !== gmailEmail) {
      updateTool('gmail', { connected: gmailConnected, metadata: gmailConnected ? { email: gmailEmail } : {} })
    }
    if (tools.slack.connected !== slackConnected) {
      updateTool('slack', { connected: slackConnected })
    }
    if (tools.notion.connected !== notionConnected) {
      updateTool('notion', { connected: notionConnected })
    }

    return NextResponse.json({
      gmail:  { connected: gmailConnected,  metadata: gmailConnected  ? { email: gmailEmail }              : {} },
      slack:  { connected: slackConnected,  metadata: slackConnected  ? tools.slack.metadata               : {} },
      notion: { connected: notionConnected, metadata: notionConnected ? tools.notion.metadata              : {} },
    })
  } catch {
    return NextResponse.json({
      gmail:  { connected: false, metadata: {} },
      slack:  { connected: false, metadata: {} },
      notion: { connected: false, metadata: {} },
    })
  }
}


import { NextResponse } from 'next/server'
import { getSlackAuthUrl } from '@/lib/slack'

export async function GET() {
  try {
    const url = getSlackAuthUrl()
    return NextResponse.redirect(url)
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to generate Slack auth URL'
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}

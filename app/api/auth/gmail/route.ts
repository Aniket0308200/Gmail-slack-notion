import { NextResponse } from 'next/server'
import { getAuthUrl } from '@/lib/gmail'

export async function GET() {
  try {
    const url = getAuthUrl()
    return NextResponse.redirect(url)
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to generate Gmail auth URL'
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}

import { NextResponse } from 'next/server'
import { getNotionAuthUrl } from '@/lib/notion'

export async function GET() {
  try {
    const url = getNotionAuthUrl()
    return NextResponse.redirect(url)
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to generate Notion auth URL'
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}

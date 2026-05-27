import { NextRequest, NextResponse } from 'next/server'
import { disconnectTool } from '@/lib/memory'
import fs from 'fs'
import path from 'path'

const credFiles: Record<string, string> = {
  gmail: 'gmail_token.json',
  slack: 'slack_credentials.json',
  notion: 'notion_credentials.json',
}

export async function POST(req: NextRequest) {
  const { tool } = await req.json() as { tool: 'gmail' | 'slack' | 'notion' }
  if (!credFiles[tool]) return NextResponse.json({ error: 'Unknown tool' }, { status: 400 })

  disconnectTool(tool)
  const p = path.join(process.cwd(), 'credentials', credFiles[tool])
  if (fs.existsSync(p)) fs.unlinkSync(p)
  return NextResponse.json({ success: true })
}

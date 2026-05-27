import { NextRequest, NextResponse } from 'next/server'
import { exchangeNotionCode } from '@/lib/notion'

export async function GET(req: NextRequest) {
  const code = req.nextUrl.searchParams.get('code')
  const error = req.nextUrl.searchParams.get('error')

  if (error) {
    return NextResponse.redirect(new URL(`/?auth=notion&status=error&msg=${encodeURIComponent(error)}`, req.url))
  }
  if (!code) {
    return NextResponse.redirect(new URL('/?auth=notion&status=error&msg=no_code', req.url))
  }

  try {
    const creds = await exchangeNotionCode(code)
    const workspace = encodeURIComponent(creds.workspace_name)
    return NextResponse.redirect(new URL(`/?auth=notion&status=success&workspace=${workspace}`, req.url))
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Token exchange failed'
    return NextResponse.redirect(new URL(`/?auth=notion&status=error&msg=${encodeURIComponent(msg)}`, req.url))
  }
}

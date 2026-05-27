import { NextRequest, NextResponse } from 'next/server'
import { exchangeSlackCode } from '@/lib/slack'

export async function GET(req: NextRequest) {
  const code = req.nextUrl.searchParams.get('code')
  const error = req.nextUrl.searchParams.get('error')

  if (error) {
    return NextResponse.redirect(new URL(`/?auth=slack&status=error&msg=${encodeURIComponent(error)}`, req.url))
  }
  if (!code) {
    return NextResponse.redirect(new URL('/?auth=slack&status=error&msg=no_code', req.url))
  }

  try {
    const creds = await exchangeSlackCode(code)
    const workspace = encodeURIComponent(creds.workspace)
    return NextResponse.redirect(new URL(`/?auth=slack&status=success&workspace=${workspace}`, req.url))
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Token exchange failed'
    return NextResponse.redirect(new URL(`/?auth=slack&status=error&msg=${encodeURIComponent(msg)}`, req.url))
  }
}

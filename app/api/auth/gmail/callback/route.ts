import { NextRequest, NextResponse } from 'next/server'
import { exchangeCode } from '@/lib/gmail'

export async function GET(req: NextRequest) {
  const code = req.nextUrl.searchParams.get('code')
  const error = req.nextUrl.searchParams.get('error')

  if (error) {
    return NextResponse.redirect(new URL(`/?auth=gmail&status=error&msg=${encodeURIComponent(error)}`, req.url))
  }
  if (!code) {
    return NextResponse.redirect(new URL('/?auth=gmail&status=error&msg=no_code', req.url))
  }

  try {
    const token = await exchangeCode(code)
    const email = encodeURIComponent(token.email ?? 'connected')
    return NextResponse.redirect(new URL(`/?auth=gmail&status=success&email=${email}`, req.url))
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Token exchange failed'
    return NextResponse.redirect(new URL(`/?auth=gmail&status=error&msg=${encodeURIComponent(msg)}`, req.url))
  }
}

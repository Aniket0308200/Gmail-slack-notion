import { google } from 'googleapis'
import { readCreds, writeCreds, updateTool } from './memory'

const SCOPES = [
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/gmail.compose',
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.modify',
  'https://www.googleapis.com/auth/userinfo.email',
]

interface GmailToken {
  access_token: string
  refresh_token: string
  token_type: string
  expiry_date: number
  email?: string
}

export function getOAuth2Client() {
  return new google.auth.OAuth2(
    process.env.GMAIL_CLIENT_ID!,
    process.env.GMAIL_CLIENT_SECRET!,
    process.env.GMAIL_REDIRECT_URI!
  )
}

export function getAuthUrl(): string {
  const client = getOAuth2Client()
  return client.generateAuthUrl({
    access_type: 'offline',
    scope: SCOPES,
    prompt: 'consent',
  })
}

export async function exchangeCode(code: string): Promise<GmailToken> {
  const client = getOAuth2Client()
  const { tokens } = await client.getToken(code)
  client.setCredentials(tokens)

  // fetch user email for display
  const oauth2 = google.oauth2({ version: 'v2', auth: client })
  const { data } = await oauth2.userinfo.get()
  const tokenWithEmail: GmailToken = { ...tokens, email: data.email ?? undefined } as GmailToken

  writeCreds('gmail_token.json', tokenWithEmail)
  updateTool('gmail', {
    connected: true,
    connected_at: new Date().toISOString(),
    metadata: { email: data.email ?? '' },
  })
  return tokenWithEmail
}

function getAuthenticatedClient() {
  const token = readCreds<GmailToken | null>('gmail_token.json', null)
  if (!token) throw new Error('Gmail not authenticated')
  const client = getOAuth2Client()
  client.setCredentials(token)
  return client
}

function makeRawEmail(to: string, subject: string, body: string, cc?: string): string {
  // Build headers first, filter only nulls (not empty strings)
  const headers = [
    `To: ${to}`,
    cc ? `Cc: ${cc}` : null,
    `Subject: ${subject}`,
    'Content-Type: text/plain; charset=utf-8',
    'MIME-Version: 1.0',
  ].filter((l): l is string => l !== null)

  // RFC-2822 requires a blank line between headers and body
  const raw = [...headers, '', body].join('\r\n')
  return Buffer.from(raw).toString('base64url')
}

export async function gmailSendEmail(to: string, subject: string, body: string, cc?: string) {
  const auth = getAuthenticatedClient()
  const gmail = google.gmail({ version: 'v1', auth })
  const raw = makeRawEmail(to, subject, body, cc)
  const res = await gmail.users.messages.send({ userId: 'me', requestBody: { raw } })
  return { message_id: res.data.id, thread_id: res.data.threadId, status: 'sent' }
}

export async function gmailCreateDraft(to: string, subject: string, body: string) {
  const auth = getAuthenticatedClient()
  const gmail = google.gmail({ version: 'v1', auth })
  const raw = makeRawEmail(to, subject, body)
  const res = await gmail.users.drafts.create({ userId: 'me', requestBody: { message: { raw } } })
  return { draft_id: res.data.id, status: 'draft_created' }
}

export async function gmailListMessages(folder: string = 'inbox', max: number = 10) {
  const labelMap: Record<string, string> = {
    inbox: 'INBOX',
    sent: 'SENT',
    drafts: 'DRAFT',
    unread: 'UNREAD',
    starred: 'STARRED',
    trash: 'TRASH',
  }
  const auth = getAuthenticatedClient()
  const gmail = google.gmail({ version: 'v1', auth })
  const labelIds = labelMap[folder.toLowerCase()] ? [labelMap[folder.toLowerCase()]] : ['INBOX']
  const res = await gmail.users.messages.list({ userId: 'me', labelIds, maxResults: max })

  const messages = await Promise.all(
    (res.data.messages || []).map(async m => {
      const msg = await gmail.users.messages.get({ userId: 'me', id: m.id!, format: 'metadata', metadataHeaders: ['From', 'Subject', 'Date'] })
      const headers = msg.data.payload?.headers || []
      const h = (name: string) => headers.find(h => h.name === name)?.value ?? ''
      return { id: m.id, from: h('From'), subject: h('Subject'), date: h('Date'), snippet: msg.data.snippet }
    })
  )
  return { messages, count: messages.length, folder }
}

export async function gmailSearchMessages(query: string, max: number = 10) {
  const auth = getAuthenticatedClient()
  const gmail = google.gmail({ version: 'v1', auth })
  const res = await gmail.users.messages.list({ userId: 'me', q: query, maxResults: max })

  const messages = await Promise.all(
    (res.data.messages || []).map(async m => {
      const msg = await gmail.users.messages.get({ userId: 'me', id: m.id!, format: 'metadata', metadataHeaders: ['From', 'Subject', 'Date'] })
      const headers = msg.data.payload?.headers || []
      const h = (name: string) => headers.find(h => h.name === name)?.value ?? ''
      return { id: m.id, from: h('From'), subject: h('Subject'), date: h('Date'), snippet: msg.data.snippet }
    })
  )
  return { messages, count: messages.length, query }
}

export async function gmailReadMessage(message_id: string) {
  const auth = getAuthenticatedClient()
  const gmail = google.gmail({ version: 'v1', auth })
  const msg = await gmail.users.messages.get({ userId: 'me', id: message_id, format: 'full' })
  const headers = msg.data.payload?.headers || []
  const h = (name: string) => headers.find(h => h.name === name)?.value ?? ''

  let body = ''
  const parts = msg.data.payload?.parts || []
  const textPart = parts.find(p => p.mimeType === 'text/plain')
  if (textPart?.body?.data) {
    body = Buffer.from(textPart.body.data, 'base64').toString()
  } else if (msg.data.payload?.body?.data) {
    body = Buffer.from(msg.data.payload.body.data, 'base64').toString()
  }

  return {
    id: message_id,
    from: h('From'),
    to: h('To'),
    subject: h('Subject'),
    date: h('Date'),
    body: body.slice(0, 3000),
  }
}

export async function gmailTrashMessage(message_id: string) {
  const auth = getAuthenticatedClient()
  const gmail = google.gmail({ version: 'v1', auth })
  await gmail.users.messages.trash({ userId: 'me', id: message_id })
  return { message_id, status: 'trashed' }
}

export async function gmailDeleteMessage(message_id: string) {
  const auth = getAuthenticatedClient()
  const gmail = google.gmail({ version: 'v1', auth })
  await gmail.users.messages.delete({ userId: 'me', id: message_id })
  return { message_id, status: 'permanently_deleted' }
}

export async function gmailGetMyEmail(): Promise<string> {
  const auth = getAuthenticatedClient()
  const gmail = google.gmail({ version: 'v1', auth })
  const profile = await gmail.users.getProfile({ userId: 'me' })
  return profile.data.emailAddress ?? ''
}

export function isGmailConnected(): boolean {
  const token = readCreds<GmailToken | null>('gmail_token.json', null)
  return token !== null && !!token.access_token
}

// ── Reply to an email ─────────────────────────────────────────────────────────

export async function gmailReplyEmail(message_id: string, body: string) {
  const auth = getAuthenticatedClient()
  const gmail = google.gmail({ version: 'v1', auth })

  // Fetch original to get thread ID + headers
  const original = await gmail.users.messages.get({ userId: 'me', id: message_id, format: 'metadata', metadataHeaders: ['Subject', 'From', 'To', 'Message-ID', 'References'] })
  const headers = original.data.payload?.headers ?? []
  const h = (n: string) => headers.find(hh => hh.name?.toLowerCase() === n.toLowerCase())?.value ?? ''

  const originalFrom  = h('From')
  const originalSubject = h('Subject')
  const messageId     = h('Message-ID')
  const references    = h('References')
  const threadId      = original.data.threadId ?? undefined

  // RFC-2822 reply email
  const replyTo   = originalFrom.match(/<([^>]+)>/)?.[1] ?? originalFrom
  const subject   = originalSubject.startsWith('Re:') ? originalSubject : `Re: ${originalSubject}`
  const refStr    = references ? `${references} ${messageId}` : messageId

  const lines = [
    `To: ${replyTo}`,
    `Subject: ${subject}`,
    `In-Reply-To: ${messageId}`,
    `References: ${refStr}`,
    'Content-Type: text/plain; charset=utf-8',
    'MIME-Version: 1.0',
    '',
    body,
  ].join('\r\n')

  const raw = Buffer.from(lines).toString('base64url')
  const res = await gmail.users.messages.send({ userId: 'me', requestBody: { raw, threadId } })
  return { message_id: res.data.id, thread_id: res.data.threadId, reply_to: replyTo, subject, status: 'replied' }
}

// ── Forward an email ──────────────────────────────────────────────────────────

export async function gmailForwardEmail(message_id: string, to: string, note?: string) {
  const auth = getAuthenticatedClient()
  const gmail = google.gmail({ version: 'v1', auth })

  const original = await gmail.users.messages.get({ userId: 'me', id: message_id, format: 'full' })
  const headers  = original.data.payload?.headers ?? []
  const h = (n: string) => headers.find(hh => hh.name?.toLowerCase() === n.toLowerCase())?.value ?? ''

  const origFrom    = h('From')
  const origDate    = h('Date')
  const origSubject = h('Subject')
  const origTo      = h('To')

  // Extract body text
  let origBody = ''
  const parts = original.data.payload?.parts ?? []
  const textPart = parts.find(p => p.mimeType === 'text/plain')
  if (textPart?.body?.data) {
    origBody = Buffer.from(textPart.body.data, 'base64').toString()
  } else if (original.data.payload?.body?.data) {
    origBody = Buffer.from(original.data.payload.body.data, 'base64').toString()
  }

  const forwardSubject = origSubject.startsWith('Fwd:') ? origSubject : `Fwd: ${origSubject}`
  const forwardBody = [
    note ?? '',
    '',
    '---------- Forwarded message ----------',
    `From: ${origFrom}`,
    `Date: ${origDate}`,
    `Subject: ${origSubject}`,
    `To: ${origTo}`,
    '',
    origBody.slice(0, 2000),
  ].join('\n')

  const lines = [
    `To: ${to}`,
    `Subject: ${forwardSubject}`,
    'Content-Type: text/plain; charset=utf-8',
    'MIME-Version: 1.0',
    '',
    forwardBody,
  ].join('\r\n')

  const raw = Buffer.from(lines).toString('base64url')
  const res = await gmail.users.messages.send({ userId: 'me', requestBody: { raw } })
  return { message_id: res.data.id, forwarded_to: to, subject: forwardSubject, status: 'forwarded' }
}

// ── Archive (remove from INBOX, keep in All Mail) ─────────────────────────────

export async function gmailArchiveMessage(message_id: string) {
  const auth = getAuthenticatedClient()
  const gmail = google.gmail({ version: 'v1', auth })
  await gmail.users.messages.modify({ userId: 'me', id: message_id, requestBody: { removeLabelIds: ['INBOX'] } })
  return { message_id, status: 'archived' }
}

// ── Star / unstar ─────────────────────────────────────────────────────────────

export async function gmailStarMessage(message_id: string) {
  const auth = getAuthenticatedClient()
  const gmail = google.gmail({ version: 'v1', auth })
  await gmail.users.messages.modify({ userId: 'me', id: message_id, requestBody: { addLabelIds: ['STARRED'] } })
  return { message_id, status: 'starred' }
}

export async function gmailUnstarMessage(message_id: string) {
  const auth = getAuthenticatedClient()
  const gmail = google.gmail({ version: 'v1', auth })
  await gmail.users.messages.modify({ userId: 'me', id: message_id, requestBody: { removeLabelIds: ['STARRED'] } })
  return { message_id, status: 'unstarred' }
}

// ── Mark as read / unread ─────────────────────────────────────────────────────

export async function gmailMarkAsRead(message_ids: string[]) {
  const auth = getAuthenticatedClient()
  const gmail = google.gmail({ version: 'v1', auth })
  await Promise.all(
    message_ids.map(id => gmail.users.messages.modify({ userId: 'me', id, requestBody: { removeLabelIds: ['UNREAD'] } }))
  )
  return { message_ids, count: message_ids.length, status: 'marked_read' }
}

export async function gmailMarkAsUnread(message_ids: string[]) {
  const auth = getAuthenticatedClient()
  const gmail = google.gmail({ version: 'v1', auth })
  await Promise.all(
    message_ids.map(id => gmail.users.messages.modify({ userId: 'me', id, requestBody: { addLabelIds: ['UNREAD'] } }))
  )
  return { message_ids, count: message_ids.length, status: 'marked_unread' }
}

// ── Find contact email from sent history ──────────────────────────────────────

export async function gmailFindContact(name: string) {
  const auth = getAuthenticatedClient()
  const gmail = google.gmail({ version: 'v1', auth })

  // Search sent emails that mention the name
  const res = await gmail.users.messages.list({ userId: 'me', q: `to:${name} OR subject:${name}`, maxResults: 10, labelIds: ['SENT'] })
  const msgIds = res.data.messages ?? []

  for (const { id } of msgIds) {
    const msg = await gmail.users.messages.get({ userId: 'me', id: id!, format: 'metadata', metadataHeaders: ['To', 'From'] })
    const toHeader = msg.data.payload?.headers?.find(h => h.name?.toLowerCase() === 'to')?.value ?? ''
    // Extract email from "Name <email@domain>"
    const emailMatch = toHeader.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g)
    if (emailMatch) {
      const found = emailMatch.find(e => !e.includes('me') && !e.includes('myself'))
      if (found) return { name, email: found, status: 'found', source: 'sent_history' }
    }
  }

  // Also try to search all mail
  const res2 = await gmail.users.messages.list({ userId: 'me', q: `from:${name}`, maxResults: 5 })
  const msg2Ids = res2.data.messages ?? []
  for (const { id } of msg2Ids) {
    const msg = await gmail.users.messages.get({ userId: 'me', id: id!, format: 'metadata', metadataHeaders: ['From'] })
    const fromHeader = msg.data.payload?.headers?.find(h => h.name?.toLowerCase() === 'from')?.value ?? ''
    const emailMatch = fromHeader.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g)
    if (emailMatch?.[0]) return { name, email: emailMatch[0], status: 'found', source: 'inbox_history' }
  }

  return { name, email: null, status: 'not_found', message: `No email found for "${name}" in Gmail history.` }
}

// ── Schedule email (simulated via draft with timestamp note) ──────────────────
// Note: Gmail API v1 does not expose a native "schedule send" endpoint.
// This creates a draft and returns the scheduled time metadata.

export async function gmailScheduleEmail(to: string, subject: string, body: string, send_at: string) {
  const auth = getAuthenticatedClient()
  const gmail = google.gmail({ version: 'v1', auth })

  // Parse the time
  let scheduleTime: Date
  try {
    scheduleTime = new Date(send_at)
    if (isNaN(scheduleTime.getTime())) throw new Error('invalid')
  } catch {
    // Natural language like "tomorrow at 10 AM"
    scheduleTime = new Date(Date.now() + 24 * 60 * 60 * 1000)
    scheduleTime.setHours(10, 0, 0, 0)
  }

  // Add schedule note to body
  const scheduledBody = `[Scheduled to send: ${scheduleTime.toLocaleString()}]\n\n${body}`
  const raw = makeRawEmail(to, subject, scheduledBody)
  const res = await gmail.users.drafts.create({ userId: 'me', requestBody: { message: { raw } } })

  return {
    draft_id:    res.data.id,
    to,
    subject,
    scheduled_at: scheduleTime.toISOString(),
    status: 'scheduled_as_draft',
    note: 'Gmail API does not support native scheduling. Draft created — please open Gmail and use "Schedule send" to finalize.',
  }
}

// ── Get last N emails (any folder) ────────────────────────────────────────────

export async function gmailGetLastNMessages(n = 5, folder = 'inbox') {
  return gmailListMessages(folder, n)
}

// ── Batch operations ──────────────────────────────────────────────────────────

export async function gmailBatchTrash(message_ids: string[]) {
  const auth = getAuthenticatedClient()
  const gmail = google.gmail({ version: 'v1', auth })
  const results = await Promise.allSettled(
    message_ids.map(id => gmail.users.messages.trash({ userId: 'me', id }))
  )
  const trashed = results.filter(r => r.status === 'fulfilled').length
  return { trashed, failed: results.length - trashed, total: results.length, status: 'batch_trashed' }
}

export async function gmailBatchDelete(message_ids: string[]) {
  const auth = getAuthenticatedClient()
  const gmail = google.gmail({ version: 'v1', auth })
  const results = await Promise.allSettled(
    message_ids.map(id => gmail.users.messages.delete({ userId: 'me', id }))
  )
  const deleted = results.filter(r => r.status === 'fulfilled').length
  return { deleted, failed: results.length - deleted, total: results.length, status: 'batch_deleted' }
}

export async function gmailBatchMarkRead(folder = 'inbox', max = 20) {
  const listRes = await gmailListMessages(folder, max)
  const ids = (listRes.messages ?? []).map((m: { id: unknown }) => String(m.id)).filter(Boolean)
  if (!ids.length) return { count: 0, status: 'no_unread_found' }
  return gmailMarkAsRead(ids)
}

// ── Open Gmail URL ────────────────────────────────────────────────────────────

export function gmailGetUrl(folder = 'inbox'): { url: string; folder: string } {
  const folderMap: Record<string, string> = {
    inbox:   '#inbox',
    sent:    '#sent',
    drafts:  '#drafts',
    starred: '#starred',
    trash:   '#trash',
    spam:    '#spam',
    unread:  '#search/is:unread',
  }
  const fragment = folderMap[folder.toLowerCase()] ?? '#inbox'
  return { url: `https://mail.google.com/mail/u/0/${fragment}`, folder }
}

import { WebClient } from '@slack/web-api'
import { readCreds, writeCreds, updateTool } from './memory'

interface SlackCreds {
  token: string        // primary token — has search:read, chat:write, channels:read
  admin_token?: string // has channels:write, channels:manage for channel management
  workspace: string
  workspace_id: string
  user_id: string
}

function getCreds(): SlackCreds {
  const creds = readCreds<SlackCreds | null>('slack_credentials.json', null)
  if (!creds?.token) throw new Error('Slack not authenticated')
  return creds
}

// Primary token — used for all general ops, messaging, search
function getClient(): WebClient {
  return new WebClient(getCreds().token)
}

// Same as getClient — primary token has search:read
function getSearchClient(): WebClient {
  return new WebClient(getCreds().token)
}

// admin_token has channels:write — used for channel create/rename/archive
function getAdminClient(): WebClient {
  const creds = getCreds()
  return new WebClient(creds.admin_token ?? creds.token)
}

export async function resolveChannelId(channel: string): Promise<string> {
  if (!channel) return channel
  const clean = channel.trim()
  if (/^[CGD][A-Z0-9]{8,}$/i.test(clean)) {
    return clean
  }
  const found = await slackFindChannel(clean)
  if (found.found && found.id) {
    return found.id
  }
  throw new Error(`Slack channel "#${channel}" not found in workspace.`)
}

export async function resolveUserId(user: string): Promise<string> {
  if (!user) return user
  const clean = user.trim()
  if (/^[UW][A-Z0-9]{8,}$/i.test(clean)) {
    return clean
  }
  const found = await slackFindUser(clean)
  if (found.found && found.id) {
    return found.id
  }
  throw new Error(`Slack user "@${user}" not found in workspace.`)
}


export function getSlackAuthUrl(): string {
  const params = new URLSearchParams({
    client_id: process.env.SLACK_CLIENT_ID!,
    scope: '',
    user_scope: 'identify,chat:write,channels:read,channels:write,groups:read,groups:write,users:read,users.profile:read,search:read,im:read,im:write,mpim:read,mpim:write,channels:history,groups:history,im:history,files:read,files:write,reactions:read,reactions:write,stars:read,stars:write,pins:read,pins:write',
    redirect_uri: process.env.SLACK_REDIRECT_URI!,
  })
  return `https://slack.com/oauth/v2/authorize?${params}`
}

export async function exchangeSlackCode(code: string): Promise<SlackCreds> {
  const params = new URLSearchParams({
    client_id: process.env.SLACK_CLIENT_ID!,
    client_secret: process.env.SLACK_CLIENT_SECRET!,
    code,
    redirect_uri: process.env.SLACK_REDIRECT_URI!,
  })
  const res = await fetch(`https://slack.com/api/oauth.v2.access?${params}`, { method: 'POST' })
  const data = await res.json() as {
    ok: boolean
    error?: string
    authed_user?: { access_token: string; id: string }
    team?: { name: string; id: string }
  }
  if (!data.ok) throw new Error(data.error ?? 'Slack OAuth failed')

  const token = data.authed_user?.access_token
  if (!token) throw new Error('No user token returned — ensure user scopes are configured')

  const creds: SlackCreds = {
    token,
    workspace: data.team?.name ?? '',
    workspace_id: data.team?.id ?? '',
    user_id: data.authed_user?.id ?? '',
  }
  writeCreds('slack_credentials.json', creds)
  updateTool('slack', {
    connected: true,
    connected_at: new Date().toISOString(),
    metadata: { workspace: creds.workspace, workspace_id: creds.workspace_id },
  })
  return creds
}

export async function slackSendMessage(channel: string, text: string) {
  const client = getClient()
  const resolvedChan = await resolveChannelId(channel)
  const res = await client.chat.postMessage({ channel: resolvedChan, text })
  return { message_ts: res.ts, channel: res.channel, status: 'sent' }
}

export async function slackListChannels(limit: number = 200) {
  const client = getClient()
  const res = await client.conversations.list({
    limit,
    types: 'public_channel,private_channel',
    exclude_archived: true,
  })
  return {
    channels: (res.channels || []).map(c => ({
      id:           c.id,
      name:         c.name,
      is_private:   c.is_private,
      is_member:    c.is_member,
      member_count: c.num_members,
      topic:        c.topic?.value,
    })),
    total: (res.channels || []).length,
  }
}

export async function slackListUsers(limit: number = 20) {
  const client = getClient()
  const res = await client.users.list({ limit })
  return {
    users: (res.members || [])
      .filter(u => !u.is_bot && !u.deleted)
      .map(u => ({ id: u.id, name: u.name, real_name: u.real_name, email: u.profile?.email })),
  }
}

export async function slackGetMessages(channel: string, limit: number = 20) {
  const client = getClient()
  const resolvedChan = await resolveChannelId(channel)
  const res = await client.conversations.history({ channel: resolvedChan, limit })
  return {
    messages: (res.messages || []).map(m => ({
      ts: m.ts,
      user: m.user,
      text: m.text,
      reply_count: m.reply_count,
    })),
    channel: resolvedChan,
  }
}

export async function slackSearchMessages(query: string, count = 100) {
  const client = getSearchClient()
  // Slack max is 100 per call; fetch in one shot for client-side pagination
  const perPage = Math.min(count, 100)
  const res = await client.search.messages({ query, count: perPage })
  type SlackPaging = { total?: number; pages?: number }
  type SlackMatch = { channel: { id: string; name: string }; ts: string; text: string; permalink: string; username?: string; user?: string }
  const paging  = (res.messages as { paging?: SlackPaging })?.paging ?? {}
  const matches = (res.messages as { matches?: SlackMatch[] })?.matches ?? []
  return {
    results: matches.map(m => ({
      channel_id:   m.channel?.id   ?? '',
      channel_name: m.channel?.name ?? '',
      ts:           m.ts            ?? '',
      text:         m.text          ?? '',
      permalink:    m.permalink     ?? '',
      username:     m.username      ?? m.user ?? '',
    })),
    query,
    count:       matches.length,
    total_slack: paging.total ?? matches.length,
  }
}

// ── Time-range retrieval (conversations.history with oldest/latest) ──────────
// Returns messages from a channel between two Unix timestamps.
export async function slackGetMessagesInTimeRange(
  channel: string,
  oldest: number,
  latest?: number,
  limit = 20,
) {
  const client = getClient()
  const resolvedChan = await resolveChannelId(channel)
  const res = await client.conversations.history({
    channel: resolvedChan,
    oldest:  String(oldest),
    latest:  latest ? String(latest) : undefined,
    limit,
    inclusive: true,
  })
  // Resolve user display names
  const userCache: Record<string, string> = {}
  const resolveUser = async (uid: string) => {
    if (!uid) return ''
    if (userCache[uid]) return userCache[uid]
    try {
      const u = await client.users.info({ user: uid })
      const name = (u.user as { real_name?: string; name?: string })?.real_name
        || (u.user as { real_name?: string; name?: string })?.name || uid
      userCache[uid] = name
      return name
    } catch { return uid }
  }
  const messages = await Promise.all(
    (res.messages || []).map(async m => ({
      ts:       m.ts    ?? '',
      text:     m.text  ?? '',
      username: await resolveUser(m.user ?? ''),
      channel_id:   resolvedChan,
      channel_name: resolvedChan,
      permalink:    '',
    }))
  )
  return { results: messages, channel: resolvedChan, count: messages.length }
}

export async function slackCreateChannel(name: string, is_private: boolean = false) {
  const adminClient = getAdminClient()
  // Slack channel names: lowercase, no spaces, only letters/numbers/hyphens/underscores, max 80 chars
  const cleanName = name
    .toLowerCase()
    .replace(/^#/, '')           // remove leading #
    .trim()
    .replace(/\s+/g, '-')       // spaces → hyphens
    .replace(/[^a-z0-9_-]/g, '') // strip invalid chars
    .replace(/-+/g, '-')        // collapse multiple hyphens
    .replace(/^-|-$/g, '')      // trim leading/trailing hyphens
    .slice(0, 80)               // Slack max 80 chars

  if (!cleanName) {
    throw new Error('Invalid channel name — must contain at least one letter or number.')
  }

  try {
    const res = await adminClient.conversations.create({ name: cleanName, is_private })
    return { channel_id: res.channel?.id, channel_name: res.channel?.name ?? cleanName, status: 'created', is_private }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    // If public creation is restricted, retry as private
    if (!is_private && (msg.includes('restricted_action') || msg.includes('no_permission') || msg.includes('org_restricted') || msg.includes('not_allowed'))) {
      try {
        console.log(`[slackCreateChannel] Public creation restricted. Retrying as private for "${cleanName}"...`)
        const res = await adminClient.conversations.create({ name: cleanName, is_private: true })
        return { channel_id: res.channel?.id, channel_name: res.channel?.name ?? cleanName, status: 'created', is_private: true }
      } catch (retryErr: unknown) {
        throw retryErr
      }
    }
    // Channel already exists — return it
    if (msg.includes('name_taken')) {
      const list = await adminClient.conversations.list({ types: 'public_channel,private_channel', limit: 200 })
      const existing = (list.channels || []).find(c => c.name === cleanName)
      if (existing) {
        return { channel_id: existing.id, channel_name: existing.name, status: 'already_exists', is_private: existing.is_private }
      }
    }
    // Better error messages
    if (msg.includes('invalid_name_specials') || msg.includes('invalid_name')) {
      throw new Error(`Invalid channel name "${cleanName}". Slack only allows lowercase letters, numbers, hyphens, and underscores.`)
    }
    if (msg.includes('invalid_name_maxlength')) {
      throw new Error(`Channel name "${cleanName}" is too long. Maximum is 80 characters.`)
    }
    throw err
  }
}


export async function slackDeleteMessage(channel: string, ts: string) {
  const client = getClient()
  const resolvedChan = await resolveChannelId(channel)
  await client.chat.delete({ channel: resolvedChan, ts })
  return { channel: resolvedChan, ts, status: 'deleted' }
}

export async function slackUpdateMessage(channel: string, ts: string, text: string) {
  const resolvedChan = await resolveChannelId(channel)
  // Try admin token first (broadest permissions), fall back to primary
  for (const client of [getAdminClient(), getClient()]) {
    try {
      const res = await client.chat.update({ channel: resolvedChan, ts, text })
      return { channel: resolvedChan, ts: res.ts ?? ts, status: 'updated' }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      if (msg.includes('cant_update_message') || msg.includes('not_authed')) continue
      if (msg.includes('channel_not_found')) continue
      throw err
    }
  }
  throw new Error('Cannot edit: message was sent by another user or token has no edit permission.')
}

export async function slackAddReaction(channel: string, ts: string, emoji: string) {
  const client = getClient()
  const resolvedChan = await resolveChannelId(channel)
  await client.reactions.add({ channel: resolvedChan, timestamp: ts, name: emoji.replace(/:/g, '') })
  return { channel: resolvedChan, ts, emoji, status: 'reaction_added' }
}

export async function slackCreateDM(user_id: string, text: string) {
  const client = getClient()
  const resolvedUser = await resolveUserId(user_id)
  const dm = await client.conversations.open({ users: resolvedUser })
  const channel = dm.channel?.id!
  const res = await client.chat.postMessage({ channel, text })
  return { message_ts: res.ts, channel, status: 'dm_sent' }
}

export function isSlackConnected(): boolean {
  const creds = readCreds<SlackCreds | null>('slack_credentials.json', null)
  return creds !== null && !!creds.token
}

// ── Thread operations ──────────────────────────────────────────────────────────

export async function slackReplyToThread(channel: string, thread_ts: string, text: string) {
  const client = getClient()
  const resolvedChan = await resolveChannelId(channel)
  const res = await client.chat.postMessage({ channel: resolvedChan, thread_ts, text })
  return { message_ts: res.ts, thread_ts, channel: res.channel, status: 'thread_reply_sent' }
}

export async function slackGetThreadReplies(channel: string, thread_ts: string) {
  const client = getClient()
  const resolvedChan = await resolveChannelId(channel)
  const res = await client.conversations.replies({ channel: resolvedChan, ts: thread_ts })
  const replies = (res.messages || []).slice(1)   // skip the parent
  return {
    thread_ts,
    channel: resolvedChan,
    replies: replies.map(m => ({ ts: m.ts, user: m.user, text: m.text, reply_count: m.reply_count })),
    count: replies.length,
  }
}

// ── Forward & resend ──────────────────────────────────────────────────────────

export async function slackForwardMessage(from_channel: string, message_ts: string, to_channel: string) {
  const client = getClient()
  const resolvedFrom = await resolveChannelId(from_channel)
  const resolvedTo = await resolveChannelId(to_channel)
  // Get the original message content
  const hist = await client.conversations.history({ channel: resolvedFrom, oldest: message_ts, latest: message_ts, inclusive: true, limit: 1 })
  const original = hist.messages?.[0]
  if (!original) throw new Error('Message not found')
  const text = `*Forwarded from <#${resolvedFrom}>:*\n${original.text ?? ''}`
  const res = await client.chat.postMessage({ channel: resolvedTo, text })
  return { message_ts: res.ts, to_channel: resolvedTo, original_ts: message_ts, status: 'forwarded' }
}

export async function slackCopyAndResend(channel: string, message_ts: string, to_channel: string) {
  const client = getClient()
  const resolvedChan = await resolveChannelId(channel)
  const resolvedTo = await resolveChannelId(to_channel)
  const hist = await client.conversations.history({ channel: resolvedChan, oldest: message_ts, latest: message_ts, inclusive: true, limit: 1 })
  const original = hist.messages?.[0]
  if (!original) throw new Error('Original message not found')
  const res = await client.chat.postMessage({ channel: resolvedTo, text: original.text ?? '' })
  return { message_ts: res.ts, to_channel: resolvedTo, status: 'resent', original_text: original.text }
}

// ── Pin / unpin ───────────────────────────────────────────────────────────────

export async function slackPinMessage(channel: string, ts: string) {
  const client = getClient()
  const resolvedChan = await resolveChannelId(channel)
  await client.pins.add({ channel: resolvedChan, timestamp: ts })
  return { channel: resolvedChan, ts, status: 'pinned' }
}

export async function slackUnpinMessage(channel: string, ts: string) {
  const client = getClient()
  const resolvedChan = await resolveChannelId(channel)
  await client.pins.remove({ channel: resolvedChan, timestamp: ts })
  return { channel: resolvedChan, ts, status: 'unpinned' }
}

// ── Channel management ────────────────────────────────────────────────────────

export async function slackRenameChannel(channel_id: string, new_name: string) {
  const client = getAdminClient()
  const resolvedChan = await resolveChannelId(channel_id)

  // Slack channel name rules: lowercase, letters/numbers/hyphens/underscores only, max 80 chars
  const clean = new_name
    .toLowerCase()
    .trim()
    .replace(/^#/, '')            // strip leading #
    .replace(/\s+/g, '-')         // spaces → hyphens
    .replace(/[^a-z0-9_-]/g, '')  // keep underscores — they ARE valid in Slack channel names
    .replace(/-+/g, '-')          // collapse multiple hyphens
    .replace(/^[-_]|[-_]$/g, '')  // trim leading/trailing hyphens or underscores
    .slice(0, 80)

  if (!clean) {
    throw new Error('Invalid channel name — must contain at least one letter or number.')
  }

  try {
    await client.conversations.rename({ channel: resolvedChan, name: clean })
    return { channel_id: resolvedChan, new_name: clean, status: 'renamed' }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)

    if (msg.includes('name_taken')) {
      throw new Error(`A channel named "#${clean}" already exists in your workspace.`)
    }
    if (msg.includes('invalid_name_specials') || msg.includes('invalid_name')) {
      throw new Error(`"${clean}" is not a valid Slack channel name. Use only lowercase letters, numbers, hyphens, and underscores.`)
    }
    if (msg.includes('invalid_name_maxlength')) {
      throw new Error(`Channel name "${clean}" is too long. Maximum is 80 characters.`)
    }
    if (msg.includes('not_in_channel')) {
      throw new Error(`Cannot rename #${channel_id}: the bot/user is not a member of that channel. Please add the bot to the channel first.`)
    }
    if (msg.includes('cant_update_channel') || msg.includes('restricted_action') || msg.includes('no_permission') || msg.includes('not_allowed')) {
      throw new Error(`Cannot rename #${channel_id}: your Slack token does not have the required "channels:manage" permission. Please reconnect Slack with admin permissions.`)
    }
    if (msg.includes('channel_not_found')) {
      throw new Error(`Channel "#${channel_id}" was not found in your workspace.`)
    }
    throw new Error(`Rename failed: ${msg}`)
  }
}

export async function slackAddUserToChannel(channel_id: string, user_id: string) {
  const client = getAdminClient()
  const resolvedChan = await resolveChannelId(channel_id)
  const resolvedUser = await resolveUserId(user_id)
  await client.conversations.invite({ channel: resolvedChan, users: resolvedUser })
  return { channel_id: resolvedChan, user_id: resolvedUser, status: 'user_added' }
}

export async function slackArchiveChannel(channel_id: string) {
  const client = getAdminClient()
  const resolvedChan = await resolveChannelId(channel_id)
  await client.conversations.archive({ channel: resolvedChan })
  return { channel_id: resolvedChan, status: 'archived' }
}

export async function slackKickUserFromChannel(channel_id: string, user_id: string) {
  const client = getAdminClient()
  const resolvedChan = await resolveChannelId(channel_id)
  const resolvedUser = await resolveUserId(user_id)
  await client.conversations.kick({ channel: resolvedChan, user: resolvedUser })
  return { channel_id: resolvedChan, user_id: resolvedUser, status: 'user_removed' }
}

// ── Unread messages ───────────────────────────────────────────────────────────

export async function slackGetUnreadMessages(limit = 20) {
  const client = getClient()
  const chanRes = await client.conversations.list({ types: 'public_channel,private_channel,im,mpim', limit: 50 })
  const channels = (chanRes.channels || []).filter(c => c.is_member)
  const unread: { channel_id: string; channel_name: string; text: string; ts: string; user: string }[] = []

  for (const ch of channels.slice(0, 15)) {
    try {
      const info = await client.conversations.info({ channel: ch.id! })
      const unreadCount = (info.channel as Record<string, unknown>)?.unread_count as number ?? 0
      if (unreadCount > 0) {
        const hist = await client.conversations.history({ channel: ch.id!, limit: Math.min(unreadCount, 5) })
        for (const m of hist.messages || []) {
          unread.push({ channel_id: ch.id!, channel_name: ch.name ?? 'DM', text: m.text ?? '', ts: m.ts ?? '', user: m.user ?? '' })
          if (unread.length >= limit) break
        }
      }
    } catch { continue }
    if (unread.length >= limit) break
  }

  return { messages: unread, count: unread.length, status: 'unread_fetched' }
}

// ── Schedule message ──────────────────────────────────────────────────────────

export async function slackScheduleMessage(channel: string, text: string, post_at: string) {
  const client = getClient()
  const resolvedChan = await resolveChannelId(channel)
  // post_at can be a Unix timestamp string or a natural date string
  let unixTs: number
  if (/^\d+$/.test(post_at)) {
    unixTs = parseInt(post_at)
  } else {
    const parsed = new Date(post_at).getTime()
    if (isNaN(parsed)) throw new Error(`Cannot parse time: "${post_at}"`)
    unixTs = Math.floor(parsed / 1000)
  }
  const res = await client.chat.scheduleMessage({ channel: resolvedChan, text, post_at: unixTs })
  return {
    scheduled_message_id: (res as { scheduled_message_id?: string }).scheduled_message_id,
    channel: resolvedChan,
    post_at: new Date(unixTs * 1000).toISOString(),
    status: 'scheduled',
  }
}

// ── Reminders ─────────────────────────────────────────────────────────────────

export async function slackCreateReminder(text: string, time: string) {
  const client = getClient()
  // time: natural language ("in 1 hour", "tomorrow at 9am") or Unix timestamp
  const res = await (client.reminders as { add: (o: { text: string; time: string }) => Promise<{ reminder?: { id?: string } }> })
    .add({ text, time })
  return { reminder_id: res.reminder?.id, text, time, status: 'reminder_created' }
}

// ── Get pinned messages ───────────────────────────────────────────────────────

export async function slackGetPinnedMessages(channel: string) {
  const client = getClient()
  const resolvedChan = await resolveChannelId(channel)
  const res = await client.pins.list({ channel: resolvedChan })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const items = (res.items ?? []).map((item: any) => {
    const msg = item.message as Record<string, unknown> | undefined
    return { ts: msg?.ts, text: msg?.text, user: msg?.user, type: item.type }
  })
  return { channel: resolvedChan, pins: items, count: items.length }
}

// ── Get last N messages (list message workflow) ───────────────────────────────

export async function slackGetLastMessages(channel: string, count = 10) {
  const client = getClient()
  const resolvedChan = await resolveChannelId(channel)
  const res = await client.conversations.history({ channel: resolvedChan, limit: count })
  return {
    channel: resolvedChan,
    messages: (res.messages || []).map(m => ({ ts: m.ts, user: m.user, text: m.text, thread_ts: m.thread_ts })),
    count: (res.messages || []).length,
  }
}

// ── Find channel or user by name ──────────────────────────────────────────────

export async function slackFindChannel(name: string) {
  const client = getClient()
  const res = await client.conversations.list({ types: 'public_channel,private_channel', limit: 200 })
  const clean = name.toLowerCase().replace(/^#/, '')
  const found = (res.channels || []).find(c => (c.name ?? '').toLowerCase() === clean)
  return found ? { id: found.id, name: found.name, found: true } : { id: null, name, found: false }
}

export async function slackFindUser(name: string) {
  const client = getClient()
  const res = await client.users.list({ limit: 200 })
  const ql = name.toLowerCase().replace(/^@/, '').replace(/[^a-z0-9]/g, '')
  const found = (res.members || []).find(u => {
    if (u.deleted || u.is_bot || u.id === 'USLACKBOT') return false
    const rn = (u.real_name ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')
    const un = (u.name ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')
    return rn.includes(ql) || un.includes(ql) || ql.includes(rn) || ql.includes(un)
  })
  return found
    ? { id: found.id, real_name: found.real_name, name: found.name, found: true }
    : { id: null, real_name: name, name, found: false }
}

// ── Extended listing functions ─────────────────────────────────────────────────

/** All workspace users with presence + role info */
export async function slackListAllUsers(filter: 'all' | 'bots' | 'admins' | 'online' | 'offline' = 'all') {
  const client = getClient()
  const res = await client.users.list({ limit: 200 })
  let members = (res.members || []).filter(u => u.id !== 'USLACKBOT' && !u.deleted)
  if (filter === 'bots')   members = members.filter(u => u.is_bot)
  if (filter === 'admins') members = members.filter(u => u.is_admin || u.is_owner)
  if (filter === 'all')    members = members.filter(u => !u.is_bot)
  // Get presence for small sets to avoid rate limits
  const withPresence = await Promise.all(members.slice(0, 30).map(async u => {
    let presence = 'unknown'
    try {
      const p = await client.users.getPresence({ user: u.id! })
      presence = (p.presence as string) ?? 'unknown'
    } catch { /* ignore */ }
    return {
      id: u.id ?? '',
      name: u.real_name ?? u.name ?? '',
      username: u.name ?? '',
      is_admin: u.is_admin ?? false,
      is_bot: u.is_bot ?? false,
      presence,
      tz: u.tz ?? '',
    }
  }))
  if (filter === 'online')  return { users: withPresence.filter(u => u.presence === 'active'), count: 0 }
  if (filter === 'offline') return { users: withPresence.filter(u => u.presence !== 'active'), count: 0 }
  return { users: withPresence, count: withPresence.length }
}

/** List DMs (IMs) and group DMs (MPIMs) */
export async function slackListDMs(type: 'dm' | 'group' | 'all' = 'all') {
  const client = getClient()
  const types = type === 'dm' ? 'im' : type === 'group' ? 'mpim' : 'im,mpim'
  const res = await client.conversations.list({ types, limit: 50 })
  // Resolve DM partner names
  const usersRes = await client.users.list({ limit: 200 })
  const userMap: Record<string, string> = {}
  for (const u of usersRes.members || []) {
    if (u.id) userMap[u.id] = u.real_name ?? u.name ?? u.id
  }
  return {
    dms: (res.channels || []).map(c => ({
      id: c.id ?? '',
      name: c.is_mpim ? (c.name ?? 'Group DM') : userMap[(c as Record<string,unknown>).user as string ?? ''] ?? c.name ?? 'DM',
      is_group: c.is_mpim ?? false,
      is_open: (c as Record<string,unknown>).is_open as boolean ?? false,
    })),
  }
}

/** List files shared in the workspace */
export async function slackListFiles(types?: string, count = 20) {
  const client = getClient()
  // types: all, images, pdfs, snippets, docs, zips
  const typeMap: Record<string, string> = {
    images: 'images', image: 'images',
    pdfs: 'pdfs', pdf: 'pdfs',
    docs: 'docs', documents: 'docs',
    snippets: 'snippets',
  }
  const slackType = types ? typeMap[types.toLowerCase()] ?? 'all' : 'all'
  const res = await client.files.list({ count, types: slackType === 'all' ? undefined : slackType })
  type SlackFile = { id?: string; name?: string; filetype?: string; size?: number; user?: string; created?: number; permalink?: string; title?: string }
  return {
    files: ((res.files ?? []) as SlackFile[]).map(f => ({
      id: f.id ?? '',
      name: f.title ?? f.name ?? '',
      type: f.filetype ?? '',
      size_kb: Math.round((f.size ?? 0) / 1024),
      user_id: f.user ?? '',
      created: f.created ?? 0,
      permalink: f.permalink ?? '',
    })),
    count: (res.files ?? []).length,
  }
}

/** List starred/saved items — uses search has:star (stars.list is deprecated) */
export async function slackListStarred(count = 20) {
  try {
    const searchClient = getSearchClient()
    const res = await searchClient.search.messages({ query: 'has:star', count })
    type SlackMatch = { channel: { id: string; name: string }; ts: string; text: string; permalink: string; username?: string }
    const matches = (res.messages as { matches?: SlackMatch[] })?.matches ?? []
    const items = matches.map(m => ({
      text:         m.text ?? '',
      ts:           m.ts ?? '',
      channel_id:   m.channel?.id ?? '',
      channel_name: m.channel?.name ?? '',
      permalink:    m.permalink ?? '',
      username:     m.username ?? '',
    }))
    return { items, count: items.length }
  } catch {
    return { items: [], count: 0 }
  }
}

/** List user's reactions */
export async function slackListReactions(count = 20) {
  const client = getClient()
  try {
    const res = await client.reactions.list({ count })
    type ReactionItem = { type?: string; message?: { text?: string; ts?: string; channel?: string; reactions?: {name?: string; count?: number}[] } }
    const items = ((res.items ?? []) as ReactionItem[])
      .filter(i => i.type === 'message')
      .map(i => ({
        text:         i.message?.text ?? '',
        ts:           i.message?.ts ?? '',
        channel_id:   i.message?.channel ?? '',
        channel_name: '',
        permalink:    '',
        username:     (i.message?.reactions ?? []).map(r => `:${r.name}: ×${r.count}`).join(' '),
      }))
    return { items, count: items.length }
  } catch {
    return { items: [], count: 0 }
  }
}

/** List scheduled messages */
export async function slackListScheduledMessages() {
  const client = getClient()
  try {
    const res = await client.chat.scheduledMessages.list({ limit: 50 })
    type Scheduled = { id?: string; channel_id?: string; text?: string; post_at?: number }
    return {
      messages: ((res.scheduled_messages ?? []) as Scheduled[]).map(m => ({
        id: m.id ?? '',
        channel_id: m.channel_id ?? '',
        channel_name: '',
        text: m.text ?? '',
        post_at: m.post_at ?? 0,
        ts: String(m.post_at ?? ''),
        permalink: '',
        username: 'scheduled',
      })),
    }
  } catch {
    return { messages: [] }
  }
}

/** List archived channels */
export async function slackListArchivedChannels() {
  const client = getAdminClient()
  const res = await client.conversations.list({ types: 'public_channel,private_channel', limit: 200, exclude_archived: false })
  const archived = (res.channels || []).filter(c => c.is_archived)
  return {
    channels: archived.map(c => ({
      id: c.id ?? '',
      name: c.name ?? '',
      is_private: c.is_private ?? false,
      member_count: c.num_members ?? 0,
      topic: c.topic?.value ?? '',
    })),
    count: archived.length,
  }
}

/** List members of a channel */
export async function slackListChannelMembers(channel: string) {
  const client = getClient()
  const resolvedChan = await resolveChannelId(channel)
  const res = await client.conversations.members({ channel: resolvedChan, limit: 100 })
  const members = res.members ?? []
  // Resolve names
  const usersRes = await client.users.list({ limit: 200 })
  const userMap: Record<string, { name: string; is_admin?: boolean; is_bot?: boolean }> = {}
  for (const u of usersRes.members || []) {
    if (u.id) userMap[u.id] = { name: u.real_name ?? u.name ?? u.id, is_admin: u.is_admin, is_bot: u.is_bot }
  }
  return {
    channel: resolvedChan,
    members: members.map(uid => ({
      id: uid,
      name: userMap[uid]?.name ?? uid,
      is_admin: userMap[uid]?.is_admin ?? false,
      is_bot: userMap[uid]?.is_bot ?? false,
    })),
    count: members.length,
  }
}

/** Get mentions (messages where user was mentioned) */
export async function slackGetMentions(count = 20) {
  const client = getSearchClient()
  const creds = getCreds()
  const query = `<@${creds.user_id}>`
  const res = await client.search.messages({ query, count })
  type SlackMatch = { channel: { id: string; name: string }; ts: string; text: string; permalink: string; username?: string; user?: string }
  const matches = (res.messages as { matches?: SlackMatch[] })?.matches ?? []
  return {
    results: matches.map(m => ({
      channel_id:   m.channel?.id   ?? '',
      channel_name: m.channel?.name ?? '',
      ts:           m.ts ?? '',
      text:         m.text ?? '',
      permalink:    m.permalink ?? '',
      username:     m.username ?? m.user ?? '',
    })),
    count: matches.length,
  }
}

/** Search messages by a specific user */
export async function slackSearchByUser(username: string, count = 20) {
  const client = getSearchClient()
  const res = await client.search.messages({ query: `from:${username}`, count })
  type SlackMatch = { channel: { id: string; name: string }; ts: string; text: string; permalink: string; username?: string }
  const matches = (res.messages as { matches?: SlackMatch[] })?.matches ?? []
  return {
    results: matches.map(m => ({
      channel_id: m.channel?.id ?? '', channel_name: m.channel?.name ?? '',
      ts: m.ts ?? '', text: m.text ?? '', permalink: m.permalink ?? '', username: m.username ?? username,
    })),
    count: matches.length,
  }
}

/** Search messages with attachments/files/links/reactions */
export async function slackSearchWithFilter(filter: 'attachment' | 'link' | 'reaction' | 'star', count = 20) {
  const client = getSearchClient()
  const opMap = { attachment: 'has:attachment', link: 'has:link', reaction: 'has:reaction', star: 'has:star' }
  const res = await client.search.messages({ query: opMap[filter], count })
  type SlackMatch = { channel: { id: string; name: string }; ts: string; text: string; permalink: string; username?: string }
  const matches = (res.messages as { matches?: SlackMatch[] })?.matches ?? []
  return {
    results: matches.map(m => ({
      channel_id: m.channel?.id ?? '', channel_name: m.channel?.name ?? '',
      ts: m.ts ?? '', text: m.text ?? '', permalink: m.permalink ?? '', username: m.username ?? '',
    })),
    count: matches.length,
  }
}

// ── Delete / remove functions ─────────────────────────────────────────────────

/** Delete a single message — tries admin token first, falls back to primary token for DMs */
export async function slackDeleteSingleMessage(channel: string, ts: string) {
  if (!channel || !ts) throw new Error('channel and ts are required to delete a message')
  const resolvedChan = await resolveChannelId(channel)

  const adminClient   = getAdminClient()
  const primaryClient = getClient()

  // Try admin token first; for DM channels the admin may not have access so fall back to primary
  const tryDelete = async (client: WebClient) => client.chat.delete({ channel: resolvedChan, ts })

  for (const [label, client] of [['admin', adminClient], ['primary', primaryClient]] as [string, WebClient][]) {
    try {
      await tryDelete(client)
      console.log(`[slackDeleteSingleMessage] deleted with ${label} token — channel:${resolvedChan} ts:${ts}`)
      return { deleted: 1, channel: resolvedChan, ts, status: 'deleted' }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      if (msg.includes('cant_delete_message')) {
        throw new Error('Cannot delete: this message was sent by another user. Only the message author can delete it.')
      }
      if (msg.includes('message_not_found')) {
        throw new Error('Message not found — it may have already been deleted.')
      }
      // channel_not_found means this token doesn't have access — try the other token
      if (msg.includes('channel_not_found') && label === 'admin') continue
      throw err
    }
  }
  throw new Error(`Cannot delete message in channel "${resolvedChan}" — neither token has access.`)
}

/** Fetch last N messages from a channel and delete them using admin token */
export async function slackDeleteLastMessages(channel: string, count = 1) {
  if (!channel) throw new Error('channel is required')
  const resolvedChan = await resolveChannelId(channel)
  const client = getAdminClient()
  const hist   = await client.conversations.history({ channel: resolvedChan, limit: Math.min(count, 20) })
  const msgs   = hist.messages ?? []
  const results = await Promise.allSettled(
    msgs.map(m => m.ts ? client.chat.delete({ channel: resolvedChan, ts: m.ts }) : Promise.reject(new Error('no ts')))
  )
  const deleted = results.filter(r => r.status === 'fulfilled').length
  const failed  = results.filter(r => r.status === 'rejected').length
  return { deleted, failed, total: msgs.length, channel: resolvedChan }
}

/** Delete all messages matching a search query in a channel */
export async function slackDeleteByKeyword(channel: string, keyword: string) {
  const searchClient = getSearchClient()
  const adminClient  = getAdminClient()
  const resolvedChan = await resolveChannelId(channel)
  const res = await searchClient.search.messages({ query: `${keyword} in:<#${resolvedChan}>`, count: 20 })
  type SlackMatch = { channel: { id: string }; ts: string }
  const matches = (res.messages as { matches?: SlackMatch[] })?.matches ?? []
  const results = await Promise.allSettled(
    matches.map(m => adminClient.chat.delete({ channel: m.channel?.id ?? resolvedChan, ts: m.ts }))
  )
  return { deleted: results.filter(r => r.status === 'fulfilled').length, total: matches.length }
}

/** Delete all messages in a channel from a specific user (search-based) */
export async function slackDeleteByUser(channel: string, username: string) {
  const searchClient = getSearchClient()
  const adminClient  = getAdminClient()
  const resolvedChan = await resolveChannelId(channel)
  const res = await searchClient.search.messages({ query: `from:@${username} in:<#${resolvedChan}>`, count: 20 })
  type SlackMatch = { channel: { id: string }; ts: string }
  const matches = (res.messages as { matches?: SlackMatch[] })?.matches ?? []
  const results = await Promise.allSettled(
    matches.map(m => adminClient.chat.delete({ channel: m.channel?.id ?? resolvedChan, ts: m.ts }))
  )
  return { deleted: results.filter(r => r.status === 'fulfilled').length, total: matches.length }
}

/** Remove a reaction from a message */
export async function slackDeleteReaction(channel: string, ts: string, emoji: string) {
  const client = getAdminClient()
  const resolvedChan = await resolveChannelId(channel)
  await client.reactions.remove({ channel: resolvedChan, timestamp: ts, name: emoji.replace(/:/g, '') })
  return { channel: resolvedChan, ts, emoji, status: 'reaction_removed' }
}

/** Remove all reactions from a message */
export async function slackDeleteAllReactions(channel: string, ts: string) {
  const client = getAdminClient()
  const resolvedChan = await resolveChannelId(channel)
  const info = await client.reactions.get({ channel: resolvedChan, timestamp: ts, full: true })
  type MsgWithReactions = { reactions?: { name?: string; count?: number }[] }
  const reactions = (info.message as MsgWithReactions)?.reactions ?? []
  const results = await Promise.allSettled(
    reactions.map(r => r.name ? client.reactions.remove({ channel: resolvedChan, timestamp: ts, name: r.name }) : Promise.reject())
  )
  return { removed: results.filter(r => r.status === 'fulfilled').length, total: reactions.length }
}

/** Remove a pin from a channel */
export async function slackDeletePin(channel: string, ts: string) {
  const client = getAdminClient()
  const resolvedChan = await resolveChannelId(channel)
  await client.pins.remove({ channel: resolvedChan, timestamp: ts })
  return { channel: resolvedChan, ts, status: 'pin_removed' }
}

/** Delete a file */
export async function slackDeleteFile(file_id: string) {
  const client = getAdminClient()
  await client.files.delete({ file: file_id })
  return { file_id, status: 'file_deleted' }
}

/** Delete multiple files (by type or all) */
export async function slackDeleteFiles(file_type?: string, count = 10) {
  const client = getAdminClient()
  const typeMap: Record<string, string> = { images: 'images', image: 'images', pdfs: 'pdfs', pdf: 'pdfs', docs: 'docs' }
  const slackType = file_type ? typeMap[file_type.toLowerCase()] : undefined
  const res = await client.files.list({ count, types: slackType })
  type SlackFile = { id?: string }
  const files = (res.files ?? []) as SlackFile[]
  const results = await Promise.allSettled(
    files.map(f => f.id ? client.files.delete({ file: f.id }) : Promise.reject())
  )
  return { deleted: results.filter(r => r.status === 'fulfilled').length, total: files.length }
}

/** Delete a reminder */
export async function slackDeleteReminder(reminder_id: string) {
  const client = getClient()
  await client.reminders.delete({ reminder: reminder_id })
  return { reminder_id, status: 'reminder_deleted' }
}

/** Delete a scheduled message */
export async function slackDeleteScheduledMessage(channel: string, scheduled_message_id: string) {
  const client = getClient()
  await client.chat.deleteScheduledMessage({ channel, scheduled_message_id })
  return { channel, scheduled_message_id, status: 'scheduled_deleted' }
}

/** Delete (archive) a channel */
export async function slackDeleteChannel(channel_id: string) {
  const client = getAdminClient()
  await client.conversations.archive({ channel: channel_id })
  return { channel_id, status: 'channel_archived' }
}

/** Remove a user from a channel */
export async function slackRemoveUserFromChannel(channel_id: string, user_id: string) {
  const client = getAdminClient()
  await client.conversations.kick({ channel: channel_id, user: user_id })
  return { channel_id, user_id, status: 'user_removed' }
}

/** List reminders */
export async function slackListReminders() {
  const client = getClient()
  try {
    const res = await client.reminders.list()
    type Reminder = { id?: string; text?: string; time?: number; complete_ts?: number }
    return {
      reminders: ((res.reminders ?? []) as Reminder[]).map(r => ({
        id: r.id ?? '',
        text: r.text ?? '',
        time: r.time ?? 0,
        done: !!r.complete_ts,
      })),
    }
  } catch {
    return { reminders: [] }
  }
}

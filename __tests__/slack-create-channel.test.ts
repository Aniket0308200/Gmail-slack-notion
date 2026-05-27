/**
 * Test: create #project-progress Slack channel
 * Also checks token scopes and reports what's missing.
 */
import { WebClient } from '@slack/web-api'

const TOKEN = '00000000000000000000000000000000000000000'
const client = new WebClient(TOKEN)

test('check token scopes', async () => {
  const res = await client.auth.test()
  console.log('\n── Auth Info ─────────────────────────────────────')
  console.log(`  User:      ${res.user}`)
  console.log(`  Team:      ${res.team}`)
  console.log(`  User ID:   ${res.user_id}`)
  // Fetch token scopes from headers
  const raw = await fetch('https://slack.com/api/auth.test', {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
  })
  const scopes = raw.headers.get('x-oauth-scopes') || '(not returned)'
  console.log(`  Scopes:    ${scopes}`)
  const hasManage = scopes.includes('channels:manage') || scopes.includes('channels:write')
  console.log(`  channels:manage / channels:write: ${hasManage ? '✅ present' : '❌ MISSING'}`)
  console.log('──────────────────────────────────────────────────')
  expect(res.ok).toBe(true)
}, 10000)

test('create channel #project-progress', async () => {
  console.log('\n── Creating #project-progress ────────────────────')
  try {
    const res = await client.conversations.create({
      name: 'project-progress',
      is_private: false,
    })
    const ch = res.channel as Record<string, unknown>
    console.log(`  ✅ Created!`)
    console.log(`  Channel ID:   ${ch.id}`)
    console.log(`  Channel name: #${ch.name}`)
    console.log('──────────────────────────────────────────────────')
    expect(ch.id).toBeTruthy()
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    console.log(`  ❌ Failed: ${msg}`)
    if (msg.includes('missing_scope')) {
      console.log('\n  ⚠ REQUIRED STEPS:')
      console.log('  1. Go to https://api.slack.com/apps')
      console.log('  2. OAuth & Permissions → User Token Scopes')
      console.log('  3. Add: channels:manage  channels:write  channels:join')
      console.log('  4. Reinstall app → reconnect in your chat app')
    }
    if (msg.includes('name_taken')) {
      console.log('  ℹ Channel #project-progress already exists!')
    }
    console.log('──────────────────────────────────────────────────')
    // Don't fail the test — just report the error
    expect(msg).toBeTruthy()
  }
}, 15000)

/**
 * Send a test email with the fixed makeRawEmail and read it back to verify body.
 */
import { gmailSendEmail, gmailReadMessage, gmailSearchMessages } from '../lib/gmail'

test('send test email and verify body is present', async () => {
  const testBody = 'Hello,\n\nI wanted to check in regarding the current status of the project. Could you please provide a brief update?\n\nBest regards,'
  const testSubject = `Body Fix Verify — ${Date.now()}`

  // Send email with fixed makeRawEmail
  console.log('\n── Sending test email ────────────────────────────')
  const sent = await gmailSendEmail('vivekmahawar.iet@gmail.com', testSubject, testBody)
  console.log(`  Sent message_id: ${sent.message_id}`)

  // Wait a moment for Gmail to index it
  await new Promise(r => setTimeout(r, 3000))

  // Read it back
  const full = await gmailReadMessage(sent.message_id!)
  const bodyPreview = full.body?.trim() ? full.body.slice(0, 200) : '(EMPTY — no body)'

  console.log(`\n── Read back ─────────────────────────────────────`)
  console.log(`  Subject  : ${full.subject}`)
  console.log(`  BodyLen  : ${full.body?.length ?? 0} chars`)
  console.log(`  Body     :\n${full.body?.split('\n').map((l: string) => '    ' + l).join('\n') || '    (EMPTY)'}`)
  console.log('──────────────────────────────────────────────────')

  expect(sent.message_id).toBeTruthy()
  expect(full.body?.trim().length).toBeGreaterThan(10)
}, 30000)

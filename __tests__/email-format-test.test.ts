/**
 * email-format-test.test.ts
 * Test the exact user command: "send a mail vivekmahawar.iet@gmail.com how about the project"
 */
import { isGmailConnected } from '../lib/gmail'
import { detectGmailSendIntent } from '../lib/groq-tools'

const connected = isGmailConnected()

// ── UNIT: intent detection for every format the user might type ───────────────

test('UNIT: detectGmailSendIntent handles all common mail-send formats', () => {
  const cases = [
    { msg: 'send a mail vivekmahawar.iet@gmail.com how about the project',    wantTo: 'vivekmahawar.iet@gmail.com', wantBody: 'how about the project' },
    { msg: 'send an email to vivekmahawar.iet@gmail.com about the deadline',   wantTo: 'vivekmahawar.iet@gmail.com', wantBody: 'about the deadline' },
    { msg: 'mail vivekmahawar.iet@gmail.com project status update',            wantTo: 'vivekmahawar.iet@gmail.com', wantBody: 'project status update' },
    { msg: 'compose email vivekmahawar.iet@gmail.com meeting tomorrow 10am',   wantTo: 'vivekmahawar.iet@gmail.com', wantBody: 'meeting tomorrow 10am' },
    { msg: 'write mail to vivekmahawar.iet@gmail.com need leave for 2 days',   wantTo: 'vivekmahawar.iet@gmail.com', wantBody: 'need leave for 2 days' },
    { msg: 'email vivekmahawar.iet@gmail.com quick update on tasks',           wantTo: 'vivekmahawar.iet@gmail.com', wantBody: 'quick update on tasks' },
    { msg: 'send mail to vivekmahawar.iet@gmail.com payment pending',          wantTo: 'vivekmahawar.iet@gmail.com', wantBody: 'payment pending' },
    { msg: "Send email to xyz123@gmail.com, abc343@gmail.com and test456@gmail.com about tomorrow's meeting.", wantTo: ['xyz123@gmail.com', 'abc343@gmail.com', 'test456@gmail.com'], wantBody: "about tomorrow's meeting" },
    { msg: "Send a Gmail to user1@gmail.com, user2@gmail.com, user3@gmail.com subject Project Update.", wantTo: ['user1@gmail.com', 'user2@gmail.com', 'user3@gmail.com'], wantBody: "Project Update" },
    { msg: "Email Rahul@gmail.com and testingteam@gmail.com that deployment has been completed successfully.", wantTo: ['Rahul@gmail.com', 'testingteam@gmail.com'], wantBody: "that deployment has been completed successfully" },
  ]

  console.log('\n  Intent detection results:')
  let pass = 0, fail = 0
  for (const c of cases) {
    const r = detectGmailSendIntent(c.msg)
    const toOk   = Array.isArray(r.to) && Array.isArray(c.wantTo)
      ? r.to.length === c.wantTo.length && r.to.every((val, idx) => val === c.wantTo[idx])
      : r.to === c.wantTo
    const bodyOk = (r.bodyText ?? '').toLowerCase().includes(c.wantBody.split(' ')[0].toLowerCase())
    const ok = r.isIntent && toOk
    if (ok) pass++; else fail++
    console.log(`  ${ok ? '✅' : '❌'} "${c.msg.slice(0, 60)}"`)
    console.log(`     isIntent=${r.isIntent} | to=${r.to} | body="${r.bodyText}"`)
    if (!r.isIntent) console.log(`     ⚠ NOT DETECTED AS EMAIL INTENT`)
    if (!toOk && r.isIntent) console.log(`     ⚠ Email not extracted correctly`)
    expect(r.isIntent).toBe(true)
    if (Array.isArray(c.wantTo)) {
      expect(r.to).toEqual(c.wantTo);
    } else {
      expect(r.to).toBe(c.wantTo);
    }
  }
  console.log(`\n  UNIT: ${pass}/${cases.length} passed`)
})

// ── INTEGRATION: full format pipeline ─────────────────────────────────────────

test('INTEGRATION: format "how about the project" → proper subject + body + tone', async () => {
  const { formatGmailDraft } = await import('../lib/tone-formatter')

  const testCases = [
    { body: 'how about the project',           tone: 'professional' },
    { body: 'need update on project status',    tone: 'professional' },
    { body: 'meeting tomorrow is still on',     tone: 'professional' },
    { body: 'thanks for your help',             tone: 'friendly' },
    { body: 'urgent: need response immediately',tone: 'urgent' },
  ]

  console.log('\n  Format pipeline results:')
  for (const tc of testCases) {
    const draft = await formatGmailDraft(tc.body, 'vivekmahawar.iet@gmail.com')
    const subjectOk = draft.subject.length > 3 && draft.subject !== 'No Subject'
    const bodyOk    = draft.body.length > 50
    const ok = subjectOk && bodyOk

    console.log(`\n  Input: "${tc.body}"`)
    console.log(`  Tone:  ${draft.tone} (expected ~${tc.tone})`)
    console.log(`  Subject: "${draft.subject}"`)
    console.log(`  Body (first 120ch): "${draft.body.slice(0, 120)}"`)
    console.log(`  ${ok ? '✅ PASS' : '❌ FAIL'} — subject=${subjectOk} body=${bodyOk}`)

    expect(draft.subject.length).toBeGreaterThan(3)
    expect(draft.subject).not.toBe('No Subject')
    expect(draft.body.length).toBeGreaterThan(50)
    expect(draft.to).toBe('vivekmahawar.iet@gmail.com')
  }
}, 40000)

// ── INTEGRATION: actual send with draft flow ───────────────────────────────────

test('INTEGRATION: full pipeline → detect → format → show draft (no actual send)', async () => {
  if (!connected) { console.log('Gmail not connected'); return }

  const { formatGmailDraft } = await import('../lib/tone-formatter')
  const userMessage = 'send a mail vivekmahawar.iet@gmail.com how about the project'

  // Step 1: detect
  const intent = detectGmailSendIntent(userMessage)
  console.log(`\n  Step 1 — Intent detected: ${intent.isIntent}`)
  console.log(`           To: ${intent.to}`)
  console.log(`           Body text: "${intent.bodyText}"`)
  expect(intent.isIntent).toBe(true)
  expect(intent.to).toBe('vivekmahawar.iet@gmail.com')

  // Step 2: format with tone
  const contentToFormat = intent.bodyText?.trim() || userMessage
  const toRecipient = Array.isArray(intent.to) ? intent.to.join(', ') : intent.to!
  const draft = await formatGmailDraft(contentToFormat, toRecipient)
  console.log(`\n  Step 2 — Formatted draft:`)
  console.log(`           Tone:    ${draft.tone}`)
  console.log(`           Subject: "${draft.subject}"`)
  console.log(`           Body:\n${draft.body.split('\n').map(l => '             ' + l).join('\n')}`)

  expect(draft.subject.length).toBeGreaterThan(5)
  expect(draft.body.length).toBeGreaterThan(50)
  expect(draft.tone).toBeTruthy()

  // Step 3: verify draft card data is correct
  expect(draft.kind).toBe('gmail')
  expect(draft.to).toBe('vivekmahawar.iet@gmail.com')
  expect(draft.original).toBe(contentToFormat)

  console.log(`\n  Step 3 — DraftConfirmCard would show:`)
  console.log(`           Header: "Email Draft" | Tone badge: "${draft.tone}"`)
  console.log(`           To: ${draft.to}`)
  console.log(`           Subject: ${draft.subject}`)
  console.log(`           ✅ User clicks "Confirm & Send" → gmailSendEmail called`)
  console.log(`           ✅ User clicks "Reject" → nothing sent`)
}, 30000)

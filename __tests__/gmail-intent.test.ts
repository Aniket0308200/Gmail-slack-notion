const formatGmailDraftMock = jest.fn(async (message: string, to: string) => ({
  kind: 'gmail' as const,
  tone: 'professional' as const,
  to,
  subject: 'Project Update',
  body: `Formatted: ${message}`,
  original: message,
}))

jest.mock('../lib/gmail', () => ({
  isGmailConnected: jest.fn(() => true),
}))

jest.mock('../lib/slack', () => ({
  isSlackConnected: jest.fn(() => false),
}))

jest.mock('../lib/notion', () => ({
  isNotionConnected: jest.fn(() => false),
  notionOpenPage: jest.fn(),
  notionSearchPages: jest.fn(),
}))

jest.mock('../lib/tone-formatter', () => ({
  formatGmailDraft: (...args: [string, string]) => formatGmailDraftMock(...args),
  formatSlackDraft: jest.fn(),
  formatNotionEditDraft: jest.fn(),
}))

jest.mock('../lib/planner', () => ({
  buildPlan: jest.fn(async () => ({
    intent: 'send an email',
    tasks: [
      {
        task_id: 't1',
        tool: 'gmail.send_email',
        inputs: { to: 'vivekmahawar.iet@gmail.com', subject: null, body: null },
        input_refs: {},
        depends_on: [],
        is_destructive: false,
        requires_approval: false,
        reason: 'send email',
      },
    ],
    requires_approval: false,
    missing_inputs: ['gmail.send_email:subject'],
  })),
}))

import { detectGmailSendIntent, runChat } from '../lib/groq-tools'

describe('detectGmailSendIntent', () => {
  it('detects "send a a mail" phrasing with trailing body text', () => {
    expect(detectGmailSendIntent('send a a mail vivekmahawar.iet@gmail.com how about the project')).toEqual({
      to: 'vivekmahawar.iet@gmail.com',
      isIntent: true,
      bodyText: 'how about the project',
    })
  })

  it('detects "send mail to" phrasing', () => {
    expect(detectGmailSendIntent('send mail to vivekmahawar.iet@gmail.com about the project')).toEqual({
      to: 'vivekmahawar.iet@gmail.com',
      isIntent: true,
      bodyText: 'about the project',
    })
  })

  it('detects "compose an email" phrasing', () => {
    expect(detectGmailSendIntent('compose an email vivekmahawar.iet@gmail.com project update')).toEqual({
      to: 'vivekmahawar.iet@gmail.com',
      isIntent: true,
      bodyText: 'project update',
    })
  })

  it('detects direct "email <address>" phrasing', () => {
    expect(detectGmailSendIntent('email vivekmahawar.iet@gmail.com that deployment is done')).toEqual({
      to: 'vivekmahawar.iet@gmail.com',
      isIntent: true,
      bodyText: 'that deployment is done',
    })
  })

  it('detects "Send a Gmail to" phrasing', () => {
    expect(detectGmailSendIntent('Send a Gmail to ac4photos0308@gmail.com leave application for sick in 2 days')).toEqual({
      to: 'ac4photos0308@gmail.com',
      isIntent: true,
      bodyText: 'leave application for sick in 2 days',
    })
  })

  it('does not misclassify search requests', () => {
    expect(detectGmailSendIntent('search mail from last week')).toEqual({
      to: null,
      isIntent: false,
      bodyText: '',
    })
  })

  it('does not misclassify inbox browsing requests', () => {
    expect(detectGmailSendIntent('show my emails about project')).toEqual({
      to: null,
      isIntent: false,
      bodyText: '',
    })
  })

  it('does not misclassify general mail complaints', () => {
    expect(detectGmailSendIntent('mail is not working')).toEqual({
      to: null,
      isIntent: false,
      bodyText: '',
    })
  })
})

describe('runChat Gmail draft interception', () => {
  beforeEach(() => {
    formatGmailDraftMock.mockClear()
  })

  it('formats the trailing query into a draft with a generated subject for direct send commands', async () => {
    const result = await runChat(
      'send a a mail vivekmahawar.iet@gmail.com how about the project',
      [],
      'llama-3.3-70b-versatile',
    )

    expect(result.action_type).toBe('draft_gmail')
    expect(result.reply).toContain('vivekmahawar.iet@gmail.com')
    expect(result.reply).not.toContain('need a bit more information')
    expect(formatGmailDraftMock).toHaveBeenCalledTimes(1)
    expect(formatGmailDraftMock).toHaveBeenCalledWith(
      'how about the project',
      'vivekmahawar.iet@gmail.com',
      'llama-3.3-70b-versatile',
    )
    expect(result.action_data && 'draft' in result.action_data ? result.action_data.draft : null).toMatchObject({
      kind: 'gmail',
      to: 'vivekmahawar.iet@gmail.com',
      subject: 'Project Update',
      body: 'Formatted: how about the project',
    })
  })

  it('still uses the formatter when the user explicitly asks for polishing', async () => {
    const result = await runChat(
      'send a mail vivekmahawar.iet@gmail.com saying "how about the project" make it professional',
      [],
      'llama-3.3-70b-versatile',
    )

    expect(result.action_type).toBe('draft_gmail')
    expect(formatGmailDraftMock).toHaveBeenCalledTimes(1)
    const draft = result.action_data && 'draft' in result.action_data ? result.action_data.draft : null
    expect(draft && 'subject' in draft ? draft.subject : null).toBe('Project Update')
  })
})

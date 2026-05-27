import { resolveChannelId, resolveUserId } from '../lib/slack'

describe('Slack Name-to-ID Resolution Engine', () => {
  test('resolveChannelId resolves channel names to IDs', async () => {
    const id1 = await resolveChannelId('#general')
    const id2 = await resolveChannelId('general')
    console.log('Resolved #general ID:', id1)
    console.log('Resolved general ID:', id2)
    expect(id1).toBeTruthy()
    expect(id1).toMatch(/^[CG][A-Z0-9]{8,}$/)
    expect(id1).toBe(id2)
  })

  test('resolveUserId resolves usernames and @ handles to IDs', async () => {
    const id1 = await resolveUserId('@aniketchouhan')
    const id2 = await resolveUserId('aniketchouhan')
    console.log('Resolved @aniketchouhan ID:', id1)
    console.log('Resolved aniketchouhan ID:', id2)
    expect(id1).toBeTruthy()
    expect(id1).toMatch(/^U[A-Z0-9]{8,}$/)
    expect(id1).toBe(id2)
  })
})

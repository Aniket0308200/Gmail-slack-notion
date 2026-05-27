import { cleanAndFormatTextLocal } from '../lib/tone-formatter'

describe('cleanAndFormatTextLocal advanced text cleaning engine', () => {
  it('corrects spelling mistakes intelligently', () => {
    const raw = 'i have a isshuee in my ssystem the betery is not working propwrly'
    const cleaned = cleanAndFormatTextLocal(raw)
    expect(cleaned).toBe('I have an issue in my system. The battery is not working properly.')
  })

  it('corrects spelling and formats address clauses for the custom example', () => {
    const raw = 'my copi cover is veri bad so pleaes rahul change my copy cober'
    const cleaned = cleanAndFormatTextLocal(raw)
    expect(cleaned).toBe('My copy cover is very bad, so please Rahul, change my copy cover.')
  })

  it('corrects a to an before vowel sounds', () => {
    const cases = [
      { input: 'it is a issue', output: 'It is an issue.' },
      { input: 'send a email', output: 'Send an email.' },
      { input: 'need a update', output: 'Need an update.' },
      { input: 'there was a incident', output: 'There was an incident.' },
    ]
    for (const c of cases) {
      expect(cleanAndFormatTextLocal(c.input)).toBe(c.output)
    }
  })

  it('fixes capitalization of services, proper nouns, and pronoun I', () => {
    const raw = 'i sent a slack message and a notion draft and gmail reply. aniket and vivek will help.'
    const cleaned = cleanAndFormatTextLocal(raw)
    expect(cleaned).toBe('I sent a Slack message and a Notion draft and Gmail reply. Aniket and Vivek will help.')
  })

  it('splits run-on sentence clauses at key transitions', () => {
    const raw = 'please update the system the workspace is not working properly i need help'
    const cleaned = cleanAndFormatTextLocal(raw)
    expect(cleaned).toBe('Please update the system. The workspace is not working properly. I need help.')
  })

  it('handles questions and standard ending punctuation automatically', () => {
    const question = 'how about the project'
    expect(cleanAndFormatTextLocal(question)).toBe('How about the project?')

    const statement = 'the deployment is completed'
    expect(cleanAndFormatTextLocal(statement)).toBe('The deployment is completed.')
  })
})

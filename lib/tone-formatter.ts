/**
 * tone-formatter.ts
 * Detects the tone of a user message and formats it into a proper
 * Gmail or Slack message. Returns a draft — not sent until confirmed.
 */

import Groq from 'groq-sdk'

export type Tone = 'professional' | 'formal' | 'casual' | 'friendly' | 'urgent'

export interface GmailDraft {
  kind: 'gmail'
  tone: Tone
  to: string
  subject: string
  body: string
  original: string
}

export interface SlackRecipient {
  id: string            // channel_id or user_id
  name: string          // "#general" or "Vivek Mahawar"
  is_dm: boolean        // true = DM (user), false = channel
}

export interface SlackDraft {
  kind: 'slack'
  tone: Tone
  channel: string        // primary recipient id (backward compat)
  text: string
  original: string
  is_dm?: boolean        // true when targeting a person, not a channel (backward compat)
  display_name?: string  // primary recipient name (backward compat)
  // Multi-recipient support
  recipients?: SlackRecipient[]
}

export type MessageDraft = GmailDraft | SlackDraft

// ── Tone detection ─────────────────────────────────────────────────────────────

function detectTone(message: string): Tone {
  const m = message.toLowerCase()
  if (/urgent|asap|immediately|critical|emergency|right now/.test(m)) return 'urgent'
  if (/sir|ma'am|kindly|respectfully|dear|formal|official|request/.test(m)) return 'formal'
  if (/hey|hi|lol|thanks|cool|awesome|great|buddy|mate/.test(m)) return 'friendly'
  if (/meeting|report|update|status|deadline|project|schedule/.test(m)) return 'professional'
  return 'casual'
}

// ── Local Text Cleaning, Punctuation and Spelling Corrector ─────────────────────

export function cleanAndFormatTextLocal(text: string): string {
  if (!text) return ''

  // Extract and preserve email addresses using placeholders to protect them from spacing/spell checks
  const emails: string[] = []
  let cleaned = text.replace(/\b[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\b/g, (match) => {
    emails.push(match)
    return `__EMAIL_PLACEHOLDER_${emails.length - 1}__`
  })

  // 1. Collapse multiple spaces and trim
  cleaned = cleaned.trim()
    .replace(/[ \t]+/g, ' ')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')

  // 2. Dictionary of common spelling, grammar, and syntax corrections
  const corrections: [RegExp, string | ((...args: any[]) => string)][] = [
    // Standalone pronoun I and common contractions
    [/\bi\b/g, 'I'],
    [/\bi'm\b/gi, "I'm"],
    [/\bim\b/gi, "I'm"],
    [/\bive\b/gi, "I've"],
    [/\bi've\b/gi, "I've"],
    [/\bid\b/gi, "I'd"],
    [/\bi'd\b/gi, "I'd"],
    [/\bill\b/gi, "I'll"],
    [/\bi'll\b/gi, "I'll"],

    // General chat short-hands & grammar fixes
    [/\bu\b/gi, 'you'],
    [/\br\b/gi, 'are'],
    [/\bur\b/gi, 'your'],
    [/\byour\s+welcome\b/gi, "you're welcome"],
    [/\bur\s+welcome\b/gi, "you're welcome"],
    [/\bhows\b/gi, "how's"],
    [/\bwhats\b/gi, "what's"],
    [/\bwheres\b/gi, "where's"],
    [/\bwhens\b/gi, "when's"],
    [/\bwhys\b/gi, "why's"],
    [/\bthats\b/gi, "that's"],
    [/\btheres\b/gi, "there's"],
    [/\bit\s+s\b/gi, "it's"],
    [/\bits\b(?=\s+([a-z]+ing|good|bad|fine|ok|great|awesome|properly|not|done|working|ready))/gi, "it's"],

    // Verb contractions / spelling
    [/\bdont\b/gi, "don't"],
    [/\bcant\b/gi, "can't"],
    [/\bwont\b/gi, "won't"],
    [/\bhav\b/gi, 'have'],
    [/\bhasnt\b/gi, "hasn't"],
    [/\bhadnt\b/gi, "hadn't"],
    [/\bshoud\b/gi, 'should'],
    [/\bshoudnt\b/gi, "shouldn't"],
    [/\bcoud\b/gi, 'could'],
    [/\bcoudnt\b/gi, "couldn't"],
    [/\bwoud\b/gi, 'would'],
    [/\bwoudnt\b/gi, "wouldn't"],
    [/\bshouldnt\b/gi, "shouldn't"],
    [/\bcouldnt\b/gi, "couldn't"],
    [/\bwouldnt\b/gi, "wouldn't"],
    [/\bshouldve\b/gi, "should have"],
    [/\bcouldve\b/gi, "could have"],
    [/\bwouldve\b/gi, "would have"],
    [/\bwanna\b/gi, "want to"],
    [/\bgonna\b/gi, "going to"],
    [/\bgotta\b/gi, "got to"],
    [/\bplse\b/gi, 'please'],
    [/\bplz\b/gi, 'please'],
    [/\bpleas\b/gi, 'please'],
    [/\bplese\b/gi, 'please'],
    [/\bthx\b/gi, 'thanks'],
    [/\bthnks\b/gi, 'thanks'],
    [/\bthanku\b/gi, 'thanks'],

    // Spelling typos (general)
    [/\bbecuase\b/gi, 'because'],
    [/\bbecouse\b/gi, 'because'],
    [/\babot\b/gi, 'about'],
    [/\babount\b/gi, 'about'],
    [/\btomorow\b/gi, 'tomorrow'],
    [/\btomorrow\b/gi, 'tomorrow'],
    [/\btommorrow\b/gi, 'tomorrow'],
    [/\byestarday\b/gi, 'yesterday'],
    [/\byesturday\b/gi, 'yesterday'],
    [/\brecieve\b/gi, 'receive'],
    [/\brecieving\b/gi, 'receiving'],
    [/\brecieved\b/gi, 'received'],
    [/\bseperate\b/gi, 'separate'],
    [/\bseperated\b/gi, 'separated'],
    [/\bgoverment\b/gi, 'government'],
    [/\boccured\b/gi, 'occurred'],
    [/\btruely\b/gi, 'truly'],
    [/\bwierd\b/gi, 'weird'],
    [/\baccomodate\b/gi, 'accommodate'],
    [/\bimmediatly\b/gi, 'immediately'],
    [/\bdefinately\b/gi, 'definitely'],
    [/\bhelpfull\b/gi, 'helpful'],
    [/\busefull\b/gi, 'useful'],
    [/\bavailabe\b/gi, 'available'],
    [/\bposible\b/gi, 'possible'],
    [/\brequried\b/gi, 'required'],
    [/\bprepar\b/gi, 'prepare'],
    [/\bdocumnet\b/gi, 'document'],
    [/\bshedules?\b/gi, 'schedule'],
    [/\bappologize\b/gi, 'apologize'],
    [/\bapologise\b/gi, 'apologize'],
    [/\bconferrence\b/gi, 'conference'],
    [/\bdissapointed\b/gi, 'disappointed'],
    [/\bembarass\b/gi, 'embarrass'],
    [/\benviroment\b/gi, 'environment'],
    [/\bexistance\b/gi, 'existence'],
    [/\bfoward\b/gi, 'forward'],
    [/\bhappenend\b/gi, 'happened'],
    [/\bintrest\b/gi, 'interest'],
    [/\bknowlege\b/gi, 'knowledge'],
    [/\bneccessary\b/gi, 'necessary'],
    [/\btought\b/gi, 'thought'],
    [/\buntill\b/gi, 'until'],
    [/\breffer\b/gi, 'refer'],
    [/\bsucess\b/gi, 'success'],
    [/\bsucessful\b/gi, 'successful'],
    [/\bwether\b/gi, 'whether'],
    [/\bwelcom\b/gi, 'welcome'],
    [/\bsometing\b/gi, 'something'],
    [/\bnothin\b/gi, 'nothing'],
    [/\bmsg\b/gi, 'message'],
    [/\bmsgs\b/gi, 'messages'],

    // User's specific typos from the requests
    [/\bisshuee\b/gi, 'issue'],
    [/\bssystem\b/gi, 'system'],
    [/\bbetery\b/gi, 'battery'],
    [/\bpropwrly\b/gi, 'properly'],
    [/\bcopi\b/gi, 'copy'],
    [/\bcober\b/gi, 'cover'],
    [/\bveri\b/gi, 'very'],
    [/\bpleaes\b/gi, 'please'],
    [/\bseek\b/gi, 'sick'],

    // App & service specific corrections
    [/\bworkpace\b/gi, 'workspace'],
    [/\bconnet\b/gi, 'connect'],
    [/\bconneted\b/gi, 'connected'],
    [/\bconneting\b/gi, 'connecting'],
    [/\bsalck\b/gi, 'Slack'],
    [/\bslack\b/gi, 'Slack'],
    [/\bsflick\b/gi, 'Slack'],
    [/\bgmail\b/gi, 'Gmail'],
    [/\bnotion\b/gi, 'Notion'],
    [/\bdeploye\b/gi, 'deployed'],
    [/\bdeployement\b/gi, 'deployment'],
    [/\bcomplet\b/gi, 'complete'],
    [/\bcompleted\b/gi, 'completed'],
    [/\brepond\b/gi, 'respond'],
    [/\bresponce\b/gi, 'response'],
    [/\brespose\b/gi, 'response'],

    // Grammar & sentence improvement heuristics
    [/\bis\s+not\s+connect\b/gi, 'is not connected'],
    [/\bisnt\s+connect\b/gi, 'is not connected'],
    [/\bnot\s+connet\b/gi, 'not connected'],
    [/\bnot\s+connect\b/gi, 'not connected'],
    [/\bneed\s+update\b/gi, 'need an update'],
    [/\bhow\s+about\s+project\b/gi, 'how about the project'],
    [/\bthanks\s+for\s+help\b/gi, 'thanks for your help'],
    [/\bask\s+about\s+project\b/gi, 'ask about the project'],
    [/\bleave\s+for\s+(\d+)\s+days?\b/gi, 'leave for $1 days'],

    // Correct 'a' -> 'an' before words starting with vowel sounds (a, e, i, o, u)
    [/\ba\s+(issue|error|update|email|incident|urgent|important|unusual|incorrect|operational|active|empty|hour|honest)\b/gi, 'an $1'],

    // Fix run-on sentences / smashed clauses with period and capitalization
    [/\b(system|computer|laptop|device|account|connection|workspace|slack|gmail|notion|here|done|completed|properly|today|yesterday|tomorrow)\s+(the|please|thanks|let|i|we|you|it|my|your|this|our|he|she|they)\b/gi, (match, p1, p2) => {
      const capitalizedP2 = p2.charAt(0).toUpperCase() + p2.slice(1)
      return `${p1}. ${capitalizedP2}`
    }],

    // Add comma before 'so' when starting clauses
    [/\bso\s+(please|i|we|you|they|he|she|let|thanks)\b/gi, ', so $1'],

    // Add comma and handle capitalization of names in vocative address
    [/\b(please|thanks|dear)\s+(Rahul|Vivek|Aniket)\b/gi, '$1 $2,'],
    [/\b(Rahul|Vivek|Aniket)\s+(change|do|send|make|create|update|post)\b/gi, '$1, $2'],
  ]

  for (const [pattern, replacement] of corrections) {
    if (typeof replacement === 'function') {
      cleaned = cleaned.replace(pattern, replacement)
    } else {
      cleaned = cleaned.replace(pattern, replacement)
    }
  }

  // Days of the week capitalization
  const days = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']
  for (const day of days) {
    cleaned = cleaned.replace(new RegExp(`\\b${day}\\b`, 'gi'), day.charAt(0).toUpperCase() + day.slice(1))
  }

  // Months capitalization
  const months = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']
  for (const month of months) {
    cleaned = cleaned.replace(new RegExp(`\\b${month}\\b`, 'gi'), month.charAt(0).toUpperCase() + month.slice(1))
  }

  // Names capitalization
  const names = ['vivek', 'mahawar', 'aniket', 'chouhan', 'rahul']
  for (const name of names) {
    cleaned = cleaned.replace(new RegExp(`\\b${name}\\b`, 'gi'), name.charAt(0).toUpperCase() + name.slice(1))
  }

  // 3. Fix punctuation spacing
  cleaned = cleaned
    .replace(/\s*([.,!?;:])\s*/g, '$1 ')
    .replace(/\s+$/g, '')

  // 4. Split into paragraphs and format sentence capitalization / ending punctuation
  const paragraphs = cleaned.split('\n')
  const processedParagraphs = paragraphs.map(paragraph => {
    if (!paragraph.trim()) return ''

    const sentences = paragraph.match(/[^.!?]+(?:[.!?]+|$)/g) || [paragraph]
    const processedSentences = sentences.map(sentenceStr => {
      let sentence = sentenceStr.trim()
      if (!sentence) return ''

      // Capitalize first letter
      sentence = sentence.charAt(0).toUpperCase() + sentence.slice(1)

      // Ensure correct sentence ending punctuation
      if (!/[.!?]$/.test(sentence)) {
        const isQuestion = /^(?:how|what|why|when|where|who|which|is|are|can|could|would|should|will|do|does|did|may)\b/i.test(sentence)
        sentence += isQuestion ? '?' : '.'
      }

      return sentence
    })

    return processedSentences.filter(Boolean).join(' ')
  })

  let result = processedParagraphs.join('\n')
  for (let i = 0; i < emails.length; i++) {
    result = result.replace(`__EMAIL_PLACEHOLDER_${i}__`, emails[i])
  }
  return result
}

// ── Groq formatter ────────────────────────────────────────────────────────────

function groqClient() {
  return new Groq({ apiKey: process.env.GROQ_API_KEY })
}

// ── Gmail draft formatter ─────────────────────────────────────────────────────

// Extract core message and instructions from "saying 'X' make it Y" patterns
function parseEmailInstruction(userMessage: string): { coreMessage: string; instructions: string } {
  // Pattern: saying "X" <instructions>  OR  saying 'X' <instructions>
  const sayingMatch = userMessage.match(/saying\s+["'](.+?)["']\s*(.*)/i)
  if (sayingMatch) {
    return {
      coreMessage: sayingMatch[1].trim(),
      instructions: sayingMatch[2].trim(),
    }
  }
  // No "saying" pattern — whole message is the instruction
  return { coreMessage: userMessage, instructions: '' }
}

export async function formatGmailDraft(
  originalMessage: string,
  to: string,
  model = 'llama-3.3-70b-versatile',
): Promise<GmailDraft> {
  const cleanedMessage = cleanAndFormatTextLocal(originalMessage)
  const { coreMessage, instructions } = parseEmailInstruction(cleanedMessage)
  const tone = detectTone(cleanedMessage)

  const toneGuide: Record<Tone, string> = {
    professional: 'Brief and direct. One greeting line, 2–3 short sentences for the message, one sign-off line. No filler.',
    formal: 'Formal but concise. "Dear Sir/Madam", 2–3 precise sentences, "Yours sincerely" sign-off. No padding.',
    casual: 'Short and warm. One friendly line, 1–2 sentences max, casual sign-off.',
    friendly: 'Upbeat but brief. Warm one-liner greeting, 2 sentences, friendly sign-off.',
    urgent: 'Ultra-concise. [URGENT] in subject, 1–2 action sentences only, sign-off.',
  }

  const instructionBlock = instructions
    ? `\nFORMATTING INSTRUCTIONS: ${instructions}`
    : ''

  const prompt = `You are a concise professional email writer. Write a SHORT, PRECISE email.

RECIPIENT: ${to}
CORE MESSAGE: "${coreMessage}"${instructionBlock}
TONE: ${tone} — ${toneGuide[tone]}

RULES:
1. Keep the body to 3–5 sentences MAX (unless instructions say "long email")
2. Fix spelling/grammar errors
3. No filler phrases ("I hope this email finds you well", "Please do not hesitate", etc.)
4. No "[Name]" placeholders — leave greeting generic if no name given
5. If instructions say "long email" — write up to 3 paragraphs only
6. If message is unprofessional — reframe it diplomatically in one sentence
7. Subject must be specific (not generic "Important" or "Update")

Return ONLY valid JSON:
{
  "subject": "...",
  "body": "..."
}`

  let subject = ''
  let body = ''

  try {
    const res = await groqClient().chat.completions.create({
      model,
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.4,
      max_tokens: 500,
    })

    const raw = (res.choices[0].message.content ?? '').trim()

    // ── Attempt 1: standard JSON parse ──────────────────────────────────────────
    try {
      const jsonStr = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim()
      const parsed = JSON.parse(jsonStr) as { subject?: string; body?: string }
      subject = parsed.subject?.trim() ?? ''
      body = parsed.body?.trim() ?? ''
    } catch { /* fall through */ }

    // ── Attempt 2: regex extraction (handles malformed JSON) ────────────────────
    if (!subject) {
      const subjectMatch = raw.match(/"subject"\s*:\s*"([^"]+)"/i)
        ?? raw.match(/subject[:\-]\s*(.+?)(?:\n|body:|$)/i)
      subject = subjectMatch?.[1]?.trim().replace(/^["']|["']$/g, '') ?? ''
    }
    if (!body) {
      const bodyMatch = raw.match(/"body"\s*:\s*"([\s\S]+?)"\s*}/i)
        ?? raw.match(/body[:\-]\s*([\s\S]+?)(?:\n{2,}|$)/i)
      body = bodyMatch?.[1]?.trim().replace(/\\n/g, '\n').replace(/^["']|["']$/g, '') ?? ''
    }

    // ── Attempt 3: treat full raw as body and generate subject ──────────────────
    if (!body) {
      // Strip any JSON-like wrapping and use raw as body
      body = raw.replace(/^\{[\s\S]*"body"\s*:\s*"?/i, '').replace(/"?\s*\}$/, '').trim()
      if (!body) body = coreMessage
    }
  } catch (err) {
    console.warn('[formatGmailDraft] Groq API call failed, using graceful fallback:', err)
    body = coreMessage
  }

  // ── Attempt 4: generate subject from coreMessage if still missing ────────────
  if (!subject || subject === 'No Subject') {
    // Auto-generate subject from content keywords
    const msgLower = coreMessage.toLowerCase()
    if (/project|progress|status|update/.test(msgLower)) subject = 'Project Status Update'
    else if (/meeting|schedule|tomorrow|agenda/.test(msgLower)) subject = 'Meeting Request'
    else if (/leave|vacation|day off|absent/.test(msgLower)) subject = 'Leave Request'
    else if (/payment|pending|invoice|amount/.test(msgLower)) subject = 'Payment Follow-Up'
    else if (/feedback|review|opinion/.test(msgLower)) subject = 'Request for Feedback'
    else if (/urgent|asap|immediately|critical/.test(msgLower)) subject = 'Urgent: Action Required'
    else if (/sorry|apolog|inconvenience/.test(msgLower)) subject = 'Apologies and Resolution'
    else if (/proposal|business|offer/.test(msgLower)) subject = 'Business Proposal'
    else if (/follow.?up|checking in/.test(msgLower)) subject = 'Following Up'
    else if (/deadline|due|overdue/.test(msgLower)) subject = 'Deadline Reminder'
    else {
      // Use first meaningful words of coreMessage as subject
      const words = coreMessage.split(/\s+/).filter(w => w.length > 3).slice(0, 5)
      subject = words.length > 0
        ? words.map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ')
        : 'Message from Vivek'
    }
  }

  // Ensure body has proper email structure — never expose raw input as-is
  if (!body || body.length < 10 || body.trim() === coreMessage.trim()) {
    const greeting = tone === 'formal' ? 'Dear Sir/Madam,' : 'Hello,'
    const signoff = tone === 'formal' ? '\n\nYours sincerely,\nVivek' : '\n\nBest regards,\nVivek'

    // Provide a slightly more detailed, professional template for the fallback
    let messageBody = coreMessage
    if (coreMessage.length < 35) {
      messageBody = `I hope you are doing well. I wanted to reach out regarding the following matter:\n\n"${coreMessage}"\n\nPlease let me know if you have any updates or if you need any further information on this.`
    }
    body = `${greeting}\n\n${messageBody}${signoff}`
  }

  return { kind: 'gmail', tone, to, subject, body, original: originalMessage }
}

// ── Slack draft formatter ─────────────────────────────────────────────────────

export async function formatSlackDraft(
  originalMessage: string,
  channel: string,
  model = 'llama-3.3-70b-versatile',
): Promise<SlackDraft> {
  const cleanedMessage = cleanAndFormatTextLocal(originalMessage)
  const tone = detectTone(cleanedMessage)

  const toneGuide: Record<Tone, string> = {
    professional: 'Clear structured message. Use *bold* for key points. Bullet points with dashes. No emoji unless relevant.',
    formal: 'Formal tone. No emoji. Use complete sentences and proper punctuation.',
    casual: 'Conversational. Short sentences. Can use emoji sparingly.',
    friendly: 'Warm and positive. Use relevant emoji. Bullet points for clarity.',
    urgent: '🚨 Start with urgent marker. Bold the action required. Very concise.',
  }

  const prompt = `You are a Slack message formatter. Format this user message for Slack.

TONE: ${tone} — ${toneGuide[tone]}
CHANNEL: ${channel}
USER MESSAGE: "${cleanedMessage}"

Return ONLY valid JSON:
{
  "text": "..."
}

Slack formatting rules:
- *bold* for emphasis
- \`code\` for technical terms
- Bullet lists with dashes (-)
- Line breaks with \\n
- Correct grammar and spelling
- Expand the message appropriately for the tone
- For professional/formal: add context and structure
- For casual/friendly: keep it natural but clear`

  let text = cleanedMessage

  try {
    const res = await groqClient().chat.completions.create({
      model,
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.4,
      max_tokens: 600,
    })

    const raw = res.choices[0].message.content ?? '{}'
    const jsonStr = raw.replace(/```json|```/g, '').trim()
    const parsed = JSON.parse(jsonStr) as { text?: string }
    text = parsed.text ?? text
  } catch (err) {
    console.warn('[formatSlackDraft] Groq API call failed, using graceful fallback:', err)
    text = cleanedMessage
  }

  return { kind: 'slack', tone, channel, text, original: originalMessage }
}

// ── Notion edit draft formatter ───────────────────────────────────────────────

export interface NotionEditDraft {
  kind: 'notion_edit'
  page_id: string
  page_title: string
  instruction: string
  new_content: string
  original_content: string
}

// ── Section extraction helpers ────────────────────────────────────────────────

export function extractSectionInfo(content: string, sectionName: string): {
  found: boolean; sectionContent: string; startLine: number; endLine: number; headingLevel: number
} {
  const lines = content.split('\n')
  const ql = sectionName.toLowerCase().trim()
  for (let i = 0; i < lines.length; i++) {
    const hMatch = lines[i].match(/^(#{1,3})\s+(.+)/)
    if (!hMatch) continue
    const level = hMatch[1].length
    const title = hMatch[2].trim().toLowerCase()
    if (title === ql || title.includes(ql) || ql.includes(title)) {
      let end = lines.length
      for (let j = i + 1; j < lines.length; j++) {
        const nextH = lines[j].match(/^(#{1,3})\s+/)
        if (nextH && nextH[1].length <= level) { end = j; break }
      }
      return { found: true, sectionContent: lines.slice(i, end).join('\n'), startLine: i, endLine: end, headingLevel: level }
    }
  }
  return { found: false, sectionContent: '', startLine: -1, endLine: -1, headingLevel: 0 }
}

function detectTargetSection(instruction: string): string | null {
  const patterns = [
    /(?:update|edit|modify|change|add to|fill|replace|in|under|inside)\s+(?:the\s+)?["']?([A-Za-z][A-Za-z\s]{2,30}?)["']?\s+section/i,
    /["']([A-Za-z][A-Za-z\s]{2,30}?)["']\s+section/i,
  ]
  for (const p of patterns) {
    const m = instruction.match(p)
    if (m?.[1] && m[1].trim().length > 2) return m[1].trim()
  }
  return null
}

function replaceSection(fullContent: string, startLine: number, endLine: number, newSection: string): string {
  const lines = fullContent.split('\n')
  const before = lines.slice(0, startLine).join('\n')
  const after = lines.slice(endLine).join('\n')
  return [before, newSection, after].filter(Boolean).join('\n\n')
}

// ── Shared markdown format rules ──────────────────────────────────────────────

const MD_RULES = `MARKDOWN FORMAT RULES (strictly follow):
- Tables (REQUIRED for any table request):
  | Header1 | Header2 | Header3 |
  |---------|---------|---------|
  | value1  | value2  | value3  |
  (must start and end with |, separator row uses ---)
- Headings: # H1  ## H2  ### H3
- Bullets: - item
- Numbered: 1. item  2. item
- Tasks: - [ ] pending  - [x] done
- Quote: > text
- Callout: >> text
- Divider: ---
- Bold: **text**  Italic: *text*  Code: \`text\`
Return ONLY markdown. No explanation, no code fence wrapper.`

export async function formatNotionEditDraft(
  instruction: string,
  pageId: string,
  pageTitle: string,
  currentContent: string,
  model = 'llama-3.3-70b-versatile',
): Promise<NotionEditDraft> {
  const cleanedInstruction = cleanAndFormatTextLocal(instruction)

  // Detect if instruction targets a specific section
  const targetSection = detectTargetSection(cleanedInstruction)
  const sectionInfo = targetSection ? extractSectionInfo(currentContent, targetSection) : null

  let prompt: string

  if (sectionInfo?.found && targetSection) {
    // ── Section-only prompt (surgical) ───────────────────────────────────────
    const headings = currentContent.split('\n').filter(l => /^#{1,3}\s/.test(l)).join('\n')
    prompt = `You are a Notion page editor. Update ONLY the "${targetSection}" section.

PAGE: "${pageTitle}"
INSTRUCTION: "${cleanedInstruction}"

PAGE SECTIONS (for context, do NOT modify these):
${headings}

CURRENT "${targetSection}" SECTION:
${sectionInfo.sectionContent}

Return the UPDATED "${targetSection}" SECTION ONLY (keep its heading).

${MD_RULES}`
  } else {
    // ── Full-page prompt ──────────────────────────────────────────────────────
    prompt = `You are a Notion page editor. Apply the instruction and return the COMPLETE updated page.

PAGE: "${pageTitle}"
INSTRUCTION: "${cleanedInstruction}"

CURRENT CONTENT:
${currentContent || '(empty — generate full content appropriate for the page title and instruction)'}

RULES:
- Preserve all existing content. Only add or change what the instruction asks.
- If the instruction asks to add/make/create/insert a TABLE — always produce a proper markdown table.
- If a specific section is mentioned — only change that section.

${MD_RULES}`
  }

  let cleanOutput = currentContent

  try {
    const res = await groqClient().chat.completions.create({
      model,
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.2,
      max_tokens: 2000,
    })

    const rawOutput = res.choices[0].message.content?.trim() ?? currentContent
    // Strip any accidental markdown code fence wrapper the LLM might add
    cleanOutput = rawOutput.replace(/^```(?:markdown)?\n?/, '').replace(/\n?```$/, '').trim()
  } catch (err) {
    console.warn('[formatNotionEditDraft] Groq API call failed, using graceful fallback:', err)
    if (currentContent) {
      cleanOutput = `${currentContent}\n\n### Updated Section\n${cleanedInstruction}`
    } else {
      cleanOutput = `# ${pageTitle}\n\n${cleanedInstruction}`
    }
  }

  const newContent = sectionInfo?.found && targetSection
    ? replaceSection(currentContent, sectionInfo.startLine, sectionInfo.endLine, cleanOutput)
    : cleanOutput

  return { kind: 'notion_edit', page_id: pageId, page_title: pageTitle, instruction: instruction, new_content: newContent, original_content: currentContent }
}

// ── Auto-fill for empty Notion pages ─────────────────────────────────────────

export async function autoFillNotionPage(
  title: string,
  model = 'llama-3.3-70b-versatile',
): Promise<string> {
  try {
    const prompt = `Generate professional Notion page content for a page titled: "${title}"

Auto-detect the type based on the title and generate appropriate content:
- Meeting Notes → agenda, attendees, discussion, action items, decisions
- Task Tracker / To Do → task table with status/priority/deadline columns
- Daily Notes / Journal → date sections, work, learning, issues
- Project Plan → overview, goals, timeline, milestones, risks
- Personal Dashboard → goals, today's tasks, notes, progress tracker
- Any other → relevant professional sections

Use markdown:
- # for title, ## for sections, ### for subsections
- Tables with | col | col | format
- - [ ] for tasks, - for bullets
- > for callouts
- --- for dividers

Write at least 300 words of real, useful content. No placeholder text.`

    const res = await groqClient().chat.completions.create({
      model,
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.5,
      max_tokens: 1500,
    })

    return res.choices[0].message.content?.trim() ?? `## ${title}\n\nContent goes here.`
  } catch (err) {
    console.warn('[autoFillNotionPage] Groq API call failed, using graceful fallback:', err)
    return `## ${title}\n\nThis page was created automatically. Add content or use the AI edit feature to update it.`
  }
}


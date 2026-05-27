import { NextRequest, NextResponse } from 'next/server'
import { runChat, ChatMessage } from '@/lib/groq-tools'
import { createConversation, appendMessage, getConversation } from '@/lib/memory'
import { cleanAndFormatTextLocal } from '@/lib/tone-formatter'

export async function POST(req: NextRequest) {
  try {
    const body = await req.json() as {
      message: string
      conversation_id?: string
      model?: string
    }

    const { message, model } = body
    if (!message?.trim()) {
      return NextResponse.json({ error: 'Message is required' }, { status: 400 })
    }

    // Automatically clean and format the incoming message
    const cleanedMessage = cleanAndFormatTextLocal(message)

    let convId = body.conversation_id
    if (!convId) {
      const conv = createConversation()
      convId = conv.conversation_id
    }

    const conv = getConversation(convId)
    const history: ChatMessage[] = conv
      ? conv.messages.map(m => ({ role: m.role, content: m.content }))
      : []

    // Save the polished message to conversation history
    appendMessage(convId, { role: 'user', content: cleanedMessage, tool_calls: [] })

    // Process using the clean, professional message
    const result = await runChat(cleanedMessage, history, model)

    appendMessage(convId, {
      role: 'assistant',
      content: result.reply,
      tool_calls: result.tool_calls,
    })

    return NextResponse.json({
      reply:            result.reply,
      user_message:     cleanedMessage,
      tool_calls:       result.tool_calls,
      conversation_id:  convId,
      needs_connection: result.needs_connection ?? [],
      action_type:      result.action_type ?? null,
      action_data:      result.action_data ?? null,
    })
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'An error occurred'

    // Surface Groq API key errors as a readable reply instead of a raw 500
    if (msg.includes('Invalid API Key') || msg.includes('expired_api_key') || msg.includes('401')) {
      return NextResponse.json({
        reply: '⚠️ The Groq API key is invalid or has expired. Please update **GROQ_API_KEY** in your `.env.local` file and restart the server. You can get a new key at [console.groq.com](https://console.groq.com).',
        user_message: '',
        tool_calls: [],
        conversation_id: null,
        needs_connection: [],
        action_type: null,
        action_data: null,
      })
    }

    console.error('[/api/chat]', msg)
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}

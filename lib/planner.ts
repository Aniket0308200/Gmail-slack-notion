// Layer 2 (Routing) + Layer 1 (Policy): intent classifier and DAG builder.
// Calls Groq once with structured JSON output to produce a task plan.
// After parsing, enriches each task with policy metadata from the tool registry.

import Groq from 'groq-sdk'
import { getAvailableTools, getToolById } from './tool-registry'

// ── Types ─────────────────────────────────────────────────────────────────────

export interface PlannedTask {
  task_id: string
  tool: string                        // registry id e.g. "gmail.send_email"
  inputs: Record<string, unknown>     // known inputs (null = unknown)
  input_refs: Record<string, string>  // input_name → source task_id
  depends_on: string[]
  is_destructive: boolean
  requires_approval: boolean
  reason: string
}

export interface Plan {
  intent: string
  tasks: PlannedTask[]
  requires_approval: boolean          // true if ANY task needs it
  missing_inputs: string[]            // required inputs we couldn't determine
}

// ── LLM-based planner ─────────────────────────────────────────────────────────

function groq() {
  return new Groq({ apiKey: process.env.GROQ_API_KEY })
}

// Routing rules: maps each tool to what it can consume from prior tasks.
// This gives the planner LLM precise guidance without embedding logic in the prompt.
const INPUT_REF_HINTS: Record<string, Record<string, string>> = {
  'notion.create_page':       { content: 'formatted_output' },
  'notion.update_page_content': { content: 'formatted_output' },
  'notion.get_page_content':  { page_id: 'page_id' },
  'notion.update_page_title': { page_id: 'page_id' },
  'notion.archive_page':      { page_id: 'page_id' },
  'notion.duplicate_page':    { page_id: 'page_id' },
  'notion.get_database_items':{ database_id: 'database_id' },
  'gmail.send_email':         { body: 'formatted_output' },
  'gmail.read_message':       { message_id: 'message_id' },
  'gmail.trash_message':      { message_id: 'message_id' },
  'gmail.delete_message':     { message_id: 'message_id' },
  'slack.send_message':       { text: 'formatted_output' },
  'slack.get_messages':       { channel: 'channel_id' },
}

export async function buildPlan(
  userMessage: string,
  connectedServices: string[],
  recentContext: string,
): Promise<Plan> {
  const available = getAvailableTools(connectedServices)

  if (available.length === 0) {
    return { intent: userMessage, tasks: [], requires_approval: false, missing_inputs: [] }
  }

  // Concise tool list for the prompt
  const toolList = available.map(t =>
    `  ${t.id}: ${t.description}` +
    `\n    required: [${t.inputs.join(', ') || 'none'}]` +
    `\n    produces:  [${t.produces.join(', ') || 'none'}]`
  ).join('\n')

  const systemPrompt = `You are a task planner for an AI assistant with Gmail, Slack, and Notion access.
Analyze the user request and produce a minimal JSON execution plan.

AVAILABLE TOOLS:
${toolList}

MEMORY / RECENT NOTION PAGES:
${recentContext || 'none'}

RETURN — valid JSON ONLY, no markdown fences:
{
  "intent": "one-line summary of user goal",
  "tasks": [
    {
      "task_id": "t1",
      "tool": "exact.tool_id",
      "inputs": { "param": "value_or_null" },
      "input_refs": { "param": "t1" },
      "depends_on": [],
      "reason": "why this step"
    }
  ]
}

PLANNING RULES:
1. Use ONLY tool IDs from AVAILABLE TOOLS above.
2. If the user is just chatting or asking a question (no tool action needed), return {"intent":"conversation","tasks":[]}.
3. Fill known inputs directly. Set unknown required inputs to null.
4. If a task needs another task's output, set that input to null and put the source task_id in input_refs.
5. List all prerequisite task_ids in depends_on.
6. Keep the plan minimal — never add steps the user didn't ask for.
7. Destructive actions (delete, trash, archive) are fine to plan; the system handles confirmation.
8. Return ONLY the JSON object.`

  try {
    const response = await groq().chat.completions.create({
      model: 'llama-3.3-70b-versatile',
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userMessage },
      ],
      response_format: { type: 'json_object' },
      temperature: 0,
      max_tokens: 2048,
    })

    const raw = JSON.parse(response.choices[0].message.content ?? '{}') as {
      intent?: string
      tasks?: Array<{
        task_id: string
        tool: string
        inputs?: Record<string, unknown>
        input_refs?: Record<string, string>
        depends_on?: string[]
        reason?: string
      }>
    }

    const tasks: PlannedTask[] = (raw.tasks ?? []).flatMap(t => {
      const spec = getToolById(t.tool)
      if (!spec) return []   // silently drop unknown tool IDs

      return [{
        task_id: t.task_id,
        tool: t.tool,
        inputs: t.inputs ?? {},
        input_refs: t.input_refs ?? {},
        depends_on: t.depends_on ?? [],
        is_destructive: spec.is_destructive,
        requires_approval: spec.requires_approval,
        reason: t.reason ?? '',
      }]
    })

    // Detect missing required inputs (null and no ref)
    const missing = tasks.flatMap(task => {
      const spec = getToolById(task.tool)!
      return spec.inputs.filter(
        inp =>
          (task.inputs[inp] === null || task.inputs[inp] === undefined) &&
          !task.input_refs[inp]
      ).map(inp => `${task.tool}:${inp}`)
    })

    return {
      intent: raw.intent ?? 'Execute user request',
      tasks,
      requires_approval: tasks.some(t => t.requires_approval),
      missing_inputs: [...new Set(missing)],
    }
  } catch (err) {
    console.error('[planner] error:', err)
    // Fallback: empty plan — runChat will respond conversationally
    return { intent: userMessage, tasks: [], requires_approval: false, missing_inputs: [] }
  }
}

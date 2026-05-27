'use client'

import { useState, useEffect, useCallback } from 'react'
import { Mail, MessageSquare, FileText, CheckCircle, XCircle, Loader2, X, RefreshCw } from 'lucide-react'

interface ToolStatus {
  connected: boolean
  metadata: Record<string, string>
}

interface AuthStatus {
  gmail: ToolStatus
  slack: ToolStatus
  notion: ToolStatus
}

const SLACK_CATEGORIES = [
  {
    id: 'dm',
    title: 'Direct Message Send',
    prompts: [
      'Send a Slack message to Rahul The deployment is completed.',
      'Send a direct message to Vivek Please review the testing report.',
    ],
  },
  {
    id: 'channel',
    title: 'Channel Message Send',
    prompts: [
      'Send a Slack message to #general saying "Hello team!"',
      'Post to Slack #hello-team my copi cover is veri bad so pleaes rahul change my copy cober',
    ],
  },
  {
    id: 'multi',
    title: 'Multiple Message Send',
    prompts: [
      'Send to #hello-team, #general and Vivek: the release is ready.',
      'Post to #development, #marketing: checking in on task status.',
      'Send to #testing-team, #announcements saying "Important update for all developers!"',
      'Post to #engineering and Rahul: please check the recent deployment.',
    ],
  },
  {
    id: 'searching',
    title: 'Searching',
    prompts: [
      'Search messages from #development related to deployment.',
      'Find all unread messages from Rahul.',
      'Search Slack for messages containing "issue" from Vivek.',
      'Look for messages with file attachments in #general.',
      'Find Slack messages from yesterday containing the word "meeting".',
      'Search for links or URLs shared in #testing-team.',
      'Find messages where I was mentioned in #announcements.',
      'Search Slack for messages by @Aniket containing "success".',
      'Search Slack for files shared by @Vivek.',
      'Look for reaction emojis in #hello-team.',
    ],
  },
  {
    id: 'listing',
    title: 'Listing',
    prompts: [
      'List all Slack channels.',
      'List all DM conversations.',
      'Show all private channels in my workspace.',
      'Show all joined channels I am a member of.',
      'List all active users currently online.',
      'Show all workspace members and admins.',
      'List all shared files and uploads in Slack.',
      'Show all starred and saved messages.',
      'Show all pinned messages in #general.',
      'List all scheduled messages and reminders.',
    ],
  },
  {
    id: 'create',
    title: 'Create / (Add | Remove)',
    prompts: [
      'Create a channel named #testing-team',
      'Create a Slack channel #project-updates',
      'Make a new channel called design-review',
      'Create a private channel named hr-discussions',
      'Add user @Rahul to #testing-team',
      'Remove user @Aniket from #testing-team',
    ],
  },
  {
    id: 'edit_update',
    title: 'Edit / Update / Rename',
    prompts: [
      'Rename Slack channel #general-chat to #general-discussion',
      'Rename the channel #old-project to #new-project-updates',
      'Change Slack channel name #announcements-temp to #announcements-archive',
      'Rename channel #marketing-old to #marketing-campaigns',
      'Edit the last message in #testing-team and change it to Deployment completed successfully.',
    ],
  },
  {
    id: 'delete',
    title: 'Delete',
    prompts: [
      'Delete the last message from #general.',
      'Delete all messages related to failed deployment logs.',
      'Delete pinned message in #hello-team.',
      'Remove user @Rahul from #testing-team.',
    ],
  },
]

const GMAIL_CATEGORIES = [
  {
    id: 'send',
    title: 'Send Mail',
    prompts: [
      'Send email to xyz123@gmail.com subject Project Completed body Hi Aniket, all tasks are done!',
      'Compose mail to xyz123@gmail.com subject Testing Results body Hi Vivek, tests passed 100%.',
    ],
  },
  {
    id: 'multi',
    title: 'Multiple Mail',
    prompts: [
      'Send email to xyz123@gmail.com: important updates',
      'Compose email to xyz123@gmail.com: check the server log',
    ],
  },
  {
    id: 'search',
    title: 'Search Mail',
    prompts: [
      'Search hello in email',
      'search subject deployment done in email',
      'search from:aniket in email',
      'search payment failed in email',
      'search "meeting today" in email',
    ],
  },
  {
    id: 'list',
    title: 'List Mail',
    prompts: [
      'list all inbox in email',
      'list today emails',
      'list yesterday emails',
      'list this week emails',
      'list last 7 days emails',
      'list emails before 1 May 2020',
      'list emails after 1 May 2020',
      'list emails between 1 May 2020 and 10 May 2020',
      'list emails from 1 May 2020 to 10 May 2020',
      'list today\'s unread emails',
      'list pdf attachments in email',
      'list starred in email',
    ],
  },
  {
    id: 'delete',
    title: 'Delete/Bin Mail',
    prompts: [
      'delete trash in email',
      'delete spam in email',
      'delete today emails',
      'delete yesterday emails',
      'delete this week emails',
      'delete last 30 days emails',
      'delete emails before 1 May 2020',
      'delete emails after 1 May 2020',
      'delete emails between 1 May 2020 and 10 May 2020',
      'delete emails from 1 May 2020 to 10 May 2020',
      'delete today\'s spam emails',
      'delete subject: deployment in email',
    ],
  },
  {
    id: 'favorite',
    title: 'Favorite/Star Mail',
    prompts: [
      'list all inbox in email (click Star icon on the left of any row to star)',
      'list starred mails in email',
    ],
  },
  {
    id: 'reply',
    title: 'Reply Mail',
    prompts: [
      'list all inbox in email (click Reply icon in Actions to type and send reply)',
    ],
  },
  {
    id: 'forward',
    title: 'Forward Mail',
    prompts: [
      'list all inbox in email (click Forward icon in Actions to forward email)',
    ],
  },
]

export default function ConnectionPanel({ onStatusChange }: { onStatusChange?: (status: AuthStatus) => void }) {
  const [status, setStatus] = useState<AuthStatus | null>(null)
  const [loading, setLoading] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [fetching, setFetching] = useState(false)
  const [showSlackPrompts, setShowSlackPrompts] = useState(false)
  const [showGmailPrompts, setShowGmailPrompts] = useState(false)
  const [openCategory, setOpenCategory] = useState<string | null>(null)
  const [openGmailCategory, setOpenGmailCategory] = useState<string | null>(null)

  const handlePromptClick = (promptText: string) => {
    // If the prompt contains guide text, extract the actual command before the parenthesis
    const cleanPrompt = promptText.includes(' (') ? promptText.split(' (')[0] : promptText
    window.dispatchEvent(new CustomEvent('select-prompt', { detail: cleanPrompt }))
  }

  const fetchStatus = useCallback(async () => {
    setFetching(true)
    setError(null)
    try {
      const res = await fetch('/api/auth/status')
      if (!res.ok) throw new Error(`Server error ${res.status}`)
      const data = await res.json() as AuthStatus
      setStatus(data)
      onStatusChange?.(data)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load connection status')
    } finally {
      setFetching(false)
    }
  }, [onStatusChange])

  useEffect(() => {
    fetchStatus()

    // Handle OAuth callback query params
    const params = new URLSearchParams(window.location.search)
    const auth = params.get('auth')
    const authStatus = params.get('status')
    if (auth && authStatus) {
      if (authStatus === 'error') {
        setError(`${auth} connection failed: ${params.get('msg') ?? 'unknown error'}`)
      }
      window.history.replaceState({}, '', '/')
      fetchStatus()
    }
  }, [fetchStatus])

  async function disconnect(tool: 'gmail' | 'slack' | 'notion') {
    setLoading(tool)
    try {
      await fetch('/api/auth/disconnect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tool }),
      })
      await fetchStatus()
    } catch {
      setError(`Failed to disconnect ${tool}`)
    } finally {
      setLoading(null)
    }
  }

  if (!status && fetching) {
    return (
      <div className="flex items-center gap-2 text-text-muted text-xs p-3">
        <Loader2 size={12} className="animate-spin" /> Loading connections…
      </div>
    )
  }

  if (!status && error) {
    return (
      <div className="space-y-2 p-1">
        <p className="text-[11px] text-red-400">{error}</p>
        <button
          onClick={fetchStatus}
          className="flex items-center gap-1 text-[11px] text-accent-purple hover:text-accent-purpleHover transition-colors"
        >
          <RefreshCw size={10} /> Retry
        </button>
      </div>
    )
  }

  if (!status) return null

  const tools = [
    {
      key: 'gmail' as const,
      label: 'Gmail',
      Icon: Mail,
      color: 'text-red-400',
      connectFn: () => { window.location.href = '/api/auth/gmail' },
      meta: status.gmail.metadata?.email,
    },
    {
      key: 'slack' as const,
      label: 'Slack',
      Icon: MessageSquare,
      color: 'text-purple-400',
      connectFn: () => { window.location.href = '/api/auth/slack' },
      meta: status.slack.metadata?.workspace,
    },
    {
      key: 'notion' as const,
      label: 'Notion',
      Icon: FileText,
      color: 'text-blue-400',
      connectFn: () => { window.location.href = '/api/auth/notion' },
      meta: status.notion.metadata?.workspace,
    },
  ]

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between px-1">
        <p className="text-[10px] text-text-muted uppercase tracking-widest">Connections</p>
        <button
          onClick={fetchStatus}
          disabled={fetching}
          className="text-text-muted hover:text-text-primary transition-colors disabled:opacity-40"
          title="Refresh connection status"
        >
          <RefreshCw size={10} className={fetching ? 'animate-spin' : ''} />
        </button>
      </div>

      {error && (
        <div className="flex items-start gap-2 bg-red-900/20 border border-red-500/30 rounded-lg p-2 text-xs text-red-400">
          <span className="flex-1">{error}</span>
          <button onClick={() => setError(null)}><X size={12} /></button>
        </div>
      )}

      {tools.map(({ key, label, Icon, color, connectFn, meta }) => {
        const connected = status[key].connected
        const isLoading = loading === key
        return (
          <div key={key} className="bg-bg-tertiary border border-border rounded-lg p-3">
            <div className="flex items-center gap-2">
              <Icon size={14} className={color} />
              <span className="text-xs font-medium text-text-primary flex-1">{label}</span>
              {connected
                ? <CheckCircle size={12} className="text-accent-green" />
                : <XCircle size={12} className="text-text-muted" />
              }
            </div>

            {connected && meta && (
              <p className="text-[10px] text-text-muted mt-1 truncate">{meta}</p>
            )}

            <div className="mt-2 flex flex-col gap-2">
              <div className="flex gap-1 w-full">
                {!connected ? (
                  <button
                    onClick={connectFn}
                    disabled={isLoading}
                    className="flex-1 text-[11px] py-1.5 rounded bg-accent-purple/20 hover:bg-accent-purple/30 text-accent-purple transition-colors disabled:opacity-50"
                  >
                    {isLoading
                      ? <Loader2 size={10} className="animate-spin mx-auto" />
                      : 'Connect'
                    }
                  </button>
                ) : (
                  <button
                    onClick={() => disconnect(key)}
                    disabled={isLoading}
                    className="flex-1 text-[11px] py-1.5 rounded bg-red-500/10 hover:bg-red-500/20 text-red-400 transition-colors disabled:opacity-50"
                  >
                    {isLoading
                      ? <Loader2 size={10} className="animate-spin mx-auto" />
                      : 'Disconnect'
                    }
                  </button>
                )}
                {key === 'slack' && (
                  <button
                    onClick={() => setShowSlackPrompts(!showSlackPrompts)}
                    className={`px-3 text-[11px] py-1.5 rounded border font-medium transition-all duration-200 flex-shrink-0 ${showSlackPrompts ? 'bg-accent-purple/10 border-accent-purple/40 text-accent-purple shadow-inner' : 'bg-bg-secondary border-border text-text-secondary hover:text-text-primary hover:border-accent-purple/30 shadow-sm'}`}
                  >
                    Prompts
                  </button>
                )}
                {key === 'gmail' && connected && (
                  <button
                    onClick={() => setShowGmailPrompts(!showGmailPrompts)}
                    className={`px-3 text-[11px] py-1.5 rounded border font-medium transition-all duration-200 flex-shrink-0 ${showGmailPrompts ? 'bg-accent-purple/10 border-accent-purple/40 text-accent-purple shadow-inner' : 'bg-bg-secondary border-border text-text-secondary hover:text-text-primary hover:border-accent-purple/30 shadow-sm'}`}
                  >
                    Prompts
                  </button>
                )}
              </div>

              {key === 'slack' && showSlackPrompts && (
                <div className="mt-1.5 border-t border-border pt-2 space-y-1 max-h-50 overflow-y-auto pr-1">
                  <p className="text-[8.5px] text-text-muted font-bold uppercase tracking-wider mb-0.5">Slack Prompt Guide</p>
                  {SLACK_CATEGORIES.map((cat) => {
                    const isOpen = openCategory === cat.id
                    return (
                      <div key={cat.id} className="border border-border/60 rounded-md bg-bg-secondary overflow-hidden shadow-sm transition-all duration-150">
                        <button
                          onClick={() => setOpenCategory(isOpen ? null : cat.id)}
                          className="w-full text-left px-2 py-1 text-[11px] font-semibold text-text-secondary hover:text-text-primary hover:bg-bg-tertiary flex justify-between items-center transition-colors"
                        >
                          <span>{cat.title}</span>
                          <span className="text-[11px] text-white font-mono bg-bg-tertiary px-1 rounded">{isOpen ? '−' : '+'}</span>
                        </button>
                        {isOpen && (
                          <div className="px-2 py-1 bg-bg-card border-t border-border/40 space-y-1">
                            {cat.prompts.map((p, idx) => (
                              <button
                                key={idx}
                                onClick={() => handlePromptClick(p)}
                                className="w-full text-left text-[9px] text-text-secondary hover:text-white hover:bg-accent-purple/5 p-1 rounded-sm transition-all cursor-pointer font-mono border border-border/40 hover:border-accent-purple/20 leading-snug break-words bg-bg-secondary/40 shadow-sm"
                                title="Click to fill into chat box"
                              >
                                {p}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}

              {key === 'gmail' && showGmailPrompts && (
                <div className="mt-1.5 border-t border-border pt-2 space-y-1 max-h-50 overflow-y-auto pr-1">
                  <p className="text-[8.5px] text-text-muted font-bold uppercase tracking-wider mb-0.5">Gmail Prompt Guide</p>
                  {GMAIL_CATEGORIES.map((cat) => {
                    const isOpen = openGmailCategory === cat.id
                    return (
                      <div key={cat.id} className="border border-border/60 rounded-md bg-bg-secondary overflow-hidden shadow-sm transition-all duration-150">
                        <button
                          onClick={() => setOpenGmailCategory(isOpen ? null : cat.id)}
                          className="w-full text-left px-2 py-1 text-[11px] font-semibold text-text-secondary hover:text-text-primary hover:bg-bg-tertiary flex justify-between items-center transition-colors"
                        >
                          <span>{cat.title}</span>
                          <span className="text-[11px] text-white font-mono bg-bg-tertiary px-1 rounded">{isOpen ? '−' : '+'}</span>
                        </button>
                        {isOpen && (
                          <div className="px-2 py-1 bg-bg-card border-t border-border/40 space-y-1">
                            {cat.prompts.map((p, idx) => (
                              <button
                                key={idx}
                                onClick={() => handlePromptClick(p)}
                                className="w-full text-left text-[9px] text-text-secondary hover:text-white hover:bg-accent-purple/5 p-1 rounded-sm transition-all cursor-pointer font-mono border border-border/40 hover:border-accent-purple/20 leading-snug break-words bg-bg-secondary/40 shadow-sm"
                                title="Click to fill into chat box"
                              >
                                {p}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}

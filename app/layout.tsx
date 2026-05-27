import type { Metadata } from 'next'
import './globals.css'

export const metadata: Metadata = {
  title: 'AI Assistant — Gmail · Slack · Notion',
  description: 'Multi-tool AI chat assistant powered by Groq',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="dark">
      <body className="bg-bg-primary text-text-primary antialiased h-screen overflow-hidden">
        {children}
      </body>
    </html>
  )
}

'use client'

import { format } from 'date-fns'
import { usePathname } from 'next/navigation'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from 'react'
import { INBOX, type InboxId } from '../data'
import { saveTimeZone } from '../lib/auth/actions'
import type { CurrentUser } from '../lib/auth/current-user'
import { now } from '../time'
import { useTheme } from '../useTheme'
import { AssistantBubble } from './assistant/AssistantBubble'
import { useAssistant, type Assistant } from './assistant/useAssistant'
import { Header } from './Header'
import { Sidebar, viewFor } from './Sidebar'

const TOAST_MS = 4000

interface Shell {
  notify: (message: string) => void
  /** The signed-in user, for anything that needs their time zone (F-37). */
  user: CurrentUser
  /** Demo state that lives across pages, as it did before routes existed. */
  inbox: InboxId[]
  setInbox: Dispatch<SetStateAction<InboxId[]>>
  /** The assistant's thread. It lives here so it survives moving between pages. */
  assistant: Assistant
  /**
   * Open the assistant, and send `text` as the next message when given.
   * Returns false when the text was not sent (empty, or a turn is running),
   * so the caller keeps what the user typed.
   */
  openAssistant: (text?: string) => boolean
}

const ShellContext = createContext<Shell | null>(null)

export function useShell() {
  const shell = useContext(ShellContext)
  if (!shell) throw new Error('useShell must be used inside AppShell.')
  return shell
}

/** The sidebar, header and toast around every signed-in page. */
export function AppShell({ children, user }: { children: ReactNode; user: CurrentUser }) {
  const pathname = usePathname()
  const { theme, toggleTheme } = useTheme()
  const [toast, setToast] = useState('')
  const [inbox, setInbox] = useState(INBOX)
  const assistant = useAssistant()
  const [assistantOpen, setAssistantOpen] = useState(false)
  const notify = useCallback((message: string) => setToast(message), [])
  const view = viewFor(pathname)
  const hasPanel = view === 'Calendar' || view === 'Schedule'
  const openAssistant = (text?: string) => {
    setAssistantOpen(true)
    return text === undefined ? true : assistant.send(text)
  }

  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(''), TOAST_MS)
    return () => clearTimeout(timer)
  }, [toast])

  // After log out, the back button may restore this page from the browser's cache.
  // Reload it, so the server sends the visitor to /login instead of showing private data (#210).
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) window.location.reload()
    }
    window.addEventListener('pageshow', onShow)
    return () => window.removeEventListener('pageshow', onShow)
  }, [])

  // First visit: tell the server the browser's time zone (F-37). The server keeps the first one.
  useEffect(() => {
    if (!user.timeZone) void saveTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone)
  }, [user.timeZone])

  return (
    <ShellContext.Provider value={{ notify, user, inbox, setInbox, assistant, openAssistant }}>
      <div className="app">
        <Sidebar view={view} user={user} />
        <main className="main">
          <Header title={view} date={format(now(), 'EEEE, MMMM d')} theme={theme} onToggleTheme={toggleTheme} />
          {children}
        </main>
        <AssistantBubble
          assistant={assistant}
          open={assistantOpen}
          onOpenChange={setAssistantOpen}
          withPanel={hasPanel}
        />
        {toast && (
          <div className="toast" role="status">
            {toast}
          </div>
        )}
      </div>
    </ShellContext.Provider>
  )
}

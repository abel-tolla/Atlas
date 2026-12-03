'use client'

import { PanelRightClose, PanelRightOpen } from 'lucide-react'
import { useState } from 'react'
import { useShell } from '../AppShell'
import { AssistantThread } from './AssistantThread'

/**
 * The assistant beside the Calendar and Schedule views (#141). It collapses
 * to a narrow strip with a button that reopens it. The calendar sits in a
 * `minmax(0, 1fr)` column next to it, so the grid resizes without
 * overflowing. On narrow screens the panel is hidden and the bubble takes
 * over (see `.assistant-dock`).
 */
export function AssistantPanel() {
  const { assistant } = useShell()
  const [collapsed, setCollapsed] = useState(false)
  const Icon = collapsed ? PanelRightOpen : PanelRightClose

  return (
    <aside className="assistant-panel card" data-collapsed={collapsed} aria-label="Atlas assistant">
      <header className="assistant-head">
        {!collapsed && <h2>Atlas</h2>}
        {/* One button in both states, so keyboard focus stays on it. */}
        <button
          type="button"
          className="icon-button"
          aria-label={collapsed ? 'Open assistant' : 'Collapse assistant'}
          aria-expanded={!collapsed}
          onClick={() => setCollapsed(!collapsed)}
        >
          <Icon size={16} strokeWidth={1.75} absoluteStrokeWidth aria-hidden />
        </button>
      </header>
      {!collapsed && <AssistantThread assistant={assistant} />}
    </aside>
  )
}

'use client'

import { X } from 'lucide-react'
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react'
import { AssistantThread } from './AssistantThread'
import type { Assistant } from './useAssistant'

const MIN_WIDTH = 320
const MAX_WIDTH = 720
const KEY_STEP = 24
const clamp = (width: number) => Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, width))

interface AssistantBubbleProps {
  assistant: Assistant
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The screen already has a side panel, so the bubble hides on wide screens. */
  withPanel: boolean
}

/**
 * The floating bubble (#142) that opens into a sidebar, for every screen
 * without a side panel. The sidebar resizes by its left edge, closes with
 * Escape or its button, and gives focus back to the bubble.
 */
export function AssistantBubble({ assistant, open, onOpenChange, withPanel }: AssistantBubbleProps) {
  const [width, setWidth] = useState(400)
  const bubble = useRef<HTMLButtonElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const dragging = useRef(false)
  const wasOpen = useRef(false)

  useEffect(() => {
    if (open) input.current?.focus()
    else if (wasOpen.current) bubble.current?.focus()
    wasOpen.current = open
  }, [open])

  const onResizeMove = (event: PointerEvent) => {
    if (dragging.current) setWidth(clamp(window.innerWidth - event.clientX))
  }
  const onResizeKey = (event: KeyboardEvent) => {
    const step = { ArrowLeft: KEY_STEP, ArrowRight: -KEY_STEP }[event.key]
    if (!step) return
    // The calendar also listens for the arrow keys on the window.
    event.preventDefault()
    setWidth((w) => clamp(w + step))
  }

  return (
    <div className="assistant-dock" data-with-panel={withPanel}>
      {open ? (
        <aside
          className="assistant-sidebar card"
          style={{ '--assistant-width': `${width}px` } as CSSProperties}
          aria-label="Atlas assistant"
          onKeyDown={(event) => {
            if (event.key === 'Escape') onOpenChange(false)
          }}
        >
          <div
            className="assistant-resize"
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize assistant"
            aria-valuenow={width}
            aria-valuemin={MIN_WIDTH}
            aria-valuemax={MAX_WIDTH}
            tabIndex={0}
            onPointerDown={(event) => {
              dragging.current = true
              event.currentTarget.setPointerCapture(event.pointerId)
            }}
            onPointerMove={onResizeMove}
            onPointerUp={() => (dragging.current = false)}
            onKeyDown={onResizeKey}
          />
          <header className="assistant-head">
            <h2>Atlas</h2>
            <button
              type="button"
              className="icon-button"
              aria-label="Close assistant"
              onClick={() => onOpenChange(false)}
            >
              <X size={16} strokeWidth={1.75} absoluteStrokeWidth aria-hidden />
            </button>
          </header>
          <AssistantThread assistant={assistant} inputRef={input} />
        </aside>
      ) : (
        <button
          ref={bubble}
          type="button"
          className="assistant-bubble"
          aria-label="Open Atlas assistant"
          aria-expanded={false}
          onClick={() => onOpenChange(true)}
        >
          AI
        </button>
      )}
    </div>
  )
}

// What the thread puts on screen, rendered to static markup. There is no
// browser in this test run, so this checks the markup: the words, the
// native buttons that keyboard use depends on, and the screen-reader
// attributes. Escape and focus return live in AssistantBubble and are only
// checked by hand.

import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

// The card reaches the app shell for its toast, and the shell pulls in
// next-auth, which will not load outside Next. The toast is not what this
// file checks, so the shell is stubbed at its boundary.
vi.mock('../AppShell', () => ({ useShell: () => ({ notify: vi.fn() }) }))
import { AssistantThread } from './AssistantThread'
import type { Assistant } from './useAssistant'

const base: Assistant = {
  thread: [],
  partial: '',
  working: false,
  error: null,
  draft: '',
  proposals: [],
  send: vi.fn(() => true),
  cancel: vi.fn(),
  retry: vi.fn(),
  setDraft: vi.fn(),
  dropProposal: vi.fn(),
  updateProposal: vi.fn(),
}
const render = (patch: Partial<Assistant>) =>
  renderToStaticMarkup(createElement(AssistantThread, { assistant: { ...base, ...patch } }))

/** A proposal as the stream delivers it. */
const SUGGESTED = {
  id: 'p1',
  kind: 'work_blocks' as const,
  status: 'pending' as const,
  createdAt: '2026-03-16T09:00:00.000Z',
  payload: {
    kind: 'work_blocks' as const,
    blocks: [
      {
        title: 'Essay draft',
        startsAt: '2026-03-16T14:00:00.000Z',
        endsAt: '2026-03-16T15:30:00.000Z',
        taskIds: [],
      },
    ],
  },
}

describe('AssistantThread', () => {
  it('shows a card for a proposal the assistant made, with its buttons', () => {
    const html = render({ proposals: [SUGGESTED] })
    expect(html).toContain('Essay draft')
    expect(html).toContain('Approve')
    expect(html).toContain('Dismiss')
    // The empty line must give way once there is something to act on.
    expect(html).not.toContain('Ask about your schedule')
  })

  it('uses the storyboard words and a disabled Send for an empty box', () => {
    const html = render({})
    expect(html).toContain('placeholder="Ask Atlas"')
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Send<\/button>/)
    expect(html).not.toContain('Cancel')
    expect(html).not.toContain('Thinking...')
  })

  it('enables Send when there is text', () => {
    expect(render({ draft: 'Hi' })).not.toMatch(/disabled=""/)
  })

  it('8. shows Thinking... and a Cancel button while working, with Send disabled', () => {
    const html = render({ working: true, draft: 'Hi' })
    expect(html).toContain('Thinking...')
    expect(html).toMatch(/<button type="button" class="btn">Cancel<\/button>/)
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Send<\/button>/)
  })

  it('shows the error with a Retry button', () => {
    const html = render({ error: { kind: 'timeout', message: 'That took too long. Try again.' } })
    expect(html).toContain('role="alert"')
    expect(html).toContain('That took too long. Try again.')
    expect(html).toMatch(/<button type="button" class="btn">Retry<\/button>/)
  })

  it('9. holds screen-reader announcements until the turn ends', () => {
    expect(render({ working: true })).toContain('aria-busy="true"')
    const html = render({})
    expect(html).toContain('aria-live="polite"')
    expect(html).toContain('aria-busy="false"')
  })

  it('7. renders model text as text, never as markup', () => {
    const html = render({
      thread: [{ id: 0, role: 'assistant', text: '<img src=x onerror=alert(1)>' }],
    })
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(html).not.toContain('<img')
  })

  it('has no way to inject HTML anywhere in the assistant code', () => {
    for (const file of ['AssistantThread', 'AssistantPanel', 'AssistantBubble']) {
      const source = readFileSync(new URL(`./${file}.tsx`, import.meta.url), 'utf8')
      expect(source).not.toContain('dangerouslySetInnerHTML')
    }
  })
})

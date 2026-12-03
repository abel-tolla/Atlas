'use client'

import { format } from 'date-fns'
import { RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useState, type ComponentType, type FormEvent, type ReactNode } from 'react'
import type { Source } from '../../data'
import type { ConnectionView } from '../../server/connections'
import { useShell } from '../AppShell'
import { SourceMark } from '../calendar/parts'

const ICON = { size: 14, strokeWidth: 1.75, absoluteStrokeWidth: true, 'aria-hidden': true } as const

export interface ConnectFormProps {
  connection?: ConnectionView
  onCancel?: () => void
  onConnected: (message: string) => Promise<void>
}

/** One provider's card: the words change, the card doesn't. */
interface CardSpec {
  provider: Exclude<Source, 'atlas'>
  title: string
  /** Shown instead of the account name before anything is connected. */
  tagline: string
  /** The legend over the show/hide toggles. */
  legend: string
  /** What one imported item is called, as [one, many]. */
  unit: [string, string]
  Form: ComponentType<ConnectFormProps>
}

/**
 * The providers Settings offers. Each calendar slice adds one entry here,
 * and a provider that connects with a link reuses FeedConnectForm. See
 * docs/iCal Contract.md.
 */
const PROVIDERS: CardSpec[] = [
  {
    provider: 'canvas',
    title: 'Canvas',
    tagline: 'Assignments and due dates',
    legend: 'Courses to show',
    unit: ['deadline', 'deadlines'],
    Form: CanvasConnectForm,
  },
  {
    provider: 'google',
    title: 'Google Calendar',
    tagline: 'Your Google events',
    legend: 'Calendars to show',
    unit: ['event', 'events'],
    Form: (props) => (
      <FeedConnectForm
        {...props}
        endpoint="/api/connect/google"
        title="Google Calendar"
        unit={['event', 'events']}
        fieldLabel="Secret address in iCal format"
        placeholder="https://calendar.google.com/calendar/ical/…/private-…/basic.ics"
        steps={
          <>
            <li>In Google Calendar, open <strong>Settings</strong>, then <strong>Settings for my calendars</strong>.</li>
            <li>Choose the calendar, then <strong>Integrate calendar</strong>.</li>
            <li>Copy the <strong>Secret address in iCal format</strong> and paste it below.</li>
          </>
        }
      />
    ),
  },
  {
    provider: 'microsoft',
    title: 'Outlook',
    tagline: 'Your work meetings, Teams included',
    legend: 'Calendars to show',
    unit: ['event', 'events'],
    Form: (props) => (
      <FeedConnectForm
        {...props}
        endpoint="/api/connect/microsoft"
        title="Outlook"
        unit={['event', 'events']}
        fieldLabel="Published calendar link (ICS)"
        placeholder="https://outlook.office365.com/owa/calendar/…/reachcalendar.ics"
        steps={
          <>
            <li>In Outlook on the web, open <strong>Settings</strong>, then <strong>Calendar</strong>, then <strong>Shared calendars</strong>.</li>
            <li>Under <strong>Publish a calendar</strong>, choose your calendar and “Can view all details”, then select <strong>Publish</strong>.</li>
            <li>Copy the <strong>ICS</strong> link, not the HTML link, and paste it below.</li>
          </>
        }
      />
    ),
  },
]

/** Settings → Connections: connect a calendar, pick what shows, sync (#190, #191, #214). */
export function ConnectionsPanel() {
  const [connections, setConnections] = useState<ConnectionView[] | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/connections', { cache: 'no-store' })
      if (!res.ok) throw new Error(String(res.status))
      setConnections(((await res.json()) as { connections: ConnectionView[] }).connections)
      setLoadFailed(false)
    } catch {
      setLoadFailed(true)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  return (
    <section className="settings" aria-labelledby="connections-heading">
      <div>
        <h2 id="connections-heading" className="settings-title">
          Calendar connections
        </h2>
        <p className="settings-sub">
          Atlas only reads these. It never changes anything in Canvas or your other calendars.
        </p>
      </div>
      {loadFailed && (
        <p className="alert" role="alert">
          Your connections didn’t load.{' '}
          <button type="button" className="link" onClick={() => void load()}>
            Try again
          </button>
        </p>
      )}
      {connections === null && !loadFailed ? (
        <div className="conn-card card" aria-busy="true">
          <span className="skeleton conn-skeleton" />
        </div>
      ) : (
        !loadFailed &&
        PROVIDERS.map((spec) => {
          // A calendar link holds one calendar, so a user may connect more
          // than one. Each connection gets its own card.
          const mine = connections?.filter((c) => c.provider === spec.provider) ?? []
          if (mine.length === 0) return <ProviderCard key={spec.provider} spec={spec} onChanged={load} />
          return mine.map((connection) => (
            <ProviderCard key={connection.id} spec={spec} connection={connection} onChanged={load} />
          ))
        })
      )}
    </section>
  )
}

function ProviderCard({
  spec,
  connection,
  onChanged,
}: {
  spec: CardSpec
  connection?: ConnectionView
  onChanged: () => Promise<void>
}) {
  const { notify } = useShell()
  const [editing, setEditing] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [syncNote, setSyncNote] = useState<string | null>(null)
  const [calendars, setCalendars] = useState(connection?.calendars ?? [])

  useEffect(() => setCalendars(connection?.calendars ?? []), [connection])

  if (!connection || editing) {
    return (
      <div className="conn-card card">
        <CardHead spec={spec} detail={connection ? connection.label : spec.tagline} />
        <spec.Form
          connection={connection}
          onCancel={connection ? () => setEditing(false) : undefined}
          onConnected={async (message) => {
            notify(message)
            setEditing(false)
            await onChanged()
          }}
        />
      </div>
    )
  }

  const toggle = async (id: string, visible: boolean) => {
    setCalendars((list) => list.map((c) => (c.id === id ? { ...c, visible } : c)))
    const res = await fetch(`/api/connections/${connection.id}/calendars/${id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ visible }),
    }).catch(() => null)
    if (!res?.ok) {
      setCalendars((list) => list.map((c) => (c.id === id ? { ...c, visible: !visible } : c)))
      notify('That change didn’t save. Try again.')
    }
  }

  const syncNow = async () => {
    setSyncing(true)
    setSyncNote(null)
    try {
      const res = await fetch('/api/sync', { method: 'POST' })
      const body = await res.json()
      if (res.status === 429) {
        setSyncNote(body.message)
      } else if (!res.ok) {
        setSyncNote('Sync didn’t start. Try again in a moment.')
      } else {
        const result = (
          body.results as {
            accountId: string
            outcome: string
            message: string | null
            counts: { created: number; removed: number } | null
          }[]
        ).find((r) => r.accountId === connection.id)
        if (result?.outcome === 'succeeded') {
          const added = result.counts?.created ?? 0
          notify(
            added > 0
              ? `${spec.title} synced. ${added} new ${spec.unit[added === 1 ? 0 : 1]}.`
              : `${spec.title} is up to date.`,
          )
        }
        await onChanged()
      }
    } catch {
      setSyncNote('Sync didn’t start. Check your connection and try again.')
    } finally {
      setSyncing(false)
    }
  }

  const needsReconnect = connection.state === 'needs_reconnect'

  return (
    <div className="conn-card card">
      <CardHead
        spec={spec}
        detail={`${connection.label}  ·  ${connection.method === 'token' ? 'Access token' : 'Calendar feed link'}`}
        state={connection.state}
      />

      {connection.message && connection.state !== 'ok' && (
        <p className={needsReconnect || connection.state === 'error' ? 'alert' : 'notice'} role="status">
          {connection.message}
        </p>
      )}

      <p className="hint">
        {connection.lastSyncedAt
          ? `Last synced ${format(new Date(connection.lastSyncedAt), "MMM d 'at' h:mm a")}. Atlas also syncs once a day.`
          : 'Not synced yet.'}
      </p>

      {calendars.length > 0 && (
        <fieldset className="conn-courses">
          <legend className="overline">{spec.legend}</legend>
          {calendars.map((calendar) => (
            <label key={calendar.id}>
              <input
                type="checkbox"
                checked={calendar.visible}
                onChange={(e) => void toggle(calendar.id, e.target.checked)}
              />
              {calendar.name}
            </label>
          ))}
          <p className="hint">Hidden ones are left out of your calendar and skipped when syncing.</p>
        </fieldset>
      )}

      {syncNote && (
        <p className="notice" role="status">
          {syncNote}
        </p>
      )}

      <div className="item-actions conn-actions">
        {needsReconnect ? (
          <button type="button" className="btn btn--primary" onClick={() => setEditing(true)}>
            Reconnect {spec.title}
          </button>
        ) : (
          <button type="button" className="btn btn--primary" onClick={() => void syncNow()} disabled={syncing}>
            <RefreshCw {...ICON} className={syncing ? 'spin' : undefined} />
            {syncing ? 'Syncing…' : 'Sync now'}
          </button>
        )}
        {!needsReconnect && (
          <button type="button" className="btn btn--text" onClick={() => setEditing(true)}>
            Change how it connects
          </button>
        )}
      </div>
    </div>
  )
}

const STATE_LABEL = {
  ok: 'Connected',
  delayed: 'Sync delayed',
  needs_reconnect: 'Needs reconnecting',
  error: 'Sync failed',
} as const

function CardHead({ spec, detail, state }: { spec: CardSpec; detail: string; state?: ConnectionView['state'] }) {
  return (
    <div className="conn-head" data-source={spec.provider}>
      <SourceMark source={spec.provider} />
      <div className="conn-name">
        <h3>{spec.title}</h3>
        <p className="item-meta">{detail}</p>
      </div>
      {state && (
        <span className="conn-state" data-state={state}>
          {STATE_LABEL[state]}
        </span>
      )}
    </div>
  )
}

/** Posts a connect form. Returns the message for the form, or null when it worked. */
async function submitConnect(
  endpoint: string,
  body: unknown,
  title: string,
  unit: [string, string],
  onConnected: (message: string) => Promise<void>,
): Promise<string | null> {
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    const result = await res.json().catch(() => ({}))
    if (!res.ok) return result.message ?? `${title} didn’t connect. Try again.`
    const created = result.sync?.counts?.created ?? 0
    await onConnected(
      result.sync?.outcome === 'succeeded'
        ? `${title} connected. ${created} ${unit[created === 1 ? 0 : 1]} added to your calendar.`
        : `${title} connected, but the first sync didn’t finish. ${result.sync?.message ?? ''}`.trim(),
    )
    return null
  } catch {
    return `${title} didn’t connect. Check your internet connection and try again.`
  }
}

/**
 * The connect form for a provider that shares a secret .ics link: the steps
 * to find the link, one field, and the warning that the link is a secret.
 */
export function FeedConnectForm({
  endpoint,
  title,
  unit,
  steps,
  fieldLabel,
  placeholder,
  onCancel,
  onConnected,
}: ConnectFormProps & {
  endpoint: string
  title: string
  unit: [string, string]
  steps: ReactNode
  fieldLabel: string
  placeholder: string
}) {
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const feedUrl = String(new FormData(e.currentTarget).get('feedUrl') ?? '')
    setBusy(true)
    setError(null)
    setError(await submitConnect(endpoint, { feedUrl }, title, unit, onConnected))
    setBusy(false)
  }

  return (
    <form className="auth-form conn-form" onSubmit={submit} noValidate>
      <ol className="conn-steps">{steps}</ol>
      <label className="field">
        {fieldLabel}
        <input name="feedUrl" type="url" required autoComplete="off" spellCheck={false} placeholder={placeholder} />
      </label>
      <p className="hint">
        Treat this link like a password: anyone with it can see your calendar. Atlas stores it encrypted.
      </p>

      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}

      <div className="item-actions conn-actions">
        <button type="submit" className="btn btn--primary" disabled={busy}>
          {busy ? 'Connecting… importing your events' : `Connect ${title}`}
        </button>
        {onCancel && (
          <button type="button" className="btn btn--text" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
        )}
      </div>
    </form>
  )
}

type Method = 'feed' | 'token'

/** Canvas is the one provider with two ways to connect (#190). */
function CanvasConnectForm({ connection, onCancel, onConnected }: ConnectFormProps) {
  const [method, setMethod] = useState<Method>(connection?.method === 'token' ? 'token' : 'feed')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    const body =
      method === 'feed'
        ? { method, feedUrl: String(form.get('feedUrl') ?? '') }
        : { method, schoolUrl: String(form.get('schoolUrl') ?? ''), token: String(form.get('token') ?? '') }
    setBusy(true)
    setError(null)
    setError(await submitConnect('/api/connect/canvas', body, 'Canvas', ['deadline', 'deadlines'], onConnected))
    setBusy(false)
  }

  return (
    <form className="auth-form conn-form" onSubmit={submit} noValidate>
      <div className="segments conn-methods" role="group" aria-label="How to connect">
        <button type="button" aria-pressed={method === 'feed'} onClick={() => setMethod('feed')}>
          Calendar feed link
        </button>
        <button type="button" aria-pressed={method === 'token'} onClick={() => setMethod('token')}>
          Access token
        </button>
      </div>

      {method === 'feed' ? (
        <>
          <ol className="conn-steps">
            <li>In Canvas, open <strong>Calendar</strong>.</li>
            <li>At the bottom right, choose <strong>Calendar Feed</strong>.</li>
            <li>Copy the whole link and paste it below.</li>
          </ol>
          <label className="field">
            Calendar feed link
            <input
              name="feedUrl"
              type="url"
              required
              autoComplete="off"
              spellCheck={false}
              placeholder="https://yourschool.instructure.com/feeds/calendars/user_….ics"
            />
          </label>
          <p className="hint">
            Treat this link like a password: anyone with it can see your Canvas calendar. Atlas stores it encrypted.
          </p>
        </>
      ) : (
        <>
          <ol className="conn-steps">
            <li>In Canvas, open <strong>Account → Settings</strong>.</li>
            <li>Choose <strong>+ New Access Token</strong>, name it “Atlas”, and generate it.</li>
            <li>Copy the token right away. Canvas shows it only once.</li>
          </ol>
          <label className="field">
            Your school’s Canvas address
            <input name="schoolUrl" required autoComplete="url" spellCheck={false} placeholder="canvas.yourschool.edu" />
          </label>
          <label className="field">
            Access token
            <input name="token" type="password" required autoComplete="off" spellCheck={false} />
          </label>
          <p className="hint">
            Some schools turn access tokens off. If you don’t see the button in Canvas, use the calendar feed link
            instead.
          </p>
        </>
      )}

      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}

      <div className="item-actions conn-actions">
        <button type="submit" className="btn btn--primary" disabled={busy}>
          {busy ? 'Connecting… importing your assignments' : 'Connect Canvas'}
        </button>
        {onCancel && (
          <button type="button" className="btn btn--text" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
        )}
      </div>
    </form>
  )
}

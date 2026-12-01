import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../../lib/supabase.js'

// Sam (the AI accounts assistant) runs on Google Cloud. This page is his approvals page:
// what he wants to send or change and is waiting on a person, the pause switch, and the
// accounts@ mailbox connection. Sam checks the portal sign-in on every call and only lets
// approvers (set in Sam's config/rules.yaml) see or decide anything.
const SAM_URL = (import.meta.env.VITE_SAM_URL || 'https://sam-ihsuaoloha-ts.a.run.app').replace(/\/$/, '')

const mono = { fontFamily: '"JetBrains Mono", monospace' }

function Card({ children, style }) {
  return (
    <div style={{ background: '#0a0a0a', border: '1px solid #222222', borderRadius: '8px', padding: '16px 20px', marginBottom: '12px', ...style }}>
      {children}
    </div>
  )
}

function Tag({ children, tone }) {
  const colour = tone === 'ok' ? '#4cc38a' : tone === 'warn' ? 'var(--brand-pink)' : '#888'
  return (
    <span style={{ ...mono, fontSize: '10px', letterSpacing: '0.08em', textTransform: 'uppercase', color: colour, border: `1px solid ${colour}`, borderRadius: '99px', padding: '2px 8px' }}>
      {children}
    </span>
  )
}

function Button({ tone = 'gold', disabled, onClick, children }) {
  const palette = {
    gold: { fg: 'var(--brand-accent)', border: 'rgba(var(--brand-accent-rgb),0.4)' },
    red: { fg: 'var(--brand-pink)', border: 'rgba(var(--brand-pink-rgb),0.4)' },
  }[tone]
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      style={{
        ...mono, fontSize: '11px', fontWeight: 500, letterSpacing: '0.08em', textTransform: 'uppercase',
        color: disabled ? '#444' : palette.fg, background: 'none', border: '1px solid',
        borderColor: disabled ? '#222' : palette.border, borderRadius: '4px', padding: '9px 16px', minHeight: '40px',
        cursor: disabled ? 'not-allowed' : 'pointer',
      }}
    >
      {children}
    </button>
  )
}

async function sam(path, options = {}) {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) throw new Error('Sign in to the portal first.')
  const res = await fetch(`${SAM_URL}${path}`, {
    ...options,
    headers: { authorization: `Bearer ${session.access_token}`, 'content-type': 'application/json', ...(options.headers || {}) },
  })
  if (res.status === 401 || res.status === 403) {
    const err = new Error(`Only Sam's approvers can use this page. You're signed in as ${session.user?.email ?? 'someone else'}.`)
    err.forbidden = true
    throw err
  }
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body.error || body.message || `Sam answered ${res.status}.`)
  return body
}

function money(n) {
  return Number(n).toLocaleString('en-AU', { style: 'currency', currency: 'AUD' })
}

function Approval({ item, onDone, setError }) {
  const [busy, setBusy] = useState(false)
  const a = item.action
  const t = item.task || {}
  const p = a.params || {}
  const meta = [
    t.contact_name,
    Array.isArray(p.to) && `To: ${p.to.join(', ')}`,
    p.subject && `Subject: ${p.subject}`,
    p.amount && `Amount: ${money(p.amount)}`,
    p.total && `Total ex GST: ${money(p.total)}`,
    Array.isArray(a.result?.attachments) && a.result.attachments.length && `Attached: ${a.result.attachments.join(', ')}`,
  ].filter(Boolean)
  const body = p.body || p.note || p.text || (p.lines ? JSON.stringify(p.lines, null, 2) : '') || (p.patch ? JSON.stringify(p.patch) : '')
  const reasons = [...(a.verdict?.reasons || []), ...(a.checker?.concerns || [])]

  async function decide(decision) {
    setBusy(true)
    try {
      const res = await sam(`/api/approvals/${encodeURIComponent(a.id)}`, { method: 'POST', body: JSON.stringify({ decision }) })
      if (!res.ok) setError(res.message || 'Sam could not do that.')
      onDone()
    } catch (err) {
      setError(err.message)
      setBusy(false)
    }
  }

  return (
    <Card>
      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '8px' }}>
        <Tag>{String(a.kind).replace(/_/g, ' ')}</Tag>
        {t.intent && <Tag>{String(t.intent).replace(/_/g, ' ')}</Tag>}
        {a.checker && <Tag tone={a.checker.approve ? 'ok' : 'warn'}>{a.checker.approve ? 'checker ok' : 'checker unsure'}</Tag>}
      </div>
      <div style={{ fontSize: '14px', fontWeight: 600, color: '#fff', marginBottom: '4px' }}>{t.summary || a.kind}</div>
      {meta.length > 0 && <div style={{ fontSize: '12px', color: '#888', marginBottom: '8px' }}>{meta.join('  |  ')}</div>}
      {body && (
        <pre style={{ ...mono, whiteSpace: 'pre-wrap', wordBreak: 'break-word', background: '#111113', border: '1px solid #222', borderRadius: '6px', padding: '10px', fontSize: '12px', lineHeight: 1.5, color: '#ddd', maxHeight: '320px', overflow: 'auto', margin: '8px 0' }}>
          {body}
        </pre>
      )}
      {reasons.length > 0 && (
        <ul style={{ margin: '6px 0', paddingLeft: '18px', color: '#999', fontSize: '12px' }}>
          {reasons.map((r, i) => <li key={i}>{r}</li>)}
        </ul>
      )}
      {t.payload?.threadId && (
        <a href={`https://mail.google.com/mail/u/0/#all/${encodeURIComponent(t.payload.threadId)}`} target="_blank" rel="noopener noreferrer" style={{ fontSize: '12px', color: 'var(--brand-accent)' }}>
          Open the email thread
        </a>
      )}
      <div style={{ display: 'flex', gap: '10px', marginTop: '12px', justifyContent: 'flex-end' }}>
        <Button tone="red" disabled={busy} onClick={() => decide('reject')}>Reject</Button>
        <Button disabled={busy} onClick={() => decide('approve')}>Approve</Button>
      </div>
    </Card>
  )
}

export default function SamApprovals() {
  const [data, setData] = useState(null)
  const [mailbox, setMailbox] = useState(null)
  const [error, setError] = useState('')
  const [forbidden, setForbidden] = useState(false)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      setData(await sam('/api/approvals'))
      setError('')
    } catch (err) {
      if (err.forbidden) setForbidden(true)
      setError(err.message)
    }
  }, [])

  useEffect(() => {
    load()
    sam('/api/google/status').then(setMailbox).catch(() => {})
    const timer = setInterval(load, 60_000)
    return () => clearInterval(timer)
  }, [load])

  async function togglePause() {
    const pausing = !data.killSwitch
    if (!window.confirm(pausing ? 'Pause Sam? Nothing will be sent or changed until you resume.' : 'Let Sam act again?')) return
    setBusy(true)
    try {
      await sam('/api/killswitch', { method: 'POST', body: JSON.stringify({ on: pausing }) })
      await load()
    } catch (err) {
      setError(err.message)
    }
    setBusy(false)
  }

  async function connectMailbox() {
    setBusy(true)
    try {
      const res = await sam('/api/google/connect', { method: 'POST' })
      if (res.url) window.location.href = res.url
      else { setError(res.error || 'Could not start the connection.'); setBusy(false) }
    } catch (err) {
      setError(err.message)
      setBusy(false)
    }
  }

  return (
    <div style={{ flex: 1, overflow: 'auto', padding: '24px' }}>
      <div style={{ maxWidth: '760px', margin: '0 auto' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '16px' }}>
          <h1 style={{ fontSize: '18px', fontWeight: 600, color: '#fff', margin: 0, flex: 1 }}>
            <span style={{ color: 'var(--brand-accent)' }}>Sam</span> approvals
          </h1>
          {data && <span style={{ ...mono, fontSize: '11px', color: '#888' }}>{data.pending.length} waiting</span>}
          {data && (
            <Button tone={data.killSwitch ? 'gold' : 'red'} disabled={busy} onClick={togglePause}>
              {data.killSwitch ? 'Resume Sam' : 'Pause Sam'}
            </Button>
          )}
        </div>

        {error && <Card style={{ borderColor: 'rgba(var(--brand-pink-rgb),0.5)', color: 'var(--brand-pink)', fontSize: '13px' }}>{error}</Card>}

        {!forbidden && mailbox && !mailbox.connected && (
          <Card style={{ borderColor: 'rgba(var(--brand-pink-rgb),0.5)' }}>
            <div style={{ fontSize: '14px', fontWeight: 600, color: '#fff', marginBottom: '6px' }}>Mailbox not connected</div>
            <p style={{ fontSize: '13px', color: '#999', margin: '0 0 12px' }}>
              Sam can't read or draft email until {mailbox.mailbox} agrees. You'll be asked to sign in as that account.
            </p>
            <Button disabled={busy} onClick={connectMailbox}>Connect {mailbox.mailbox}</Button>
          </Card>
        )}

        {data?.killSwitch && (
          <Card style={{ borderColor: 'rgba(var(--brand-pink-rgb),0.5)', color: 'var(--brand-pink)', fontSize: '13px' }}>
            Sam is paused. Nothing is being sent or changed.
          </Card>
        )}

        {!data && !error && <div style={{ color: '#666', fontSize: '13px', padding: '40px 0', textAlign: 'center' }}>Loading...</div>}
        {data && data.pending.length === 0 && (
          <div style={{ color: '#666', fontSize: '13px', padding: '40px 0', textAlign: 'center' }}>Nothing waiting for you.</div>
        )}
        {data?.pending.map((item) => <Approval key={item.action.id} item={item} onDone={load} setError={setError} />)}

        {data?.needsPerson?.length > 0 && (
          <Card>
            <div style={{ fontSize: '14px', fontWeight: 600, color: '#fff', marginBottom: '6px' }}>Needs a person</div>
            <ul style={{ margin: 0, paddingLeft: '18px', color: '#999', fontSize: '13px' }}>
              {data.needsPerson.map((t) => <li key={t.id}>{t.priority === 'high' ? '[urgent] ' : ''}{t.summary}</li>)}
            </ul>
          </Card>
        )}
      </div>
    </div>
  )
}

import { useEffect, useState, useCallback, useMemo, useRef } from 'react'
import { ArrowUpDown, CheckCircle2 } from 'lucide-react'
import { supabase } from '@portal/lib/supabase'
import { DatePicker } from '@portal/components/DatePicker'

// ─── Constants ────────────────────────────────────────────────────────────────

const FILTER_CHIPS   = ['Draft', 'Authorised', 'Receiving', 'Completed', 'Cancelled']
const DEFAULT_FILTER = ['Draft', 'Authorised', 'Receiving']
// 'Authorised' chip covers both Authorised and Ordered DB statuses.
// 'Completed' covers Completed + legacy Received/Invoiced.
const FILTER_MATCH   = {
  Authorised: ['Authorised', 'Ordered'],
  Completed:  ['Completed', 'Received', 'Invoiced'],
}

const STATUS_STYLE = {
  Draft:      { color: '#a0a0a0', background: '#0a0a0a',               border: '1px solid #222222' },
  Authorised: { color: 'var(--brand-blue)', background: 'rgba(var(--brand-aqua-rgb),0.1)',  border: '1px solid rgba(var(--brand-aqua-rgb),0.3)' },
  Ordered:    { color: 'var(--brand-purple)', background: 'rgba(var(--brand-purple-rgb),0.1)', border: '1px solid rgba(var(--brand-purple-rgb),0.3)' },
  Receiving:  { color: 'var(--brand-accent)', background: 'rgba(var(--brand-accent-rgb),0.1)',  border: '1px solid rgba(var(--brand-accent-rgb),0.3)' },
  Completed:  { color: 'var(--brand-aqua)', background: 'rgba(var(--brand-aqua-rgb),0.1)',  border: '1px solid rgba(var(--brand-aqua-rgb),0.3)' },
  Cancelled:  { color: '#888',    background: '#0a0a0a',               border: '1px solid #222' },
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

// Legacy Invoiced/Received rows display as Completed until next sync rewrites them.
const displayStatus = (s) => (s === 'Invoiced' || s === 'Received' ? 'Completed' : s)

function etaDiffDays(eta) {
  if (!eta) return null
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  return Math.floor((localDate(eta).getTime() - today.getTime()) / 86_400_000)
}

function localDate(str) {
  return str ? new Date(`${str}T00:00:00`) : null
}

function fmtDate(str) {
  const d = localDate(str)
  return d ? d.toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' }) : '—'
}

function EtaLabel({ eta }) {
  if (!eta) return <span style={{ color: '#333' }}>—</span>
  const diff = etaDiffDays(eta)
  const label = fmtDate(eta)
  if (diff < 0)  return <span style={{ color: 'var(--brand-pink)', fontWeight: 500 }}>{label} <span style={{ fontSize: '11px', fontFamily: '"JetBrains Mono", monospace' }}>({Math.abs(diff)}d overdue)</span></span>
  if (diff <= 7) return <span style={{ color: 'var(--brand-accent)', fontWeight: 500 }}>{label} <span style={{ fontSize: '11px', fontFamily: '"JetBrains Mono", monospace' }}>({diff}d)</span></span>
  return <span style={{ color: '#AAA' }}>{label}</span>
}

// ─── Inline editable ETA ──────────────────────────────────────────────────────

function EtaCell({ poId, eta, onSaved }) {
  const [editing, setEditing] = useState(false)
  const [value,   setValue]   = useState(eta ?? '')
  const [saving,  setSaving]  = useState(false)
  const saveInProgress = useRef(false)
  const inputRef = useRef(null)

  // Save on both onChange (picker commit) and onBlur (fallback when picker
  // close steals focus before change fires). saveInProgress + equality guard
  // prevent duplicate writes.
  async function save(newVal) {
    if (saveInProgress.current) return
    const normalized = newVal || null
    if (normalized === (eta ?? null)) { setEditing(false); return }
    saveInProgress.current = true
    setSaving(true)
    const { error } = await supabase
      .from('purchase_orders')
      .update({ due_date: normalized })
      .eq('id', poId)
    setSaving(false)
    saveInProgress.current = false
    if (error) { alert(`Failed to save ETA: ${error.message}`); return }
    onSaved(poId, normalized)
    setEditing(false)
  }

  function openEditor() {
    setValue(eta ?? '')
    setEditing(true)
    requestAnimationFrame(() => {
      inputRef.current?.focus()
      inputRef.current?.showPicker?.()
    })
  }

  if (editing) {
    return (
      <div style={{ width: '160px', opacity: saving ? 0.5 : 1 }}>
        <DatePicker
          value={value || null}
          autoOpen
          clearable={false}
          inputLike={false}
          onChange={(v) => { setValue(v ?? ''); save(v ?? '') }}
        />
      </div>
    )
  }

  return (
    <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', minHeight: '32px' }}>
      <div onClick={openEditor} title={eta ? 'Change ETA' : 'Set ETA'}
        style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
        <EtaLabel eta={eta} />
        {!eta && <span style={{ fontSize: '10px', color: '#333' }}>✎</span>}
      </div>
      {eta && (
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); save('') }}
          title="Clear ETA"
          style={{
            background: 'transparent', border: 'none', color: '#555',
            cursor: 'pointer', padding: '0 4px', fontSize: '14px', lineHeight: 1,
          }}
          onMouseEnter={e => { e.currentTarget.style.color = 'var(--brand-pink)' }}
          onMouseLeave={e => { e.currentTarget.style.color = '#555' }}
        >×</button>
      )}
    </div>
  )
}

// ─── Inline editable notes ────────────────────────────────────────────────────

function NotesCell({ poId, notes, onSaved }) {
  const [editing, setEditing] = useState(false)
  const [value,   setValue]   = useState(notes ?? '')
  const [saving,  setSaving]  = useState(false)
  const saveInProgress = useRef(false)

  async function save(newVal) {
    if (saveInProgress.current) return
    saveInProgress.current = true
    setSaving(true)
    const trimmed = newVal.trim()
    const { error } = await supabase
      .from('purchase_orders')
      .update({ notes: trimmed || null })
      .eq('id', poId)
    setSaving(false)
    saveInProgress.current = false
    if (error) {
      alert(`Failed to save note: ${error.message}`)
      return
    }
    onSaved(poId, trimmed || null)
    setEditing(false)
  }

  if (editing) {
    return (
      <input
        type="text"
        autoFocus
        value={value}
        placeholder="Add a note…"
        onChange={e => setValue(e.target.value)}
        onBlur={() => save(value)}
        onKeyDown={e => {
          if (e.key === 'Enter') save(value)
          if (e.key === 'Escape') { setValue(notes ?? ''); setEditing(false) }
        }}
        style={{
          background: '#1a1a1a', border: '1px solid rgba(var(--brand-accent-rgb),0.5)',
          borderRadius: '4px', color: '#ffffff', fontSize: '13px',
          padding: '6px 8px', outline: 'none',
          fontFamily: 'inherit', width: '100%',
          opacity: saving ? 0.5 : 1, boxSizing: 'border-box',
        }}
      />
    )
  }

  return (
    <div onClick={() => { setValue(notes ?? ''); setEditing(true) }} title={notes || 'Tap to add a note'}
      style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '6px', minHeight: '32px', minWidth: '120px' }}>
      {notes
        ? <span style={{ color: '#ccc', fontSize: '12px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '220px' }}>{notes}</span>
        : <span style={{ color: '#444', fontSize: '12px', fontStyle: 'italic' }}>add note…</span>}
      <span style={{ fontSize: '10px', color: '#333', flexShrink: 0 }}>✎</span>
    </div>
  )
}

// ─── KPI card ─────────────────────────────────────────────────────────────────

function KpiCard({ label, value, valueStyle }) {
  return (
    <div style={{ background: '#0a0a0a', border: '1px solid #1e1e1e', borderRadius: '8px', padding: '16px' }}>
      <p style={{ fontSize: '10px', fontFamily: '"JetBrains Mono", monospace', color: '#a0a0a0', textTransform: 'uppercase', letterSpacing: '0.08em', margin: 0 }}>
        {label}
      </p>
      <p style={{ fontSize: '20px', fontWeight: 600, color: '#ffffff', margin: '6px 0 0', ...valueStyle }}>
        {value}
      </p>
    </div>
  )
}

// ─── Filter toggle ────────────────────────────────────────────────────────────

function FilterToggle({ status, active, onToggle }) {
  const ss = STATUS_STYLE[status] ?? STATUS_STYLE.Draft
  return (
    <button
      onClick={() => onToggle(status)}
      style={{
        padding: '4px 12px',
        fontSize: '11px',
        fontFamily: '"JetBrains Mono", monospace',
        borderRadius: '20px',
        cursor: 'pointer',
        transition: 'opacity 150ms',
        border: ss.border,
        background: active ? ss.background : 'transparent',
        color: active ? ss.color : '#444',
        opacity: active ? 1 : 0.6,
      }}
    >
      {status}
    </button>
  )
}

// ─── Mobile card ──────────────────────────────────────────────────────────────

function PoCard({ po, onEtaSaved, onNoteSaved }) {
  const diff = etaDiffDays(po.due_date)
  const isOverdue = diff !== null && diff < 0
  const shownStatus = displayStatus(po.status)
  const ss = STATUS_STYLE[shownStatus] ?? STATUS_STYLE.Draft

  return (
    <div style={{
      background: isOverdue ? 'rgba(var(--brand-pink-rgb),0.04)' : '#0a0a0a',
      border: `1px solid ${isOverdue ? 'rgba(var(--brand-pink-rgb),0.2)' : '#222222'}`,
      borderRadius: '8px', padding: '14px 16px',
      display: 'flex', flexDirection: 'column', gap: '10px',
    }}>
      {/* Row 1: PO # + status + order sent */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
        <a
          href={`https://inventory.dearsystems.com/Purchase#${po.cin7_id}`}
          target="_blank" rel="noopener noreferrer"
          style={{ color: 'var(--brand-accent)', textDecoration: 'none', fontSize: '14px', fontFamily: '"JetBrains Mono", monospace', fontWeight: 600 }}
        >
          {po.po_number}
        </a>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <span style={{ ...ss, display: 'inline-block', padding: '2px 8px', borderRadius: '4px', fontSize: '11px', fontFamily: '"JetBrains Mono", monospace' }}>
            {shownStatus}
          </span>
          {po.has_attachment && (
            <CheckCircle2 size={16} strokeWidth={1.5} style={{ color: 'var(--status-success)' }} />
          )}
        </div>
      </div>

      {/* Row 2: supplier + created date */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
        <p style={{ margin: 0, fontSize: '13px', color: '#AAA' }}>{po.supplier_name}</p>
        {po.order_date && (
          <span style={{ fontSize: '11px', fontFamily: '"JetBrains Mono", monospace', color: '#a0a0a0' }}>
            {fmtDate(po.order_date)}
          </span>
        )}
      </div>

      {/* Row 3: ETA */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
        <span style={{ fontSize: '10px', fontFamily: '"JetBrains Mono", monospace', color: '#444', textTransform: 'uppercase', letterSpacing: '0.06em' }}>ETA</span>
        <EtaCell poId={po.id} eta={po.due_date} onSaved={onEtaSaved} />
      </div>

      {/* Row 4: note */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
        <span style={{ fontSize: '10px', fontFamily: '"JetBrains Mono", monospace', color: '#444', textTransform: 'uppercase', letterSpacing: '0.06em' }}>Note</span>
        <NotesCell poId={po.id} notes={po.notes} onSaved={onNoteSaved} />
      </div>
    </div>
  )
}

// ─── Main component ───────────────────────────────────────────────────────────

function useIsMobile() {
  const [mobile, setMobile] = useState(() => window.innerWidth < 700)
  useEffect(() => {
    const fn = () => setMobile(window.innerWidth < 700)
    window.addEventListener('resize', fn)
    return () => window.removeEventListener('resize', fn)
  }, [])
  return mobile
}

export default function PurchaseOrders() {
  const [orders,        setOrders]        = useState([])
  const [loading,       setLoading]       = useState(true)
  const [fetchError,    setFetchError]    = useState(null)
  const [syncing,       setSyncing]       = useState(false)
  const [syncMsg,       setSyncMsg]       = useState(null)
  const [lastSync,      setLastSync]      = useState(null)
  const [activeFilters, setActiveFilters] = useState(DEFAULT_FILTER)
  const [sortCol, setSortCol] = useState('due_date')
  const [sortDir, setSortDir] = useState('asc')
  const isMobile = useIsMobile()
  // Request token — rapid filter changes can resolve out of order; only the
  // latest fetch is allowed to apply its results.
  const fetchTokenRef = useRef(0)

  const fetchOrders = useCallback(async (dbStatuses) => {
    const token = ++fetchTokenRef.current
    const sixMonthsAgo = new Date(Date.now() - 183 * 86_400_000).toISOString().slice(0, 10)
    const { data, error } = await supabase
      .from('purchase_orders')
      .select('*')
      .in('status', dbStatuses)
      .or(`order_date.gte.${sixMonthsAgo},order_date.is.null`)
      .order('due_date', { ascending: true, nullsFirst: false })
    if (token !== fetchTokenRef.current) return // stale response — a newer fetch is in flight
    if (error) {
      setFetchError(error.message ?? 'Failed to load orders')
    } else if (data) {
      setFetchError(null)
      setOrders(data)
      if (data.length > 0) {
        const latest = data.reduce((best, o) => o.synced_at > best ? o.synced_at : best, data[0].synced_at)
        setLastSync(latest)
      }
    }
    setLoading(false)
  }, [])

  useEffect(() => {
    const dbStatuses = activeFilters.flatMap(f => FILTER_MATCH[f] ?? [f])
    fetchOrders(dbStatuses)
  }, [activeFilters, fetchOrders])

  function handleEtaSaved(poId, newDate) {
    setOrders(prev => prev.map(o => o.id === poId ? { ...o, due_date: newDate } : o))
  }

  function handleNoteSaved(poId, newNote) {
    setOrders(prev => prev.map(o => o.id === poId ? { ...o, notes: newNote } : o))
  }

  function toggleFilter(status) {
    setActiveFilters(prev => {
      if (prev.includes(status)) {
        // Keep at least one active
        if (prev.length === 1) return prev
        return prev.filter(s => s !== status)
      }
      return [...prev, status]
    })
  }

  async function handleSync() {
    setSyncing(true)
    setSyncMsg(null)
    try {
      // No Authorization override: the function is staff-only (requireStaff), so it
      // needs the signed-in user's JWT, which supabase-js sends by default.
      const { data, error } = await supabase.functions.invoke('sync-cin7-pos')
      if (error) {
        let detail = error.message ?? 'Unknown error'
        try { const body = await error.context?.json?.(); detail = JSON.stringify(body) } catch {}
        throw new Error(detail)
      }
      const errCount = data?.errors?.length ?? 0
      const text = errCount > 0
        ? `${data?.synced ?? 0} updated, ${errCount} error${errCount > 1 ? 's' : ''}`
        : `${data?.synced ?? 0} orders updated`
      setSyncMsg({ type: errCount > 0 ? 'err' : 'ok', text })
      await fetchOrders(activeFilters.flatMap(f => FILTER_MATCH[f] ?? [f]))
    } catch (err) {
      setSyncMsg({ type: 'err', text: err.message ?? 'Sync failed' })
    } finally {
      setSyncing(false)
    }
  }

  function handleSort(col) {
    if (sortCol === col) {
      setSortDir(d => d === 'asc' ? 'desc' : 'asc')
    } else {
      setSortCol(col)
      setSortDir('asc')
    }
  }

  const visible = useMemo(() => {
    const matchStatuses = activeFilters.flatMap(f => FILTER_MATCH[f] ?? [f])
    const filtered = orders.filter(o => matchStatuses.includes(o.status))
    if (!sortCol) return filtered
    return [...filtered].sort((a, b) => {
      let av = a[sortCol], bv = b[sortCol]
      // Handle nulls — push to end
      if (av == null && bv == null) return 0
      if (av == null) return 1
      if (bv == null) return -1
      // Booleans
      if (typeof av === 'boolean') { av = av ? 1 : 0; bv = bv ? 1 : 0 }
      // Strings
      if (typeof av === 'string') {
        const cmp = av.localeCompare(bv)
        return sortDir === 'asc' ? cmp : -cmp
      }
      // Numbers
      return sortDir === 'asc' ? av - bv : bv - av
    })
  }, [orders, activeFilters, sortCol, sortDir])
  const overdue   = visible.filter(o => { const d = etaDiffDays(o.due_date); return d !== null && d < 0 })
  const dueSoon   = visible.filter(o => { const d = etaDiffDays(o.due_date); return d !== null && d >= 0 && d <= 7 })

  if (loading) {
    return (
      <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div style={{ width: 28, height: 28, borderRadius: '50%', border: '2px solid var(--brand-accent)', borderTopColor: 'transparent', animation: 'spin 0.7s linear infinite' }} />
      </div>
    )
  }

  if (fetchError) {
    return (
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '12px' }}>
        <p style={{ color: 'var(--brand-pink)', fontFamily: '"JetBrains Mono", monospace', fontSize: '13px', margin: 0 }}>
          Failed to load orders: {fetchError}
        </p>
        <button
          onClick={() => { setFetchError(null); setLoading(true); fetchOrders(activeFilters.flatMap(f => FILTER_MATCH[f] ?? [f])) }}
          style={{ padding: '6px 14px', fontSize: '12px', color: 'var(--brand-accent)', border: '1px solid rgba(var(--brand-accent-rgb),0.35)', background: 'transparent', borderRadius: '6px', cursor: 'pointer' }}
        >
          Retry
        </button>
      </div>
    )
  }

  return (
    <div style={{ flex: 1, overflowY: 'auto', padding: isMobile ? '20px 16px' : '32px 24px', maxWidth: '1200px', margin: '0 auto', width: '100%', boxSizing: 'border-box' }}>

      {/* ── Header ─────────────────────────────────────────────────────────── */}
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: '16px', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h1 style={{ fontSize: '18px', fontWeight: 600, color: '#ffffff', margin: 0, letterSpacing: '-0.01em' }}>
            Purchase Orders
          </h1>
          <p style={{ fontSize: '12px', color: '#a0a0a0', margin: '4px 0 0', fontFamily: '"JetBrains Mono", monospace' }}>
            {lastSync
              ? `Synced ${new Date(lastSync).toLocaleString('en-AU', { hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' })}`
              : 'Synced from Cin7 Core'}
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          {syncMsg && (
            <span style={{ fontSize: '12px', fontFamily: '"JetBrains Mono", monospace', color: syncMsg.type === 'ok' ? 'var(--brand-aqua)' : 'var(--brand-pink)' }}>
              {syncMsg.text}
            </span>
          )}
          <button
            onClick={handleSync}
            disabled={syncing}
            style={{
              padding: '8px 16px', fontSize: '12px', fontWeight: 500, letterSpacing: '0.04em',
              textTransform: 'uppercase', color: syncing ? '#555' : 'var(--brand-accent)',
              border: `1px solid ${syncing ? '#333' : 'rgba(var(--brand-accent-rgb),0.35)'}`,
              background: 'transparent', borderRadius: '6px',
              cursor: syncing ? 'not-allowed' : 'pointer', transition: 'background 150ms',
            }}
            onMouseEnter={e => { if (!syncing) e.currentTarget.style.background = 'rgba(var(--brand-accent-rgb),0.08)' }}
            onMouseLeave={e => { e.currentTarget.style.background = 'transparent' }}
          >
            {syncing ? '↻ Syncing…' : '↻ Sync Cin7'}
          </button>
        </div>
      </div>

      {/* ── Filter toggles ─────────────────────────────────────────────────── */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '20px', flexWrap: 'wrap' }}>
        <span style={{ fontSize: '10px', fontFamily: '"JetBrains Mono", monospace', color: '#444', textTransform: 'uppercase', letterSpacing: '0.08em' }}>
          Show:
        </span>
        {FILTER_CHIPS.map(s => (
          <FilterToggle key={s} status={s} active={activeFilters.includes(s)} onToggle={toggleFilter} />
        ))}
      </div>

      {/* ── KPI cards ──────────────────────────────────────────────────────── */}
      <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr 1fr' : 'repeat(4, 1fr)', gap: '10px', marginBottom: '24px' }}>
        <KpiCard label="Showing"       value={visible.length} />
        <KpiCard label="Overdue"       value={overdue.length} valueStyle={overdue.length > 0 ? { color: 'var(--brand-pink)' } : {}} />
        <KpiCard label="ETA This Week" value={dueSoon.length} valueStyle={dueSoon.length > 0 ? { color: 'var(--brand-accent)' } : {}} />
        <KpiCard label="Order Sent"    value={visible.filter(o => o.has_attachment).length} />
      </div>

      {/* ── Mobile: card list ──────────────────────────────────────────────── */}
      {isMobile ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
          {visible.length === 0 ? (
            <p style={{ textAlign: 'center', color: '#444', fontSize: '13px', fontFamily: '"JetBrains Mono", monospace', padding: '40px 0' }}>
              No orders match the current filter.
            </p>
          ) : (
            visible.map(po => <PoCard key={po.id} po={po} onEtaSaved={handleEtaSaved} onNoteSaved={handleNoteSaved} />)
          )}
        </div>
      ) : (

      /* ── Desktop: table ──────────────────────────────────────────────────── */
        <div style={{ background: '#0a0a0a', border: '1px solid #1e1e1e', borderRadius: '8px', overflow: 'hidden' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ borderBottom: '1px solid var(--border-default)' }}>
                {[
                  { label: 'PO #',       key: 'po_number',     align: 'left' },
                  { label: 'Created',     key: 'order_date',    align: 'left' },
                  { label: 'Supplier',    key: 'supplier_name', align: 'left' },
                  { label: 'Status',      key: 'status',        align: 'left' },
                  { label: 'ETA',         key: 'due_date',      align: 'left' },
                  { label: 'Note',        key: 'notes',         align: 'left' },
                  { label: 'Order Sent',  key: 'has_attachment', align: 'center' },
                ].map(col => {
                  const active = sortCol === col.key
                  return (
                    <th
                      key={col.key}
                      onClick={() => handleSort(col.key)}
                      style={{
                        padding: '10px 14px', textAlign: col.align,
                        fontSize: '10px', fontFamily: 'var(--font-mono)',
                        color: active ? 'var(--accent)' : 'var(--text-disabled)',
                        textTransform: 'uppercase', letterSpacing: '0.08em', fontWeight: 500,
                        cursor: 'pointer', userSelect: 'none', transition: 'color 150ms',
                      }}
                    >
                      {col.label}
                      <ArrowUpDown size={10} strokeWidth={1.5} style={{
                        display: 'inline', marginLeft: 4, verticalAlign: 'middle',
                        opacity: active ? 1 : 0.3,
                      }} />
                    </th>
                  )
                })}
              </tr>
            </thead>
            <tbody>
              {visible.length === 0 ? (
                <tr>
                  <td colSpan={7} style={{ padding: '48px', textAlign: 'center', color: '#444', fontSize: '13px', fontFamily: '"JetBrains Mono", monospace' }}>
                    No orders match the current filter.
                  </td>
                </tr>
              ) : (
                visible.map(po => {
                  const diff = etaDiffDays(po.due_date)
                  const isOverdue = diff !== null && diff < 0
                  const shownStatus = displayStatus(po.status)
                  const ss = STATUS_STYLE[shownStatus] ?? STATUS_STYLE.Draft
                  return (
                    <tr
                      key={po.id}
                      style={{ borderBottom: '1px solid #181818', background: isOverdue ? 'rgba(var(--brand-pink-rgb),0.04)' : 'transparent', transition: 'background 120ms' }}
                      onMouseEnter={e => { e.currentTarget.style.background = isOverdue ? 'rgba(var(--brand-pink-rgb),0.08)' : '#111' }}
                      onMouseLeave={e => { e.currentTarget.style.background = isOverdue ? 'rgba(var(--brand-pink-rgb),0.04)' : 'transparent' }}
                    >
                      <td style={{ padding: '11px 14px', fontSize: '13px', fontFamily: '"JetBrains Mono", monospace', fontWeight: 500 }}>
                        <a href={`https://inventory.dearsystems.com/Purchase#${po.cin7_id}`} target="_blank" rel="noopener noreferrer"
                          style={{ color: 'var(--brand-accent)', textDecoration: 'none' }}
                          onMouseEnter={e => { e.currentTarget.style.textDecoration = 'underline' }}
                          onMouseLeave={e => { e.currentTarget.style.textDecoration = 'none' }}>
                          {po.po_number}
                        </a>
                      </td>
                      <td style={{ padding: '11px 14px', fontSize: '12px', color: '#666', fontFamily: '"JetBrains Mono", monospace' }}>
                        {po.order_date ? fmtDate(po.order_date) : '—'}
                      </td>
                      <td style={{ padding: '11px 14px', fontSize: '13px', color: '#AAA' }}>{po.supplier_name}</td>
                      <td style={{ padding: '11px 14px' }}>
                        <span style={{ ...ss, display: 'inline-block', padding: '2px 8px', borderRadius: '4px', fontSize: '11px', fontFamily: '"JetBrains Mono", monospace' }}>
                          {shownStatus}
                        </span>
                      </td>
                      <td style={{ padding: '11px 14px', fontSize: '13px' }}>
                        <EtaCell poId={po.id} eta={po.due_date} onSaved={handleEtaSaved} />
                      </td>
                      <td style={{ padding: '11px 14px', fontSize: '13px' }}>
                        <NotesCell poId={po.id} notes={po.notes} onSaved={handleNoteSaved} />
                      </td>
                      <td style={{ padding: '11px 14px', textAlign: 'center' }}>
                        {po.has_attachment && <CheckCircle2 size={16} strokeWidth={1.5} style={{ color: 'var(--status-success)' }} />}
                      </td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

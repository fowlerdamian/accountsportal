import { useMemo, useState, useEffect, useRef } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import {
  ResponsiveContainer, ComposedChart, Line, XAxis, YAxis, Tooltip,
  CartesianGrid,
} from 'recharts'
import { CurrencyDollarIcon, TargetIcon, ChartLineIcon, GaugeIcon, TriangleAlertIcon } from '@portal/components/icons'
import { supabase } from '@portal/lib/supabase'
import { palette } from '@portal/lib/palette'
import { useIsMobile } from '../../../hooks/useIsMobile.js'
import { computeSeasonalityTargets, applyRollingReallocation, computeRearViewForecast } from './seasonalityTargets.js'
import FinanceSyncButton from './FinanceSyncButton.jsx'

// Theme mirrors FinanceDashboard.jsx (concrete hex so recharts SVG resolves).
const C = {
  bg: '#0a0a0a', panel: '#161616', surface: '#1e1e1e',
  border: '#2a2a2a', borderSoft: '#1c1c1c',
  text: '#f8fafc', muted: '#a0a0a0', faint: '#666666',
  accent: palette.accent,
  // Lighter blue step (--cat-7): brand blue #335c67 fails 3:1 on the panel surface.
  target: '#5a8794',
  green: palette.aqua, red: palette.pink,
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const yy = (year) => String(year).slice(2) // 'MMM YY' house style

// Committed revenue by year → calendar month → $ (see seasonalityTargets.js).
// Oct 2026 +$170k removed 2026-09-30 — it spiked Oct; targets now follow seasonality only.
const COMMITTED_REVENUE = {}
const EMPTY_COMMITTED = {}

// Owner-set targets by year -> calendar month -> $. An OPEN month listed here
// is pinned to this figure instead of the catch-up value (which would otherwise
// be auto-persisted over it on every visit). Stretch is left to the model.
// Dec 2026 = $135k (2026-12-21): the $279,481 balance of its catch-up target
// was spread evenly over the stored Jul-Nov 2026 rows.
const TARGET_OVERRIDES = { 2026: { 12: 135_000 } }

// Fixed year→hue assignment (stable by position in the full years list, so
// toggling selections never repaints a year). Brighter portal steps only —
// the dark --cat tokens fail 3:1 on the panel surface.
const YEAR_HUES = ['#e09f3e', '#5a8794', '#c14f50', '#eab768', '#fff3b0', '#9e2a2b']
const fmt0 = new Intl.NumberFormat('en-AU', { maximumFractionDigits: 0 })
function money(v) {
  if (v == null || Number.isNaN(v)) return '—'
  return v < 0 ? `-$${fmt0.format(Math.abs(v))}` : `$${fmt0.format(v)}`
}
function compact(v) {
  if (v == null) return '—'
  const a = Math.abs(v)
  if (a >= 1e6) return `$${(v / 1e6).toFixed(1)}m`
  if (a >= 1e3) return `$${Math.round(v / 1e3)}k`
  return `$${Math.round(v)}`
}
function pct(v, dp = 0) { return v == null ? '—' : `${(v * 100).toFixed(dp)}%` }

function useTargetsData() {
  return useQuery({
    queryKey: ['revenue-targets'],
    queryFn: async () => {
      const [rev, tgt] = await Promise.all([
        // Same source as the Finance Dashboard: Xero P&L revenue snapshots
        // (accrual, revenue accounts only, net of credit notes) — NOT raw
        // invoice subtotals, which count non-revenue lines. Backfilled to 2022.
        supabase.from('finance_snapshot').select('period_month, revenue').order('period_month'),
        supabase.from('finance_revenue_targets').select('*'),
      ])
      if (rev.error) throw rev.error
      if (tgt.error) throw tgt.error
      return { revenue: rev.data ?? [], targets: tgt.data ?? [] }
    },
    // Actuals land nightly / on manual Sync (which invalidates); target edits
    // invalidate explicitly. No need to refetch on tab switch or window focus.
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
  })
}

function Tile({ icon: Icon, label, value, sub, hue = C.accent, valueColor = C.text, compact = false }) {
  return (
    <div style={{
      background: C.panel, border: `1px solid ${C.border}`, borderTop: `2px solid ${hue}`,
      borderRadius: 8, padding: compact ? '10px 12px 12px' : '14px 18px 16px', display: 'flex', flexDirection: 'column', gap: compact ? 6 : 8,
      minWidth: 0,
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        {Icon && <Icon size={14} strokeWidth={1.5} style={{ color: hue, flexShrink: 0 }} />}
        <span style={{ fontSize: 10, letterSpacing: '0.12em', textTransform: 'uppercase', color: C.muted, fontWeight: 500, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{label}</span>
      </div>
      <span style={{ fontFamily: '"JetBrains Mono", monospace', fontSize: compact ? '1.15rem' : '1.55rem', lineHeight: 1, fontWeight: 500, color: valueColor }}>{value}</span>
      <span style={{ fontSize: compact ? 10 : 11, color: C.muted, fontFamily: '"JetBrains Mono", monospace', minHeight: 14, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{sub || ''}</span>
    </div>
  )
}

function Panel({ title, icon: Icon, right, children }) {
  const isMobile = useIsMobile()
  return (
    <div style={{ background: C.panel, border: `1px solid ${C.border}`, borderRadius: 8, padding: isMobile ? 12 : 18, display: 'flex', flexDirection: 'column', gap: 14, minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
          {Icon && <Icon size={15} strokeWidth={1.5} style={{ color: C.accent }} />}
          <span style={{ fontSize: 13, fontWeight: 600, color: C.text }}>{title}</span>
        </div>
        {right}
      </div>
      {children}
    </div>
  )
}

function ChartTooltip({ active, payload, label }) {
  if (!active || !payload?.length) return null
  return (
    <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 6, padding: '8px 12px', fontFamily: '"JetBrains Mono", monospace', fontSize: 11 }}>
      <div style={{ color: C.muted, marginBottom: 4 }}>{label}</div>
      {payload.filter((p) => p.value != null).map((p) => (
        <div key={p.dataKey} style={{ color: p.color === 'transparent' ? C.text : p.color }}>
          {p.name}: {money(p.value)}
        </div>
      ))}
    </div>
  )
}

// Legend entry that doubles as a show/hide switch for a chart series.
function SeriesToggle({ label, dash, on, onClick }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={on}
      title={`${on ? 'Hide' : 'Show'} ${label} on the chart`}
      style={{
        display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer',
        background: on ? 'rgba(224,159,62,0.12)' : 'transparent',
        border: `1px solid ${on ? C.accent : C.border}`,
        color: on ? C.accent : C.faint,
        borderRadius: 6, padding: '3px 9px', fontSize: 10.5,
        fontFamily: '"JetBrains Mono", monospace', transition: 'all 120ms',
        textDecoration: on ? 'none' : 'line-through',
      }}
    >
      <svg width="16" height="2" aria-hidden="true" style={{ opacity: on ? 1 : 0.5 }}>
        <line x1="0" y1="1" x2="16" y2="1" stroke="currentColor" strokeWidth="2" strokeDasharray={dash} />
      </svg>
      {label}
    </button>
  )
}

function LegendRow({ years, hueForYear, showTarget, showStretch, onToggleTarget, onToggleStretch }) {
  return (
    <div style={{ display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap' }}>
      {years.map((y) => (
        <span key={y} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11, color: C.muted, fontFamily: '"JetBrains Mono", monospace' }}>
          <span style={{ width: 14, height: 2, background: hueForYear(y), display: 'inline-block' }} />
          {y}
        </span>
      ))}
      <span style={{ fontSize: 10, color: C.faint, fontFamily: '"JetBrains Mono", monospace' }}>
        solid actual
      </span>
      <SeriesToggle label="Target" dash="6 4" on={showTarget} onClick={onToggleTarget} />
      <SeriesToggle label="Stretch" dash="2 4" on={showStretch} onClick={onToggleStretch} />
    </div>
  )
}

function YearChips({ years, selected, onToggle }) {
  return (
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
      {years.map((y) => {
        const on = selected.includes(y)
        return (
          <button
            key={y}
            onClick={() => onToggle(y)}
            style={{
              background: on ? 'rgba(224,159,62,0.12)' : C.panel,
              border: `1px solid ${on ? C.accent : C.border}`,
              color: on ? C.accent : C.muted,
              borderRadius: 6, padding: '5px 12px', fontSize: 12, cursor: 'pointer',
              fontFamily: '"JetBrains Mono", monospace', transition: 'all 120ms',
            }}
          >
            {y}
          </button>
        )
      })}
    </div>
  )
}

// Editable target/stretch cell — commits on blur or Enter.
function EditCell({ value, onCommit, color }) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const commit = () => {
    setEditing(false)
    const trimmed = draft.trim()
    if (trimmed === '') { onCommit(null); return }
    const n = Number(trimmed.replace(/[$,\s]/g, ''))
    if (!Number.isNaN(n)) onCommit(n)
  }
  if (editing) {
    return (
      <input
        autoFocus
        defaultValue={value ?? ''}
        onChange={(e) => setDraft(e.target.value)}
        onFocus={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') setEditing(false) }}
        style={{
          width: 72, background: C.surface, border: `1px solid ${C.accent}`, borderRadius: 3,
          color: C.text, fontFamily: '"JetBrains Mono", monospace', fontSize: 11, padding: '2px 4px', textAlign: 'right',
        }}
      />
    )
  }
  return (
    <span
      onClick={() => setEditing(true)}
      title="Click to edit"
      style={{ cursor: 'pointer', color: value == null ? C.faint : color, borderBottom: `1px dashed ${C.borderSoft}` }}
    >
      {value == null ? '—' : `$${fmt0.format(value)}`}
    </span>
  )
}

// ── MTD pacing gauge ─────────────────────────────────────────────────────────
const GAUGE_MAX = 1.5 // dial scale tops out at 150% of pace
const GAUGE_SWEEP = 240 // degrees, from -120° to +120°
function polarXY(cx, cy, r, deg) {
  const a = (deg - 90) * (Math.PI / 180)
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)]
}
function arcPath(cx, cy, r, startDeg, endDeg) {
  const [x1, y1] = polarXY(cx, cy, r, startDeg)
  const [x2, y2] = polarXY(cx, cy, r, endDeg)
  return `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 ${endDeg - startDeg > 180 ? 1 : 0} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`
}
const ratioDeg = (v) => -GAUGE_SWEEP / 2 + (Math.min(Math.max(v, 0), GAUGE_MAX) / GAUGE_MAX) * GAUGE_SWEEP

// Shared status colour: green on pace, orange within 25% of pace, red below.
const paceHue = (v) => (v == null ? C.faint : v >= 1 ? C.green : v >= 0.75 ? palette.orange : C.red)
const GAUGE_ZONES = [[0, 0.75, () => C.red], [0.75, 1, () => palette.orange], [1, GAUGE_MAX, () => C.green]]

function PacingGauge({ ratio, label }) {
  const cx = 110; const cy = 104; const r = 80
  const hue = paceHue(ratio)
  const deg = ratioDeg(ratio ?? 0)
  const [nx, ny] = polarXY(cx, cy, r - 16, deg)
  return (
    <svg viewBox="0 0 220 150" style={{ width: 220, flexShrink: 0 }} role="img" aria-label={`${label} ${pct(ratio)}`}>
      {/* zone band (red / orange / green) + value arc */}
      {GAUGE_ZONES.map(([a, b, col]) => (
        <path key={a} d={arcPath(cx, cy, r, ratioDeg(a), ratioDeg(b))} fill="none" stroke={col()} strokeOpacity={0.2} strokeWidth={11} />
      ))}
      {ratio != null && ratio > 0 && (
        <path d={arcPath(cx, cy, r, -GAUGE_SWEEP / 2, deg)} fill="none" stroke={hue} strokeWidth={11} strokeLinecap="round" />
      )}
      {/* ticks */}
      {[0, 0.5, 1, 1.5].map((t) => {
        const d = ratioDeg(t)
        const [ox, oy] = polarXY(cx, cy, r + 9, d)
        const [ix, iy] = polarXY(cx, cy, r + 5, d)
        const [tx, ty] = polarXY(cx, cy, r + 20, d)
        const on100 = t === 1
        return (
          <g key={t}>
            <line x1={ix} y1={iy} x2={ox} y2={oy} stroke={on100 ? C.text : C.faint} strokeWidth={on100 ? 2 : 1} />
            <text x={tx} y={ty + 3} textAnchor="middle" fill={on100 ? C.muted : C.faint} fontSize={9} fontFamily='"JetBrains Mono", monospace'>
              {Math.round(t * 100)}%
            </text>
          </g>
        )
      })}
      {/* needle */}
      {ratio != null && (
        <>
          <line x1={cx} y1={cy} x2={nx} y2={ny} stroke={C.text} strokeWidth={2} strokeLinecap="round" />
          <circle cx={cx} cy={cy} r={4} fill={C.text} />
        </>
      )}
      <text x={cx} y={cy + 28} textAnchor="middle" fill={hue} fontSize={20} fontWeight={600} fontFamily='"JetBrains Mono", monospace'>
        {pct(ratio)}
      </text>
      <text x={cx} y={cy + 42} textAnchor="middle" fill={C.muted} fontSize={9} letterSpacing="0.1em" fontFamily='"JetBrains Mono", monospace'>
        {label}
      </text>
    </svg>
  )
}

// Dollar-scale forecast dial: needle at the predicted year-end, plan marked on
// the arc. Zones are relative to plan (red <90%, orange 90–100%, green ≥plan).
function ForecastGauge({ value, plan, min = 1_000_000, max = 2_500_000 }) {
  const cx = 110; const cy = 104; const r = 80
  const toDeg = (v) => -GAUGE_SWEEP / 2 + ((Math.min(Math.max(v, min), max) - min) / (max - min)) * GAUGE_SWEEP
  const hue = value == null ? C.faint : value >= plan ? C.green : value >= plan * 0.9 ? palette.orange : C.red
  const zones = [[min, plan * 0.9, C.red], [plan * 0.9, plan, palette.orange], [plan, max, C.green]]
  const deg = toDeg(value ?? min)
  const [nx, ny] = polarXY(cx, cy, r - 16, deg)
  return (
    <svg viewBox="0 0 220 150" style={{ width: 220, flexShrink: 0 }} role="img" aria-label={`Rear view forecast ${value == null ? '—' : compact(value)}`}>
      {zones.map(([a, b, col]) => (
        <path key={a} d={arcPath(cx, cy, r, toDeg(a), toDeg(b))} fill="none" stroke={col} strokeOpacity={0.2} strokeWidth={11} />
      ))}
      {value != null && (
        <path d={arcPath(cx, cy, r, -GAUGE_SWEEP / 2, deg)} fill="none" stroke={hue} strokeWidth={11} strokeLinecap="round" />
      )}
      {[min, 1_500_000, plan, max].map((t) => {
        const d = toDeg(t)
        const [ox, oy] = polarXY(cx, cy, r + 9, d)
        const [ix, iy] = polarXY(cx, cy, r + 5, d)
        const [tx, ty] = polarXY(cx, cy, r + 20, d)
        const onPlan = t === plan
        return (
          <g key={t}>
            <line x1={ix} y1={iy} x2={ox} y2={oy} stroke={onPlan ? C.text : C.faint} strokeWidth={onPlan ? 2 : 1} />
            <text x={tx} y={ty + 3} textAnchor="middle" fill={onPlan ? C.muted : C.faint} fontSize={9} fontFamily='"JetBrains Mono", monospace'>
              {`$${(t / 1e6).toFixed(1)}m`}
            </text>
          </g>
        )
      })}
      {value != null && (
        <>
          <line x1={cx} y1={cy} x2={nx} y2={ny} stroke={C.text} strokeWidth={2} strokeLinecap="round" />
          <circle cx={cx} cy={cy} r={4} fill={C.text} />
        </>
      )}
      <text x={cx} y={cy + 28} textAnchor="middle" fill={hue} fontSize={20} fontWeight={600} fontFamily='"JetBrains Mono", monospace'>
        {value == null ? '—' : `$${(value / 1e6).toFixed(2)}m`}
      </text>
      <text x={cx} y={cy + 42} textAnchor="middle" fill={C.muted} fontSize={9} letterSpacing="0.1em" fontFamily='"JetBrains Mono", monospace'>
        REAR VIEW FORECAST
      </text>
    </svg>
  )
}

// Dial + stat drawer. `ratio` drives the gauge (or pass a custom `gauge` node);
// `rows` is the breakdown that slides out from behind the dial on click.
function PacingPanel({ title, right, gaugeLabel, ratio, gauge, rows, emptyHint }) {
  const [open, setOpen] = useState(false)
  const isMobile = useIsMobile()
  const dial = (
    <button
      onClick={() => setOpen((o) => !o)}
      title={open ? 'Hide breakdown' : 'Show breakdown'}
      aria-expanded={open}
      style={{
        background: C.panel, border: 'none', padding: 0, cursor: 'pointer',
        position: 'relative', zIndex: 1, flexShrink: 0, lineHeight: 0,
      }}
    >
      {gauge ?? <PacingGauge ratio={ratio} label={gaugeLabel} />}
    </button>
  )
  const rowGrid = (
    <div style={{
      display: 'grid', gridTemplateColumns: isMobile ? '1fr auto' : 'auto auto',
      columnGap: 20, rowGap: 8, fontFamily: '"JetBrains Mono", monospace', fontSize: 12,
      whiteSpace: 'nowrap', width: isMobile ? '100%' : undefined,
    }}>
      {rows?.map((row) => (
        <div key={row.label} style={{ display: 'contents' }}>
          <span style={{ color: C.muted, overflow: 'hidden', textOverflow: 'ellipsis' }}>{row.label}</span>
          <span style={{ color: row.color, textAlign: 'right', fontWeight: 500 }}>{row.value}</span>
        </div>
      ))}
    </div>
  )
  return (
    <Panel title={title} icon={GaugeIcon} right={right}>
      {!rows ? (
        <span style={{ fontSize: 12, color: C.muted, fontFamily: '"JetBrains Mono", monospace' }}>{emptyHint}</span>
      ) : isMobile ? (
        // Stacked: dial centred, breakdown expands downward on tap.
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
          {dial}
          {!open && (
            <span style={{ fontSize: 10, color: C.faint, fontFamily: '"JetBrains Mono", monospace' }}>
              tap dial for breakdown
            </span>
          )}
          <div style={{
            display: 'grid', gridTemplateRows: open ? '1fr' : '0fr', width: '100%',
            transition: 'grid-template-rows 340ms cubic-bezier(0.22, 0.9, 0.3, 1)',
          }}>
            <div style={{ overflow: 'hidden', minHeight: 0, opacity: open ? 1 : 0, transition: 'opacity 260ms ease' }}>
              <div style={{ paddingTop: 12 }}>{rowGrid}</div>
            </div>
          </div>
        </div>
      ) : (
        <div style={{ display: 'flex', alignItems: 'center', minHeight: 150, position: 'relative' }}>
          {dial}
          <div style={{ overflow: 'hidden', flex: 1 }}>
            <div style={{
              display: 'flex', alignItems: 'center', gap: 16, paddingLeft: 20,
              transform: open ? 'translateX(0)' : 'translateX(-104%)',
              opacity: open ? 1 : 0,
              transition: 'transform 340ms cubic-bezier(0.22, 0.9, 0.3, 1), opacity 260ms ease',
            }}>
              {rowGrid}
            </div>
          </div>
          {!open && (
            <span style={{ position: 'absolute', right: 18, fontSize: 10, color: C.faint, fontFamily: '"JetBrains Mono", monospace', pointerEvents: 'none' }}>
              tap dial ›
            </span>
          )}
        </div>
      )}
    </Panel>
  )
}

export default function RevenueTargets() {
  const { data, isLoading, error } = useTargetsData()
  const qc = useQueryClient()
  const isMobile = useIsMobile()
  const now = new Date()
  const thisYear = now.getFullYear()
  const thisMonth = now.getMonth() + 1
  const [selYearsRaw, setSelYears] = useState(null) // null → default to current year
  // Chart series switches (legend buttons): target on, stretch off by default.
  const [showTarget, setShowTarget] = useState(true)
  const [showStretch, setShowStretch] = useState(false)
  // Shared with every finance app — one press syncs all of them (financeSync.js).

  const upsert = useMutation({
    mutationFn: async (row) => {
      const { error: e } = await supabase.from('finance_revenue_targets')
        .upsert(row, { onConflict: 'year,month' })
      if (e) throw e
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['revenue-targets'] }),
  })

  // ── Seasonality model (client-side, pure) ────────────────────────────────────
  // Median-of-actuals seasonality plan for the current year. Targets come from
  // the static plan (a strict partition of the annual totals); the rolling
  // model is only used for completed/actual/YTD metadata in the table.
  const BASE_TOTAL = 2_000_000
  const STRETCH_TOTAL = 2_500_000
  // Owner-supplied revenue committed on top of organic seasonality, carved out
  // of the annual totals before the seasonal spread (see COMMITTED_REVENUE).
  const committed = COMMITTED_REVENUE[thisYear] ?? EMPTY_COMMITTED
  const seasonality = useMemo(() => {
    if (!data?.revenue?.length) return null
    const actuals = data.revenue.map((r) => {
      const d = new Date(r.period_month)
      return { year: d.getFullYear(), month: d.getMonth() + 1, revenue: Number(r.revenue) }
    })
    try {
      const model = computeSeasonalityTargets(actuals, { baseTotal: BASE_TOTAL, stretchTotal: STRETCH_TOTAL, now, committed })
      const rolling = applyRollingReallocation(model, actuals, { year: thisYear, baseTotal: BASE_TOTAL, stretchTotal: STRETCH_TOTAL, now, committed })
      for (const m of rolling.months) {
        const pinned = TARGET_OVERRIDES[thisYear]?.[m.month]
        if (pinned != null && !m.completed) m.base = pinned
      }
      for (const w of [...model.warnings, ...rolling.warnings]) console.warn('[seasonality]', w)
      for (const l of [...model.logs, ...rolling.logs]) console.info('[seasonality]', l)
      return { model, rolling }
    } catch (e) {
      console.error('[seasonality]', e)
      return null
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, thisYear])

  // Rear-view forecast: completed 2026 months × historical (full-year ÷ same-
  // months) ratios → year-end distribution → chance of hitting the plan.
  const rearView = useMemo(() => {
    if (!data?.revenue?.length) return null
    const actuals = data.revenue.map((r) => {
      const d = new Date(r.period_month)
      return { year: d.getFullYear(), month: d.getMonth() + 1, revenue: Number(r.revenue) }
    })
    try {
      const rv = computeRearViewForecast(actuals, { year: thisYear, planTotal: BASE_TOTAL, now })
      for (const w of rv.warnings) console.warn('[rear-view]', w)
      for (const l of rv.logs) console.info('[rear-view]', l)
      return rv
    } catch (e) {
      console.error('[rear-view]', e)
      return null
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, thisYear])

  // Auto-persist adjusted targets for OPEN months only — completed months keep
  // the target that was set at the time, so past hit/miss stays honest. Writes
  // only when the stored values differ, so this settles after one pass.
  const applying = useRef(false)
  useEffect(() => {
    if (!seasonality || !data?.targets || applying.current) return
    const stored = new Map(data.targets.filter((t) => t.year === thisYear).map((t) => [t.month, t]))
    // Catch-up targets: completed months keep the plan they were judged
    // against; open months absorb the YTD shortfall so hitting them lands the
    // year on $2.0m. The stored series sums above the plan when behind — the
    // UI deliberately displays the plan totals instead.
    // Completed months are NEVER rewritten — their stored row is the target
    // that was live during the month. (Rewriting them to planBase revised Oct
    // 26 from $250k to $177k on 1 Nov, because planBase's medians absorb each
    // newly completed month.) A completed month only gets planBase if it has
    // no stored row at all.
    const wanted = seasonality.rolling.months
      .filter((m) => !m.completed || !stored.has(m.month))
      .map((m) => ({
        month: m.month,
        target: m.completed ? m.planBase : m.base,
        stretch: m.completed ? m.planStretch : m.stretch,
      }))
    const dirty = wanted
      .filter((w) => {
        const s = stored.get(w.month)
        return !s || Math.round(Number(s.target ?? -1)) !== w.target || Math.round(Number(s.stretch ?? -1)) !== w.stretch
      })
      .map((w) => ({ year: thisYear, month: w.month, target: w.target, stretch: w.stretch, updated_at: new Date().toISOString() }))
    if (!dirty.length) return
    applying.current = true
    supabase.from('finance_revenue_targets').upsert(dirty, { onConflict: 'year,month' })
      .then(({ error: e }) => {
        if (e) console.error('[seasonality] auto-apply failed:', e)
        else console.info(`[seasonality] auto-applied adjusted targets to ${dirty.length} open month(s)`)
        applying.current = false
        qc.invalidateQueries({ queryKey: ['revenue-targets'] })
      })
  }, [seasonality, data, thisYear, qc])

  // Target a month is judged against: the stored (locked) row for completed
  // months, the live catch-up value for open ones.
  const judgedTarget = (m, key = 'target') => {
    if (!m.completed) return key === 'target' ? m.base : m.stretch
    const s = data?.targets?.find((t) => t.year === thisYear && t.month === m.month)?.[key]
    return s != null ? Number(s) : key === 'target' ? m.planBase : m.planStretch
  }

  // year -> month -> { actual, target, stretch }
  const grid = useMemo(() => {
    if (!data) return {}
    const g = {}
    const ensure = (y, m) => {
      g[y] ??= {}
      g[y][m] ??= { actual: null, target: null, stretch: null }
      return g[y][m]
    }
    for (const r of data.revenue) {
      const d = new Date(r.period_month)
      ensure(d.getFullYear(), d.getMonth() + 1).actual = Number(r.revenue)
    }
    for (const t of data.targets) {
      const cell = ensure(t.year, t.month)
      cell.target = t.target == null ? null : Number(t.target)
      cell.stretch = t.stretch == null ? null : Number(t.stretch)
    }
    return g
  }, [data])

  const years = useMemo(() => {
    const ys = Object.keys(grid).map(Number).sort((a, b) => a - b)
    // Always include the current year so targets can be entered ahead of actuals.
    if (ys.length && !ys.includes(thisYear)) ys.push(thisYear)
    return ys
  }, [grid, thisYear])

  const sumRow = (y, key, uptoMonth = 12) => {
    let s = null
    for (let m = 1; m <= uptoMonth; m++) {
      const v = grid[y]?.[m]?.[key]
      if (v != null) s = (s ?? 0) + v
    }
    return s
  }

  // MTD/YTD pacing — actual so far vs the working-day (Mon–Fri) pro-rata share
  // of the target, plus a straight-line projection at current pace. Both dials
  // use the same working-day basis so they tick forward together each workday:
  // MTD over the month's workdays, YTD over the whole year's workdays.
  const countWorkdays = (month, uptoDay) => {
    let n = 0
    const last = uptoDay ?? new Date(thisYear, month, 0).getDate()
    for (let d = 1; d <= last; d++) {
      const dow = new Date(thisYear, month - 1, d).getDay()
      if (dow !== 0 && dow !== 6) n++
    }
    return n
  }
  const workdaysInMonth = countWorkdays(thisMonth)
  const workdaysElapsed = countWorkdays(thisMonth, now.getDate())
  const elapsedFrac = workdaysInMonth ? Math.min(workdaysElapsed / workdaysInMonth, 1) : 0

  // Tiles — current month + YTD vs target. The YTD target tracks to today:
  // completed months in full, the current month pro-rated by elapsed workdays,
  // so the ratio measures pace against where the year should be right now.
  const curr = grid[thisYear]?.[thisMonth]
  const ytdActual = sumRow(thisYear, 'actual', thisMonth)
  const priorMonthsTarget = sumRow(thisYear, 'target', thisMonth - 1)
  const ytdTarget = curr?.target != null
    ? (priorMonthsTarget ?? 0) + curr.target * elapsedFrac
    : priorMonthsTarget
  const ytdRatio = ytdTarget ? ytdActual / ytdTarget : null
  const prevYtd = sumRow(thisYear - 1, 'actual', thisMonth)
  const mtdActual = curr?.actual ?? null
  const mtdTarget = curr?.target != null ? curr.target * elapsedFrac : null
  const mtdPace = mtdTarget ? (mtdActual ?? 0) / mtdTarget : null
  const mtdProjected = mtdPace != null && curr?.target != null ? curr.target * mtdPace : null

  const selYears = useMemo(() => {
    const sel = selYearsRaw ?? [thisYear]
    const valid = sel.filter((y) => years.includes(y))
    return valid.length ? valid : years.slice(-1)
  }, [selYearsRaw, years, thisYear])
  const single = selYears.length === 1
  const hueForYear = (y) => YEAR_HUES[Math.max(0, years.indexOf(y)) % YEAR_HUES.length]
  const toggleYear = (y) => {
    const next = selYears.includes(y) ? selYears.filter((v) => v !== y) : [...selYears, y].sort((a, b) => a - b)
    if (next.length) setSelYears(next)
  }

  const chartData = useMemo(() => MONTHS.map((label, i) => {
    const row = { label }
    for (const y of selYears) {
      row[`a${y}`] = grid[y]?.[i + 1]?.actual ?? null
      row[`t${y}`] = grid[y]?.[i + 1]?.target ?? null
      row[`s${y}`] = grid[y]?.[i + 1]?.stretch ?? null
    }
    return row
  }), [grid, selYears])

  if (isLoading) {
    return <div style={{ height: '100%', display: 'grid', placeItems: 'center', background: C.bg, color: C.muted, fontFamily: '"JetBrains Mono", monospace', fontSize: 13 }}>Loading revenue &amp; targets…</div>
  }
  if (error) {
    return <div style={{ height: '100%', display: 'grid', placeItems: 'center', background: C.bg, color: C.red, fontFamily: '"JetBrains Mono", monospace', fontSize: 13 }}>Failed to load: {error.message}</div>
  }

  const commitCell = (year, month, field, value) => {
    const existing = grid[year]?.[month] ?? {}
    upsert.mutate({
      year, month,
      target: field === 'target' ? value : existing.target ?? null,
      stretch: field === 'stretch' ? value : existing.stretch ?? null,
      updated_at: new Date().toISOString(),
    })
  }

  const th = { padding: '7px 10px', fontSize: 10, letterSpacing: '0.08em', textTransform: 'uppercase', color: C.muted, textAlign: 'right', whiteSpace: 'nowrap', borderBottom: `1px solid ${C.border}` }
  const td = { padding: '6px 10px', fontFamily: '"JetBrains Mono", monospace', fontSize: 11.5, textAlign: 'right', whiteSpace: 'nowrap', borderBottom: `1px solid ${C.borderSoft}` }

  return (
    <div style={{ height: '100%', overflow: 'auto', background: C.bg, padding: isMobile ? 12 : 20, fontFamily: 'Inter, system-ui, sans-serif' }}>
      <div style={{ maxWidth: 1180, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 16 }}>

        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
          <div>
            <h1 style={{ fontSize: 18, fontWeight: 600, color: C.text, margin: 0 }}>Targets</h1>
            <span style={{ fontSize: 12, color: C.muted, fontFamily: '"JetBrains Mono", monospace' }}>
              Actuals: Xero P&amp;L revenue (GST-exclusive) — same source as the Finance Dashboard · targets editable inline
            </span>
          </div>
          <FinanceSyncButton />
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: isMobile ? 'repeat(2, minmax(0, 1fr))' : 'repeat(auto-fit, minmax(180px, 1fr))', gap: isMobile ? 8 : 12 }}>
          <Tile compact={isMobile} icon={CurrencyDollarIcon} label={`${MONTHS[thisMonth - 1]} ${yy(thisYear)} Actual`} value={money(curr?.actual)} hue={C.accent} valueColor={C.accent}
            sub={curr?.target != null ? `target ${money(curr.target)}` : 'no target set'} />
          <Tile compact={isMobile} icon={GaugeIcon} label="Month vs Target"
            value={curr?.target ? pct(curr.actual != null ? curr.actual / curr.target : null) : '—'}
            hue={C.target}
            valueColor={curr?.target && curr?.actual >= curr.target ? C.green : C.text} />
          <Tile compact={isMobile} icon={ChartLineIcon} label={`YTD ${thisYear}`} value={money(ytdActual)} hue={C.green}
            sub={prevYtd != null ? `prev yr YTD ${money(prevYtd)}` : ''} />
          <Tile compact={isMobile} icon={TargetIcon} label="YTD vs Target" value={pct(ytdRatio)} hue={C.accent}
            valueColor={ytdRatio == null ? C.text : ytdRatio >= 1 ? C.green : C.red}
            sub={ytdTarget != null ? `target ${money(ytdTarget)} to today` : 'no targets set'} />
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(460px, 100%), 1fr))', gap: 16 }}>
          <PacingPanel
            title={`MTD Pacing — ${MONTHS[thisMonth - 1]} ${yy(thisYear)}`}
            gaugeLabel="MTD PACE"
            ratio={mtdPace}
            right={
              <span style={{ fontSize: 11, color: C.faint, fontFamily: '"JetBrains Mono", monospace' }}>
                workday {workdaysElapsed} of {workdaysInMonth} · {pct(elapsedFrac)} elapsed
              </span>
            }
            rows={curr?.target == null ? null : [
              { label: 'MTD actual', value: money(mtdActual), color: C.accent },
              { label: 'MTD target (pro-rata)', value: money(mtdTarget), color: C.target },
              {
                label: 'MTD variance',
                value: mtdActual != null && mtdTarget != null ? money(mtdActual - mtdTarget) : '—',
                color: mtdActual != null && mtdTarget != null ? (mtdActual >= mtdTarget ? C.green : C.red) : C.faint,
              },
              { label: 'Pro-rata month estimate', value: money(mtdProjected), color: C.text },
              { label: 'Month target', value: money(curr.target), color: C.muted },
            ]}
            emptyHint={`No target set for ${MONTHS[thisMonth - 1]} — enter one in the matrix below to enable pacing.`}
          />
          <PacingPanel
            title={`Annual Projection — ${thisYear}`}
            gauge={<ForecastGauge value={rearView?.forecast} plan={BASE_TOTAL} />}
            right={
              <span style={{ fontSize: 11, color: C.faint, fontFamily: '"JetBrains Mono", monospace' }}>
                growth trend × seasonal shape
              </span>
            }
            rows={rearView?.forecast == null ? null : [
              { label: `Completed months (${rearView.monthsUsed}) actual`, value: money(rearView.ytd), color: C.accent },
              {
                label: 'Growth trend (annualised)',
                value: `${rearView.growthAnnual >= 0 ? '+' : ''}${(rearView.growthAnnual * 100).toFixed(0)}%/yr`,
                color: rearView.growthAnnual >= 0 ? C.green : C.red,
              },
              { label: `Forecast ${MONTHS[thisMonth - 1]}–Dec`, value: money(rearView.remainderForecast), color: C.target },
              {
                label: 'Forecast year-end',
                value: money(rearView.forecast),
                color: rearView.forecast >= BASE_TOTAL ? C.green : rearView.forecast >= BASE_TOTAL * 0.9 ? palette.orange : C.red,
              },
              { label: '±1σ range', value: `${compact(rearView.forecast - rearView.sigma)}–${compact(rearView.forecast + rearView.sigma)}`, color: C.muted },
              {
                label: `Chance of ≥ $${(BASE_TOTAL / 1e6).toFixed(1)}m`,
                value: pct(rearView.probability),
                color: rearView.probability >= 0.65 ? C.green : rearView.probability >= 0.4 ? palette.orange : C.red,
              },
              { label: 'Year plan', value: money(BASE_TOTAL), color: C.muted },
            ]}
            emptyHint="Not enough history for a rear-view forecast — needs 2+ complete prior years."
          />
        </div>

        {/* Year filter — drives both the chart overlay and which tables show */}
        <YearChips years={years} selected={selYears} onToggle={toggleYear} />

        <Panel
          title={`Monthly Revenue vs Target — ${selYears.join(' · ')}`}
          icon={TargetIcon}
          right={
            <LegendRow
              years={selYears} hueForYear={hueForYear}
              showTarget={showTarget} showStretch={showStretch}
              onToggleTarget={() => setShowTarget((v) => !v)}
              onToggleStretch={() => setShowStretch((v) => !v)}
            />
          }
        >
          <ResponsiveContainer width="100%" height={isMobile ? 220 : 260}>
            <ComposedChart data={chartData} margin={{ top: 10, right: 10, left: isMobile ? 0 : 8, bottom: 0 }}>
              <CartesianGrid stroke={C.borderSoft} vertical={false} />
              <XAxis dataKey="label" tick={{ fill: C.muted, fontSize: 10 }} axisLine={{ stroke: C.border }} tickLine={false} />
              <YAxis tick={{ fill: C.muted, fontSize: 10 }} axisLine={false} tickLine={false} tickFormatter={compact} width={isMobile ? 40 : 48} />
              <Tooltip content={<ChartTooltip />} cursor={{ fill: 'rgba(255,255,255,0.03)' }} />
              {selYears.map((y) => {
                const hue = hueForYear(y)
                return [
                  <Line key={`a${y}`} dataKey={`a${y}`} name={`${y} Actual`} stroke={hue} strokeWidth={2}
                    dot={{ r: 2.5, fill: hue, strokeWidth: 0 }} activeDot={{ r: 4 }} isAnimationActive={false} />,
                  ...(showTarget ? [
                    <Line key={`t${y}`} dataKey={`t${y}`} name={`${y} Target`} stroke={hue} strokeWidth={1.5}
                      strokeDasharray="6 4" strokeOpacity={0.75} dot={false} connectNulls isAnimationActive={false} />,
                  ] : []),
                  // One year: neutral grey. Several: the year's hue, so each
                  // stretch line can be matched to its year.
                  ...(showStretch ? [
                    <Line key={`s${y}`} dataKey={`s${y}`} name={`${y} Stretch`} stroke={single ? C.faint : hue} strokeWidth={1.5}
                      strokeOpacity={single ? 1 : 0.55} strokeDasharray="2 4" dot={false} connectNulls isAnimationActive={false} />,
                  ] : []),
                ]
              })}
            </ComposedChart>
          </ResponsiveContainer>
        </Panel>

        {seasonality && (
          <Panel
            title={`${thisYear} Seasonality Model — $${(BASE_TOTAL / 1e6).toFixed(1)}m base / $${(STRETCH_TOTAL / 1e6).toFixed(1)}m stretch`}
            icon={GaugeIcon}
          >
            {[...seasonality.model.warnings, ...seasonality.rolling.warnings].map((w, i) => (
              <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8, background: 'rgba(158,42,43,0.12)', border: '1px solid rgba(158,42,43,0.4)', borderRadius: 6, padding: '8px 12px' }}>
                <TriangleAlertIcon size={14} strokeWidth={1.6} style={{ color: C.red, flexShrink: 0 }} />
                <span style={{ fontSize: 12, color: C.muted }}>{w}</span>
              </div>
            ))}
            {Object.keys(committed).length > 0 && (
              <span style={{ fontSize: 11, color: C.muted, fontFamily: '"JetBrains Mono", monospace' }}>
                Committed revenue folded into targets: {Object.entries(committed).map(([m, v]) => `${MONTHS[m - 1]} +$${fmt0.format(v)}`).join(' · ')} — organic spread carved down so the year still totals ${(BASE_TOTAL / 1e6).toFixed(1)}m
              </span>
            )}
            {isMobile && (
              <span style={{ fontSize: 10, color: C.faint, fontFamily: '"JetBrains Mono", monospace' }}>swipe table sideways ›</span>
            )}
            <div style={{ overflowX: 'auto', WebkitOverflowScrolling: 'touch' }}>
              <table style={{ borderCollapse: 'collapse', width: '100%', minWidth: 980 }}>
                <thead>
                  <tr>
                    <th style={{ padding: '7px 10px', fontSize: 10, letterSpacing: '0.08em', textTransform: 'uppercase', color: C.muted, textAlign: 'left', borderBottom: `1px solid ${C.border}` }}>Series</th>
                    {seasonality.rolling.months.map((m) => (
                      <th key={m.month} style={{ padding: '7px 10px', fontSize: 10, letterSpacing: '0.08em', textTransform: 'uppercase', color: m.completed ? C.faint : C.muted, textAlign: 'right', borderBottom: `1px solid ${C.border}` }}>
                        {MONTHS[m.month - 1]}{m.completed ? ' ✓' : ''}
                      </th>
                    ))}
                    <th style={{ padding: '7px 10px', fontSize: 10, letterSpacing: '0.08em', textTransform: 'uppercase', color: C.text, textAlign: 'right', borderBottom: `1px solid ${C.border}` }}>Year</th>
                  </tr>
                </thead>
                <tbody>
                  {[
                    // Actual as a share of that month's target (historical plan for
                    // completed months, catch-up value for open ones); Year = YTD
                    // actual over the targets of the months that have actuals.
                    {
                      label: '% Achieved', color: C.faint,
                      render: (m) => {
                        const target = judgedTarget(m)
                        if (m.actual == null || !target) return '—'
                        const pct = (m.actual / target) * 100
                        const color = pct >= 100 ? C.green : pct >= 95 ? palette.orange : m.completed ? C.red : C.text
                        return <span style={{ color }}>{`${pct.toFixed(1)}%`}</span>
                      },
                      total: (() => {
                        const withActual = seasonality.rolling.months.filter((m) => m.actual != null)
                        const target = withActual.reduce((s, m) => s + judgedTarget(m), 0)
                        return target ? `${((seasonality.rolling.ytdActual / target) * 100).toFixed(1)}%` : '—'
                      })(),
                    },
                    {
                      label: 'Actual', color: C.text,
                      render: (m) => {
                        if (m.actual == null) return '—'
                        if (!m.completed) return `$${fmt0.format(Math.round(m.actual))}`
                        // ✓ hit, ~ within 5% of target (orange), ✗ miss
                        const tgt = judgedTarget(m)
                        const near = m.actual < tgt && m.actual >= tgt * 0.95
                        const hit = m.actual >= tgt
                        const mark = hit ? ' ✓' : near ? ' ~' : ' ✗'
                        const color = hit ? C.green : near ? palette.orange : C.red
                        return <span style={{ color }}>{`$${fmt0.format(Math.round(m.actual))}${mark}`}</span>
                      },
                      total: money(seasonality.rolling.ytdActual),
                    },
                    // Completed months show their historical plan, open months the
                    // catch-up value. Year cells show rolling.sums (actuals-to-date +
                    // remaining targets) — i.e. the plan totals, not the cell sum.
                    { label: 'Target', render: (m) => `$${fmt0.format(judgedTarget(m))}`, color: C.accent, total: money(seasonality.rolling.sums.base) },
                    { label: 'Stretch', render: (m) => `$${fmt0.format(judgedTarget(m, 'stretch'))}`, color: C.muted, total: money(seasonality.rolling.sums.stretch) },
                  ].map((row) => (
                    <tr key={row.label}>
                      <td style={{ padding: '6px 10px', fontFamily: '"JetBrains Mono", monospace', fontSize: 11.5, color: row.color, whiteSpace: 'nowrap', borderBottom: `1px solid ${C.borderSoft}` }}>{row.label}</td>
                      {seasonality.rolling.months.map((m) => (
                        <td key={m.month} style={{ padding: '6px 10px', fontFamily: '"JetBrains Mono", monospace', fontSize: 11.5, textAlign: 'right', whiteSpace: 'nowrap', color: m.completed && (row.label === 'Target' || row.label === 'Stretch') ? C.faint : C.text, borderBottom: `1px solid ${C.borderSoft}` }}>
                          {row.render(m)}
                        </td>
                      ))}
                      <td style={{ padding: '6px 10px', fontFamily: '"JetBrains Mono", monospace', fontSize: 11.5, textAlign: 'right', fontWeight: 600, color: row.color, borderBottom: `1px solid ${C.borderSoft}` }}>{row.total}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
        )}

        <Panel title="Sales Targets Matrix" icon={CurrencyDollarIcon}
          right={<span style={{ fontSize: 11, color: C.faint, fontFamily: '"JetBrains Mono", monospace' }}>{isMobile ? 'tap a target/stretch cell to edit · swipe sideways ›' : 'click a target/stretch cell to edit'}</span>}>
          <div style={{ overflowX: 'auto', WebkitOverflowScrolling: 'touch' }}>
            <table style={{ borderCollapse: 'collapse', width: '100%', minWidth: 980 }}>
              <thead>
                <tr>
                  <th style={{ ...th, textAlign: 'left' }}>Year</th>
                  <th style={{ ...th, textAlign: 'left' }}>Series</th>
                  {MONTHS.map((m) => <th key={m} style={th}>{m}</th>)}
                  <th style={{ ...th, color: C.text }}>Total</th>
                </tr>
              </thead>
              <tbody>
                {selYears.map((y) => {
                  const hasStretch = MONTHS.some((_, i) => grid[y]?.[i + 1]?.stretch != null) || y >= thisYear
                  const rows = [
                    { key: 'actual', label: 'Actual', color: C.accent, editable: false },
                    { key: 'target', label: 'Target', color: C.target, editable: true },
                    ...(hasStretch ? [{ key: 'stretch', label: 'Stretch', color: C.faint, editable: true }] : []),
                  ]
                  return rows.map((row, ri) => (
                    <tr key={`${y}-${row.key}`} style={{ background: row.key === 'actual' ? 'rgba(255,255,255,0.015)' : 'transparent' }}>
                      {ri === 0 && (
                        <td rowSpan={rows.length} style={{ ...td, textAlign: 'left', color: C.text, fontWeight: 600, fontSize: 13, verticalAlign: 'top', borderBottom: `1px solid ${C.border}` }}>
                          {y}
                        </td>
                      )}
                      <td style={{ ...td, textAlign: 'left', color: row.color, borderBottom: ri === rows.length - 1 ? `1px solid ${C.border}` : td.borderBottom }}>{row.label}</td>
                      {MONTHS.map((_, i) => {
                        const cell = grid[y]?.[i + 1]
                        const v = cell?.[row.key]
                        const isFuture = y > thisYear || (y === thisYear && i + 1 > thisMonth)
                        return (
                          <td key={i} style={{ ...td, borderBottom: ri === rows.length - 1 ? `1px solid ${C.border}` : td.borderBottom }}>
                            {row.editable
                              ? <EditCell value={v} color={row.color} onCommit={(n) => commitCell(y, i + 1, row.key, n)} />
                              : <span style={{
                                  color: v == null ? C.faint : C.text,
                                  opacity: isFuture ? 0.5 : 1,
                                  fontWeight: cell?.target != null && v != null && v >= cell.target ? 600 : 400,
                                }}>
                                  {v == null ? '—' : `$${fmt0.format(v)}`}
                                </span>}
                          </td>
                        )
                      })}
                      <td style={{ ...td, color: row.key === 'actual' ? C.accent : row.color, fontWeight: 600, borderBottom: ri === rows.length - 1 ? `1px solid ${C.border}` : td.borderBottom }}>
                        {/* Current-year target/stretch totals show the plan basis —
                            catch-up targets intentionally sum above it. */}
                        {y === thisYear && row.key === 'target' ? money(BASE_TOTAL)
                          : y === thisYear && row.key === 'stretch' ? money(STRETCH_TOTAL)
                          : money(sumRow(y, row.key))}
                      </td>
                    </tr>
                  ))
                })}
              </tbody>
            </table>
          </div>
        </Panel>

      </div>
    </div>
  )
}

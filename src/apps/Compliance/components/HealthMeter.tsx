import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { FAIL_BELOW, useAuditHealth, type Health } from '../lib/health';

const VERDICT: Record<Health['verdict'], { label: string; bar: string; text: string }> = {
  pass: { label: 'Audit ready', bar: 'bg-success', text: 'text-success' },
  gaps: { label: 'Not ready — gaps to close', bar: 'bg-warning', text: 'text-warning' },
  fail: { label: 'Would fail an audit', bar: 'bg-destructive', text: 'text-destructive' },
};

/** Audit-readiness meter: 100% = every check met, under 50% = fail. */
export default function HealthMeter() {
  const { health, error, isLoading } = useAuditHealth();
  const [open, setOpen] = useState(false);

  if (error) return <p className="mb-6 text-sm text-destructive">Audit readiness could not be worked out: {error.message}</p>;
  if (isLoading || !health) return <div className="mb-6 h-[92px] rounded-lg border border-border bg-card" aria-busy="true" />;

  const v = VERDICT[health.verdict];
  const gaps = health.checks.filter((c) => c.score < 1).sort((a, b) => b.weight * (1 - b.score) - a.weight * (1 - a.score));
  const met = health.checks.filter((c) => c.score >= 1);

  return (
    <section className="mb-6 rounded-lg border border-border bg-card" aria-label="Audit readiness">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-center gap-5 px-5 py-4 text-left"
      >
        <span className={`w-24 shrink-0 text-4xl font-bold tabular-nums ${v.text}`}>{health.score}%</span>
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline justify-between gap-3">
            <span className="text-sm font-semibold text-foreground">Audit readiness</span>
            <span className={`text-sm font-semibold ${v.text}`}>{v.label}</span>
          </span>
          <span
            className="relative mt-2 block h-2.5 rounded-full bg-muted"
            role="meter"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={health.score}
            aria-label="Audit readiness"
          >
            <span className={`block h-full rounded-full ${v.bar}`} style={{ width: `${health.score}%` }} />
            <span className="absolute -top-1 h-[18px] w-0.5 bg-foreground/70" style={{ left: `${FAIL_BELOW}%` }} />
          </span>
          <span className="relative mt-1 block h-4 text-[11px] text-muted-foreground">
            <span className="absolute -translate-x-1/2" style={{ left: `${FAIL_BELOW}%` }}>Fail below {FAIL_BELOW}%</span>
            <span className="absolute right-0">Pass 100%</span>
          </span>
        </span>
        {open ? <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" /> : <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />}
      </button>

      {open && (
        <ul className="divide-y divide-border border-t border-border">
          {[...gaps, ...met].map((c) => {
            const pct = Math.floor(c.score * 100);
            const tone = c.score >= 1 ? 'text-success' : c.score < 0.5 ? 'text-destructive' : 'text-warning';
            return (
              <li key={c.key}>
                <Link to={c.to} className="flex items-center gap-4 px-5 py-2.5 transition-colors hover:bg-accent/40">
                  <span className={`w-12 shrink-0 text-sm font-semibold tabular-nums ${tone}`}>{pct}%</span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium text-foreground">{c.label}</span>
                    <span className="block text-xs text-muted-foreground">{c.detail}</span>
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground">Clause {c.clause} · {c.weight} pts</span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

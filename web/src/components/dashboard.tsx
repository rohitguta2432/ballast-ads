"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Anchor,
  ArrowRight,
  Check,
  Clock,
  Cpu,
  Fingerprint,
  Hourglass,
  Loader2,
  Play,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  X,
  Zap,
} from "lucide-react";

import type { ActionKind, Approval, AuditEntry, DashboardState, EntityRow, EntityStatus, Mode, OfflineState, Policy, RunReport, RunStep } from "@/lib/types";

import { Badge, Button, Card, Meter, RangeField, Segmented, Stat, Toggle, VerdictBadge, ago, compact, cx, money } from "./ui";

type State = DashboardState | OfflineState;

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { ...init, headers: { "content-type": "application/json" }, cache: "no-store" });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error ?? `Request failed (${res.status})`);
  return body as T;
}

function changeText(kind: ActionKind, cur: number | undefined, next: number | undefined, status: EntityStatus | undefined, currency: string) {
  if (kind === "set_budget" && next !== undefined) {
    const from = cur ?? 0;
    const pct = from > 0 ? ((next - from) / from) * 100 : 0;
    return {
      verb: next >= from ? "Raise budget" : "Cut budget",
      detail: `${money(from, currency)} → ${money(next, currency)}`,
      pct: `${pct >= 0 ? "+" : ""}${pct.toFixed(0)}%`,
    };
  }
  if (kind === "set_status") return { verb: status === "paused" ? "Pause ad set" : "Turn ad set on", detail: "", pct: "" };
  return { verb: kind.replace("_", " "), detail: "", pct: "" };
}

export function Dashboard() {
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [toast, setToast] = useState<{ text: string; tone: "ok" | "err" } | null>(null);

  const refresh = useCallback(async () => {
    try {
      setState(await api<State>("/api/state"));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    let alive = true;
    const load = () =>
      api<State>("/api/state")
        .then((next) => {
          if (!alive) return;
          setState(next);
          setError(null);
        })
        .catch((e) => alive && setError(e instanceof Error ? e.message : String(e)));
    void load();
    const t = setInterval(load, 5000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4200);
    return () => clearTimeout(t);
  }, [toast]);

  const say = (text: string, tone: "ok" | "err" = "ok") => setToast({ text, tone });

  const runAutopilot = async () => {
    setRunning(true);
    try {
      const r = await api<RunReport>("/api/run", { method: "POST" });
      const ran = r.steps.filter((s) => s.verdict === "allow" && s.executed).length;
      const held = r.steps.filter((s) => s.verdict === "needs_approval").length;
      const blocked = r.steps.filter((s) => s.verdict === "deny").length;
      say(r.steps.length ? `${ran} ran · ${held} need your OK · ${blocked} blocked` : "No changes needed right now");
    } catch (e) {
      say(e instanceof Error ? e.message : String(e), "err");
    } finally {
      setRunning(false);
      void refresh();
    }
  };

  const simulate = async (spike: boolean) => {
    setBusy(spike ? "spike" : "hour");
    try {
      await api("/api/simulate", { method: "POST", body: JSON.stringify({ hours: 1, spike }) });
      say(spike ? "Spend spike injected. Watch for the anomaly flag." : "Simulated one more hour of delivery");
    } catch (e) {
      say(e instanceof Error ? e.message : String(e), "err");
    } finally {
      setBusy(null);
      void refresh();
    }
  };

  const resolve = async (id: number, action: "approve" | "reject") => {
    setBusy(`${action}-${id}`);
    try {
      const r = await api<{ executed: boolean; detail?: string }>(`/api/approvals/${id}`, { method: "POST", body: JSON.stringify({ action }) });
      say(action === "approve" ? (r.detail ?? "Approved and sent to Meta") : "Rejected. Nothing changed.");
    } catch (e) {
      say(e instanceof Error ? e.message : String(e), "err");
    } finally {
      setBusy(null);
      void refresh();
    }
  };

  if (!state) {
    return (
      <Shell>
        <div className="flex min-h-[60vh] items-center justify-center text-muted">
          {error ? <p className="max-w-md text-center">{error}</p> : <Loader2 className="h-6 w-6 animate-spin" />}
        </div>
      </Shell>
    );
  }

  if (!state.engineOnline) return <Offline state={state} />;

  const s = state;
  const cur = s.account.currency;
  const roas = s.totals.spend_today > 0 ? s.totals.revenue_today / s.totals.spend_today : 0;
  const overCap = s.totals.daily_budget > s.policy.daily_spend_cap;

  return (
    <Shell>
      <TopBar state={s} />

      <section className="glass rise mt-6 overflow-hidden rounded-[28px] p-6 sm:p-8">
        <div className="flex flex-col gap-8 lg:flex-row lg:items-end lg:justify-between">
          <div className="max-w-2xl">
            <h1 className="text-[34px] font-semibold leading-[1.08] tracking-[-0.025em] text-ink sm:text-[42px]">
              Let AI run your Meta ads.
              <br />
              <span className="text-orange">Keep your hands on the budget.</span>
            </h1>
            <p className="mt-4 max-w-xl text-[16px] leading-relaxed text-ink-2">
              The AI suggests changes through Meta&apos;s Ads MCP. Your guardrails decide what runs now, what waits for your OK, and what is
              blocked. Every decision is logged and can&apos;t be edited later.
            </p>
            <div className="mt-5 flex flex-wrap items-center gap-2 text-[13px] font-medium">
              <Badge tone="blue">
                <Sparkles className="h-3.5 w-3.5" /> AI proposes
              </Badge>
              <ArrowRight className="h-3.5 w-3.5 text-muted" />
              <Badge tone="orange">
                <ShieldCheck className="h-3.5 w-3.5" /> Guardrails decide
              </Badge>
              <ArrowRight className="h-3.5 w-3.5 text-muted" />
              <Badge tone="teal">
                <Check className="h-3.5 w-3.5" /> Meta executes
              </Badge>
            </div>
          </div>
          <div className="flex flex-col items-stretch gap-3 lg:items-end">
            <Button tone="primary" onClick={runAutopilot} disabled={running} className={cx("px-7 py-3.5 text-[16px]", !running && "pulse")}>
              {running ? <Loader2 className="h-5 w-5 animate-spin" /> : <Play className="h-5 w-5 fill-white" />}
              {running ? `Reviewing ${s.entities.length} ad sets…` : "Run autopilot"}
            </Button>
            {s.account.mode === "sandbox" && (
              <div className="flex gap-2">
                <Button onClick={() => simulate(false)} disabled={!!busy || running}>
                  {busy === "hour" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Clock className="h-4 w-4" />} Simulate 1 hour
                </Button>
                <Button onClick={() => simulate(true)} disabled={!!busy || running} title="Make one ad set's spend jump to test anomaly detection">
                  {busy === "spike" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Zap className="h-4 w-4" />} Spend spike
                </Button>
              </div>
            )}
            <p className="text-right text-[12.5px] text-muted">Planner: {s.ai.label}</p>
          </div>
        </div>
      </section>

      <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat
          label="Daily budget"
          value={money(s.totals.daily_budget, cur)}
          accent={overCap ? "orange" : "ink"}
          hint={`of ${money(s.policy.daily_spend_cap, cur)} cap · paused ad sets included`}
        >
          <Meter value={s.totals.daily_budget} max={s.policy.daily_spend_cap} tone={overCap ? "red" : "orange"} />
        </Stat>
        <Stat label="Spent today" value={money(s.totals.spend_today, cur)} hint={`${Math.round(s.totals.conversions_today)} purchases · ${money(s.totals.revenue_today, cur)} revenue`} />
        <Stat
          label="ROAS today"
          value={`${roas.toFixed(2)}x`}
          accent={roas >= s.account.goals.target_roas ? "teal" : "orange"}
          hint={`target ${s.account.goals.target_roas}x · CPA target ${money(s.account.goals.target_cpa, cur)}`}
        />
        <Stat
          label="Needs your OK"
          value={String(s.approvals.length)}
          accent={s.approvals.length ? "amber" : "ink"}
          hint={s.approvals.length ? "Review on the right" : "Nothing waiting"}
        />
      </div>

      <div className="mt-5 grid grid-cols-1 gap-5 lg:grid-cols-[1.55fr_1fr]">
        <div className="flex min-w-0 flex-col gap-5">
          <Campaigns rows={s.entities} currency={cur} goals={s.account.goals} />
          <LastRun run={s.lastRun} currency={cur} running={running} />
        </div>
        <div className="flex min-w-0 flex-col gap-5">
          <Approvals items={s.approvals} currency={cur} busy={busy} onResolve={resolve} />
          <Guardrails key={JSON.stringify(s.policy)} policy={s.policy} currency={cur} onSaved={(p) => {
            say(`Guardrails saved · ${p.mode} mode`);
            void refresh();
          }} onError={(m) => say(m, "err")} />
          <Audit entries={s.audit} verify={s.verify} />
        </div>
      </div>

      <footer className="mt-10 flex flex-wrap items-center justify-between gap-3 pb-10 text-[12.5px] text-muted">
        <span>Ballast is open source (MIT). Guardrail engine in Rust · dashboard in Next.js · AI via AI SDK.</span>
        <span className="mono">
          engine peak {compact(s.stats.peak_signals_per_sec)} signals/s · {compact(s.stats.decisions_total)} decisions total
        </span>
      </footer>

      {toast && (
        <div
          role="status"
          className={cx(
            "glass rise fixed bottom-6 left-1/2 z-50 -translate-x-1/2 rounded-full px-5 py-3 text-[14px] font-medium",
            toast.tone === "err" ? "text-red" : "text-ink",
          )}
        >
          {toast.text}
        </div>
      )}
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return <main className="mx-auto w-full max-w-[1320px] px-4 pt-5 sm:px-6 lg:px-8">{children}</main>;
}

function TopBar({ state }: { state: DashboardState }) {
  return (
    <nav className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-2.5">
        <span className="grid h-9 w-9 place-items-center rounded-xl bg-ink text-white shadow-sm">
          <Anchor className="h-[18px] w-[18px]" />
        </span>
        <span className="text-[18px] font-semibold tracking-tight">Ballast</span>
        <span className="hidden text-[13px] text-muted sm:inline">guardrails for AI-run Meta ads</span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="glass inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-[13px] font-medium">
          <span className={cx("h-2 w-2 rounded-full", state.account.mode === "live" ? "bg-teal" : "bg-amber")} />
          {state.account.name}
          <span className="text-muted">· {state.account.mode === "live" ? "Live Meta account" : "Sandbox account"}</span>
        </span>
        <span className="glass inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[13px] font-medium" title="Planner model">
          <Sparkles className="h-3.5 w-3.5 text-blue" />
          {state.ai.provider === "none" ? "Rules planner" : state.ai.model}
        </span>
        <span className="glass inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[13px] font-medium" title="Rust guardrail engine">
          <Cpu className="h-3.5 w-3.5 text-teal" />
          Engine online
        </span>
      </div>
    </nav>
  );
}

function Flag({ row }: { row: EntityRow }) {
  return (
    <div className="flex flex-wrap gap-1">
      {row.anomalous && (
        <Badge tone="red" title="Spend is spiking far above its normal pattern">
          <Zap className="h-3 w-3" /> Spend spike
        </Badge>
      )}
      {row.in_learning && (
        <Badge tone="blue" title="Meta is still learning; edits now reset learning">
          Learning
        </Badge>
      )}
      {row.cooldown && (
        <Badge title="Edited recently; waiting avoids resetting learning">
          <Hourglass className="h-3 w-3" /> Cooling down
        </Badge>
      )}
    </div>
  );
}

function Campaigns({ rows, currency, goals }: { rows: EntityRow[]; currency: string; goals: DashboardState["account"]["goals"] }) {
  const grouped = useMemo(() => [...rows].sort((a, b) => a.campaign.localeCompare(b.campaign) || b.daily_budget - a.daily_budget), [rows]);
  return (
    <Card title="Ad sets" subtitle="Live numbers for today. Colours compare against your targets.">
      <div className="-mx-2 overflow-x-auto">
        <table className="w-full min-w-[640px] border-separate border-spacing-y-1 text-left text-[14px]">
          <thead>
            <tr className="text-[12px] uppercase tracking-[0.07em] text-muted">
              <th className="px-2 pb-1 font-medium">Ad set</th>
              <th className="px-2 pb-1 text-right font-medium">Budget/day</th>
              <th className="px-2 pb-1 text-right font-medium">Spent</th>
              <th className="px-2 pb-1 text-right font-medium">CPA</th>
              <th className="px-2 pb-1 text-right font-medium">ROAS</th>
              <th className="px-2 pb-1 font-medium">Status</th>
            </tr>
          </thead>
          <tbody>
            {grouped.map((r) => {
              const cpaTone = r.cpa === null ? "text-muted" : r.cpa <= goals.target_cpa ? "text-teal" : r.cpa > goals.target_cpa * 1.5 ? "text-red" : "text-amber";
              const roasTone = r.roas === null ? "text-muted" : r.roas >= goals.target_roas ? "text-teal" : r.roas < goals.target_roas * 0.6 ? "text-red" : "text-amber";
              return (
                <tr key={r.id} className={cx("rounded-xl bg-white/55 transition hover:bg-white/85", r.status === "paused" && "opacity-60")}>
                  <td className="rounded-l-xl px-2 py-2.5">
                    <div className="font-medium text-ink">{r.name}</div>
                    <div className="text-[12.5px] text-muted">{r.campaign}</div>
                  </td>
                  <td className="mono px-2 py-2.5 text-right">{money(r.daily_budget, currency)}</td>
                  <td className="mono px-2 py-2.5 text-right">{money(r.spend_today, currency)}</td>
                  <td className={cx("mono px-2 py-2.5 text-right font-semibold", cpaTone)}>{r.cpa === null ? "—" : money(r.cpa, currency)}</td>
                  <td className={cx("mono px-2 py-2.5 text-right font-semibold", roasTone)}>{r.roas === null ? "—" : `${r.roas.toFixed(2)}x`}</td>
                  <td className="rounded-r-xl px-2 py-2.5">
                    <div className="flex flex-col gap-1">
                      <span className="inline-flex items-center gap-1.5 text-[13px]">
                        <span className={cx("h-1.5 w-1.5 rounded-full", r.status === "active" ? "bg-teal" : "bg-muted")} />
                        {r.status === "active" ? "Active" : "Paused"}
                      </span>
                      <Flag row={r} />
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function StepRow({ step, currency }: { step: RunStep; currency: string }) {
  const c = changeText(step.kind, step.current_budget, step.new_budget, step.new_status, currency);
  return (
    <li className="rise rounded-2xl bg-white/60 p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <VerdictBadge verdict={step.verdict} executed={step.executed} />
          <span className="font-medium text-ink">{c.verb}</span>
          {c.detail && <span className="mono text-[13.5px] text-ink-2">{c.detail}</span>}
          {c.pct && <span className="mono text-[13px] text-muted">{c.pct}</span>}
        </div>
        <span className="text-[13px] text-muted">{step.entity_name}</span>
      </div>
      {step.rationale && <p className="mt-1.5 text-[13.5px] leading-relaxed text-ink-2">&ldquo;{step.rationale}&rdquo;</p>}
      {step.verdict !== "allow" && step.reasons.length > 0 && (
        <ul className="mt-1.5 space-y-0.5 text-[13px] text-muted">
          {step.reasons.map((r) => (
            <li key={r.code} className="flex gap-1.5">
              <ShieldAlert className={cx("mt-0.5 h-3.5 w-3.5 shrink-0", step.verdict === "deny" ? "text-red" : "text-amber")} />
              {r.message}
            </li>
          ))}
        </ul>
      )}
      {step.error && <p className="mt-1 text-[13px] text-red">{step.error}</p>}
    </li>
  );
}

function LastRun({ run, currency, running }: { run: RunReport | null; currency: string; running: boolean }) {
  return (
    <Card
      title="Last autopilot run"
      subtitle={
        run
          ? `${run.planner === "llm" ? `Planned by ${run.model}` : "Planned by the rules planner"} · ${((run.finished_at - run.started_at) / 1000).toFixed(1)}s · ${ago(Math.floor(run.finished_at / 1000))}`
          : "Press Run autopilot to see what the AI would change."
      }
    >
      {running && (
        <div className="mb-3 flex items-center gap-2 rounded-2xl bg-blue-soft/70 px-4 py-3 text-[14px] text-blue">
          <Loader2 className="h-4 w-4 animate-spin" /> The AI is reading today&apos;s numbers and proposing changes…
        </div>
      )}
      {run ? (
        <>
          <p className="text-[14.5px] leading-relaxed text-ink">{run.summary}</p>
          {run.fallback_reason && <p className="mt-1 text-[12.5px] text-amber">{run.fallback_reason}</p>}
          <ul className="mt-4 flex flex-col gap-2">
            {run.steps.map((step, i) => (
              <StepRow key={`${run.id}-${i}`} step={step} currency={currency} />
            ))}
          </ul>
        </>
      ) : (
        !running && (
          <div className="rounded-2xl border border-dashed border-ink/15 px-5 py-8 text-center text-[14px] text-muted">
            No runs yet. Nothing changes on Meta until a run passes your guardrails.
          </div>
        )
      )}
    </Card>
  );
}

function Approvals({ items, currency, busy, onResolve }: { items: Approval[]; currency: string; busy: string | null; onResolve: (id: number, a: "approve" | "reject") => void }) {
  return (
    <Card
      title={
        <span className="inline-flex items-center gap-2">
          Needs your OK {items.length > 0 && <Badge tone="amber">{items.length}</Badge>}
        </span>
      }
      subtitle="Changes beyond your auto limits wait here."
    >
      {items.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-ink/15 px-5 py-7 text-center text-[14px] text-muted">All clear. Nothing is waiting for you.</div>
      ) : (
        <ul className="flex flex-col gap-3">
          {items.map((a) => {
            const p = a.proposal;
            const c = changeText(p.kind, p.current_budget, p.new_budget, p.new_status, currency);
            return (
              <li key={a.id} className="rise rounded-2xl bg-white/70 p-4">
                <div className="text-[12.5px] text-muted">{p.entity_name ?? p.entity_id}</div>
                <div className="mt-0.5 flex flex-wrap items-baseline gap-2">
                  <span className="text-[16px] font-semibold text-ink">{c.verb}</span>
                  {c.detail && <span className="mono text-[14px] text-ink-2">{c.detail}</span>}
                  {c.pct && <Badge tone="amber">{c.pct}</Badge>}
                </div>
                {p.rationale && <p className="mt-1.5 text-[13.5px] text-ink-2">&ldquo;{p.rationale}&rdquo;</p>}
                <ul className="mt-2 space-y-0.5 text-[12.5px] text-muted">
                  {a.reasons.map((r) => (
                    <li key={r.code} className="flex gap-1.5">
                      <Hourglass className="mt-0.5 h-3 w-3 shrink-0 text-amber" /> {r.message}
                    </li>
                  ))}
                </ul>
                <div className="mt-3 flex gap-2">
                  <Button tone="primary" className="flex-1 bg-teal shadow-none" onClick={() => onResolve(a.id, "approve")} disabled={!!busy}>
                    {busy === `approve-${a.id}` ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} Approve
                  </Button>
                  <Button className="flex-1" onClick={() => onResolve(a.id, "reject")} disabled={!!busy}>
                    {busy === `reject-${a.id}` ? <Loader2 className="h-4 w-4 animate-spin" /> : <X className="h-4 w-4" />} Reject
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

const MODES: Array<{ value: Mode; label: string; hint: string }> = [
  { value: "observe", label: "Observe", hint: "Nothing runs on its own. You approve every change." },
  { value: "assist", label: "Assist", hint: "Pauses run on their own. Everything else waits for you." },
  { value: "autopilot", label: "Autopilot", hint: "Small changes inside your limits run. Bigger ones wait for you." },
];

function Guardrails({ policy, currency, onSaved, onError }: { policy: Policy; currency: string; onSaved: (p: Policy) => void; onError: (m: string) => void }) {
  // The parent re-mounts this card (via `key`) whenever the saved policy changes.
  const [draft, setDraft] = useState<Policy>(policy);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);

  const set = <K extends keyof Policy>(k: K, v: Policy[K]) => {
    setDraft((d) => {
      const next = { ...d, [k]: v };
      if (k === "max_budget_change_pct" && next.auto_approve_change_pct > (v as number)) next.auto_approve_change_pct = v as number;
      if (k === "auto_approve_change_pct" && (v as number) > next.max_budget_change_pct) next.max_budget_change_pct = v as number;
      return next;
    });
    setDirty(true);
  };

  const save = async () => {
    setSaving(true);
    try {
      const saved = await api<Policy>("/api/policy", { method: "PUT", body: JSON.stringify(draft) });
      setDirty(false);
      onSaved(saved);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const mode = MODES.find((m) => m.value === draft.mode)!;

  return (
    <Card
      title="Guardrails"
      subtitle="The rules every AI change must pass."
      action={
        dirty ? (
          <div className="flex gap-1.5">
            <Button tone="quiet" onClick={() => { setDraft(policy); setDirty(false); }}>
              Undo
            </Button>
            <Button tone="primary" onClick={save} disabled={saving}>
              {saving && <Loader2 className="h-4 w-4 animate-spin" />} Save
            </Button>
          </div>
        ) : (
          <Badge tone="teal">
            <ShieldCheck className="h-3.5 w-3.5" /> Active
          </Badge>
        )
      }
    >
      <Segmented value={draft.mode} options={MODES} onChange={(v) => set("mode", v)} />
      <p className="mt-2 text-[13px] text-muted">{mode.hint}</p>
      <div className="mt-3 divide-y divide-line">
        <RangeField
          label="Daily spend cap"
          hint="Total daily budget the account may reach."
          value={draft.daily_spend_cap}
          min={100}
          max={5000}
          step={50}
          format={(v) => money(v, currency)}
          onChange={(v) => set("daily_spend_cap", v)}
        />
        <RangeField
          label="Runs without asking up to"
          hint="Budget changes this size or smaller run on their own."
          value={draft.auto_approve_change_pct}
          min={0}
          max={100}
          format={(v) => `±${v}%`}
          onChange={(v) => set("auto_approve_change_pct", v)}
        />
        <RangeField
          label="Largest change allowed"
          hint="Anything bigger is blocked, even with approval."
          value={draft.max_budget_change_pct}
          min={5}
          max={100}
          format={(v) => `±${v}%`}
          onChange={(v) => set("max_budget_change_pct", v)}
        />
        <RangeField
          label="Per ad set cap"
          value={draft.max_entity_daily_budget}
          min={50}
          max={2000}
          step={10}
          format={(v) => `${money(v, currency)}/day`}
          onChange={(v) => set("max_entity_daily_budget", v)}
        />
        <RangeField
          label="Wait between edits"
          hint="Gives Meta time to re-learn after a change."
          value={draft.min_hours_between_edits}
          min={0}
          max={72}
          format={(v) => (v === 0 ? "No wait" : `${v} h`)}
          onChange={(v) => set("min_hours_between_edits", v)}
        />
        <div className="pt-1">
          <Toggle
            label="Protect learning phase"
            hint="Hold edits to ad sets Meta is still learning."
            checked={draft.learning_lock}
            onChange={(v) => set("learning_lock", v)}
          />
          <Toggle
            label="Let AI turn spend on"
            hint="Off means activations always wait for you."
            checked={draft.allow_activation}
            onChange={(v) => set("allow_activation", v)}
          />
        </div>
      </div>
    </Card>
  );
}

const KIND_LABEL: Record<string, string> = {
  decision: "Decision",
  executed: "Sent to Meta",
  execution_failed: "Meta error",
  policy_updated: "Guardrails",
  approval_approved: "Approved",
  approval_rejected: "Rejected",
};

function Audit({ entries, verify }: { entries: AuditEntry[]; verify: DashboardState["verify"] }) {
  return (
    <Card
      title="Audit trail"
      subtitle="Each entry includes a hash of the one before it, so any edit is detectable."
      action={
        verify.ok ? (
          <Badge tone="teal" title={`head ${verify.head_hash}`}>
            <Fingerprint className="h-3.5 w-3.5" /> Verified · {verify.entries}
          </Badge>
        ) : (
          <Badge tone="red">Chain broken at #{verify.first_bad_seq}</Badge>
        )
      }
    >
      <ol className="max-h-[360px] space-y-1.5 overflow-y-auto pr-1">
        {entries.length === 0 && <li className="text-[14px] text-muted">No entries yet.</li>}
        {entries.map((e) => (
          <li key={e.seq} className="rounded-xl bg-white/55 px-3 py-2">
            <div className="flex items-center justify-between gap-2 text-[12px] text-muted">
              <span className="font-medium text-ink-2">{KIND_LABEL[e.kind] ?? e.kind}</span>
              <span>
                {e.actor} · {ago(e.ts)}
              </span>
            </div>
            <div className="mt-0.5 text-[13.5px] text-ink">{e.summary}</div>
            <div className="mono mt-0.5 text-[11px] text-muted">
              #{e.seq} · {e.hash.slice(0, 16)}…
            </div>
          </li>
        ))}
      </ol>
    </Card>
  );
}

function Offline({ state }: { state: OfflineState }) {
  return (
    <Shell>
      <div className="mx-auto mt-[12vh] max-w-lg">
        <Card title="Start the guardrail engine" subtitle={`The dashboard can't reach the Rust engine at ${state.engineUrl}.`}>
          <pre className="mono overflow-x-auto rounded-xl bg-ink px-4 py-3 text-[13px] text-white">cd engine && cargo run --release</pre>
          <p className="mt-3 text-[13px] text-muted">This page retries every few seconds.</p>
        </Card>
      </div>
    </Shell>
  );
}

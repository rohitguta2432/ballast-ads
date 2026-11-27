"use client";

import type { ReactNode } from "react";

import type { Verdict } from "@/lib/types";

export function cx(...parts: Array<string | false | null | undefined>) {
  return parts.filter(Boolean).join(" ");
}

export function money(n: number, currency = "USD", digits = 0) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: digits, minimumFractionDigits: digits }).format(n);
}

export function compact(n: number) {
  return new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(n);
}

export function ago(tsSecs: number) {
  const d = Math.max(0, Math.floor(Date.now() / 1000) - tsSecs);
  if (d < 45) return "just now";
  if (d < 3600) return `${Math.round(d / 60)} min ago`;
  if (d < 86400) return `${Math.round(d / 3600)} h ago`;
  return `${Math.round(d / 86400)} d ago`;
}

export function Card({ children, className, title, action, subtitle }: { children: ReactNode; className?: string; title?: ReactNode; subtitle?: ReactNode; action?: ReactNode }) {
  return (
    <section className={cx("glass rounded-[22px] p-5", className)}>
      {(title || action) && (
        <header className="mb-4 flex items-start justify-between gap-3">
          <div>
            {title && <h2 className="text-[15px] font-semibold tracking-tight text-ink">{title}</h2>}
            {subtitle && <p className="mt-0.5 text-[13px] text-muted">{subtitle}</p>}
          </div>
          {action}
        </header>
      )}
      {children}
    </section>
  );
}

type ButtonTone = "primary" | "ghost" | "quiet" | "danger";

export function Button({
  children,
  onClick,
  tone = "ghost",
  disabled,
  className,
  title,
  type = "button",
}: {
  children: ReactNode;
  onClick?: () => void;
  tone?: ButtonTone;
  disabled?: boolean;
  className?: string;
  title?: string;
  type?: "button" | "submit";
}) {
  const tones: Record<ButtonTone, string> = {
    primary: "bg-orange text-white shadow-[0_8px_22px_-10px_rgb(239_95_28/0.8)] hover:brightness-105 active:brightness-95",
    ghost: "bg-white/80 text-ink border border-line hover:bg-white",
    quiet: "text-ink-2 hover:bg-white/70",
    danger: "bg-white/80 text-red border border-red/20 hover:bg-red-soft",
  };
  return (
    <button
      type={type}
      title={title}
      onClick={onClick}
      disabled={disabled}
      className={cx(
        "inline-flex items-center justify-center gap-2 rounded-full px-4 py-2 text-[14px] font-medium transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange disabled:cursor-not-allowed disabled:opacity-50",
        tones[tone],
        className,
      )}
    >
      {children}
    </button>
  );
}

type BadgeTone = "neutral" | "orange" | "blue" | "teal" | "amber" | "red";

export function Badge({ children, tone = "neutral", className, title }: { children: ReactNode; tone?: BadgeTone; className?: string; title?: string }) {
  const tones: Record<BadgeTone, string> = {
    neutral: "bg-ink/5 text-ink-2",
    orange: "bg-orange-soft text-orange",
    blue: "bg-blue-soft text-blue",
    teal: "bg-teal-soft text-teal",
    amber: "bg-amber-soft text-amber",
    red: "bg-red-soft text-red",
  };
  return (
    <span title={title} className={cx("inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[12px] font-medium", tones[tone], className)}>
      {children}
    </span>
  );
}

export const VERDICT_LABEL: Record<Verdict, string> = {
  allow: "Ran",
  needs_approval: "Needs your OK",
  deny: "Blocked",
};

export function VerdictBadge({ verdict, executed = true }: { verdict: Verdict; executed?: boolean }) {
  if (verdict === "allow") return <Badge tone={executed ? "teal" : "red"}>{executed ? "● Ran" : "● Failed"}</Badge>;
  if (verdict === "needs_approval") return <Badge tone="amber">● Needs your OK</Badge>;
  return <Badge tone="red">● Blocked</Badge>;
}

export function Stat({ label, value, hint, accent = "ink", children }: { label: string; value: string; hint?: ReactNode; accent?: "ink" | "orange" | "blue" | "teal" | "amber"; children?: ReactNode }) {
  const colors = { ink: "text-ink", orange: "text-orange", blue: "text-blue", teal: "text-teal", amber: "text-amber" };
  return (
    <div className="glass rounded-[22px] px-5 pb-4 pt-4">
      <div className="text-[12px] font-medium uppercase tracking-[0.08em] text-muted">{label}</div>
      <div className={cx("dot-num mt-1 text-[40px] leading-none", colors[accent])}>{value}</div>
      {hint && <div className="mt-2 text-[13px] text-muted">{hint}</div>}
      {children}
    </div>
  );
}

export function Meter({ value, max, tone = "orange" }: { value: number; max: number; tone?: "orange" | "red" | "teal" }) {
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : 0;
  const color = { orange: "bg-orange", red: "bg-red", teal: "bg-teal" }[tone];
  return (
    <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-ink/8">
      <div className={cx("h-full rounded-full transition-all duration-500", color)} style={{ width: `${pct}%` }} />
    </div>
  );
}

export function Segmented<T extends string>({ value, options, onChange }: { value: T; options: Array<{ value: T; label: string }>; onChange: (v: T) => void }) {
  return (
    <div role="radiogroup" className="inline-flex w-full rounded-full border border-line bg-white/70 p-1">
      {options.map((o) => (
        <button
          key={o.value}
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={cx(
            "flex-1 rounded-full px-3 py-1.5 text-[13px] font-medium transition",
            value === o.value ? "bg-ink text-white shadow-sm" : "text-ink-2 hover:bg-white",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Toggle({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string }) {
  return (
    <label className="flex cursor-pointer items-start justify-between gap-4 py-2">
      <span>
        <span className="block text-[14px] font-medium text-ink">{label}</span>
        {hint && <span className="block text-[12.5px] text-muted">{hint}</span>}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={() => onChange(!checked)}
        className={cx("relative mt-0.5 h-6 w-10 shrink-0 rounded-full transition", checked ? "bg-teal" : "bg-ink/15")}
      >
        <span className={cx("absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all", checked ? "left-[18px]" : "left-0.5")} />
      </button>
    </label>
  );
}

export function RangeField({
  label,
  hint,
  value,
  min,
  max,
  step = 1,
  format,
  onChange,
}: {
  label: string;
  hint?: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  format: (v: number) => string;
  onChange: (v: number) => void;
}) {
  return (
    <div className="py-2">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-[14px] font-medium text-ink">{label}</span>
        <span className="mono text-[14px] font-semibold text-ink">{format(value)}</span>
      </div>
      {hint && <div className="text-[12.5px] text-muted">{hint}</div>}
      <input
        type="range"
        aria-label={label}
        className="mt-2 w-full"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </div>
  );
}

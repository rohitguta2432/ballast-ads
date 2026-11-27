"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Anchor, Cpu, Loader2, Sparkles } from "lucide-react";

import type { DashboardState, OfflineState } from "@/lib/types";

import { Card, cx } from "./ui";

export type State = DashboardState | OfflineState;

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { ...init, headers: { "content-type": "application/json" }, cache: "no-store" });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error ?? `Request failed (${res.status})`);
  return body as T;
}

/** Poll /api/state. `refresh` re-fetches right away (after an action). */
export function useBallastState(intervalMs = 5000) {
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState<string | null>(null);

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
    const t = setInterval(load, intervalMs);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [intervalMs]);

  return { state, error, refresh };
}

export function Shell({ children }: { children: ReactNode }) {
  return <main className="mx-auto w-full max-w-[1320px] px-4 pt-5 sm:px-6 lg:px-8">{children}</main>;
}

const NAV = [
  { href: "/", label: "Autopilot" },
  { href: "/launch", label: "Launch ads" },
  { href: "/account", label: "Account" },
] as const;

export function TopBar({ state, active }: { state: DashboardState | null; active: (typeof NAV)[number]["href"] }) {
  return (
    <nav className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-5">
        <Link href="/" className="flex items-center gap-2.5">
          <span className="grid h-9 w-9 place-items-center rounded-xl bg-ink text-white shadow-sm">
            <Anchor className="h-[18px] w-[18px]" />
          </span>
          <span className="text-[18px] font-semibold tracking-tight">Ballast</span>
        </Link>
        <div className="glass flex items-center gap-1 rounded-full p-1">
          {NAV.map((n) => (
            <Link
              key={n.href}
              href={n.href}
              aria-current={active === n.href ? "page" : undefined}
              className={cx(
                "rounded-full px-3.5 py-1.5 text-[13.5px] font-medium transition",
                active === n.href ? "bg-ink text-white shadow-sm" : "text-ink-2 hover:bg-white",
              )}
            >
              {n.label}
            </Link>
          ))}
        </div>
      </div>
      {state && (
        <div className="flex flex-wrap items-center gap-2">
          <Link href="/account" className="glass inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-[13px] font-medium" title="Change account">
            <span className={cx("h-2 w-2 rounded-full", state.account.mode === "live" ? "bg-teal" : "bg-amber")} />
            {state.account.name}
            <span className="text-muted">· {state.account.mode === "live" ? "Live Meta account" : "Sandbox"}</span>
          </Link>
          <span className="glass inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[13px] font-medium" title="Planner model">
            <Sparkles className="h-3.5 w-3.5 text-blue" />
            {state.ai.provider === "none" ? "Rules planner" : state.ai.model}
          </span>
          <span className="glass inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[13px] font-medium" title="Rust guardrail engine">
            <Cpu className="h-3.5 w-3.5 text-teal" />
            Engine online
          </span>
        </div>
      )}
    </nav>
  );
}

export function Loading({ error }: { error: string | null }) {
  return (
    <div className="flex min-h-[60vh] items-center justify-center text-muted">
      {error ? <p className="max-w-md text-center">{error}</p> : <Loader2 className="h-6 w-6 animate-spin" />}
    </div>
  );
}

export function Offline({ state }: { state: OfflineState }) {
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

export function Toast({ toast }: { toast: { text: string; tone: "ok" | "err" } | null }) {
  if (!toast) return null;
  return (
    <div
      role="status"
      className={cx(
        "glass rise fixed bottom-6 left-1/2 z-50 max-w-[90vw] -translate-x-1/2 rounded-full px-5 py-3 text-[14px] font-medium",
        toast.tone === "err" ? "text-red" : "text-ink",
      )}
    >
      {toast.text}
    </div>
  );
}

/** Toast state that clears itself. */
export function useToast() {
  const [toast, setToast] = useState<{ text: string; tone: "ok" | "err" } | null>(null);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4200);
    return () => clearTimeout(t);
  }, [toast]);
  return { toast, say: (text: string, tone: "ok" | "err" = "ok") => setToast({ text, tone }) };
}

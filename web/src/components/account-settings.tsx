"use client";

import { useState, type ReactNode } from "react";
import { ArrowUpRight, Check, KeyRound, Loader2, LockKeyhole, PlugZap, Unplug } from "lucide-react";

import type { ConnectionInfo, DashboardState, MetaAdAccount } from "@/lib/types";

import { Loading, Offline, Shell, Toast, TopBar, api, useBallastState, useToast } from "./chrome";
import { Badge, Button, Card, cx } from "./ui";

const META_DOCS = "https://developers.facebook.com/documentation/ads-commerce/ads-ai-connectors/ads-mcp-server/ads-mcp-server-get-started";
const PERMISSIONS = ["ads_mcp_management", "ads_management", "ads_read", "pages_show_list", "business_management"];

const input =
  "w-full rounded-xl border border-line bg-white/80 px-3 py-2 text-[14px] text-ink outline-none transition placeholder:text-muted/70 focus:border-orange/60 focus:bg-white focus:ring-2 focus:ring-orange/15";

function Step({ n, title, done, children }: { n: number; title: string; done?: boolean; children: ReactNode }) {
  return (
    <li className="flex gap-4">
      <span
        className={cx(
          "grid h-8 w-8 shrink-0 place-items-center rounded-full text-[13px] font-semibold",
          done ? "bg-teal text-white" : "bg-ink/6 text-ink-2",
        )}
      >
        {done ? <Check className="h-4 w-4" /> : n}
      </span>
      <div className="min-w-0 flex-1 pb-6">
        <h3 className="text-[15px] font-semibold text-ink">{title}</h3>
        <div className="mt-1 text-[13.5px] leading-relaxed text-ink-2">{children}</div>
      </div>
    </li>
  );
}

function ExtLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-0.5 font-medium text-blue underline-offset-2 hover:underline">
      {children}
      <ArrowUpRight className="h-3.5 w-3.5" />
    </a>
  );
}

export function AccountSettings() {
  const { state, error, refresh } = useBallastState(10000);
  if (!state) return <Shell><Loading error={error} /></Shell>;
  if (!state.engineOnline) return <Offline state={state} />;
  return <Settings state={state} refresh={refresh} />;
}

function Settings({ state, refresh }: { state: DashboardState; refresh: () => Promise<void> }) {
  const c = state.connection;
  const { toast, say } = useToast();
  const [token, setToken] = useState("");
  const [checking, setChecking] = useState(false);
  const [probe, setProbe] = useState<{ tools: number; accounts: MetaAdAccount[] } | null>(null);
  const [accountId, setAccountId] = useState("");
  const [cpa, setCpa] = useState(c.goals.target_cpa);
  const [roas, setRoas] = useState(c.goals.target_roas);
  const [saving, setSaving] = useState(false);

  const check = async () => {
    setChecking(true);
    setProbe(null);
    try {
      const r = await api<{ tools: number; accounts: MetaAdAccount[] }>("/api/connection/test", { method: "POST", body: JSON.stringify({ token }) });
      setProbe(r);
      setAccountId(r.accounts[0]?.id ?? "");
      if (r.accounts.length === 0) say("The token works, but it can't see any ad accounts.", "err");
    } catch (e) {
      say(e instanceof Error ? e.message : String(e), "err");
    } finally {
      setChecking(false);
    }
  };

  const save = async () => {
    const acct = probe?.accounts.find((a) => a.id === accountId);
    if (!acct) return;
    setSaving(true);
    try {
      const r = await api<ConnectionInfo>("/api/connection", {
        method: "POST",
        body: JSON.stringify({
          token,
          ad_account_id: acct.id,
          account_name: acct.name,
          currency: acct.currency,
          goals: { target_cpa: Number(cpa), target_roas: Number(roas) },
        }),
      });
      setToken("");
      setProbe(null);
      say(`Connected to ${r.account_name}. Ballast now runs on your live account.`);
    } catch (e) {
      say(e instanceof Error ? e.message : String(e), "err");
    } finally {
      setSaving(false);
      void refresh();
    }
  };

  const disconnect = async () => {
    setSaving(true);
    try {
      await api<ConnectionInfo>("/api/connection", { method: "DELETE", body: "{}" });
      say("Disconnected. The token was deleted from this machine; back on the sandbox.");
    } catch (e) {
      say(e instanceof Error ? e.message : String(e), "err");
    } finally {
      setSaving(false);
      void refresh();
    }
  };

  return (
    <Shell>
      <TopBar state={state} active="/account" />

      <header className="rise mt-7 max-w-3xl">
        <h1 className="text-[34px] font-semibold leading-[1.08] tracking-[-0.025em] text-ink sm:text-[40px]">Connect your Meta ad account.</h1>
        <p className="mt-3 text-[16px] leading-relaxed text-ink-2">
          Ballast is open source and runs on your machine. It talks to Meta through Meta&apos;s own Ads MCP server with a token you create, and
          every change it makes passes your guardrails first.
        </p>
      </header>

      <div className="mt-6 grid grid-cols-1 gap-5 pb-12 lg:grid-cols-[1.5fr_1fr]">
        <Card title="Connect in four steps" subtitle="About five minutes. You need admin access to the ad account.">
          <ol className="mt-2">
            <Step n={1} title="Create a Meta app">
              Go to <ExtLink href="https://developers.facebook.com/apps">developers.facebook.com/apps</ExtLink>, create a Business app, and under
              Use cases add <b>Create and manage ads with ads MCP server</b>. Agencies managing other businesses&apos; accounts also need Advanced
              Access through app review.
            </Step>
            <Step n={2} title="Generate an access token">
              In the <ExtLink href="https://developers.facebook.com/tools/explorer">Graph API Explorer</ExtLink>, pick your app and request these
              permissions:
              <span className="mt-2 flex flex-wrap gap-1.5">
                {PERMISSIONS.map((p) => (
                  <code key={p} className="mono rounded-md bg-ink/5 px-1.5 py-0.5 text-[12px] text-ink">
                    {p}
                  </code>
                ))}
              </span>
              <span className="mt-2 block text-[12.5px] text-muted">
                For a long-lived token, use a system user (Employee role) in Business Settings. Meta&apos;s guide:{" "}
                <ExtLink href={META_DOCS}>Ads MCP server · get started</ExtLink>
              </span>
            </Step>
            <Step n={3} title="Paste it and pick your ad account" done={Boolean(probe?.accounts.length)}>
              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  className={cx(input, "mono")}
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  placeholder="EAAG…"
                  aria-label="Meta access token"
                />
                <Button onClick={check} disabled={token.trim().length < 20 || checking} className="shrink-0">
                  {checking ? <Loader2 className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4" />} Check token
                </Button>
              </div>
              {probe && (
                <div className="mt-3 rounded-2xl bg-white/70 p-3">
                  <div className="text-[12.5px] text-muted">Meta&apos;s Ads MCP server answered with {probe.tools} tools. Ad accounts this token can manage:</div>
                  <div className="mt-2 flex flex-col gap-1.5">
                    {probe.accounts.map((a) => (
                      <label key={a.id} className={cx("flex cursor-pointer items-center gap-3 rounded-xl border px-3 py-2", accountId === a.id ? "border-orange/50 bg-orange-soft/50" : "border-line bg-white/60")}>
                        <input type="radio" name="account" checked={accountId === a.id} onChange={() => setAccountId(a.id)} className="accent-[var(--color-orange)]" />
                        <span className="flex-1 font-medium text-ink">{a.name}</span>
                        <span className="mono text-[12px] text-muted">
                          {a.id} · {a.currency}
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              )}
            </Step>
            <Step n={4} title="Set your targets and save">
              The AI judges ad sets against these.
              <div className="mt-2 grid grid-cols-2 gap-3 sm:max-w-sm">
                <label className="text-[12.5px] text-muted">
                  Target cost per purchase
                  <input className={cx(input, "mt-1")} type="number" min={0.01} step="0.01" value={cpa} onChange={(e) => setCpa(Number(e.target.value))} />
                </label>
                <label className="text-[12.5px] text-muted">
                  Target ROAS (x)
                  <input className={cx(input, "mt-1")} type="number" min={0.1} step="0.1" value={roas} onChange={(e) => setRoas(Number(e.target.value))} />
                </label>
              </div>
              <Button tone="primary" onClick={save} disabled={!accountId || saving || c.source === "env"} className="mt-4 px-6 py-3">
                {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <PlugZap className="h-4 w-4" />} Save and switch to live
              </Button>
              {c.source === "env" && <p className="mt-2 text-[12.5px] text-amber">This install is configured with environment variables; change them there.</p>}
            </Step>
          </ol>
        </Card>

        <div className="flex flex-col gap-5">
          <Card
            title="Current account"
            action={c.mode === "live" ? <Badge tone="teal">Live</Badge> : <Badge tone="amber">Sandbox</Badge>}
          >
            <dl className="space-y-2 text-[14px]">
              <div className="flex justify-between gap-3">
                <dt className="text-muted">Account</dt>
                <dd className="text-right font-medium text-ink">{c.account_name}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted">ID</dt>
                <dd className="mono text-right text-[13px] text-ink">{c.account_id}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted">Currency</dt>
                <dd className="text-right text-ink">{c.currency}</dd>
              </div>
              {c.token_hint && (
                <div className="flex justify-between gap-3">
                  <dt className="text-muted">Token</dt>
                  <dd className="mono text-right text-[13px] text-ink">{c.token_hint}</dd>
                </div>
              )}
              <div className="flex justify-between gap-3">
                <dt className="text-muted">Targets</dt>
                <dd className="text-right text-ink">
                  CPA {c.goals.target_cpa} · ROAS {c.goals.target_roas}x
                </dd>
              </div>
            </dl>
            {c.mode === "sandbox" ? (
              <p className="mt-4 rounded-xl bg-amber-soft/70 px-3 py-2 text-[13px] text-amber">
                You&apos;re on the built-in sandbox: a simulated coffee brand. Everything works, nothing reaches Meta.
              </p>
            ) : c.source === "saved" ? (
              <Button tone="danger" onClick={disconnect} disabled={saving} className="mt-4 w-full">
                <Unplug className="h-4 w-4" /> Disconnect and delete token
              </Button>
            ) : (
              <p className="mt-4 text-[13px] text-muted">Connected through environment variables (META_ACCESS_TOKEN, META_AD_ACCOUNT_ID).</p>
            )}
          </Card>

          <Card title="Where your token goes">
            <ul className="space-y-2.5 text-[13.5px] leading-relaxed text-ink-2">
              <li className="flex gap-2.5">
                <LockKeyhole className="mt-0.5 h-4 w-4 shrink-0 text-teal" />
                <span>
                  Stored only on this machine, in <code className="mono text-[12.5px]">.ballast/connection.json</code> with owner-only file
                  permissions.
                </span>
              </li>
              <li className="flex gap-2.5">
                <LockKeyhole className="mt-0.5 h-4 w-4 shrink-0 text-teal" />
                <span>
                  Sent only to Meta&apos;s Ads MCP server (<code className="mono text-[12.5px]">mcp.facebook.com/ads</code>). Never to the AI model.
                </span>
              </li>
              <li className="flex gap-2.5">
                <LockKeyhole className="mt-0.5 h-4 w-4 shrink-0 text-teal" />
                <span>
                  The dashboard only answers on localhost unless you set <code className="mono text-[12.5px]">BALLAST_ALLOWED_HOSTS</code>. Don&apos;t
                  expose it to the internet without your own login in front.
                </span>
              </li>
            </ul>
          </Card>
        </div>
      </div>
      <Toast toast={toast} />
    </Shell>
  );
}

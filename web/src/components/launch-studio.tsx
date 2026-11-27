"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Check, CircleAlert, Globe, Hourglass, Loader2, Megaphone, Play, ShieldCheck, Sparkles, X } from "lucide-react";

import type { AdDraft, CallToAction, DashboardState, Launch, LaunchBrief, MetaPage, Objective } from "@/lib/types";

import { Loading, Offline, Shell, Toast, TopBar, api, useBallastState, useToast } from "./chrome";
import { Badge, Button, Card, Segmented, ago, cx, money } from "./ui";

const OBJECTIVES: Array<{ value: Objective; label: string; hint: string }> = [
  { value: "OUTCOME_TRAFFIC", label: "Traffic", hint: "Send people to your website. Optimises for link clicks." },
  { value: "OUTCOME_SALES", label: "Sales", hint: "Optimise for purchases tracked by your Meta Pixel." },
  { value: "OUTCOME_AWARENESS", label: "Awareness", hint: "Reach as many people as possible for the budget." },
];

const CTA_LABEL: Record<CallToAction, string> = {
  SHOP_NOW: "Shop now",
  LEARN_MORE: "Learn more",
  SIGN_UP: "Sign up",
  ORDER_NOW: "Order now",
  GET_OFFER: "Get offer",
  BOOK_NOW: "Book now",
};

const STATUS: Record<Launch["status"], { label: string; tone: "teal" | "amber" | "red" | "blue" | "neutral" }> = {
  needs_approval: { label: "Waiting for your OK to create", tone: "amber" },
  blocked: { label: "Blocked by guardrails", tone: "red" },
  created: { label: "Created · paused", tone: "blue" },
  failed: { label: "Meta returned an error", tone: "red" },
  activation_pending: { label: "Waiting for your OK to go live", tone: "amber" },
  activation_blocked: { label: "Go-live blocked by guardrails", tone: "red" },
  active: { label: "Live", tone: "teal" },
};

function Field({ label, hint, children, error }: { label: string; hint?: string; children: ReactNode; error?: string }) {
  return (
    <label className="block py-2">
      <span className="block text-[13.5px] font-medium text-ink">{label}</span>
      {hint && <span className="block text-[12.5px] text-muted">{hint}</span>}
      <div className="mt-1.5">{children}</div>
      {error && <span className="mt-1 block text-[12.5px] text-red">{error}</span>}
    </label>
  );
}

const input =
  "w-full rounded-xl border border-line bg-white/80 px-3 py-2 text-[14px] text-ink outline-none transition placeholder:text-muted/70 focus:border-orange/60 focus:bg-white focus:ring-2 focus:ring-orange/15";

function Counter({ value, max }: { value: string; max: number }) {
  return <span className={cx("mono text-[11.5px]", value.length > max ? "text-red" : "text-muted")}>{value.length}/{max}</span>;
}

/** Feed-style preview, close to how the ad renders on Facebook. */
function AdPreview({ brief, draft }: { brief: Partial<LaunchBrief>; draft: AdDraft | null }) {
  let domain = "";
  try {
    domain = brief.url ? new URL(brief.url).host.replace(/^www\./, "").toUpperCase() : "";
  } catch {
    domain = "";
  }
  const pageName = brief.page_name || "Your Page";
  return (
    <div className="overflow-hidden rounded-2xl border border-line bg-white shadow-[0_12px_30px_-18px_rgba(23,20,15,.35)]">
      <div className="flex items-center gap-2.5 px-3.5 pt-3">
        <span className="grid h-9 w-9 place-items-center rounded-full bg-orange-soft text-[14px] font-semibold text-orange">{pageName.slice(0, 1)}</span>
        <div className="leading-tight">
          <div className="text-[13.5px] font-semibold text-ink">{pageName}</div>
          <div className="text-[11.5px] text-muted">Sponsored · <Globe className="inline h-3 w-3" /></div>
        </div>
      </div>
      <p className="whitespace-pre-line px-3.5 py-2.5 text-[13.5px] leading-snug text-ink">
        {draft?.primary_text || <span className="text-muted">Your primary text appears here.</span>}
      </p>
      <div className="relative aspect-[1.91/1] w-full overflow-hidden bg-gradient-to-br from-orange-soft via-white to-blue-soft">
        {brief.image_url ? (
          // eslint-disable-next-line @next/next/no-img-element -- remote preview of the advertiser's own URL
          <img src={brief.image_url} alt="" className="h-full w-full object-cover" />
        ) : (
          <div className="flex h-full items-center justify-center px-6 text-center text-[22px] font-semibold tracking-tight text-ink/70">
            {brief.product || "Your product"}
          </div>
        )}
      </div>
      <div className="flex items-center justify-between gap-3 bg-[#f0f2f5] px-3.5 py-2.5">
        <div className="min-w-0">
          <div className="truncate text-[11.5px] text-muted">{domain || "YOURSITE.COM"}</div>
          <div className="truncate text-[14px] font-semibold text-ink">{draft?.headline || "Headline"}</div>
          {draft?.description && <div className="truncate text-[12.5px] text-muted">{draft.description}</div>}
        </div>
        <span className="shrink-0 rounded-md bg-[#e4e6eb] px-3 py-1.5 text-[13px] font-semibold text-ink">
          {draft ? CTA_LABEL[draft.call_to_action] : "Learn more"}
        </span>
      </div>
    </div>
  );
}

export function LaunchStudio() {
  const { state, error, refresh } = useBallastState(6000);
  if (!state) return <Shell><Loading error={error} /></Shell>;
  if (!state.engineOnline) return <Offline state={state} />;
  return <Studio state={state} refresh={refresh} />;
}

function Studio({ state, refresh }: { state: DashboardState; refresh: () => Promise<void> }) {
  const cur = state.account.currency;
  const { toast, say } = useToast();
  const [pages, setPages] = useState<MetaPage[]>([]);
  const [brief, setBrief] = useState({
    product: "",
    url: "",
    about: "",
    objective: "OUTCOME_TRAFFIC" as Objective,
    daily_budget: 25,
    countries: "US",
    age_min: 18,
    age_max: 65,
    image_url: "",
    page_id: "",
    pixel_id: "",
  });
  const [drafts, setDrafts] = useState<AdDraft[]>([]);
  const [pick, setPick] = useState(0);
  const [draftNote, setDraftNote] = useState<string | null>(null);
  const [drafting, setDrafting] = useState(false);
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    api<{ pages: MetaPage[] }>("/api/pages")
      .then((r) => {
        setPages(r.pages);
        if (r.pages[0]) setBrief((b) => (b.page_id ? b : { ...b, page_id: r.pages[0].id }));
      })
      .catch((e) => say(`Couldn't load your Facebook Pages: ${e instanceof Error ? e.message : e}`, "err"));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once per account
  }, [state.account.id]);

  const page = pages.find((p) => p.id === brief.page_id);
  const fullBrief: LaunchBrief = {
    product: brief.product.trim(),
    url: brief.url.trim(),
    about: brief.about.trim(),
    objective: brief.objective,
    daily_budget: Number(brief.daily_budget),
    countries: brief.countries
      .split(/[\s,]+/)
      .map((c) => c.trim().toUpperCase())
      .filter(Boolean),
    age_min: Number(brief.age_min),
    age_max: Number(brief.age_max),
    image_url: brief.image_url.trim(),
    page_id: brief.page_id,
    page_name: page?.name ?? "",
    ...(brief.objective === "OUTCOME_SALES" ? { pixel_id: brief.pixel_id.trim() } : {}),
  };

  const problems = (() => {
    const p: Partial<Record<string, string>> = {};
    if (!fullBrief.product) p.product = "Name what you're advertising";
    if (!/^https?:\/\/\S+\.\S+/.test(fullBrief.url)) p.url = "Full link, starting with https://";
    if (!(fullBrief.daily_budget >= 1)) p.daily_budget = "At least 1";
    if (fullBrief.countries.length === 0 || fullBrief.countries.some((c) => !/^[A-Z]{2}$/.test(c))) p.countries = "2-letter codes, e.g. US, IN, GB";
    if (fullBrief.age_min < 18 || fullBrief.age_max > 65 || fullBrief.age_min > fullBrief.age_max) p.age = "Between 18 and 65";
    if (fullBrief.image_url && !/^https:\/\//.test(fullBrief.image_url)) p.image_url = "Use a public https image link";
    if (!fullBrief.page_id) p.page_id = "Pick a Page";
    if (brief.objective === "OUTCOME_SALES" && !brief.pixel_id.trim()) p.pixel_id = "Sales needs your Pixel ID";
    return p;
  })();
  const briefOk = Object.keys(problems).length === 0;

  const draft = drafts[pick] ?? null;
  const set = <K extends keyof typeof brief>(k: K, v: (typeof brief)[K]) => setBrief((b) => ({ ...b, [k]: v }));
  const setDraft = <K extends keyof AdDraft>(k: K, v: AdDraft[K]) => setDrafts((ds) => ds.map((d, i) => (i === pick ? { ...d, [k]: v } : d)));

  const draftWithAi = async () => {
    setDrafting(true);
    try {
      const r = await api<{ drafts: AdDraft[]; model: string | null; note?: string }>("/api/launch/draft", {
        method: "POST",
        body: JSON.stringify({ brief: fullBrief }),
      });
      setDrafts(r.drafts);
      setPick(0);
      setDraftNote(r.note ?? (r.model ? `Written by ${r.model}. Edit anything before you create.` : null));
    } catch (e) {
      say(e instanceof Error ? e.message : String(e), "err");
    } finally {
      setDrafting(false);
    }
  };

  const create = async () => {
    if (!draft) return;
    setCreating(true);
    try {
      const l = await api<Launch>("/api/launch", { method: "POST", body: JSON.stringify({ brief: fullBrief, draft }) });
      say(
        l.status === "created"
          ? "Campaign created on Meta, paused. Turn it on when you're ready."
          : l.status === "needs_approval"
            ? "Waiting for your OK: see Your launches below."
            : l.status === "blocked"
              ? "Blocked by your guardrails. See why below."
              : "Meta returned an error. See below.",
        l.status === "created" || l.status === "needs_approval" ? "ok" : "err",
      );
    } catch (e) {
      say(e instanceof Error ? e.message : String(e), "err");
    } finally {
      setCreating(false);
      void refresh();
    }
  };

  const activate = async (l: Launch) => {
    setBusy(`on-${l.id}`);
    try {
      const r = await api<Launch>(`/api/launch/${l.id}/activate`, { method: "POST", body: "{}" });
      say(r.status === "active" ? "Live. Spend has started." : r.status === "activation_pending" ? "Going live needs your OK: approve it below." : "Blocked by your guardrails.");
    } catch (e) {
      say(e instanceof Error ? e.message : String(e), "err");
    } finally {
      setBusy(null);
      void refresh();
    }
  };

  const resolve = async (l: Launch, action: "approve" | "reject") => {
    if (!l.approval_id) return;
    setBusy(`${action}-${l.id}`);
    try {
      const r = await api<{ detail?: string }>(`/api/approvals/${l.approval_id}`, { method: "POST", body: JSON.stringify({ action }) });
      say(action === "approve" ? (r.detail ?? "Done") : "Rejected. Nothing changed on Meta.");
    } catch (e) {
      say(e instanceof Error ? e.message : String(e), "err");
    } finally {
      setBusy(null);
      void refresh();
    }
  };

  const capLeft = state.policy.daily_spend_cap - state.totals.daily_budget;

  return (
    <Shell>
      <TopBar state={state} active="/launch" />

      <header className="rise mt-7 max-w-3xl">
        <h1 className="text-[34px] font-semibold leading-[1.08] tracking-[-0.025em] text-ink sm:text-[40px]">
          Launch a Meta ad in three steps.
        </h1>
        <p className="mt-3 text-[16px] leading-relaxed text-ink-2">
          Describe what you sell, let AI write the ad, then create it through Meta&apos;s Ads MCP. Everything is created <b>paused</b>; nothing
          spends until you turn it on, and turning on always passes your guardrails.
        </p>
        {state.account.mode === "sandbox" && (
          <p className="mt-3 inline-flex items-center gap-2 rounded-full bg-amber-soft px-3 py-1.5 text-[13px] text-amber">
            <CircleAlert className="h-4 w-4" /> Sandbox account: nothing reaches Meta. Connect your ad account on the Account tab to go live.
          </p>
        )}
      </header>

      <div className="mt-6 grid grid-cols-1 gap-5 lg:grid-cols-[1.05fr_1fr]">
        <Card title="1 · Your brief" subtitle="What you're advertising, to whom, and for how much.">
          <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-2">
            <Field label="Product or offer" error={brief.product ? problems.product : undefined}>
              <input className={input} value={brief.product} onChange={(e) => set("product", e.target.value)} placeholder="Cold Brew Concentrate" maxLength={80} />
            </Field>
            <Field label="Link people land on" error={brief.url ? problems.url : undefined}>
              <input className={input} value={brief.url} onChange={(e) => set("url", e.target.value)} placeholder="https://yourstore.com/product" inputMode="url" />
            </Field>
          </div>
          <Field label="What is it, and why do people buy it?" hint="Facts only. The AI won't invent prices or claims you don't give it.">
            <textarea
              className={cx(input, "min-h-[84px] resize-y")}
              value={brief.about}
              onChange={(e) => set("about", e.target.value)}
              maxLength={500}
              placeholder="Small-batch cold brew concentrate. Mix with water or milk for cafe-style iced coffee at home in 10 seconds."
            />
          </Field>
          <Field label="Goal">
            <Segmented value={brief.objective} options={OBJECTIVES} onChange={(v) => set("objective", v)} />
            <span className="mt-1.5 block text-[12.5px] text-muted">{OBJECTIVES.find((o) => o.value === brief.objective)!.hint}</span>
          </Field>
          {brief.objective === "OUTCOME_SALES" && (
            <Field label="Meta Pixel ID" hint="Events Manager → Data sources → your Pixel." error={problems.pixel_id}>
              <input className={input} value={brief.pixel_id} onChange={(e) => set("pixel_id", e.target.value)} placeholder="123456789012345" inputMode="numeric" />
            </Field>
          )}
          <div className="grid grid-cols-2 gap-x-4 sm:grid-cols-4">
            <Field label={`Daily budget (${cur})`} error={problems.daily_budget}>
              <input className={input} type="number" min={1} value={brief.daily_budget} onChange={(e) => set("daily_budget", Number(e.target.value))} />
            </Field>
            <Field label="Countries" error={brief.countries ? problems.countries : undefined}>
              <input className={input} value={brief.countries} onChange={(e) => set("countries", e.target.value)} placeholder="US, CA" />
            </Field>
            <Field label="Age from" error={problems.age}>
              <input className={input} type="number" min={18} max={65} value={brief.age_min} onChange={(e) => set("age_min", Number(e.target.value))} />
            </Field>
            <Field label="Age to">
              <input className={input} type="number" min={18} max={65} value={brief.age_max} onChange={(e) => set("age_max", Number(e.target.value))} />
            </Field>
          </div>
          <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-2">
            <Field label="Facebook Page the ad runs as" error={problems.page_id && pages.length ? problems.page_id : undefined}>
              <select className={input} value={brief.page_id} onChange={(e) => set("page_id", e.target.value)}>
                {pages.length === 0 && <option value="">No Pages found</option>}
                {pages.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Image link (optional)" hint="A public https image. Meta's MCP can't upload files yet." error={problems.image_url}>
              <input className={input} value={brief.image_url} onChange={(e) => set("image_url", e.target.value)} placeholder="https://…/photo.jpg" />
            </Field>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <Button tone="primary" onClick={draftWithAi} disabled={!briefOk || drafting} className="px-6 py-3">
              {drafting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
              {drafting ? "Writing 3 ads…" : drafts.length ? "Write new drafts" : "Write my ad with AI"}
            </Button>
            {!briefOk && <span className="text-[12.5px] text-muted">Fill in the brief to continue.</span>}
          </div>
        </Card>

        <Card title="2 · Pick and polish" subtitle={draftNote ?? "Your AI drafts and a live preview appear here."}>
          {drafts.length > 0 && (
            <div className="mb-3 flex gap-2">
              {drafts.map((d, i) => (
                <button
                  key={i}
                  onClick={() => setPick(i)}
                  className={cx(
                    "flex-1 truncate rounded-xl border px-3 py-2 text-left text-[12.5px] transition",
                    i === pick ? "border-orange/50 bg-orange-soft/60 text-ink" : "border-line bg-white/60 text-ink-2 hover:bg-white",
                  )}
                >
                  <span className="font-semibold">Draft {i + 1}</span> · {d.headline}
                </button>
              ))}
            </div>
          )}
          <AdPreview brief={fullBrief} draft={draft} />
          {draft && (
            <div className="mt-3">
              <Field label="Primary text" hint="Shows above the image. Under 125 characters reads best.">
                <textarea className={cx(input, "min-h-[72px]")} value={draft.primary_text} maxLength={300} onChange={(e) => setDraft("primary_text", e.target.value)} />
                <Counter value={draft.primary_text} max={125} />
              </Field>
              <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-2">
                <Field label="Headline">
                  <input className={input} value={draft.headline} maxLength={40} onChange={(e) => setDraft("headline", e.target.value)} />
                  <Counter value={draft.headline} max={40} />
                </Field>
                <Field label="Description">
                  <input className={input} value={draft.description} maxLength={30} onChange={(e) => setDraft("description", e.target.value)} />
                  <Counter value={draft.description} max={30} />
                </Field>
              </div>
              <Field label="Button">
                <select className={input} value={draft.call_to_action} onChange={(e) => setDraft("call_to_action", e.target.value as CallToAction)}>
                  {(Object.keys(CTA_LABEL) as CallToAction[]).map((c) => (
                    <option key={c} value={c}>
                      {CTA_LABEL[c]}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
          )}
        </Card>
      </div>

      <section className="glass rise mt-5 flex flex-col gap-4 rounded-[22px] p-5 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-[15px] font-semibold text-ink">3 · Create on Meta, paused</h2>
          <p className="mt-0.5 text-[13.5px] text-muted">
            Makes a campaign, ad set, creative and ad through Meta&apos;s Ads MCP. {money(fullBrief.daily_budget || 0, cur)}/day counts toward your{" "}
            {money(state.policy.daily_spend_cap, cur)} cap ({money(Math.max(0, capLeft), cur)} left).
          </p>
        </div>
        <Button tone="primary" onClick={create} disabled={!draft || !briefOk || creating} className="shrink-0 px-6 py-3">
          {creating ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
          {creating ? "Checking guardrails…" : "Create paused campaign"}
        </Button>
      </section>

      <div className="mt-5 pb-12">
        <Card title="Your launches" subtitle="Campaigns created here. Going live always passes your guardrails.">
          {state.launches.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-ink/15 px-5 py-8 text-center text-[14px] text-muted">
              <Megaphone className="mx-auto mb-2 h-5 w-5" /> Nothing launched yet.
            </div>
          ) : (
            <ul className="flex flex-col gap-2.5">
              {state.launches.map((l) => {
                const st = STATUS[l.status];
                return (
                  <li key={l.id} className="rise rounded-2xl bg-white/65 p-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[15.5px] font-semibold text-ink">{l.brief.product}</span>
                          <Badge tone={st.tone}>{st.label}</Badge>
                        </div>
                        <div className="mt-0.5 text-[13px] text-muted">
                          {OBJECTIVES.find((o) => o.value === l.brief.objective)?.label} · {money(l.brief.daily_budget, cur)}/day · {l.brief.countries.join(", ")} ·
                          ages {l.brief.age_min}–{l.brief.age_max} · {ago(l.created_at)}
                        </div>
                        <div className="mt-1 truncate text-[13px] text-ink-2">&ldquo;{l.draft.headline}&rdquo; · {l.draft.primary_text}</div>
                      </div>
                      <div className="flex shrink-0 gap-2">
                        {(l.status === "created" || l.status === "activation_blocked") && (
                          <Button tone="primary" onClick={() => activate(l)} disabled={!!busy}>
                            {busy === `on-${l.id}` ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4 fill-white" />} Turn on
                          </Button>
                        )}
                        {(l.status === "needs_approval" || l.status === "activation_pending") && l.approval_id && (
                          <>
                            <Button tone="primary" className="bg-teal shadow-none" onClick={() => resolve(l, "approve")} disabled={!!busy}>
                              {busy === `approve-${l.id}` ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} Approve
                            </Button>
                            <Button onClick={() => resolve(l, "reject")} disabled={!!busy}>
                              <X className="h-4 w-4" /> Reject
                            </Button>
                          </>
                        )}
                      </div>
                    </div>
                    {l.steps.length > 0 && (
                      <div className="mt-2.5 flex flex-wrap gap-1.5">
                        {l.steps.map((s) => (
                          <Badge key={s.tool} tone={s.ok ? "teal" : "red"} title={s.error ?? s.id}>
                            {s.ok ? <Check className="h-3 w-3" /> : <X className="h-3 w-3" />} {s.label}
                            {s.ok && s.id ? <span className="mono opacity-70">#{s.id.slice(-6)}</span> : null}
                          </Badge>
                        ))}
                      </div>
                    )}
                    {l.steps.some((s) => !s.ok) && <p className="mt-1.5 text-[13px] text-red">{l.steps.find((s) => !s.ok)?.error}</p>}
                    {l.reasons.length > 0 && l.status !== "active" && l.status !== "created" && (
                      <ul className="mt-2 space-y-0.5 text-[12.5px] text-muted">
                        {l.reasons.map((r) => (
                          <li key={r.code} className="flex gap-1.5">
                            <Hourglass className="mt-0.5 h-3 w-3 shrink-0 text-amber" /> {r.message}
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      </div>
      <Toast toast={toast} />
    </Shell>
  );
}

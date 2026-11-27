"use client";

/**
 * 15-second promo, rendered frame by frame (scripts/render-video.mjs).
 * Every style is a pure function of time `t`, so frames are deterministic.
 */
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { Anchor, Check, Fingerprint, Hourglass, ShieldAlert, Sparkles, Zap } from "lucide-react";

const W = 1080;
const H = 1350;
export const DURATION = 15;

const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const easeOut = (x: number) => 1 - Math.pow(1 - clamp(x), 3);
const easeInOut = (x: number) => {
  const c = clamp(x);
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
};
/** 0→1 over [start, start+dur] */
const p = (t: number, start: number, dur = 0.5) => easeOut((t - start) / dur);
/** visible window with fade in/out */
const win = (t: number, a: number, b: number, fade = 0.35) => clamp(Math.min((t - a) / fade, (b - t) / fade));

function rise(v: number, dist = 24): CSSProperties {
  return { opacity: v, transform: `translateY(${(1 - v) * dist}px)` };
}

const C = {
  paper: "#f6f3ee",
  ink: "#17140f",
  ink2: "#4a443b",
  muted: "#7a7266",
  orange: "#ef5f1c",
  orangeSoft: "#fde7da",
  blue: "#2f6be4",
  blueSoft: "#e1eafc",
  teal: "#0e9a8d",
  tealSoft: "#d8f1ee",
  amber: "#b9790a",
  amberSoft: "#fbefd5",
  red: "#cf4436",
  redSoft: "#fbe1de",
};

const glass: CSSProperties = {
  background: "rgba(255,255,255,0.66)",
  backdropFilter: "blur(22px) saturate(1.35)",
  border: "1px solid rgba(255,255,255,0.9)",
  boxShadow: "0 1px 0 rgba(255,255,255,.9) inset, 0 0 0 1px rgba(23,20,15,.04), 0 30px 60px -30px rgba(23,20,15,.35)",
  borderRadius: 34,
};

function Fields({ t }: { t: number }) {
  const blob = (x: number, y: number, size: number, color: string, phase: number): CSSProperties => ({
    position: "absolute",
    left: x + Math.sin(t * 0.5 + phase) * 60,
    top: y + Math.cos(t * 0.4 + phase) * 50,
    width: size,
    height: size,
    borderRadius: 9999,
    background: `radial-gradient(circle at 50% 50%, ${color}, transparent 66%)`,
    filter: "blur(40px)",
  });
  return (
    <div style={{ position: "absolute", inset: 0, overflow: "hidden" }}>
      <div style={blob(-180, -120, 900, "#ffc6a3", 0)} />
      <div style={blob(420, 160, 980, "#c3d5fb", 2)} />
      <div style={blob(80, 760, 900, "#bde9e2", 4)} />
      <div
        style={{
          position: "absolute",
          inset: 0,
          backgroundImage: "radial-gradient(rgba(23,20,15,0.08) 1.4px, transparent 1.4px)",
          backgroundSize: "26px 26px",
          maskImage: "linear-gradient(to bottom, black, transparent 80%)",
        }}
      />
    </div>
  );
}

function Pill({ tone, children, style }: { tone: "teal" | "amber" | "red" | "blue" | "orange"; children: ReactNode; style?: CSSProperties }) {
  const map = {
    teal: [C.tealSoft, C.teal],
    amber: [C.amberSoft, C.amber],
    red: [C.redSoft, C.red],
    blue: [C.blueSoft, C.blue],
    orange: [C.orangeSoft, C.orange],
  } as const;
  const [bg, fg] = map[tone];
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 8,
        background: bg,
        color: fg,
        borderRadius: 999,
        padding: "8px 16px",
        fontSize: 24,
        fontWeight: 600,
        whiteSpace: "nowrap",
        ...style,
      }}
    >
      {children}
    </span>
  );
}

function Logo({ size = 64 }: { size?: number }) {
  return (
    <span
      style={{
        display: "grid",
        placeItems: "center",
        width: size,
        height: size,
        borderRadius: size * 0.28,
        background: C.ink,
        color: "white",
        boxShadow: "0 18px 30px -16px rgba(23,20,15,.6)",
      }}
    >
      <Anchor size={size * 0.5} strokeWidth={2.2} />
    </span>
  );
}

function Caption({ t, a, b, children }: { t: number; a: number; b: number; children: ReactNode }) {
  const v = win(t, a, b);
  return (
    <div
      style={{
        position: "absolute",
        left: 80,
        right: 80,
        top: 120,
        fontSize: 58,
        lineHeight: 1.08,
        fontWeight: 650,
        letterSpacing: "-0.03em",
        color: C.ink,
        ...rise(v, 18),
      }}
    >
      {children}
    </div>
  );
}

type Row = {
  at: number;
  verdictAt: number;
  verb: string;
  detail: string;
  name: string;
  why: string;
  verdict: "ran" | "ok" | "blocked";
  reason: string;
};

const ROWS: Row[] = [
  {
    at: 3.9,
    verdictAt: 4.6,
    verb: "Pause ad set",
    detail: "",
    name: "Gift sets · Advantage+",
    why: "Spend spike detected (z = 16.7), CPA $39",
    verdict: "ran",
    reason: "Pausing is always safe",
  },
  {
    at: 4.9,
    verdictAt: 5.6,
    verb: "Raise budget",
    detail: "$180 → $216",
    name: "Broad · 25–54",
    why: "ROAS 4.2x beats the 2.5x target",
    verdict: "ok",
    reason: "+20% is above the 15% auto step",
  },
  {
    at: 5.9,
    verdictAt: 6.6,
    verb: "Raise budget",
    detail: "$140 → $196",
    name: "Lookalike 1% purchasers",
    why: "Holiday demand looks strong",
    verdict: "blocked",
    reason: "+40% is past the 30% hard limit",
  },
];

function Verdict({ v, scale }: { v: Row["verdict"]; scale: number }) {
  const s: CSSProperties = { transform: `scale(${0.6 + 0.4 * scale})`, opacity: scale, transformOrigin: "left center" };
  if (v === "ran")
    return (
      <Pill tone="teal" style={s}>
        <Check size={22} strokeWidth={3} /> Ran
      </Pill>
    );
  if (v === "ok")
    return (
      <Pill tone="amber" style={s}>
        <Hourglass size={20} strokeWidth={2.6} /> Needs your OK
      </Pill>
    );
  return (
    <Pill tone="red" style={s}>
      <ShieldAlert size={21} strokeWidth={2.6} /> Blocked
    </Pill>
  );
}

function SceneRun({ t }: { t: number }) {
  const v = win(t, 3.2, 8.6);
  if (v <= 0) return null;
  return (
    <div style={{ position: "absolute", left: 60, right: 60, top: 330, ...rise(v, 40) }}>
      <div style={{ ...glass, padding: 40 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div style={{ fontSize: 30, fontWeight: 650, color: C.ink }}>Autopilot run</div>
          <Pill tone="blue">
            <Sparkles size={22} /> qwen3.5:9b · local
          </Pill>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 20, marginTop: 30 }}>
          {ROWS.map((r) => {
            const rv = p(t, r.at, 0.45);
            const vv = p(t, r.verdictAt, 0.35);
            return (
              <div key={r.name} style={{ background: "rgba(255,255,255,.75)", borderRadius: 24, padding: "24px 28px", ...rise(rv, 20) }}>
                <div style={{ display: "flex", alignItems: "center", gap: 16, minHeight: 50 }}>
                  <div style={{ width: 230 }}>{vv > 0.01 && <Verdict v={r.verdict} scale={vv} />}</div>
                  <div style={{ fontSize: 31, fontWeight: 650, color: C.ink }}>{r.verb}</div>
                  {r.detail && <div style={{ fontFamily: "var(--font-geist-mono)", fontSize: 28, color: C.ink2 }}>{r.detail}</div>}
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", marginTop: 10, fontSize: 24, color: C.muted }}>
                  <span>
                    {r.name} · “{r.why}”
                  </span>
                </div>
                <div
                  style={{
                    marginTop: 8,
                    fontSize: 23,
                    fontWeight: 550,
                    color: r.verdict === "ran" ? C.teal : r.verdict === "ok" ? C.amber : C.red,
                    opacity: vv,
                  }}
                >
                  {r.reason}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function SceneApprove({ t }: { t: number }) {
  const v = win(t, 8.6, 11.6);
  if (v <= 0) return null;
  const clickAt = 9.75;
  const pressed = t >= clickAt && t < clickAt + 0.18;
  const done = p(t, clickAt + 0.15, 0.35);
  const audit = p(t, clickAt + 0.5, 0.45);
  // cursor path
  const e = easeInOut((t - 8.95) / 0.75);
  const cx = 720 - e * 360;
  const cy = 560 - e * 300;
  return (
    <div style={{ position: "absolute", left: 60, right: 60, top: 420, ...rise(v, 40) }}>
      <div style={{ ...glass, padding: 44 }}>
        <div style={{ fontSize: 25, color: C.muted }}>Prospecting · Broad · 25–54</div>
        <div style={{ display: "flex", alignItems: "baseline", gap: 18, marginTop: 8 }}>
          <span style={{ fontSize: 46, fontWeight: 700, color: C.ink, letterSpacing: "-0.02em" }}>Raise budget</span>
          <span style={{ fontFamily: "var(--font-geist-mono)", fontSize: 38, color: C.ink2 }}>$180 → $216</span>
          <Pill tone="amber">+20%</Pill>
        </div>
        <div style={{ marginTop: 16, fontSize: 27, color: C.ink2, lineHeight: 1.35 }}>
          “CPA $15 and ROAS 4.2x, well past target. Scale it.”
        </div>
        <div style={{ display: "flex", gap: 18, marginTop: 32 }}>
          <div
            style={{
              flex: 1,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 12,
              height: 84,
              borderRadius: 999,
              background: done > 0 ? C.teal : C.teal,
              color: "white",
              fontSize: 30,
              fontWeight: 650,
              transform: `scale(${pressed ? 0.96 : 1})`,
              boxShadow: "0 20px 30px -18px rgba(14,154,141,.9)",
            }}
          >
            <Check size={30} strokeWidth={3} /> {done > 0.5 ? "Approved · sent to Meta" : "Approve"}
          </div>
          <div
            style={{
              width: 220,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              height: 84,
              borderRadius: 999,
              background: "white",
              border: "1px solid rgba(23,20,15,.1)",
              fontSize: 30,
              fontWeight: 600,
              color: C.ink,
              opacity: 1 - done * 0.6,
            }}
          >
            Reject
          </div>
        </div>
      </div>
      <div style={{ ...glass, marginTop: 26, padding: "26px 34px", borderRadius: 26, ...rise(audit, 20) }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div style={{ fontSize: 27, color: C.ink, fontWeight: 600 }}>Approved budget change on Broad · 25–54</div>
          <Pill tone="teal">
            <Fingerprint size={22} /> Verified
          </Pill>
        </div>
        <div style={{ marginTop: 8, fontFamily: "var(--font-geist-mono)", fontSize: 22, color: C.muted }}>
          #9 · sha256 2acbf195b0352437… · chained to #8
        </div>
      </div>
      {t > 8.9 && t < clickAt + 0.45 && (
        <div
          style={{
            position: "absolute",
            left: cx,
            top: cy,
            width: 34,
            height: 34,
            borderRadius: 999,
            background: "rgba(23,20,15,.85)",
            opacity: 1 - clamp((t - clickAt - 0.15) / 0.3),
            border: "4px solid white",
            boxShadow: pressed ? "0 0 0 16px rgba(14,154,141,.25)" : "0 8px 18px rgba(0,0,0,.25)",
          }}
        />
      )}
    </div>
  );
}

function SceneSpeed({ t }: { t: number }) {
  const v = win(t, 11.6, 13.9);
  if (v <= 0) return null;
  const n = Math.round(59_301_502 * easeOut((t - 11.7) / 1.3));
  const digits = n.toLocaleString("en-US");
  return (
    <div style={{ position: "absolute", left: 60, right: 60, top: 450, textAlign: "center", ...rise(v, 30) }}>
      <div style={{ ...glass, padding: "60px 40px" }}>
        <div style={{ fontSize: 28, letterSpacing: "0.14em", textTransform: "uppercase", color: C.muted, fontWeight: 600 }}>
          Rust guardrail engine
        </div>
        <div style={{ fontFamily: "var(--font-doto)", fontWeight: 900, fontSize: 128, color: C.orange, marginTop: 18, letterSpacing: "0.01em" }}>
          {digits}
        </div>
        <div style={{ fontSize: 36, color: C.ink, fontWeight: 600, marginTop: 6 }}>signals per second over HTTP</div>
        <div style={{ display: "flex", justifyContent: "center", gap: 14, marginTop: 34 }}>
          <Pill tone="teal">
            <Zap size={22} /> p99 9.6 ms
          </Pill>
          <Pill tone="blue">6.2M decisions/s</Pill>
          <Pill tone="orange">29× the 2M/s target</Pill>
        </div>
      </div>
    </div>
  );
}

export function Promo({ initialT }: { initialT: number }) {
  const [t, setT] = useState(initialT);
  useEffect(() => {
    const w = window as unknown as { __setT: (n: number) => Promise<void>; __promoReady: boolean };
    w.__setT = (n: number) =>
      new Promise((resolve) => {
        setT(n);
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      });
    w.__promoReady = true;
    if (new URLSearchParams(window.location.search).get("play") === "1") {
      const start = performance.now();
      let raf = 0;
      const loop = () => {
        setT(((performance.now() - start) / 1000) % DURATION);
        raf = requestAnimationFrame(loop);
      };
      raf = requestAnimationFrame(loop);
      return () => cancelAnimationFrame(raf);
    }
  }, []);

  const intro = win(t, -1, 3.3);
  const outro = p(t, 13.75, 0.5);

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 100,
        background: C.paper,
        display: "grid",
        placeItems: "start",
        overflow: "hidden",
      }}
    >
      <div style={{ position: "relative", width: W, height: H, overflow: "hidden", background: C.paper, fontFamily: "var(--font-geist-sans)" }}>
        <Fields t={t} />

        {/* top bar, always on after intro */}
        <div style={{ position: "absolute", left: 60, top: 44, display: "flex", alignItems: "center", gap: 16, opacity: p(t, 2.6, 0.5) * (1 - outro) }}>
          <Logo size={52} />
          <span style={{ fontSize: 34, fontWeight: 700, color: C.ink, letterSpacing: "-0.02em" }}>Ballast</span>
          <span style={{ fontSize: 24, color: C.muted, marginLeft: 6 }}>guardrails for AI-run Meta ads</span>
        </div>

        {/* persistent footer */}
        <div
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            bottom: 70,
            display: "flex",
            justifyContent: "center",
            opacity: p(t, 3.4, 0.5) * (1 - outro),
          }}
        >
          <div
            style={{
              ...glass,
              borderRadius: 999,
              padding: "18px 30px",
              display: "flex",
              alignItems: "center",
              gap: 16,
              fontSize: 26,
              color: C.ink2,
            }}
          >
            <span style={{ fontFamily: "var(--font-geist-mono)", color: C.ink }}>github.com/rohitguta2432/ballast-ads</span>
            <span style={{ width: 6, height: 6, borderRadius: 9, background: C.muted }} />
            <span>open source · MIT</span>
          </div>
        </div>

        {/* Scene 1: hook */}
        {intro > 0 && (
          <div style={{ position: "absolute", left: 80, right: 80, top: 330, opacity: intro }}>
            <div style={rise(p(t, 0.15, 0.6), 30)}>
              <Logo size={104} />
            </div>
            <div style={{ marginTop: 54, fontSize: 92, lineHeight: 1.02, fontWeight: 700, letterSpacing: "-0.04em", color: C.ink, ...rise(p(t, 0.45, 0.6), 30) }}>
              Your AI runs
              <br />
              your Meta ads.
            </div>
            <div style={{ marginTop: 22, fontSize: 92, lineHeight: 1.02, fontWeight: 700, letterSpacing: "-0.04em", color: C.orange, ...rise(p(t, 1.25, 0.6), 30) }}>
              Ballast keeps it
              <br />
              on the rails.
            </div>
            <div style={{ display: "flex", gap: 12, marginTop: 50, ...rise(p(t, 1.9, 0.5), 16) }}>
              <Pill tone="blue">Meta Ads MCP</Pill>
              <Pill tone="orange">Rust engine</Pill>
              <Pill tone="teal">Open source</Pill>
            </div>
          </div>
        )}

        <Caption t={t} a={3.25} b={8.6}>
          AI proposes.
          <br />
          <span style={{ color: C.orange }}>Guardrails decide.</span>
        </Caption>
        <SceneRun t={t} />

        <Caption t={t} a={8.6} b={11.6}>
          Big moves wait for you.
          <br />
          <span style={{ color: C.teal }}>Every decision hash-chained.</span>
        </Caption>
        <SceneApprove t={t} />

        <Caption t={t} a={11.6} b={13.9}>
          Built to scale.
        </Caption>
        <SceneSpeed t={t} />

        {/* End card */}
        {outro > 0 && (
          <div style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", opacity: outro }}>
            <div style={{ textAlign: "center", ...rise(outro, 30) }}>
              <div style={{ display: "flex", justifyContent: "center" }}>
                <Logo size={120} />
              </div>
              <div style={{ marginTop: 34, fontSize: 104, fontWeight: 750, letterSpacing: "-0.045em", color: C.ink }}>Ballast</div>
              <div style={{ marginTop: 10, fontSize: 36, color: C.ink2 }}>Guardrails for AI-run Meta ads</div>
              <div
                style={{
                  ...glass,
                  marginTop: 46,
                  display: "inline-block",
                  padding: "22px 34px",
                  borderRadius: 999,
                  fontFamily: "var(--font-geist-mono)",
                  fontSize: 30,
                  color: C.ink,
                }}
              >
                github.com/rohitguta2432/ballast-ads
              </div>
              <div style={{ marginTop: 28, fontSize: 26, color: C.muted }}>MIT · Rust · Next.js · AI SDK · runs on a local model</div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

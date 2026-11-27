import "server-only";

import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModel } from "ai";

import type { AiStatus } from "../types";

const OLLAMA_BASE_URL = (process.env.OLLAMA_BASE_URL ?? "http://127.0.0.1:11434").replace(/\/$/, "");
const OLLAMA_MODEL = process.env.OLLAMA_MODEL ?? "qwen3.5:9b";
const GATEWAY_MODEL = process.env.BALLAST_MODEL ?? "anthropic/claude-sonnet-5-5";

export interface ResolvedModel {
  model: LanguageModel;
  status: AiStatus;
}

let cachedOllama: { ok: boolean; checkedAt: number } | null = null;

async function ollamaReachable(): Promise<boolean> {
  if (cachedOllama && Date.now() - cachedOllama.checkedAt < 15_000) return cachedOllama.ok;
  let ok = false;
  try {
    const res = await fetch(`${OLLAMA_BASE_URL}/api/tags`, { signal: AbortSignal.timeout(1500), cache: "no-store" });
    if (res.ok) {
      const body = (await res.json()) as { models?: Array<{ name: string }> };
      ok = (body.models ?? []).some((m) => m.name === OLLAMA_MODEL || m.name.startsWith(`${OLLAMA_MODEL}:`));
    }
  } catch {
    ok = false;
  }
  cachedOllama = { ok, checkedAt: Date.now() };
  return ok;
}

/**
 * Pick the planner model:
 * 1. Vercel AI Gateway when AI_GATEWAY_API_KEY is set (BALLAST_MODEL, default anthropic/claude-sonnet-5-5).
 * 2. A local Ollama model (OLLAMA_MODEL, default qwen3.5:9b), no API key needed.
 * 3. Otherwise null, and the deterministic rules planner runs instead.
 */
export async function resolveModel(): Promise<ResolvedModel | null> {
  if (process.env.BALLAST_PLANNER === "rules") return null;
  if (process.env.AI_GATEWAY_API_KEY) {
    return { model: GATEWAY_MODEL, status: { provider: "gateway", model: GATEWAY_MODEL, label: `${GATEWAY_MODEL} · AI Gateway` } };
  }
  if (await ollamaReachable()) {
    const ollama = createOpenAICompatible({ name: "ollama", baseURL: `${OLLAMA_BASE_URL}/v1` });
    return { model: ollama.chatModel(OLLAMA_MODEL), status: { provider: "ollama", model: OLLAMA_MODEL, label: `${OLLAMA_MODEL} · Ollama (local)` } };
  }
  return null;
}

export async function aiStatus(): Promise<AiStatus> {
  const m = await resolveModel();
  return m?.status ?? { provider: "none", model: null, label: "Rules planner (no AI model found)" };
}

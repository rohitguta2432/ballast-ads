export type Verdict = "allow" | "needs_approval" | "deny";
export type ActionKind = "set_budget" | "set_status" | "edit_targeting" | "edit_creative" | "create" | "activate";
export type Mode = "observe" | "assist" | "autopilot";
export type EntityStatus = "active" | "paused";

export interface Reason {
  code: string;
  message: string;
}

export interface Policy {
  account_id: string;
  mode: Mode;
  daily_spend_cap: number;
  max_budget_change_pct: number;
  auto_approve_change_pct: number;
  max_entity_daily_budget: number;
  learning_lock: boolean;
  min_hours_between_edits: number;
  allow_activation: boolean;
  allowed_actions: ActionKind[];
}

export interface ProposalIn {
  account_id: string;
  entity_id: string;
  entity_name?: string;
  kind: ActionKind;
  current_budget?: number;
  new_budget?: number;
  new_status?: EntityStatus;
  rationale?: string;
  source?: string;
  /** What to run once approved: a Meta MCP tool call, or a launch to create. */
  payload?: ProposalPayload;
}

export type ProposalPayload =
  | { type: "tool"; tool: string; args: Record<string, unknown>; launch_id?: string }
  | { type: "launch"; launch_id: string };

export interface DecisionOut {
  index: number;
  account_id: string;
  entity_id: string;
  kind: ActionKind;
  verdict: Verdict;
  reasons: Reason[];
  proposal_id: number | null;
  approval_id: number | null;
}

export interface Approval {
  id: number;
  created_ts: number;
  proposal: ProposalIn;
  reasons: Reason[];
  status: "pending" | "approved" | "rejected";
  resolved_by: string | null;
  resolved_ts: number | null;
}

export interface AuditEntry {
  seq: number;
  ts: number;
  kind: string;
  actor: string;
  account_id: string;
  entity_id: string;
  summary: string;
  data: unknown;
  prev_hash: string;
  hash: string;
}

export interface VerifyReport {
  ok: boolean;
  entries: number;
  head_hash: string;
  first_bad_seq: number | null;
}

export interface EngineStats {
  uptime_secs: number;
  signals_total: number;
  decisions_total: number;
  signals_per_sec: number;
  decisions_per_sec: number;
  peak_signals_per_sec: number;
  peak_decisions_per_sec: number;
  entities: number;
  pending_approvals: number;
  audit_entries: number;
}

export interface EngineEntity {
  account_id: string;
  entity_id: string;
  daily_budget: number;
  in_learning: boolean;
  last_edit_ts: number;
  last_signal_ts: number;
  signals: number;
  spend: number;
  last_z: number;
  anomaly_ts: number;
  anomalous: boolean;
}

export interface SignalOut {
  account_id: string;
  entity_id: string;
  ts?: number;
  spend: number;
  impressions: number;
  clicks: number;
  conversions: number;
  daily_budget?: number;
  in_learning?: boolean;
}

/** A campaign or ad set as the Meta side reports it. */
export interface AdEntity {
  id: string;
  name: string;
  campaign: string;
  status: EntityStatus;
  daily_budget: number;
  spend_today: number;
  impressions_today: number;
  clicks_today: number;
  conversions_today: number;
  revenue_today: number;
  in_learning: boolean;
}

export interface EntityRow extends AdEntity {
  cpa: number | null;
  roas: number | null;
  ctr: number | null;
  anomalous: boolean;
  z: number;
  last_edit_ts: number;
  cooldown: boolean;
}

export interface RunStep {
  entity_id: string;
  entity_name: string;
  kind: ActionKind;
  current_budget?: number;
  new_budget?: number;
  new_status?: EntityStatus;
  rationale: string;
  verdict: Verdict;
  reasons: Reason[];
  executed: boolean;
  approval_id: number | null;
  error?: string;
}

export interface RunReport {
  id: string;
  started_at: number;
  finished_at: number;
  planner: "llm" | "rules";
  model: string | null;
  summary: string;
  steps: RunStep[];
  fallback_reason?: string;
}

export interface AiStatus {
  provider: "gateway" | "ollama" | "none";
  model: string | null;
  label: string;
}

export interface Goals {
  target_cpa: number;
  target_roas: number;
}

export interface DashboardState {
  engineOnline: true;
  account: { id: string; name: string; mode: "sandbox" | "live"; currency: string; sim_time: number | null; goals: Goals };
  entities: EntityRow[];
  totals: { daily_budget: number; spend_today: number; conversions_today: number; revenue_today: number };
  policy: Policy;
  approvals: Approval[];
  audit: AuditEntry[];
  verify: VerifyReport;
  stats: EngineStats;
  ai: AiStatus;
  lastRun: RunReport | null;
  launches: Launch[];
  connection: ConnectionInfo;
}

// ---------- launching new ads ----------

export type Objective = "OUTCOME_TRAFFIC" | "OUTCOME_SALES" | "OUTCOME_AWARENESS";
export type CallToAction = "SHOP_NOW" | "LEARN_MORE" | "SIGN_UP" | "ORDER_NOW" | "GET_OFFER" | "BOOK_NOW";

export interface LaunchBrief {
  product: string;
  url: string;
  about: string;
  objective: Objective;
  daily_budget: number;
  countries: string[];
  age_min: number;
  age_max: number;
  image_url: string;
  page_id: string;
  page_name: string;
  /** Required for the Sales objective (conversion optimisation). */
  pixel_id?: string;
}

export interface AdDraft {
  primary_text: string;
  headline: string;
  description: string;
  call_to_action: CallToAction;
}

export interface LaunchStep {
  tool: string;
  label: string;
  ok: boolean;
  id?: string;
  error?: string;
}

export type LaunchStatus = "needs_approval" | "blocked" | "created" | "failed" | "activation_pending" | "active" | "activation_blocked";

export interface Launch {
  id: string;
  created_at: number;
  brief: LaunchBrief;
  draft: AdDraft;
  status: LaunchStatus;
  reasons: Reason[];
  steps: LaunchStep[];
  campaign_id?: string;
  adset_id?: string;
  creative_id?: string;
  ad_id?: string;
  approval_id?: number | null;
}

export interface MetaAdAccount {
  id: string;
  name: string;
  currency: string;
}

export interface MetaPage {
  id: string;
  name: string;
}

export interface ConnectionInfo {
  mode: "sandbox" | "live";
  /** Where the live connection comes from: environment variables or the Account page. */
  source: "env" | "saved" | null;
  account_id: string;
  account_name: string;
  currency: string;
  token_hint: string | null;
  goals: Goals;
}

export interface OfflineState {
  engineOnline: false;
  engineUrl: string;
  error: string;
}

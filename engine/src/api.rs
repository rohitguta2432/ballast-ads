//! HTTP API (axum).

use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path, Query, Request, State};
use axum::http::{StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::engine::{Engine, ExecutedIn};
use crate::model::{Policy, ProposalIn};
use crate::now_secs;
use crate::policy::reason::CATALOG;
use crate::store::SignalBatch;

pub type AppState = Arc<Engine>;

pub struct ApiError(StatusCode, String);

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.0, Json(json!({ "error": self.1 }))).into_response()
    }
}

fn bad_request(e: impl std::fmt::Display) -> ApiError {
    ApiError(StatusCode::BAD_REQUEST, e.to_string())
}

/// Build the HTTP router. With `token`, every /v1 route requires `Authorization: Bearer <token>`.
/// There is deliberately no CORS layer: only server-side callers (the dashboard's API routes) should reach the engine.
pub fn router(state: AppState, token: Option<String>) -> Router {
    let v1 = Router::new()
        .route("/v1/stats", get(stats))
        .route("/v1/signals", post(ingest))
        .route("/v1/decide", post(decide_handler))
        .route("/v1/executed", post(executed))
        .route("/v1/entities", get(entities))
        .route("/v1/policies/{account_id}", get(get_policy).put(put_policy))
        .route("/v1/approvals", get(list_approvals))
        .route("/v1/approvals/{id}/approve", post(approve))
        .route("/v1/approvals/{id}/reject", post(reject))
        .route("/v1/audit", get(audit_list))
        .route("/v1/audit/verify", get(audit_verify))
        .route("/v1/reasons", get(reasons))
        .route_layer(middleware::from_fn_with_state(token.map(Arc::<str>::from), require_token));
    Router::new()
        .route("/health", get(|| async { Json(json!({ "ok": true, "service": "ballast-engine" })) }))
        .merge(v1)
        .layer(DefaultBodyLimit::max(64 * 1024 * 1024))
        .with_state(state)
}

/// Host names the engine answers to. Defaults to loopback; extend with BALLAST_ALLOWED_HOSTS
/// (comma-separated, host or host:port) when the dashboard reaches it by another name.
fn host_allowed(host: &str) -> bool {
    let host = host.to_ascii_lowercase();
    let name = host.rsplit_once(':').filter(|(_, port)| port.chars().all(|c| c.is_ascii_digit())).map_or(host.as_str(), |(n, _)| n);
    if matches!(name, "localhost" | "127.0.0.1" | "[::1]") {
        return true;
    }
    std::env::var("BALLAST_ALLOWED_HOSTS")
        .map(|list| list.split(',').map(|h| h.trim().to_ascii_lowercase()).any(|h| !h.is_empty() && (h == host || h == name)))
        .unwrap_or(false)
}

async fn require_token(State(token): State<Option<Arc<str>>>, req: Request, next: Next) -> Response {
    // DNS rebinding: a hostile domain that resolves to 127.0.0.1 still sends its own Host header.
    let host = req.headers().get(header::HOST).and_then(|v| v.to_str().ok()).unwrap_or("");
    if !host_allowed(host) {
        return ApiError(StatusCode::FORBIDDEN, "unknown host; set BALLAST_ALLOWED_HOSTS".into()).into_response();
    }
    // Only server-side callers belong here. Browsers always send Origin on cross-origin and
    // state-changing requests; the dashboard's server-side fetches send none.
    if req.headers().contains_key(header::ORIGIN) {
        return ApiError(StatusCode::FORBIDDEN, "browser requests are not accepted; call the engine from a server".into()).into_response();
    }
    // Bodies must be JSON. A browser can only send a cross-site "simple" request as text/plain,
    // form or multipart, so this keeps web pages from driving the engine even without a token.
    if req.method() != axum::http::Method::GET {
        let json = req
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| v.to_ascii_lowercase().starts_with("application/json"));
        if !json {
            return ApiError(StatusCode::UNSUPPORTED_MEDIA_TYPE, "send Content-Type: application/json".into()).into_response();
        }
    }
    if let Some(expected) = token {
        let ok = req
            .headers()
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer "))
            .is_some_and(|got| constant_time_eq(got.as_bytes(), expected.as_bytes()));
        if !ok {
            return ApiError(StatusCode::UNAUTHORIZED, "missing or wrong engine token".into()).into_response();
        }
    }
    next.run(req).await
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

fn server_error(e: impl std::fmt::Display) -> ApiError {
    ApiError(StatusCode::INTERNAL_SERVER_ERROR, e.to_string())
}

async fn stats(State(e): State<AppState>) -> impl IntoResponse {
    Json(e.stats())
}

async fn ingest(State(e): State<AppState>, body: Bytes) -> Result<impl IntoResponse, ApiError> {
    let batch: SignalBatch<'_> = serde_json::from_slice(&body).map_err(bad_request)?;
    let r = e.store.ingest(&batch.signals, now_secs());
    e.stats.signals.fetch_add(r.accepted as u64, std::sync::atomic::Ordering::Relaxed);
    Ok(Json(r))
}

#[derive(Deserialize)]
struct DecideIn {
    proposals: Vec<ProposalIn>,
    #[serde(default)]
    record: bool,
    #[serde(default)]
    actor: Option<String>,
}

async fn decide_handler(State(e): State<AppState>, body: Bytes) -> Result<Response, ApiError> {
    let req: DecideIn = serde_json::from_slice(&body).map_err(bad_request)?;
    let actor = req.actor.as_deref().unwrap_or("agent");
    let decisions = e.decide_batch(&req.proposals, req.record, actor, now_secs());
    Ok(Json(json!({ "decisions": decisions })).into_response())
}

async fn executed(State(e): State<AppState>, Json(body): Json<ExecutedIn>) -> Result<impl IntoResponse, ApiError> {
    e.record_executed(&body, now_secs()).map_err(server_error)?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct AccountQuery {
    account_id: Option<String>,
    limit: Option<usize>,
    status: Option<String>,
}

#[derive(Serialize)]
struct EntityOut {
    #[serde(flatten)]
    state: crate::store::EntityState,
    anomalous: bool,
}

async fn entities(State(e): State<AppState>, Query(q): Query<AccountQuery>) -> Result<impl IntoResponse, ApiError> {
    let account = q.account_id.ok_or_else(|| bad_request("account_id is required"))?;
    let now = now_secs();
    let out: Vec<EntityOut> = e
        .store
        .entities_for(&account)
        .into_iter()
        .map(|s| {
            let anomalous = s.anomalous(now);
            EntityOut { state: s, anomalous }
        })
        .collect();
    Ok(Json(json!({ "account_id": account, "total_daily_budget": e.store.account_total(&account), "entities": out })))
}

async fn get_policy(State(e): State<AppState>, Path(account_id): Path<String>) -> impl IntoResponse {
    Json(e.policy_for(&account_id))
}

#[derive(Deserialize)]
struct PolicyIn {
    #[serde(flatten)]
    policy: Policy,
    #[serde(default)]
    actor: Option<String>,
}

async fn put_policy(
    State(e): State<AppState>,
    Path(account_id): Path<String>,
    Json(body): Json<PolicyIn>,
) -> Result<impl IntoResponse, ApiError> {
    let actor = body.actor.as_deref().unwrap_or("user");
    let p = e.set_policy(&account_id, body.policy, actor, now_secs()).map_err(bad_request)?;
    Ok(Json(p))
}

async fn list_approvals(State(e): State<AppState>, Query(q): Query<AccountQuery>) -> impl IntoResponse {
    let only_pending = q.status.as_deref() != Some("all");
    Json(json!({ "approvals": e.approvals.list(q.account_id.as_deref(), only_pending) }))
}

#[derive(Deserialize, Default)]
struct ResolveIn {
    #[serde(default)]
    actor: Option<String>,
    /// When set, the approval must belong to this account.
    #[serde(default)]
    account_id: Option<String>,
}

async fn resolve(e: AppState, id: u64, approve: bool, body: Option<Json<ResolveIn>>) -> Result<Response, ApiError> {
    let body = body.map(|Json(b)| b).unwrap_or_default();
    let actor = body.actor.unwrap_or_else(|| "user".into());
    match e.resolve_approval(id, approve, &actor, now_secs(), body.account_id.as_deref()).map_err(server_error)? {
        Some(a) => Ok(Json(a).into_response()),
        None => Err(ApiError(StatusCode::NOT_FOUND, format!("no pending approval {id}"))),
    }
}

async fn approve(State(e): State<AppState>, Path(id): Path<u64>, body: Option<Json<ResolveIn>>) -> Result<Response, ApiError> {
    resolve(e, id, true, body).await
}

async fn reject(State(e): State<AppState>, Path(id): Path<u64>, body: Option<Json<ResolveIn>>) -> Result<Response, ApiError> {
    resolve(e, id, false, body).await
}

async fn audit_list(State(e): State<AppState>, Query(q): Query<AccountQuery>) -> impl IntoResponse {
    let limit = q.limit.unwrap_or(100).min(1000);
    Json(json!({ "entries": e.audit.recent(limit, q.account_id.as_deref()) }))
}

async fn audit_verify(State(e): State<AppState>) -> impl IntoResponse {
    Json(e.audit.verify())
}

async fn reasons() -> impl IntoResponse {
    Json(
        CATALOG
            .iter()
            .map(|(_, code, message)| json!({ "code": code, "message": message }))
            .collect::<Vec<_>>(),
    )
}

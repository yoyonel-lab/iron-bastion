//! Pure-Rust, zero-`unsafe` 5-axis Antigravity (AGY) transcript post-mortem analyzer.
//!
//! Parses `transcript.jsonl` event sequences into user-prompt cycles and evaluates five
//! empirical engineering-efficiency axes with JSON/Markdown parity against
//! `scripts/lib/postmortem_analyzer.mjs`:
//!
//! 1. **Feedback speed & actionability**: Time to First Feedback (`TTFF`, target <= 60 s),
//!    longest silent gap without visible output (target <= 90 s), and visible checkpoint count.
//! 2. **Domain context acquisition**: Per-domain breakdown across [`DOMAINS`] based on touched
//!    file paths (+3 weight) and prompt keywords (+2 weight).
//! 3. **Cold-start / ramp-up profile**: Tool parallelism across the first 3 non-empty
//!    `PLANNER_RESPONSE` steps (target >= 2.0), sliced-vs-full `read_file` efficiency (target
//!    >= 60%), and premature full-suite QA detection before the first edit.
//! 4. **Error & recovery velocity**: Incident count, Mean Time To Recovery (`MTTR`, target
//!    <= 45 s), recovery planner turns, and user course-correction (redirect) detection.
//! 5. **Prompt leverage & topological coherence**: Objective 20..=100 prompt clarity score
//!    (target >= 70) and optional coupling with `coherence_graph` (`delta_c_struct`,
//!    `delta_walk_cost_touched`, SCC cycles, DAG leaks).

#![forbid(unsafe_code)]

use std::collections::{BTreeMap, HashMap};

use serde::{Deserialize, Serialize, Serializer};
use serde_json::Value;

/// Tolerance for serializing whole-valued `f64` metrics as integers to match JS `JSON.stringify`.
const JS_INT_EPSILON: f64 = 1e-9;
/// Milliseconds per second for timestamp delta conversions.
const MS_PER_SEC: f64 = 1000.0;
/// Rounding precision (decimal places) for duration metrics in seconds.
const SEC_DECIMALS: u32 = 1;
/// Rounding precision (decimal places) for early-turn parallelism ratios.
const PARALLELISM_DECIMALS: u32 = 2;
/// Rounding precision (decimal places) for touched-module walk-cost deltas.
const WALK_COST_DECIMALS: u32 = 3;
/// Rounding precision (decimal places) for structural coherence (`C_struct`) deltas.
const COHERENCE_DECIMALS: u32 = 4;

/// Fallback domain assigned when neither file paths nor prompt keywords match [`DOMAINS`].
const DEFAULT_DOMAIN: &str = "CORE/TECH";
/// Domain classification score increment per matching touched file path rule.
const DOMAIN_PATH_WEIGHT: i32 = 3;
/// Domain classification score increment per matching prompt keyword rule.
const DOMAIN_PROMPT_WEIGHT: i32 = 2;

/// Baseline prompt leverage score before adding clarity/context signal bonuses.
const PROMPT_BASE_SCORE: u32 = 20;
/// Prompt leverage bonus when visual attachments (`media_count > 0`) are included.
const PROMPT_VISUAL_WEIGHT: u32 = 25;
/// Prompt leverage bonus when a numbered or bulleted action list is present.
const PROMPT_NUMBERED_LIST_WEIGHT: u32 = 20;
/// Prompt leverage bonus when at least one explicit engineering domain keyword matches.
const PROMPT_DOMAIN_WEIGHT: u32 = 15;
/// Prompt leverage bonus when hardware, viewport, preset, or IP/port constraints are stated.
const PROMPT_ENV_WEIGHT: u32 = 10;
/// Prompt leverage bonus when explicit action/completion scope verbs are present.
const PROMPT_ACTION_WEIGHT: u32 = 10;
/// Upper saturation bound for the prompt leverage score.
const PROMPT_MAX_SCORE: u32 = 100;

/// Maximum Unicode scalar values retained in [`FailureEntry::detail`].
const FAILURE_DETAIL_MAX_CHARS: usize = 120;
/// Maximum Unicode scalar values retained in [`CycleReport::prompt_preview`].
const PROMPT_PREVIEW_MAX_CHARS: usize = 110;
/// Number of initial non-empty `PLANNER_RESPONSE` tool-call steps averaged for ramp-up parallelism.
const FIRST_STEPS_PARALLEL_WINDOW: usize = 3;
/// Pre-edit full-file read count threshold that triggers the `EXCESSIVE_FULL_READS` anti-pattern.
const EXCESSIVE_FULL_READS_THRESHOLD: usize = 5;
/// Minimum sampled tool-call steps required before flagging `SERIAL_DISCOVERY`.
const SERIAL_DISCOVERY_MIN_STEPS: usize = 2;
/// Minimum early-turn tool parallelism required to avoid `SERIAL_DISCOVERY`.
const SERIAL_DISCOVERY_MIN_PARALLELISM: f64 = 1.8;

/// SLA target (seconds) for Time to First Useful Feedback (`TTFF`).
const TTFF_SLA_SEC: f64 = 60.0;
/// Target (seconds) for Time to First Edit (`TTFE`).
const TTFE_SLA_SEC: f64 = 60.0;
/// Hard SLA ceiling (seconds) for maximum silent gap without visible user feedback.
const SILENT_GAP_SLA_SEC: f64 = 90.0;
/// Target Mean Time To Recovery (`MTTR`, seconds) after an error or CI/tool failure.
const MTTR_SLA_SEC: f64 = 45.0;
/// Target mean tools-per-step parallelism across the first three active steps.
const TARGET_FIRST3_PARALLELISM: f64 = 2.0;
/// Target percentage of sliced (`StartLine`/`EndLine`) reads vs total file reads.
const TARGET_READ_EFFICIENCY_PCT: f64 = 60.0;
/// Fallback read-efficiency percentage when a cycle or session performed zero `read_file` calls.
const DEFAULT_READ_EFFICIENCY_PCT: u32 = 100;
/// Target number of user course-correction / redirect prompts per session.
const TARGET_REDIRECT_COUNT: f64 = 0.0;
/// Target average prompt leverage score on the 0..=100 scale.
const TARGET_PROMPT_LEVERAGE_SCORE: f64 = 70.0;
/// Target prompt cache hit ratio (`cache_read / (input + cache_read)` percentage).
const TARGET_CACHE_HIT_PCT: f64 = 80.0;

/// Minimum `delta_c_struct` drop below which borrowed-speed decoherence is flagged.
const COHERENCE_REGRESSION_THRESHOLD: f64 = -0.02;
/// Minimum `delta_c_struct` gain required to report positive topological progression.
const COHERENCE_PROGRESSION_THRESHOLD: f64 = 0.005;
/// Maximum acceptable increase in `delta_walk_cost_touched` before regression verdict.
const WALK_COST_REGRESSION_THRESHOLD: f64 = 0.05;
/// Prefix length of session IDs rendered in multi-session history Markdown tables.
const SHORT_SESSION_ID_CHARS: usize = 8;

/// Serializes `val` as an integer when within [`JS_INT_EPSILON`] of a whole number (JS parity).
fn serialize_js_f64<S: Serializer>(val: &f64, s: S) -> Result<S::Ok, S::Error> {
    if val.is_finite() && (*val - val.round()).abs() < JS_INT_EPSILON {
        s.serialize_i64(val.round() as i64)
    } else {
        s.serialize_f64(*val)
    }
}

/// Serializes an optional `f64` using [`serialize_js_f64`] when `Some`.
fn serialize_opt_js_f64<S: Serializer>(val: &Option<f64>, s: S) -> Result<S::Ok, S::Error> {
    match val {
        Some(v) => serialize_js_f64(v, s),
        None => s.serialize_none(),
    }
}

/// Canonical engineering domains recognized by the Iron Bastion post-mortem classifier.
///
/// Used by [`classify_domains`] and [`score_user_prompt`] to group cycle metrics and compute
/// per-domain understanding and execution breakdowns.
pub const DOMAINS: [&str; 9] = [
    "UI/UX",
    "CORE/TECH",
    "RENDERER",
    "GAMEPLAY",
    "AUDIO",
    "DESIGN",
    "REPLAY/CLI",
    "CI/INFRA/ADB",
    "DOCS",
];

/// Binary clarity and context signals extracted from a user prompt (prose outside code fences).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptSignals {
    /// True when at least one image or media attachment accompanied the prompt (`+25` pts).
    pub has_visual: bool,
    /// True when the prompt contains a numbered (`1.` / `1)`) or bulleted (`-` / `*`) list (`+20` pts).
    pub has_numbered_list: bool,
    /// True when at least one keyword from [`DOMAINS`] appears in the prose (`+15` pts).
    pub has_explicit_domain: bool,
    /// True when device/environment constraints (e.g. IP:port, `120Hz`, mobile, preset) appear (`+10` pts).
    pub has_constraints_or_env: bool,
    /// True when action/completion scope keywords (e.g. `fix`, `test`, `commit`, `pr`) appear (`+10` pts).
    pub has_action_scope: bool,
}

/// Evaluation of a single user prompt's leverage score and redirect status.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptEval {
    /// Composite prompt clarity score on `20..=100` (base `20` plus weighted [`PromptSignals`]).
    pub score: u32,
    /// Whitespace-delimited word count of the prompt prose with fenced code blocks stripped.
    pub word_count: usize,
    /// Number of media attachments supplied with the `USER_INPUT` step.
    pub media_count: usize,
    /// Individual boolean signals contributing to [`Self::score`].
    pub signals: PromptSignals,
    /// True when the prompt matches user course-correction / frustration phrases (e.g. `stop`, `wrong`).
    pub is_redirect: bool,
}

/// Recorded tool, command, or CI failure inside a cycle and its measured recovery.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FailureEntry {
    /// Failure category: `"tool_error"`, `"ci_fail"`, or `"cmd_fail"`.
    pub kind: String,
    /// Redacted summary snippet of the error or exit code, truncated to 120 characters.
    pub detail: String,
    /// UTC timestamp in milliseconds since Unix epoch when the failure step occurred.
    #[serde(serialize_with = "serialize_js_f64")]
    pub at_ms: f64,
    /// Elapsed seconds from [`Self::at_ms`] until the next recognized success step, if recovered.
    #[serde(serialize_with = "serialize_opt_js_f64")]
    pub recovery_sec: Option<f64>,
    /// Number of `PLANNER_RESPONSE` steps executed while this failure remained open.
    pub recovery_steps: usize,
}

/// Token consumption and prompt-cache efficiency counters for a single prompt cycle.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CycleTokens {
    /// Uncached input tokens billed across all `PLANNER_RESPONSE` steps in the cycle.
    pub input: u64,
    /// Prompt-cache read tokens served across all `PLANNER_RESPONSE` steps in the cycle.
    pub cache_read: u64,
    /// Generated output tokens across all `PLANNER_RESPONSE` steps in the cycle.
    pub output: u64,
    /// Percentage of total context tokens served from cache (`cache_read / (input + cache_read) * 100`).
    #[serde(serialize_with = "serialize_js_f64")]
    pub cache_hit_pct: f64,
}

/// Per-cycle 5-axis telemetry produced for one `USER_INPUT` turn and its subsequent model steps.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CycleReport {
    /// 1-based ordinal index of the cycle within the session transcript.
    pub cycle_index: usize,
    /// Raw ISO-8601 `created_at` timestamp string from the initiating `USER_INPUT` step.
    pub started_at: String,
    /// Path-redacted, whitespace-normalized preview of the user prompt (max 110 characters).
    pub prompt_preview: String,
    /// Prompt leverage score and signal breakdown from [`score_user_prompt`].
    pub prompt_eval: PromptEval,
    /// Highest-ranked domain from [`Self::domains`], defaulting to `"CORE/TECH"`.
    pub primary_domain: String,
    /// All matched domains sorted by descending classification score, then alphabetically.
    pub domains: Vec<String>,
    /// Total active cycle duration in seconds from prompt start to the latest step timestamp.
    #[serde(serialize_with = "serialize_js_f64")]
    pub active_sec: f64,
    /// Time to First Useful Feedback in seconds (first non-empty reply, or [`Self::active_sec`] if none).
    #[serde(serialize_with = "serialize_js_f64")]
    pub ttff_sec: f64,
    /// Longest interval in seconds between consecutive visible `PLANNER_RESPONSE` text replies.
    #[serde(serialize_with = "serialize_js_f64")]
    pub longest_silent_gap_sec: f64,
    /// Count of `PLANNER_RESPONSE` steps that emitted non-empty visible text to the user.
    pub visible_replies: usize,
    /// Elapsed seconds from cycle start to the first file-mutating tool call, if any edit occurred.
    #[serde(serialize_with = "serialize_opt_js_f64")]
    pub time_to_first_edit_sec: Option<f64>,
    /// Total file-editing tool calls (`edit_file`, `write_file`, `replace_symbol_source`, `add_field_to_model`).
    pub edits: usize,
    /// Total tool invocations across all `PLANNER_RESPONSE` steps in the cycle.
    pub total_tools: usize,
    /// Total `PLANNER_RESPONSE` steps in the cycle.
    pub planner_steps: usize,
    /// Number of `read_file` calls issued before the first edit.
    pub pre_edit_reads: usize,
    /// Number of unbounded (`read_file` without `StartLine`/`EndLine`) calls before the first edit.
    pub pre_edit_full_reads: usize,
    /// Number of line-bounded (`StartLine` or `EndLine`) `read_file` calls before the first edit.
    pub pre_edit_sliced_reads: usize,
    /// Number of `run_command` calls issued before the first edit.
    pub pre_edit_commands: usize,
    /// Mean tool calls per step across the first 3 non-empty tool-calling steps (target >= 2.0).
    #[serde(serialize_with = "serialize_js_f64")]
    pub first3_parallelism: f64,
    /// Percentage of sliced `read_file` calls out of all reads (`100` when zero reads occurred).
    pub read_efficiency_pct: u32,
    /// Triggered workflow anti-pattern codes (`PREMATURE_FULL_QA`, `EXCESSIVE_FULL_READS`, `SERIAL_DISCOVERY`, `LONG_SILENCE_BEFORE_FEEDBACK`).
    pub anti_patterns: Vec<String>,
    /// Chronological list of tool, command, and CI failures detected in this cycle.
    pub failures: Vec<FailureEntry>,
    /// Mean Time To Recovery in seconds across recovered failures in this cycle, if any.
    #[serde(serialize_with = "serialize_opt_js_f64")]
    pub mttr_sec: Option<f64>,
    /// Aggregated token counts and cache hit rate for this cycle.
    pub tokens: CycleTokens,
}

/// Session-wide token totals, cache hit ratio, and output tokens per edit.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionTokens {
    /// Sum of uncached input tokens across all cycles in the session.
    pub input: u64,
    /// Sum of cache-read tokens across all cycles in the session.
    pub cache_read: u64,
    /// Sum of generated output tokens across all cycles in the session.
    pub output: u64,
    /// Session-wide cache hit percentage (`cache_read / (input + cache_read) * 100`).
    #[serde(serialize_with = "serialize_js_f64")]
    pub cache_hit_pct: f64,
    /// Rounded ratio of output tokens per file edit (`None` when `total_edits == 0`).
    pub output_per_edit: Option<u64>,
}

/// Session-level 5-axis KPI summary aggregated across all cycles in a transcript.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSummary {
    /// Identifier of the analyzed session (folder UUID or parent dir name).
    pub session_id: String,
    /// Total number of user-prompt cycles found in the transcript.
    pub cycle_count: usize,
    /// Number of cycles whose user prompt was flagged as a redirect / course-correction.
    pub redirect_count: usize,
    /// Sum of active durations in seconds across all cycles.
    #[serde(serialize_with = "serialize_js_f64")]
    pub total_active_sec: f64,
    /// Mean Time to First Useful Feedback in seconds across all cycles (SLA <= 60 s).
    #[serde(serialize_with = "serialize_js_f64")]
    pub avg_ttff_sec: f64,
    /// Maximum `longest_silent_gap_sec` observed in any cycle (SLA <= 90 s).
    #[serde(serialize_with = "serialize_js_f64")]
    pub max_silent_gap_sec: f64,
    /// Mean Time to First Edit in seconds over cycles that performed at least one edit.
    #[serde(serialize_with = "serialize_opt_js_f64")]
    pub avg_time_to_first_edit_sec: Option<f64>,
    /// Mean of per-cycle `first3_parallelism` scores (target >= 2.0).
    #[serde(serialize_with = "serialize_js_f64")]
    pub avg_first3_parallelism: f64,
    /// Rounded mean read-efficiency percentage across cycles (`100` if no cycles).
    pub avg_read_efficiency_pct: u32,
    /// Total file-editing tool calls across the session.
    pub total_edits: usize,
    /// Total tool invocations across the session.
    pub total_tools: usize,
    /// Total detected failure events across the session.
    pub failure_count: usize,
    /// Number of failures followed by a recognized recovery step before cycle end.
    pub recovered_count: usize,
    /// Mean Time To Recovery in seconds across all recovered failures (target <= 45 s).
    #[serde(serialize_with = "serialize_opt_js_f64")]
    pub mttr_sec: Option<f64>,
    /// Mean `PLANNER_RESPONSE` steps taken per recovered failure.
    #[serde(serialize_with = "serialize_opt_js_f64")]
    pub avg_recovery_steps: Option<f64>,
    /// Rounded mean prompt leverage score (0..=100, target >= 70) across cycles.
    pub avg_prompt_leverage_score: u32,
    /// Aggregated token usage and cache hit metrics for the session.
    pub tokens: SessionTokens,
}

/// Aggregated understanding, execution, and failure metrics for one primary domain.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DomainStats {
    /// Engineering domain name from [`DOMAINS`].
    pub domain: String,
    /// Number of cycles whose `primary_domain` matched this domain.
    pub cycles: usize,
    /// Mean Time to First Useful Feedback in seconds for cycles in this domain.
    #[serde(serialize_with = "serialize_js_f64")]
    pub avg_ttff_sec: f64,
    /// Mean Time to First Edit in seconds across edit-producing cycles in this domain.
    #[serde(serialize_with = "serialize_opt_js_f64")]
    pub avg_time_to_first_edit_sec: Option<f64>,
    /// Mean active duration in seconds per cycle in this domain.
    #[serde(serialize_with = "serialize_js_f64")]
    pub avg_active_sec: f64,
    /// Total file edits performed in cycles attributed to this domain.
    pub edits: usize,
    /// Total tool calls invoked in cycles attributed to this domain.
    pub tools: usize,
    /// Total failure entries recorded in cycles attributed to this domain.
    pub failures: usize,
}

/// Actionable improvement recommendations split by agent behavior and user prompting.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Recommendations {
    /// Concrete workflow/tooling recommendations targeting agent execution and recovery.
    pub agent_tips: Vec<String>,
    /// Concrete prompt-engineering recommendations targeting user request clarity.
    pub user_tips: Vec<String>,
}

/// Coupling between agent execution velocity and topological structural coherence (`C_struct`).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoherenceCoupling {
    /// Structural coherence score before the session edits, if present in the diff payload.
    pub c_before: Option<f64>,
    /// Structural coherence score after the session edits, if present in the diff payload.
    pub c_after: Option<f64>,
    /// Signed change in structural coherence (`c_after - c_before`), rounded to 4 decimals.
    pub delta_c_struct: f64,
    /// Change in average graph walk cost across touched modules, rounded to 3 decimals.
    pub delta_walk_cost_touched: f64,
    /// Count of strongly connected component (SCC) dependency cycles after edits.
    pub scc_after: i64,
    /// Count of architectural DAG layer violations after edits.
    pub dag_after: i64,
    /// Number of modified modules reported by the coherence diff.
    pub touched_count: usize,
    /// Total file edits from [`SessionSummary::total_edits`] crossed with coherence.
    pub total_edits: usize,
    /// Session mean Time to First Edit in seconds from [`SessionSummary`].
    pub avg_time_to_first_edit_sec: Option<f64>,
    /// True when `delta_c_struct < -0.02`, indicating speed borrowed at the cost of decoherence.
    pub borrowed_speed_alert: bool,
    /// Human-readable French classification of the velocity/coherence coupling state.
    pub status: String,
    /// Standard project verdict (`"Progression (+)"`, `"Neutre (=)"`, or `"Régression (-)"`).
    pub verdict: String,
}

/// Complete single-session post-mortem report ready for JSON serialization or Markdown rendering.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PostmortemReport {
    /// Session-wide 5-axis KPI summary.
    pub summary: SessionSummary,
    /// Per-domain breakdown in order of first appearance among cycles.
    pub domain_breakdown: Vec<DomainStats>,
    /// Chronological telemetry for each analyzed user-prompt cycle.
    pub cycles: Vec<CycleReport>,
    /// Targeted agent and user improvement tips derived from session telemetry.
    pub recommendations: Recommendations,
    /// Optional topological coherence coupling when a coherence diff was supplied.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub coherence: Option<CoherenceCoupling>,
}

/// Multi-session aggregate KPIs computed across active sessions (`cycle_count > 0`).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryAggregate {
    /// Number of active sessions included in the aggregate.
    pub session_count: usize,
    /// Sum of cycles across all active sessions.
    pub total_cycles: usize,
    /// Unweighted mean of per-session `avg_ttff_sec` in seconds across active sessions.
    pub avg_ttff_sec: f64,
    /// Unweighted mean of per-session `avg_time_to_first_edit_sec` in seconds, if any.
    pub avg_time_to_first_edit_sec: Option<f64>,
    /// Unweighted mean of per-session `mttr_sec` in seconds, if any session recorded recoveries.
    pub avg_mttr_sec: Option<f64>,
    /// Domain breakdown recalculated across all cycles from all active sessions.
    pub domain_breakdown: Vec<DomainStats>,
}

/// Combined JSON payload emitted by `--history --json`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HistoryOutput {
    /// Multi-session aggregate KPIs and cumulative domain breakdown.
    pub agg: HistoryAggregate,
    /// Individual session reports included in the history window.
    pub reports: Vec<PostmortemReport>,
}

/// Rounds `val` to `digits` decimal places, normalizing `-0.0` to `0.0`.
fn round_to(val: f64, digits: u32) -> f64 {
    let factor = 10_f64.powi(digits as i32);
    let r = (val * factor).round() / factor;
    if r == -0.0 { 0.0 } else { r }
}

/// Formats `val` using JavaScript-like float formatting (no `.0` on whole numbers, max 4 decimals).
fn fmt_js_num(val: f64) -> String {
    if (val - val.round()).abs() < JS_INT_EPSILON {
        format!("{}", val.round() as i64)
    } else {
        let s = format!("{val:.*}", COHERENCE_DECIMALS as usize);
        s.trim_end_matches('0').trim_end_matches('.').to_owned()
    }
}

/// Unwraps JSON-stringified tool arguments emitted by compact AGY transcripts.
///
/// If `raw` is a JSON string whose trimmed text looks like a quoted string (`"..."`) or object
/// (`{...}`), parses one JSON layer and returns the inner [`Value`]; otherwise returns a clone of
/// `raw` unchanged (including when inner JSON parsing fails).
pub fn unwrap_arg(raw: &Value) -> Value {
    let Some(s) = raw.as_str() else {
        return raw.clone();
    };
    let trimmed = s.trim();
    if (trimmed.starts_with('"') && trimmed.ends_with('"'))
        || (trimmed.starts_with('{') && trimmed.ends_with('}'))
    {
        serde_json::from_str(trimmed).unwrap_or_else(|_| raw.clone())
    } else {
        raw.clone()
    }
}

/// Replaces machine-local home directory prefixes in `text` with `~` for privacy-safe reports.
///
/// Rewrites both raw home-root segments and `file:` URI home-root segments up to the next `/`,
/// whitespace, or quote delimiter.
pub fn redact_local_paths(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i < bytes.len() {
        let file_home = ["file:", "///home/"].concat();
        let home_prefix = ["/", "home/"].concat();
        let has_file_prefix = text[i..].starts_with(&file_home);
        let has_home_prefix = text[i..].starts_with(&home_prefix);
        if has_file_prefix || has_home_prefix {
            let prefix_len = if has_file_prefix {
                file_home.len()
            } else {
                home_prefix.len()
            };
            let mut j = i + prefix_len;
            while j < bytes.len() {
                let b = bytes[j];
                if b == b'/' || b.is_ascii_whitespace() || b == b'"' || b == b'\'' || b == b'`' {
                    break;
                }
                j += 1;
            }
            if j > i + prefix_len {
                if has_file_prefix {
                    out.push_str("file:");
                    out.push_str("//~");
                } else {
                    out.push('~');
                }
                i = j;
                continue;
            }
        }
        let Some(ch) = text[i..].chars().next() else {
            break;
        };
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = y - i64::from(m <= 2);
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// Parses an ISO-8601 timestamp string into milliseconds since the Unix epoch.
///
/// Supports `T`/`t`/space separators, optional sub-second fractional digits (up to 9 digits),
/// `Z`/`z`, and `+HH:MM`/`-HH:MM` or `+HHMM`/`-HHMM` timezone offsets. Returns `None` on
/// malformed syntax or out-of-range fields (`month` outside `1..=12`, `day` outside `1..=31`,
/// `hour > 23`, `min > 59`, `sec > 60`). Note: per-month day counts (e.g. Feb 30) are not
/// rejected and roll forward via civil-calendar conversion.
pub fn parse_ts_ms(iso: &str) -> Option<f64> {
    let s = iso.trim();
    if s.len() < 19 {
        return None;
    }
    let bytes = s.as_bytes();
    if bytes[4] != b'-'
        || bytes[7] != b'-'
        || (bytes[10] != b'T' && bytes[10] != b't' && bytes[10] != b' ')
    {
        return None;
    }
    if bytes[13] != b':' || bytes[16] != b':' {
        return None;
    }
    let year: i64 = s[0..4].parse().ok()?;
    let month: i64 = s[5..7].parse().ok()?;
    let day: i64 = s[8..10].parse().ok()?;
    let hour: i64 = s[11..13].parse().ok()?;
    let min: i64 = s[14..16].parse().ok()?;
    let sec: i64 = s[17..19].parse().ok()?;
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) || hour > 23 || min > 59 || sec > 60 {
        return None;
    }

    let mut rest = &s[19..];
    let mut frac_ms = 0.0_f64;
    if let Some(after_dot) = rest.strip_prefix('.') {
        let digits_len = after_dot.bytes().take_while(|b| b.is_ascii_digit()).count();
        if digits_len > 0 {
            let frac_str = &after_dot[..digits_len.min(9)];
            let val: f64 = frac_str.parse().ok()?;
            frac_ms = val * MS_PER_SEC / 10_f64.powi(frac_str.len() as i32);
            rest = &after_dot[digits_len..];
        }
    }

    let mut tz_offset_sec: i64 = 0;
    if !rest.is_empty() && rest != "Z" && rest != "z" {
        let sign = if rest.starts_with('+') {
            1
        } else if rest.starts_with('-') {
            -1
        } else {
            return None;
        };
        let tz = &rest[1..];
        let (tzh, tzm): (i64, i64) = if tz.len() >= 5 && tz.as_bytes()[2] == b':' {
            (tz[0..2].parse().ok()?, tz[3..5].parse().ok()?)
        } else if tz.len() >= 4 {
            (tz[0..2].parse().ok()?, tz[2..4].parse().ok()?)
        } else {
            return None;
        };
        tz_offset_sec = sign * (tzh * 3600 + tzm * 60);
    }

    let days = days_from_civil(year, month, day);
    let epoch_sec = days * 86_400 + hour * 3600 + min * 60 + sec - tz_offset_sec;
    Some((epoch_sec as f64) * MS_PER_SEC + frac_ms)
}

fn extract_user_text(raw_content: &str) -> String {
    let lower = raw_content.to_ascii_lowercase();
    if let Some(start) = lower.find("<user_request>") {
        let after_open = start + "<user_request>".len();
        if let Some(rel_end) = lower[after_open..].find("</user_request>") {
            return raw_content[after_open..after_open + rel_end]
                .trim()
                .to_owned();
        }
    }
    raw_content.trim().to_owned()
}

fn has_segment_prefix_ci(haystack_lower: &str, patterns: &[&str]) -> bool {
    let hb = haystack_lower.as_bytes();
    for pat in patterns {
        let mut idx = 0;
        while let Some(found) = haystack_lower[idx..].find(pat) {
            let pos = idx + found;
            if pos == 0 || hb[pos - 1] == b'/' {
                return true;
            }
            idx = pos + 1;
        }
    }
    false
}

fn is_word_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

fn contains_word_ci(haystack_lower: &str, word: &str, require_end_boundary: bool) -> bool {
    let hb = haystack_lower.as_bytes();
    let wlen = word.len();
    let mut idx = 0;
    while let Some(found) = haystack_lower[idx..].find(word) {
        let pos = idx + found;
        let start_ok = pos == 0 || !is_word_byte(hb[pos - 1]);
        let end_pos = pos + wlen;
        let end_ok = !require_end_boundary || end_pos == hb.len() || !is_word_byte(hb[end_pos]);
        if start_ok && end_ok {
            return true;
        }
        idx = pos + 1;
    }
    false
}

fn matches_domain_prompt(domain: &str, text_lower: &str) -> bool {
    match domain {
        "UI/UX" => {
            ["ui", "ux", "hud", "menu", "bouton", "mobile", "modal"]
                .iter()
                .any(|w| contains_word_ci(text_lower, w, true))
                || contains_word_ci(text_lower, "sous-menu", true)
                || contains_word_ci(text_lower, "sous menu", true)
                || contains_word_ci(text_lower, "sousmenu", true)
                || contains_word_ci(text_lower, "escape", true)
                || contains_word_ci(text_lower, "transparen", false)
                || contains_word_ci(text_lower, "opacit", false)
                || contains_word_ci(text_lower, "player", true)
                || text_lower.contains("replay bar")
                || text_lower.contains("replaybar")
        }
        "RENDERER" => [
            "shader", "glsl", "webgl", "shadow", "ombre", "bloom", "gi", "ao", "eau", "water",
            "msaa", "fxaa", "render", "postfx", "vram", "gpu",
        ]
        .iter()
        .any(|w| contains_word_ci(text_lower, w, true)),
        "GAMEPLAY" => [
            "gameplay",
            "physic",
            "obb",
            "hitbox",
            "boss",
            "collision",
            "camera",
            "caméra",
            "arwing",
            "roll",
            "lock",
            "homing",
        ]
        .iter()
        .any(|w| contains_word_ci(text_lower, w, true)),
        "AUDIO" => {
            ["audio", "bgm", "sfx", "midi", "dsp", "son", "sound"]
                .iter()
                .any(|w| contains_word_ci(text_lower, w, true))
                || contains_word_ci(text_lower, "latence audio", true)
        }
        "DESIGN" => {
            [
                "mockup",
                "token",
                "contrast",
                "wcag",
                "équilibr",
                "feasibility",
                "st4d",
            ]
            .iter()
            .any(|w| contains_word_ci(text_lower, w, true))
                || contains_word_ci(text_lower, "game design", true)
                || contains_word_ci(text_lower, "design system", true)
        }
        "CORE/TECH" => [
            "fsm",
            "commandbus",
            "settings",
            "store",
            "arch",
            "refactor",
            "core",
            "perf",
            "benchmark",
            "a/b",
            "memory",
            "gc",
            "post-mortem",
            "postmortem",
            "post mortem",
        ]
        .iter()
        .any(|w| contains_word_ci(text_lower, w, true)),
        "REPLAY/CLI" => {
            ["ibr2", "tui", "ksv", "checkpoint", "codec"]
                .iter()
                .any(|w| contains_word_ci(text_lower, w, true))
                || contains_word_ci(text_lower, "replay format", true)
        }
        "CI/INFRA/ADB" => {
            [
                "adb", "redmi", "brave", "ci/cd", "pr", "commit", "push", "github", "action",
                "deploy", "o2switch", "taskfile",
            ]
            .iter()
            .any(|w| contains_word_ci(text_lower, w, true))
                || contains_word_ci(text_lower, "pull request", true)
        }
        "DOCS" => [
            "doc",
            "vitepress",
            "diataxis",
            "diátaxis",
            "readme",
            "adr",
            "changelog",
        ]
        .iter()
        .any(|w| contains_word_ci(text_lower, w, true)),
        _ => false,
    }
}

/// Classifies a cycle's engineering domains from touched file paths and user prompt text.
///
/// Each matching file-path prefix rule adds `+3` and each matching keyword rule across
/// [`DOMAINS`] adds `+2`. Returns matched domain names sorted by descending score (tie-breaking
/// alphabetically), or `["CORE/TECH"]` when no rule matches.
pub fn classify_domains(file_paths: &[String], prompt_text: &str) -> Vec<String> {
    let mut scores: HashMap<&'static str, i32> = HashMap::new();
    let mut bump = |dom: &'static str, w: i32| {
        *scores.entry(dom).or_insert(0) += w;
    };

    for fp in file_paths {
        let low = fp.to_lowercase();
        if has_segment_prefix_ci(&low, &["src/ui/", "styles/", "index.html"]) {
            bump("UI/UX", DOMAIN_PATH_WEIGHT);
        }
        if has_segment_prefix_ci(&low, &["src/graphics/", "src/entities/"]) {
            bump("RENDERER", DOMAIN_PATH_WEIGHT);
        }
        if has_segment_prefix_ci(&low, &["src/gameplay/", "src/physics/"]) {
            bump("GAMEPLAY", DOMAIN_PATH_WEIGHT);
        }
        if has_segment_prefix_ci(&low, &["src/audio/", "bgm.html"]) {
            bump("AUDIO", DOMAIN_PATH_WEIGHT);
        }
        if has_segment_prefix_ci(
            &low,
            &["src/core/", "src/app/", "src/input/", "src/main.js"],
        ) {
            bump("CORE/TECH", DOMAIN_PATH_WEIGHT);
        }
        if has_segment_prefix_ci(&low, &["docs/design/", "scripts/st4d/"]) {
            bump("DESIGN", DOMAIN_PATH_WEIGHT);
        }
        if has_segment_prefix_ci(
            &low,
            &[
                "replays/",
                "scripts/inspect_ibr2",
                "scripts/lib/ibr2",
                "scripts/verify_replay",
                "scripts/verify_live_replay",
            ],
        ) {
            bump("REPLAY/CLI", DOMAIN_PATH_WEIGHT);
        }
        if has_segment_prefix_ci(
            &low,
            &[
                ".github/",
                "taskfile.yml",
                "scripts/adb",
                "scripts/build_prod",
                "scripts/deploy",
                "scripts/serve",
                "scripts/ci",
            ],
        ) {
            bump("CI/INFRA/ADB", DOMAIN_PATH_WEIGHT);
        }
        if has_segment_prefix_ci(&low, &["docs/", "readme.md", "gemini.md"]) {
            bump("DOCS", DOMAIN_PATH_WEIGHT);
        }
    }

    let prompt_low = prompt_text.to_lowercase();
    for &dom in &DOMAINS {
        if matches_domain_prompt(dom, &prompt_low) {
            bump(dom, DOMAIN_PROMPT_WEIGHT);
        }
    }

    if scores.is_empty() {
        return vec![DEFAULT_DOMAIN.to_owned()];
    }
    let mut pairs: Vec<(&'static str, i32)> = scores.into_iter().collect();
    pairs.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(b.0)));
    pairs.into_iter().map(|(d, _)| d.to_owned()).collect()
}

fn strip_code_fences(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find("```") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 3..];
        if let Some(end) = after.find("```") {
            out.push(' ');
            rest = &after[end + 3..];
        } else {
            out.push_str("```");
            rest = after;
            break;
        }
    }
    out.push_str(rest);
    out.trim().to_owned()
}

fn has_numbered_list(prose: &str) -> bool {
    for line in prose.lines() {
        let trimmed = line.trim_start();
        if trimmed.is_empty() {
            continue;
        }
        let b = trimmed.as_bytes();
        if (b[0] == b'-' || b[0] == b'*')
            && b.len() >= 3
            && b[1].is_ascii_whitespace()
            && !b[2].is_ascii_whitespace()
        {
            return true;
        }
        let digits = b.iter().take_while(|c| c.is_ascii_digit()).count();
        if digits > 0
            && digits + 2 < b.len()
            && (b[digits] == b'.' || b[digits] == b')')
            && b[digits + 1].is_ascii_whitespace()
            && !b[digits + 2].is_ascii_whitespace()
        {
            return true;
        }
    }
    false
}

fn has_ipv4_port(text: &str) -> bool {
    let bytes = text.as_bytes();
    for i in 0..bytes.len() {
        if !bytes[i].is_ascii_digit() {
            continue;
        }
        let mut pos = i;
        let mut ok = true;
        for dot in 0..4 {
            let start = pos;
            while pos < bytes.len() && bytes[pos].is_ascii_digit() {
                pos += 1;
            }
            let len = pos - start;
            if !(1..=3).contains(&len) {
                ok = false;
                break;
            }
            if dot < 3 {
                if pos >= bytes.len() || bytes[pos] != b'.' {
                    ok = false;
                    break;
                }
                pos += 1;
            }
        }
        if ok && pos + 1 < bytes.len() && bytes[pos] == b':' && bytes[pos + 1].is_ascii_digit() {
            return true;
        }
    }
    false
}

fn has_constraints_or_env(prose_lower: &str) -> bool {
    if has_ipv4_port(prose_lower) {
        return true;
    }
    if [
        "redmi", "mobile", "desktop", "brave", "haptiq", "défaut", "timeout", "preset",
    ]
    .iter()
    .any(|kw| prose_lower.contains(kw))
    {
        return true;
    }
    if prose_lower.contains("120hz") || prose_lower.contains("120 hz") {
        return true;
    }
    let has_sans = prose_lower
        .match_indices("sans")
        .any(|(idx, _)| prose_lower[idx + 4..].starts_with(char::is_whitespace));
    let has_par_defaut = prose_lower.contains("par défaut") || prose_lower.contains("par  défaut");
    has_sans || has_par_defaut
}

fn has_action_scope(prose_lower: &str) -> bool {
    for tok in [
        "commit",
        "push",
        "pr",
        "ci/cd",
        "label",
        "screenshot",
        "fix",
        "corrig",
        "vérifi",
        "test",
    ] {
        if contains_word_ci(prose_lower, tok, false) {
            return true;
        }
    }
    contains_word_ci(prose_lower, "go", true)
}

fn is_redirect_prompt(prose_lower: &str) -> bool {
    for pat in [
        "qu'est-ce que tu fais",
        "qu'est ce que tu fais",
        "qu’est-ce que tu fais",
        "qu’est ce que tu fais",
        "pourquoi ça prend",
        "trop long",
        "tu fais quoi",
        "il ne faut pas",
        "attends",
        "stop",
        "non,",
        "non ",
        "non!",
        "faux",
        "pas comme ça",
        "wrong",
        "why is this taking",
    ] {
        if prose_lower.contains(pat) {
            return true;
        }
    }
    false
}

/// Evaluates user prompt leverage (`20..=100`) and redirect status from prose and media count.
///
/// Strips fenced code blocks before inspecting signals: base `20` + visual (`+25`) +
/// numbered/bulleted list (`+20`) + explicit domain (`+15`) + constraints/env (`+10`) +
/// action scope (`+10`), capped at `100`.
pub fn score_user_prompt(prompt_text: &str, media_count: usize) -> PromptEval {
    let text = prompt_text.trim();
    let prose_only = strip_code_fences(text);
    let prose_lower = prose_only.to_lowercase();

    let has_visual = media_count > 0;
    let has_num = has_numbered_list(&prose_only);
    let has_dom = DOMAINS
        .iter()
        .any(|&d| matches_domain_prompt(d, &prose_lower));
    let has_env = has_constraints_or_env(&prose_lower);
    let has_act = has_action_scope(&prose_lower);

    let mut score: u32 = PROMPT_BASE_SCORE;
    if has_visual {
        score += PROMPT_VISUAL_WEIGHT;
    }
    if has_num {
        score += PROMPT_NUMBERED_LIST_WEIGHT;
    }
    if has_dom {
        score += PROMPT_DOMAIN_WEIGHT;
    }
    if has_env {
        score += PROMPT_ENV_WEIGHT;
    }
    if has_act {
        score += PROMPT_ACTION_WEIGHT;
    }
    let word_count = if prose_only.is_empty() {
        0
    } else {
        prose_only.split_whitespace().count()
    };
    PromptEval {
        score: score.min(PROMPT_MAX_SCORE),
        word_count,
        media_count,
        signals: PromptSignals {
            has_visual,
            has_numbered_list: has_num,
            has_explicit_domain: has_dom,
            has_constraints_or_env: has_env,
            has_action_scope: has_act,
        },
        is_redirect: is_redirect_prompt(&prose_lower),
    }
}

fn truncate_chars(s: &str, max_chars: usize) -> String {
    s.chars().take(max_chars).collect()
}

fn detect_failure_in_step(step: &Value) -> Option<(String, String)> {
    if step.get("source").and_then(Value::as_str) == Some("USER_EXPLICIT") {
        return None;
    }
    let txt = step.get("content").and_then(Value::as_str).unwrap_or("");
    if let Some(err) = step.get("error")
        && !err.is_null()
        && err != &Value::Bool(false)
        && err != &Value::String(String::new())
    {
        let s = match err {
            Value::String(v) => v.clone(),
            other => other.to_string(),
        };
        return Some((
            "tool_error".to_owned(),
            truncate_chars(&s, FAILURE_DETAIL_MAX_CHARS),
        ));
    }
    let low = txt.to_lowercase();
    if low.contains("encountered error in tool execution") {
        return Some((
            "tool_error".to_owned(),
            truncate_chars(txt, FAILURE_DETAIL_MAX_CHARS),
        ));
    }
    if low.contains("failed checks:") || has_nonzero_ci_fail(&low) {
        return Some(("ci_fail".to_owned(), "CI check failed".to_owned()));
    }
    if let Some(pos) = txt.find("Command exited with code ") {
        let after = &txt[pos + "Command exited with code ".len()..];
        let digits: String = after.chars().take_while(|c| c.is_ascii_digit()).collect();
        if let Ok(code) = digits.parse::<u32>()
            && code != 0
        {
            return Some(("cmd_fail".to_owned(), format!("exit code {code}")));
        }
    }
    if low.contains("failed to connect to")
        || txt.contains("ERR_MODULE_NOT_FOUND")
        || txt.contains("TypeError:")
        || txt.contains("AssertionError")
    {
        return Some((
            "cmd_fail".to_owned(),
            truncate_chars(txt, FAILURE_DETAIL_MAX_CHARS),
        ));
    }
    None
}

fn has_nonzero_ci_fail(low: &str) -> bool {
    let needle = "[fail] failed:";
    let mut idx = 0;
    while let Some(found) = low[idx..].find(needle) {
        let after = low[idx + found + needle.len()..].trim_start();
        if let Some(ch) = after.chars().next()
            && matches!(ch, '1'..='9')
        {
            return true;
        }
        idx += found + needle.len();
    }
    false
}

fn is_success_output(step: &Value) -> bool {
    let src = step.get("source").and_then(Value::as_str);
    let typ = step.get("type").and_then(Value::as_str);
    if src == Some("USER_EXPLICIT") || typ == Some("PLANNER_RESPONSE") {
        return false;
    }
    let txt = step.get("content").and_then(Value::as_str).unwrap_or("");
    if let Some(err) = step.get("error")
        && !err.is_null()
        && err != &Value::Bool(false)
        && err != &Value::String(String::new())
    {
        return false;
    }
    if txt.to_lowercase().contains("encountered error") {
        return false;
    }
    txt.contains("Command exited with code 0")
        || txt.contains("Made 1 replacement")
        || txt.contains("Created file")
        || txt.contains("[FAIL] Failed: 0")
        || txt.contains("[FAIL] Failed:  0")
        || has_applied_edit(txt)
}

fn has_applied_edit(txt: &str) -> bool {
    if let Some(pos) = txt.find("Applied ") {
        let after = &txt[pos + "Applied ".len()..];
        let digits = after.bytes().take_while(|b| b.is_ascii_digit()).count();
        if digits > 0 && after[digits..].starts_with(" edit") {
            return true;
        }
    }
    false
}

fn is_premature_full_qa(cmd: &str) -> bool {
    let bytes = cmd.as_bytes();
    let mut idx = 0;
    while let Some(found) = cmd[idx..].find("task") {
        let pos = idx + found;
        let start_ok = pos == 0 || !is_word_byte(bytes[pos - 1]);
        if start_ok {
            let after = cmd[pos + 4..].trim_start();
            for target in ["qa:fast", "qa", "verify", "test:unit"] {
                if let Some(rest) = after.strip_prefix(target) {
                    let end_ok = rest.is_empty() || !is_word_byte(rest.as_bytes()[0]);
                    if end_ok {
                        return true;
                    }
                }
            }
        }
        idx = pos + 4;
    }
    false
}

#[derive(Debug)]
struct CycleTracker {
    cycle_index: usize,
    started_at: String,
    start_ms: f64,
    start_ms_valid: bool,
    last_model_ms: f64,
    last_visible_ms: f64,
    first_visible_ms: Option<f64>,
    longest_silent_gap_sec: f64,
    visible_replies: usize,
    first_edit_ms: Option<f64>,
    edits: usize,
    total_tools: usize,
    planner_steps: usize,
    first3_tool_counts: Vec<usize>,
    pre_edit_reads: usize,
    pre_edit_full_reads: usize,
    pre_edit_sliced_reads: usize,
    full_reads: usize,
    sliced_reads: usize,
    pre_edit_commands: usize,
    premature_full_qa: bool,
    touched_paths: Vec<String>,
    failures: Vec<FailureEntry>,
    open_failure_idx: Option<usize>,
    input_tokens: u64,
    cache_read_tokens: u64,
    output_tokens: u64,
    prompt_text: String,
    prompt_eval: PromptEval,
    step_ms: f64,
}

impl CycleTracker {
    fn new(step: &Value, cycle_index: usize) -> Self {
        let raw_content = step.get("content").and_then(Value::as_str).unwrap_or("");
        let prompt_text = extract_user_text(raw_content);
        let media_count = step
            .get("media")
            .and_then(Value::as_array)
            .map_or(0, Vec::len);
        let started_at = step
            .get("created_at")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned();
        let parsed_start = parse_ts_ms(&started_at);
        let start_ms = parsed_start.unwrap_or(0.0);
        let prompt_eval = score_user_prompt(&prompt_text, media_count);
        Self {
            cycle_index,
            started_at,
            start_ms,
            start_ms_valid: parsed_start.is_some(),
            last_model_ms: start_ms,
            last_visible_ms: start_ms,
            first_visible_ms: None,
            longest_silent_gap_sec: 0.0,
            visible_replies: 0,
            first_edit_ms: None,
            edits: 0,
            total_tools: 0,
            planner_steps: 0,
            first3_tool_counts: Vec::new(),
            pre_edit_reads: 0,
            pre_edit_full_reads: 0,
            pre_edit_sliced_reads: 0,
            full_reads: 0,
            sliced_reads: 0,
            pre_edit_commands: 0,
            premature_full_qa: false,
            touched_paths: Vec::new(),
            failures: Vec::new(),
            open_failure_idx: None,
            input_tokens: 0,
            cache_read_tokens: 0,
            output_tokens: 0,
            prompt_text,
            prompt_eval,
            step_ms: start_ms,
        }
    }

    fn inspect_tool_call(&mut self, tc: &Value) {
        let name = tc.get("name").and_then(Value::as_str).unwrap_or("");
        let args = tc.get("args");
        self.total_tools += 1;

        if let Some(arg_map) = args.and_then(Value::as_object) {
            if let Some(raw_p) = arg_map.get("Path").or_else(|| arg_map.get("path")) {
                let unwrapped = unwrap_arg(raw_p);
                if let Some(p) = unwrapped.as_str()
                    && !p.is_empty()
                {
                    self.touched_paths.push(redact_local_paths(p));
                }
            }
            if matches!(
                name,
                "edit_file" | "write_file" | "replace_symbol_source" | "add_field_to_model"
            ) {
                if self.first_edit_ms.is_none() {
                    self.first_edit_ms = Some(self.step_ms);
                }
                self.edits += 1;
            } else if name == "read_file" {
                let is_sliced =
                    arg_map.contains_key("StartLine") || arg_map.contains_key("EndLine");
                if self.first_edit_ms.is_none() {
                    self.pre_edit_reads += 1;
                    if is_sliced {
                        self.pre_edit_sliced_reads += 1;
                    } else {
                        self.pre_edit_full_reads += 1;
                    }
                }
                if is_sliced {
                    self.sliced_reads += 1;
                } else {
                    self.full_reads += 1;
                }
            } else if name == "run_command" && self.first_edit_ms.is_none() {
                self.pre_edit_commands += 1;
                if let Some(raw_cmd) = arg_map.get("CommandLine") {
                    let unwrapped = unwrap_arg(raw_cmd);
                    if let Some(cmd) = unwrapped.as_str()
                        && is_premature_full_qa(cmd)
                    {
                        self.premature_full_qa = true;
                    }
                }
            }
        } else if matches!(
            name,
            "edit_file" | "write_file" | "replace_symbol_source" | "add_field_to_model"
        ) {
            if self.first_edit_ms.is_none() {
                self.first_edit_ms = Some(self.step_ms);
            }
            self.edits += 1;
        }
    }

    fn process_step(&mut self, step: &Value) {
        let parsed_ts = step
            .get("created_at")
            .and_then(Value::as_str)
            .and_then(parse_ts_ms);
        let ts_ms = match parsed_ts {
            Some(ms) => {
                if !self.start_ms_valid {
                    self.start_ms = ms;
                    self.last_model_ms = ms;
                    self.last_visible_ms = ms;
                    self.start_ms_valid = true;
                }
                ms
            }
            None => self.last_model_ms,
        };
        self.step_ms = ts_ms;
        if ts_ms > self.last_model_ms {
            self.last_model_ms = ts_ms;
        }

        if step.get("type").and_then(Value::as_str) == Some("PLANNER_RESPONSE") {
            self.planner_steps += 1;
            self.input_tokens += step
                .get("input_tokens")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            self.cache_read_tokens += step
                .get("cache_read_tokens")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            self.output_tokens += step
                .get("output_tokens")
                .and_then(Value::as_u64)
                .unwrap_or(0);

            if let Some(tcs) = step.get("tool_calls").and_then(Value::as_array) {
                if self.first3_tool_counts.len() < FIRST_STEPS_PARALLEL_WINDOW && !tcs.is_empty() {
                    self.first3_tool_counts.push(tcs.len());
                }
                for tc in tcs {
                    self.inspect_tool_call(tc);
                }
            }

            if let Some(txt) = step.get("content").and_then(Value::as_str)
                && !txt.trim().is_empty()
            {
                let gap_sec = ((ts_ms - self.last_visible_ms) / MS_PER_SEC).max(0.0);
                if gap_sec > self.longest_silent_gap_sec {
                    self.longest_silent_gap_sec = gap_sec;
                }
                if self.first_visible_ms.is_none() {
                    self.first_visible_ms = Some(ts_ms);
                }
                self.last_visible_ms = ts_ms;
                self.visible_replies += 1;
            }
            if let Some(idx) = self.open_failure_idx {
                self.failures[idx].recovery_steps += 1;
            }
            return;
        }

        if let Some((kind, detail)) = detect_failure_in_step(step) {
            self.failures.push(FailureEntry {
                kind,
                detail: redact_local_paths(&detail),
                at_ms: ts_ms,
                recovery_sec: None,
                recovery_steps: 0,
            });
            self.open_failure_idx = Some(self.failures.len() - 1);
            return;
        }
        if let Some(idx) = self.open_failure_idx
            && is_success_output(step)
        {
            let rec_sec = round_to(
                ((ts_ms - self.failures[idx].at_ms) / MS_PER_SEC).max(0.0),
                SEC_DECIMALS,
            );
            self.failures[idx].recovery_sec = Some(rec_sec);
            self.open_failure_idx = None;
        }
    }

    fn finalize(self) -> CycleReport {
        let active_sec = ((self.last_model_ms - self.start_ms) / MS_PER_SEC).max(0.0);
        let ttff_sec = match self.first_visible_ms {
            Some(v) => ((v - self.start_ms) / MS_PER_SEC).max(0.0),
            None => active_sec,
        };
        let time_to_first_edit_sec = self
            .first_edit_ms
            .map(|e| round_to(((e - self.start_ms) / MS_PER_SEC).max(0.0), SEC_DECIMALS));
        let avg_first3_parallel = if self.first3_tool_counts.is_empty() {
            0.0
        } else {
            let sum: usize = self.first3_tool_counts.iter().sum();
            round_to(
                sum as f64 / self.first3_tool_counts.len() as f64,
                PARALLELISM_DECIMALS,
            )
        };
        let total_reads = self.full_reads + self.sliced_reads;
        let read_efficiency_pct = if total_reads > 0 {
            ((self.sliced_reads as f64 / total_reads as f64) * 100.0).round() as u32
        } else {
            DEFAULT_READ_EFFICIENCY_PCT
        };

        let mut anti_patterns = Vec::new();
        if self.premature_full_qa {
            anti_patterns.push("PREMATURE_FULL_QA".to_owned());
        }
        if self.pre_edit_full_reads >= EXCESSIVE_FULL_READS_THRESHOLD {
            anti_patterns.push("EXCESSIVE_FULL_READS".to_owned());
        }
        if self.first3_tool_counts.len() >= SERIAL_DISCOVERY_MIN_STEPS
            && avg_first3_parallel < SERIAL_DISCOVERY_MIN_PARALLELISM
        {
            anti_patterns.push("SERIAL_DISCOVERY".to_owned());
        }
        if ttff_sec > SILENT_GAP_SLA_SEC {
            anti_patterns.push("LONG_SILENCE_BEFORE_FEEDBACK".to_owned());
        }

        let domains = classify_domains(&self.touched_paths, &self.prompt_text);
        let primary_domain = domains
            .first()
            .cloned()
            .unwrap_or_else(|| DEFAULT_DOMAIN.to_owned());

        let recovered: Vec<f64> = self
            .failures
            .iter()
            .filter_map(|f| f.recovery_sec)
            .collect();
        let mttr_sec = if recovered.is_empty() {
            None
        } else {
            Some(round_to(
                recovered.iter().sum::<f64>() / recovered.len() as f64,
                SEC_DECIMALS,
            ))
        };

        let total_ctx = self.input_tokens + self.cache_read_tokens;
        let cache_hit_pct = if total_ctx > 0 {
            round_to(
                (self.cache_read_tokens as f64 / total_ctx as f64) * 100.0,
                SEC_DECIMALS,
            )
        } else {
            0.0
        };

        let preview_clean: String = redact_local_paths(&self.prompt_text)
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");

        CycleReport {
            cycle_index: self.cycle_index,
            started_at: self.started_at,
            prompt_preview: truncate_chars(&preview_clean, PROMPT_PREVIEW_MAX_CHARS),
            prompt_eval: self.prompt_eval,
            primary_domain,
            domains,
            active_sec: round_to(active_sec, SEC_DECIMALS),
            ttff_sec: round_to(ttff_sec, SEC_DECIMALS),
            longest_silent_gap_sec: round_to(self.longest_silent_gap_sec, SEC_DECIMALS),
            visible_replies: self.visible_replies,
            time_to_first_edit_sec,
            edits: self.edits,
            total_tools: self.total_tools,
            planner_steps: self.planner_steps,
            pre_edit_reads: self.pre_edit_reads,
            pre_edit_full_reads: self.pre_edit_full_reads,
            pre_edit_sliced_reads: self.pre_edit_sliced_reads,
            pre_edit_commands: self.pre_edit_commands,
            first3_parallelism: avg_first3_parallel,
            read_efficiency_pct,
            anti_patterns,
            failures: self.failures,
            mttr_sec,
            tokens: CycleTokens {
                input: self.input_tokens,
                cache_read: self.cache_read_tokens,
                output: self.output_tokens,
                cache_hit_pct,
            },
        }
    }
}

fn aggregate_by_domain(cycles: &[CycleReport]) -> Vec<DomainStats> {
    struct Bucket {
        cycles: usize,
        ttff_sum: f64,
        edit_cycles: usize,
        ttfe_sum: f64,
        active_sum: f64,
        edits: usize,
        tools: usize,
        failures: usize,
    }
    let mut order: Vec<String> = Vec::new();
    let mut map: BTreeMap<String, Bucket> = BTreeMap::new();

    for c in cycles {
        let entry = map.entry(c.primary_domain.clone()).or_insert_with(|| {
            order.push(c.primary_domain.clone());
            Bucket {
                cycles: 0,
                ttff_sum: 0.0,
                edit_cycles: 0,
                ttfe_sum: 0.0,
                active_sum: 0.0,
                edits: 0,
                tools: 0,
                failures: 0,
            }
        });
        entry.cycles += 1;
        entry.ttff_sum += c.ttff_sec;
        entry.active_sum += c.active_sec;
        entry.edits += c.edits;
        entry.tools += c.total_tools;
        entry.failures += c.failures.len();
        if let Some(ttfe) = c.time_to_first_edit_sec {
            entry.edit_cycles += 1;
            entry.ttfe_sum += ttfe;
        }
    }

    order
        .into_iter()
        .filter_map(|dom| {
            let b = map.get(&dom)?;
            Some(DomainStats {
                domain: dom,
                cycles: b.cycles,
                avg_ttff_sec: round_to(b.ttff_sum / b.cycles as f64, SEC_DECIMALS),
                avg_time_to_first_edit_sec: if b.edit_cycles > 0 {
                    Some(round_to(b.ttfe_sum / b.edit_cycles as f64, SEC_DECIMALS))
                } else {
                    None
                },
                avg_active_sec: round_to(b.active_sum / b.cycles as f64, SEC_DECIMALS),
                edits: b.edits,
                tools: b.tools,
                failures: b.failures,
            })
        })
        .collect()
}

fn avg_of(vals: &[f64], digits: u32) -> Option<f64> {
    if vals.is_empty() {
        return None;
    }
    let sum: f64 = vals.iter().sum();
    Some(round_to(sum / vals.len() as f64, digits))
}

fn build_session_summary(session_id: &str, cycles: &[CycleReport]) -> SessionSummary {
    let edit_times: Vec<f64> = cycles
        .iter()
        .filter_map(|c| c.time_to_first_edit_sec)
        .collect();
    let all_failures: Vec<&FailureEntry> = cycles.iter().flat_map(|c| &c.failures).collect();
    let recovered: Vec<&FailureEntry> = all_failures
        .iter()
        .copied()
        .filter(|f| f.recovery_sec.is_some())
        .collect();

    let total_in: u64 = cycles.iter().map(|c| c.tokens.input).sum();
    let total_cache: u64 = cycles.iter().map(|c| c.tokens.cache_read).sum();
    let total_out: u64 = cycles.iter().map(|c| c.tokens.output).sum();
    let total_edits: usize = cycles.iter().map(|c| c.edits).sum();

    let ttff_vals: Vec<f64> = cycles.iter().map(|c| c.ttff_sec).collect();
    let par_vals: Vec<f64> = cycles.iter().map(|c| c.first3_parallelism).collect();
    let read_vals: Vec<f64> = cycles
        .iter()
        .map(|c| f64::from(c.read_efficiency_pct))
        .collect();
    let score_vals: Vec<f64> = cycles
        .iter()
        .map(|c| f64::from(c.prompt_eval.score))
        .collect();
    let rec_secs: Vec<f64> = recovered.iter().filter_map(|f| f.recovery_sec).collect();
    let rec_steps: Vec<f64> = recovered.iter().map(|f| f.recovery_steps as f64).collect();

    let max_silent_gap_sec = cycles
        .iter()
        .map(|c| c.longest_silent_gap_sec)
        .fold(0.0_f64, f64::max);

    let total_ctx = total_in + total_cache;
    let cache_hit_pct = if total_ctx > 0 {
        round_to(
            (total_cache as f64 / total_ctx as f64) * 100.0,
            SEC_DECIMALS,
        )
    } else {
        0.0
    };

    SessionSummary {
        session_id: session_id.to_owned(),
        cycle_count: cycles.len(),
        redirect_count: cycles.iter().filter(|c| c.prompt_eval.is_redirect).count(),
        total_active_sec: round_to(cycles.iter().map(|c| c.active_sec).sum(), SEC_DECIMALS),
        avg_ttff_sec: avg_of(&ttff_vals, SEC_DECIMALS).unwrap_or(0.0),
        max_silent_gap_sec: round_to(max_silent_gap_sec, SEC_DECIMALS),
        avg_time_to_first_edit_sec: avg_of(&edit_times, SEC_DECIMALS),
        avg_first3_parallelism: avg_of(&par_vals, PARALLELISM_DECIMALS).unwrap_or(0.0),
        avg_read_efficiency_pct: avg_of(&read_vals, 0)
            .map_or(DEFAULT_READ_EFFICIENCY_PCT, |v| v as u32),
        total_edits,
        total_tools: cycles.iter().map(|c| c.total_tools).sum(),
        failure_count: all_failures.len(),
        recovered_count: recovered.len(),
        mttr_sec: avg_of(&rec_secs, SEC_DECIMALS),
        avg_recovery_steps: avg_of(&rec_steps, SEC_DECIMALS),
        avg_prompt_leverage_score: avg_of(&score_vals, 0).map_or(0, |v| v as u32),
        tokens: SessionTokens {
            input: total_in,
            cache_read: total_cache,
            output: total_out,
            cache_hit_pct,
            output_per_edit: if total_edits > 0 {
                Some((total_out as f64 / total_edits as f64).round() as u64)
            } else {
                None
            },
        },
    }
}

fn build_recommendations(summary: &SessionSummary, cycles: &[CycleReport]) -> Recommendations {
    let mut agent_tips = Vec::new();
    let mut user_tips = Vec::new();

    let has_anti = |name: &str| {
        cycles
            .iter()
            .any(|c| c.anti_patterns.iter().any(|a| a == name))
    };

    if has_anti("PREMATURE_FULL_QA") {
        agent_tips.push(
            "Ne jamais lancer `task qa:fast` / `task verify` complet avant le 1er edit : cibler `node --test <fichier>` (< 2 s) en boucle interne.".to_owned(),
        );
    }
    if has_anti("EXCESSIVE_FULL_READS") {
        agent_tips.push(
            "Remplacer les lectures complètes de gros fichiers (`read_file` sans bornes) par `rg -n` + tranches `StartLine/EndLine` (cible ≥ 60 % lectures ciblées).".to_owned(),
        );
    }
    if summary.max_silent_gap_sec > SILENT_GAP_SLA_SEC {
        agent_tips.push(format!(
            "SLA Feedback dépassé (silence max {}s > {SILENT_GAP_SLA_SEC}s) : envoyer un point d’étape factuel dès 45–60 s avant de lancer un job long.",
            fmt_js_num(summary.max_silent_gap_sec)
        ));
    }
    if let Some(mttr) = summary.mttr_sec
        && mttr > MTTR_SLA_SEC
    {
        agent_tips.push(format!(
            "MTTR élevé ({}s) : vérifier la signature exacte des helpers (`rg` 1 s) avant d’exécuter des sondes CDP/ADB.",
            fmt_js_num(mttr)
        ));
    }
    if agent_tips.is_empty() {
        agent_tips
            .push("Cadence, parallélisme et récupération dans les cibles optimales.".to_owned());
    }

    let missing_visual = cycles.iter().any(|c| !c.prompt_eval.signals.has_visual);
    let missing_scope = cycles
        .iter()
        .any(|c| !c.prompt_eval.signals.has_action_scope);
    let missing_env = cycles
        .iter()
        .any(|c| !c.prompt_eval.signals.has_constraints_or_env);

    if missing_visual
        && cycles
            .iter()
            .any(|c| c.primary_domain == "UI/UX" || c.primary_domain == "RENDERER")
    {
        user_tips.push(
            "Joindre 1 capture annotée (flèches/zones rouges) dès le 1er message UI/3D — réduit drastiquement le temps de diagnostic.".to_owned(),
        );
    }
    if missing_env {
        user_tips.push(
            "Préciser dès le prompt initial les contraintes terrain (ex. `Redmi ADB IP:PORT`, `haptics OFF`, viewport cible, preset `MINIMAL`/`HIGH`).".to_owned(),
        );
    }
    if missing_scope {
        user_tips.push(
            "Indiquer le niveau d’autonomie voulu en 1 ligne (ex. `diag seul`, `code + tests ciblés`, ou `code + commits SoC + PR + suivi CI`).".to_owned(),
        );
    }
    user_tips.push(
        "Mentionner le domaine (`[UI/UX]`, `[RENDERER]`, `[GAMEPLAY]`, `[CORE]`, `[ADB]`) + critère de sortie mesurable pour couper la phase d’exploration à < 30 s.".to_owned(),
    );

    Recommendations {
        agent_tips,
        user_tips,
    }
}

/// Couples session velocity metrics with an optional topological coherence diff payload.
///
/// Extracts `C_struct`, `Cycles_SCC`, `DAG_Violations`, `deltaCStruct`, `deltaWalkCostTouched`,
/// and `touchedCount` from `coherence_diff`. Flags `borrowed_speed_alert` when
/// `delta_c_struct < -0.02`, reports `"Progression (+)"` when `> 0.005`, and `"Neutre (=)"`
/// otherwise. Returns `None` if `coherence_diff` is `None`.
pub fn build_coherence_coupling(
    coherence_diff: Option<&Value>,
    summary: &SessionSummary,
) -> Option<CoherenceCoupling> {
    let diff = coherence_diff?;
    let mut c_before: Option<f64> = None;
    let mut c_after: Option<f64> = None;
    let mut c_delta: Option<f64> = None;
    let mut scc_after: i64 = 0;
    let mut dag_after: i64 = 0;

    if let Some(metrics) = diff.get("metrics").and_then(Value::as_array) {
        for m in metrics {
            match m.get("name").and_then(Value::as_str) {
                Some("C_struct") => {
                    c_before = m.get("before").and_then(Value::as_f64);
                    c_after = m.get("after").and_then(Value::as_f64);
                    c_delta = m.get("delta").and_then(Value::as_f64);
                }
                Some("Cycles_SCC") => {
                    scc_after = m.get("after").and_then(Value::as_i64).unwrap_or(0);
                }
                Some("DAG_Violations") => {
                    dag_after = m.get("after").and_then(Value::as_i64).unwrap_or(0);
                }
                _ => {}
            }
        }
    }

    let delta_c_struct = round_to(
        diff.get("deltaCStruct")
            .and_then(Value::as_f64)
            .or(c_delta)
            .unwrap_or(0.0),
        COHERENCE_DECIMALS,
    );
    let delta_walk_cost_touched = round_to(
        diff.get("deltaWalkCostTouched")
            .and_then(Value::as_f64)
            .unwrap_or(0.0),
        WALK_COST_DECIMALS,
    );
    let touched_count = diff
        .get("touchedCount")
        .and_then(Value::as_u64)
        .unwrap_or(0) as usize;

    let borrowed_speed_alert = delta_c_struct < COHERENCE_REGRESSION_THRESHOLD;
    let (status, verdict) = if borrowed_speed_alert {
        ("vitesse empruntée à la décohérence", "Régression (-)")
    } else if delta_c_struct > COHERENCE_PROGRESSION_THRESHOLD {
        ("vélocité cohérente", "Progression (+)")
    } else {
        ("topologie stable", "Neutre (=)")
    };

    Some(CoherenceCoupling {
        c_before,
        c_after,
        delta_c_struct,
        delta_walk_cost_touched,
        scc_after,
        dag_after,
        touched_count,
        total_edits: summary.total_edits,
        avg_time_to_first_edit_sec: summary.avg_time_to_first_edit_sec,
        borrowed_speed_alert,
        status: status.to_owned(),
        verdict: verdict.to_owned(),
    })
}

/// Analyzes an Antigravity `transcript.jsonl` record slice into a 5-axis [`PostmortemReport`].
///
/// Splits `records` at each `source == "USER_EXPLICIT"` and `type == "USER_INPUT"` boundary,
/// ignoring non-object entries and events preceding the first user prompt. Optionally attaches
/// [`CoherenceCoupling`] and appends a decoherence tip when `delta_c_struct < -0.02`.
pub fn analyze_transcript(
    records: &[Value],
    session_id: &str,
    coherence_diff: Option<&Value>,
) -> PostmortemReport {
    let mut trackers: Vec<CycleTracker> = Vec::new();
    let mut current: Option<CycleTracker> = None;

    for step in records {
        if !step.is_object() {
            continue;
        }
        let src = step.get("source").and_then(Value::as_str);
        let typ = step.get("type").and_then(Value::as_str);
        if src == Some("USER_EXPLICIT") && typ == Some("USER_INPUT") {
            if let Some(prev) = current.take() {
                trackers.push(prev);
            }
            current = Some(CycleTracker::new(step, trackers.len() + 1));
            continue;
        }
        if let Some(cur) = current.as_mut() {
            cur.process_step(step);
        }
    }
    if let Some(last) = current.take() {
        trackers.push(last);
    }

    let cycles: Vec<CycleReport> = trackers.into_iter().map(CycleTracker::finalize).collect();
    let summary = build_session_summary(session_id, &cycles);
    let domain_breakdown = aggregate_by_domain(&cycles);
    let mut recommendations = build_recommendations(&summary, &cycles);
    let coherence = build_coherence_coupling(coherence_diff, &summary);

    if let Some(co) = &coherence
        && co.borrowed_speed_alert
    {
        recommendations.agent_tips.push(format!(
            "Alerte « vitesse empruntée à la décohérence » (ΔC_struct = {}) : lancer `task coherence:diff:svg` pour résorber les hubs `deg > 7` ou arêtes cross-paradigme ajoutées.",
            fmt_js_num(co.delta_c_struct)
        ));
    }

    PostmortemReport {
        summary,
        domain_breakdown,
        cycles,
        recommendations,
        coherence,
    }
}

/// Aggregates multiple [`PostmortemReport`] instances into a multi-session [`HistoryAggregate`].
///
/// Filters out empty sessions (`cycle_count == 0`) before computing unweighted per-session means
/// for `TTFF`, `TTFE`, and `MTTR` and recalculating cumulative [`DomainStats`] over all cycles.
pub fn aggregate_sessions(reports: &[PostmortemReport]) -> HistoryAggregate {
    let active: Vec<&PostmortemReport> = reports
        .iter()
        .filter(|r| r.summary.cycle_count > 0)
        .collect();
    let all_cycles: Vec<CycleReport> = active.iter().flat_map(|r| r.cycles.clone()).collect();
    let domain_breakdown = aggregate_by_domain(&all_cycles);

    let ttffs: Vec<f64> = active.iter().map(|r| r.summary.avg_ttff_sec).collect();
    let ttfes: Vec<f64> = active
        .iter()
        .filter_map(|r| r.summary.avg_time_to_first_edit_sec)
        .collect();
    let mttrs: Vec<f64> = active.iter().filter_map(|r| r.summary.mttr_sec).collect();

    HistoryAggregate {
        session_count: active.len(),
        total_cycles: all_cycles.len(),
        avg_ttff_sec: avg_of(&ttffs, SEC_DECIMALS).unwrap_or(0.0),
        avg_time_to_first_edit_sec: avg_of(&ttfes, SEC_DECIMALS),
        avg_mttr_sec: avg_of(&mttrs, SEC_DECIMALS),
        domain_breakdown,
    }
}

fn verdict(val: Option<f64>, good_threshold: f64, lower_is_better: bool) -> &'static str {
    let Some(v) = val else {
        return "Neutre (=)";
    };
    let ok = if lower_is_better {
        v <= good_threshold
    } else {
        v >= good_threshold
    };
    if ok {
        "Progression (+)"
    } else {
        "Régression (-)"
    }
}

/// Renders a single-session [`PostmortemReport`] as a French Markdown report.
///
/// Includes the 5-axis KPI table with direction/target verdicts (`TTFF <= 60 s`,
/// `max_silent_gap <= 90 s`, `TTFE <= 60 s`, `parallelism >= 2.0`, `read_efficiency >= 60%`,
/// `MTTR <= 45 s`, `redirects == 0`, `prompt_score >= 70`, `cache_hit >= 80%`), per-domain
/// stats, per-cycle chronology, agent/user tips, and optional topological coherence section.
pub fn format_postmortem_markdown(report: &PostmortemReport) -> String {
    let s = &report.summary;
    let mut lines = vec![
        format!("# Post-Mortem Efficacité Agent — Session `{}`", s.session_id),
        String::new(),
        "## 1. Synthèse KPI (5 axes)".to_owned(),
        String::new(),
        "| Métrique | Direction | Mesure | Cible | Verdict |".to_owned(),
        "| :--- | :---: | :---: | :---: | :---: |".to_owned(),
        format!(
            "| Temps avant 1er feedback utile (`TTFF` moyen) | ↓ | `{}s` | `≤ {TTFF_SLA_SEC}s` | **{}** |",
            fmt_js_num(s.avg_ttff_sec),
            verdict(Some(s.avg_ttff_sec), TTFF_SLA_SEC, true)
        ),
        format!(
            "| Plus long silence sans retour utilisateur | ↓ | `{}s` | `≤ {SILENT_GAP_SLA_SEC}s` | **{}** |",
            fmt_js_num(s.max_silent_gap_sec),
            verdict(Some(s.max_silent_gap_sec), SILENT_GAP_SLA_SEC, true)
        ),
        format!(
            "| Temps compréhension → 1er edit (`TTFE` moyen) | ↓ | `{}s` | `≤ {TTFE_SLA_SEC}s` | **{}** |",
            s.avg_time_to_first_edit_sec
                .map_or_else(|| "N/A".to_owned(), fmt_js_num),
            verdict(s.avg_time_to_first_edit_sec, TTFE_SLA_SEC, true)
        ),
        format!(
            "| Parallélisme démarrage (tools/step, 3 premiers tours) | ↑ | `{}` | `≥ {TARGET_FIRST3_PARALLELISM:.1}` | **{}** |",
            fmt_js_num(s.avg_first3_parallelism),
            verdict(Some(s.avg_first3_parallelism), TARGET_FIRST3_PARALLELISM, false)
        ),
        format!(
            "| Lectures ciblées vs fichiers entiers | ↑ | `{}%` | `≥ {TARGET_READ_EFFICIENCY_PCT}%` | **{}** |",
            s.avg_read_efficiency_pct,
            verdict(
                Some(f64::from(s.avg_read_efficiency_pct)),
                TARGET_READ_EFFICIENCY_PCT,
                false
            )
        ),
        format!(
            "| Vitesse récupération après incident (`MTTR`) | ↓ | `{}` ({}/{} récup., `{}` tours) | `≤ {MTTR_SLA_SEC}s` | **{}** |",
            s.mttr_sec
                .map_or_else(|| "N/A".to_owned(), |v| format!("{}s", fmt_js_num(v))),
            s.recovered_count,
            s.failure_count,
            s.avg_recovery_steps
                .map_or_else(|| "N/A".to_owned(), fmt_js_num),
            verdict(s.mttr_sec, MTTR_SLA_SEC, true)
        ),
        format!(
            "| Recadrages utilisateur détectés | ↓ | `{}` | `{TARGET_REDIRECT_COUNT}` | **{}** |",
            s.redirect_count,
            verdict(Some(s.redirect_count as f64), TARGET_REDIRECT_COUNT, true)
        ),
        format!(
            "| Score levier des prompts utilisateur | ↑ | `{}/100` | `≥ {TARGET_PROMPT_LEVERAGE_SCORE}` | **{}** |",
            s.avg_prompt_leverage_score,
            verdict(
                Some(f64::from(s.avg_prompt_leverage_score)),
                TARGET_PROMPT_LEVERAGE_SCORE,
                false
            )
        ),
        format!(
            "| Taux de cache prompt (efficience tokens) | ↑ | `{}%` (`{}` out / `{}` edits) | `≥ {TARGET_CACHE_HIT_PCT}%` | **{}** |",
            fmt_js_num(s.tokens.cache_hit_pct),
            s.tokens.output,
            s.total_edits,
            verdict(Some(s.tokens.cache_hit_pct), TARGET_CACHE_HIT_PCT, false)
        ),
        String::new(),
        "## 2. Temps de compréhension & exécution par domaine".to_owned(),
        String::new(),
        "| Domaine | Cycles | TTFF moy. (↓) | 1er Edit moy. (↓) | Temps actif moy. (↓) | Edits | Tools | Incidents (↓) |".to_owned(),
        "| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |".to_owned(),
    ];

    for d in &report.domain_breakdown {
        let ttfe = d
            .avg_time_to_first_edit_sec
            .map_or_else(|| "—".to_owned(), |v| format!("`{}s`", fmt_js_num(v)));
        lines.push(format!(
            "| **{}** | {} | `{}s` | {} | `{}s` | {} | {} | {} |",
            d.domain,
            d.cycles,
            fmt_js_num(d.avg_ttff_sec),
            ttfe,
            fmt_js_num(d.avg_active_sec),
            d.edits,
            d.tools,
            d.failures
        ));
    }

    lines.extend([
        String::new(),
        "## 3. Chronologie par tour utilisateur (Démarrage, Feedback, Récupération)".to_owned(),
        String::new(),
        "| # | Domaine | TTFF (↓) | 1er Edit (↓) | Actif | Parallel | Reads (ciblés/pleins) | Incidents / MTTR | Prompt Score | Anti-patterns |".to_owned(),
        "| :-: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |".to_owned(),
    ]);

    for c in &report.cycles {
        let ttfe = c
            .time_to_first_edit_sec
            .map_or_else(|| "—".to_owned(), |v| format!("`{}s`", fmt_js_num(v)));
        let mttr = c
            .mttr_sec
            .map_or_else(|| "—".to_owned(), |v| format!("`{}s`", fmt_js_num(v)));
        let redir = if c.prompt_eval.is_redirect {
            " ⚠"
        } else {
            ""
        };
        let anti = if c.anti_patterns.is_empty() {
            "—".to_owned()
        } else {
            c.anti_patterns.join(", ")
        };
        lines.push(format!(
            "| {} | {} | `{}s` | {} | `{}s` | {} | {}/{} | {} / {} | `{}`{} | {} |",
            c.cycle_index,
            c.primary_domain,
            fmt_js_num(c.ttff_sec),
            ttfe,
            fmt_js_num(c.active_sec),
            fmt_js_num(c.first3_parallelism),
            c.pre_edit_sliced_reads,
            c.pre_edit_full_reads,
            c.failures.len(),
            mttr,
            c.prompt_eval.score,
            redir,
            anti
        ));
    }

    lines.extend([
        String::new(),
        "## 4. Actions concrètes — Côté Agent".to_owned(),
    ]);
    for tip in &report.recommendations.agent_tips {
        lines.push(format!("- {tip}"));
    }
    lines.extend([
        String::new(),
        "## 5. Actions concrètes — Mieux prompter / requêter (Côté Utilisateur)".to_owned(),
    ]);
    for tip in &report.recommendations.user_tips {
        lines.push(format!("- {tip}"));
    }
    lines.push(String::new());

    if let Some(co) = &report.coherence {
        let sign = if co.delta_c_struct >= 0.0 { "+" } else { "" };
        let w_sign = if co.delta_walk_cost_touched >= 0.0 {
            "+"
        } else {
            ""
        };
        let c_before_s = co.c_before.map_or_else(|| "—".to_owned(), fmt_js_num);
        let c_after_s = co.c_after.map_or_else(|| "—".to_owned(), fmt_js_num);
        let scc_dag_verdict = if co.scc_after == 0 && co.dag_after == 0 {
            "Progression (+)"
        } else {
            "Régression (-)"
        };
        lines.extend([
            "## 6. Cohérence Topologique (Vélocité ↔ ΔC_struct)".to_owned(),
            String::new(),
            "| Métrique | Direction | Mesure | Verdict |".to_owned(),
            "| :--- | :---: | :---: | :---: |".to_owned(),
            format!(
                "| `C_struct` (Avant → Après) | ↑ | `{c_before_s} → {c_after_s}` (`{sign}{}`) | **{}** |",
                fmt_js_num(co.delta_c_struct),
                co.verdict
            ),
            format!(
                "| `ΔWalkCost_touched` (`{}` modules) | ↓ | `{w_sign}{}` | **{}** |",
                co.touched_count,
                fmt_js_num(co.delta_walk_cost_touched),
                verdict(
                    Some(co.delta_walk_cost_touched),
                    WALK_COST_REGRESSION_THRESHOLD,
                    true
                )
            ),
            format!(
                "| Cycles SCC / Fuites DAG | ↓ | `{}` SCC · `{}` DAG | **{}** |",
                co.scc_after, co.dag_after, scc_dag_verdict
            ),
            format!(
                "| Croisement Vélocité (`{}` edits) | — | **{}** | **{}** |",
                co.total_edits, co.status, co.verdict
            ),
            String::new(),
        ]);
        if co.borrowed_speed_alert {
            lines.push(format!(
                "> **Alerte** : vitesse empruntée à la décohérence (`ΔC_struct = {} < {COHERENCE_REGRESSION_THRESHOLD}`). Vérifier `task coherence:diff:svg` avant commit.",
                fmt_js_num(co.delta_c_struct)
            ));
            lines.push(String::new());
        }
    }

    lines.join("\n")
}

fn fmt_sec_md(val: Option<f64>) -> String {
    match val {
        Some(v) => format!("`{}s`", fmt_js_num(v)),
        None => "—".to_owned(),
    }
}

/// Renders a multi-session [`HistoryAggregate`] and its active [`PostmortemReport`] list as Markdown.
///
/// Inactive sessions (`cycle_count == 0`) are excluded from the session table, and session IDs are
/// abbreviated to their first 8 characters.
pub fn format_history_markdown(agg: &HistoryAggregate, reports: &[PostmortemReport]) -> String {
    let active: Vec<&PostmortemReport> = reports
        .iter()
        .filter(|r| r.summary.cycle_count > 0)
        .collect();
    let mut lines = vec![
        format!(
            "# Post-Mortem Multi-Sessions Iron Bastion ({} sessions · {} cycles)",
            agg.session_count, agg.total_cycles
        ),
        String::new(),
        format!("- **TTFF moyen global** : {} (↓)", fmt_sec_md(Some(agg.avg_ttff_sec))),
        format!(
            "- **Temps moyen vers 1er edit (TTFE)** : {} (↓)",
            fmt_sec_md(agg.avg_time_to_first_edit_sec)
        ),
        format!(
            "- **MTTR moyen (récupération incident)** : {} (↓)",
            fmt_sec_md(agg.avg_mttr_sec)
        ),
        String::new(),
        "## Profil de compréhension par domaine (cumulé)".to_owned(),
        String::new(),
        "| Domaine | Cycles | TTFF moy. (↓) | 1er Edit moy. (↓) | Actif moy. (↓) | Edits | Tools | Incidents |".to_owned(),
        "| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |".to_owned(),
    ];
    for d in &agg.domain_breakdown {
        lines.push(format!(
            "| **{}** | {} | {} | {} | {} | {} | {} | {} |",
            d.domain,
            d.cycles,
            fmt_sec_md(Some(d.avg_ttff_sec)),
            fmt_sec_md(d.avg_time_to_first_edit_sec),
            fmt_sec_md(Some(d.avg_active_sec)),
            d.edits,
            d.tools,
            d.failures
        ));
    }
    lines.extend([
        String::new(),
        "## Sessions analysées (plus récentes en premier)".to_owned(),
        String::new(),
        "| Session | Cycles | TTFF (↓) | Max Silence (↓) | 1er Edit (↓) | MTTR (↓) | Redirects (↓) | Prompt Score (↑) |".to_owned(),
        "| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |".to_owned(),
    ]);
    for r in active {
        let short_id: String = r
            .summary
            .session_id
            .chars()
            .take(SHORT_SESSION_ID_CHARS)
            .collect();
        lines.push(format!(
            "| `{}` | {} | {} | {} | {} | {} | {} | `{}/100` |",
            short_id,
            r.summary.cycle_count,
            fmt_sec_md(Some(r.summary.avg_ttff_sec)),
            fmt_sec_md(Some(r.summary.max_silent_gap_sec)),
            fmt_sec_md(r.summary.avg_time_to_first_edit_sec),
            fmt_sec_md(r.summary.mttr_sec),
            r.summary.redirect_count,
            r.summary.avg_prompt_leverage_score
        ));
    }
    lines.push(String::new());
    lines.join("\n")
}

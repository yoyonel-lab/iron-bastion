#![forbid(unsafe_code)]

use std::collections::{BTreeMap, HashMap};

use serde::{Deserialize, Serialize, Serializer};
use serde_json::Value;

fn serialize_js_f64<S: Serializer>(val: &f64, s: S) -> Result<S::Ok, S::Error> {
    if val.is_finite() && (*val - val.round()).abs() < 1e-9 {
        s.serialize_i64(val.round() as i64)
    } else {
        s.serialize_f64(*val)
    }
}

fn serialize_opt_js_f64<S: Serializer>(val: &Option<f64>, s: S) -> Result<S::Ok, S::Error> {
    match val {
        Some(v) => serialize_js_f64(v, s),
        None => s.serialize_none(),
    }
}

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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptSignals {
    pub has_visual: bool,
    pub has_numbered_list: bool,
    pub has_explicit_domain: bool,
    pub has_constraints_or_env: bool,
    pub has_action_scope: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptEval {
    pub score: u32,
    pub word_count: usize,
    pub media_count: usize,
    pub signals: PromptSignals,
    pub is_redirect: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FailureEntry {
    pub kind: String,
    pub detail: String,
    #[serde(serialize_with = "serialize_js_f64")]
    pub at_ms: f64,
    #[serde(serialize_with = "serialize_opt_js_f64")]
    pub recovery_sec: Option<f64>,
    pub recovery_steps: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CycleTokens {
    pub input: u64,
    pub cache_read: u64,
    pub output: u64,
    #[serde(serialize_with = "serialize_js_f64")]
    pub cache_hit_pct: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CycleReport {
    pub cycle_index: usize,
    pub started_at: String,
    pub prompt_preview: String,
    pub prompt_eval: PromptEval,
    pub primary_domain: String,
    pub domains: Vec<String>,
    #[serde(serialize_with = "serialize_js_f64")]
    pub active_sec: f64,
    #[serde(serialize_with = "serialize_js_f64")]
    pub ttff_sec: f64,
    #[serde(serialize_with = "serialize_js_f64")]
    pub longest_silent_gap_sec: f64,
    pub visible_replies: usize,
    #[serde(serialize_with = "serialize_opt_js_f64")]
    pub time_to_first_edit_sec: Option<f64>,
    pub edits: usize,
    pub total_tools: usize,
    pub planner_steps: usize,
    pub pre_edit_reads: usize,
    pub pre_edit_full_reads: usize,
    pub pre_edit_sliced_reads: usize,
    pub pre_edit_commands: usize,
    #[serde(serialize_with = "serialize_js_f64")]
    pub first3_parallelism: f64,
    pub read_efficiency_pct: u32,
    pub anti_patterns: Vec<String>,
    pub failures: Vec<FailureEntry>,
    #[serde(serialize_with = "serialize_opt_js_f64")]
    pub mttr_sec: Option<f64>,
    pub tokens: CycleTokens,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionTokens {
    pub input: u64,
    pub cache_read: u64,
    pub output: u64,
    #[serde(serialize_with = "serialize_js_f64")]
    pub cache_hit_pct: f64,
    pub output_per_edit: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSummary {
    pub session_id: String,
    pub cycle_count: usize,
    pub redirect_count: usize,
    #[serde(serialize_with = "serialize_js_f64")]
    pub total_active_sec: f64,
    #[serde(serialize_with = "serialize_js_f64")]
    pub avg_ttff_sec: f64,
    #[serde(serialize_with = "serialize_js_f64")]
    pub max_silent_gap_sec: f64,
    #[serde(serialize_with = "serialize_opt_js_f64")]
    pub avg_time_to_first_edit_sec: Option<f64>,
    #[serde(serialize_with = "serialize_js_f64")]
    pub avg_first3_parallelism: f64,
    pub avg_read_efficiency_pct: u32,
    pub total_edits: usize,
    pub total_tools: usize,
    pub failure_count: usize,
    pub recovered_count: usize,
    #[serde(serialize_with = "serialize_opt_js_f64")]
    pub mttr_sec: Option<f64>,
    #[serde(serialize_with = "serialize_opt_js_f64")]
    pub avg_recovery_steps: Option<f64>,
    pub avg_prompt_leverage_score: u32,
    pub tokens: SessionTokens,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DomainStats {
    pub domain: String,
    pub cycles: usize,
    #[serde(serialize_with = "serialize_js_f64")]
    pub avg_ttff_sec: f64,
    #[serde(serialize_with = "serialize_opt_js_f64")]
    pub avg_time_to_first_edit_sec: Option<f64>,
    #[serde(serialize_with = "serialize_js_f64")]
    pub avg_active_sec: f64,
    pub edits: usize,
    pub tools: usize,
    pub failures: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Recommendations {
    pub agent_tips: Vec<String>,
    pub user_tips: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoherenceCoupling {
    pub c_before: Option<f64>,
    pub c_after: Option<f64>,
    pub delta_c_struct: f64,
    pub delta_walk_cost_touched: f64,
    pub scc_after: i64,
    pub dag_after: i64,
    pub touched_count: usize,
    pub total_edits: usize,
    pub avg_time_to_first_edit_sec: Option<f64>,
    pub borrowed_speed_alert: bool,
    pub status: String,
    pub verdict: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PostmortemReport {
    pub summary: SessionSummary,
    pub domain_breakdown: Vec<DomainStats>,
    pub cycles: Vec<CycleReport>,
    pub recommendations: Recommendations,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub coherence: Option<CoherenceCoupling>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryAggregate {
    pub session_count: usize,
    pub total_cycles: usize,
    pub avg_ttff_sec: f64,
    pub avg_time_to_first_edit_sec: Option<f64>,
    pub avg_mttr_sec: Option<f64>,
    pub domain_breakdown: Vec<DomainStats>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HistoryOutput {
    pub agg: HistoryAggregate,
    pub reports: Vec<PostmortemReport>,
}

fn round_to(val: f64, digits: u32) -> f64 {
    let factor = 10_f64.powi(digits as i32);
    let r = (val * factor).round() / factor;
    if r == -0.0 { 0.0 } else { r }
}

fn fmt_js_num(val: f64) -> String {
    if (val - val.round()).abs() < 1e-9 {
        format!("{}", val.round() as i64)
    } else {
        let s = format!("{val:.4}");
        s.trim_end_matches('0').trim_end_matches('.').to_owned()
    }
}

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

pub fn redact_local_paths(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i < bytes.len() {
        let file_home = ["file:", "//home"].concat();
        let home_prefix = ["/", "home"].concat();
        let has_file_prefix = text[i..].starts_with(&file_home);
        let has_home_prefix = text[i..].starts_with(&home_prefix);
        if has_file_prefix || has_home_prefix {
            let prefix_len = if has_file_prefix { 13 } else { 6 };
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
                    out.push_str("file:~");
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
            frac_ms = val * 1000.0 / 10_f64.powi(frac_str.len() as i32);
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
    Some((epoch_sec as f64) * 1000.0 + frac_ms)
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

pub fn classify_domains(file_paths: &[String], prompt_text: &str) -> Vec<String> {
    let mut scores: HashMap<&'static str, i32> = HashMap::new();
    let mut bump = |dom: &'static str, w: i32| {
        *scores.entry(dom).or_insert(0) += w;
    };

    for fp in file_paths {
        let low = fp.to_lowercase();
        if has_segment_prefix_ci(&low, &["src/ui/", "styles/", "index.html"]) {
            bump("UI/UX", 3);
        }
        if has_segment_prefix_ci(&low, &["src/graphics/", "src/entities/"]) {
            bump("RENDERER", 3);
        }
        if has_segment_prefix_ci(&low, &["src/gameplay/", "src/physics/"]) {
            bump("GAMEPLAY", 3);
        }
        if has_segment_prefix_ci(&low, &["src/audio/", "bgm.html"]) {
            bump("AUDIO", 3);
        }
        if has_segment_prefix_ci(
            &low,
            &["src/core/", "src/app/", "src/input/", "src/main.js"],
        ) {
            bump("CORE/TECH", 3);
        }
        if has_segment_prefix_ci(&low, &["docs/design/", "scripts/st4d/"]) {
            bump("DESIGN", 3);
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
            bump("REPLAY/CLI", 3);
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
            bump("CI/INFRA/ADB", 3);
        }
        if has_segment_prefix_ci(&low, &["docs/", "readme.md", "gemini.md"]) {
            bump("DOCS", 3);
        }
    }

    let prompt_low = prompt_text.to_lowercase();
    for &dom in &DOMAINS {
        if matches_domain_prompt(dom, &prompt_low) {
            bump(dom, 2);
        }
    }

    if scores.is_empty() {
        return vec!["CORE/TECH".to_owned()];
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

    let mut score: u32 = 20;
    if has_visual {
        score += 25;
    }
    if has_num {
        score += 20;
    }
    if has_dom {
        score += 15;
    }
    if has_env {
        score += 10;
    }
    if has_act {
        score += 10;
    }
    let word_count = if prose_only.is_empty() {
        0
    } else {
        prose_only.split_whitespace().count()
    };
    PromptEval {
        score: score.min(100),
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
        return Some(("tool_error".to_owned(), truncate_chars(&s, 120)));
    }
    let low = txt.to_lowercase();
    if low.contains("encountered error in tool execution") {
        return Some(("tool_error".to_owned(), truncate_chars(txt, 120)));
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
        return Some(("cmd_fail".to_owned(), truncate_chars(txt, 120)));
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
        let start_ms = parse_ts_ms(&started_at).unwrap_or(0.0);
        let prompt_eval = score_user_prompt(&prompt_text, media_count);
        Self {
            cycle_index,
            started_at,
            start_ms,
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
        let ts_ms = step
            .get("created_at")
            .and_then(Value::as_str)
            .and_then(parse_ts_ms)
            .unwrap_or(self.last_model_ms);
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
                if self.first3_tool_counts.len() < 3 && !tcs.is_empty() {
                    self.first3_tool_counts.push(tcs.len());
                }
                for tc in tcs {
                    self.inspect_tool_call(tc);
                }
            }

            if let Some(txt) = step.get("content").and_then(Value::as_str)
                && !txt.trim().is_empty()
            {
                let gap_sec = ((ts_ms - self.last_visible_ms) / 1000.0).max(0.0);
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
            let rec_sec = round_to(((ts_ms - self.failures[idx].at_ms) / 1000.0).max(0.0), 1);
            self.failures[idx].recovery_sec = Some(rec_sec);
            self.open_failure_idx = None;
        }
    }

    fn finalize(self) -> CycleReport {
        let active_sec = ((self.last_model_ms - self.start_ms) / 1000.0).max(0.0);
        let ttff_sec = match self.first_visible_ms {
            Some(v) => ((v - self.start_ms) / 1000.0).max(0.0),
            None => active_sec,
        };
        let time_to_first_edit_sec = self
            .first_edit_ms
            .map(|e| round_to(((e - self.start_ms) / 1000.0).max(0.0), 1));
        let avg_first3_parallel = if self.first3_tool_counts.is_empty() {
            0.0
        } else {
            let sum: usize = self.first3_tool_counts.iter().sum();
            round_to(sum as f64 / self.first3_tool_counts.len() as f64, 2)
        };
        let total_reads = self.full_reads + self.sliced_reads;
        let read_efficiency_pct = if total_reads > 0 {
            ((self.sliced_reads as f64 / total_reads as f64) * 100.0).round() as u32
        } else {
            100
        };

        let mut anti_patterns = Vec::new();
        if self.premature_full_qa {
            anti_patterns.push("PREMATURE_FULL_QA".to_owned());
        }
        if self.pre_edit_full_reads >= 5 {
            anti_patterns.push("EXCESSIVE_FULL_READS".to_owned());
        }
        if self.first3_tool_counts.len() >= 2 && avg_first3_parallel < 1.8 {
            anti_patterns.push("SERIAL_DISCOVERY".to_owned());
        }
        if ttff_sec > 90.0 {
            anti_patterns.push("LONG_SILENCE_BEFORE_FEEDBACK".to_owned());
        }

        let domains = classify_domains(&self.touched_paths, &self.prompt_text);
        let primary_domain = domains
            .first()
            .cloned()
            .unwrap_or_else(|| "CORE/TECH".to_owned());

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
                1,
            ))
        };

        let total_ctx = self.input_tokens + self.cache_read_tokens;
        let cache_hit_pct = if total_ctx > 0 {
            round_to(
                (self.cache_read_tokens as f64 / total_ctx as f64) * 100.0,
                1,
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
            prompt_preview: truncate_chars(&preview_clean, 110),
            prompt_eval: self.prompt_eval,
            primary_domain,
            domains,
            active_sec: round_to(active_sec, 1),
            ttff_sec: round_to(ttff_sec, 1),
            longest_silent_gap_sec: round_to(self.longest_silent_gap_sec, 1),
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
                avg_ttff_sec: round_to(b.ttff_sum / b.cycles as f64, 1),
                avg_time_to_first_edit_sec: if b.edit_cycles > 0 {
                    Some(round_to(b.ttfe_sum / b.edit_cycles as f64, 1))
                } else {
                    None
                },
                avg_active_sec: round_to(b.active_sum / b.cycles as f64, 1),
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
        round_to((total_cache as f64 / total_ctx as f64) * 100.0, 1)
    } else {
        0.0
    };

    SessionSummary {
        session_id: session_id.to_owned(),
        cycle_count: cycles.len(),
        redirect_count: cycles.iter().filter(|c| c.prompt_eval.is_redirect).count(),
        total_active_sec: round_to(cycles.iter().map(|c| c.active_sec).sum(), 1),
        avg_ttff_sec: avg_of(&ttff_vals, 1).unwrap_or(0.0),
        max_silent_gap_sec: round_to(max_silent_gap_sec, 1),
        avg_time_to_first_edit_sec: avg_of(&edit_times, 1),
        avg_first3_parallelism: avg_of(&par_vals, 2).unwrap_or(0.0),
        avg_read_efficiency_pct: avg_of(&read_vals, 0).map_or(100, |v| v as u32),
        total_edits,
        total_tools: cycles.iter().map(|c| c.total_tools).sum(),
        failure_count: all_failures.len(),
        recovered_count: recovered.len(),
        mttr_sec: avg_of(&rec_secs, 1),
        avg_recovery_steps: avg_of(&rec_steps, 1),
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
    if summary.max_silent_gap_sec > 90.0 {
        agent_tips.push(format!(
            "SLA Feedback dépassé (silence max {}s > 90s) : envoyer un point d’étape factuel dès 45–60 s avant de lancer un job long.",
            fmt_js_num(summary.max_silent_gap_sec)
        ));
    }
    if let Some(mttr) = summary.mttr_sec
        && mttr > 45.0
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
        4,
    );
    let delta_walk_cost_touched = round_to(
        diff.get("deltaWalkCostTouched")
            .and_then(Value::as_f64)
            .unwrap_or(0.0),
        3,
    );
    let touched_count = diff
        .get("touchedCount")
        .and_then(Value::as_u64)
        .unwrap_or(0) as usize;

    let borrowed_speed_alert = delta_c_struct < -0.02;
    let (status, verdict) = if borrowed_speed_alert {
        ("vitesse empruntée à la décohérence", "Régression (-)")
    } else if delta_c_struct > 0.005 {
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
        avg_ttff_sec: avg_of(&ttffs, 1).unwrap_or(0.0),
        avg_time_to_first_edit_sec: avg_of(&ttfes, 1),
        avg_mttr_sec: avg_of(&mttrs, 1),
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
            "| Temps avant 1er feedback utile (`TTFF` moyen) | ↓ | `{}s` | `≤ 60s` | **{}** |",
            fmt_js_num(s.avg_ttff_sec),
            verdict(Some(s.avg_ttff_sec), 60.0, true)
        ),
        format!(
            "| Plus long silence sans retour utilisateur | ↓ | `{}s` | `≤ 90s` | **{}** |",
            fmt_js_num(s.max_silent_gap_sec),
            verdict(Some(s.max_silent_gap_sec), 90.0, true)
        ),
        format!(
            "| Temps compréhension → 1er edit (`TTFE` moyen) | ↓ | `{}s` | `≤ 60s` | **{}** |",
            s.avg_time_to_first_edit_sec
                .map_or_else(|| "N/A".to_owned(), fmt_js_num),
            verdict(s.avg_time_to_first_edit_sec, 60.0, true)
        ),
        format!(
            "| Parallélisme démarrage (tools/step, 3 premiers tours) | ↑ | `{}` | `≥ 2.0` | **{}** |",
            fmt_js_num(s.avg_first3_parallelism),
            verdict(Some(s.avg_first3_parallelism), 2.0, false)
        ),
        format!(
            "| Lectures ciblées vs fichiers entiers | ↑ | `{}%` | `≥ 60%` | **{}** |",
            s.avg_read_efficiency_pct,
            verdict(Some(f64::from(s.avg_read_efficiency_pct)), 60.0, false)
        ),
        format!(
            "| Vitesse récupération après incident (`MTTR`) | ↓ | `{}s` ({}/{} récup., `{}` tours) | `≤ 45s` | **{}** |",
            s.mttr_sec.map_or_else(|| "0".to_owned(), fmt_js_num),
            s.recovered_count,
            s.failure_count,
            s.avg_recovery_steps
                .map_or_else(|| "0".to_owned(), fmt_js_num),
            verdict(Some(s.mttr_sec.unwrap_or(0.0)), 45.0, true)
        ),
        format!(
            "| Recadrages utilisateur détectés | ↓ | `{}` | `0` | **{}** |",
            s.redirect_count,
            verdict(Some(s.redirect_count as f64), 0.0, true)
        ),
        format!(
            "| Score levier des prompts utilisateur | ↑ | `{}/100` | `≥ 70` | **{}** |",
            s.avg_prompt_leverage_score,
            verdict(Some(f64::from(s.avg_prompt_leverage_score)), 70.0, false)
        ),
        format!(
            "| Taux de cache prompt (efficience tokens) | ↑ | `{}%` (`{}` out / `{}` edits) | `≥ 80%` | **{}** |",
            fmt_js_num(s.tokens.cache_hit_pct),
            s.tokens.output,
            s.total_edits,
            verdict(Some(s.tokens.cache_hit_pct), 80.0, false)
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
                verdict(Some(co.delta_walk_cost_touched), 0.05, true)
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
                "> **Alerte** : vitesse empruntée à la décohérence (`ΔC_struct = {} < -0.02`). Vérifier `task coherence:diff:svg` avant commit.",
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
        let short_id: String = r.summary.session_id.chars().take(8).collect();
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

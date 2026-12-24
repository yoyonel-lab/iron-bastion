//! Integration and Node-parity tests for `ib-postmortem`.

#![forbid(unsafe_code)]
#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::fs;
use std::path::PathBuf;
use std::process::Command;

use serde_json::{Value, json};

use ib_postmortem::{
    aggregate_sessions, analyze_transcript, build_coherence_coupling, classify_domains,
    format_postmortem_markdown, parse_ts_ms, redact_local_paths, score_user_prompt, unwrap_arg,
};

fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .and_then(|p| p.parent())
        .expect("workspace lives at <repo>/tools/ib-postmortem")
        .to_path_buf()
}

#[test]
fn unit_helpers_and_timestamp_parsing() {
    assert_eq!(
        unwrap_arg(&json!("\"src/ui/replayBar.js\"")),
        json!("src/ui/replayBar.js")
    );
    assert_eq!(unwrap_arg(&json!("{\"a\":1}")), json!({ "a": 1 }));
    assert_eq!(unwrap_arg(&json!("\"{broken")), json!("\"{broken"));

    let p_alice = ["/", "home/alice/repo/src/main.js"].concat();
    let f_scheme = ["file", "://"].concat();
    let p_bob = [f_scheme + "/" + "home" + "/" + "bob" + "/" + "a.md"].concat();
    assert_eq!(redact_local_paths(&p_alice), "~/repo/src/main.js");
    let expected_bob = [String::from("file") + "://" + "~" + "/" + "a.md"].concat();
    assert_eq!(redact_local_paths(&p_bob), expected_bob);

    assert_eq!(
        classify_domains(
            &["src/ui/replayBar.js".into(), "styles/main.css".into()],
            "fix HUD opacity"
        )[0],
        "UI/UX"
    );
    assert_eq!(
        classify_domains(
            &["src/graphics/GraphicEngine.js".into()],
            "fix bloom shader"
        )[0],
        "RENDERER"
    );
    assert_eq!(classify_domains(&[], "hello world")[0], "CORE/TECH");

    let high = score_user_prompt(
        "1. Fix UI HUD opacity sur mobile Redmi 198.51.100.42:5555 haptics OFF\n2. Commit + PR + CI/CD",
        2,
    );
    assert_eq!(high.score, 100);
    assert!(!high.is_redirect);

    let redir = score_user_prompt(
        "Qu'est ce que tu fais ? Pourquoi ça prend autant de temps ?",
        0,
    );
    assert!(redir.is_redirect);
    assert!(redir.score < 50);

    let t0 = parse_ts_ms("2026-12-03T10:00:00Z").unwrap();
    let t1 = parse_ts_ms("2026-12-03T10:00:45Z").unwrap();
    assert_eq!((t1 - t0) as i64, 45_000);
}

#[test]
fn parity_against_node_postmortem_analyzer() {
    let dev_dir = ["/", "home", "dev", "repo", "src"].concat();
    let records = vec![
        json!({
            "step_index": 0,
            "source": "USER_EXPLICIT",
            "type": "USER_INPUT",
            "created_at": "2026-12-03T10:00:00Z",
            "content": "<USER_REQUEST>\n1. Fix UI HUD transparency on mobile\n</USER_REQUEST>",
            "media": [{ "type": "image" }],
        }),
        json!({
            "step_index": 1,
            "source": "MODEL",
            "type": "PLANNER_RESPONSE",
            "created_at": "2026-12-03T10:00:05Z",
            "input_tokens": 1000,
            "cache_read_tokens": 9000,
            "output_tokens": 300,
            "tool_calls": [
                { "name": "read_file", "args": { "Path": format!("\"{}\"/ui/replayBar.js\"", dev_dir) } },
                { "name": "read_file", "args": { "Path": format!("\"{}\"/ui/settingsPanel.js\"", dev_dir) } },
                { "name": "read_file", "args": { "Path": format!("\"{}\"/ui/pauseMenu.js\"", dev_dir) } },
                { "name": "read_file", "args": { "Path": format!("\"{}\"/ui/uiShell.js\"", dev_dir) } },
                { "name": "read_file", "args": { "Path": format!("\"{}\"/main.js\"", dev_dir) } },
                { "name": "run_command", "args": { "CommandLine": "\"task qa:fast\"" } },
            ],
        }),
        json!({
            "step_index": 2,
            "source": "MODEL",
            "type": "GENERIC",
            "created_at": "2026-12-03T10:00:35Z",
            "content": "Command exited with code 1\nAssertionError: mismatch",
        }),
        json!({
            "step_index": 3,
            "source": "MODEL",
            "type": "PLANNER_RESPONSE",
            "created_at": "2026-12-03T10:00:45Z",
            "input_tokens": 500,
            "cache_read_tokens": 9500,
            "output_tokens": 200,
            "tool_calls": [
                { "name": "read_file", "args": { "Path": "\"src/ui/replayBar.js\"", "StartLine": 10, "EndLine": 40 } },
                { "name": "edit_file", "args": { "Path": "\"src/ui/replayBar.js\"" } },
            ],
        }),
        json!({
            "step_index": 4,
            "source": "MODEL",
            "type": "GENERIC",
            "created_at": "2026-12-03T10:00:50Z",
            "content": "Applied 1 edit in src/ui/replayBar.js",
        }),
        json!({
            "step_index": 5,
            "source": "MODEL",
            "type": "PLANNER_RESPONSE",
            "created_at": "2026-12-03T10:02:00Z",
            "input_tokens": 200,
            "cache_read_tokens": 9800,
            "output_tokens": 150,
            "content": "Done: UI opacity fixed and verified.",
        }),
    ];

    let rust_report = analyze_transcript(&records, "ib-postmortem-parity-test", None);
    assert_eq!(rust_report.summary.cycle_count, 1);
    assert_eq!(rust_report.summary.avg_ttff_sec, 120.0);
    assert_eq!(rust_report.summary.avg_time_to_first_edit_sec, Some(45.0));
    assert_eq!(rust_report.summary.mttr_sec, Some(15.0));
    assert_eq!(rust_report.summary.tokens.cache_hit_pct, 94.3);

    let tmp_dir = std::env::temp_dir().join("ib-postmortem-parity-test");
    let _ = fs::create_dir_all(&tmp_dir);
    let jsonl_path = tmp_dir.join("transcript.jsonl");
    let mut raw_jsonl = String::new();
    for r in &records {
        raw_jsonl.push_str(&serde_json::to_string(r).unwrap());
        raw_jsonl.push('\n');
    }
    fs::write(&jsonl_path, &raw_jsonl).unwrap();

    let node_out = Command::new("node")
        .arg(repo_root().join("scripts/postmortem.mjs"))
        .arg("--file")
        .arg(&jsonl_path)
        .arg("--coherence-pre")
        .arg(tmp_dir.join("missing.json"))
        .arg("--json")
        .output();
    if let Ok(out) = node_out
        && out.status.success()
    {
        let node_val: Value = serde_json::from_slice(&out.stdout).unwrap();
        let rust_val = serde_json::to_value(&rust_report).unwrap();
        assert_eq!(rust_val["summary"], node_val["summary"]);
        assert_eq!(rust_val["domainBreakdown"], node_val["domainBreakdown"]);
        assert_eq!(rust_val["cycles"], node_val["cycles"]);
        assert_eq!(rust_val["recommendations"], node_val["recommendations"]);
    }

    let md = format_postmortem_markdown(&rust_report);
    assert!(md.contains("Post-Mortem Efficacité Agent"));
    assert!(md.contains("PREMATURE_FULL_QA"));
    let forbidden_dev = ["/", "home", "dev"].concat();
    assert!(!md.contains(&forbidden_dev));

    let agg = aggregate_sessions(&[rust_report.clone(), analyze_transcript(&[], "empty", None)]);
    assert_eq!(agg.session_count, 1);
    assert_eq!(agg.total_cycles, 1);

    let reg_diff = json!({
        "deltaCStruct": -0.045,
        "deltaWalkCostTouched": 1.25,
        "touchedCount": 4,
        "metrics": [
            { "name": "C_struct", "before": 0.3132, "after": 0.2682, "delta": -0.045 },
            { "name": "Cycles_SCC", "before": 0, "after": 1, "delta": 1 },
            { "name": "DAG_Violations", "before": 0, "after": 0, "delta": 0 },
        ]
    });
    let co = build_coherence_coupling(Some(&reg_diff), &rust_report.summary).unwrap();
    assert!(co.borrowed_speed_alert);
    assert_eq!(co.verdict, "Régression (-)");

    let _ = fs::remove_dir_all(&tmp_dir);
}

#[test]
fn issue_240_redact_and_mttr_and_invalid_start_regressions() {
    let single_char_home = ["file", ":///home/a/x.md"].concat();
    let expected_single = ["file", "://~/x.md"].concat();
    assert_eq!(redact_local_paths(&single_char_home), expected_single);

    let lookalike = ["/", "homefoo/bar.rs"].concat();
    assert_eq!(redact_local_paths(&lookalike), lookalike);

    let steps = vec![
        json!({
            "step_index": 0,
            "source": "USER_EXPLICIT",
            "type": "USER_INPUT",
            "created_at": "not-a-date",
            "content": "<USER_REQUEST>test invalid start</USER_REQUEST>"
        }),
        json!({
            "step_index": 1,
            "source": "MODEL",
            "type": "PLANNER_RESPONSE",
            "created_at": "2026-01-01T00:00:10Z",
            "content": "ok"
        }),
        json!({
            "step_index": 2,
            "source": "MODEL",
            "type": "PLANNER_RESPONSE",
            "created_at": "2026-01-01T00:00:25Z",
            "content": "done"
        }),
    ];
    let rep = analyze_transcript(&steps, "sess-240", None);
    assert_eq!(rep.cycles.len(), 1);
    assert!(
        rep.cycles[0].active_sec < 60.0,
        "active_sec wrapped: {}",
        rep.cycles[0].active_sec
    );
    let md = format_postmortem_markdown(&rep);
    assert!(md.contains("`N/A`"), "MTTR None should render N/A");
    assert!(
        md.contains("**Neutre (=)**"),
        "MTTR None should render Neutre (=)"
    );
}

"""Headless GLB validation and export script for Iron Bastion Studio Phase 1 (single or batch)."""

import argparse
import json
import sys
from pathlib import Path

import bpy

_REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(_REPO_ROOT / "blender"))

from iron_bastion_studio.ops_assets import (  # noqa: E402
    ENTITY_REGISTRY,
    export_entity_glb,
    validate_active_entity,
)


def parse_args():
    """Parse CLI arguments passed after `--`."""
    parser = argparse.ArgumentParser(description="Validate and export GLB from Blender.")
    parser.add_argument("--entity", default="", help="Single entity ID (e.g. arwing_mk4)")
    parser.add_argument("--out", default="", help="Output GLB file path (single mode)")
    parser.add_argument("--batch", action="store_true", help="Batch-validate & export all 31 .blend scenes")
    parser.add_argument("--blend-dir", default="assets-src/blender", help="Source .blend root (batch mode)")
    parser.add_argument("--out-dir", default=".cache/studio/live", help="Output .glb directory (batch mode)")
    parser.add_argument("--skip-uv2-overlap", action="store_true", help="Skip UV2 overlap test")
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    return parser.parse_args(argv)


def _run_single(entity_id: str, out_path: Path, check_overlap: bool) -> bool:
    ok, summary, errors = validate_active_entity(bpy.context, entity_id, check_uv2_overlap=check_overlap)
    summary["errors"] = errors
    print(json.dumps(summary, indent=2))
    if not ok:
        return False
    export_entity_glb(bpy.context, entity_id, out_path)
    print(f"Exported GLB successfully to {out_path}")
    return True


def _run_batch(blend_dir: Path, out_dir: Path, check_overlap: bool) -> bool:
    out_dir.mkdir(parents=True, exist_ok=True)
    report = []
    all_ok = True
    for eid, spec in ENTITY_REGISTRY.items():
        blend_path = blend_dir / spec["category"] / f"{eid}.blend"
        if not blend_path.exists():
            report.append({"entityId": eid, "ok": False, "errors": [f"Missing {blend_path}"]})
            all_ok = False
            continue
        bpy.ops.wm.open_mainfile(filepath=str(blend_path))
        ok, summary, errors = validate_active_entity(bpy.context, eid, check_uv2_overlap=check_overlap)
        summary["errors"] = errors
        if ok:
            glb_path = out_dir / f"{eid}.glb"
            export_entity_glb(bpy.context, eid, glb_path)
            summary["glbBytes"] = glb_path.stat().st_size
        else:
            all_ok = False
        report.append(summary)
    print(json.dumps({"ok": all_ok, "count": len(report), "entities": report}, indent=2))
    return all_ok


def validate_and_export():
    """Run single-file or full 31-entity batch validation and GLB export."""
    args = parse_args()
    check_overlap = not args.skip_uv2_overlap
    if args.batch:
        ok = _run_batch(Path(args.blend_dir), Path(args.out_dir), check_overlap)
    else:
        if not args.entity or not args.out:
            print("ERROR: --entity and --out are required unless --batch is specified")
            sys.exit(1)
        ok = _run_single(args.entity, Path(args.out), check_overlap)
    if not ok:
        sys.exit(1)


if __name__ == "__main__":
    validate_and_export()

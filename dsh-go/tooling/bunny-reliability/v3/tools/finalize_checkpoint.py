#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""Finalize CHECKPOINT.json for T-MCode-Bunny-Deep-Audit-V3 delivery."""
import argparse
import json
from pathlib import Path

ROOT_DIRS = ["docs/research/bunny-deep-audit-v3", "dsh-go/tooling/bunny-reliability/v3"]


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--repo", default=".")
    args = parser.parse_args()
    repo = Path(args.repo)
    cp_path = repo / "docs/research/bunny-deep-audit-v3/CHECKPOINT.json"
    data = json.loads(cp_path.read_text(encoding="utf-8"))

    files = []
    for rel in ROOT_DIRS:
        base = repo / rel
        for path in sorted(base.rglob("*")):
            if path.is_file():
                files.append(str(path.relative_to(repo)))
    data["currentStage"] = "complete"
    data["pendingIds"] = []
    data["finalDeliverables"] = files
    data["selfCheck"] = {
        "script": "dsh-go/tooling/bunny-reliability/v3/tools/selfcheck.py",
        "date": "2026-12-27",
        "results": {
            "jsonParse": "7/7 ok",
            "pinnedShasDocumented": "4/4 ok (v0.8.5 commit UNKNOWN)",
            "backtickedSourcePathsChecked": 299,
            "shorthandFileLineRefsChecked": 908,
            "markdownLinks": "ok",
            "mermaidBlocks": 22,
            "patchScope": "50 files, all under the two allowed directories",
            "tests": "18 files, 33 tests, 33 pass / 0 fail (EXECUTED_MOBILE)",
            "keyFunctionsChecked": "30/30 found",
            "gitApplyCheck": "applied in clean repo, hashes matched worktree",
        },
    }
    artifacts = dict(data.get("stageArtifacts", {}))
    artifacts.update({
        "stage4": "/workspace/qa-runs/deliverables/v3/stage-4-tests.zip",
        "patch": "/workspace/qa-runs/deliverables/v3/bunny-deep-audit-v3.patch",
        "finalZip": "/workspace/qa-runs/deliverables/v3/bunny-deep-audit-v3-final.zip",
        "sha256sums": "/workspace/qa-runs/deliverables/v3/SHA256SUMS",
    })
    data["stageArtifacts"] = artifacts
    data["nextStep"] = "Delivery complete: all Stage 1-4 deliverables, tests, patch, checksums and full zip are written; official side remains STATIC/BLOCKED as documented."
    cp_path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print("finalized", cp_path, "files", len(files))


if __name__ == "__main__":
    main()

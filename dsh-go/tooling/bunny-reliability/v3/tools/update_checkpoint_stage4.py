#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""Stage 4 checkpoint updater for T-MCode-Bunny-Deep-Audit-V3.

Records the T01-T18 mobile-executed behavior test results, moves the test IDs
from pendingIds to completedIds, and points nextStep at the final deliverables.
Run from the repository root or pass --checkpoint.
"""
import argparse
import json
from pathlib import Path

RESULTS = [
    ("T01", "t01-task-completion-report.mjs", 2, 84.7, "report waking"),
    ("T02", "t02-two-reports-summary.mjs", 2, 112.4, "two reports summary"),
    ("T03", "t03-auto-review-rework.mjs", 3, 82.8, "auto review rework"),
    ("T04", "t04-task-append-continue.mjs", 2, 102.5, "append continue"),
    ("T05", "t05-task-failure-recovery.mjs", 2, 112.4, "failure recovery"),
    ("T06", "t06-preference-update-conflict.mjs", 2, 97.5, "preference conflict"),
    ("T07", "t07-delete-history-consistency.mjs", 2, 115.1, "delete consistency"),
    ("T08", "t08-work-ledger-incremental.mjs", 1, 124.9, "work ledger"),
    ("T09", "t09-repeated-compaction-facts.mjs", 1, 129.2, "repeated compaction"),
    ("T10", "t10-model-window-switch.mjs", 2, 87.2, "model window switch"),
    ("T11", "t11-thinking-effort-switch.mjs", 2, 69.6, "thinking effort switch"),
    ("T12", "t12-context-budget-insufficient.mjs", 2, 94.9, "budget insufficient"),
    ("T13", "t13-tool-boundary-compaction.mjs", 2, 86.5, "tool boundary compaction"),
    ("T14", "t14-compaction-cancel.mjs", 1, 113.8, "compaction cancel"),
    ("T15", "t15-compaction-process-kill.mjs", 1, 633.2, "compaction process kill"),
    ("T16", "t16-tool-catalog-budget.mjs", 2, 79.6, "tool catalog budget"),
    ("T17", "t17-large-tool-result-offload.mjs", 2, 77.4, "large tool offload"),
    ("T18", "t18-child-context-isolation.mjs", 2, 94.1, "child context isolation"),
]


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--checkpoint", default="docs/research/bunny-deep-audit-v3/CHECKPOINT.json")
    args = parser.parse_args()
    path = Path(args.checkpoint)
    data = json.loads(path.read_text(encoding="utf-8"))

    test_ids = [row[0] for row in RESULTS]
    completed = list(data.get("completedIds", []))
    for tid in test_ids:
        if tid not in completed:
            completed.append(tid)
    data["completedIds"] = completed
    data["pendingIds"] = [x for x in data.get("pendingIds", []) if x not in test_ids]

    data["testResults"] = [
        {
            "id": tid,
            "file": "dsh-go/tooling/bunny-reliability/v3/tests/" + name,
            "tests": count,
            "passed": count,
            "failed": 0,
            "durationMs": ms,
            "topic": topic,
            "evidenceLevel": "EXECUTED_MOBILE",
            "officialSide": "STATIC (official TS workspace not runnable: missing node_modules/build; no re-implementation)",
        }
        for tid, name, count, ms, topic in RESULTS
    ]

    data["stage4Deliverables"] = [
        "docs/research/bunny-deep-audit-v3/13-BEHAVIOR-TESTS.md",
        "dsh-go/tooling/bunny-reliability/v3/tests/_lib.mjs",
        "dsh-go/tooling/bunny-reliability/v3/tests/_scheduler-world.mjs",
    ] + ["dsh-go/tooling/bunny-reliability/v3/tests/" + name for _, name, _, _, _ in RESULTS] + [
        "dsh-go/tooling/bunny-reliability/v3/tools/parse_snapshot.py",
        "dsh-go/tooling/bunny-reliability/v3/tools/build_chief_tools.py",
        "dsh-go/tooling/bunny-reliability/v3/tools/update_checkpoint_stage2.py",
        "dsh-go/tooling/bunny-reliability/v3/tools/update_checkpoint_stage3.py",
        "dsh-go/tooling/bunny-reliability/v3/tools/update_checkpoint_stage4.py",
    ]

    artifacts = dict(data.get("stageArtifacts", {}))
    artifacts["stage4"] = "/workspace/qa-runs/deliverables/v3/stage-4-tests.zip"
    data["stageArtifacts"] = artifacts

    data["currentStage"] = "final-deliverables"
    data["nextStep"] = (
        "Stage 4 tests complete (18 files, 33 tests, 33 passed / 0 failed, EXECUTED_MOBILE; "
        "official side STATIC/BLOCKED). Next: write 14-DEVELOPMENT-BACKLOG.md, 15-EXECUTIVE-SUMMARY.md, "
        "16-ARCHITECTURE.md, README.md, TESTS.md, generate git patch, SHA256SUMS, full zip, run the 10 self-checks."
    )
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print("updated", path, "completed", len(completed), "pending", len(data["pendingIds"]))


if __name__ == "__main__":
    main()

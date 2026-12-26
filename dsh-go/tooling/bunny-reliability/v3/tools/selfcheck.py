#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""Self-check for T-MCode-Bunny-Deep-Audit-V3 deliverables.

Checks (offline):
  - all JSON files parse
  - pinned SHAs in docs match CHECKPOINT.json
  - backticked source paths exist and referenced line numbers are within file size
  - relative Markdown links resolve
  - Mermaid code fences are balanced and declare a diagram type
  - git patch only adds files under the two allowed directories
  - counts Stage 4 test() declarations (expected 33)
Run with --repo and --official pointing at the fixed snapshots.
"""
import argparse
import json
import re
import sys
from pathlib import Path

ALLOWED_PATCH_PREFIXES = ("docs/research/bunny-deep-audit-v3/", "dsh-go/tooling/bunny-reliability/v3/")
EXPECTED_TESTS = 33


def read_lines(path: Path):
    try:
        return path.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return None


def extract_line_numbers(spec: str):
    nums = [int(n) for n in re.findall(r"(\d+)", spec)]
    return max(nums) if nums else None


def check_paths(doc: Path, repo: Path, official: Path):
    text = doc.read_text(encoding="utf-8")
    failures = []
    checked = 0
    seen = set()
    for m in re.finditer(r"`([^`\n]+)`", text):
        token = m.group(1).strip()
        token = token.rstrip(".,;，。；")
        if any(ch in token for ch in "*<>{}") or "..." in token or "node_modules" in token:
            continue
        if not (token.startswith("packages/") or token.startswith("dsh-go/")):
            continue
        if token in seen:
            continue
        seen.add(token)
        path_part, _, line_spec = token.partition(":")
        if ":" in path_part:
            continue  # e.g. absolute/drive path, skip
        root = official if token.startswith("packages/") else repo
        candidate = root / path_part
        if not candidate.exists():
            # Proposed new modules in 14-DEVELOPMENT-BACKLOG.md are intentional.
            if doc.name.startswith("14-"):
                continue
            failures.append(f"{doc.name}: missing path {token}")
            continue
        checked += 1
        if line_spec and candidate.is_file():
            max_line = extract_line_numbers(line_spec)
            if max_line is not None:
                lines = read_lines(candidate) or []
                if max_line > len(lines):
                    failures.append(f"{doc.name}: line {max_line} > {len(lines)} for {path_part}")
    return checked, failures


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--repo", default="/workspace/v3-work")
    parser.add_argument("--official", default="/workspace/v3-src/official/minimax-code-83d6ef829e74471eef2ab0adfac9fad361c71967")
    parser.add_argument("--patch", default="/workspace/qa-runs/deliverables/v3/bunny-deep-audit-v3.patch")
    parser.add_argument("--docs", default=None)
    args = parser.parse_args()

    repo = Path(args.repo).resolve()
    official = Path(args.official).resolve()
    docs = Path(args.docs) if args.docs else repo / "docs/research/bunny-deep-audit-v3"
    tests = repo / "dsh-go/tooling/bunny-reliability/v3/tests"
    failures = []

    # 1. JSON parse
    json_files = sorted(docs.glob("*.json"))
    for jf in json_files:
        try:
            json.loads(jf.read_text(encoding="utf-8"))
        except Exception as exc:
            failures.append(f"JSON parse failed: {jf.name}: {exc}")
    print(f"[1] JSON files parsed: {len(json_files)}")

    # 2. SHAs
    cp = json.loads((docs / "CHECKPOINT.json").read_text(encoding="utf-8"))
    pins = cp.get("pinnedSources", {})
    expected = {
        pins.get("officialMain", {}).get("sha", ""),
        pins.get("mobileHead", {}).get("sha", ""),
        pins.get("mobileUpstreamPin", {}).get("sha", ""),
        pins.get("mobilePreviewPinnedOfficial", {}).get("sha", ""),
    }
    all_text = "\n".join(p.read_text(encoding="utf-8", errors="replace") for p in sorted(docs.glob("*.md")))
    for sha in expected:
        if sha and sha not in all_text:
            failures.append(f"pinned SHA not mentioned in docs: {sha}")
    if "v0.8.5" not in all_text or "UNKNOWN" not in all_text:
        failures.append("release tag v0.8.5 / UNKNOWN not documented")
    print(f"[2] pinned SHAs documented: {len([s for s in expected if s])}")

    # 3. paths/line numbers
    md_files = sorted(docs.glob("*.md"))
    total_checked = 0
    for md in md_files:
        n, fails = check_paths(md, repo, official)
        total_checked += n
        failures.extend(fails)
    print(f"[3] backticked source paths checked: {total_checked}")

    # 3b. shorthand basename:lines references (e.g. report.service.ts:756)
    roots = [
        official / "packages/harness", official / "packages/local-runtime-v2",
        official / "packages/shared", official / "packages/agent-modules",
        official / "packages/agent-tools", official / "packages/config",
        official / "packages/agent-core", official / "packages/local-runtime",
        repo / "dsh-go/runtime/minimax-bot-host", repo / "dsh-go/tooling/android-node-probe",
    ]
    by_name = {}
    for root in roots:
        if not root.exists():
            continue
        for path in root.rglob("*"):
            if path.is_file() and path.suffix in (".ts", ".mjs", ".js", ".md"):
                by_name.setdefault(path.name, []).append(path)
    shorthand_checked = 0
    for md in md_files:
        text = md.read_text(encoding="utf-8")
        for m in re.finditer(r"\`([A-Za-z0-9_.-]+\.(?:ts|mjs|js|md)):([0-9][0-9,\-]*)\`", text):
            name, spec = m.group(1), m.group(2)
            shorthand_checked += 1
            candidates = by_name.get(name, [])
            max_line = extract_line_numbers(spec)
            if not candidates:
                if not md.name.startswith("14-"):
                    failures.append(f"{md.name}: shorthand file not found {name}:{spec}")
                continue
            if max_line is not None and not any(len(read_lines(c) or []) >= max_line for c in candidates):
                failures.append(f"{md.name}: shorthand line {max_line} exceeds all candidates for {name}")
    print(f"[3b] shorthand file:line references checked: {shorthand_checked}")

    # 4. markdown links
    link_count = 0
    for md in md_files:
        text = md.read_text(encoding="utf-8")
        for m in re.finditer(r"\[[^\]]+\]\(([^)\s]+)\)", text):
            target = m.group(1)
            if target.startswith(("http://", "https://", "#", "mailto:")):
                link_count += 1
                continue
            target_path = target.split("#", 1)[0]
            link_count += 1
            if target_path and not (md.parent / target_path).exists():
                failures.append(f"{md.name}: broken relative link {target}")
    print(f"[4] markdown links checked: {link_count}")

    # 5. mermaid
    mermaid_blocks = 0
    for md in md_files:
        text = md.read_text(encoding="utf-8")
        fences = text.count("```")
        if fences % 2:
            failures.append(f"{md.name}: unbalanced code fences ({fences})")
        for m in re.finditer(r"```mermaid\n(.*?)\n```", text, re.S):
            mermaid_blocks += 1
            first = m.group(1).strip().splitlines()[0].strip() if m.group(1).strip() else ""
            if not re.match(r"(flowchart|graph|sequenceDiagram|stateDiagram-v2|erDiagram|classDiagram)", first):
                failures.append(f"{md.name}: mermaid block without diagram type ({first[:30]})")
    print(f"[5] mermaid blocks checked: {mermaid_blocks}")

    # 6. patch scope
    patch = Path(args.patch)
    if patch.exists():
        headers = re.findall(r"^diff --git a/(\S+) b/(\S+)$", patch.read_text(encoding="utf-8", errors="replace"), re.M)
        outside = [(a, b) for a, b in headers if not (a.startswith(ALLOWED_PATCH_PREFIXES) and b.startswith(ALLOWED_PATCH_PREFIXES))]
        if outside:
            failures.append(f"patch touches outside allowed dirs: {outside[:5]}")
        print(f"[6] patch files: {len(headers)} (outside allowed: {len(outside)})")
    else:
        failures.append(f"patch missing: {patch}")
        print("[6] patch missing")

    # 7. test count
    test_count = 0
    test_files = sorted(tests.glob("t*.mjs"))
    for tf in test_files:
        test_count += len(re.findall(r"^test\(", tf.read_text(encoding="utf-8"), re.M))
    if test_count != EXPECTED_TESTS:
        failures.append(f"test count {test_count} != expected {EXPECTED_TESTS}")
    print(f"[7] Stage 4 test files: {len(test_files)}, test() cases: {test_count}")

    # 8. key functions exist somewhere in mobile/official sources
    key_functions = [
        "createBunnyTaskReports", "createReportWake", "buildBunnyTaskReport", "selectReportContext",
        "createChiefWake", "createIndependentReview", "followupLedger", "createBunnyTaskScheduler",
        "createContextStore", "createContextCompactor", "computeContextBudget", "resolveRequestOutputLimit",
        "resolveOutputLimit", "createUsageAnchorStore", "projectAnchorInputTokens", "normalizeEffort",
        "planSegmentCompaction", "parseCompactionOutput", "splitTurnsBySummary", "buildContextBlock",
        "omitOldestLargeToolOutput", "compactSteps", "createChildSessions", "createSubagents",
        "createBunnyNotes", "createMaintenance", "preference", "failureKind", "autonomy",
        "createWorkbench", "createIndependentReview",
    ]
    corpus = ""
    for base in (repo / "dsh-go/runtime/minimax-bot-host", repo / "dsh-go/tooling/android-node-probe"):
        for f in base.glob("bunny-*.mjs"):
            corpus += "\n" + f.read_text(encoding="utf-8", errors="replace")
    missing = [name for name in sorted(set(key_functions)) if re.search(r"\b" + re.escape(name) + r"\b", corpus) is None]
    if missing:
        failures.append(f"key functions not found in mobile sources: {missing}")
    print(f"[8] key mobile functions checked: {len(set(key_functions))}, missing: {len(missing)}")

    print()
    if failures:
        print("FAILURES:")
        for f in failures:
            print(" -", f)
        return 1
    print("ALL SELF-CHECKS PASSED")
    return 0


if __name__ == "__main__":
    sys.exit(main())

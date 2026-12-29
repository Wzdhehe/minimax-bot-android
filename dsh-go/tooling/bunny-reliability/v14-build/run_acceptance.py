#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""Rerunnable V13/V14 acceptance harness with a configurable product root.

Only host-side suites available in the environment are executed. Missing
Android/Flutter/Kotlin/device tooling and skipped tests are recorded as
blocked/partial, never as passes. All product reads are read-only; product
source files are never modified.
"""
import argparse
import glob
import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
BASELINE_SHA = "20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff"
V12_COMMIT = "e0d2a038d575e0e8ae8d1344b3553fdc27fc0918"


def run_cmd(args, cwd, timeout=300, env=None):
    started = time.perf_counter()
    child_env = dict(os.environ)
    if env:
        child_env.update(env)
    try:
        proc = subprocess.run(args, cwd=str(cwd), capture_output=True, text=True,
                              timeout=timeout, env=child_env)
        return {"args": args, "exit": proc.returncode, "wallMs": round((time.perf_counter() - started) * 1000, 1),
                "stdout": proc.stdout, "stderr": proc.stderr, "timedOut": False}
    except subprocess.TimeoutExpired as exc:
        return {"args": args, "exit": None, "wallMs": round((time.perf_counter() - started) * 1000, 1),
                "stdout": (exc.stdout or "") if isinstance(exc.stdout, str) else "",
                "stderr": (exc.stderr or "") if isinstance(exc.stderr, str) else "",
                "timedOut": True}


def parse_node_test(text):
    def val(key):
        m = re.findall(r"(?:^|\n)(?:#|ℹ)\s+" + key + r"\s+(\d+)\s*$", text, re.M)
        return int(m[-1]) if m else None
    return {"tests": val("tests"), "pass": val("pass"), "fail": val("fail"),
            "cancelled": val("cancelled"), "skipped": val("skipped"), "todo": val("todo")}


def parse_unittest(text):
    m = re.search(r"Ran (\d+) tests? in ([0-9.]+)s", text)
    tests = int(m.group(1)) if m else None
    seconds = float(m.group(2)) if m else None
    skipped = re.search(r"skipped=(\d+)", text)
    failures = re.search(r"failures=(\d+)", text)
    errors = re.search(r"errors=(\d+)", text)
    skipped_n = int(skipped.group(1)) if skipped else 0
    fail_n = (int(failures.group(1)) if failures else 0) + (int(errors.group(1)) if errors else 0)
    ok = bool(re.search(r"^OK(?: \([^)]*\))?\s*$", text, re.M))
    passed = (tests - skipped_n - fail_n) if tests is not None else None
    return {"tests": tests, "pass": passed, "fail": fail_n if tests is not None else None,
            "skipped": skipped_n, "seconds": seconds, "ok": ok}


def tool_probe(node):
    tools = {}
    for name, cmd in [("python", [sys.executable, "--version"]), ("git", ["git", "--version"]),
                      ("node", [node, "--version"] if node else ["node", "--version"]),
                      ("java", ["java", "-version"]), ("javac", ["javac", "-version"]),
                      ("gradle", ["gradle", "--version"]), ("flutter", ["flutter", "--version"]),
                      ("dart", ["dart", "--version"]), ("adb", ["adb", "version"]),
                      ("sdkmanager", ["sdkmanager", "--version"]), ("zstd", ["zstd", "--version"]),
                      ("gcc", ["gcc", "--version"])]:
        exe = cmd[0]
        found = shutil.which(exe) if exe != sys.executable else sys.executable
        if not found:
            tools[name] = None
            continue
        try:
            proc = subprocess.run(cmd, capture_output=True, text=True, timeout=15)
            text = (proc.stdout or proc.stderr).strip().splitlines()
            tools[name] = text[0][:200] if text else "(no output)"
        except Exception as exc:  # noqa: BLE001
            tools[name] = f"error: {type(exc).__name__}"
    return tools


def git_cmd(root, *args):
    try:
        return subprocess.check_output(["git", "-C", str(root), *args], text=True, stderr=subprocess.STDOUT).strip()
    except Exception as exc:  # noqa: BLE001
        return f"ERROR: {type(exc).__name__}: {exc}"


def git_status(root, untracked=False):
    args = ["status", "--porcelain"] + ([] if untracked else ["--untracked-files=no"])
    return git_cmd(root, *args)


def node_major(node):
    try:
        out = subprocess.check_output([node, "--version"], text=True).strip().lstrip("v")
        return int(out.split(".")[0])
    except Exception:  # noqa: BLE001
        return None


def write_log(out, name, proc):
    logs = out / "logs"
    logs.mkdir(parents=True, exist_ok=True)
    (logs / (name + ".out")).write_text(proc.get("stdout", "")[-200000:])
    (logs / (name + ".err")).write_text(proc.get("stderr", "")[-200000:])


def run_acceptance(args):
    root = args.product_root.resolve()
    out = (args.out or (root / "docs/research/v14-build/evidence" / args.label)).resolve()
    out.mkdir(parents=True, exist_ok=True)
    (out / "logs").mkdir(parents=True, exist_ok=True)
    node = shutil.which(args.node) if args.node and Path(args.node).exists() else args.node or shutil.which("node")
    tools = tool_probe(node)
    git_head = git_cmd(root, "rev-parse", "HEAD")
    git_branch = git_cmd(root, "branch", "--show-current")
    baseline_exists = git_cmd(root, "cat-file", "-t", args.baseline_sha)
    ancestor = git_cmd(root, "merge-base", "--is-ancestor", args.baseline_sha, "HEAD")
    tracked_before = git_status(root)
    suites = []
    commands = []

    def add_suite(name, status, detail, **extra):
        row = {"name": name, "status": status, "detail": detail, **extra}
        suites.append(row)
        print(f"[{status.upper()}] {name}: {detail}", flush=True)
        return row

    # 1. Fixture summary and optional baseline diff.
    fixture_cmd = [sys.executable, "-B", str(HERE / "fixture_summary.py"),
                   "--product-root", str(root), "--out", str(out / "fixture-summary.json")]
    if args.reference_v12:
        fixture_cmd += ["--reference-v12", str(args.reference_v12)]
    if args.baseline_fixtures:
        fixture_cmd += ["--compare", str(args.baseline_fixtures)]
    proc = run_cmd(fixture_cmd, root, timeout=120)
    commands.append({"name": "fixture-summary", "args": fixture_cmd, "exit": proc["exit"], "wallMs": proc["wallMs"]})
    fixture = json.loads((out / "fixture-summary.json").read_text()) if (out / "fixture-summary.json").exists() else {}
    delta = fixture.get("deltaVs")
    add_suite("fixture-summary", "pass" if proc["exit"] in (0, 2) and fixture else "fail",
              "fixture hashes recorded" + (f"; delta changed={len(delta.get('changed', []))}, added={len(delta.get('added', []))}, removed={len(delta.get('removed', []))}" if delta else ""),
              exit=proc["exit"], delta=delta)

    # 2. Preview chain static check.
    chain_out = out / "chain-check.json"
    proc = run_cmd([sys.executable, "-B", str(HERE / "verify_preview_chain.py"),
                    "--product-root", str(root), "--out", str(chain_out)], root, timeout=120)
    commands.append({"name": "preview-chain", "args": proc["args"], "exit": proc["exit"], "wallMs": proc["wallMs"]})
    chain = json.loads(chain_out.read_text()) if chain_out.exists() else {}
    add_suite("preview-chain", "pass" if proc["exit"] == 0 and chain.get("summary", {}).get("ok") else "fail",
              f"{chain.get('summary', {}).get('passed')}/{chain.get('summary', {}).get('total')} checks",
              exit=proc["exit"], failed=[c for c in chain.get("checks", []) if not c.get("ok")])

    # 3. Guardrail static check.
    guard_out = out / "guardrail-check.json"
    proc = run_cmd([sys.executable, "-B", str(HERE / "guardrail_check.py"),
                    "--product-root", str(root), "--out", str(guard_out)], root, timeout=120)
    commands.append({"name": "guardrails", "args": proc["args"], "exit": proc["exit"], "wallMs": proc["wallMs"]})
    guard = json.loads(guard_out.read_text()) if guard_out.exists() else {}
    add_suite("guardrails-static", "pass" if proc["exit"] == 0 and guard.get("summary", {}).get("ok") else "fail",
              f"{guard.get('summary', {}).get('passed')}/{guard.get('summary', {}).get('total')} static checks; not device proof",
              exit=proc["exit"], failed=[c for c in guard.get("checks", []) if not c.get("ok") and c.get("kind") == "fail"])

    # 4. Python release-chain tests (no Android SDK needed).
    if not args.skip_python:
        proc = run_cmd([sys.executable, "-B", "-m", "unittest", "discover", "-s", "dsh-go/tooling/bunny-arm64",
                        "-p", "test_release*.py", "-v"], root, timeout=180)
        write_log(out, "python-release-tests", proc)
        commands.append({"name": "python-release-tests", "args": proc["args"], "exit": proc["exit"], "wallMs": proc["wallMs"]})
        parsed = parse_unittest(proc["stdout"] + "\n" + proc["stderr"])
        status = "pass" if proc["exit"] == 0 and (parsed.get("skipped") or 0) == 0 else (
            "pass_with_skipped" if proc["exit"] == 0 else "fail")
        add_suite("python-release-tests", status,
                  f"tests={parsed.get('tests')} pass={parsed.get('pass')} fail={parsed.get('fail')} skipped={parsed.get('skipped')}",
                  exit=proc["exit"], parsed=parsed, wallMs=proc["wallMs"])

    # 5. V13 Node runtime + probe suite (requires Node >=24 and plugin staging).
    node_ok = False
    if not args.skip_v13_node:
        probe_dir = root / "dsh-go/tooling/android-node-probe"
        host_dir = root / "dsh-go/runtime/minimax-bot-host"
        probe_names = ["workbench-v12", "local-files", "v11-composer", "mcp-android", "tool-runtime-v2",
                       "tool-runtime-wiring", "search-v8", "autonomy", "attachments", "authorized-files",
                       "model-media", "phone", "overwrite", "run-code", "timeline", "v8-context", "context",
                       "context-safety", "context-usage", "model-budget", "continuity", "coordinator", "harness",
                       "subscription", "web-v7", "v7-delivery", "permission", "permission-decisions",
                       "dispatch-browser", "tools", "chief", "chief-mobile", "chief-runtime", "chief-v2",
                       "preview-ask", "browser", "browser-v4", "runtime-diagnostics"]
        probe_files = [probe_dir / f"test-bunny-{n}.mjs" for n in probe_names]
        runtime_patterns = ["assignments", "schedules", "notes", "workbench", "brief-rank", "context-*",
                            "task-reports", "task-scheduler", "task-events", "text-executor", "history"]
        runtime_files = []
        for pat in runtime_patterns:
            runtime_files += [Path(p) for p in sorted(glob.glob(str(host_dir / f"bunny-{pat}.test.mjs")))]
        missing_files = [str(p) for p in probe_files + runtime_files if not p.is_file()]
        prerequisites = [
            (root / "dsh-go/tooling/mobile-runtime-bundle/node_modules", "mobile-runtime-bundle/node_modules"),
            (root / "dsh-go/tooling/bunny-plugins/node_modules", "bunny-plugins/node_modules"),
            (root / "dsh-go/tooling/bunny-plugins/mobile.generated.mjs", "mobile.generated.mjs"),
        ]
        missing_pre = [label for path, label in prerequisites if not path.exists()]
        if missing_files or missing_pre:
            add_suite("v13-node-suite", "blocked",
                      f"missing files={len(missing_files)} prerequisites={missing_pre}",
                      missingFiles=missing_files[:5], missingPrerequisites=missing_pre)
        elif node_major(node or "") is None or node_major(node or "") < 24:
            add_suite("v13-node-suite", "blocked",
                      f"Node >=24 required (V13 concurrency tests cancel under Node 22); found {tools.get('node')}")
        else:
            rel_files = [os.path.relpath(p, probe_dir) for p in runtime_files]
            cmd = [node, "--test", "--test-concurrency=2"] + [f"test-bunny-{n}.mjs" for n in probe_names] + rel_files
            proc = run_cmd(cmd, probe_dir, timeout=360)
            write_log(out, "v13-node-suite", proc)
            commands.append({"name": "v13-node-suite", "args": [node, "--test", "--test-concurrency=2", f"{len(probe_names)} probe files + {len(runtime_files)} runtime files"],
                             "exit": proc["exit"], "wallMs": proc["wallMs"]})
            parsed = parse_node_test(proc["stdout"] + "\n" + proc["stderr"])
            status = "pass" if proc["exit"] == 0 and parsed.get("fail") == 0 and parsed.get("cancelled") == 0 else "fail"
            if status == "pass" and (parsed.get("skipped") or 0) > 0:
                status = "pass_with_skipped"
            add_suite("v13-node-suite", status,
                      f"tests={parsed.get('tests')} pass={parsed.get('pass')} fail={parsed.get('fail')} cancelled={parsed.get('cancelled')} skipped={parsed.get('skipped')}",
                      exit=proc["exit"], parsed=parsed, wallMs=proc["wallMs"])
            node_ok = status.startswith("pass")

    # 6. Plugin tests (bullet 68 + test.mjs 26 + TEST_BUNDLE 26).
    if not args.skip_plugins:
        plugin_dir = root / "dsh-go/tooling/bunny-plugins"
        if not (plugin_dir / "node_modules").exists() or not (plugin_dir / "mobile.generated.mjs").exists():
            add_suite("plugin-tests", "blocked", "missing bunny-plugins node_modules or mobile.generated.mjs")
        elif node_major(node or "") is None or node_major(node or "") < 24:
            add_suite("plugin-tests", "blocked", f"Node >=24 required; found {tools.get('node')}")
        else:
            test_files = sorted(glob.glob(str(plugin_dir / "*.test.mjs")))
            subruns = []
            for label, cmd, env in [
                ("bullets", [node, "--test"] + [os.path.basename(p) for p in test_files], None),
                ("test", [node, "--test", "test.mjs"], None),
                ("test_bundle", [node, "--test", "test.mjs"], {"TEST_BUNDLE": "1"}),
            ]:
                proc = run_cmd(cmd, plugin_dir, timeout=240, env=env)
                write_log(out, "plugin-" + label, proc)
                parsed = parse_node_test(proc["stdout"] + "\n" + proc["stderr"])
                ok = proc["exit"] == 0 and parsed.get("fail") == 0 and parsed.get("cancelled") == 0
                subruns.append({"label": label, "exit": proc["exit"], "wallMs": proc["wallMs"],
                                "parsed": parsed, "ok": ok,
                                "args": [os.path.basename(cmd[0]), *cmd[1:]]})
            ok_all = all(r["ok"] for r in subruns) and all((r["parsed"].get("skipped") or 0) == 0 for r in subruns)
            status = "pass" if ok_all else ("pass_with_skipped" if all(r["ok"] for r in subruns) else "fail")
            add_suite("plugin-tests", status,
                      "; ".join(f"{r['label']}:{r['parsed'].get('pass')}/{r['parsed'].get('tests')}" for r in subruns),
                      exit=0 if all(r["ok"] for r in subruns) else 1, subruns=subruns)
            # Standalone permission command.
            proc = run_cmd([node, "test-bunny-permission.mjs"], root / "dsh-go/tooling/android-node-probe", timeout=180)
            write_log(out, "permission-standalone", proc)
            ok = proc["exit"] == 0 and "PASS:" in proc["stdout"]
            add_suite("permission-standalone", "pass" if ok else "fail",
                      "PASS marker" if ok else (proc["stderr"][-200:] or proc["stdout"][-200:]),
                      exit=proc["exit"], wallMs=proc["wallMs"])

    # 7. V12 independent reference tools in an independent overlay.
    if not args.skip_v12:
        if not args.reference_v12:
            add_suite("v12-independent", "blocked", "no --reference-v12 provided; old QA tool not merged into product")
        elif not node:
            add_suite("v12-independent", "blocked", "node unavailable")
        else:
            v12_out = out / "v12-reference"
            cmd = [node, str(HERE / "run_v12_reference.mjs"), "--product-root", str(root),
                   "--reference", str(args.reference_v12), "--out", str(v12_out), "--node", str(node),
                   "--work-dir", str(out / ".v12-work"), "--repeat", str(args.v12_repeat)]
            proc = run_cmd(cmd, root, timeout=900)
            write_log(out, "v12-reference", proc)
            commands.append({"name": "v12-independent", "args": cmd, "exit": proc["exit"], "wallMs": proc["wallMs"]})
            summary_path = v12_out / "v12-reference-summary.json"
            summary = json.loads(summary_path.read_text()) if summary_path.exists() else {}
            if summary.get("blocked"):
                add_suite("v12-independent", "blocked", summary.get("reason", "blocked"), exit=proc["exit"], summary=summary)
            elif summary.get("allPass"):
                add_suite("v12-independent", "pass",
                          f"repeat={summary.get('repeat')} independent/regression all pass; timing={summary.get('timing')}",
                          exit=proc["exit"], summary=summary)
            else:
                add_suite("v12-independent", "fail",
                          f"exit={proc['exit']} allPass={summary.get('allPass')} trackedChanged={summary.get('productTrackedChanged')}",
                          exit=proc["exit"], summary=summary)

    # 8. Offline APK attribution self-test with 5-run fixture timing.
    self_out = out / "apk-attribution-selftest.json"
    work = out / ".self-work"
    work.mkdir(exist_ok=True)
    proc = run_cmd([sys.executable, "-B", str(HERE / "apk_attribution.py"), "--self-test",
                    "--repeat", "5", "--work-dir", str(work), "--out", str(self_out)], root, timeout=120)
    commands.append({"name": "apk-attribution-selftest", "args": proc["args"], "exit": proc["exit"], "wallMs": proc["wallMs"]})
    selftest = json.loads(self_out.read_text()) if self_out.exists() else {}
    add_suite("apk-attribution-selftest", "pass" if proc["exit"] == 0 and selftest.get("passed") else "fail",
              f"synthetic fixture only; benchmark={selftest.get('benchmark')}",
              exit=proc["exit"], benchmark=selftest.get("benchmark"))

    tracked_after = git_status(root)
    product_changed = tracked_before != tracked_after
    if product_changed:
        add_suite("product-tracked-unchanged", "fail", "git status --untracked-files=no changed during run")
    else:
        add_suite("product-tracked-unchanged", "pass", "tracked product files unchanged")

    failures = [s for s in suites if s["status"] == "fail"]
    blocked = [s for s in suites if s["status"] == "blocked"]
    partial = [s for s in suites if s["status"] == "pass_with_skipped"]
    overall = "failed" if failures else ("passed_with_gaps" if blocked or partial else "passed")
    summary = {
        "schema": 1,
        "kind": "v14-build-acceptance-summary",
        "label": args.label,
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "baselineSha": args.baseline_sha,
        "testedSha": git_head,
        "branch": git_branch,
        "baselineExists": baseline_exists,
        "baselineIsAncestor": ancestor == "",
        "ancestorProbe": ancestor,
        "overall": overall,
        "toolVersions": tools,
        "nodeUsed": node,
        "commands": commands,
        "suites": suites,
        "failures": [s["name"] for s in failures],
        "blocked": [s["name"] for s in blocked],
        "partial": [s["name"] for s in partial],
        "untested": {
            "flutterDart": tools.get("flutter") is None or tools.get("dart") is None,
            "kotlinJvm": tools.get("java") is None or tools.get("javac") is None,
            "androidSdkNdk": tools.get("sdkmanager") is None,
            "realDevice": tools.get("adb") is None,
            "gatePinsFullHistory": "not-run in harness; see report",
        },
        "productTrackedChanged": product_changed,
        "fixtureSummary": "fixture-summary.json",
    }
    (out / "summary.json").write_text(json.dumps(summary, indent=2, ensure_ascii=False) + "\n")
    lines = [
        f"# V14 build acceptance summary ({args.label})",
        "",
        f"- Baseline SHA: {args.baseline_sha}",
        f"- Tested SHA: {git_head}",
        f"- Branch: {git_branch}",
        f"- Overall: {overall}",
        f"- Tool versions: Python {tools.get('python')}; Node {tools.get('node')}; Git {tools.get('git')}; "
        f"Java {tools.get('java') or 'MISSING'}; Flutter {tools.get('flutter') or 'MISSING'}; ADB {tools.get('adb') or 'MISSING'}",
        "",
        "| Suite | Status | Detail | Wall ms |",
        "|---|---|---|---:|",
    ]
    for s in suites:
        lines.append(f"| {s['name']} | {s['status']} | {s['detail']} | {s.get('wallMs', '')} |")
    lines += ["", "Blocked/skipped are not counted as passes. See README for untested device items.", ""]
    (out / "SUMMARY.md").write_text("\n".join(lines))
    # cleanup transient work dirs inside the evidence folder (keep JSON summaries)
    for transient in (out / ".self-work", out / ".v12-work"):
        if transient.exists():
            shutil.rmtree(transient, ignore_errors=True)
    return 0 if not failures else 1


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--product-root", type=Path, required=True)
    parser.add_argument("--out", type=Path)
    parser.add_argument("--label", default="v13-baseline")
    parser.add_argument("--baseline-sha", default=BASELINE_SHA)
    parser.add_argument("--baseline-fixtures", type=Path)
    parser.add_argument("--reference-v12", type=Path)
    parser.add_argument("--node", default=None)
    parser.add_argument("--v12-repeat", type=int, default=1)
    parser.add_argument("--skip-v13-node", action="store_true")
    parser.add_argument("--skip-plugins", action="store_true")
    parser.add_argument("--skip-v12", action="store_true")
    parser.add_argument("--skip-python", action="store_true")
    args = parser.parse_args()
    return run_acceptance(args)


if __name__ == "__main__":
    raise SystemExit(main())

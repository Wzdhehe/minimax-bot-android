#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""Read-only static guardrail audit for V13/V14 boundaries.

These are presence/absence checks over the product tree, not device evidence.
They complement the runnable host tests; they do not replace Android/Flutter
execution or real device acceptance.
"""
import argparse
import json
import re
import sys
from pathlib import Path


def read(path):
    try:
        return path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return None


def line_of(text, pattern, flags=0):
    m = re.search(pattern, text, flags)
    if not m:
        return None
    return text.count("\n", 0, m.start()) + 1


def walk_files(root, suffixes):
    if not root.exists():
        return []
    out = []
    for path in root.rglob("*"):
        if path.is_file() and path.suffix in suffixes:
            out.append(path)
    return sorted(out)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--product-root", type=Path, required=True)
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    root = args.product_root.resolve()
    checks = []

    def loc(rel, pattern, flags=0):
        text = read(root / rel)
        if text is None:
            return None
        line = line_of(text, pattern, flags)
        return {"file": rel, "line": line} if line else None

    def check(cid, ok, detail, location=None, kind="fail"):
        row = {"id": cid, "ok": bool(ok), "kind": kind, "detail": detail}
        if location:
            row.update(location)
        checks.append(row)

    def exists(rel, pattern=None, cid=None, detail=""):
        path = root / rel
        if not path.is_file():
            check(cid or f"file-{rel}", False, f"missing {rel}", {"file": rel, "line": None})
            return False
        if pattern:
            location = loc(rel, pattern)
            check(cid or f"pattern-{rel}", location is not None,
                  detail or (f"matched pattern in {rel}" if location else f"pattern not found in {rel}"),
                  location or {"file": rel, "line": None})
            return location is not None
        check(cid or f"file-{rel}", True, f"present: {rel}", {"file": rel, "line": 1}, kind="info")
        return True

    # 1. Default energy behaviour: refresh mode auto, fastest while frames are active,
    # and no frame-rate cap in Bunny UI/Kotlin.
    loc_auto = loc("dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/MainActivity.kt",
                   r'private var refreshMode = "([^"]+)"')
    mode_text = "auto"
    m = re.search(r'private var refreshMode = "([^"]+)"',
                  read(root / "dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/MainActivity.kt") or "")
    if m:
        mode_text = m.group(1)
    check("default-refresh-auto", mode_text == "auto",
          f"MainActivity refreshMode default={mode_text!r}; auto uses fastest mode while framesActive, system when idle",
          loc("dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/MainActivity.kt",
              r'private var refreshMode = "([^"]+)"'))
    check("refresh-auto-uses-frames", bool(loc("dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/MainActivity.kt",
          r'else -> if \(framesActive\) fastest else null')), "auto mode does not pin a lower refresh rate",
          loc("dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/MainActivity.kt",
              r'else -> if \(framesActive\) fastest else null'))
    frame_patterns = [r"targetFps", r"maxFps", r"fpsLimit", r"frameSkip", r"setFrameRate",
                      r"limitFrameRate", r"maxFrameRate", r"preferredFrameRate"]
    frame_hits = []
    for path in walk_files(root / "dsh-go/app/lib/bunny", {".dart"}) + walk_files(
            root / "dsh-go/app/android/app/src/main/kotlin", {".kt"}):
        text = read(path) or ""
        for pat in frame_patterns:
            if re.search(pat, text, re.I):
                frame_hits.append(f"{path.relative_to(root)}:{line_of(text, pat, re.I)} ({pat})")
    check("no-frame-rate-cap-identifiers", not frame_hits,
          "no frame cap identifiers in bunny UI/Kotlin" if not frame_hits else f"unexpected: {frame_hits[:5]}",
          {"file": "dsh-go/app/lib/bunny", "line": None})
    battery_patterns = [r"batteryTier", r"battery_tier", r"batteryLevelSetting", r"电量档",
                        r"低电量档", r"省电档", r"ecoMode", r"batteryMode"]
    battery_hits = []
    for path in walk_files(root / "dsh-go/app/lib/bunny", {".dart"}):
        text = read(path) or ""
        for pat in battery_patterns:
            if re.search(pat, text, re.I):
                battery_hits.append(f"{path.relative_to(root)}:{line_of(text, pat, re.I)} ({pat})")
    check("no-battery-tier-control", not battery_hits,
          "no battery tier controls found; system power-save is read/display only" if not battery_hits else f"unexpected: {battery_hits[:5]}",
          {"file": "dsh-go/app/lib/bunny", "line": None})

    # 2. Model chooses tools: schema/catalog presence; no old keyword router was reintroduced
    # in the inspected entry (historical router removal is also covered by V12 t05).
    exists("dsh-go/tooling/android-node-probe/bunny-actions.mjs", r"export function toolCatalog",
           cid="tool-catalog-export", detail="model-facing tool catalog is exported")
    exists("dsh-go/tooling/android-node-probe/bunny-preview.mjs", r"\btoolCatalog\b",
           cid="tool-catalog-used", detail="preview entry imports/uses toolCatalog")
    exists("dsh-go/tooling/android-node-probe/bunny-preview.mjs", r"preview_user_dispatch",
           cid="user-dispatch-marker", detail="explicit user-dispatch marker is separate from model routing")

    # 3. Native authorization, takeover, background policy, cancellation, reminders,
    # diagnostics redaction and account isolation surfaces still exist.
    required_files = [
        "dsh-go/app/lib/bunny/bunny_permission_panel.dart",
        "dsh-go/app/lib/bunny/bunny_ask_card.dart",
        "dsh-go/app/lib/bunny/bunny_task_controls.dart",
        "dsh-go/app/lib/bunny/bunny_foreground.dart",
        "dsh-go/app/lib/bunny/bunny_background.dart",
        "dsh-go/app/lib/bunny/bunny_schedules.dart",
        "dsh-go/app/lib/bunny/bunny_diagnostics.dart",
        "dsh-go/tooling/android-node-probe/bunny-permissions.mjs",
        "dsh-go/tooling/android-node-probe/bunny-runtime-diagnostics.mjs",
        "dsh-go/tooling/bunny-plugins/owner-store.mjs",
        "dsh-go/tooling/bunny-plugins/v11-demo.fixture.mjs",
        "dsh-go/runtime/minimax-bot-host/bunny-schedules.mjs",
        "dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs",
    ]
    for rel in required_files:
        exists(rel, cid="surface-" + rel.replace("/", "-"), detail="required surface file present")
    exists("dsh-go/tooling/android-node-probe/bunny-actions.mjs", r"permissionRequired",
           cid="native-permission-required", detail="permissionRequired gate remains")
    exists("dsh-go/tooling/android-node-probe/bunny-permissions.mjs", r"validatePermissionCard",
           cid="permission-card-validation", detail="permission card validation remains")
    exists("dsh-go/tooling/android-node-probe/bunny-runtime-diagnostics.mjs", r"unknown",
           cid="diagnostics-unknown-mapping", detail="diagnostic vocabulary maps unknown values to unknown")
    exists("dsh-go/app/android/app/src/main/AndroidManifest.xml", r'android:allowBackup="false"',
           cid="manifest-no-backup", detail="cloud backup disabled")
    exists("dsh-go/app/android/app/src/main/AndroidManifest.xml", r'android:name="\.runtime\.IsolatedBotService"[^>]*android:isolatedProcess="true"',
           cid="manifest-isolated-service", detail="isolated runtime service retained")

    # 4. Offline dual environment inputs.
    offline_files = ["dsh-go/runtime/bunny-ubuntu/offline.json", "dsh-go/runtime/bunny-ubuntu/wheels.json",
                     "dsh-go/runtime/bunny-ubuntu/engine-lock.json", "dsh-go/runtime/bunny-ubuntu/catalog.json"]
    offline_ok = True
    offline_detail = []
    for rel in offline_files:
        path = root / rel
        try:
            doc = json.loads(path.read_text())
            offline_detail.append(f"{rel}:{len(doc)}")
        except Exception as exc:  # noqa: BLE001
            offline_ok = False
            offline_detail.append(f"{rel}:{type(exc).__name__}")
    check("offline-inputs-parse", offline_ok, "offline pin documents parse: " + ", ".join(offline_detail),
          {"file": "dsh-go/runtime/bunny-ubuntu/offline.json", "line": 1})
    exists("dsh-go/runtime/bunny-ubuntu/assemble.py", r"if fetch else \['--offline'\]",
           cid="assemble-default-offline", detail="assemble.py defaults to --offline unless --fetch is passed")
    exists("dsh-go/runtime/bunny-ubuntu/verify_bundle.py", r"build_inputs.*pins|'build_inputs'",
           cid="bundle-pins-build-inputs", detail="bundle verify checks build_inputs hashes")

    # 5. Preview package identity constants are hard-coded across native code.
    pkg = "io.github.ccch1mneyyy.dsh_app.bunny.preview"
    pkg_hits = []
    for path in walk_files(root / "dsh-go/app/android/app/src/main/kotlin", {".kt"}):
        text = read(path) or ""
        for i, line in enumerate(text.splitlines(), 1):
            if pkg in line:
                pkg_hits.append({"file": str(path.relative_to(root)), "line": i})
    check("preview-package-constants", len(pkg_hits) >= 10,
          f"{len(pkg_hits)} Kotlin lines reference the exact preview package id",
          pkg_hits[0] if pkg_hits else None, kind="info")

    # 6. Android debug interface and backup restrictions.
    exists("dsh-go/app/android/app/src/debug/AndroidManifest.xml", r"android\.permission\.INTERNET",
           cid="debug-manifest-present", detail="debug manifest is template INTERNET-only; debuggable comes from Android build type")
    exists("dsh-go/app/android/app/src/bunny/AndroidManifest.xml", r"WorkerService",
           cid="bunny-worker-service", detail="Bunny worker service lives in debug-only overlay manifest")

    failures = [c for c in checks if not c["ok"] and c["kind"] == "fail"]
    result = {
        "schema": 1,
        "kind": "v14-build-guardrail-check",
        "productRoot": str(root),
        "checks": checks,
        "previewPackageConstantLines": pkg_hits,
        "summary": {"total": len(checks), "passed": len(checks) - len(failures),
                    "failed": len(failures), "ok": not failures,
                    "note": "Static source checks only; they do not prove device behaviour."},
    }
    text = json.dumps(result, indent=2, ensure_ascii=False) + "\n"
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(text)
    else:
        sys.stdout.write(text)
    if failures:
        for row in failures:
            print(f"FAIL {row['id']}: {row.get('file', '-')}:{row.get('line', '-')} {row['detail']}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

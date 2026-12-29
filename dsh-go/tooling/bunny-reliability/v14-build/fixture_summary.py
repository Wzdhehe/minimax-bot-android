#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""Read-only fixture summary: pinned inputs, locks, build-chain files and tool versions.

The summary is used to compare a later integration SHA against the V13 baseline
without changing the product tree. No source file is modified.
"""
import argparse
import hashlib
import json
import platform
import shutil
import subprocess
import sys
from pathlib import Path

SCHEMA = 1
BASELINE_SHA = "20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff"
KEY_FILES = [
    ".github/workflows/bunny-arm64-preview.yml",
    ".github/workflows/android-node-arm64-source.yml",
    "dsh-go/tooling/bunny-arm64/release.sh",
    "dsh-go/tooling/bunny-arm64/release.py",
    "dsh-go/tooling/bunny-arm64/gate.py",
    "dsh-go/tooling/bunny-arm64/apk_inventory.py",
    "dsh-go/tooling/bunny-arm64/dependencies.sh",
    "dsh-go/tooling/bunny-arm64/test_release.py",
    "dsh-go/tooling/bunny-arm64/test_release_guest.py",
    "dsh-go/tooling/bunny-arm64/test_release_inventory.py",
    "dsh-go/tooling/bunny-arm64/device.py",
    "dsh-go/tooling/android-node-probe/run-bunny-arm64-device.py",
    "dsh-go/tooling/android-node-probe/prepare-arm64-node.py",
    "dsh-go/tooling/android-node-probe/prepare-sqlite.py",
    "dsh-go/tooling/android-node-probe/prepare-backup.py",
    "dsh-go/tooling/android-node-probe/build-arm64-source.py",
    "dsh-go/tooling/android-node-probe/build-source.py",
    "dsh-go/tooling/android-node-probe/node-arm64-candidate.json",
    "dsh-go/tooling/android-node-probe/node-arm64-source-build.json",
    "dsh-go/tooling/android-node-probe/node-runtime-pin.json",
    "dsh-go/tooling/android-node-probe/node-source-build.json",
    "dsh-go/tooling/android-node-probe/sqlite-runtime-pin.json",
    "dsh-go/runtime/bunny-ubuntu/assemble.py",
    "dsh-go/runtime/bunny-ubuntu/build_image.py",
    "dsh-go/runtime/bunny-ubuntu/stage_engine.py",
    "dsh-go/runtime/bunny-ubuntu/verify_bundle.py",
    "dsh-go/runtime/bunny-ubuntu/fetch_inputs.py",
    "dsh-go/runtime/bunny-ubuntu/engine-lock.json",
    "dsh-go/runtime/bunny-ubuntu/wheels.json",
    "dsh-go/runtime/bunny-ubuntu/offline.json",
    "dsh-go/runtime/bunny-ubuntu/catalog.json",
    "dsh-go/runtime/bunny-ubuntu/catalog.py",
    "dsh-go/app/android/app/build.gradle.kts",
    "dsh-go/app/android/settings.gradle.kts",
    "dsh-go/app/android/gradle.properties",
    "dsh-go/app/android/app/src/main/AndroidManifest.xml",
    "dsh-go/app/android/app/src/debug/AndroidManifest.xml",
    "dsh-go/app/android/app/src/profile/AndroidManifest.xml",
    "dsh-go/app/android/app/src/bunny/AndroidManifest.xml",
    "dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/runtime/BotCodeAssets.kt",
    "dsh-go/app/android/app/src/test/kotlin/io/github/ccch1mneyyy/dsh_app/runtime/BotCodeAssetsTest.kt",
    "dsh-go/app/pubspec.yaml",
    "dsh-go/app/pubspec.lock",
    "dsh-go/tooling/bunny-plugins/package.json",
    "dsh-go/tooling/bunny-plugins/package-lock.json",
    "dsh-go/tooling/bunny-plugins/build.mjs",
    "dsh-go/tooling/mobile-runtime-bundle/package.json",
    "dsh-go/tooling/mobile-runtime-bundle/package-lock.json",
    "dsh-go/tooling/model-sdk-probe/package.json",
    "dsh-go/tooling/model-sdk-probe/package-lock.json",
]
OPTIONAL_FILES = [
    "dsh-go/tooling/bunny-plugins/mobile.generated.mjs",
    "dsh-go/tooling/bunny-plugins/official.generated.mjs",
    "dsh-go/tooling/bunny-plugins/bunny-plugins.generated.mjs",
    "dsh-go/tooling/bunny-plugins/account-core.generated.mjs",
    "dsh-go/tooling/bunny-plugins/bunny-account.generated.mjs",
    "dsh-go/tooling/bunny-plugins/mobile-notices.generated.txt",
]


def sha256(path):
    h = hashlib.sha256()
    with path.open("rb") as src:
        for block in iter(lambda: src.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


def file_row(root, rel, required):
    path = root / rel
    if not path.is_file():
        return {"path": rel, "exists": False, "required": required}
    return {"path": rel, "exists": True, "required": required,
            "bytes": path.stat().st_size, "sha256": sha256(path)}


def command_version(args):
    if not shutil.which(args[0]):
        return None
    try:
        out = subprocess.run(args, capture_output=True, text=True, timeout=15)
    except Exception as exc:  # noqa: BLE001 - environment probe only
        return f"error: {type(exc).__name__}"
    text = (out.stdout or out.stderr).strip().splitlines()
    return text[0][:240] if text else "(no output)"


def tool_versions():
    rows = {
        "python": sys.version.split()[0],
        "platform": platform.platform(),
        "machine": platform.machine(),
        "git": command_version(["git", "--version"]),
        "node": command_version(["node", "--version"]),
        "java": command_version(["java", "-version"]),
        "javac": command_version(["javac", "-version"]),
        "gradle": command_version(["gradle", "--version"]),
        "flutter": command_version(["flutter", "--version"]),
        "dart": command_version(["dart", "--version"]),
        "adb": command_version(["adb", "version"]),
        "zstd": command_version(["zstd", "--version"]),
        "gcc": command_version(["gcc", "--version"]),
        "unzip": command_version(["unzip", "-v"]),
    }
    return rows


def git_info(root):
    info = {"head": None, "branch": None, "tracked_status": None}
    if not (root / ".git").exists():
        return info

    def run(*args):
        return subprocess.check_output(["git", "-C", str(root), *args], text=True).strip()

    try:
        info["head"] = run("rev-parse", "HEAD")
        info["branch"] = run("branch", "--show-current") or "(detached)"
        info["tracked_status"] = run("status", "--porcelain", "--untracked-files=no")
    except Exception as exc:  # noqa: BLE001
        info["error"] = type(exc).__name__
    return info


def collect(root, reference_v12=None):
    root = Path(root).resolve()
    files = [file_row(root, rel, True) for rel in KEY_FILES]
    optional = [file_row(root, rel, False) for rel in OPTIONAL_FILES]
    data = {
        "schema": SCHEMA,
        "kind": "v14-build-fixture-summary",
        "baselineSha": BASELINE_SHA,
        "git": git_info(root),
        "tools": tool_versions(),
        "files": files,
        "optionalGenerated": optional,
        "fixtureSpec": {
            "syntheticApk": {
                "id": "v14-synthetic-apk-v1",
                "generator": "apk_attribution.py --self-test",
                "description": "Deterministic synthetic ZIP with representative preview categories; not a real APK and not V13 size evidence.",
            },
            "v12Reference": {
                "commit": "e0d2a038d575e0e8ae8d1344b3553fdc27fc0918",
                "branch": "qa/v12-combined-final",
                "independentDirectory": True,
                "path": str(reference_v12) if reference_v12 else None,
            },
            "samplePolicy": {
                "hostTimingRuns": 5,
                "warmupRuns": 1,
                "deviceRuns": "not-run",
            },
        },
    }
    return data


def compare(base, cand):
    def index(doc):
        return {row["path"]: row for row in doc.get("files", [])}

    a, b = index(base), index(cand)
    changed, added, removed = [], [], []
    for rel in sorted(set(a) | set(b)):
        old, new = a.get(rel), b.get(rel)
        if old is None:
            added.append(rel)
        elif new is None:
            removed.append(rel)
        elif old.get("sha256") != new.get("sha256") or old.get("exists") != new.get("exists"):
            changed.append(rel)
    tool_diff = {}
    for key, value in cand.get("tools", {}).items():
        if base.get("tools", {}).get(key) != value:
            tool_diff[key] = {"baseline": base.get("tools", {}).get(key), "candidate": value}
    return {"changed": changed, "added": added, "removed": removed, "tools": tool_diff,
            "baselineHead": base.get("git", {}).get("head"),
            "candidateHead": cand.get("git", {}).get("head")}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--product-root", type=Path, required=True)
    parser.add_argument("--out", type=Path)
    parser.add_argument("--reference-v12", type=Path)
    parser.add_argument("--compare", type=Path, help="Baseline fixture JSON to diff against")
    args = parser.parse_args()
    doc = collect(args.product_root, args.reference_v12)
    if args.compare:
        baseline = json.loads(args.compare.read_text())
        doc["deltaVs"] = {"path": str(args.compare), **compare(baseline, doc)}
    text = json.dumps(doc, indent=2, ensure_ascii=False) + "\n"
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(text)
        print(f"wrote {args.out}")
    else:
        sys.stdout.write(text)
    if args.compare and (doc["deltaVs"]["changed"] or doc["deltaVs"]["added"] or doc["deltaVs"]["removed"]):
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""Static, read-only verification of the V13 Bunny ARM64 Preview chain.

Checks workflow -> release.sh -> assemble.py -> Gradle -> release.py /
device verifier, Artifact pins and the Preview debug-only runtime gate.
Every check records the current file and line number, so a later integration
SHA that drifts the chain is visible instead of silently accepted.
"""
import argparse
import hashlib
import json
import re
import sys
from pathlib import Path

WF = ".github/workflows/bunny-arm64-preview.yml"
RELEASE_SH = "dsh-go/tooling/bunny-arm64/release.sh"
RELEASE_PY = "dsh-go/tooling/bunny-arm64/release.py"
GATE_PY = "dsh-go/tooling/bunny-arm64/gate.py"
DEPS_SH = "dsh-go/tooling/bunny-arm64/dependencies.sh"
ASSEMBLE = "dsh-go/runtime/bunny-ubuntu/assemble.py"
BUILD_GRADLE = "dsh-go/app/android/app/build.gradle.kts"
MAIN_MANIFEST = "dsh-go/app/android/app/src/main/AndroidManifest.xml"
BUNNY_MANIFEST = "dsh-go/app/android/app/src/bunny/AndroidManifest.xml"
PROFILE_MANIFEST = "dsh-go/app/android/app/src/profile/AndroidManifest.xml"
DEVICE_PY = "dsh-go/tooling/android-node-probe/run-bunny-arm64-device.py"
ASSETS_KT = "dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/runtime/BotCodeAssets.kt"
ASSETS_TEST = "dsh-go/app/android/app/src/test/kotlin/io/github/ccch1mneyyy/dsh_app/runtime/BotCodeAssetsTest.kt"
CANDIDATE = "dsh-go/tooling/android-node-probe/node-arm64-candidate.json"
SOURCE_PIN = "dsh-go/tooling/android-node-probe/node-arm64-source-build.json"
SQLITE_PIN = "dsh-go/tooling/android-node-probe/sqlite-runtime-pin.json"
PREP_ARM64 = "dsh-go/tooling/android-node-probe/prepare-arm64-node.py"


def sha256_bytes(data):
    return hashlib.sha256(data).hexdigest()


class Chain:
    def __init__(self, root):
        self.root = Path(root).resolve()
        self.checks = []
        self.hashes = {}
        self._cache = {}

    def text(self, rel):
        if rel not in self._cache:
            path = self.root / rel
            self._cache[rel] = path.read_text(encoding="utf-8") if path.is_file() else None
        return self._cache[rel]

    def find(self, rel, pattern, flags=0):
        text = self.text(rel)
        if text is None:
            return None
        m = re.search(pattern, text, flags)
        if not m:
            return None
        line = text.count("\n", 0, m.start()) + 1
        snippet = text[m.start():m.end()].replace("\n", " ")
        return {"file": rel, "line": line, "match": snippet[:240]}

    def check(self, cid, ok, detail="", loc=None, severity="fail"):
        row = {"id": cid, "ok": bool(ok), "severity": severity, "detail": detail}
        if loc:
            row.update(loc)
        self.checks.append(row)
        return row

    def require(self, cid, rel, pattern, detail="", flags=0):
        loc = self.find(rel, pattern, flags)
        self.check(cid, loc is not None, detail if loc is None else f"matched: {loc['match']}", loc)
        return loc

    def forbid(self, cid, rel, pattern, detail="", flags=0):
        loc = self.find(rel, pattern, flags)
        self.check(cid, loc is None, detail if loc is None else f"unexpected match: {loc['match']}", loc)

    def hash_file(self, rel):
        path = self.root / rel
        if path.is_file():
            self.hashes[rel] = sha256_bytes(path.read_bytes())

    def run(self):
        # --- Workflow ---
        self.require("workflow-dispatch", WF, r"workflow_dispatch:")
        self.require("workflow-push-feat-t-plugins", WF, r"branches:\s*\[feat/t-plugins\]")
        self.require("workflow-repo-id", WF, r"github\.repository_id\s*==\s*'1442982636'")
        self.require("workflow-ref-feat-t-plugins", WF, r"github\.ref\s*==\s*'refs/heads/feat/t-plugins'")
        self.require("workflow-source-run-verify", WF, r"verify-arm64-source-run\.py")
        self.require("workflow-gate-pins", WF, r'gate\.py" pins')
        self.require("workflow-release-unit-tests", WF, r"unittest discover -s \"\$A\" -p 'test_release\*\.py'")
        self.require("workflow-node-pin", WF, r"node-version:\s*24\.22\.2")
        self.require("workflow-java-pin", WF, r"java-version:\s*'17\.0\.17\+10'")
        self.require("workflow-android-sdk", WF, r"platforms;android-36.*build-tools;36\.0\.0.*ndk;27\.3\.13750724.*cmake;3\.22\.1")
        self.require("workflow-assemble-verify", WF, r"assemble\.py\" --verify-only")
        self.require("workflow-dependencies", WF, r"dependencies\.sh")
        self.require("workflow-release-sh", WF, r"release\.sh")
        self.require("workflow-publish-artifact", WF, r"gh release create.*--draft.*--prerelease")
        self.require("workflow-no-publish-default", WF, r"default: false")

        # --- dependencies.sh pins ---
        self.require("deps-runtime-source-pin", DEPS_SH, r"MiniMax-AI/minimax-code 787f87af8420e55fb7f3c51e254db696e6eb3ab2")
        self.require("deps-official-pin", DEPS_SH, r"MiniMax-AI/minimax-code 83d6ef829e74471eef2ab0adfac9fad361c71967")
        self.require("deps-webui-pin", DEPS_SH, r"mcode-webui/minimax-code 78ff70e617f6a778b799f2759d4b362de9fa512f")
        self.require("deps-flutter-version", DEPS_SH, r"branch 3\.50\.3")
        self.require("deps-flutter-commit", DEPS_SH, r"493b58a7f990b9f69491a0116208c713946ece77")
        self.require("deps-no-key-properties", DEPS_SH, r"test ! -e dsh-go/app/android/key\.properties")
        self.require("deps-pub-enforce-lockfile", DEPS_SH, r"flutter pub get --enforce-lockfile")
        self.require("deps-gradle-wrapper", DEPS_SH, r"gradle-9\.3\.1-all\.zip")

        # --- release.sh ---
        self.require("release-single-arm64", RELEASE_SH, r"bunnySingleArm64=true")
        self.require("release-gate-prepare", RELEASE_SH, r'gate\.py" prepare')
        self.require("release-gate-verify", RELEASE_SH, r'gate\.py" verify')
        self.require("release-assemble-build-apk", RELEASE_SH, r'assemble\.py" --build-apk')
        self.require("release-debug-apk-path", RELEASE_SH, r"app-arm64-debug\.apk")
        self.require("release-bridge-verify", RELEASE_SH, r"verify_bundle\.py.*--apk.*--bridge")
        self.require("release-report-apk", RELEASE_SH, r'release\.py" apk')

        # --- assemble.py ---
        loc = self.require("assemble-debug-build", ASSEMBLE, r"flutter'?,\s*'build',\s*'apk',\s*'--debug'", flags=re.S)
        if not loc:
            self.require("assemble-debug-build-alt", ASSEMBLE, r"--debug")
        self.require("assemble-target-arm64", ASSEMBLE, r"--target-platform'?,\s*'android-arm64'")
        self.require("assemble-flavor-arm64", ASSEMBLE, r"--flavor'?,\s*'arm64'")
        self.require("assemble-preview-define", ASSEMBLE, r"--dart-define=BUNNY_PREVIEW=true")
        self.require("assemble-ubuntu-required", ASSEMBLE, r"bunnyUbuntuMode='?required'?")
        self.require("assemble-ubuntu-bundle", ASSEMBLE, r"ORG_GRADLE_PROJECT_bunnyUbuntuBundle")

        # --- Gradle ---
        self.require("gradle-preview-appid", BUILD_GRADLE, r'io\.github\.ccch1mneyyy\.dsh_app\.bunny\.preview')
        self.require("gradle-product-appid", BUILD_GRADLE, r'io\.github\.ccch1mneyyy\.dsh_app\.mbot')
        self.require("gradle-namespace", BUILD_GRADLE, r'namespace = "io\.github\.ccch1mneyyy\.dsh_app"')
        self.require("gradle-minsdk26", BUILD_GRADLE, r"minSdk = 26")
        self.require("gradle-targetsdk36", BUILD_GRADLE, r"targetSdk = 36")
        self.require("gradle-arm64-abi", BUILD_GRADLE, r'ndk \{[^}]*abiFilters \+= "arm64-v8a"', flags=re.S)
        self.require("gradle-preview-debug-overlay", BUILD_GRADLE, r'if \(bunnyPreview\) getByName\("debug"\)\.apply \{[^}]*manifest\.srcFile\("src/bunny/AndroidManifest\.xml"\)', flags=re.S)
        self.require("gradle-single-variant-arm64debug", BUILD_GRADLE, r'if \(variant\.name != "arm64Debug"\) variant\.enable = false')
        self.require("gradle-single-variant-requires-ubuntu", BUILD_GRADLE, r'require\(ubuntuMode == "required" && ubuntuBundle != null\)')
        self.require("gradle-preview-debug-only-pre", BUILD_GRADLE, r'if \(bunnyPreview && name !in setOf\("preX64DebugBuild", "preArm64DebugBuild"\)\)')
        self.require("gradle-verify-ubuntu-pre", BUILD_GRADLE, r'tasks\.configureEach \{ if \(name == "preArm64DebugBuild"\) dependsOn\(checkUbuntu\) \}')
        self.require("gradle-release-signing-fallback-debug", BUILD_GRADLE, r'signingConfig = signingConfigs\.getByName\(if \(keyProps\.isEmpty\) "debug" else "release"\)')
        self.require("gradle-no-legacy-packaging", BUILD_GRADLE, r"useLegacyPackaging = false")
        self.require("gradle-keep-debug-symbols", BUILD_GRADLE, r"keepDebugSymbols \+=")
        self.require("gradle-nocompress-archive", BUILD_GRADLE, r'noCompress \+= listOf\("gz", "xz", "zst", "tar"\)')
        self.forbid("gradle-no-profile-preview-overlay", BUILD_GRADLE, r'getByName\("profile"\)')

        # --- manifests ---
        self.require("main-manifest-no-backup", MAIN_MANIFEST, r'android:allowBackup="false"')
        self.require("main-manifest-extract-native-false", MAIN_MANIFEST, r'android:extractNativeLibs="false"')
        self.require("main-manifest-network-security", MAIN_MANIFEST, r'android:networkSecurityConfig="@xml/network_security_config"')
        self.require("main-manifest-isolated-service", MAIN_MANIFEST, r'android:name="\.runtime\.IsolatedBotService"[^>]*android:isolatedProcess="true"', flags=re.S)
        self.require("main-manifest-sqlite-backup-isolated", MAIN_MANIFEST, r'android:name="\.isolation\.SqliteBackupService"[^>]*android:isolatedProcess="true"', flags=re.S)
        self.require("main-manifest-remove-secure-settings", MAIN_MANIFEST, r'WRITE_SECURE_SETTINGS" tools:node="remove"')
        self.require("bunny-manifest-phone-disabled", BUNNY_MANIFEST, r'BunnyPhoneService"[^>]*android:enabled="false"', flags=re.S)
        self.require("bunny-manifest-worker-isolated", BUNNY_MANIFEST, r'WorkerService"[^>]*android:isolatedProcess="true"', flags=re.S)
        self.require("profile-manifest-internet-only", PROFILE_MANIFEST, r'android\.permission\.INTERNET')
        profile_text = self.text(PROFILE_MANIFEST) or ""
        self.check("profile-manifest-no-bunny-overlay", "src/bunny" not in profile_text and "BunnyPhoneService" not in profile_text and "WorkerService" not in profile_text,
                   "profile source manifest has only INTERNET; Bunny overlay is debug-only", {"file": PROFILE_MANIFEST, "line": 1})

        # --- release.py ---
        self.require("release-py-package", RELEASE_PY, r"PACKAGE = 'io\.github\.ccch1mneyyy\.dsh_app\.bunny\.preview'")
        self.require("release-py-forbidden-perms", RELEASE_PY, r"WRITE_SECURE_SETTINGS.*MANAGE_EXTERNAL_STORAGE.*READ_PHONE_STATE")
        self.require("release-py-isolated-services", RELEASE_PY, r"for suffix in \('\.runtime\.IsolatedBotService','bunny\.ubuntu\.WorkerService','\.isolation\.SqliteBackupService'\)")
        self.require("release-py-phone-disabled", RELEASE_PY, r"phone_not_opt_in")
        self.require("release-py-arm64-only", RELEASE_PY, r"n\.startswith\('lib/arm64-v8a/'\)")
        self.require("release-py-forbidden-ext", RELEASE_PY, r"\.apk','\.jks','\.keystore")
        self.require("release-py-credential-scan", RELEASE_PY, r"possible_credential")
        self.require("release-py-required-runtime", RELEASE_PY, r"for name in \('libnode\.so','kernel\.dat','root\.dat'\)")
        self.require("release-py-guest-boot", RELEASE_PY, r"files = json\.loads\(z\.read\(manifest\)\)\['files'\]")
        self.require("release-py-debug-metadata", RELEASE_PY, r"variant='arm64Debug',signing='ephemeral debug'")
        self.require("release-py-preview-temp-cert-text", RELEASE_PY, r"Temporary debug certificate")

        # --- gate / device verifier ---
        self.require("gate-pins-provenance", GATE_PY, r"def provenance\(\):")
        self.require("gate-verify-staging", GATE_PY, r"def verify_staging\(record\):")
        self.require("gate-apk-gate", GATE_PY, r"def apk_gate\(sdk, apk\):")
        self.require("device-preview-package", DEVICE_PY, r"PACKAGE = common\.PREVIEW")
        self.require("device-preview-package-def", "dsh-go/tooling/android-node-probe/run-bunny-device.py", r"PREVIEW = 'io\.github\.ccch1mneyyy\.dsh_app\.bunny\.preview'")
        self.require("device-requires-debuggable", DEVICE_PY, r"application-debuggable.*not_debuggable", flags=re.S)
        self.require("device-requires-16k", DEVICE_PY, r"zipalign.*-P.*16|zip_not_16k_aligned")
        self.require("device-requires-stored-libs", DEVICE_PY, r"entry\.compress_type == zipfile\.ZIP_STORED")
        self.require("device-elf-16k", DEVICE_PY, r"elf_not_16k_aligned")

        # --- Preview runtime asset gate ---
        self.require("assets-preview-pin", ASSETS_KT, r'if \(preview\) "787f87af8420e55fb7f3c51e254db696e6eb3ab2"')
        self.require("assets-preview-requires-debuggable", ASSETS_KT, r"if \(preview && \(!debuggable \|\| layout != RuntimeDatabaseLayout\.BUNNY \|\| manifest\.optInt\(\"schemaVersion\"\) != 1\)\)")
        self.require("assets-test-asserts-debug-required", ASSETS_TEST, r"previewRequiresDebugDualLayoutAndDedicatedPin[\s\S]*?assets\(debug = false\)")
        self.require("preview-comment-debug-only", "dsh-go/tooling/android-node-probe/bunny-preview.mjs", r"Separate debug application only")

        # --- pin metadata and content checks ---
        cand_path = self.root / CANDIDATE
        source_path = self.root / SOURCE_PIN
        sqlite_path = self.root / SQLITE_PIN
        if cand_path.is_file() and source_path.is_file():
            cand = json.loads(cand_path.read_text())
            pin = json.loads(source_path.read_text())
            self.check("pin-candidate-not-admitted", cand.get("admittedForProduct") is False,
                       f"admittedForProduct={cand.get('admittedForProduct')}", {"file": CANDIDATE, "line": 1})
            self.check("pin-arm64-api26", cand.get("abi") == "arm64-v8a" and cand.get("androidApi") == 26,
                       f"abi={cand.get('abi')} api={cand.get('androidApi')}", {"file": CANDIDATE, "line": 1})
            self.check("pin-source-candidate-only", pin.get("candidateOnly") is True and pin.get("intl") == "full-icu"
                       and pin.get("abi") == "arm64-v8a" and pin.get("androidApi") == 26,
                       f"candidateOnly={pin.get('candidateOnly')} intl={pin.get('intl')} abi={pin.get('abi')}", {"file": SOURCE_PIN, "line": 1})
            self.check("pin-version-match", cand.get("versions", {}).get("node") == pin.get("version") == "24.22.2",
                       f"record={cand.get('versions', {}).get('node')} source={pin.get('version')}", {"file": SOURCE_PIN, "line": 1})
            self.check("pin-ndk-match", cand.get("ndkRevision") == pin.get("ndkRevision") == "27.3.13750724",
                       f"record={cand.get('ndkRevision')} source={pin.get('ndkRevision')}", {"file": SOURCE_PIN, "line": 1})
            self.check("pin-modules-icu", cand.get("versions", {}).get("modules") == "137" and cand.get("versions", {}).get("icu") == "78.3",
                       f"versions={cand.get('versions')}", {"file": CANDIDATE, "line": 1})
            # Verify current producer inputs without requiring full git history.
            inputs = cand.get("producer", {}).get("inputs", {})
            mismatches = []
            for rel, expected in sorted(inputs.items()):
                path = self.root / rel
                actual = sha256_bytes(path.read_bytes()) if path.is_file() else None
                if actual != expected:
                    mismatches.append({"path": rel, "expected": expected, "actual": actual})
            self.check("pin-producer-input-hashes", not mismatches,
                       f"checked {len(inputs)} producer inputs; mismatches={mismatches[:3]}",
                       {"file": CANDIDATE, "line": 1})
            self.hashes["pin:producerCommit"] = cand.get("producer", {}).get("commit")
            self.hashes["pin:archiveSha256"] = cand.get("archiveSha256")
            self.hashes["pin:librarySha256"] = cand.get("librarySha256")
        else:
            self.check("pin-files-present", False, "missing arm64 candidate or source-build pin")
        if sqlite_path.is_file():
            sql = json.loads(sqlite_path.read_text())
            self.check("pin-sqlite-source", str(sql.get("url", "")).startswith("https://registry.npmjs.org/better-sqlite3/")
                       and bool(re.fullmatch(r"[0-9a-f]{64}", str(sql.get("sha256", "")))),
                       f"version={sql.get('version')} sha256={str(sql.get('sha256'))[:12]}...", {"file": SQLITE_PIN, "line": 1})
        else:
            self.check("pin-sqlite-file", False, "missing sqlite pin")

        # --- source hashes stored for fixture/diff use ---
        for rel in [WF, RELEASE_SH, RELEASE_PY, GATE_PY, DEPS_SH, ASSEMBLE, BUILD_GRADLE,
                    MAIN_MANIFEST, BUNNY_MANIFEST, PROFILE_MANIFEST, DEVICE_PY, ASSETS_KT, ASSETS_TEST,
                    CANDIDATE, SOURCE_PIN, SQLITE_PIN, PREP_ARM64]:
            self.hash_file(rel)

        failures = [row for row in self.checks if not row["ok"]]
        return {
            "schema": 1,
            "kind": "v14-build-preview-chain-check",
            "productRoot": str(self.root),
            "checks": self.checks,
            "summary": {"total": len(self.checks), "passed": len(self.checks) - len(failures),
                        "failed": len(failures), "ok": not failures},
            "hashes": self.hashes,
        }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--product-root", type=Path, required=True)
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    result = Chain(args.product_root).run()
    text = json.dumps(result, indent=2, ensure_ascii=False) + "\n"
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(text)
    else:
        sys.stdout.write(text)
    if result["summary"]["failed"]:
        for row in result["checks"]:
            if not row["ok"]:
                print(f"FAIL {row['id']}: {row.get('file', '-')}:{row.get('line', '-')} {row['detail']}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

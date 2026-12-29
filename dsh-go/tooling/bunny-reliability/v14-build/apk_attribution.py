#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""Read-only offline attribution of an ARM64 Preview APK.

Separates four questions explicitly:
  1. compression: ZIP payload bytes, per category, and ZIP overhead;
  2. decompression: uncompressed logical payload sizes and first-boot guest cache;
  3. install: APK bytes and native direct-map vs legacy extraction, plus unknowns
     (ART odex/vdex cannot be derived from the APK alone);
  4. user data: only values derivable from boot.json are computed; runtime DB,
     workspace and device-reported storage are marked unknown.

It never modifies the APK and never estimates a device 352 MB figure from host
data. Pass --expect-preview only for a reviewed Bunny Preview APK.
"""
import argparse
import collections
import hashlib
import json
import math
import re
import statistics
import struct
import sys
import tempfile
import time
import zipfile
from pathlib import Path

ABI = "lib/arm64-v8a/"
ROOT = "assets/ubuntu/root.dat"
REQUIRED = {
    ROOT, "assets/ubuntu/kernel.dat", "assets/ubuntu/boot.json",
    "assets/mbot/runtime.mjs", ABI + "libnode.so", ABI + "libflutter.so",
    ABI + "libbunny-qemu.so", ABI + "libbunny_vm_bridge.so",
}
LEGAL = re.compile(r"license|licence|copying|copyright|notice|public.domain|(^|/)ofl\b", re.I)
FORBIDDEN_SUFFIX = (".apk", ".jks", ".keystore", ".pem", ".key", ".p12", ".deb", ".whl", ".map", ".img", ".zst", ".debug")


def group(path):
    base = path.split("/")[-1]
    if LEGAL.search(path):
        return "Legal"
    if path.startswith("lib/"):
        if re.fullmatch(r"libu[\da-f]{2}\.so", base):
            return "QEMU dependencies"
        return {
            "libnode.so": "Android Node + ICU",
            "libapp.so": "Dart AOT",
            "libflutter.so": "Flutter engine",
            "libbunny-qemu.so": "QEMU",
            "libbunny_vm_bridge.so": "VM bridge",
            "libVkLayer_khronos_validation.so": "Vulkan layer",
            "libjingle_peerconnection_so.so": "WebRTC",
            "libconscrypt_jni.so": "Conscrypt",
            "libmbot_sqlite_probe.so": "SQLite",
            "libmbot_sqlite_backup.so": "SQLite",
        }.get(base, "Other JNI")
    if path.startswith("assets/ubuntu/"):
        return {"kernel.dat": "Linux kernel", "root.dat": "Ubuntu rootfs"}.get(base, "Ubuntu metadata")
    if path.startswith("assets/mbot/"):
        return "Node assets"
    if re.fullmatch(r"classes\d*\.dex", path):
        return "DEX incl Kotlin"
    if base in ("kernel_blob.bin", "vm_snapshot_data", "isolate_snapshot_data"):
        return "Dart debug"
    if path.lower().endswith((".ttf", ".otf", ".woff", ".woff2")):
        return "Fonts"
    if path.lower().endswith((".png", ".jpg", ".webp", ".svg", ".gif", ".jpeg")):
        return "Images"
    if path.startswith("assets/flutter_assets/"):
        return "Flutter assets"
    if path.startswith("res/") or path in ("resources.arsc", "AndroidManifest.xml"):
        return "Android resources"
    return "Other package data"


def local_data_offset(fp, entry):
    fp.seek(entry.header_offset)
    header = fp.read(30)
    if len(header) != 30 or header[:4] != b"PK\x03\x04":
        raise ValueError("invalid local header")
    if struct.unpack_from("<H", header, 8)[0] != entry.compress_type:
        raise ValueError("local compression method mismatch")
    name_len, extra_len = struct.unpack_from("<HH", header, 26)
    return entry.header_offset + 30 + name_len + extra_len


def check_elf_header(stream, file_size):
    probe = stream.read(min(file_size, 1 << 20))
    if len(probe) < 64 or probe[:6] != b"\x7fELF\x02\x01":
        raise ValueError("not ELF64 little-endian")
    machine = struct.unpack_from("<H", probe, 18)[0]
    if machine != 183:
        raise ValueError(f"not AArch64 (machine={machine})")
    phoff = struct.unpack_from("<Q", probe, 32)[0]
    phentsize, phnum = struct.unpack_from("<HH", probe, 54)[0], struct.unpack_from("<HH", probe, 54)[1]
    if phentsize != 56 or phoff + phentsize * phnum > len(probe):
        # Read the full table if it is outside the initial probe window.
        if phentsize != 56:
            raise ValueError("unexpected program header size")
        stream.seek(0)
        data = stream.read(phoff + phentsize * phnum)
        if len(data) < phoff + phentsize * phnum:
            raise ValueError("truncated program headers")
        probe = data
    loads = []
    for i in range(phnum):
        kind, _, offset, vaddr, _, size, _, align = struct.unpack_from("<IIQQQQQQ", probe, phoff + i * phentsize)
        if kind == 1:
            if offset + size > file_size:
                raise ValueError("PT_LOAD out of range")
            if align < 16384 or (align & (align - 1)) or offset % align != vaddr % align:
                raise ValueError(f"PT_LOAD alignment {align}")
            loads.append(align)
    if not loads:
        raise ValueError("no PT_LOAD")
    return {"load_alignment": min(loads), "phnum": phnum}


def analyze(path, crc=False, expect_preview=False, hash_entries=True):
    path = Path(path)
    rows, issues, seen = [], [], set()
    file_bytes = path.stat().st_size
    with path.open("rb") as raw:
        digest = hashlib.sha256()
        for block in iter(lambda: raw.read(1024 * 1024), b""):
            digest.update(block)
        with zipfile.ZipFile(raw) as z:
            if crc:
                bad = z.testzip()
                if bad:
                    issues.append("CRC failure: " + bad)
            names = [e.filename for e in z.infolist()]
            duplicates = sorted({n for n in names if names.count(n) > 1})
            if duplicates:
                issues.append("duplicate entries: " + ", ".join(duplicates[:5]))
            for item in z.infolist():
                name = item.filename
                if ".." in name.split("/") or name.startswith("/") or "\\" in name:
                    issues.append("unsafe path: " + name)
                seen.add(name)
                try:
                    off = local_data_offset(raw, item)
                except ValueError as exc:
                    issues.append(f"{name}: {exc}")
                    off = None
                row = {
                    "path": name, "group": group(name), "bytes": item.file_size,
                    "packed": item.compress_size,
                    "method": item.compress_type, "offset": off,
                }
                if item.file_size:
                    row["ratio"] = round(item.compress_size / item.file_size, 6)
                if hash_entries and not item.is_dir():
                    with z.open(item) as stream:
                        h = hashlib.sha256()
                        for block in iter(lambda: stream.read(1024 * 1024), b""):
                            h.update(block)
                        row["sha256"] = h.hexdigest()
                rows.append(row)
                if item.is_dir():
                    continue
                if item.compress_type == 0 and off is not None and off % 4:
                    issues.append("unaligned stored entry: " + name)
                if name == "resources.arsc" and item.compress_type:
                    issues.append("compressed resources.arsc")
                if name.startswith("lib/"):
                    if not name.startswith(ABI):
                        issues.append("foreign ABI entry: " + name)
                    if item.compress_type != 0:
                        issues.append("compressed native library: " + name)
                    if off is not None and off % 16384:
                        issues.append("native library not 16 KiB aligned: " + name)
                    if item.file_size > (256 << 20):
                        issues.append("oversized library skipped ELF check: " + name)
                    elif not name.endswith("/"):
                        try:
                            with z.open(item) as stream:
                                row["elf"] = check_elf_header(stream, item.file_size)
                        except (ValueError, struct.error, OSError) as exc:
                            issues.append(f"{name}: {exc}")
                lower = name.lower()
                if lower.endswith(FORBIDDEN_SUFFIX) or "/.gradle/" in lower:
                    issues.append("unexpected payload suffix: " + name)

    groups = {}
    for row in rows:
        bucket = groups.setdefault(row["group"], {"count": 0, "packed": 0, "bytes": 0})
        bucket["count"] += 1
        bucket["packed"] += row["packed"]
        bucket["bytes"] += row["bytes"]
    for bucket in groups.values():
        bucket["ratio"] = round(bucket["packed"] / bucket["bytes"], 6) if bucket["bytes"] else None
    packed = sum(r["packed"] for r in rows)
    expanded = sum(r["bytes"] for r in rows)
    overhead = file_bytes - packed
    stored = [r for r in rows if r["method"] == 0 and not r["path"].endswith("/")]
    compressed = [r for r in rows if r["method"] != 0 and not r["path"].endswith("/")]
    native = [r for r in rows if r["path"].startswith("lib/") and not r["path"].endswith("/")]
    entries = {r["path"]: r for r in rows}

    guest = {"bootJsonPresent": "assets/ubuntu/boot.json" in entries}
    if guest["bootJsonPresent"]:
        with zipfile.ZipFile(path) as z:
            bob = z.read("assets/ubuntu/boot.json")
        if len(bob) > (1 << 20):
            issues.append("oversized boot.json")
        try:
            boot = json.loads(bob)
            files = boot.get("files", {})
            image = files.get("Image", {}).get("bytes")
            root = files.get("root.zst", {}).get("bytes")
            guest.update({"kernelBytes": image, "rootZstBytes": root,
                          "cacheBytesSum": (image or 0) + (root or 0),
                          "rootDatBytes": entries.get(ROOT, {}).get("bytes"),
                          "rootMatches": entries.get(ROOT, {}).get("bytes") == root})
            if not guest["rootMatches"]:
                issues.append("root.dat size differs from boot.json root.zst")
            guest["note"] = ("Logical guest cache created on first boot without overlays: kernel Image + compressed root.zst. "
                             "Overlay jobs additionally stream root.zst to a temporary disk plus inputs; an existing cache may remain. "
                             "These bytes live in app data, not in the APK.")
        except Exception as exc:  # noqa: BLE001
            issues.append(f"bad boot.json: {type(exc).__name__}")
    else:
        guest["note"] = "no assets/ubuntu/boot.json"

    dart_debug = {"kernelBlobBytes": entries.get("assets/flutter_assets/kernel_blob.bin", {}).get("bytes"),
                  "kernelBlobPacked": entries.get("assets/flutter_assets/kernel_blob.bin", {}).get("packed"),
                  "libappSoBytes": entries.get(ABI + "libapp.so", {}).get("bytes")}
    dart_debug["modeHint"] = "debug (kernel_blob.bin)" if dart_debug["kernelBlobBytes"] else (
        "AOT (libapp.so)" if dart_debug["libappSoBytes"] else "unknown")

    if expect_preview:
        for missing in sorted(REQUIRED - entries.keys()):
            issues.append("missing required preview entry: " + missing)
        if not ({ABI + "libapp.so", "assets/flutter_assets/kernel_blob.bin"} & entries.keys()):
            issues.append("missing Dart payload (libapp.so or kernel_blob.bin)")
        if not any(LEGAL.search(n) for n in entries):
            issues.append("missing legal asset")
        if not entries.get(ABI + "libnode.so", {}).get("elf"):
            issues.append("libnode.so ELF not checked")
        for name in REQUIRED:
            if name not in entries:
                continue
            count = sum(1 for r in rows if r["path"] == name)
            if count != 1:
                issues.append(f"required entry count {count}: {name}")

    result = {
        "schema": 1,
        "kind": "apk-size-attribution-v1",
        "tool": "v14-build/apk_attribution.py",
        "apk": {"path": str(path), "bytes": file_bytes, "sha256": digest.hexdigest(),
                "entries": len(rows), "crcChecked": bool(crc)},
        "compression": {
            "zipPayloadBytes": packed,
            "zipOverheadBytes": overhead,
            "storedEntries": len(stored),
            "storedPayloadBytes": sum(r["packed"] for r in stored),
            "compressedEntries": len(compressed),
            "compressedPayloadBytes": sum(r["packed"] for r in compressed),
            "groups": groups,
            "note": "zipPayloadBytes + zipOverheadBytes = APK bytes. Groups are exclusive; internal guest content is not added again.",
        },
        "decompression": {
            "unpackedPayloadBytes": expanded,
            "dart": dart_debug,
            "storedNativeLibraries": {
                "count": len(native),
                "bytes": sum(r["bytes"] for r in native),
                "packed": sum(r["packed"] for r in native),
                "note": "Preview sets useLegacyPackaging=false and extractNativeLibs=false; stored libraries are mmap inputs, not a second on-disk extraction.",
            },
            "note": "unpackedPayloadBytes is the sum of file_size across entries; it is an upper bound if every entry were extracted, not a claim that Android extracts all of them.",
        },
        "install": {
            "apkDownloadBytes": file_bytes,
            "legacyNativeExtractionAddBytes": sum(r["bytes"] for r in native),
            "artOdexVdexBytes": None,
            "artOdexVdexNote": "UNKNOWN: cannot be derived from the APK without the device's ART/VDEX state; do not substitute host CPU or ZIP size.",
            "minimumInstalledFootprintBytes": file_bytes,
            "note": "Single APK install retains the APK; with direct native mapping this is the minimum known installed payload. Settings storage categories overlap and must be read from the device.",
        },
        "userData": {
            "firstBootGuestCacheBytes": guest.get("cacheBytesSum"),
            "guest": guest,
            "databaseWorkspaceTempBytes": None,
            "deviceReported352MbExplanation": None,
            "note": "Runtime DB/workspace/temp/login data are created on device and are NOT derivable from the APK. Historical 352 MB user data is unverified and is not extrapolated to V13.",
        },
        "nativeLibraries": {
            "count": len(native),
            "arm64Only": all(r["path"].startswith(ABI) for r in native),
            "allStored": all(r["method"] == 0 for r in native),
            "all16kAligned": all(r["offset"] is not None and r["offset"] % 16384 == 0 for r in native),
            "allElf16k": all(r.get("elf", {}).get("load_alignment", 0) >= 16384 for r in native),
        },
        "topEntries": sorted(
            [{"path": r["path"], "group": r["group"], "packed": r["packed"], "bytes": r["bytes"]}
             for r in rows if not r["path"].endswith("/")],
            key=lambda x: x["packed"], reverse=True)[:20],
        "rows": rows,
        "issues": issues,
    }
    return result


def compare_baseline(result, baseline):
    previous = {r["path"]: r for r in baseline.get("rows", [])}
    current = {r["path"]: r for r in result["rows"]}
    changed, removed, added = [], [], []
    for name in sorted(set(previous) | set(current)):
        old, new = previous.get(name), current.get(name)
        if old is None:
            added.append(name)
        elif new is None:
            removed.append(name)
        elif (old.get("sha256") != new.get("sha256") or old.get("packed") != new.get("packed")
              or old.get("bytes") != new.get("bytes")):
            changed.append({"path": name, "packedDelta": new.get("packed", 0) - old.get("packed", 0),
                            "bytesDelta": new.get("bytes", 0) - old.get("bytes", 0)})
    result["baselineDelta"] = {
        "baselineSha256": baseline.get("apk", {}).get("sha256"),
        "apkDelta": result["apk"]["bytes"] - baseline.get("apk", {}).get("bytes", 0),
        "changed": changed, "removed": removed, "added": added,
        "overheadDelta": result["compression"]["zipOverheadBytes"] - baseline.get("compression", {}).get("zipOverheadBytes", 0),
    }
    return result


def make_synthetic_fixture(directory):
    """Build a small deterministic ZIP that exercises the attribution parser.

    This is not an APK and has no relation to V13 size; it only verifies that
    grouping, boot.json accounting, 16 KiB alignment and ELF checks work.
    """
    target = Path(directory) / "synthetic-v14.apk"

    def elf_bytes(size=4096):
        data = bytearray(size)
        data[:16] = b"\x7fELF\x02\x01\x01" + bytes(9)
        struct.pack_into("<HHI", data, 16, 3, 183, 1)
        struct.pack_into("<Q", data, 32, 64)
        struct.pack_into("<HH", data, 52, 64, 56)
        struct.pack_into("<HH", data, 54, 56, 1)
        # PT_LOAD: type=1 flags=5 offset=0 vaddr=0 paddr=0 filesz=size memsz=size align=16384
        struct.pack_into("<IIQQQQQQ", data, 64, 1, 5, 0, 0, 0, size, size, 16384)
        return bytes(data)

    payload = [
        ("AndroidManifest.xml", b"\x03\x00manifest" + b"0" * 200, True, True),
        ("resources.arsc", b"res" * 300, True, True),
        ("classes.dex", b"dex" * 900, False, False),
        ("lib/arm64-v8a/libflutter.so", elf_bytes(4096), True, True),
        ("lib/arm64-v8a/libnode.so", elf_bytes(8192), True, True),
        ("lib/arm64-v8a/libbunny-qemu.so", elf_bytes(4096), True, True),
        ("lib/arm64-v8a/libbunny_vm_bridge.so", elf_bytes(2048), True, True),
        ("assets/ubuntu/kernel.dat", b"kernel" * 100, False, False),
        ("assets/ubuntu/root.dat", b"root" * 250, False, False),
        ("assets/ubuntu/boot.json", json.dumps({"files": {"Image": {"bytes": 600}, "root.zst": {"bytes": 1000}}}).encode(), False, False),
        ("assets/mbot/runtime.mjs", b"console.log('synthetic');\n" * 80, False, False),
        ("assets/flutter_assets/kernel_blob.bin", b"dart" * 4000, False, False),
        ("assets/flutter_assets/fonts/demo.ttf", b"font" * 100, False, False),
        ("assets/LICENSE", b"synthetic legal text", False, False),
    ]
    with target.open("wb") as fp, zipfile.ZipFile(fp, "w", zipfile.ZIP_DEFLATED) as z:
        for name, data, stored, align in payload:
            info = zipfile.ZipInfo(name, date_time=(2026, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_STORED if stored else zipfile.ZIP_DEFLATED
            if align and stored:
                # data offset = current + 30 + len(name) + len(extra); align with pad
                current = fp.tell()
                base = current + 30 + len(name.encode())
                pad = (16384 - (base % 16384)) % 16384
                info.extra = b"\x00" * pad
            z.writestr(info, data)
    return target


def self_test(work_dir, repeat=0):
    with tempfile.TemporaryDirectory(dir=work_dir) as tmp:
        fixture = make_synthetic_fixture(tmp)
        result = analyze(fixture, expect_preview=True, hash_entries=True)
        passed = (not result["issues"] and result["nativeLibraries"]["allStored"]
                  and result["nativeLibraries"]["all16kAligned"]
                  and result["nativeLibraries"]["allElf16k"]
                  and result["compression"]["zipPayloadBytes"] + result["compression"]["zipOverheadBytes"] == result["apk"]["bytes"]
                  and result["userData"]["firstBootGuestCacheBytes"] == 1600
                  and result["userData"]["guest"]["rootMatches"] is True)
        bench = None
        if repeat:
            for _ in range(max(1, repeat)):
                analyze(fixture, expect_preview=True, hash_entries=True)
            times = []
            for _ in range(repeat):
                start = time.perf_counter()
                analyze(fixture, expect_preview=True, hash_entries=True)
                times.append(round((time.perf_counter() - start) * 1000, 3))
            ordered = sorted(times)
            bench = {"runs": repeat, "warmup": max(1, repeat), "wallMs": times,
                     "medianMs": round(statistics.median(ordered), 3),
                     "minMs": min(ordered), "maxMs": max(ordered),
                     "note": "Host Python wall time over a synthetic fixture; not phone power, wakeups, or FPS."}
        return {
            "schema": 1, "kind": "apk-attribution-self-test",
            "fixture": {"path": str(fixture) if False else "synthetic-v14.apk",
                        "sha256": result["apk"]["sha256"], "bytes": result["apk"]["bytes"],
                        "note": "Generated synthetic ZIP; not a real APK and not V13 size evidence."},
            "passed": bool(passed), "issues": result["issues"],
            "summary": {"groups": result["compression"]["groups"], "guestCacheBytes": result["userData"]["firstBootGuestCacheBytes"],
                        "native": result["nativeLibraries"]},
            "benchmark": bench,
        }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("apk", nargs="?", type=Path)
    parser.add_argument("--out", type=Path)
    parser.add_argument("--baseline", type=Path)
    parser.add_argument("--max-bytes", type=int)
    parser.add_argument("--expect-preview", action="store_true")
    parser.add_argument("--crc", action="store_true")
    parser.add_argument("--self-test", action="store_true")
    parser.add_argument("--repeat", type=int, default=0, help="Leaf/API repeat count for self-test timing")
    parser.add_argument("--work-dir", type=Path)
    args = parser.parse_args()
    if args.self_test:
        result = self_test(args.work_dir, args.repeat)
        text = json.dumps(result, indent=2, ensure_ascii=False) + "\n"
        if args.out:
            args.out.parent.mkdir(parents=True, exist_ok=True)
            args.out.write_text(text)
        else:
            sys.stdout.write(text)
        return 0 if result["passed"] else 1
    if not args.apk:
        parser.error("apk path is required unless --self-test")
    result = analyze(args.apk, crc=args.crc, expect_preview=args.expect_preview)
    if args.max_bytes is not None and result["apk"]["bytes"] > args.max_bytes:
        result["issues"].append(f"APK exceeds budget {args.max_bytes}")
    if args.baseline:
        result = compare_baseline(result, json.loads(args.baseline.read_text()))
    text = json.dumps(result, indent=2, ensure_ascii=False) + "\n"
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(text)
        print(f"wrote {args.out}")
    else:
        sys.stdout.write(text)
    if result["issues"]:
        for issue in result["issues"][:12]:
            print("ISSUE", issue, file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

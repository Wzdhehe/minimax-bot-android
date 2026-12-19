#!/usr/bin/env python3
"""Read-only inventory for the mbot standalone refactor audit.

The script only runs git ls-files, reads tracked files and writes JSON to
stdout. It never writes into the repository and is not part of any build.
"""

import argparse
import collections
import hashlib
import json
import os
import re
import subprocess
from pathlib import Path

CODE_EXT = {".dart", ".kt", ".java", ".mjs", ".js", ".cjs", ".py", ".cpp", ".h", ".inc", ".sh"}
CFG_EXT = {".yaml", ".yml", ".json", ".toml", ".gradle", ".kts", ".properties", ".xml", ".pro", ".lock"}
DOC_EXT = {".md", ".txt", ".rst"}
RES_EXT = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg", ".ttf", ".otf", ".ico", ".jar", ".tgz"}


def tracked_files(root):
    raw = subprocess.check_output(["git", "-C", str(root), "ls-files", "-z"])
    return [p for p in raw.decode("utf-8").split("\0") if p]


def is_test(path):
    parts = path.split("/")
    name = parts[-1]
    if any(p in ("test", "tests") for p in parts[:-1]):
        return True
    if name.endswith(("_test.dart", ".test.mjs", ".test.js", "_test.py", "Test.java", "Test.kt")):
        return True
    if re.match(r"test_.*\.py$", name) or name == "bunny_test_support.dart":
        return True
    return False


def classify(path):
    if is_test(path):
        return "test"
    low = path.lower()
    name = os.path.basename(low)
    ext = os.path.splitext(low)[1]
    if low.startswith(("docs/", "dsh-go/docs/", "dsh-go/third_party")) or name.startswith(
        ("license", "notice", "copying", "ofl")
    ) or ext in DOC_EXT:
        return "doc"
    if "/assets/" in low or "/res/" in low or ext in RES_EXT:
        return "resource"
    if ext in CODE_EXT:
        return "source"
    if ext in CFG_EXT:
        return "config"
    return "other"


def line_count(path):
    try:
        with open(path, "rb") as fh:
            return sum(1 for _ in fh)
    except OSError:
        return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[2])
    parser.add_argument("--top", type=int, default=15)
    args = parser.parse_args()
    root = args.root.resolve()
    files = tracked_files(root)
    records = []
    for rel in files:
        full = root / rel
        records.append((rel, full.stat().st_size if full.is_file() else 0))

    total_files = len(records)
    total_bytes = sum(size for _, size in records)
    classes = collections.defaultdict(lambda: [0, 0])
    for rel, size in records:
        bucket = classify(rel)
        classes[bucket][0] += 1
        classes[bucket][1] += size

    top = collections.defaultdict(lambda: [0, 0, 0])
    for rel, size in records:
        key = rel.split("/", 1)[0] if "/" in rel else "."
        ext = os.path.splitext(rel)[1].lower()
        top[key][0] += 1
        top[key][1] += size
        if ext in CODE_EXT:
            top[key][2] += line_count(root / rel)

    ext_lines = collections.defaultdict(lambda: [0, 0, 0])
    for rel, size in records:
        ext = os.path.splitext(rel)[1].lower()
        ext_lines[ext][0] += 1
        ext_lines[ext][2] += size
        if ext in CODE_EXT:
            ext_lines[ext][1] += line_count(root / rel)

    by_hash = collections.defaultdict(list)
    for rel, size in records:
        digest = hashlib.sha256((root / rel).read_bytes()).hexdigest()
        by_hash[(digest, size)].append(rel)
    groups = []
    for (_, size), paths in by_hash.items():
        if len(paths) > 1:
            groups.append({"bytes_each": size, "count": len(paths), "waste": size * (len(paths) - 1), "paths": paths})
    groups.sort(key=lambda g: (-g["waste"], -g["bytes_each"]))

    result = {
        "root": str(root),
        "tracked": {"files": total_files, "bytes": total_bytes},
        "classes": {
            k: {"files": v[0], "bytes": v[1], "byte_share": round(v[1] / total_bytes, 6)}
            for k, v in sorted(classes.items())
        },
        "top_dirs": [
            {"path": k, "files": v[0], "bytes": v[1], "code_lines": v[2]}
            for k, v in sorted(top.items(), key=lambda kv: -kv[1][1])
        ],
        "languages": [
            {"ext": k or "(none)", "files": v[0], "lines": v[1], "bytes": v[2]}
            for k, v in sorted(ext_lines.items(), key=lambda kv: -kv[1][1])
        ],
        "largest": [{"path": rel, "bytes": size} for rel, size in sorted(records, key=lambda r: -r[1])[: args.top]],
        "duplicates": {
            "groups": len(groups),
            "files": sum(g["count"] for g in groups),
            "waste_bytes": sum(g["waste"] for g in groups),
            "top": groups[: args.top],
        },
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()

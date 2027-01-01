# SPDX-License-Identifier: AGPL-3.0-only
"""Only locked source bytes or an independently approved Guest tree may be reused."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import ast
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import time
import urllib.error
import zlib

GUEST = Path("dsh-go/runtime/bunny-ubuntu")
LIMIT = 384 << 20
ABI = "arm64-v8a"


def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def key(root, tools, abi=ABI):
    # Avoid binding Guest images to unrelated Kotlin, Flutter or Node business code.
    guest = root / GUEST
    files = [*guest.glob("*.py"), *guest.glob("*.json"), *guest.joinpath("guest").rglob("*.py"),
             guest.parent / "lib/rtbuild.py", guest.parent / "locks/ubuntu-noble-arm64.json"]
    data = {str(p.relative_to(root)): digest(p) for p in files if p.is_file()}
    values = ["guest-v1", abi, tools, data, digest(Path(__file__)), digest(Path(__file__).with_name("build.sh")),
              digest(Path(__file__).with_name("build_perf.py"))]
    return hashlib.sha256(json.dumps(values, sort_keys=True).encode()).hexdigest()


def toolchain():
    def version(*args):
        return subprocess.check_output(args, text=True).splitlines()[0]
    return [platform.system(), platform.machine(), platform.python_version(), zlib.ZLIB_RUNTIME_VERSION,
            version("zstd", "--version"), version("dpkg-deb", "--version"), version("readelf", "--version"),
            version(sys.executable, "-c", "import fontTools;print(fontTools.__version__)")]


def inventory(guest):
    # Extract the reviewed constants without importing the cached tree.
    bases = {"NODE": "node-arm64.tar.xz", "UBUNTU": "arm.tar.gz",
             "PYTHON": "arm-py.tar.gz", "KERNEL": "arm-kernel"}
    pins = {}
    for node in ast.parse((guest / "build_image.py").read_bytes()).body:
        if isinstance(node, ast.Assign) and isinstance(node.targets[0], ast.Name):
            name = bases.get(node.targets[0].id)
            if name:
                pins[name] = ast.literal_eval(node.value)
    if set(pins) != set(bases.values()):
        raise ValueError("incomplete Guest pins")
    for lock in ("catalog", "wheels", "offline", "engine-lock"):
        for name, row in json.loads((guest / (lock + ".json")).read_bytes()).items():
            if name in ("", ".", "..") or Path(name).name != name:
                raise ValueError("invalid input path")
            if lock == "engine-lock":
                path, sha = "debs/" + name + ".deb", row[1]
            else:
                path, sha = ("wheels/" if name.endswith(".whl") else "") + name, row["sha256"]
            if pins.setdefault(path, sha) != sha:
                raise ValueError("conflicting input pins")
    if not all(re.fullmatch("[0-9a-f]{64}", v) for v in pins.values()):
        raise ValueError("invalid input digest")
    return pins


def scan(root, directories):
    result = {}
    total = 0
    def walk(path):
        nonlocal total
        if not stat.S_ISDIR(path.lstat().st_mode):
            raise ValueError("not a cache directory")
        for child in path.iterdir():
            name = child.relative_to(root).as_posix()
            info = child.lstat()
            if name in directories:
                walk(child)
                continue
            total += info.st_size
            if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or total > LIMIT
                    or len(result) >= 256):
                raise ValueError("unsafe cache layout")
            result[name] = child
    walk(root)
    return result, total


def bundle_digest(path):
    files, size = scan(path, {"boot", "boot/assets", "boot/assets/ubuntu", "engine",
                              "engine/jniLibs", "engine/jniLibs/arm64-v8a"})
    expected = {"boot/assets/ubuntu/" + name for name in ("boot.json", "root.dat", "kernel.dat")}
    expected.update(("engine/engine.json", "engine/jniLibs/arm64-v8a/libbunny-qemu.so"))
    if not expected <= files.keys() or any(not re.fullmatch(
            "engine/jniLibs/arm64-v8a/libu[0-9a-f]{2}[.]so", n) for n in files.keys() - expected):
        raise ValueError("unexpected Guest files")
    hashes = {n: digest(f) for n, f in files.items()}
    return hashlib.sha256(json.dumps(hashes, sort_keys=True).encode()).hexdigest(), size


def quarantine(path):
    # Never follow links, delete arbitrary user paths or publish bad cache entries.
    if os.path.lexists(path):
        target = Path(tempfile.mkdtemp(prefix="rejected-", dir=path.parent))
        path.rename(target / "entry")


def repair(inputs, pins):
    try:
        files, _ = scan(inputs, {"debs", "wheels"})
        if files.keys() - pins.keys():
            raise ValueError("unexpected source")
        for name, path in files.items():
            if digest(path) != pins[name]:
                quarantine_file = Path(tempfile.mkdtemp(prefix="rejected-", dir=inputs.parent))
                path.rename(quarantine_file / "entry")
    except (OSError, ValueError):
        quarantine(inputs)
    inputs.mkdir(exist_ok=True)


def prefetch(inputs, seed=None):
    # Fail before spending minutes building root.dat if a rolling mirror
    # no longer serves one of our immutable debs. Never resolve "latest".
    sys.path.insert(0, str(GUEST.resolve()))
    try:
        from stage_engine import LOCK, download
    finally:
        sys.path.pop(0)
    debs = inputs / "debs"
    debs.mkdir(exist_ok=True)
    if seed is None:
        seed = Path(__file__).parent / "guest-seed"

    def obtain(item):
        pkg, (suffix, sha) = item
        dest = debs / (pkg + ".deb")
        if dest.exists():
            return  # repair() already checked the digest. stage_engine checks again.
        source = seed / (sha + ".deb")
        if source.is_file() and not source.is_symlink() and not seed.is_symlink():
            if source.stat().st_size <= 128 << 20 and digest(source) == sha:
                shutil.copyfile(source, dest)
                return
        try:
            download(dest, "https://packages.termux.dev/apt/termux-main/" + suffix, sha)
        except urllib.error.HTTPError as e:
            if e.code == 404 and pkg in {"libflac", "libngtcp2", "libssh2", "ncurses"}:
                # Rolling repo removed these versions. Keep stage_engine's exact lock checks.
                mirror = "https://mirror.mwt.me/termux/main/" + suffix.replace("+", "%2B")
                download(dest, mirror, sha)
                return
            if e.code == 404:
                raise ValueError(f"missing pinned {pkg}, supply guest-seed/{sha}.deb") from e
            raise

    with ThreadPoolExecutor(max_workers=min(3, int(os.environ.get("CMAKE_BUILD_PARALLEL_LEVEL", 1)))) as pool:
        list(pool.map(obtain, LOCK.items()))


def invoke(*args):
    subprocess.run([sys.executable, "-B", GUEST / "assemble.py", *args], check=True)


def prepare(folder, pins, expected=None, run=invoke, fetch=prefetch):
    inputs, output = folder / "inputs", folder / "bundle"
    if expected and os.path.lexists(output):
        try:
            sha, size = bundle_digest(output)
            if sha == expected:
                run("--out", output, "--verify-only")
                print("guest hit=verified-bundle bytes=", size)
                return sha
        except (OSError, ValueError, subprocess.CalledProcessError):
            pass
    # assemble.py accepts an existing output on its own manifest. Never let a
    # stale/self-certified output enter this path, even on a local retry.
    quarantine(output)
    repair(inputs, pins)
    print("guest inputs_reused=", len(scan(inputs, {"debs", "wheels"})[0]), flush=True)
    for attempt in range(2):
        try:
            fetch(inputs)
            run("--cache", inputs, "--out", output, "--fetch")
            break
        except (subprocess.CalledProcessError, urllib.error.URLError, TimeoutError):
            quarantine(output)
            if attempt:
                raise
            repair(inputs, pins)
            time.sleep(1)
    # assemble already ran verify_bundle before atomic publication. Check the
    # final tree again (also required on every restored bundle).
    run("--out", output, "--verify-only")
    sha, size = bundle_digest(output)
    if expected and sha != expected:
        raise ValueError("rebuilt Guest differs from approved tree")
    files, downloaded = scan(inputs, {"debs", "wheels"})
    if files.keys() != pins.keys():
        raise ValueError("unexpected or missing Guest inputs")
    print("guest hit=reassembled bytes=", size, "input_bytes=", downloaded)
    return sha


def settings(env, fingerprint):
    proof = env.get("BUNNY_GUEST_PROOF", "")
    if proof and not re.fullmatch("[a-f0-9]{64}:[a-f0-9]{64}", proof):
        raise ValueError("invalid Guest proof")
    approved = proof.split(":")[1] if proof.startswith(fingerprint + ":") else None
    mode = "bundle" if approved else "inputs"
    return approved, mode, f"bunny-v203-{fingerprint}-{approved or mode}"


def trust(env):
    if env.get("GITHUB_ACTIONS") == "true":
        if not (env.get("GITHUB_REPOSITORY_ID") == "1442982636"
                and env.get("GITHUB_REF") == "refs/heads/main"
                and env.get("GITHUB_REF_PROTECTED") == "true"
                and env.get("GITHUB_EVENT_NAME") == "workflow_dispatch"
                and env.get("GITHUB_RUN_ATTEMPT") == "1"
                and env.get("GITHUB_WORKFLOW_REF") ==
                "Wzdhehe/minimax-bot-android/.github/workflows/bunny-release.yml@refs/heads/main"):
            raise ValueError("untrusted cache context")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("operation", choices=("key", "prepare", "seal"))
    args = parser.parse_args()
    env = os.environ
    trust(env)
    fingerprint = key(Path.cwd(), toolchain())
    expected, mode, name = settings(env, fingerprint)
    folder = Path(env["RUNNER_TEMP"]) / name
    folder.mkdir(mode=0o700, exist_ok=True)
    if folder.is_symlink():
        raise ValueError("unsafe cache root")
    if args.operation == "key":
        with open(env["GITHUB_OUTPUT"], "a") as out:
            print(f"key={name}\nkind={mode}", file=out)
        return
    pins = inventory(GUEST)
    if args.operation == "seal":
        if expected:
            if bundle_digest(folder / mode)[0] != expected:
                raise ValueError("unapproved bundle")
        else:
            files, _ = scan(folder / mode, {"debs", "wheels"})
            if files.keys() != pins.keys() or any(digest(f) != pins[n] for n, f in files.items()):
                raise ValueError("unapproved input")
        return
    sha = prepare(folder, pins, expected)
    print(f"Guest review candidate {fingerprint}:{sha}")
    # The caller obtains this exact path only after full validation.
    (Path(env["RUNNER_TEMP"]) / "guest-path").write_text(str(folder / "bundle") + "\n")


if __name__ == "__main__":
    main()

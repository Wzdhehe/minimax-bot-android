# SPDX-License-Identifier: AGPL-3.0-only
"""Unsigned Linux build budget and coarse aggregate measurements. Never log argv or env."""
from pathlib import Path
import json
import os
import re
import resource
import shutil
import subprocess
import sys
import time

MIB = 1024 * 1024
CG = Path("/sys/fs/cgroup")


def value(path):
    try:
        return path.read_text().strip()
    except OSError:
        return ""


def budget(cpus, quota, memory, remaining, free):
    if quota and not quota.startswith("max"):
        amount, period = map(int, quota.split())
        if amount > 0:
            cpus = min(cpus, max(1, amount // period))
    if remaining is not None:
        memory = min(memory, remaining)
    if free < 10 * 1024:
        raise RuntimeError("unsigned build needs at least 10 GiB free per work volume")
    if memory < 4096:
        raise RuntimeError("unsigned build needs at least 4 GiB available memory")
    workers = min(cpus, 1 if memory < 6144 or free < 12288 else 2 if memory < 10240 else 4)
    heap = min(4096, memory // 2)
    return workers, heap


def limits():
    mem = int(re.search(r"MemAvailable:\s+(\d+)", Path("/proc/meminfo").read_text())[1]) // 1024
    limit = value(CG / "memory.max")
    # reclaimable file cache is not anonymous heap
    usage = int(value(CG / "memory.current") or 0)
    reclaim = re.search(r"^inactive_file (\d+)", value(CG / "memory.stat"), re.M)
    left = (int(limit) - usage + (int(reclaim[1]) if reclaim else 0)) // MIB if limit.isdigit() else None
    free = min(shutil.disk_usage(path).free for path in (".", os.environ["RUNNER_TEMP"],
               Path.home(), os.environ["ANDROID_HOME"])) // MIB
    workers, heap = budget(len(os.sched_getaffinity(0)), value(CG / "cpu.max"), mem, left, free)
    print(f"workers={workers} heap_mib={heap} disk_free_mib={free} available_mib={min(mem,left or mem)}",
          file=sys.stderr)
    print(workers, heap)


def network():
    try:
        samples = [int(p.read_text()) for p in Path("/sys/class/net").glob("*/statistics/rx_bytes")
                   if p.parents[1].name != "lo"]
        return sum(samples) if samples else None
    except OSError:
        return None


def stage(name, command):
    if not re.fullmatch("[a-z-]+", name):
        raise ValueError("invalid stage")
    print(f"::group::Bunny unsigned / {name}", flush=True)
    start, rx = time.monotonic(), network()
    before = shutil.disk_usage(".").free
    code = 1
    try:
        code = subprocess.call(command)
        return code
    finally:
        end_rx = network()
        row = dict(stage=name, exit=code, seconds=round(time.monotonic()-start, 3),
                   max_child_rss_kib=resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss,
                   workspace_net_bytes=before-shutil.disk_usage(".").free,
                   host_rx_bytes=None if rx is None or end_rx is None else end_rx-rx)
        print("::endgroup::", flush=True)
        print(json.dumps(row), flush=True)
        with (Path(os.environ["RUNNER_TEMP"]) / "bunny-stages.jsonl").open("a") as log:
            print(json.dumps(row), file=log)


if __name__ == "__main__":
    if sys.argv[1:] == ["limits"]:
        limits()
    else:
        sys.exit(stage(sys.argv[1], sys.argv[2:]))

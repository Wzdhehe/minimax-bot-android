# SPDX-License-Identifier: AGPL-3.0-only
"""Each generated test suite runs one sample in its own flutter_tester."""
from pathlib import Path
import re
import statistics
import subprocess
import tempfile

app = Path(__file__).resolve().parents[1]
sizes = [100, 1000, 5000, 10000]
samples = {n: [] for n in sizes}
pids = set()
with tempfile.TemporaryDirectory(dir=app / "test/bots") as tmp:
    suites = []
    for run in range(3):
        for n in sizes:
            suite = Path(tmp) / f"sample_{run}_{n}_test.dart"
            suite.write_text("import '../bunny_scrolling_test.dart' as bench;\n"
                             f"void main() => bench.registerChat({n});\n")
            suites.append(str(suite.relative_to(app)))
    with subprocess.Popen(["flutter", "test", "--no-pub", "--concurrency=1",
                           "-r", "expanded", *suites], cwd=app, text=True,
                          stdout=subprocess.PIPE, stderr=subprocess.STDOUT) as proc:
        for line in proc.stdout:
            print(line, end="", flush=True)
            if line.startswith("CHAT "):
                fields = dict(re.findall(r"(\w+)=(-?\d+)", line))
                pids.add(fields["pid"])
                samples[int(fields["n"])].append(
                    (int(fields["coldMs"]), int(fields["rssDeltaKiB"])))
        if proc.wait():
            raise SystemExit(proc.returncode)
if len(pids) != len(suites) or any(len(v) != 3 for v in samples.values()):
    raise RuntimeError("Expected three isolated processes per size")
for n, rows in samples.items():
    print(n, "median ms / KiB", *map(statistics.median, zip(*rows)))

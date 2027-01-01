# SPDX-License-Identifier: AGPL-3.0-only
import contextlib
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import build_perf as perf
import gradle_dist as dist
import guest_cache as guest


class BuildTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.out = self.root / "bundle"
        self.input = self.root / "inputs/source"
        self.pins = {"source": hashlib.sha256(b"locked").hexdigest()}
        self.builds = self.checks = self.fetched = 0

    def assemble(self, *args):
        if "--verify-only" in args:
            self.checks += 1
            return
        self.builds += 1
        if not self.input.exists():
            self.fetched += 1
            self.input.write_bytes(b"locked")
        self.assertEqual(guest.digest(self.input), self.pins["source"])
        for name in ["boot/assets/ubuntu/" + n for n in ("root.dat", "kernel.dat", "boot.json")] + [
                "engine/engine.json", "engine/jniLibs/arm64-v8a/libbunny-qemu.so"]:
            path = self.out / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b"fixture")

    def prepare(self, expected=None, run=None):
        return guest.prepare(self.root, self.pins, expected, run or self.assemble, lambda _: None)

    def test_cold_raw_and_verified_hit(self):
        approved = self.prepare()
        self.assertEqual(self.prepare(), approved)  # self-declared manifest cannot grant reuse
        self.assertEqual(self.prepare(approved), approved)
        self.assertEqual((self.builds, self.checks, self.fetched), (2, 3, 1))

    def test_bad_root_partial_and_wrong_abi(self):
        approved = self.prepare()
        (self.out / "boot/assets/ubuntu/root.dat").write_bytes(b"changed")
        self.prepare(approved)
        (self.out / "engine/engine.json").unlink()
        self.prepare(approved)
        libs = self.out / "engine/jniLibs"
        (libs / "arm64-v8a").rename(libs / "x86")
        self.prepare(approved)
        self.assertEqual(self.builds, 4)
        with self.assertRaisesRegex(ValueError, "differs"):
            self.prepare("0" * 64)

    def test_bad_input_and_links(self):
        self.prepare()
        self.input.write_bytes(b"corrupt")
        self.prepare()
        other = self.root / "unrelated"
        other.write_bytes(b"private")
        for link in (Path.symlink_to, Path.hardlink_to):
            self.input.unlink()
            link(self.input, other)
            self.prepare()
        (self.input.parent / "extra").touch()
        self.prepare()
        self.assertEqual(self.fetched, 5)
        self.assertEqual(other.read_bytes(), b"private")

    @patch("guest_cache.time.sleep")
    def test_failed_attempt(self, sleep):
        def fail_once(*args):
            self.assemble(*args)
            if self.builds == 1:
                raise subprocess.CalledProcessError(1, "fixture")
        self.prepare(run=fail_once)
        self.assertEqual((self.builds, self.fetched), (2, 1))
        sleep.assert_called_once()
        def fail(*args):
            raise subprocess.CalledProcessError(1, "fixture")
        with self.assertRaises(subprocess.CalledProcessError):
            self.prepare(run=fail)
        self.assertFalse(self.out.exists())
        self.assertEqual(sleep.call_count, 2)

    def test_key_scope(self):
        path = self.root / guest.GUEST
        path.mkdir(parents=True)
        k = guest.key(self.root, ["tool"])
        (self.root / "ui.dart").touch()
        self.assertEqual(k, guest.key(self.root, ["tool"]))
        self.assertNotEqual(k, guest.key(self.root, ["tool"], "x86"))
        self.assertNotEqual(k, guest.key(self.root, ["other"]))
        for f in ("engine-lock.json", "offline.json", "build_image.py", "guest/init.py"):
            (path / f).parent.mkdir(exist_ok=True)
            (path / f).write_bytes(b"new")
            new = guest.key(self.root, ["tool"])
            self.assertNotEqual(k, new)
            k = new
        env = {"BUNNY_GUEST_PROOF": k + ":" + "a"*64}
        self.assertEqual(guest.settings(env, k)[1], "bundle")
        self.assertEqual(guest.settings(env, "b"*64)[1], "inputs")
        with self.assertRaises(ValueError):
            guest.settings({"BUNNY_GUEST_PROOF": "../../"}, k)

    def test_untrusted_ref(self):
        env = dict(GITHUB_ACTIONS="true", GITHUB_REPOSITORY_ID="1442982636",
                   GITHUB_REF="refs/heads/main", GITHUB_REF_PROTECTED="true",
                   GITHUB_EVENT_NAME="workflow_dispatch", GITHUB_RUN_ATTEMPT="1",
                   GITHUB_WORKFLOW_REF="Wzdhehe/minimax-bot-android/.github/workflows/bunny-release.yml@refs/heads/main")
        guest.trust(env)
        for name, value in (("GITHUB_EVENT_NAME", "pull_request"), ("GITHUB_REF", "refs/heads/fork"),
                            ("GITHUB_REF_PROTECTED", "false"), ("GITHUB_RUN_ATTEMPT", "2")):
            with self.assertRaises(ValueError):
                guest.trust({**env, name: value})

    def test_limits(self):
        self.assertEqual(perf.budget(8, "210000 100000", 16000, None, 16000), (2, 4096))
        self.assertEqual(perf.budget(8, "max 100000", 16000, 4096, 16000), (1, 2048))
        self.assertEqual(perf.budget(8, "", 16000, None, 10240)[0], 1)
        for ram, disk in [(4095, 16000), (16000, 10239)]:
            with self.assertRaises(RuntimeError):
                perf.budget(2, "", ram, None, disk)

    def test_metrics(self):
        with patch.dict(os.environ, RUNNER_TEMP=str(self.root)), contextlib.redirect_stdout(io.StringIO()):
            rc = perf.stage("fixture", [sys.executable, "-c", "exit(7)", "private"])
        self.assertEqual(rc, 7)
        line = (self.root / "bunny-stages.jsonl").read_text()
        self.assertNotIn("private", line)
        self.assertEqual(json.loads(line)["exit"], 7)

    def test_pinned_seed_and_missing_mirror(self):
        from types import SimpleNamespace
        from unittest.mock import Mock
        sha = self.pins["source"]
        seed = self.root / (sha + ".deb")
        seed.write_bytes(b"locked")
        fetch = Mock(side_effect=guest.urllib.error.HTTPError("https://fixture", 404, "", {}, None))
        engine = SimpleNamespace(LOCK={"dep": ("pool/dep.deb", sha)}, download=fetch)
        inputs = self.root / "inputs"
        inputs.mkdir()
        with patch.dict(sys.modules, stage_engine=engine):
            guest.prefetch(inputs, self.root)
            fetch.assert_not_called()
            dest = inputs / "debs/dep.deb"
            self.assertEqual(guest.digest(dest), sha)
            dest.unlink()
            seed.write_bytes(b"bad")
            with self.assertRaisesRegex(ValueError, "missing pinned dep"):
                guest.prefetch(inputs, self.root)
            self.assertFalse(dest.exists())

    def test_reject_invalid_manifest_even_with_expected_digest(self):
        sha = self.prepare()
        def reject(*args):
            if self.builds == 1 and "--verify-only" in args:
                raise subprocess.CalledProcessError(1, "fixture")
            self.assemble(*args)
        self.prepare(sha, reject)
        self.assertEqual(self.builds, 2)

    def test_wrapper_origin_and_duplicate_pin(self):
        wrapper = self.root / "properties"
        url = "https://services.gradle.org/distributions/gradle-9.3.1-all.zip"
        sha = "0"*64
        wrapper.write_text(f"distributionUrl={url}\ndistributionSha256Sum={sha}\n")
        self.assertEqual(dist.properties(wrapper), (url, sha))
        for text in (wrapper.read_text() + f"distributionSha256Sum={sha}\n",
                     wrapper.read_text().replace("services.gradle.org", "fixture.invalid")):
            wrapper.write_text(text)
            with self.assertRaises(ValueError):
                dist.properties(wrapper)

    def test_distribution(self):
        url = "https://services.gradle.org/distributions/gradle-9.3.1-all.zip"
        public = self.root / "cache.zip"
        sha = hashlib.sha256(b"zip").hexdigest()
        calls = []
        def fetch(url, timeout):
            calls.append(url)
            stream = io.BytesIO(b"zip")
            stream.geturl = lambda: url
            return stream
        for i, expected in enumerate(("fetched", "hit", "fetched")):
            home = self.root / str(i)
            if i == 2:
                public.write_bytes(b"partial")
            self.assertEqual(dist.seed(home, public, url, sha, fetch), expected)
            next(home.rglob("*.zip")).unlink()
            self.assertTrue(dist.verified(public, sha))
        self.assertEqual(len(calls), 2)
        with self.assertRaisesRegex(ValueError, "pin mismatch"):
            dist.seed(self.root / "bad", public, url, "0"*64, fetch)


if __name__ == "__main__":
    unittest.main()

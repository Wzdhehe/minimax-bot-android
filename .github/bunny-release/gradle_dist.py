# SPDX-License-Identifier: AGPL-3.0-only
"""Cache only the public, SHA-256 pinned distribution. No Gradle user home."""
import hashlib
import os
from pathlib import Path
import re
import shutil
import stat
import sys
import tempfile
import urllib.request

WRAPPER = Path("dsh-go/app/android/gradle/wrapper/gradle-wrapper.properties")


def properties(path):
    text = path.read_text().replace(r"\:", ":")
    urls = re.findall(r"^distributionUrl=(https://services[.]gradle[.]org/distributions/gradle-[0-9.]+-all.zip)$", text, re.M)
    pins = re.findall(r"^distributionSha256Sum=([a-f0-9]{64})$", text, re.M)
    if len(urls) != 1 or len(pins) != 1:
        raise ValueError("expected the pinned wrapper produced by dependencies.sh")
    return urls[0], pins[0]


def verified(path, expected):
    if not os.path.lexists(path):
        return False
    meta = path.lstat()
    if not stat.S_ISREG(meta.st_mode) or meta.st_nlink != 1 or meta.st_size > 384 << 20:
        return False
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest() == expected


def seed(folder, public, url, expected, fetch=urllib.request.urlopen):
    # PathAssembler's URL-derived directory is a locator only. The lock's
    # SHA-256 is checked here and again by the wrapper before extraction.
    number = int(hashlib.md5(url.encode(), usedforsecurity=False).hexdigest(), 16)
    name = ""
    while number:
        number, digit = divmod(number, 36)
        name = "0123456789abcdefghijklmnopqrstuvwxyz"[digit] + name
    base = url.split("/")[-1]
    target = folder / "wrapper/dists" / base[:-4] / name / base
    if target.exists() or target.with_suffix(".zip.ok").exists():
        return "wrapper-managed"
    hit = verified(public, expected)
    if not hit:
        with tempfile.TemporaryDirectory(dir=public.parent) as tmp:
            candidate = Path(tmp) / "distribution"
            with fetch(url, timeout=90) as stream, candidate.open("xb") as dst:
                if not stream.geturl().startswith("https://"):
                    raise ValueError("HTTPS required")
                while block := stream.read(1024 * 1024):
                    if dst.tell() + len(block) > 384 << 20:
                        raise ValueError("oversized distribution")
                    dst.write(block)
            if not verified(candidate, expected):
                raise ValueError("Gradle distribution pin mismatch")
            if public.is_dir() and not public.is_symlink():
                rejected = Path(tempfile.mkdtemp(prefix="rejected-gradle-", dir=public.parent))
                public.rename(rejected / "entry")
            candidate.replace(public)
    target.parent.mkdir(parents=True, exist_ok=True)
    # Wrapper deletes its local zip after expansion. No other build uses this
    # isolated runner. Preserve the public file for the save action.
    try:
        os.link(public, target)
    except OSError:
        with public.open("rb") as src, target.open("xb") as dst:
            shutil.copyfileobj(src, dst)
    return "hit" if hit else "fetched"


if __name__ == "__main__":
    url, sha = properties(WRAPPER)
    cache = Path(os.environ["RUNNER_TEMP"]) / "bunny-gradle.zip"
    if sys.argv[1:] == ["seal"]:
        if not verified(cache, sha):
            raise ValueError("invalid Gradle zip at save time")
        sys.exit(0)
    home = Path(os.environ.get("GRADLE_USER_HOME", Path.home() / ".gradle"))
    print("Gradle distribution", seed(home, cache, url, sha))

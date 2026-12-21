# SPDX-License-Identifier: AGPL-3.0-only
"""Reuse only the bootstrap and cleanup of the Linux Preview harness."""
from pathlib import Path

fixture = Path(__file__).with_name('test-bunny-preview.py')


def preview_parts(steps=2):
    source = fixture.read_text(encoding='utf-8')
    head, cases = source.split('            # preview:cases\n')
    _, cleanup = cases.split('            # preview:cleanup\n')
    tail, _ = cleanup.split('# preview:result\n')
    # Each standalone test owns its restart count, independent of the main
    # suite's case IDs and the BUNNY_HELPER_ONLY environment switch.
    loop, = [line for line in head.splitlines() if line.startswith('    for step in ')]
    return head.replace(loop, f'    for step in range({steps}):'), tail

# V14 combined independent acceptance tooling

Host-only, synthetic/offline QA probes for `origin/fix/v14-combined @ f411d72ff246aa0153a8c7fa5c9ff3a6771451bf` (baseline `20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`). Nothing here is product code; no product source, lockfile, pin, signature or CI file is modified.

## Requirements

- Node 24.22.3 (`node:sqlite` required). Node 22 is not the acceptance target.
- For `store-attribution-probe.mjs` / `memfs-rm-witness.mjs`: a plugin bundle built out-of-tree from the product's `dsh-go/tooling/bunny-plugins/build.mjs` (`mobile.generated.mjs`) and the pinned `memfs@4.51.1` `lib/index.js` plus `official-src/.../code-review/SKILL.md`.
- Phone/display adapted QA copies are included under `tests/phone-adapted` and `tests/display-adapted`; originals are preserved unchanged under `tests/upstream-phone` and `tests/upstream-display`.
- No Flutter/Dart, Android SDK, Gradle, adb or device is required by these probes; their absence is a documented acceptance blocker, not a pass.

## One-shot runner

```bash
cd /workspace/v14/combined
PATH=/workspace/v14/node24/bin:$PATH NODE_NO_WARNINGS=1 node \
  dsh-go/tooling/bunny-reliability/v14-combined/run-all.mjs \
  --root=/workspace/v14/combined --out=/tmp/v14c-run \
  --generated=/workspace/v14/plugin-build-v14/mobile.generated.mjs \
  --memfs=/workspace/v14/plugin-build-v14/node_modules/memfs/lib/index.js \
  --skill=/workspace/v14/official-src/packages/local-runtime/assets/skills/code-review/SKILL.md
```

## Individual probes

| Tool | What it proves | Boundary |
| --- | --- | --- |
| `tests/activity-probe.mjs` | Drives the real product `coordinate()` in `bunny-actions.mjs`: activity states, approval/deny/fail/stop, out-of-order tools, task timeline Dart mirror, progress per `send_to_user` part vs SSE tokens, poll model. | Dart/Flutter not executed; publish callback mirrors `bunny-preview.mjs:801-806`, full Preview HTTP server not started. |
| `tests/notify-wake-probe.mjs` | Real scheduler module SQL counts at 0/1/64/256 tasks, immediate status change, missing rows, expired approvals, account isolation, progress publish vs SSE. | Host Node + instrumentation; not Android battery/wakeups. |
| `tests/refresh-probe.mjs` | Source facts + virtual-clock model for Bunny interaction-only refresh. | Source-derived model; NOT a Flutter test and NOT device FPS. |
| `tests/transport-adaptation-probe.mjs` | One-shot busy() during sweep `await tasks()`: same-slot retry on V14; static check of retry-safe order. | Adapts an obsolete V13 fixture; does not cover Dart token amplification (still open). |
| `tests/store-attribution-probe.mjs` | Re-open store 30/120 times empty/plugin, same-instance list, owner switch, db.close()+GC; external/arrayBuffers/heap/RSS/WeakRefs separately. | Host Node; needs generated bundle; no Android claim. |
| `tests/memfs-rm-witness.mjs` | Direct memfs 4.51.1 witness: `rm` vs `unlink` with 2,764-byte SKILL.md; counts retained inodes/buffers. | Minimal failure case for `DEF-V14C-001`. |
| `tests/phone-adapted/` | V13 phone QA adapted to parse `PhoneTicker`/demand schedule; baseline `EXPECTED_RED_GREEN`, V14 `ALL_GREEN`. | Static + virtual clock; Android runtime not run. |
| `tests/display-adapted/` | V13 display QA adapted to `interactionOnly`/`BunnyRefresh`/`endInteraction`; baseline repro 0/5, V14 repro 5/5. | Source-derived virtual clock; not Flutter/Dart or device FPS. |
| `tests/upstream-phone`, `tests/upstream-display` | Unmodified V13 QA originals for audit trail (they fail on V14 only because they assume old source shape). | Do not use their V14 failure as a product regression. |
| `tools/soak-analyze.mjs` | Summarizes `v14-soak` three-arm samples/segments. | Statistics only; no device power claims. |

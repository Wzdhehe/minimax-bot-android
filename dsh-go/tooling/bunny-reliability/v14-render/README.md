<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# V14 render acceptance tooling

This directory is owned by the V13/V14 render acceptance work on `qa/v14-render`.
It only adds host-side, synthetic-data checks; it never changes product source,
existing tests, upstream pins, signing, CI or dependency locks.

Main report: [`docs/research/v14-render/README.md`](../../../../docs/research/v14-render/README.md).

## Contents

| Path | Purpose |
|---|---|
| `run-acceptance.mjs` | Orchestrator. Copies `<product-root>/dsh-go/app` plus path packages into a temp directory, injects the acceptance test there, runs Flutter baseline + acceptance tests and the Node probe, and writes redacted JSON/Markdown evidence. Supports `--product-root`. |
| `flutter/v14_render_acceptance_test.dart` | 10 widget-test scenarios using stable behavior keys and public layout relations, with one discarded warm-up then `V14_REPEAT` measured runs (default 5). |
| `node/market-1000-skills.mjs` | Synthetic 1000-skill plugin store probe against the real generated mobile bundle: index hits, index invalidation/self-heal, source-record broken handling and market cache hits/misses. |
| `results/baseline-20d96ca/` | Evidence from the fixed V13 baseline run (raw redacted logs, metrics JSON, summary, generated report). |
| `failures/` | Failure ledger. No product failure was observed on the baseline; the only red run was a test-fixture latch reuse issue, documented there. |

## Environment prepared for the recorded run

- Linux x64, Node v22.19.0 (uses `node:sqlite`; experimental warning expected), Flutter 3.47.9 / Dart 3.13.7.
- Test fonts: `NotoSansCJK-Regular.ttc` and `NotoSansCJK-Bold.ttc` from the host Noto package. The Light face was not downloadable in the sandbox and was substituted with a copy of Regular; this is recorded as an environment difference.
- Flutter packages: either a prepared `PUB_CACHE` or network access for `flutter pub get` (the runner tries offline first when a cache is given).
- Plugin bundle: `<plugins-root>/mobile.generated.mjs` and friends must be built from clean/pinned checkouts:
  - `MiniMax-AI/minimax-code` at `83d6ef829e74471eef2ab0adfac9fad361c71967`
  - `mcode-webui/minimax-code` at `78ff70e617f6a778b799f2759d4b362de9fa512f`
  - In a copy of `dsh-go/tooling/bunny-plugins`: `npm ci --ignore-scripts --no-audit --no-fund` then
    `OFFICIAL=<official-checkout> WEBUI=<webui-checkout> node build.mjs`.
  - The bundle used for evidence had SHA-256 `d4a8ea027940c6689159f0d2e035cf92375e706bfa3dfb8672efd5cd7b350edb` and passed `node --test --test-concurrency=1 store-v13.test.mjs` (3/3).
  - Pass the built directory through `--plugins-root`; do not commit generated files or `node_modules`.

## Rerun (any product root, any tested SHA)

```bash
node dsh-go/tooling/bunny-reliability/v14-render/run-acceptance.mjs \
  --product-root /path/to/minimax-bot-android \
  --expect-sha <full-tested-sha> \
  --baseline-sha 20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff \
  --out dsh-go/tooling/bunny-reliability/v14-render/results/<label> \
  --label <label> \
  --repeat 5 \
  --flutter /path/to/flutter/bin/flutter \
  --font-dir /path/to/test-fonts \
  --pub-cache /path/to/pub-cache \
  --plugins-root /path/to/built/bunny-plugins
```

Options:

- `--product-root <dir>`: defaults to the repository containing this tooling. The product tree is read-only for the runner.
- `--expect-sha <sha>`: fails fast if `git rev-parse HEAD` differs. Use this for V14 integration retests.
- `--baseline-sha <sha>`: fixed reference/ancestry check (default `20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`).
- `--repeat <n>`: recorded runs after one discarded warm-up per scenario (default 5).
- `--skip-flutter`, `--skip-node`, `--skip-baseline`, `--skip-pub-get`: explicit partial runs. Partial results are marked `partial`, never `pass`.
- `--keep-temp`: keep the temporary copy for inspection.
- `--timeout-ms <ms>`: per-command timeout.

Exit codes: `0` only when every selected stage and baseline regression pass; `3` for an explicit partial run; `1` for failed/blocked stages; `2` for invalid arguments or missing prerequisites. Missing tools or bundles fail the stage instead of being skipped as a pass. The runner removes stale artifacts from the target output directory before a new run.

What the runner writes (all paths sanitized to `<PRODUCT>`, `<TEMP>`, `<FLUTTER>`, etc.):

- `environment.json`: sanitized tool/OS summary (no environment values or credentials).
- `flutter-pub-get.log`, `flutter-baseline.log`, `flutter-acceptance.log`.
- `flutter-metrics.json`: raw synthetic `V14RENDER` runs plus per-scenario n/min/median/max summaries.
- `node-market-1000.json` and `node-market-1000.log`.
- `summary.json` and generated `report.md`.
- `flutter-failure.txt` only when the acceptance suite fails.

## Metric boundaries

- `hostMs` is wall-clock time of the test body on this Linux host (`Stopwatch`); it is subject to scheduling/JIT noise.
- `simMs` is the widget-test virtual clock advanced by `pump(duration)`; it is not wall-clock time.
- `builds`/`paints` are Flutter debug-hook callback counts; `frames` counts new scheduled frames; `requests` counts FakeBunnyClient calls in the selected window.
- Node index metrics are synthetic SQLite/zip measurements using the real generated bundle. `deflateRawSync` counts are used to distinguish full package re-parsing (index miss) from verified index hits; they are not a real-device benchmark.
- None of these numbers are Android FPS, input latency, battery use, CPU heat, or system wakeups.

## V14 retest wiring requirements

- The V14 integration must keep the behavior keys and public layout relationships used by the acceptance test (see the entry inventory in the main report). Renaming a key is a product change that requires versioning this acceptance test; do not silently edit product code from this tooling.
- Run the same script with `--product-root` pointing at the V14 checkout and `--expect-sha <v14-sha>`; keep the baseline SHA fixed at `20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`.
- Keep Node/Android/Flutter wired as a set. Plugin bundle regeneration must stay on the pinned upstream commits; no production signing, CI, dependency-lock or APK changes belong in this branch.

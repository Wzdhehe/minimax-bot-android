<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Failure ledger

## Product failures observed on the fixed V13 baseline

None. On `20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`:

- V14 functional-equivalence widget suite: 10/10 tests passed (each with one warm-up and 5 recorded runs); the two post-dispose idle observations passed.
- Baseline regression files: 21/21 passed (`bunny_v13_profile_test.dart`, `bunny_foreground_test.dart`, `v13_performance_test.dart`, `bunny_skill_market_test.dart`).
- Synthetic 1000-skill plugin probe: passed all assertions.

There are therefore no product minimum-failure cases to attach for V13. If a V14 integrated SHA later fails, add one minimal file here with: fixed baseline SHA, tested SHA, exact command, file and line, expected vs actual, and the smallest synthetic fixture that reproduces it. Do not count a skipped or expected-red test as passed.

## Test-fixture red runs (not product defects)

During construction of the new suite, two issues in the test harness itself produced red runs; both were fixed without touching product code:

1. `cross_page_manual_takeover_handback` reused one synthetic `requestId` across warm-up and recorded rounds. Production intentionally remembers attempted request IDs for the process lifetime, so later rounds were correctly not re-granted. Fixed by generating a unique synthetic `requestId` per round. Details and minimal reproduction: [test-fixture-latch-requestid.md](test-fixture-latch-requestid.md).
2. `settings_30_roundtrips` disposed the 10k-chat widget inside each measured round, so the next round had no settings entry; dispose metrics are now collected once after all rounds in a separate `settings_30_roundtrips_dispose` sample (the keyboard scenario already followed this pattern).

## Blocked / untested (not failures)

- No Java/Android SDK/adb in the sandbox: APK build, Gradle, Kotlin/JVM tests and Android device/emulator checks were not run.
- No real-device FPS, input latency, power or wakeup measurement; host widget-test counters are not device measurements.
- No real accounts, paid models, network services or production signing/CI/pins/locks were touched.

# Bunny Android V20.1 continuity QA kit

Host-only, synthetic acceptance tests for V20.1 ordinary Skydive and duplex continuity.
No Android device, real account, real screen content, paid service, or real network is used.

## Layout

- `node/`: independent Node tests using the real `bunny-skydive.mjs`, `bunny-duplex.mjs`,
  `bunny-duplex-bridge.mjs`, `bunny-duplex-tools.mjs` with a local synthetic host.
  - `v201-fixtures.mjs`: synthetic world/helpers; requests explicitly carry `protocol: 2`.
  - `t01-skydive-v201.test.mjs`: 9 ordinary-mode cases (lock, in-flight, A-B-C-A, refusal,
    timeout/late, pause, unknown handoff, invalidateOnly/beforeInput).
  - `t02-duplex-bridge-v201.test.mjs`: 4 duplex bridge cases (restricted receipt even when
    RPC expired + sensitive screen flag drops payload + next-attempt key isolation; recoverable
    reconnect and old session scope; unknown confirmation latch; exclusive switch_app).
  - `t03-cost-idle-v201.test.mjs`: host timing and timer instrumentation (not Android power).
- `dart/v201_continuity_test.dart`: 6 controller cases for `BunnySkydiveController`:
  nativeEvent submit admission, foregroundChanged serialization/invalidateOnly, old 141/209
  non-closing refusal behavior, unexpected transport close-once.
- `kotlin/`: 15 JVM cases against real product `SkyFence`, `SkydivePolicy`,
  `SkyPresentation`, `SkyNavigation`, `DuplexLink`, `DuplexState`, `OmniEngine`,
  `AudioUnits`, with independent fakes in `fixtures/` (fake clock, window, service, socket,
  media, bridge mirrors). `run-tests.sh` compiles the fakes and tests and runs all 15.

## Requirements

- Node 22+ (tests run from `dsh-go/tooling/android-node-probe`).
- Node tests need `re2js` visible to `dsh-go/tooling/mobile-runtime-bundle`. For a temporary
  run only, install outside the tracked tree and symlink:
  ```bash
  mkdir -p /workspace/v20.1-continuity/tmp/npm-re2js
  (cd /workspace/v20.1-continuity/tmp/npm-re2js && npm install --no-save re2js@2.11.0)
  ln -s /workspace/v20.1-continuity/tmp/npm-re2js/node_modules \
    dsh-go/tooling/mobile-runtime-bundle/node_modules
  ```
  Never commit `node_modules`, the symlink, or lockfile changes. Remove the symlink after the run.
- Flutter 3.50.4 / Dart 3.14.4 with pub cache and test fonts available; use `--no-pub` so
  `pubspec.lock` is untouched.
- JDK 17+ and Kotlin compiler embeddable 2.1.21 + stdlib/reflect/script-runtime + coroutines
  1.8.0 + trove4j + annotations + json + android-all + okhttp 4.12.0 + okio 3.6.0 in `LIBS`.

## Run

### Node (15 cases)

```bash
cd dsh-go/tooling/android-node-probe
node --test --test-force-exit --test-timeout=20000 \
  ../bunny-reliability/v20.1-continuity/node/t0*.test.mjs
```

### Dart (6 cases)

```bash
cd dsh-go/app
PUB_CACHE=/workspace/.tools/pub-cache HOME=/workspace/.home \
DSH_TEST_FONT_DIR=/workspace/.tools/fonts \
/workspace/.tools/flutter/bin/flutter test --no-pub -r expanded \
  --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true \
  ../tooling/bunny-reliability/v20.1-continuity/dart/v201_continuity_test.dart
```

### Kotlin (15 cases)

```bash
JAVA=/workspace/.v18-tools/jdk/bin/java \
LIBS=/workspace/.v18-tools/libs \
OUT=/workspace/v20.1-continuity/tmp/kotlin-v201/out \
bash dsh-go/tooling/bunny-reliability/v20.1-continuity/kotlin/run-tests.sh
```

The script writes only build/log files under `OUT`; product sources are compiled read-only.
Run from anywhere after setting `JAVA`/`LIBS`/`OUT` as needed.

## Boundaries

- Node tests use synthetic host callbacks and fake timers/clocks; no real WebSocket or API.
- Dart tests inject fake `call/native/settings/navigation`; no platform channel or widgets.
- Kotlin tests are host JVM tests with fake Android/service/media layers. They are not Android
  ART, device accessibility, hardware screenshot, real audio, or power measurements.
- The old V20 QA suite is intentionally not duplicated here; its original files, adapted-run
  disclosure, and logs live in `docs/research/v20.1-continuity/`.

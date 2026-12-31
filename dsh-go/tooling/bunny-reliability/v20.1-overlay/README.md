# V20.1 overlay independent QA tooling

Baseline: `fix/v20.1-combined` @ `f41959fea4b49da24f984f4b218720ab4ebe4d05`, branch `qa/v20.1-overlay`.

All inputs are synthetic. No real account, key, screenshot, paid service, phone or emulator is used.
Host JVM/Node/Flutter evidence is not Android-runtime or Xiaomi 14 device evidence.

## Layout

- `run-all.mjs` — one-command runner (static + Node + Kotlin + Flutter), writes `docs/research/v20.1-overlay/evidence/run-all.json`.
- `static/check-android-contract.mjs` — source contract audit; also emits residual findings as data.
- `node/test-v201-skydive.mjs` — protocol-2 state machine checks against real `bunny-skydive.mjs`.
- `kotlin/SkyV201Check.kt` — draft/presentation/geometry/swipe/fence/captions/safety over real Kotlin sources.
- `kotlin/DuplexV201Check.kt` — DuplexControls/Caption/Phase/DuplexAction checks over real `DuplexState.kt` + `SkyState.kt`.
- `flutter/v201_fixture.dart` — synthetic protocol-2 native/Node substitutes.
- `flutter/v201_controller_test.dart` — real `BunnySkydiveController` checks (D1/D2/D3, receipts, mismatch, no-revive).
- `flutter/v201_duplex_test.dart` — real `BunnyDuplex` emergency stop/close checks.
- `flutter/v201_ui_test.dart` — en/zh widget checks (mode switch, retry copy, Android 14 requirement, supportsOmni, launch, blocked apps, prepareVoice copy).

## Run

```bash
FLUTTER_BIN=/path/to/flutter \
PUB_CACHE=/path/to/pub-cache \
DSH_TEST_FONT_DIR=/path/to/fonts \
KOTLINC=/path/to/kotlinc \
ANDROID_JAR=/path/to/android.jar \
JAVA_BIN=/path/to/java \
MBOT_NODE_MODULES=/path/to/node_modules \
node dsh-go/tooling/bunny-reliability/v20.1-overlay/run-all.mjs
```

`MBOT_NODE_MODULES` is only needed when the product's `mobile-runtime-bundle/node_modules` is absent;
the runner creates a temporary link and removes it in `finally`.

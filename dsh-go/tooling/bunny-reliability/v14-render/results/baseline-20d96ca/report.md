# V14 render acceptance run

- Status: **pass**
- Baseline SHA: `20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`
- Tested SHA: `20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff` (qa/v14-render)
- Duration: 206.5 s
- Node: v22.19.0; Flutter: Flutter 3.47.9 • channel stable • https://github.com/flutter/flutter.git; Dart: Dart 3.13.7
- Repeat: 5 (after one discarded warm-up per scenario)
- Host metrics only; not Android FPS, battery or wakeups.

## Flutter acceptance

- Suite: pass (flutter-acceptance.log)
- Baseline regression: pass (tests: 21)

| Scenario | runs | host ms | sim ms | builds | paints | key counts |
|---|---:|---:|---:|---:|---:|---|
| chat_10k_variable_height | 5 | median 199 [182–231] | median 300 [300–300] | median 974 [974–974] | median 903 [903–903] | bigMarkdownKeyMounted=true, disposeHasScheduledFrame=false |
| large_markdown_isolated | 5 | median 375 [214–482] | median 0 [0–0] | median 641 [641–641] | median 849 [849–849] |  |
| three_fast_flings | 5 | median 201 [132–369] | median 691 [691–691] | median 439 [439–439] | median 1125 [1125–1125] | disposeHasScheduledFrame=false |
| streaming_updates | 5 | median 4 [3–9] | median 10000 [10000–10000] | median 1 [1–1] | median 289 [289–289] | disposeHasScheduledFrame=false |
| task_1000_events | 5 | median 150 [104–175] | median 128 [128–128] | median 940 [940–940] | median 1327 [1327–1327] |  |
| todo_expand_keyboard | 5 | median 138 [80–170] | median 1200 [1200–1200] | median 1035 [1035–1035] | median 1473 [1473–1473] |  |
| return_to_source | 5 | median 605 [542–713] | median 4300 [4300–4300] | median 6970 [6970–6970] | median 8862 [8862–8862] | highlightFound=true |
| cross_page_manual_takeover_handback | 5 | median 315 [218–594] | - | - | - | settingsVisibleDuringHandback=true |
| settings_30_roundtrips | 5 | median 3215 [2695–4912] | median 63000 [63000–63000] | median 71580 [71580–71580] | median 91380 [91380–91380] |  |
| settings_30_roundtrips_dispose | 1 | - | - | - | - | disposeHasScheduledFrame=false |
| keyboard_and_theme_changes | 5 | median 157 [136–201] | median 1600 [1600–1600] | - | - | brightnessDark=dark, brightnessLight=light |
| keyboard_and_theme_changes_dispose | 1 | - | - | - | - | disposeHasScheduledFrame=false |

## Plugin market 1000-skill probe

- Status: pass
- Fixture: 20 packages × 50 skills = 1000 plugin skills + 1 builtin; 20 market pages × 50 = 1000 entries
- Clean reopen index hits: 20/20 packages, 1000 skills, deflate=0, list inflate=0, view inflate=4/4
- Invalid index rows: hits 15, misses/repaired 5, recompressedSkills=250
- Damaged source: broken=1, hiddenSkills=50, visibleLocal=950
- Market cache: pagesHit=20, entriesHit=1000, staleMiss=1, malformedMiss=1, headRefreshEvicted=1

## Rerun

```bash
node <TOOLING>/run-acceptance.mjs --product-root <product-root> --out <out-dir> --repeat 5 --flutter <flutter-bin> --font-dir <font-dir> --pub-cache <pub-cache> --plugins-root <built-bunny-plugins>
```

## Untested / limitations

- Android APK build and Gradle/Kotlin/JVM tests: Java/Android SDK not available in this sandbox
- Android emulator/device: native WebView, permission dialogs, browser lease, notifications not exercised
- Real-device frame timing, input latency, power and system wakeups: host widget-test counters are not device measurements
- Signed release APK, upstream pins, production CI and dependency locks are out of scope and unchanged
- Kotlin/JVM suite blocked: no java binary
- Android device checks blocked: no Android SDK/adb

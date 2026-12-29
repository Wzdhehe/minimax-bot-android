# V14 build acceptance summary (v13-baseline)

- Baseline SHA: 20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff
- Tested SHA: 20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff
- Branch: qa/v14-build
- Overall: passed_with_gaps
- Tool versions: Python Python 3.11.2; Node v24.22.3; Git git version 2.39.5; Java MISSING; Flutter MISSING; ADB MISSING

| Suite | Status | Detail | Wall ms |
|---|---|---|---:|
| fixture-summary | pass | fixture hashes recorded |  |
| preview-chain | pass | 94/94 checks |  |
| guardrails-static | pass | 31/31 static checks; not device proof |  |
| python-release-tests | pass_with_skipped | tests=13 pass=12 fail=0 skipped=1 | 159.0 |
| v13-node-suite | pass | tests=606 pass=606 fail=0 cancelled=0 skipped=0 | 21539.7 |
| plugin-tests | pass | bullets:68/68; test:26/26; test_bundle:26/26 |  |
| permission-standalone | pass | PASS marker | 254.6 |
| v12-independent | pass | repeat=5 independent/regression all pass; timing={'independent': {'runs': 5, 'wallMs': [11723, 11819, 11895, 11939, 11985], 'medianMs': 11895, 'minMs': 11723, 'maxMs': 11985}, 'regression': {'runs': 5, 'wallMs': [7446, 7526, 7571, 7618, 7775], 'medianMs': 7571, 'minMs': 7446, 'maxMs': 7775}} |  |
| apk-attribution-selftest | pass | synthetic fixture only; benchmark={'runs': 5, 'warmup': 5, 'wallMs': [20.725, 20.51, 23.139, 20.752, 20.792], 'medianMs': 20.752, 'minMs': 20.51, 'maxMs': 23.139, 'note': 'Host Python wall time over a synthetic fixture; not phone power, wakeups, or FPS.'} |  |
| product-tracked-unchanged | pass | tracked product files unchanged |  |

Blocked/skipped are not counted as passes. See README for untested device items.

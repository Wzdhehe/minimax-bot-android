<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Test-fixture failure: reused requestId hits the process-lifetime grant latch

- Status: test-fixture issue, fixed; not a product defect.
- Product baseline: `20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`.
- First seen in: `flutter/v14_render_acceptance_test.dart`, scenario `cross_page_manual_takeover_handback`.
- Product behavior involved: `dsh-go/app/lib/bunny/bunny_foreground.dart:132` checks the process-wide `_attemptedGrants` set (declared at `:193`) before offering a grant. This intentionally prevents replaying an uncertain native grant.

## Minimal reproduction

The test used the same synthetic fixture ID `handback` in every round (warm-up plus repeated runs). Inside one `testWidgets` body the production static latch survives between rounds:

1. Warm-up round: no grant while `manual=true`; after `manual=false`, log becomes `['grant:worker', 'allow:5']`.
2. Recorded round with the same `requestId` (both `requestId` and the task entry reuse `perm_abcdefghhandback`): the latch contains the ID, so `_offer` returns before granting.
3. Expected `['grant:worker', 'allow:5']`; actual `[]` (first observed `['grant:worker']` during earlier fixture edits, then `[]` once the latch had recorded the warm-up attempt).

Command used to isolate it:

```bash
flutter test --no-pub -r expanded --dart-define=V14_REPEAT=1 \
  --plain-name cross_page_manual_takeover_handback test/bots/v14_render_acceptance_test.dart
```

A log line showed the warm-up run produced the expected grant/allow, while the recorded run produced `log=[]` with the browser state at `{task: worker, manual: false}`.

## Fix

Test fixture only: each round builds a distinct synthetic request tag (`handbackwarmup` for warm-up, `handback0` … `handback4` for recorded rounds), so every round is a first-seen handback. All 5 recorded rounds now observe blocked manual grants = 0, handback grants = 1, allows = 1, replay after pop = 0. Product code and assertions were not changed. Reference baseline test `bunny_foreground_test.dart` (12 tests) also passes.

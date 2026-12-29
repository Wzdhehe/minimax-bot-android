# V13 round-1 evidence summary

- Product HEAD: `20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff` on `qa/v14-transport`
- Baseline: `origin/fix/v13-combined@20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`
- Generated: 2026-12-29T06:04:25.020Z; wall 12577 ms; runs=5
- Node 22.19.0; Python Python 3.11.2; Flutter: UNAVAILABLE; Java: UNAVAILABLE

## Section status
- staticAudit: ok (404 ms)
- historySweep: ok (77 ms)
- taskQuery: ok (52 ms)
- notificationCost: ok (295 ms)
- clientScenarios: ok (59 ms)
- isolatedVariants: ok (356 ms)
- fdConcurrency: ok (5201 ms)
- existingNodeTests: ok (3301 ms)
- reproExpectedCurrentFailures: ok (244 ms)

## Static audit
- checks 15/15; failed: []

## Sweep (actual module)
```json
{
  "hourGate": {
    "t0": 1000,
    "baseTaskCalls": 1,
    "firstTaskCalls": 2,
    "callsBeforeGate": 2,
    "callsAtGate": 3,
    "gated": true
  },
  "policyReset": {
    "afterFirst": 2,
    "beforeResetSweep": 3,
    "afterReset": 4,
    "beforeDaysSweep": 5,
    "afterDays": 5,
    "resetWorks": true,
    "disableSkipsTasks": true
  },
  "busyRace": {
    "rowAfterRace": [
      "job",
      "live",
      "chat"
    ],
    "jobStillPresentSameSlot": true,
    "jobPresentAfterOneHour": true,
    "taskCalls": 3,
    "defect": true,
    "controlCleared": true
  },
  "batchCap": {
    "remainingAfterFirst": 2,
    "remainingSameSlot": 2,
    "perSweepCap": 8,
    "batchCapConfirmed": true
  },
  "hourGateMs": 3600000
}
```

## Client behavior mirror (per 60s unless noted; median [min–max] over 5 seeded runs)
- `main_60s_no_first_token` (60000 ms): progress=87, state=1, inbox=15, notifications=12; total median 115 [115–115]; response bytes median 21704
- `token_by_token_60s` (60000 ms): progress=154, state=121, inbox=120, notifications=12; total median 407 [405–408]; response bytes median 1324696
- `long_thinking_120s` (120000 ms): progress=171, state=1, inbox=30, notifications=24; total median 226 [226–226]; response bytes median 32330
- `tasks_1_active_60s` (60000 ms): state=1, inbox=15, task=64, notifications=12; total median 92 [92–92]; response bytes median 73611
- `tasks_4_active_60s` (60000 ms): state=1, inbox=15, task=64, notifications=12; total median 92 [92–92]; response bytes median 73611
- `read_old_history_60s` (60000 ms): progress=149, state=31, inbox=31, notifications=5, history=12; total median 228 [228–228]; response bytes median 464342
- `covered_default_60s` (60000 ms): state=1, notifications=12; total median 13 [13–13]; response bytes median 11816
- `covered_auto_60s` (60000 ms): progress=19, state=1, inbox=15, notifications=12; total median 47 [47–47]; response bytes median 15312
- `locked_local_file_60s` (60000 ms): progress=163, state=2, notifications=12; total median 177 [177–177]; response bytes median 37934
- `progress_disconnect_60s` (60000 ms): progress=79(fail 2), state=3, inbox=14, notifications=12; total median 108 [108–109]; response bytes median 42242
- `repeated_reconnect_60s` (60000 ms): progress=138(fail 6), state=31, inbox=31, notifications=12; total median 212 [212–212]; response bytes median 351638

## Notification / wake cost (actual scheduler module + fixture)
- wake0: tasks=0, cold DB 1 (writes 0), warm DB/poll median 1, warm ms median 0.01
- wake1: tasks=1, cold DB 5 (writes 1), warm DB/poll median 2, warm ms median 0.03
- wake4: tasks=4, cold DB 17 (writes 4), warm DB/poll median 5, warm ms median 0.05
- wake64: tasks=64, cold DB 257 (writes 64), warm DB/poll median 65, warm ms median 0.77
- wake256: tasks=256, cold DB 1025 (writes 256), warm DB/poll median 257, warm ms median 2.43
- notifications payload bytes: {"notifications0":{"events":0,"pending":4,"bytes":424},"notifications16":{"events":16,"pending":4,"bytes":1328},"notifications64":{"events":64,"pending":4,"bytes":4088},"notifications256":{"events":256,"pending":4,"bytes":15362}}

## Isolated experiment (NOT product)
- semantic checks 15/15
- main_60s_no_first_token: current 115 req/21689 B; client_fix 115 req/21485 B; revision_shortpoll 115 req/20570 B; longpoll_delta 29 req/12780 B
- token_by_token_60s: current 379 req/1332740 B; client_fix 274 req/1320671 B; revision_shortpoll 274 req/1319756 B; longpoll_delta 262 req/73802 B
- tasks_1_active_60s: current 177 req/76125 B; client_fix 177 req/75921 B; revision_shortpoll 177 req/75006 B; longpoll_delta 41 req/21748 B
- tasks_4_active_60s: current 177 req/76125 B; client_fix 177 req/75921 B; revision_shortpoll 177 req/75006 B; longpoll_delta 41 req/21748 B
- locked_local_file_60s: current 180 req/27514 B; client_fix 180 req/27310 B; revision_shortpoll 180 req/27310 B; longpoll_delta 180 req/27310 B

## FD transport concurrency (host socketpairs, actual modules)
- c=1: ok=[1,1,1,1,1], failed=[0,0,0,0,0], wall median 21.6 ms [20.28–22.31], peak active 1
- c=4: ok=[4,4,4,4,4], failed=[0,0,0,0,0], wall median 22.98 ms [22.74–23.62], peak active 4
- c=8: ok=[8,8,8,8,8], failed=[0,0,0,0,0], wall median 26.22 ms [25.18–27.35], peak active 8
- c=16: ok=[16,16,16,16,16], failed=[0,0,0,0,0], wall median 28.92 ms [28.11–30.56], peak active 16
- c=32: ok=[32,32,32,32,32], failed=[0,0,0,0,0], wall median 32.92 ms [32.09–35.93], peak active 32
- c=64: ok=[64,64,64,64,64], failed=[0,0,0,0,0], wall median 40.98 ms [39.23–58.06], peak active 64
- boundary c=65: ok 64/65, child ingress bot_transport_unavailable

## Existing regressions
- {"command":"node --test --test-concurrency=1 dsh-go/runtime/minimax-bot-host/bunny-history.test.mjs dsh-go/runtime/minimax-bot-host/bunny-task-events.test.mjs dsh-go/runtime/minimax-bot-host/bot-fd-transport.test.mjs dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.test.mjs dsh-go/tooling/android-node-probe/test-bunny-permission-decisions.mjs dsh-go/tooling/android-node-probe/test-bunny-authorized-files.mjs dsh-go/tooling/android-node-probe/test-bunny-workbench-v12.mjs","exitCode":0,"tests":77,"pass":77,"fail":0,"skipped":0,"permissionScript":{"command":"node test-bunny-permission.mjs (cwd dsh-go/tooling/android-node-probe)","exitCode":0,"pass":true},"stderrTail":[]}

## Repro (expected red on V13 baseline)
- sweep-busy-hour.mjs: exit 1 — DEFECT: job remains after one full hour because nextSweep was set before await tasks()/busy() recheck
- progress-token-amplification.mjs: exit 1 — DEFECT: each token causes one full /state reload plus one immediate /task/inbox request and resets inbox idle
- notification-full-scan.mjs: exit 1 — DEFECT: every notification poll performs per-task DB work (65 calls for 64 tasks)

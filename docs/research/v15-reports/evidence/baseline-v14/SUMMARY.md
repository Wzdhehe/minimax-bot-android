# V15 reports evidence summary (baseline-v14)

- Generated: 2026-12-29T12:42:33.982Z
- Product: f411d72ff246aa0153a8c7fa5c9ff3a6771451bf (qa/v15-reports), baseline matches: true
- Official: 83d6ef829e74471eef2ab0adfac9fad361c71967, pinned matches: true
- Node: v22.19.0 on Linux 5.10.134-18.0.15.lifsea8.x86_64
- Signature expectation: baseline; baselineMatches=true; fixedSignature=RED; wallMs=82702

| Scenario | Status | Checks (ok/total) | Failed checks |
|---|---:|---:|---|
| static-entry-official | PASS | 17/17 |  |
| aggregate-2s-real-entry | PASS | 8/8 |  |
| rolling-minute-three-batches | FAIL | 1/3 | rolling-minute-three-batch-limit, fourth-batch-waits-for-window |
| busy-main-injection-1-5-20 | PASS | 24/24 |  |
| batch-sizes-and-queryable | PASS | 20/20 |  |
| stopped-report-parity | FAIL | 2/5 | stopped-enqueued-for-chief-wake, stopped-included-in-model-batch, stopped-has-chief-reply |
| isolation-main-project-cron-account | PASS | 8/8 |  |
| crash-at-claim | PASS | 2/2 |  |
| crash-at-model-return-and-writeback | PASS | 5/5 |  |
| crash-before-ack | PASS | 2/2 |  |
| stale-during-assess-ungrouped | FAIL | 2/3 | stale-old-summary-not-written-after-new-round |
| stale-race-claimed-orphan | FAIL | 1/4 | stale-group-no-claimed-orphan-after-stale, stale-group-no-orphan-after-restart, stale-group-old-batch-had-no-fallback-result |
| autowake-off-crash-orphan | FAIL | 1/3 | autowake-off-recovery-does-not-strand-claimed-row, autowake-off-result-or-explicit-drop-queryable |
| auto-wake-disabled-guard | PASS | 2/2 |  |
| official-runtime-execution | BLOCKED | 0/0 |  |
| android-arm64-device | NOT_RUN | 0/0 |  |

## Shortest repro scripts

| Script | Exit | Expected | Matched | Diagnostic |
|---|---:|---:|---|---|
| 01-rolling-minute-no-cap.mjs | 1 | 1 | true | REPRO rolling-minute: batchesWithin60s=5 totalBatches=5 callTimes=[1700000002000,1700000004001,1700000006002,1700000008003,1700000010004] expectedMax=3 DEFECT_REPRODUCED |
| 02-stopped-not-reported.mjs | 1 | 1 | true | REPRO stopped-report: cardQueryable=true queueRow=false inModelBatch=false batchReply=null completedReply=true DEFECT_REPRODUCED |
| 03-stale-ungrouped-old-reply.mjs | 1 | 1 | true | REPRO stale-ungrouped: firstBatchStarted=true oldReply="STALE-OLD-REPLY" newReply="FRESH-NEW-REPLY" DEFECT_REPRODUCED |
| 04-stale-group-claimed-orphan.mjs | 1 | 1 | true | REPRO stale-group-orphan: orphanBeforeRestart=true orphanAfterRestart=true shape={"before":{"old1":{"claimed":1700000002000,"reply":null,"batchReply":null},"old2":{"claimed":1700000002000,"reply":null,"batchReply":null}},"after":{"old1":{"claimed":1700000002000,"reply":null,"batchReply":null},"old2":{"claimed":1700000002000,"reply":null,"batchReply":null},"new3":{"claimed":1700000004001,"reply":"F |
| 05-autowake-off-crash-orphan.mjs | 1 | 1 | true | REPRO autowake-off-crash: modelStartedBeforeCrash=true recoveryQueue=[{"claimed":1700000002000,"reply":null}] recoveryJournal=0 afterReenable={"queue":{"claimed":1700000002000,"reply":null},"batchReply":null,"calls":0} DEFECT_REPRODUCED |

# V15 slots QA evidence - v14-baseline

- root: /workspace/v15/slots
- product SHA: f411d72ff246aa0153a8c7fa5c9ff3a6771451bf (expected V14 baseline f411d72ff246aa0153a8c7fa5c9ff3a6771451bf)
- official SHA expected: 83d6ef829e74471eef2ab0adfac9fad361c71967 (verified root /workspace/v14/official-src)
- node: v22.19.0 / linux x64
- generated: 2026-12-29T12:41:31.359Z
- scenarios: 15 PASS / 7 FAIL / 22 total; host wall 456 ms

| Scenario | Status | Host ms | Key checks |
|---|---|---:|---|
| contracts-and-config | PASS | 25 | all pass |
| official-reference | PASS | 95 | all pass |
| matrix-c1-q4 | PASS | 16 | all pass |
| matrix-c1-q20 | PASS | 22 | all pass |
| matrix-c3-q4 | PASS | 6 | all pass |
| matrix-c3-q20 | PASS | 22 | all pass |
| sync-question-waits-releases-and-resumes | FAIL | 13 | FAIL:resumed_task_priority_over_fresh_queue |
| permission-allow-resumes-parent-projection | FAIL | 10 | FAIL:permission_continuation_priority |
| permission-deny-resumes-once | FAIL | 7 | FAIL:denied_continuation_priority |
| async-question-nonblocking | FAIL | 5 | FAIL:async_question_task_completes; FAIL:async_question_creates_no_waiting_request |
| sync-question-timeout | PASS | 7 | all pass |
| permission-timeout | PASS | 6 | all pass |
| simultaneous-approvals | FAIL | 53 | FAIL:first_slot_goes_to_resumed_task; FAIL:all_three_continuations_precede_fresh_queue |
| cancel-waiting-question | PASS | 7 | all pass |
| cancel-approval-race | PASS | 6 | all pass |
| manual-stop | PASS | 7 | all pass |
| restart-waiting-and-orphan | FAIL | 16 | FAIL:restart_resumed_task_priority |
| restart-answered-question-resumes | FAIL | 10 | FAIL:recovered_answer_priority |
| restart-uncertain-approval-fails-closed | PASS | 8 | all pass |
| simultaneous-answers | PASS | 8 | all pass |
| child-permission-escalation | PASS | 21 | all pass |
| workbench-slots-wiring | PASS | 7 | all pass |

## contracts-and-config - Android config, workbench slots and product static markers

Status: **PASS**; host wall 25 ms.

| Check | Result | Expected | Actual |
|---|---|---|---|
| preview_wires_workbench_slots | PASS |  |  |
| android_ui_choices_preserved | PASS |  |  |
| workbench_default_slots | PASS | 2 | 2 |
| workbench_accepts_slots_3 | PASS | 3 | 3 |
| workbench_accepts_slots_2 | PASS | 2 | 2 |
| workbench_accepts_slots_0 | PASS | 0 | 0 |
| workbench_rejects_slots_1 | PASS | "bunny_space_invalid" | "bunny_space_invalid" |
| workbench_rejects_slots_4 | PASS | "bunny_space_invalid" | "bunny_space_invalid" |
| workbench_rejects_slots_-1 | PASS | "bunny_space_invalid" | "bunny_space_invalid" |

Metrics: {"workbench_observation":"Baseline Android workbench exposes 2/3/unlimited and rejects 1; scheduler-level concurrency 1 is exercised directly per QA matrix."}

## official-reference - Official assignment waiting/status reference contract (read-only)

Status: **PASS**; host wall 95 ms.

| Check | Result | Expected | Actual |
|---|---|---|---|
| official_sha_fixed | PASS | "83d6ef829e74471eef2ab0adfac9fad361c71967" | "83d6ef829e74471eef2ab0adfac9fad361c71967" |
| official_waiting_releases_slot | PASS |  |  |
| official_max_active_20 | PASS |  |  |
| official_sync_async_question | PASS |  |  |
| official_subagent_permission_escalation | PASS |  |  |

## matrix-c1-q4 - Concurrency 1 with queue depth 4

Status: **PASS**; host wall 16 ms.

| Check | Result | Expected | Actual |
|---|---|---|---|
| initial_active_count | PASS | 1 | 1 |
| initial_started_sessions | PASS | ["task00"] | ["task00"] |
| initial_state_counts | PASS | {"running":1,"queued":4} | {"running":1,"queued":4} |
| initial_in_flight | PASS | 1 | 1 |
| queue_drained_without_deadlock | PASS |  | {"submissions":5,"guard":5,"total":5} |
| max_in_flight_equals_capacity | PASS | 1 | 1 |
| no_over_limit | PASS | 0 | 0 |
| no_double_run | PASS | 1 | {"doubleRuns":0,"maxActivePerSession":1} |
| each_task_started_once | PASS | 1 | "0 anomalies" |
| all_completed | PASS |  | {"completed":5} |

Runtime snapshots (virtual ms / actual in-flight):

| Phase | Virtual ms | In-flight | Max in-flight | States |
|---|---:|---:|---:|---|
| initial | 1000 | 1 | 1 | {"running":1,"queued":4} |
| final | 1035 | 0 | 1 | {"completed":5} |

Metrics: {"metrics":{"totalTasks":5,"finalSubmissions":5,"maxInFlight":1,"maxActivePerSession":1,"overLimitEvents":0,"doubleRunEvents":0,"hostWallMs":16,"virtualClockMs":35}}

## matrix-c1-q20 - Concurrency 1 with queue depth 20

Status: **PASS**; host wall 22 ms.

| Check | Result | Expected | Actual |
|---|---|---|---|
| initial_active_count | PASS | 1 | 1 |
| initial_started_sessions | PASS | ["task00"] | ["task00"] |
| initial_state_counts | PASS | {"running":1,"queued":20} | {"running":1,"queued":20} |
| initial_in_flight | PASS | 1 | 1 |
| queue_drained_without_deadlock | PASS |  | {"submissions":21,"guard":21,"total":21} |
| max_in_flight_equals_capacity | PASS | 1 | 1 |
| no_over_limit | PASS | 0 | 0 |
| no_double_run | PASS | 1 | {"doubleRuns":0,"maxActivePerSession":1} |
| each_task_started_once | PASS | 1 | "0 anomalies" |
| all_completed | PASS |  | {"completed":21} |

Runtime snapshots (virtual ms / actual in-flight):

| Phase | Virtual ms | In-flight | Max in-flight | States |
|---|---:|---:|---:|---|
| initial | 1000 | 1 | 1 | {"running":1,"queued":20} |
| final | 1147 | 0 | 1 | {"completed":21} |

Metrics: {"metrics":{"totalTasks":21,"finalSubmissions":21,"maxInFlight":1,"maxActivePerSession":1,"overLimitEvents":0,"doubleRunEvents":0,"hostWallMs":22,"virtualClockMs":147}}

## matrix-c3-q4 - Concurrency 3 with queue depth 4

Status: **PASS**; host wall 6 ms.

| Check | Result | Expected | Actual |
|---|---|---|---|
| initial_active_count | PASS | 3 | 3 |
| initial_started_sessions | PASS | ["task00","task01","task02"] | ["task00","task01","task02"] |
| initial_state_counts | PASS | {"running":3,"queued":4} | {"running":3,"queued":4} |
| initial_in_flight | PASS | 3 | 3 |
| queue_drained_without_deadlock | PASS |  | {"submissions":7,"guard":7,"total":7} |
| max_in_flight_equals_capacity | PASS | 3 | 3 |
| no_over_limit | PASS | 0 | 0 |
| no_double_run | PASS | 1 | {"doubleRuns":0,"maxActivePerSession":1} |
| each_task_started_once | PASS | 1 | "0 anomalies" |
| all_completed | PASS |  | {"completed":7} |

Runtime snapshots (virtual ms / actual in-flight):

| Phase | Virtual ms | In-flight | Max in-flight | States |
|---|---:|---:|---:|---|
| initial | 1000 | 3 | 3 | {"running":3,"queued":4} |
| final | 1049 | 0 | 3 | {"completed":7} |

Metrics: {"metrics":{"totalTasks":7,"finalSubmissions":7,"maxInFlight":3,"maxActivePerSession":1,"overLimitEvents":0,"doubleRunEvents":0,"hostWallMs":6,"virtualClockMs":49}}

## matrix-c3-q20 - Concurrency 3 with queue depth 20

Status: **PASS**; host wall 22 ms.

| Check | Result | Expected | Actual |
|---|---|---|---|
| initial_active_count | PASS | 3 | 3 |
| initial_started_sessions | PASS | ["task00","task01","task02"] | ["task00","task01","task02"] |
| initial_state_counts | PASS | {"running":3,"queued":20} | {"running":3,"queued":20} |
| initial_in_flight | PASS | 3 | 3 |
| queue_drained_without_deadlock | PASS |  | {"submissions":23,"guard":23,"total":23} |
| max_in_flight_equals_capacity | PASS | 3 | 3 |
| no_over_limit | PASS | 0 | 0 |
| no_double_run | PASS | 1 | {"doubleRuns":0,"maxActivePerSession":1} |
| each_task_started_once | PASS | 1 | "0 anomalies" |
| all_completed | PASS |  | {"completed":23} |

Runtime snapshots (virtual ms / actual in-flight):

| Phase | Virtual ms | In-flight | Max in-flight | States |
|---|---:|---:|---:|---|
| initial | 1000 | 3 | 3 | {"running":3,"queued":20} |
| final | 1161 | 0 | 3 | {"completed":23} |

Metrics: {"metrics":{"totalTasks":23,"finalSubmissions":23,"maxInFlight":3,"maxActivePerSession":1,"overLimitEvents":0,"doubleRunEvents":0,"hostWallMs":21,"virtualClockMs":161}}

## sync-question-waits-releases-and-resumes - Sync question releases slot; answered task resumes original task first

Status: **FAIL**; host wall 13 ms.

| Check | Result | Expected | Actual |
|---|---|---|---|
| initial_active | PASS | ["task00","task01","task02"] | ["task00","task01","task02"] |
| waiting_state_answer | PASS | "waiting_answer" | "waiting_answer" |
| pending_ask_request_created | PASS |  | {"kind":"ask","status":"pending"} |
| waiting_task_released_slot | PASS |  | {"active":["task01","task02","task03"],"submissions":4,"inFlight":3} |
| answer_recorded | PASS | "answered" | "answered" |
| answered_task_queued | PASS | "queued" | "queued" |
| answer_while_full_no_over_limit | PASS |  | {"submissions":4,"inFlight":3} |
| resumed_task_priority_over_fresh_queue | FAIL | "task00" | "task04" |
| resumed_same_task_content | PASS | "甲" | "甲" |
| running_state_after_resume | PASS | "running" | "running" |
| resumed_not_double_run | PASS |  | {"task00Submissions":2,"inFlight":3,"max":3} |
| all_tasks_complete_no_deadlock | PASS |  | {"states":{"completed":7},"drainSteps":4} |
| final_bounds | PASS |  | {"maxInFlight":3,"overLimit":0,"doubleRuns":0,"task00Submissions":2} |

Runtime snapshots (virtual ms / actual in-flight):

| Phase | Virtual ms | In-flight | Max in-flight | States |
|---|---:|---:|---:|---|
| initial | 1000 | 3 | 3 | {"running":3,"queued":4} |
| after-wait | 1100 | 3 | 3 | {"waiting_answer":1,"running":3,"queued":3} |
| after-answer-while-full | 2000 | 3 | 3 | {"queued":4,"running":3} |
| after-resume | 2025 | 3 | 3 | {"running":3,"completed":4} |
| final | 2040 | 0 | 3 | {"completed":7} |

## permission-allow-resumes-parent-projection - Host-projected permission releases slot and allow resumes original task

Status: **FAIL**; host wall 10 ms.

| Check | Result | Expected | Actual |
|---|---|---|---|
| permission_wait_releases_slot | PASS |  | {"state":"waiting_approval","kind":"permission","active":["task01"]} |
| model_text_cannot_unlock_permission | PASS | "bunny_task_request_mismatch" | "bunny_task_request_mismatch" |
| allow_recorded | PASS | "allow" | "allow" |
| host_receipt_claimed | PASS | "claimed" | "claimed" |
| allow_while_full_stays_queued | PASS |  | {"state":"queued","submissions":2,"inFlight":1} |
| permission_continuation_priority | FAIL | "task00" | "task02" |
| resumed_permission_bound_to_receipt | PASS |  | {"requestId":"perm_c6c4be42ddbecb82aac28414","action":"deliver_file","params":{"name":"report.md","content":"synthetic"},"digest":"1f964455d0120d66b0b05367ba5a415a72d0d2918e85fbf9dc4f0d33de6702c1","targetVersion":"bbbbbb |
| permission_resume_state_running | PASS | "running" | "running" |
| permission_allow_all_complete | PASS |  | {"states":{"completed":5},"task00":2,"overLimit":0,"doubleRuns":0} |

Runtime snapshots (virtual ms / actual in-flight):

| Phase | Virtual ms | In-flight | Max in-flight | States |
|---|---:|---:|---:|---|
| initial | 1000 | 1 | 1 | {"running":1,"queued":4} |
| after-permission-wait | 1050 | 1 | 1 | {"waiting_approval":1,"running":1,"queued":3} |
| after-allow-full | 1150 | 1 | 1 | {"queued":4,"running":1} |
| after-resume | 1175 | 1 | 1 | {"running":1,"completed":4} |
| final | 1180 | 0 | 1 | {"completed":5} |

## permission-deny-resumes-once - Denied permission resumes once with deny receipt and no action

Status: **FAIL**; host wall 7 ms.

| Check | Result | Expected | Actual |
|---|---|---|---|
| deny_recorded | PASS | "deny" | "deny" |
| host_record_denied | PASS | "denied" | "denied" |
| denied_continuation_priority | FAIL | "task00" | "task02" |
| denied_round_carries_allow_false | PASS |  | {"allow":false,"content":"拒绝该操作，请不要再执行它。"} |
| deny_resumes_once_and_completes | PASS |  | {"task00":2,"states":{"completed":4}} |
| denied_request_outcome | PASS | "denied" | "denied" |

## async-question-nonblocking - Async (blocking=false) question does not stop task or hold slot

Status: **FAIL**; host wall 5 ms.

| Check | Result | Expected | Actual |
|---|---|---|---|
| async_question_task_completes | FAIL | "completed" | "waiting_answer" |
| async_question_creates_no_waiting_request | FAIL | 0 | 1 |
| async_question_releases_slot | PASS |  | {"active":["task01"],"inFlight":1} |
| remaining_tasks_complete_async_case | PASS |  | {"task00":"waiting_answer","task01":"completed","task02":"completed","task03":"completed","task04":"completed"} |
| async_bounds | PASS |  | {"maxInFlight":1,"overLimit":0,"doubleRuns":0} |

Runtime snapshots (virtual ms / actual in-flight):

| Phase | Virtual ms | In-flight | Max in-flight | States |
|---|---:|---:|---:|---|
| after-async-ask | 1050 | 1 | 1 | {"waiting_answer":1,"running":1,"queued":3} |
| final | 1070 | 0 | 1 | {"waiting_answer":1,"completed":4} |

## sync-question-timeout - Ask timeout expires waiting task, frees flow, rejects late answer

Status: **PASS**; host wall 7 ms.

| Check | Result | Expected | Actual |
|---|---|---|---|
| timeout_task_stopped | PASS | "stopped" | "stopped" |
| timeout_request_expired | PASS | "expired" | "expired" |
| timeout_keeps_other_task_running | PASS |  | {"task01":"running","inFlight":1} |
| late_answer_rejected | PASS | "bunny_task_request_expired" | "bunny_task_request_expired" |
| timeout_no_deadlock_or_over_limit | PASS |  | {"states":{"stopped":1,"completed":3},"steps":3} |

Runtime snapshots (virtual ms / actual in-flight):

| Phase | Virtual ms | In-flight | Max in-flight | States |
|---|---:|---:|---:|---|
| after-timeout | 61051 | 1 | 1 | {"stopped":1,"running":1,"queued":2} |
| final | 61071 | 0 | 1 | {"stopped":1,"completed":3} |

## permission-timeout - Permission timeout fails waiting task and rejects late approval

Status: **PASS**; host wall 6 ms.

| Check | Result | Expected | Actual |
|---|---|---|---|
| permission_timeout_state_failed | PASS | "failed" | "failed" |
| permission_timeout_error | PASS | "permission_expired" | "permission_expired" |
| permission_timeout_request_expired | PASS | "expired" | "expired" |
| late_approval_rejected | PASS | "bunny_task_request_expired" | "bunny_task_request_expired" |
| permission_timeout_no_deadlock | PASS |  | {"states":{"failed":1,"completed":3},"steps":4} |

Runtime snapshots (virtual ms / actual in-flight):

| Phase | Virtual ms | In-flight | Max in-flight | States |
|---|---:|---:|---:|---|
| after-timeout | 61001 | 1 | 1 | {"failed":1,"running":1,"queued":2} |
| final | 61016 | 0 | 1 | {"failed":1,"completed":3} |

## simultaneous-approvals - Three waiting approvals resolved together, no over-limit or double-run

Status: **FAIL**; host wall 53 ms.

| Check | Result | Expected | Actual |
|---|---|---|---|
| initial_active_three | PASS | ["task00","task01","task02"] | ["task00","task01","task02"] |
| three_waiting_and_fresh_running | PASS |  | {"states":{"task00":"waiting_approval","task01":"waiting_approval","task02":"waiting_approval","task03":"running","task04":"running","task05":"running"}} |
| all_three_approved | PASS |  | [{"requestId":"perm_c6c4be42ddbecb82aac28414","sessionId":"task00","status":"answered","decision":"allow"},{"requestId":"perm_6101241ec5f75d630403cb5c","sessionId":"task01","status":"answered","decision":"allow"},{"reque |
| approved_queued_without_over_limit | PASS |  | {"states":{"task00":"queued","task01":"queued","task02":"queued"},"submissions":6,"inFlight":3} |
| first_slot_goes_to_resumed_task | FAIL | ["task00","task01","task02"] | "task06" |
| simultaneous_approvals_complete_no_deadlock | PASS |  | {"states":{"completed":23},"submissions":26,"expectedSubmissions":26,"counts":{"task00":2,"task01":2,"task02":2}} |
| all_resumed_once_no_over_limit_or_double_run | PASS |  | {"resumedSeen":["task00","task01","task02"],"maxInFlight":3,"overLimit":0,"doubleRuns":0} |
| all_three_continuations_precede_fresh_queue | FAIL | ["task00","task01","task02"] | ["task06","task00","task01","task02"] |

Runtime snapshots (virtual ms / actual in-flight):

| Phase | Virtual ms | In-flight | Max in-flight | States |
|---|---:|---:|---:|---|
| initial | 1000 | 3 | 3 | {"running":3,"queued":20} |
| before-simultaneous-approvals | 1060 | 3 | 3 | {"waiting_approval":3,"running":3,"queued":17} |
| after-simultaneous-approvals | 1090 | 3 | 3 | {"queued":20,"running":3} |
| final | 1210 | 0 | 3 | {"completed":23} |

Metrics: {"metrics":{"maxInFlight":3,"submissions":26,"observedPriority":["task06","task00","task01","task02"],"steps":23}}

## cancel-waiting-question - Cancelling waiting task cancels request, does not block queue

Status: **PASS**; host wall 7 ms.

| Check | Result | Expected | Actual |
|---|---|---|---|
| cancel_waiting_state_cancelled | PASS |  | {"cancel":"cancelled","state":"cancelled","submissions":2} |
| cancel_waiting_request_state | PASS | "cancelled" | "cancelled" |
| cancelled_waiting_rejects_late_answer | PASS |  | "bunny_task_request_closed" |
| cancel_waiting_queue_continues | PASS |  | {"states":{"cancelled":1,"completed":3},"steps":4} |

Runtime snapshots (virtual ms / actual in-flight):

| Phase | Virtual ms | In-flight | Max in-flight | States |
|---|---:|---:|---:|---|
| after-cancel | 1050 | 1 | 1 | {"cancelled":1,"running":1,"queued":2} |
| final | 1065 | 0 | 1 | {"cancelled":1,"completed":3} |

## cancel-approval-race - Concurrent approval and cancellation keep cancelled task from running

Status: **PASS**; host wall 6 ms.

| Check | Result | Expected | Actual |
|---|---|---|---|
| race_settles_with_cancelled_task | PASS |  | {"state":"cancelled","task00Submissions":1} |
| race_request_final_state_consistent | PASS |  | "answered" |
| race_no_late_resume | PASS |  | {"submissions":[["task00",true],["task01",false]]} |
| cancel_race_no_deadlock | PASS |  | {"states":{"cancelled":1,"completed":3},"steps":4} |

Runtime snapshots (virtual ms / actual in-flight):

| Phase | Virtual ms | In-flight | Max in-flight | States |
|---|---:|---:|---:|---|
| after-race | 1050 | 1 | 1 | {"cancelled":1,"running":1,"queued":2} |
| final | 1065 | 0 | 1 | {"cancelled":1,"completed":3} |

Metrics: {"race_promises":["fulfilled","fulfilled"]}

## manual-stop - Manual stop aborts running task and stops waiting task without wedging queue

Status: **PASS**; host wall 7 ms.

| Check | Result | Expected | Actual |
|---|---|---|---|
| manual_stop_running_releases_slot | PASS |  | {"state":"stopped","active":["task01"]} |
| manual_stop_abort_reason | PASS | "user_stop" | "user_stop" |
| manual_stop_waiting_state | PASS |  | {"state":"stopped","request":"cancelled"} |
| manual_stop_waiting_rejects_late_answer | PASS |  | "bunny_task_request_closed" |
| manual_stop_no_deadlock | PASS |  | {"states":{"stopped":2,"completed":2},"steps":3} |

Runtime snapshots (virtual ms / actual in-flight):

| Phase | Virtual ms | In-flight | Max in-flight | States |
|---|---:|---:|---:|---|
| after-running-stop | 1000 | 1 | 1 | {"stopped":1,"running":1,"queued":2} |
| after-waiting-stop | 1050 | 1 | 1 | {"stopped":2,"running":1,"queued":1} |
| final | 1060 | 0 | 1 | {"stopped":2,"completed":2} |

## restart-waiting-and-orphan - Restart keeps waiting task, fails orphan without replay, releases queue

Status: **FAIL**; host wall 16 ms.

| Check | Result | Expected | Actual |
|---|---|---|---|
| recover_reports_orphan_failure | PASS |  | {"summary":{"completed":0,"failed":1,"stopped":0,"waiting":1,"cleanedQueue":0},"dispatchCalls":1} |
| orphan_failed_not_replayed | PASS |  | {"state":"failed","submissions":0} |
| orphan_error | PASS | "bunny_task_interrupted" | "bunny_task_interrupted" |
| waiting_survives_restart_without_slot | PASS |  | {"task00":"waiting_answer","task02":"running","task03":"queued","started":["task02"]} |
| queued_task_starts_during_waiting_after_restart | PASS |  | {"first":"task02","inFlight":1} |
| answer_after_restart_recorded | PASS | "answered" | "answered" |
| restart_resumed_task_priority | FAIL | "task00" | "task03" |
| restart_resumed_content | PASS | "甲" | "甲" |
| restart_no_replay_double_run_or_deadlock | PASS |  | {"steps":2,"submissions":4,"states":{"completed":4,"failed":1},"counts":{"task00":1,"task01":0}} |

Runtime snapshots (virtual ms / actual in-flight):

| Phase | Virtual ms | In-flight | Max in-flight | States |
|---|---:|---:|---:|---|
| after-recover | 1050 | 1 | 1 | {"waiting_answer":1,"failed":1,"running":1,"queued":2} |
| final | 2075 | 0 | 1 | {"completed":4,"failed":1} |

## restart-answered-question-resumes - Answer queued before restart resumes once after restart

Status: **FAIL**; host wall 10 ms.

| Check | Result | Expected | Actual |
|---|---|---|---|
| pre_restart_state_queued | PASS | "queued" | "queued" |
| recovered_answer_priority | FAIL | "task00" | "task02" |
| recovered_answer_content | PASS | "重启前回答" | "重启前回答" |
| recovered_answer_resumes_once | PASS |  | {"steps":2,"submissions":3,"counts":{"task00":1,"task01":0},"states":{"completed":3,"failed":1}} |

Runtime snapshots (virtual ms / actual in-flight):

| Phase | Virtual ms | In-flight | Max in-flight | States |
|---|---:|---:|---:|---|
| after-recover | 1150 | 1 | 1 | {"queued":2,"failed":1,"running":1} |
| final | 1165 | 0 | 1 | {"completed":3,"failed":1} |

## restart-uncertain-approval-fails-closed - Approved permission marked needs_review on restart never executes

Status: **PASS**; host wall 8 ms.

| Check | Result | Expected | Actual |
|---|---|---|---|
| pre_restart_permission_queued | PASS | "queued" | "queued" |
| host_marked_claimed_needs_review | PASS | 1 | 1 |
| uncertain_approval_not_executed | PASS | 0 | 0 |
| uncertain_approval_state_failed | PASS | "failed" | "failed" |
| uncertain_approval_error | PASS | "bunny_task_interrupted" | "bunny_task_interrupted" |
| uncertain_request_outcome | PASS | "needs_review" | "needs_review" |
| orphan_also_failed | PASS | "failed" | "failed" |
| uncertain_no_submissions_or_overlimit | PASS |  | {"submissions":0,"states":{"task00":"failed","task01":"failed"}} |

Runtime snapshots (virtual ms / actual in-flight):

| Phase | Virtual ms | In-flight | Max in-flight | States |
|---|---:|---:|---:|---|
| after-recover | 1100 | 0 | 0 | {"failed":2} |

## simultaneous-answers - Two waiting questions answered together resume once each without overlap

Status: **PASS**; host wall 8 ms.

| Check | Result | Expected | Actual |
|---|---|---|---|
| two_waiting_answer_no_active | PASS |  | {"counts":{"waiting_answer":2},"inFlight":0} |
| both_answers_resolved | PASS |  | [{"requestId":"ask_43217fac453e495ea1ce3a6e2c8efcd8","sessionId":"task00","status":"answered"},{"requestId":"ask_8cfb5d4a4eb743d3b5ef10f844ba334f","sessionId":"task01","status":"answered"}] |
| only_one_resumed_in_single_slot | PASS |  | {"submissions":3,"active":["task00"]} |
| both_resumed_once_no_deadlock | PASS |  | {"steps":3,"counts":{"task00":2,"task01":2},"states":{"completed":2}} |

Runtime snapshots (virtual ms / actual in-flight):

| Phase | Virtual ms | In-flight | Max in-flight | States |
|---|---:|---:|---:|---|
| two-waiting | 1040 | 0 | 1 | {"waiting_answer":2} |
| after-answers | 1070 | 1 | 1 | {"running":1,"queued":1} |
| final | 1080 | 0 | 1 | {"completed":2} |

## child-permission-escalation - Child permission escalation fails closed; parent-projected card blocks and resumes

Status: **PASS**; host wall 21 ms.

| Check | Result | Expected | Actual |
|---|---|---|---|
| android_subagent_has_no_independent_approval_channel | PASS |  | {"childApprovalHooks":false,"toolsEmpty":true} |
| model_text_append_does_not_unlock_permission | PASS |  | {"state":"waiting_approval","request":"pending"} |
| model_text_cancelled_without_unlock | PASS | "waiting_approval" | "waiting_approval" |
| child_sourced_allow_recorded | PASS | "allow" | "allow" |
| child_sourced_permission_fails_closed | PASS |  | {"submissions":1,"state":"failed","error":"bunny_task_interrupted"} |
| child_escalation_no_overlimit_double_deadlock | PASS |  | {"steps":4,"states":{"failed":1,"completed":3}} |
| parent_projection_resumes_with_allow_receipt | PASS |  | {"textRejected":true,"permission":{"requestId":"perm_7c4136d46d1b11917d2c3cd7","action":"deliver_file","params":{"name":"report.md","content":"synthetic"},"digest":"1f964455d0120d66b0b05367ba5a415a72d0d2918e85fbf9dc4f0d3 |
| parent_projection_completes_once | PASS |  | {"submissions":2} |

Metrics: {"child_route_static":{"child_approval_hooks":false,"subagents_tools_empty":true,"actions_ask_user_is_common_tool":true},"child_sourced":{"timeline":[{"label":"after-model-text","process":"p1","virtualMs":1020,"hostMs":4,"inFlight":1,"maxInFlight":1,"activeSessions":["task01"],"overLimitEvents":0,"doubleRunEvents":0,"states":{"task00":"waiting_approval","task01":"running","task02":"queued","task03":"queued"},"counts":{"waiting_approval":1,"running":1,"queued":2}},{"label":"final","process":"p1","virtualMs":1070,"hostMs":8,"inFlight":0,"maxInFlight":1,"activeSessions":[],"overLimitEvents":0,"doubleRunEvents":0,"states":{"task00":"failed","task01":"completed","task02":"completed","task03":"completed"},"counts":{"failed":1,"completed":3}}]},"parent_projection":{"timeline":{"label":"parent-final","process":"p1","virtualMs":1040,"hostMs":4,"inFlight":0,"maxInFlight":1,"activeSessions":[],"overLimitEvents":0,"doubleRunEvents":0,"states":{"task-a":"completed"},"counts":{"completed":1}}}}

## workbench-slots-wiring - Preview wiring uses workbench slots; shrink drains, unlimited admits rest

Status: **PASS**; host wall 7 ms.

| Check | Result | Expected | Actual |
|---|---|---|---|
| default_slots_used | PASS | 2 | 2 |
| three_slots_wired | PASS |  | {"submissions":3,"states":{"task00":"running","task01":"running","task02":"running","task03":"queued","task04":"queued"}} |
| shrink_does_not_kill_existing_or_start_new | PASS |  | {"submissions":3,"inFlight":2,"aborts":0,"task03":"queued"} |
| shrink_then_refill_respects_two | PASS |  | {"inFlight":2,"overLimit":0} |
| unlimited_admits_remaining | PASS |  | {"inFlight":3,"submissions":5} |
| workbench_suite_no_double_or_deadlock | PASS |  | {"steps":4,"maxInFlight":3,"doubleRuns":0} |

Runtime snapshots (virtual ms / actual in-flight):

| Phase | Virtual ms | In-flight | Max in-flight | States |
|---|---:|---:|---:|---|
| three-slots | 1000 | 3 | 3 | {"running":3,"queued":2} |
| after-shrink-one-finish | 1010 | 2 | 3 | {"completed":1,"running":2,"queued":2} |
| after-shrink-two-finish | 1020 | 2 | 3 | {"completed":2,"running":2,"queued":1} |
| unlimited | 1020 | 3 | 3 | {"completed":2,"running":3} |
| final | 1035 | 0 | 3 | {"completed":5} |

Metrics: {"metrics":{"maxInFlight":3,"submissions":5,"aborts":0,"overLimit":0}}

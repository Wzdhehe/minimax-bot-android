# V15 main-chat steering QA summary

- Label: V14-baseline
- Root: /workspace/v15/steer
- Head: f411d72ff246aa0153a8c7fa5c9ff3a6771451bf
- Branch: qa/v15-steer
- Node: v24.22.3
- Platform: linux x64
- Generated: 2026-12-29T12:54:29.565Z
- Official: /workspace/v14/official-src @ 83d6ef829e74471eef2ab0adfac9fad361c71967 (expected 83d6ef829e74471eef2ab0adfac9fad361c71967, match=true)

## Target steering matrix

| Scenario | Status | Failed checks |
|---|---|---|
| steer/before-first-token/single | FAIL | steering_admitted_without_busy, steering_rows_exactly_once, steering_in_expected_model_request, model_request_count, aborted_model_requests |
| steer/before-first-token/triple | FAIL | steering_admitted_without_busy, steering_rows_exactly_once, steering_in_expected_model_request, model_request_count, aborted_model_requests |
| steer/mid-generation/single | FAIL | steering_admitted_without_busy, steering_rows_exactly_once, steering_in_expected_model_request, model_request_count, aborted_model_requests |
| steer/mid-generation/triple | FAIL | steering_admitted_without_busy, steering_rows_exactly_once, steering_in_expected_model_request, model_request_count, aborted_model_requests |
| steer/tool-started/single | FAIL | steering_admitted_without_busy, steering_rows_exactly_once, steering_in_expected_model_request |
| steer/tool-started/triple | FAIL | steering_admitted_without_busy, steering_rows_exactly_once, steering_in_expected_model_request |
| steer/written-unacked/single | FAIL | steering_admitted_without_busy, steering_rows_exactly_once, steering_in_expected_model_request |
| steer/written-unacked/triple | FAIL | steering_admitted_without_busy, steering_rows_exactly_once, steering_in_expected_model_request |
| steer/end-boundary/single | FAIL | steering_admitted_without_busy, steering_rows_exactly_once, steering_in_expected_model_request, model_request_count, assistant_bubble_texts, completed_turn_count |
| steer/end-boundary/triple | FAIL | steering_admitted_without_busy, steering_rows_exactly_once, steering_in_expected_model_request, model_request_count, assistant_bubble_texts, completed_turn_count |
| steer/stop/single | FAIL | steering_admitted_without_busy |
| steer/stop/triple | FAIL | steering_admitted_without_busy |
| steer/reconnect/single | FAIL | steering_admitted_without_busy, steering_rows_exactly_once, steering_in_expected_model_request, model_request_count, aborted_model_requests |
| steer/reconnect/triple | FAIL | steering_admitted_without_busy, steering_rows_exactly_once, steering_in_expected_model_request, model_request_count, aborted_model_requests |

## Guard invariants

| Guard | Status | Failed checks |
|---|---|---|
| guard/report-negative-control | PASS |  |
| guard/report-context-not-instruction | PASS |  |
| guard/dedupe-repeated-send-to-user | PASS |  |
| guard/dedupe-duplicate-request | PASS |  |
| guard/stop-then-send | PASS |  |
| guard/cross-session-isolation | PASS |  |
| guard/disabled-rejects-new-send | PASS |  |

## Static anchors

- Local: 23/23
- Official: 15/15
- Official SHA matches: true

# V16 复验场景与指标（JS 离线镜像）

本文件对应 `docs/research/v16-dsh-retest/raw/v16-retest-results.json`：固定 seed `20261230`、预热 1 次、每场景重复 5 次（n=5）、Node v22.19.0；全部场景 `deterministic.result/metrics/workload = true`。

> 边界：这是 JS 离线镜像 + 真实 `bunny-store-session.mjs` 历史投影，**不是 Flutter/Dart 或 Android 设备实测**。请求与字节数为合成夹具的动作期差分中位数，不能换算为手机功耗、帧率或生产绝对流量。

口径：动作期 = 场景动作开始到断言结束，不含 setup。表格请求列为 state / progress / history / inbox 次数；字节列为动作期响应字节；工作量列为客户端已加载行 / SQLite 当前会话总量 / 渲染可见行（合成视口恒为 12）。中位耗时单位 ms，方括号为范围。

## 24 个场景（n=5）

| 场景 | n | 动作中位 ms [范围] | state / progress / history / inbox | 动作响应字节 | 已加载 / DB / 渲染可见 | 说明 |
|---|---:|---:|---:|---:|---:|---|
| `no_change` | 5 | 0.664 [0.592–0.829] | 1 / 0 / 0 / 1 | 19063 | 90 / 1200 / 12 | 已加载 90 条（30+30+30）后无变化刷新一次：state + task/inbox。 |
| `progress_activity_only` | 5 | 0.149 [0.133–0.197] | 0 / 3 / 0 / 0 | 437 | 60 / 300 / 12 | 轮询进度但 active.progress 不增加（仅思考草稿/read 变化）：只请求 progress，不触发 state。 |
| `progress_only` | 5 | 2.628 [2.587–4.009] | 5 / 5 / 0 / 0 | 95805 | 90 / 1200 / 12 | 纯进度递增 5 次（历史无变化）：progress 递增只触发 state（refreshInbox:false + progressOnly），不再附带 task/inbox；仅 progress 变化时复用主聊列表与索引。 |
| `new_message` | 5 | 0.693 [0.652–0.737] | 1 / 1 / 0 / 1 | 19006 | 91 / 1201 / 12 | 活跃回合末追加 1 条 assistant 消息，用户滚离底部：progress 发现 active=null → state+inbox，合并保留旧页，未读+1。 |
| `old_modified_deleted` | 5 | 0.868 [0.819–1.089] | 1 / 0 / 0 / 0 | 18918 | 90 / 1198 / 12 | 已加载 90 条中修改/删除旧页消息，并删除最新窗口内消息：缺行被视为过滤/更正而非删除，客户端保留全部已知行（含两条已删幽灵行），旧页修改保持陈旧。 |
| `disconnect_30` | 5 | 1.323 [1.218–1.724] | 1 / 0 / 1 / 1 | 25531 | 65 / 1235 / 12 | 断线期间新增 35 条（跨 30 条窗口）：重连 state 不重叠，桥接 1 页 history 找回旧页，无数据丢失。 |
| `disconnect_600` | 5 | 11.989 [10.713–25.259] | 1 / 0 / 20 / 1 | 148567 | 600 / 1820 / 12 | 断线期间新增 620 条（跨 600 行桥接上限）：20 次 history 请求（第 20 页被上限丢弃），旧 30 条从视图移除但未删除。 |
| `cap_recovery_proof` | 5 | 1.478 [1.411–2.510] | 0 / 0 / 2 / 0 | 13695 | 660 / 1820 / 12 | 600 上限场景之后主动加载更早 2 页：被移出视图的旧 30 条全部可再次加载，证明不是删除。 |
| `out_of_order_pages` | 5 | 0.491 [0.352–0.603] | 0 / 0 / 1 / 0 | 9517 | 59 / 120 / 12 | 旧页返回倒序、边界不连续且漏 1 条（无重复 ID、回显和游标合法）：_readPage 只校验格式/回显/唯一 ID，不排序也不补洞，保留输入顺序并丢失漏行。 |
| `delayed_response` | 5 | 1.704 [1.652–2.777] | 3 / 0 / 1 / 0 | 62542 | 31 / 301 / 12 | 延迟 state 与延迟 history：两个请求都完成网络读取与 JSON 解析，但旧响应被 generation 丢弃；最终只保留新状态。 |
| `account_switch_same_id` | 5 | 0.622 [0.601–0.712] | 1 / 0 / 0 / 1 | 18707 | 30 / 120 / 12 | 切号时两个账号消息 ID 相同（m0030..m0119）：新归属先清空旧消息/游标/草稿/选择/引用/未读/任务请求，再由 state 载入 B 的最新 30 条，不混入 A 前缀。 |
| `account_switch_distinct` | 5 | 0.607 [0.578–2.043] | 1 / 0 / 0 / 1 | 18707 | 30 / 120 / 12 | 切号且两账号 ID 不同：新归属清空旧消息与游标，state 直接载入 B 最新 30 条，不再桥接 3 页混合旧前缀。 |
| `draft` | 5 | 1.427 [1.406–1.590] | 2 / 1 / 1 / 1 | 44425 | 90 / 300 / 12 | 草稿存在时，进度递增触发 state、加载旧页、报告变化触发 state 都不清除或覆盖输入框草稿。 |
| `guidance_receipt` | 5 | 1.679 [1.575–2.323] | 3 / 0 / 0 / 0 | 56832 | 30 / 300 / 12 | 引导回执失败后保留草稿并以同一 requestId 重试成功，接收回执后仅在草稿未变时清空；撤回返回 withdrawn，全程 _load(refreshInbox:false)。 |
| `guidance_draft_edit` | 5 | 0.585 [0.563–0.667] | 1 / 0 / 0 / 0 | 18983 | 30 / 300 / 12 | 引导回执返回期间用户改写了草稿：回执仍被校验并触发 state 刷新，但不覆盖/清空新草稿。 |
| `unread_locate` | 5 | 13.604 [12.277–16.152] | 1 / 0 / 38 / 0 | 273310 | 1172 / 1202 / 12 | 滚离底部时新增 2 条 assistant → 未读 2；随后定位加载窗口外的 m0050，逐页回取直到命中并合并。 |
| `wrong_page_echo_retry` | 5 | 0.629 [0.602–0.765] | 0 / 0 / 2 / 0 | 16599 | 60 / 120 / 12 | 旧页首次返回错误 before 回显：_readPage 用同一游标重试一次，首次坏页不提交，第二次合法页正常合并。 |
| `wrong_page_persistent` | 5 | 0.168 [0.156–0.247] | 0 / 0 / 2 / 0 | 406 | 30 / 120 / 12 | 旧页持续返回错误回显：同游标两次尝试均拒绝，loadOlder 失败且不提交坏页、不推进游标。 |
| `epoch_rotate_keeps_draft` | 5 | 0.754 [0.731–0.827] | 1 / 0 / 1 / 1 | 19302 | 30 / 120 / 12 | 共享设备同一身份仅代次轮换：清理消息/游标/未读/任务请求但保留草稿；旧代次迟到的 history 页被拒绝，不提交。 |
| `shared_device_owner_isolation` | 5 | 0.625 [0.615–0.965] | 1 / 0 / 0 / 1 | 18970 | 30 / 121 / 12 | 共享设备同一主聊历史与同一批消息 ID（mainSessionId、正文均不变），仅 owner/historyScope 与代次换成 B：清空 A 的临时草稿、选择、引用、未读、任务请求与旧消息前缀，重新载入 B 的最新 30 条。 |
| `late_inbox_cannot_roll_owner` | 5 | 0.602 [0.571–0.611] | 1 / 0 / 0 / 1 | 18788 | 30 / 120 / 12 | 旧账号 inbox 响应被闸门延迟到新账号 state 已生效后才返回：迟到 inbox 被 ownerEpoch 丢弃，不能回滚归属、消息或新草稿。 |
| `late_state_after_new_inbox_owner` | 5 | 1.110 [1.052–2.285] | 2 / 0 / 0 / 1 | 37256 | 30 / 120 / 12 | 旧账号 state 快照被闸门延迟；期间 inbox 发现新账号并触发新 state 生效；旧 state 迟到后被 generation 丢弃，不覆盖新消息和草稿。 |
| `late_steer_receipt_after_owner_switch` | 5 | 0.647 [0.603–0.657] | 1 / 0 / 0 / 1 | 19139 | 30 / 300 / 12 | 旧账号引导回执被延迟到切号后返回：目标已失效，回执被标记 stale，不清空新账号草稿，也不触发旧回执重载。 |
| `progress_growth_incremental` | 5 | 4.382 [3.445–4.580] | 5 / 5 / 0 / 0 | 95013 | 95 / 1205 / 12 | 进度递增且历史每次追加 1 条：每次 progress 仍取 state、不附带 inbox；合并只追加新行并复用索引，主聊随新增行更新 5 次。 |

## 关键场景断言摘要（动作期中位数）

| 场景 | 关键结果 |
|---|---|
| `progress_activity_only` | `{"progressPolls":3,"stateReloads":0,"inboxRequests":0,"loadedBefore":60,"loadedAfter":60,"progressCountUnchanged":true}` |
| `progress_only` | `{"progressBumps":5,"progressPolls":5,"stateReloads":5,"inboxReads":0,"loadedBefore":90,"loadedAfter":90,"indexBuildsDuringAction":0,"indexRowsDuringAction":0,"indexAppendsDuringAction":0,"mergeRowsDuringAction":0,"quietSkips":5,"buildsDuringAction":0,"listIdentityReused":true}` |
| `old_modified_deleted` | `{"staleModifiedRows":1,"ghostDeletedRowsOld":1,"ghostDeletedRowsLatest":1,"latestDeletionRemoved":0,"prefixRowsPreserved":60,"falseDeletionsFromPaginationGap":0,"olderDeletedStillInClient":true,"loadedBefore":90,"loadedAfter":90,"stateReloads":1,"dbTotal":1198}` |
| `disconnect_600` | `{"newRows":620,"bridgePages":20,"bridgeRowsFetched":600,"bridgeRowsDiscarded":30,"loadedBefore":30,"loadedAfter":600,"evictedLoadedNotDeleted":30,"capHit":true,"nextCursorKeptForRecovery":true,"dbTotal":1820,"falseDeletions":0}` |
| `cap_recovery_proof` | `{"recoveryPages":2,"loadedBefore":600,"loadedAfter":660,"oldRowsRecovered":30,"deletedRows":0,"nextCursorAfter":"seq:1161"}` |
| `out_of_order_pages` | `{"pageRowsReturned":29,"uniqueRowsAccepted":29,"duplicatesDropped":0,"omittedRowNeverLoaded":1,"loadedBefore":30,"loadedAfter":59,"nonMonotonicOrder":true,"orderRepaired":false,"cursorAdvancedPastOmittedRow":true,"historyRequests":1,"readRetries":0}` |
| `delayed_response` | `{"staleStateDiscarded":1,"staleHistoryDiscarded":1,"stateResponsesParsed":3,"historyResponsesParsed":1,"parsesTotal":4,"finalNewest":"m0300","loadedAfter":31}` |
| `account_switch_same_id` | `{"sessionResets":1,"oldMessagesClearedBeforeLoad":true,"mixedAccountPrefixRows":0,"newAccountRows":30,"loadedAfter":30,"crossAccountContamination":false,"nextCursorPreservedFromOldAccount":false,"stateReloads":1,"inboxRequests":1,"historyRequests":0,"draftCleared":true,"dbTotalCurrent":120}` |
| `account_switch_distinct` | `{"sessionResets":1,"oldMessagesClearedBeforeLoad":true,"bridgeHistoryPages":0,"oldRowsEvictedByReplacement":90,"loadedAfter":30,"allRowsFromNewAccount":true,"nextCursorReplaced":true,"draftCleared":true,"dbTotalCurrent":120}` |
| `unread_locate` | `{"unreadCount":2,"unreadBoundary":"m1200","unreadReconcileRowsScanned":3,"locateTarget":"m0050","locateFound":true,"locatePages":38,"locateHistoryRequests":38,"loadedBeforeLocate":32,"loadedAfterLocate":1172,"dbTotal":1202,"locateMountedTarget":true}` |
| `wrong_page_echo_retry` | `{"attempts":2,"retries":1,"badPageAccepted":false,"loadedBefore":30,"loadedAfter":60,"cursorAdvanced":true,"monotonic":true}` |
| `wrong_page_persistent` | `{"failed":true,"error":"FormatException","attempts":2,"retries":1,"loadedBefore":30,"loadedAfter":30,"cursorUnchanged":true,"badPageCommitted":false}` |
| `epoch_rotate_keeps_draft` | `{"scopeRotated":true,"draftPreserved":true,"attachmentPreserved":true,"draftOwnerClears":0,"stateReloads":1,"inboxReads":1,"historyBefore":0,"oldEpochPageRejected":true,"oldEpochPageRequests":1,"cursorUnchanged":true,"loadedAfter":30}` |
| `shared_device_owner_isolation` | `{"mainSessionPreserved":true,"sharedTimelineBodyPreserved":true,"loadedBefore":91,"loadedAfter":30,"oldPrefixDropped":true,"draftCleared":true,"attachmentCleared":true,"selectionCleared":true,"quotesCleared":true,"unreadCleared":true,"taskRequestsCleared":true,"cursorReplaced":true,"ownerResets":1,"draftOwnerClears":1,"stateReloads":1,"inboxReads":1,"historyRequests":0}` |
| `late_inbox_cannot_roll_owner` | `{"lateInboxDiscarded":true,"ownerRolledBack":false,"draftAfter":"B draft","loadedAfter":30,"allRowsFromOwnerB":true,"scopeRetained":true,"lateRequestsApplied":0,"stateReloads":1,"inboxRequests":1,"ownerResets":1}` |
| `late_state_after_new_inbox_owner` | `{"staleStateDiscarded":true,"ownerRolledBack":false,"draftAfter":"B draft","loadedAfter":30,"allRowsFromOwnerB":true,"stateResponsesParsed":2,"inboxRequests":1,"loadDiscarded":1,"ownerResets":1}` |
| `late_steer_receipt_after_owner_switch` | `{"staleReceiptRejected":true,"draftAfter":"B draft","draftClearedByLateReceipt":false,"steerTargetDisabled":true,"stateReloads":1,"inboxRequests":1,"sendCalls":1,"draftOwnerClears":1}` |
| `progress_growth_incremental` | `{"progressBumps":5,"progressPolls":5,"stateReloads":5,"inboxReads":0,"loadedBefore":90,"loadedAfter":95,"indexBuildsDuringAction":0,"indexAppendsDuringAction":5,"indexRowsDuringAction":5,"buildsDuringAction":5,"quietSkips":0,"listIdentityReused":true,"responseBytesAction":95013}` |

## V15 / V16 共同 16 场景对照（同 seed、同 Node v22.19.0、n=5）

V15 数据来自只读旧结果 `qa/v16-dsh @ 8bb6e3e6` 的 `docs/research/v16-dsh/raw/v16-results.json`；V16 数据来自本次 `raw/v16-retest-results.json`。列值格式为 state / progress / history / inbox 次数；字节为动作期响应字节中位数；加载为已加载行数。

| 场景 | V15 请求 | V16 请求 | V15 bytes | V16 bytes | V15 loaded | V16 loaded |
|---|---:|---:|---:|---:|---:|---:|
| `no_change` | 1 / 0 / 0 / 1 | 1 / 0 / 0 / 1 | 18931 | 19063 | 90 | 90 |
| `progress_activity_only` | 0 / 3 / 0 / 0 | 0 / 3 / 0 / 0 | 362 | 437 | 60 | 60 |
| `progress_only` | 5 / 5 / 0 / 5 | 5 / 5 / 0 / 0 | 95675 | 95805 | 90 | 90 |
| `new_message` | 1 / 1 / 0 / 1 | 1 / 1 / 0 / 1 | 18874 | 19006 | 91 | 91 |
| `old_modified_deleted` | 1 / 0 / 0 / 0 | 1 / 0 / 0 / 0 | 18840 | 18918 | 89 | 90 |
| `disconnect_30` | 1 / 0 / 1 / 1 | 1 / 0 / 1 / 1 | 25301 | 25531 | 65 | 65 |
| `disconnect_600` | 1 / 0 / 20 / 1 | 1 / 0 / 20 / 1 | 146475 | 148567 | 600 | 600 |
| `cap_recovery_proof` | 0 / 0 / 2 / 0 | 0 / 0 / 2 / 0 | 13499 | 13695 | 660 | 660 |
| `out_of_order_pages` | 0 / 0 / 1 / 0 | 0 / 0 / 1 / 0 | 6586 | 9517 | 59 | 59 |
| `delayed_response` | 3 / 0 / 1 / 0 | 3 / 0 / 1 / 0 | 62211 | 62542 | 31 | 31 |
| `account_switch_same_id` | 1 / 0 / 0 / 2 | 1 / 0 / 0 / 1 | 18678 | 18707 | 90 | 30 |
| `account_switch_distinct` | 1 / 0 / 3 / 2 | 1 / 0 / 0 / 1 | 38573 | 18707 | 120 | 30 |
| `draft` | 2 / 1 / 1 / 2 | 2 / 1 / 1 / 1 | 44145 | 44425 | 90 | 90 |
| `guidance_receipt` | 3 / 0 / 0 / 0 | 3 / 0 / 0 / 0 | 56523 | 56832 | 30 | 30 |
| `guidance_draft_edit` | 1 / 0 / 0 / 0 | 1 / 0 / 0 / 0 | 18880 | 18983 | 30 | 30 |
| `unread_locate` | 1 / 0 / 38 / 0 | 1 / 0 / 38 / 0 | 269542 | 273310 | 1172 | 1172 |

说明：V16 `progress_only`、`progress_growth_incremental` 的 inbox 次数为 0（V15 `progress_only` 为 5）；`account_switch_same_id` 的 V16 loaded 为 30（V15 为 90）；`account_switch_distinct` 的 V16 history 为 0（V15 为 3）且 inbox 为 1（V15 为 2）；`old_modified_deleted` 的 V16 loaded 保留 90 条（V15 为 89，少 1 条窗口内删除行），但两者旧页删除幽灵行与陈旧修改限制仍在。

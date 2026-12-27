# 08 · 恢复语义与崩溃一致性

- 依据：Stage 4 的 30 个故障场景（`07-FAULT-INJECTION.md`）、Stage 1 生命周期测试、Stage 5 回归测试与静态源码锚点。
- 证据等级：Node 侧 `EXECUTED_MOBILE`；Android Service/WorkManager 与 Ubuntu Java 引擎仅 `STATIC_CONFIRMED`/`BLOCKED`。

## 1. 恢复原则

产品在关键副作用前先写入**一次性持久闸门**，崩溃后只做“标记不确认/需复核”，从不自动重放已经发生过外部或付费动作的步骤：

| 闸门 | 存储形态 | 认领方式 | 崩溃后行为 | 验证 |
|---|---|---|---|---|
| 权限审批 | `preview_permission_requests` 行 | `claim()` 条件 UPDATE `status='pending' AND expires_at > now` | 已 `claimed` 未完成的 → `recoverInterrupted` 置 `completed/needs_review`；再次 `claim` 抛 `permission_closed`；不重放执行 | S1-08、S4-06/07/30 |
| 报告唤醒 | `bunny_report_replies(main_id, report_key)` 主键 | `INSERT OR IGNORE` 先占位再调用摘要 | 多实例并发只一个成功；失败重试不重复摘要；摘要失败保留原报告卡片 | S1-04、S4-21 |
| 定时任务派发 | `bunny_mobile_schedules.data.status='dispatching'` | 状态 CAS + `lastSlotMs` 去重 | 重启把 `dispatching` → `unknown`、禁用并通知；不重放；删除拒绝（`schedule_uncertain`）；需 `acknowledge` 复核 | S1-03、S4-20 |
| 上下文压缩 | 摘要 + 笔记在同一事务 | 版本/代际 CAS | 写入中途被杀 → 原子回滚，摘要与笔记数量一致 | S4-18（真实 SIGKILL×12） |
| 任务调度 | `bunny_task_inputs`/`rounds` 状态机 | `append` 的 `requestId` 去重、`interrupt` 版本 CAS、`closeForSuccessor` 版本检查 | 重启后未完成轮次标记失败/停止，队列取消，不重放；恢复只生效一次 | S4-19/30，S5-05 |
| 子 Agent 预算 | 会话预算行 | 同步预留 | 重启中断旧槽位并清理，递归被上限截断 | S4-29 |
| 插件发布 | 候选/活动记录 | 发布中拒绝切换（`PLUGIN_BUSY` 等） | 禁用后拒绝新调用 | S4-27 |
| 文件交付 | 交付物存储 | `publishNew` 整批原子（`target_exists` 整批回滚） | 任务取消不破坏已生成文件；失败批次无半成品 | S4-24，S5-12 |

## 2. 模型与流式恢复

- **首事件前断流**：最多 3 次尝试（退避 400/800 ms）；三次失败保留最后分类码。
- **半途断流**：用 `discardAttempt` 丢弃本次未提交片段后新尝试重放；同一尝试内按 `sequence_number` 去重，同序号不同内容报 `conflicting_stream_event`（不静默覆盖）；非可恢复断流（如限流、已提交后的硬错误）不丢弃不重试。
- **限流**：遵守 `retryAfterMs`/`retry-after`；超过 30 s 不自动重试；错误事件帧（首事件为 `error`）仅在开启重试且瞬时错误时重试。
- **额度不足**：`provider_quota` 不重试、不丢弃消费者帧、保留错误码。
- **空闲超时**：`streamSafely` 的空闲 timer 触发 abort → `bunny_model_timeout`；Stage 1 验证 <1.5 s 内结束且无 timer 残留。
- **取消**：`AbortSignal` 已 abort 时立即 `broker_cancelled`（不发起连接）。同一尝试内事件去重；跨 discard 的序号重新从 1 开始（设计如此，重放片段被视为新尝试）。
- **模型切换更小上下文**：预算随窗口单调收缩，超限明确报错，历史可整轮裁剪（不截断半轮）。

## 3. 审批 / 权限恢复细节

1. **允许**：`claim` → `claimed`；工具完成 → `finish(requestId,'executed'|'failed')`；轮次取消/失败 → `markUncertain(…,'turn_interrupted')` → `completed/needs_review`。
2. **拒绝**：`claim(decision='deny')` 直接落 `completed/denied`；仍会启动一个“拒绝说明”轮（`permission.allow=false`），但工具不执行。
3. **排队**：`acknowledge:true` 的审批进入 FIFO；队首占用时后续审批等待；到期的排队项在推进时以 `queue_expired` 取消；停止轮次时排队项 `queue_cancelled`。
4. **过期**：`now >= expiresAt` 时 `claim` 先 `expireStmt` 再抛 `permission_expired`；迟到提交不执行。
5. **模式变化**：每轮在开始时捕获 `permissionMode`；`approvalEpoch` 变化使旧 epoch 提交在认领前抛 `permission_closed` 且不落 claim。
6. **进程退出恢复**：`recoverInterrupted(nowMs)` 只把仍 `claimed` 的行置为 `completed/needs_review` 并返回变更数；**不写 result/reason**（见 §6 观察项 OBS-V6-01）。

## 4. 定时任务与后台报告恢复细节

- 定时任务：`start()` 恢复 `unknown` 行的 reconciliation tracking；`submit()` 用 `AbortController + deadline`，超时返回 `{status:'unknown', reason:'dispatch_timeout', disabled:true}`；`kickFailed` → `failed/queue_start_unconfirmed`；`bunny_assignment_outcome_unknown` → `unknown/assignment_uncertain`；`close()` abort 进行中派发、等 `Promise.allSettled`。
- 报告唤醒：`claim` 先行；`busy()` 为真时不领取；限速（`starts` 60 s 窗口 ≤3 次）；摘要调用带 45 s 超时；`save.run` 只在未 abort 时写入，文本 >1600 字符回退到固定中文模板（不泄露长内容）。
- 进程重启：重启后 `unknown` 通知按 job id 保持稳定（重建同一 id 通知，便于去重）。

## 5. 外部边界恢复（浏览器 / Ubuntu）

- **浏览器**：`browserPolicy` 在 block 后丢弃进行中的能力探测结果（S1-07）；手动关闭/旧租约/能力撤销均干净失败；`user_control` 结果不关闭租约；abort 明确拒绝不重试。
- **Ubuntu**：`createUbuntuSessions` 在 `plan` 前失败/取消、`execute` 异常（`workspace_lost/guest_exit/timeout/cancelled/transfer_timeout`）时 `release(session)`；`workspace_lost` 表示旧租约不能继续，前端不应重试旧审批，必须重新打开会话。`TaskBroker.release()` → `retire(cancelled)`，watchdog 线程随 `close()` 关闭（静态）。

## 6. 观察项（非缺陷，供后续改进）

- **OBS-V6-01**：`recoverInterrupted` 只写 `outcome='needs_review'`，`result_json` 仍为 `null`；诊断层无法区分“进程重启中断”“轮次取消中断”“提交失败”三种来源（S4-07 测试注释已指出该行为）。建议在保留非敏感原因码的前提下写入封闭枚举（如 `restart|turn_interrupted|submit_failed`），见 `12-DIAGNOSTICS-GAP.md` 的审批卡住类。
- **OBS-V6-02**：`bunny-schedules` 重启后对 `unknown` 每次重建同一 id 通知；虽可去重，但通知渠道需自行按 `scheduleUnknown`/`jobId` 去重，避免重复提醒（S1-03 测试断言同 id 通知存在）。
- **OBS-V6-03**：Stage 4 只在 Node 侧；Android 侧进程死亡后 WorkManager/Alarm 拉起路径的恢复语义仅静态（`BunnyBackground.kt:27-98`、`BunnyWakeWorker.kt`），真机行为 `UNKNOWN`。

## 7. 恢复一致性结论

- 已动态验证 30 个故障场景（5,752 次试验）**没有出现**重复派工、重复副作用、越权、审批绕过、永久卡死、任务消失、资源积累或旧模型结果污染。
- 崩溃一致性由 SQLite 原子事务 + 先写闸门保证；真实 `SIGKILL` 子进程测试（S4-18 12 次、S4-20 8 次）验证了原子回滚与“不重放”语义。
- 残余风险集中在**不可运行层**（Flutter/Kotlin/Java/真机）与**可观测性**（OBS-V6-01/02），不改变本轮“30/30 通过”的结论。

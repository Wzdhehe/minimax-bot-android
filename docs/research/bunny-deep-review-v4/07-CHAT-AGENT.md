# 07 聊天、Agent 可靠性与任务状态机

## 1. 错误分类与恢复（D 组）

- 公开错误码边界 `bunny-text-executor.mjs:383-393`：`publicChatCode` 只放行协议码与数值映射（429/402/503/504/ECONNRESET 等），任意异常文本/对象/超长字符串返回 undefined；失败码最终由 `localCodes` 或 `bunny_internal_error` 兜底（`:285-287`）。r01 第 1 项覆盖 15 个输入，SECRET 字符串不进入公开码（EXECUTED）。
- Flutter 固定文案 `bunny_chat_recovery.dart:6-44`：按 failure/unknown/local/toolFailed 映射到限流、额度、网络、超时、上下文不足、模型配置、模型异常、工具失败等固定文案；`unknown` 显示“结果未知，请先核对记录”且不提供重试（retry=false）；带文件/Ask/派工项目/恢复态时禁用重试。旧反馈 #22（无原因回复失败）与 #16（原始 JSON/UUID）在代码层已处理，真机待验。
- 草稿与阶段汇报隔离（c433611）：`run.widgetDraft` 与已发布 progress segments 分离；progress 去重 `sentCalls`；尾部回声裁剪（bunny-actions `lastProgress`）；主聊 `_trace` 对 progress 不逐次记事件（`bunny_home.dart:97-99`）。旧反馈 #21 待真机。

## 2. 派工回执与重复派工保护

- `bunny-dispatch-receipts.mjs:4-55`：只有宿主 `record({status:'accepted',sessionId})` 才记真实回执；`finish()` 在失败/延迟/缺链接时追加核对文案；`claims()` 检查模型文本中的“已派发/已创建任务/#bunny/task/…”并排除否定句与定义句。
- `bunny-actions.mjs:1918-1922`：模型声称派发但无回执 → 覆盖为回执摘要；`:2069` 观察 session_list/session_get；`:2293-2301` 记录创建结果并设置 `run.confirmedDispatch`；`bunny-preview.mjs:824-825` 立刻把回执发布到聊天。
- `checkedWakeSummary` 对唤醒摘要中的“已重新派发/接手/重试”无执行凭据时覆盖为核对提示。
- r01 第 2–4 项验证：伪造 id 被拒、真实回执链接通过、失败/延迟强制核对行、wake 摘要不可虚报（4/4 通过）。旧反馈 #23（任务已创建但后续失败→重复派工）服务端有明确保护（CONFIRMED），真机仍需验证 UI 卡片与回执一致。

## 3. 任务引导排队/撤回/恢复/版本冲突

- 状态机（`bunny-task-scheduler.mjs:56-58`）：新增 `held`；`holdAppends`（`:312-318`）在失败/停止/中断时把未消费 `task-append-*` pending 输入转为 held，只对真实用户追加生效。
- `controlSnapshot`（`:1237-1249`）：返回 `interruptVersion/queuedHeld/queuedMessages/queuedFiles`；版本包含 runtime state/turnId/requestId/updatedAtMs/pendingStart 及每个输入 state:id；Dart 端 `bunny_tasks.dart:230,262` 解析，UI 可显示引导按钮。
- `interrupt`（`:1281-1347`）：held 分支要求 advance 且状态 failed/stopped/completed、无活动 round、completion 非 cancelled/taken_over，版本匹配后将 held 恢复 pending 并 pump；运行中且 round 有权限请求时 `advance` 被拒；非 advance 停止时 hold+cancel pending；不存在自动重复启动。
- `append`（`:1417-1508`）：requestId 幂等（同内容 reused；不同内容 bunny_task_invalid）；pending+held 上限 32（r04 实测）；`interruptVersion` 驱动立即打断仅在没有权限卡时生效；`preferSteering` 对可 steer round 走软引导；先入队再 interrupt，失败返回 advanced:false 不重试已提交 append。
- `cancelTask`（`:1633-1698`）：completed/failed/stopped 为终态不重写；cancelled 幂等；取消后 append 抛取消错误；现有 round 由 finishRound 回收槽位。
- r04 4 项全过：stop→held→stale version 拒绝→显式 advance 只恢复一次；取消运行中任务并拒绝后续 append；stopped 后 cancelTask 为 no-op 且 held 仍可恢复；队列上限 32 与幂等（4/4，EXECUTED）。
- Dart 引导按钮/详情页表现未运行（BLOCKED）；旧反馈 #18（引导按钮消失）服务端字段已具备，需真机确认 UI。

## 4. 上下文与长聊天

- V3 套件 33/33 重跑通过（t01–t18：总结/复核/返工/追加/失败恢复/偏好冲突/删除一致性/ledger/压缩事实/窗口切换/思考强度/预算不足/工具边界压缩/取消/进程终止/工具目录预算/大结果外置/子上下文隔离），说明 V4 改动未破坏上下文引擎。
- 本轮未新增 10000/50000 条消息的上下文压测（V3 已有压缩与窗口测试，但规模不足）；标为未完成项（见 12/13）。用户要求的 2 小时与 6 小时 soak 未执行（沙箱 30 分钟活动限制），只完成 30 分钟。

## 5. 残余风险（未升级为缺陷）

1. `onPermissionOutcome` 失败抛 `permission_outcome_not_recorded`（bunny-actions.mjs:1355-1356）可能把已执行工具的回合变成 tool error；与 `needs_review` 的交互需故障注入补测（本轮未构造该时序）。
2. `_poll` 对 progress 单次网络错误直接 `failed=true`（`bunny_home.dart:981-989`）；若同时服务端 turn 仍在运行，用户可能看到失败并重发。D 组已有“unknown 结果不自动重试”的恢复文案，但该路径是否会在 UI 标 unknown 本轮未验证（UNKNOWN）。
3. 任务终态错误码仍为 `bunny_task_failed`，细节在事件 payload；若旧 Chief 恢复逻辑只认错误码，可能把具体失败原因泛化（静态风险，UNKNOWN）。

# Bunny Chief 运行时合并说明

以 feat/t-plugins 的 4f6c30086066a50f89025c65005663e4e69e689a 为对照，合并 feat/chief-v2-reliability 即可。不要重放旧增量。沿用主线的动态状态和插话回执。未改产品 pin。

## 行为与边界

- 主线已有手动与自动复核的证据校验、报告及文件版本校验、并行交叉检查和报告异常恢复。新增 bunny-wake-runtime.mjs 合并进程内调度请求，报告、定时和 Peer 各自保留持久化记录。用户交互优先，时钟独立。Android 杀进程后依赖宿主重启，无系统级准点承诺。
- bunny-chief-links.mjs 在排队事务内交接已批准的 Peer 引用。重启扫描遗漏，空闲目标只进行无工具核对，忙碌目标在模型或工具边界刷新。Peer 不授权操作。
- bunny-actions.mjs 沿用唯一的 mcode-state 全量与差量状态，另附本项目最近八个任务内未领取的复核通知。上下文不足可丢弃提示。立即发送和队列提前共用 takeSteering，普通文本在安全边界替换未执行的计划。带附件、审批和恢复等轮次沿用原调度路径。不能撤销已执行的工具。
- assignment_create.review_of 接受 session_id 和可选 report_key。确认后使用隔离复核模型，assignment_claim_verdict 领取对应版本结论，已复核的 assignment_summary 还要求通过、版本有效和用户批准。通知随下一次模型请求送达。
- assignment_send 和主聊 task 的 fileIds 仅接受明确授权的同项目文本交付物，最多四份。读取时检查归属和版本。文件子助手离线，无续接句柄。mainHelpers 的并发限制与可选累计 maxCalls 分开，仍受主聊调查预算限制。
- self_reminder 的 reschedule 仅调整时间，需要重新批准并校验版本。仍限用户提供的公开 HTTPS 状态页和一次 GET。长期偏好本地合并仅覆盖中英文语言和篇幅等明确同义表达，保留记忆开关与审批。

## 复核、停止和重查

对照 MiniMax-AI/minimax-code@83d6ef829e74471eef2ab0adfac9fad361c71967 的 packages/agent-tools/src/desktop/local-assignment-tools.ts 与 packages/local-runtime-v2/prompt-snapshots/bunny-main-conversation.md。模型侧支持官方 review_of 对象、assignment_claim_verdict.session_id 和 assignment_summary.items。每张验收卡只处理一个结论。拒绝批量结案和替换交付物路径，保留旧版移动端扁平调用及卡片格式。

- 独立无工具复核使用单独的 runId，SQLite 为每个任务保留最近一次运行状态。没有创建可持续对话的独立 reviewer 任务。删除任务历史时清理对应记录。
- 任务详情可停止当前复核。只有匹配任务、轮次、运行编号的请求可停止。迟到结果不能写入，旧结论和待确认的验收卡失效。停止不能撤回已经发生的供应商计费。
- 进程退出后未完成的复核标为中断。中断或停止均需从任务页确认后才能重新开始。模型、Peer 和报告不能自行重开。停止后重新复核通过还需领取新结论，提交 user_asked_recheck=true 并经用户验收。单独设置该字段不提供授权。
- Chief Linux 用例增加了复核和 Peer 场景，原 100 个一次性套接字被耗尽。现为测试预留 200 个并断言不能借用模型通道。未放宽业务断言或超时。

## 验证与设备复验

按同目录 chief-v2-reliability.md 的 Node 命令增加 test-bunny-dispatch-browser.mjs，420 项通过，0 跳过。重新生成 Preview 后，test-bunny-preview.py 与 test-bunny-chief-preview.py 均通过，使用 Linux SQLite、模拟模型，覆盖进程中止恢复、队列提前、实时插话、停止及重查、项目依赖和手动调度。Flutter 定向运行 test/bots/bunny_spaces_test.dart 和 test/bots/bunny_tasks_test.dart 共 42 项通过。未跑完整 Flutter、APK、真机或付费模型。

设备上分别测试立即发送和排队后提前，确认轮次不变、旧操作未执行。批准 Peer 后杀进程并重启，检查只收到一次且未执行工具。复核中停止并重启应用，检查未自动重查。取消重查弹窗应无调用，确认后仅启动一次。复核后替换文件再验收应被拒绝。调整回访时间后复查旧卡失效，结果无变化时保持静默。

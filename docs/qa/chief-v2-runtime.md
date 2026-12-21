# Bunny Chief 运行时合并说明

以 feat/t-plugins 的 ad07471fe1662181a4da0667ddfc25b01663a0cd 为对照，合并 feat/chief-v2-reliability 即可。不要重放旧增量。沿用主线的动态状态和插话回执。未改产品 pin。

## 行为与边界

- 主线已有手动与自动复核的证据校验、报告及文件版本校验、并行交叉检查和报告异常恢复。新增 bunny-wake-runtime.mjs 合并进程内调度请求，报告、定时和 Peer 各自保留持久化记录。用户交互优先，时钟独立。Android 杀进程后依赖宿主重启，无系统级准点承诺。
- bunny-chief-links.mjs 在排队事务内交接已批准的 Peer 引用。重启扫描遗漏，空闲目标只进行无工具核对，忙碌目标在模型或工具边界刷新。Peer 不授权操作。
- bunny-actions.mjs 沿用唯一的 mcode-state 全量与差量状态，另附本项目最近八个任务内未领取的复核通知。上下文不足可丢弃提示。立即发送和队列提前共用 takeSteering，普通文本在安全边界替换未执行的计划。带附件、审批和恢复等轮次沿用原调度路径。不能撤销已执行的工具。
- assignment_create.review_of 接受 session_id 和可选 report_key。确认后使用隔离复核模型，assignment_claim_verdict 领取对应版本结论，已复核的 assignment_summary 还要求通过、版本有效和用户批准。当前用现有复核器，未创建独立复核会话，也未实现官方全部重查事件。通知随下一次模型请求送达。
- assignment_send 和主聊 task 的 fileIds 仅接受明确授权的同项目文本交付物，最多四份。读取时检查归属和版本。文件子助手离线，无续接句柄。mainHelpers 的并发限制与可选累计 maxCalls 分开，仍受主聊调查预算限制。
- self_reminder 的 reschedule 仅调整时间，需要重新批准并校验版本。仍限用户提供的公开 HTTPS 状态页和一次 GET。长期偏好本地合并仅覆盖中英文语言和篇幅等明确同义表达，保留记忆开关与审批。

## 验证与设备复验

按同目录 chief-v2-reliability.md 的 Node 命令运行，391 通过，0 跳过。重新生成 Preview 后，test-bunny-preview.py 与 test-bunny-chief-preview.py 均通过，使用 Linux SQLite、模拟模型，覆盖进程中止恢复、队列提前、实时插话、项目依赖和手动调度。未跑 Flutter、APK、真机或付费模型。

设备上请分别测试立即发送和排队后提前，确认轮次不变、旧操作未执行。批准 Peer 后杀进程并重启，检查只收到一次且未执行工具。复核后替换文件再验收应被拒绝。调整回访时间后复查旧卡失效，结果无变化时保持静默。

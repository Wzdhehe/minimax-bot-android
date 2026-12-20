<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Bunny 五台 Codex 并行任务单

仓库 Wzdhehe/minimax-bot-android。五台含主控 A。B、D 已由用户确认在开发，C、E 为建议分工。B 基于 b1b5917，D 保留原有历史，C、E 如未开工可从 feat/t-plugins 最新提交建立独立工作树。

## 最新接手安排

用户确认其他实例额度耗尽。A 接手剩余开发，先集成已有工作，再按官方源码补齐长任务连续性。下方 B、C、D、E 均为历史归属，不代表仍在并行开发。B 的本地增量尚未收到，不将自报功能计为已合入。

## 各台共用说明

先读 AGENTS.md、dsh-go/AGENTS.md、docs/HANDOFF.md 和 docs/BUNNY-DEBUG-ROADMAP.md。保留各自现有分支和他人提交。B 按已有独立交付方式提交给 A，其余各路分阶段推到各自分支。回传基线、提交号或增量、修改文件、复现步骤、测试结果和未验项。仅 A 更新共享文档和 feat/t-plugins。各路不强推、不改 main 或 dev/integration。按阶段验收，不等全组完工。

## A · 满额主控 · feat/t-plugins

A 负责集成、定时派发、报告归属、通知恢复、收件箱后端和共享文档。接回 Android 编译检查、系统唤醒及 Ubuntu P3-1。先查 [Android 探针编译失败](https://github.com/Wzdhehe/minimax-bot-android/actions/runs/50660315168/job/156321390112) 中 AccountBroker 缺少的 BunnyMmx 与 BotRuntimeManager，保留订阅清理与模型刷新。系统唤醒只触发调度检查，不重复派发。Ubuntu 竞态先复现再修改。这些事项仍待处理。

## B · 满额 · T-Bunny-Browser-Fix · fix/bunny-main-browser

按 B 的开发汇报登记，尚无已验证交付。主聊直接使用内置浏览器，模型决定普通请求是否派发。删除问候语裁剪和关键词项目路由。真实派工回执约束对用户的成功报告。预览沿用长方形、接管、交还、停止，点击放大暂缓。

- B 负责 bunny-actions.mjs、bunny-browser.mjs、bunny-chief-projects.mjs、bunny-dispatch-receipts.mjs 和 bunny-preview.mjs 的独立接线。Flutter 负责 bunny_browser.dart、bunny_phone.dart、bunny_ask_card.dart、bunny_task_controls.dart、bunny_home.dart 的必要接线，以及对应 Android 权限和测试。
- B 不推共享分支、不改 HANDOFF。验收以独立增量、wiring.patch、测试报告、官方对照及 SHA256 清单为准。A 核对接线是否已含在增量内，避免重复应用。现阶段未收到交付物。
- 普通浏览以开关为前提，Phone Use 还须系统授权。验收开关关闭、授权中途撤销、接管、交还、停止、主聊与任务切换、租约释放。登录、验证码、支付、敏感操作和视觉外发保留保护。只用模拟数据测审批。
- 覆盖主聊直接浏览成功且无派工、真实派发、复用既有任务、等待依赖、失败、结果未知和伪造 ID。成功报告须对应本轮真实回执。删除关键词启发式后仍验用户明确禁止派工及审批续轮，不能用假回执代替执行约束。

## C · 50 额度 · T-Bunny-Context-V2（已交 A）

上一轮分支 feat/bunny-context-memory 到 b8c7461。本轮规划由 A 继续。先核对上游和建立回归，按阶段验证并推送。

- P0 主聊、任务、子助手独立上下文，语义压缩检查点，工具调用与结果完整配对，大结果分页，模型切换预算，重启恢复和审批边界。
- P0 子助手 explore 与 verifier 的追加、输出、并行、取消与权限隔离。不新建可见任务。
- P0 用户记忆按 5000 token 管理，支持纠正、去重、遗忘与用户控制。项目、任务、临时信息分开处理。
- P1 项目内部简报整理与成本统计。无变化时避免重复推理。接线与 B 浏览器、D 复核和事件投递功能分开验证。
- 风险先复现再认定。主聊、任务、子助手长时间联合运行与中途重启属于最终验收，短时模拟不能替代设备验收。

## D · 30 额度 · feat/chief-v2-reliability（正在开发）

保留现有分支，不另开 Ubuntu 工作。已推送 0fdbd02、f76c0eb。先完成 Peer 即时唤醒和统一 Wake Runtime，验证跨项目隔离、同一事件只处理一次、重启恢复及不确定结果不重派。每项分开交付，P0 不等 P1。D 的 Wake 指运行时内部事件。Android 系统调度由 A 接回。D 的 f76c0eb 已修改 bunny-actions.mjs 和 bunny-preview.mjs，保留原提交，新增工作避开 B 的共享文件、派工回执和权限链。确需接线时单列调用点给 A。

P1 按阶段交付动态 mcode-state、运行中 Steering、Verdict、授权文件交接和并发与累计预算分离。中断后续跑不计作实时 Steering。P2 回访和记忆后排。D 已报告前四项完成，仍需集成验证。无需重做已提交的内容。

### A 与 D 的合入检查

- 454e478 与 f76c0eb 的共同基线是 8ceaff1。六个共同修改文件，两处文本冲突。bunny-actions.mjs 的 APPROVAL_ACTIONS 需同时保留 takes_over 确认、Ubuntu 和 Tool Runtime 远端工具审批。test-bunny-preview.py 的 Review corrections 用例需保证验收目标与模拟交付物相符，保留独立证据校验和 Cron 复用断言。
- 隔离试合并中按上述方式处理文本冲突，Node 的 autonomy、chief*、tools、preview-ask 共 63 项通过。额外负向测试仍失败。在 test-bunny-tools.mjs 的四协议 Chief 用例将主聊 run.directOnly 置 true，用户文本改为「不要派发任务」，模拟模型仍请求 assignment_create。四种协议的 createTask 替身均被调用一次。验收要求均为零，覆盖 background_task、项目创建、审批或问答续轮，并保留允许派发时的正向测试。普通寒暄等启发式判断应与用户明确禁止分开处理。
- 只对齐文本不能认定可合入。另核对 Web 工具审批策略、报告去重、定时会话复用和依赖释放。A 仅集成验过的提交，不改写 D 分支。

## E · 30 额度 · work/bunny-node-input

只负责 Android Node full ICU 验证产物。检查 android-node-source.yml、android-node-probe.yml、verify-source-run.py 和测试。固定来源 41826964330 的 node-full-icu-verification-input 已查不到，API 26/35 在下载步骤失败。先查有无同一仓库、分支和相同构建输入的可用产物，再完善缺失或过期时的预检、明确诊断和恢复步骤。保留来源、提交、构建成功与五项输入检查。禁止降级 ICU 或按名称盲选最新包。若必须重建，先交预检结果、预计耗时和触发方式给 A，避免多台重复跑长构建。工作流无写权限时先交脚本和测试。未跑矩阵不得宣称设备通过。

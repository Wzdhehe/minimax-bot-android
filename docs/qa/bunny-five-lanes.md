<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Bunny 五台 Codex 并行任务单

仓库 Wzdhehe/minimax-bot-android。分工起点为 feat/t-plugins 上的 1507981ad0d9a9f7427debcc1ef0f40039eea30a。5 台含主控 A。以下是交接稿，用户已确认 D 正在开发 Chief V2，其余 B、C、E 的接单情况未确认。

## 各台共用说明

先读仓库 AGENTS.md、dsh-go/AGENTS.md、docs/HANDOFF.md 和 docs/BUNNY-DEBUG-ROADMAP.md，检查远端最新提交是否已解决本任务。D 继续原有分支和提交历史，其他路使用独立工作树，从以上提交切自己的分支。若已有同名分支，先检查归属，保留已有提交。按阶段推送到自己的分支，交接与 roadmap 增量写在 docs/qa/lane-代号.md，代号换成自己的字母。请勿同时编辑共享文档、压入其他人的补丁或推送 feat/t-plugins、main、dev/integration。不强推，不发 PR、APK 或 ZIP。每个阶段交回分支、提交 SHA、修改文件、复现步骤、测试结果、未验项和跨模块需求。A 收到一阶段就验证并合入，同步共享 roadmap 和 HANDOFF。全组不用互等。

## A · 满额主控 · 当前会话

负责 feat/t-plugins 的集成。负责共享文档与集成。D 开发期间，A 避免并行改动 bunny-preview.mjs、bunny-actions.mjs、bunny-chief-wake.mjs 和 bunny-task-scheduler.mjs，由 D 在独立分支实现 Chief，A 负责试合并和回归。维护定时派发、报告归属、通知恢复，做 P2-9 收件箱后端性能基线。B 的调度接口和 C 的客户端需求在这里对接。检查每路合入前后的代码差异与 CI，保留已有改动。

A 接回原 D 的 Ubuntu P3-1，排在集成阻塞之后。仅在可控时序下复现 TaskBroker 成功返回与 watchdog 清理竞态后修改，覆盖取消、超时、成功结果可读取。

## B · 满额 · work/bunny-android-wake

第一阶段先恢复 Android 编译。查看 [失败日志](https://github.com/Wzdhehe/minimax-bot-android/actions/runs/50660315168/job/156321390112)。AccountBroker.kt 第 94、95 行在 android-broker-probe 中找不到 BunnyMmx 和 BotRuntimeManager。核对实际产品与探针源码范围，隔离宿主回调依赖，保留账号失效后订阅关闭、默认模型清空、媒体授权失效和模型目录刷新。不删检查、不用空实现掩盖产品问题。编译并复测账号专项，先交这一阶段。

第二阶段仅负责 Android 的 BotRuntimeService、系统调度、启动恢复和相关测试。先列出常驻、休眠、进程回收、重启、手动停止和系统强停的行为，给 A 最近到期时间、计划版本与唤醒检查接口草案。Android 只发检查信号，由 Node 认领，不能另建执行队列。测试改期、暂停、删除后旧唤醒、重复信号和跨重启。遵循 Android 后台限制，保留现有错过策略与用户停止意图。不要直接改 JS 或 Flutter。源码编译、模拟器和真机结果分开写。

## C · 50 额度 · work/bunny-chat-state

只改 Flutter 主聊、时间线和对应测试。先查 docs/qa/code-review-68898b0.md 的 P2-3。在最新 30 条以外的旧消息设置和取消表情、编辑说明，验证即时显示、失败回滚、重新进入后与服务端一致。单独交付。

再查 P2-9。量化首页空闲、任务详情遮盖、后台、重新回前台的 task/inbox 请求次数。合并在途刷新，保留回前台立即刷新、待审批和未读报告提醒。不得通过拉长全局等待掩盖问题。服务端修改交给 A。独占 bunny_home.dart、bunny_timeline.dart，不碰定时编辑器和原生代码。

## D · 30 额度 · feat/chief-v2-reliability（正在开发）

保留现有分支，不另开 Ubuntu 工作。已推送 0fdbd02、f76c0eb。先完成 Peer 即时唤醒和统一 Wake Runtime，验证跨项目隔离、同一事件只处理一次、重启恢复及不确定结果不重派。每项分开交付，P0 不等 P1。D 的 Wake 指运行时内部事件，B 的唤醒指 Android 系统调度。

P1 按阶段交付动态 mcode-state、运行中 Steering、Verdict、授权文件交接和并发与累计预算分离。中断后续跑不计作实时 Steering。P2 回访和记忆后排。D 已报告前四项完成，仍需集成验证。无需重做已提交的内容。

### A 与 D 的合入检查

- 454e478 与 f76c0eb 的共同基线是 8ceaff1。六个共同修改文件，两处文本冲突。bunny-actions.mjs 的 APPROVAL_ACTIONS 需同时保留 takes_over 确认、Ubuntu 和 Tool Runtime 远端工具审批。test-bunny-preview.py 的 Review corrections 用例需保证验收目标与模拟交付物相符，保留独立证据校验和 Cron 复用断言。
- 隔离试合并中按上述方式处理文本冲突，Node 的 autonomy、chief*、tools、preview-ask 共 63 项通过。额外负向测试仍失败。在 test-bunny-tools.mjs 的四协议 Chief 用例将主聊 run.directOnly 置 true，用户文本改为「不要派发任务」，模拟模型仍请求 assignment_create。四种协议的 createTask 替身均被调用一次。验收要求均为零，覆盖 background_task、项目创建、审批或问答续轮，并保留允许派发时的正向测试。普通寒暄等启发式判断应与用户明确禁止分开处理。
- 只对齐文本不能认定可合入。另核对 Web 工具审批策略、报告去重、定时会话复用和依赖释放。A 仅集成验过的提交，不改写 D 分支。

## E · 30 额度 · work/bunny-node-input

只负责 Android Node full ICU 验证产物。检查 android-node-source.yml、android-node-probe.yml、verify-source-run.py 和测试。固定来源 41826964330 的 node-full-icu-verification-input 已查不到，API 26/35 在下载步骤失败。先查有无同一仓库、分支和相同构建输入的可用产物，再完善缺失或过期时的预检、明确诊断和恢复步骤。保留来源、提交、构建成功与五项输入检查。禁止降级 ICU 或按名称盲选最新包。若必须重建，先交预检结果、预计耗时和触发方式给 A，避免多台重复跑长构建。工作流无写权限时先交脚本和测试。未跑矩阵不得宣称设备通过。

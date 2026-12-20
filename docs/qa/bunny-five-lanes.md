<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Bunny 五台 Codex 并行任务单

仓库 Wzdhehe/minimax-bot-android。分工起点为 feat/t-plugins 上的 1507981ad0d9a9f7427debcc1ef0f40039eea30a。5 台含主控 A。以下是交接稿，其他设备尚未确认开工。

## 各台共用说明

先读仓库 AGENTS.md、dsh-go/AGENTS.md、docs/HANDOFF.md 和 docs/BUNNY-DEBUG-ROADMAP.md，检查远端最新提交是否已解决本任务。独立工作树，从以上提交切自己的分支。若已有同名分支，先检查归属，保留已有提交。按阶段推送到自己的分支，交接与 roadmap 增量写在 docs/qa/lane-代号.md，代号换成自己的字母。请勿同时编辑共享文档、压入其他人的补丁或推送 feat/t-plugins、main、dev/integration。不强推，不发 PR、APK 或 ZIP。每个阶段交回分支、提交 SHA、修改文件、复现步骤、测试结果、未验项和跨模块需求。A 收到一阶段就验证并合入，同步共享 roadmap 和 HANDOFF。全组不用互等。

## A · 满额主控 · 当前会话

负责 feat/t-plugins 的集成。独占 bunny-preview.mjs、bunny-schedules.mjs、bunny-task-scheduler.mjs、bunny-task-events.mjs 和共享文档。维护定时派发、报告归属、通知恢复，做 P2-9 收件箱后端性能基线。B 的调度接口和 C 的客户端需求在这里对接。检查每路合入前后的代码差异与 CI，保留已有改动。

## B · 满额 · work/bunny-android-wake

第一阶段先恢复 Android 编译。查看 [失败日志](https://github.com/Wzdhehe/minimax-bot-android/actions/runs/50660315168/job/156321390112)。AccountBroker.kt 第 94、95 行在 android-broker-probe 中找不到 BunnyMmx 和 BotRuntimeManager。核对实际产品与探针源码范围，隔离宿主回调依赖，保留账号失效后订阅关闭、默认模型清空、媒体授权失效和模型目录刷新。不删检查、不用空实现掩盖产品问题。编译并复测账号专项，先交这一阶段。

第二阶段仅负责 Android 的 BotRuntimeService、系统调度、启动恢复和相关测试。先列出常驻、休眠、进程回收、重启、手动停止和系统强停的行为，给 A 最近到期时间、计划版本与唤醒检查接口草案。Android 只发检查信号，由 Node 认领，不能另建执行队列。测试改期、暂停、删除后旧唤醒、重复信号和跨重启。遵循 Android 后台限制，保留现有错过策略与用户停止意图。不要直接改 JS 或 Flutter。源码编译、模拟器和真机结果分开写。

## C · 50 额度 · work/bunny-chat-state

只改 Flutter 主聊、时间线和对应测试。先查 docs/qa/code-review-68898b0.md 的 P2-3。在最新 30 条以外的旧消息设置和取消表情、编辑说明，验证即时显示、失败回滚、重新进入后与服务端一致。单独交付。

再查 P2-9。量化首页空闲、任务详情遮盖、后台、重新回前台的 task/inbox 请求次数。合并在途刷新，保留回前台立即刷新、待审批和未读报告提醒。不得通过拉长全局等待掩盖问题。服务端修改交给 A。独占 bunny_home.dart、bunny_timeline.dart，不碰定时编辑器和原生代码。

## D · 30 额度 · work/bunny-ubuntu-finish

只查 P3-1。范围为 dsh-go/runtime/bunny-ubuntu/client/bunny/ubuntu/TaskBroker.java 和对应测试。用可控时序验证成功返回、watchdog 超时和取消之间是否存在竞态。验收成功结果可读取，取消或超时不能误报成功，资源只释放一次。若无法复现，交证据和剩余疑点，避免无依据重写。不要改 Ubuntu 镜像、Node 或 Android。

## E · 30 额度 · work/bunny-node-input

只负责 Android Node full ICU 验证产物。检查 android-node-source.yml、android-node-probe.yml、verify-source-run.py 和测试。固定来源 41826964330 的 node-full-icu-verification-input 已查不到，API 26/35 在下载步骤失败。先查有无同一仓库、分支和相同构建输入的可用产物，再完善缺失或过期时的预检、明确诊断和恢复步骤。保留来源、提交、构建成功与五项输入检查。禁止降级 ICU 或按名称盲选最新包。若必须重建，先交预检结果、预计耗时和触发方式给 A，避免多台重复跑长构建。工作流无写权限时先交脚本和测试。未跑矩阵不得宣称设备通过。

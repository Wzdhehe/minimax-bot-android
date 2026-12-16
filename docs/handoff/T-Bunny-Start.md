<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Bunny 第一批 · 工具与审批

目标是用户能查清当前两种模型可以做什么，并能可靠地同意或拒绝操作。先完成 [Roadmap](../BUNNY-ROADMAP.md) 的 P1、P2，再做独立任务。开始前核对远端增量，已有实现只补缺口。

## 1. 同步与范围

- 在已有仓库 `feat/t-plugins` 工作。先看状态和未推送提交，fetch 后能快进才 merge --ff-only。保留本地报告和他人的改动。不要 reset、stash、强推、开 PR 或触碰 main、dev/integration。
- 读根与 dsh-go 的 AGENTS.md、[交接](../HANDOFF.md)、[开发入口](../DEVELOPMENT.md)、[功能范围](../feature-parity.md)、[隔离设计](../sandbox.md)。当前产品目标按 Bunny Preview 计划执行。旧 mbot 路线不恢复。
- 新文件带 AGPL-3.0-only 头。不要提交凭据、设备数据、依赖目录、APK 或构建产物。无需使用用户真实 Key、构建 APK 或等待 Linux 环境。

## 2. P1 让用户看见实际工具

1. 核对 dsh-go/tooling/android-node-probe 下 bunny-actions.mjs 的 coordinate、work、payload 和 bunny-preview.mjs 的模型选择、state 与调用链。先写测试固定现有角色和条件差异。
2. 用统一定义生成模型请求里的工具列表和设置页只读清单。区分助手与工作模型，显示已启用、未选工作模型、需本轮附件等条件。设置页显示能力范围，不能声称每条消息都下发所有工具。不要把本地路径、凭据或原始请求体传给 Flutter。
3. 用模拟请求检查四种协议。问候不暴露写文件工具，未选择工作模型不提供委派，工作模型不能递归委派，本轮有本地附件才允许列出和读取。伪造工具名和其他回合的附件 ID 必须拒绝。检查真实序列化字段及工具结果回填。
4. 保持现有 UI 和模型选择。P1 单独提交、推送，核对远端 SHA，继续 P2。

## 3. P2 让审批只能生效一次

1. 检查 permissionAnswerAllows、permissionRequired、permissionCard、bunny-files.mjs 的同名替换，以及 bunny_ask_card.dart 的回答路径。用回归测试说明自由文本前缀不能作为批准依据。
2. 审批走结构化决定，绑定持久请求 ID、来源、调用、参数摘要、目标版本和有效期。执行时取宿主保存的操作，不能相信 UI 回传的任意工具参数。现有主会话先使用真实来源，未来任务来源由 A4 接入。
3. 区分普通 Ask 与授权。拒绝和过期不能执行，过期需重新申请。旧版本卡片缺字段时拒绝执行。重复点击、并发、换目标、重启、已停止、操作结果不确定都不能导致重复写。保留已有三档权限；同名覆盖纳入敏感操作。
4. 以合成文件验证允许一次、拒绝、超时、重复请求和普通 Ask 超时补答。真正跨任务审批与后台通知需独立任务事件，不在本卡伪造。

## 4. 定向验证与交付

在仓库根用 Node 24 运行现有权限脚本和新增契约测试。Flutter 在 dsh-go/app 目录运行，Windows 字体路径以实际安装位置为准。

```powershell
node dsh-go/tooling/android-node-probe/test-bunny-permission.mjs
Set-Location dsh-go/app
$env:DSH_TEST_FONT_DIR = 'D:/toolchains/test-fonts'
flutter analyze --no-pub lib/bunny
flutter test --no-pub test/bots/bunny_settings_test.dart test/bots/bunny_ask_card_test.dart test/bots/bunny_home_state_test.dart test/bots/bunny_files_test.dart
```

每阶段只暂存具名文件，更新 HANDOFF，报告提交、测试结果和未验证项。若远端前进，先核对差异，仅自己的未推送提交可在无冲突时变基。Linux socketpair 验收 P0 单列，不能把语法检查写成设备通过。P2 后回报，下一批从 A1、A2、A3 开始。

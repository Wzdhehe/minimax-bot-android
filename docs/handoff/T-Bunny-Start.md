<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Bunny 第一批 · 工具与审批

**本次只领取 P2a，推送后回报。** 后续批次依次为 P1、P2b、P2c。每次先核对[审计报告](../research/bunny-roadmap-audit.md)之后的增量，按[开发计划](../BUNNY-ROADMAP.md)只补缺口。Linux P0 可另派，Windows 不等它。

## 1. 同步与范围

- 在已有仓库 `feat/t-plugins` 工作。先看状态和未推送提交，fetch 后能快进才 merge --ff-only。保留本地报告和他人的改动。不要 reset、stash、强推、开 PR 或触碰 main、dev/integration。
- 读根与 dsh-go 的 AGENTS.md、[交接](../HANDOFF.md)、[开发入口](../DEVELOPMENT.md)、[功能范围](../feature-parity.md)、[隔离设计](../sandbox.md)。当前产品目标按 Bunny Preview 计划执行。旧 mbot 路线不恢复。
- 新文件带 AGPL-3.0-only 头。不要提交凭据、设备数据、依赖目录、APK 或构建产物。无需使用用户真实 Key、构建 APK 或等待 Linux 环境。

## 2. P2a · 关闭已经失效的权限请求（DEF-01）

**范围**　只改 `dsh-go/tooling/android-node-probe/bunny-preview.mjs`、必要的权限辅助函数、`dsh-go/app/lib/bunny/bunny_ask_card.dart` 和直接相关的 Node / Flutter 测试。若需要更改存储结构或公共协议，先报告原因，不顺手重做派工、附件、全局设置或通知。

1. 先在合成资料上形成失败用例。检查 `meta()`、`/send`、权限工具执行点与卡片展开条件。旧实现把超时写为 skipped，提交时只排除 answered。必须经过服务端提交路径，不能只测按钮隐藏或解析函数。
2. 服务端以自己保存的卡片类型、最新状态和时间为准。只有仍 pending 且未到截止时间的权限请求可以进入现有决定流程。找不到记录、状态未知、时间无效、已跳过、已回答或到期均拒绝。到期边界包含相等。拒绝时不创建执行回合、不写目标、不把迟到输入降级成普通指令。异步等待后再次确认决定仍有效，不让两个请求同时领取同一卡。
3. 权限卡关闭后显示终态，不显示「回答问题」或允许按钮。旧界面停在展开状态跨过截止点再点允许，服务端仍拒绝，界面重读状态。新的操作需要新申请。普通 Ask 保持现有倒计时、跳过、相对时间和可重开补答。
4. 交付证据要列出每种场景的执行次数、目标内容或版本、界面状态。用可控时钟或固定时间夹具，避免真实等待。既有测试之外，逐项覆盖下表。

| 场景 | 期望 |
|---|---|
| 有效权限卡允许一次、有效卡拒绝 | 分别执行 1 次、0 次 |
| 手动跳过后补交允许，超时后首次访问直接提交允许 | 均执行 0 次，即使绕开 Flutter 直接提交 |
| 截止时刻、已回答、无效时间、未知卡、旧界面迟到 | 均执行 0 次，无额外模型回合 |
| 同一卡双击或并发提交 | 至多一个执行者，目标只变更一次 |
| 普通 Ask 超时重开并补答 | 不显示新倒计时，补答成功，不产生授权 |

**本卡边界**　P2a 不证明自然语言批准、进程重启后重放、同名覆盖已解决。明确列为 P2b、P2c 未完成。若 Windows 无法跑真实 FD 链，保留待 Linux 验收项，不得把替身通过写为端到端通过。

## 3. P1 让用户看见实际工具

1. 核对 dsh-go/tooling/android-node-probe 下 bunny-actions.mjs 的 coordinate、work、payload 和 bunny-preview.mjs 的模型选择、state 与调用链。先写测试固定现有角色和条件差异。
2. 用统一定义生成模型请求里的工具列表和设置页只读清单。区分助手与工作模型，显示已启用、未选工作模型、需本轮附件等条件。设置页显示能力范围，不能声称每条消息都下发所有工具。不要把本地路径、凭据或原始请求体传给 Flutter。
3. 用模拟请求检查四种协议。问候不暴露写文件工具，未选择工作模型不提供委派，工作模型不能递归委派，本轮有本地附件才允许列出和读取。伪造工具名和其他回合的附件 ID 必须拒绝。检查真实序列化字段及工具结果回填。
4. 保持现有 UI 和模型选择。P1 单独提交、推送，核对远端 SHA，随后接 P2b。

## 4. P2b · 结构化一次性决定（DEF-04）

1. 检查 permissionAnswerAllows、permissionRequired、permissionCard、bunny-files.mjs 的同名替换，以及 bunny_ask_card.dart 的回答路径。用回归测试说明自由文本前缀不能作为批准依据。
2. 审批走结构化决定，绑定持久请求 ID、来源、调用、参数摘要、目标版本和有效期。执行时取宿主保存的操作，不能相信 UI 回传的任意工具参数。现有主会话先使用真实来源，未来任务来源由 A4 接入。
3. 区分普通 Ask 与授权。拒绝和过期不能执行，过期需重新申请。旧版本卡片缺字段时拒绝执行。重复点击、并发、换目标、重启、已停止、操作结果不确定都不能导致重复写。保留已有三档权限。
4. 以合成文件验证允许一次、拒绝、超时、重复请求和普通 Ask 超时补答。真正跨任务审批与后台通知需独立任务事件，不在本卡伪造。

必须让决定来自专用字段，普通文本、引用、工具输出、摘要均不能授权。先持久化原子领取，再执行。重启后若领取已发生且结果无法确定，显示结果待核对，禁止自动重放。

## 5. P2c · 同名覆盖与版本冲突（DEF-02）

核对 `deliver_file` 和资料页的目标解析。区分新建和覆盖，覆盖进入三档策略判定。审批显示实际目标与覆盖风险。执行前在写入事务中核对规范化目标和版本，包括原本不存在但已被其他操作创建的文件。版本不符时保留新内容并要求重新确认。资料页用户直接操作也检查版本，不借用模型审批。用合成文件覆盖同名、异目录同名、审批期间改名或变更、重复请求及拒绝后内容不变。

## 6. 定向验证与交付

在仓库根用 Node 24 运行现有权限脚本和新增契约测试。Flutter 在 dsh-go/app 目录运行，Windows 字体路径以实际安装位置为准。

```powershell
node dsh-go/tooling/android-node-probe/test-bunny-permission.mjs
Set-Location dsh-go/app
$env:DSH_TEST_FONT_DIR = 'D:/toolchains/test-fonts'
flutter analyze --no-pub lib/bunny
flutter test --no-pub test/bots/bunny_settings_test.dart test/bots/bunny_ask_card_test.dart test/bots/bunny_home_state_test.dart test/bots/bunny_files_test.dart
```

每阶段只暂存卡内具名文件，报告留本机，无需改共享交接文档。若远端前进，先核对差异，仅自己的未推送提交可在无冲突时变基。Linux socketpair 验收 P0 单列，不能把语法检查写成设备通过。本次到 P2a 停止，回报源码基线、提交与远端 SHA、旧行为对照、实际命令与结果、仍未验证项。

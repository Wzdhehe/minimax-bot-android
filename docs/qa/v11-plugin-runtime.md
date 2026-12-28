<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# V11 B · 主聊和任务实际调用

基线 fix/v10-combined @ 42fed1c6c0fb38e545a06926d76c25b0d4a9c5af。独立分支 fix/v11-plugin-runtime，交付 SHA 用 `git log -1 --format=%H -- docs/qa/v11-plugin-runtime.md` 读取，推送后核对远端。没有合并 A/C，不改 Android、插件存储、Flutter 或 pin。

## 给主控和 C 的接线

* 沿现有 BunnyClient 本地认证 POST 桥，动作 composerCatalog 对应 /bunny/composerCatalog。主聊传 {}，任务传 {"sessionId":"实际会话 ID"}。不得传 role。返回 {"items":[...]}，含 label、description、source。读取当前助手模型或已归属任务的实际模型，结合 A 的 composerCatalog(role)、启用快照和 Android Main 本机 catalog。只读取投影，不打开外部连接、不启动 Guest。尚缺 A 时返回 composer_unavailable，不显示为零安装。合并 A 后按原流程重新生成 mobile.generated.mjs。
* /bunny/send 和 /bunny/task/append 在原有非空 text 等字段之外可带如下数组。保留原文、quote、file 和任务 requestId。revision 为 **B 返回值**，例中 r1/r2 仅示意，不能回传 A 原始 revision 或用名字拼装 ID。

```json
{"selections":[{"kind":"skill","id":"plugin:v11-demo","name":"v11-demo:outline","revision":"r1"},{"kind":"plugin","id":"plugin:v11-demo","revision":"r2"}]}
```

* 仅收上述引用，最多 16 条，按 kind/id/name 去重，冲突版本拒绝，规范化后限 8192 字节。无字段或空数组兼容旧发送。版本绑定本机 owner、会话、角色、供应商、模型及来源版本，插件另绑定可见技能和服务代次。角色内同名歧义拒绝，不回退同名来源。任务切换、换号后重新取目录。选择本身不授权，不将标题、描述或路径插入提示。既有模型工具权限不因选择扩大或缩小。动态提醒只在本条主聊/任务及其续答中提供目标，插件最多列出 16 个技能并标记 moreSkills。技能正文仍需 skill 调用。
* 重试从消息 selections 取回，按原引用重新验证。任务队列 queuedSelections 与 queuedMessages 对齐，未选择时字段可省略。编辑取回 selections。带 extras 的立即发送走原有中断再追加，不压成纯文本 steering。任务审批、问题续答取自持久化请求，主聊 askId 从原问题元数据恢复，客户端不可同时换选。拒绝不依赖旧选择。后续新消息不继承。
* composer_reselect 表示来源、版本、角色或授权已变化，移除标签或重新选择后再发。composer_unavailable 时检查本地目录/账号并刷新。提交前错误走 HTTP 409，出队后查终态错误，任务上层可仍显示通用失败。service_changed 需重新发现和授权，outcome_unknown 先查远端状态，不自动重放。不要通过重新派发绕过不确定结果。

## 证据与复现

Node v24.22.3，合成账号、内存 SQLite、临时目录、脚本模型、模拟本机 FD 与远程 MCP。以下每行依次为通过/失败/跳过，存在包含关系，不能相加。

|范围|结果|
|---|---|
|修改前 V10 基线|36/0/0|
|B 联合 Node 回归，含下两项|585/0/0|
|V11 选择、调用与撤销|22/0/0|
|任务调度器含新增排队与续答|45/0/0|
|Linux Preview MCP 与商店两个脚本|2/0/0|
|临时加载 A 7087d7585178951f92c8b697c75294552ade6b81 生成模块，重复 V11 Node|22/0/0|
|A+B 临时 Preview 开启下述可选 HTTP 场景|1/0/0|

在 dsh-go/tooling/android-node-probe 下，先按插件 README 准备锁定依赖。OFFICIAL 指向 83d6ef829e74471eef2ab0adfac9fad361c71967，WEBUI 指向 78ff70e617f6a778b799f2759d4b362de9fa512f。Linux STORE_SRC 使用测试脚本独立校验的 787f87af8420e55fb7f3c51e254db696e6eb3ab2 源文件，SO 与 WRAPPER 为已有 Linux SQLite probe 及其 wrapper.cjs，OUT 为未创建的临时子目录。

```bash
node --test test-bunny-{mcp-android,tool-runtime-v2,tool-runtime-wiring,preview-ask,permission-decisions}.mjs
(cd ../bunny-plugins && OFFICIAL="$OFFICIAL" WEBUI="$WEBUI" node build.mjs)
h=../../runtime/minimax-bot-host
node --test --test-concurrency=2 test-bunny-{v11-composer,mcp-android,tool-runtime-v2,tool-runtime-wiring,search-v8,autonomy,attachments,authorized-files,model-media,phone,overwrite,run-code,timeline,v8-context,context,context-safety,context-usage,model-budget,continuity,coordinator,harness,subscription,web-v7,v7-delivery,permission,permission-decisions,dispatch-browser,tools,chief,chief-mobile,chief-runtime,chief-v2,preview-ask,browser,browser-v4,runtime-diagnostics}.mjs $h/bunny-{schedules,notes,workbench,brief-rank,context-*,task-reports,task-scheduler,task-events,text-executor,history}.test.mjs
node test-bunny-store.mjs --preview "$OUT" "$STORE_SRC"
python3 test-bunny-mcp-chain-preview.py "$OUT" "$SO" "$WRAPPER"
python3 ../bunny-plugins/test-store-preview.py "$OUT" "$SO" "$WRAPPER"
# A+B 集成树重新生成插件与 Preview 后
BUNNY_V11_COMPOSER=1 python3 test-bunny-mcp-chain-preview.py "$OUT" "$SO" "$WRAPPER"
```

本次额外验证把 A 的插件目录 git archive 到临时目录，单独 build，仅在临时测试副本的 import 与 Preview 测试打包器的 esbuild onResolve 中指向该 mobile.generated.mjs。没有替换产品模块。B 单组测试只模拟缺失的 A 目录，使用真实安装器、技能读取、协调器、审批库和工具运行时。A 目录顺序不同，修正测试以 kind 找技能。HTTP 额外场景增加模拟 FD 数量，验证主聊目录、拒绝伪造角色、选择发送、消息回读、停用后拒绝重试。任务链通过 Node 调度器与 coordinate 分层验证，未做 Flutter 到任务 HTTP 全程联调。

两角色各自最短轨迹均为 4 次模型请求。第一轮原文和选择可见，正文样本不可见。skill 一次后第二轮可见只读样本。tool_search 提议 → 审批卡落库并领取 → tools/list 一次 → 第三轮获得 mcp__v11-demo.api__echo → mcp_invoke 提议 → 独立审批卡落库并领取 → tools/call 一次 → 第四轮看见本轮 ECHO_SAMPLE_RESULT。主聊 send_to_user，任务返回正文。模拟服务未返回会话 ID，故每个角色 initialize 和 notifications/initialized 各两次。完全访问模式仍有两次审批。日志样本不含技能或回包正文。普通聊天未调用 Guest 计划或执行，也未对未选服务 open。

初次 15 格矩阵中 approved / switch、approved / rotate、streaming / switch、streaming / rotate 四格失败。旧 JS runtime 等到下一轮才更新账号和服务。现在每次插件 open 前和成功结果交付前再次核对本机 owner、服务代次、登录、地址和插件快照。复跑三阶段（队列引用重验、已批未调用、读取流中）乘五种变化（停用、卸载、换号、取消、换代）全通过。队列模拟在出队绑定处撤销，实际 SQLite 队列另测。前两阶段 echo 零次，流中一次且结果不交付，原授权重放失败，其他会话不能复用发现引用。另测未启用、启用、调用、停用、同库存储重新打开、删除、无 Skill 时只选 MCP、模型返回时换号。额外开销为活跃选择或调用期间本机目录读取，无后台轮询。真实 Android 仍须核对 Main 在最后一次检查与 open 之间的原子授权、切号投影、取消和长流时延，模拟不能证明服务端没有执行已发操作。

## 附加只读调查

官方 83d6ef82 的 packages/local-runtime-v2 下 assets/agents/bunny/system-prompt.md 第 110–112、506、530 行起，src/application/session/bunny-background-reply-channel.ts 第 75、90–124 行。移动端对照 bunny-actions.mjs 的 quoteOf、coordinateTurn 和 send_to_user 校验，bunny-preview.mjs 的 createPreviewSendController 及 task/append。

|情况|实际边界|
|---|---|
|用户引用|官方 user-provided-context 可定位聊天、选区、Canvas 或附件，必要时按会话 ID 取全文。移动端 quote 仅 role=user/assistant 与清洗后 text，最多 16000 字符，组成 Quoted message JSON 和 Reply。没有同等定位能力。|
|问题已回答|官方 ask_user 属于反馈。移动端主聊 askId 对应 ask.status=answered、answeredAt、answer，任务 requestId 续答。问题状态回显不等于主动引用。|
|外部 IM|官方按 continuedFromTurnId 或 parentTurnId 查 ownerSessionId 下的 source 与 sourceContext/channelContext。同 platform、clientName、chatId、chatType、senderId、threadId 才能归并，sourceMessageId 不同则去引用。不是本地消息主键。|
|主 Agent 主动指定历史消息|官方提示 send_to_user 交付正文，所查路径未见任意本地历史回复目标。移动端 content 数组与 end_turn 也没有该字段。未来如需增加须独立校验本地会话归属和消息可见性。本轮不改引用协议、不加模型调用。|

## 修改清单和未验项

* dsh-go/tooling/android-node-probe 下 bunny-composer.mjs、bunny-actions.mjs、bunny-preview.mjs、bunny-mcp-android.mjs、test-bunny-v11-composer.mjs、test-bunny-mcp-chain-preview.py。
* dsh-go/runtime/minimax-bot-host 下 bunny-task-events.mjs、bunny-task-scheduler.mjs、bunny-task-scheduler.test.mjs、bunny-text-executor.mjs。
* docs/qa/v11-plugin-runtime.md 与 docs/HANDOFF.md。未改发布、工具运行时核心及其他组文件。未运行真实账号、生产服务、付费模型、真机、APK 或 C 组 UI 验收。

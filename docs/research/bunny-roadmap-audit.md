<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Bunny Android 开发进度与文档一致性审计（只读）

- 审计日期：2026-12-16
- 仓库：`Wzdhehe/minimax-bot-android`
- 分支：`feat/t-plugins`
- 审计基准 HEAD：`5358d54ff0ec784abd9c3886e1b8fc26a5621830`（本地与 `origin/feat/t-plugins` 一致）
- 审计方式：只读静态源码与既有文档/验证记录核对。**本轮未开发、未修改源码、未构建 APK、未运行任何测试、未调用真实模型、未消耗 API 额度。**
- 真相源：HEAD 导出到仓库外只读快照 `D:/mbotapp-audit-head`，**以下所有行号均以 HEAD 为准**。工作区并行未提交改动不计入本轮审计：`dsh-go/app/lib/bunny/bunny_home.dart`、`bunny_theme.dart`、`dsh-go/app/pubspec.yaml`、`dsh-go/app/test/bots/bunny_redesign_test.dart`，以及未跟踪的 `.zcode/`、`docs/research/flash-*.md`、`dsh-go/app/shaders/`。

## 1. 审计结论摘要

**一句话结论**：截至 `5358d54`，Bunny Android 是一个可运行的 **Preview 单主聊壳**（双模型选择、思考档位、Ask 卡、部分权限门控、文本交付物空间、单附件本地导入、ASR、主题/毛玻璃），不是 Roadmap 所述首批任务版；29 张任务卡无一达到「✅ 已实现且有验证证据」。

**主要断点**：

1. **P0 未修**：`test-bunny-preview.py:17` 仍使用 13 个模型连接、`:64` 100 对 `socketpair`、`:67` 取 87 个入口，超过原生 64 入口上限；`docs/BUNNY-ROADMAP.md:152` 已自述临时改为 64 入口/14 模型连接后才通过且改动未入仓。
2. **权限审批存在可绕过缺陷**：三档权限与删除/改名/移动审批确实接入了执行路径，但批准由自然语言前缀判定（`bunny-actions.mjs:174-179`），无请求 ID、目标版本、有效期、一次性原子消费与来源绑定；**已过期/已跳过的权限卡仍可回答并提交「允许」后执行**（`bunny-preview.mjs:252,265-273` 只拦 `answered`；`bunny_ask_card.dart:327-366` 对 skipped 仍显示「回答问题」）；`deliver_file` 同名覆盖不在敏感操作集合，不经审批（`bunny-actions.mjs:139,150-160`；`bunny-files.mjs:164-181`）。这与 `docs/HANDOFF.md:29`「跳过/超时不执行」矛盾。
3. **大小预算未打通**：Flutter 选择器宣称图片 ≤10MB（`bunny_home.dart:787`）、JS 上限 10MiB/16,000,000 字节、Kotlin 20MiB，但 Bunny 产品路径经 `bunny-text-executor.mjs:21` → `native-probe-client.mjs:16-31` → 原生 `node_probe.cpp:81`（请求 JSON >1MiB 即拒绝 `broker_request_invalid`），任何含 base64 图片或较长历史的请求都可能失败，10MiB 图片实际不可达。未见「原生按授权引用流式读取大媒体」实现。
4. **ZIP 总解压 32MiB 只声明未执行**：`MAX_ZIP_TOTAL_BYTES` 在 `bunny-attachments.mjs:12` 定义后全仓无引用；只执行了 200 项、单项 8MiB 上限。但 `BUNNY-ROADMAP.md:26` 与差异文档 `:94` 均写「解压总量 32 MiB」。
5. **独立任务全链缺失**：A1–A4 全未实现。无官方 Assignment 创建/查询调用，`/send` 拒绝 `spaceId`（`bunny-preview.mjs:250`），历史投影只含 `{id, role, text}` 无时间戳（`bunny-store-session.mjs:145-168`），工作模型仍是 `coordinate → work → await work` 同回合同步委派（`bunny-actions.mjs:538-588`），Flutter 无侧栏/任务列表/任务详情（`bunny_home.dart:1586-1608` 左上按钮直接打开交付物页）。
6. **文档总体诚实但局部过时/矛盾**：HANDOFF 与 Roadmap 多数地方明确写了「未构建/未验收/仅语法检查/未设备触发真实回合」，值得肯定；但存在上述审批乐观描述、ZIP 总量、`HANDOFF.md:14,22`「未构建或运行 App」与 `:35` 同日 APK 构建+模拟器安装运行记录并存、差异文档「无删除 op」相对 `62fe924` 已过时（其 `:4` 有 caveat）。

**不能混淆的证据边界**：`HANDOFF.md:201,217,232-235` 的「真实 MiniMax 文本/取消通过」属于旧 mbot 基线 `e9d0beb`，**不是 Bunny Preview**。Bunny Preview 的设备记录（`HANDOFF.md:35`）仅到 x86_64 模拟器安装、`am start`、`bot_ready`、截图；文档明确「未在设备上实际触发权限确认/删除操作或真实模型回合」，无 ARM64 真机、无真实供应商下用 Bunny Preview 的模型/附件/ASR 验证。

## 2. 证据分层与状态标签

| 层级 | 含义 | 本轮覆盖 |
|---|---|---|
| L1 代码存在 | 静态源码有入口/请求/Runtime 处理/原生能力/持久化路径 | 全部结论的主要依据 |
| L2 宿主模拟 | Node 单测/Flutter widget 测试/套接字夹具 | 仅核对文档中已有记录，**本轮未运行** |
| L3 Android 模拟器 | API35/x86_64 安装运行 | 仅 `HANDOFF.md:35` 记录（启动/截图），无功能验收 |
| L4 真实供应商 | 真实 MiniMax 模型/ASR/视频上传 | 仅旧 mbot `e9d0beb` 文本与取消；Bunny 无记录 |
| L5 ARM64 真机 | 手机实机 | 无 |

状态标签（全文严格使用）：

- **✅ 已实现且有验证证据**：功能完整且存在匹配范围的验证记录。
- **🟢 已实现但缺少设备验证**：代码路径完整，仅缺设备/真实供应商验证（本轮未采用此标签给任何未完整实现的项目，见各卡）。
- **🟡 部分实现**：有真实代码，但缺口明确。
- **🟠 只有界面或底层能力，尚未接通**：底层/界面存在，产品链路未接。
- **🔴 未实现**：无实现或仅文档计划。
- **⚠️ 存在缺陷或文档描述错误**：已实现部分存在严重缺陷或文档与实际不符。

> 本轮未运行测试与构建，因此任何条目都不升级为 ✅；文档中已有的宿主/Widget 测试记录在对应条目中注明来源，但不作为本轮独立复验。

## 3. Roadmap 任务卡状态总表（29 张）

路径缩写：`P/` = `dsh-go/tooling/android-node-probe/`；`H/` = `dsh-go/runtime/minimax-bot-host/`；`UI/` = `dsh-go/app/lib/bunny/`；`K/` = `dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/`；`A/` = `UI/bunny_attachments.dart`；`A/K` 见各行。

| 编号 | 状态 | 实际实现证据（HEAD 行号） | 缺口/说明 |
|---|---|---|---|
| P0 | 🔴 | `P/test-bunny-preview.py:17` 13 个 model id；`:64` 100 对 socketpair；`:67` `fds[:-total_models]` 得 87 入口；`BUNNY-ROADMAP.md:152` 自述临时修改未入仓 | 未修 socket/模型响应分配与按请求释放；无「新工具回合不耗尽假 FD」断言；Windows 仅语法检查（`HANDOFF.md:33`） |
| P1 | 🟡 | `P/bunny-actions.mjs:10-36` 12 个工具常量定义；`:544` 未注册工具抛 `unexpected_action`；`:551` 工作模型 `depth>0` 拒绝递归委派；`:582-588` 按角色/本轮附件/问候组装；`:424-426` `isGreetingOnly` | 无统一工具注册表（角色/输入/风险/可用条件/回填/失败码）；`bunny-preview.mjs:195-198` `state()` 不返回工具清单；设置页无可用工具只读页；无四协议（无工作模型/问候/普通/带 ZIP）请求清单的可执行契约测试记录 |
| P2 | ⚠️ | `P/bunny-actions.mjs:139-140` 6 个敏感操作+2 个破坏性；`:150-160` `permissionRequired` 三档分类；`:174-179` `permissionAnswerAllows` 前缀判定；`:204-216` 权限卡 allow/deny；`:428-447` `coordinate` 在模型调用前执行批准结果；`:561-569` 权限门+同回合同签名缓存；`bunny-preview.mjs:265-273` 回答写入新 run | 非结构化审批（无 requestId/规范化参数摘要/目标版本/有效期/一次性绑定/来源/持久化）；过期与 skipped 卡可「允许」执行（DEF-01）；自然语言前缀可被「不/否定」文本绕过（DEF-04）；`deliver_file` 同名覆盖不受控（DEF-02）；无过期/重复/并发/重启/改参/同名覆盖测试记录 |
| P3 | 🟡 | `P/bunny-actions.mjs:38-44` 16,000,000B/10MiB/50MiB/10MiB；`:323-335` `fitRequest` 仅按 16MB 从最早用户轮 splice；`:467-468` 完整 request 交 `client.stream`；`H/bunny-text-executor.mjs:21` → `H/native-probe-client.mjs:16-31` → `binding.open`；`P/src/main/cpp/node_probe.cpp:72-96`（`:81` >1MiB 拒绝）；`K/isolation/ModelRequestClient.kt:19-20,26` 64KiB/20MiB 与 async/cancel 未接线注释；`UI/bunny_home.dart:787` 标「最大 10MB」 | 各层阈值不统一且产品链路被原生 1MiB 截断；无原生授权引用流式读取大媒体；无 1MiB/10MiB 边界、超限、取消、真实模型识图验证（DEF-03） |
| U1 | 🔴 | `H/bunny-store-session.mjs:145-168` `history()` 只输出 `{id, role, text}`；`UI/bunny_home.dart:244-290` `_load` 以最新页整体覆盖 `messages`；`:292-313` `_loadOlder` 合并旧页 | 无 `createdAtMs`、无首条/跨日/5 分钟时间显示、无完整本地时间点按；刷新会丢已加载旧页；`H/bunny-text-executor.mjs:47,49-74` 只读最近 40 条且仅用户/助手文本对 |
| U2 | 🔴 | `UI/bunny_home.dart:1586,1608` 左上双横线 tooltip「交付物空间」直接 `_openLibrary()`；`:939-943` `_openLibrary` 推 `BunnyDeliverablesPage` | 无左抽屉/平板侧栏、无「Bunny 主聊/资料空间/任务对话」分区、无任务列表/详情、无空/长标题/多任务/未读状态分区 |
| A1 | 🔴 | `H/bunny-store-session.mjs:171-172` `enterMain(spaceId=null)` 单主会话；`P/bunny-preview.mjs:144-146` `createBunnyStoreSession` + `enterMain(null)`；`:250` `/send` 拒绝 `body.spaceId`；`bunny-actions.mjs` / `bunny-preview.mjs` / `UI/` 中 grep `assignment|/tasks|taskId|workspaceId` 无命中 | 无官方 Assignment 创建/独立 session/内部 Space/原话目标完成标准/模型快照/来源/幂等/重启找回；仅自建 `preview_messages`（`bunny-preview.mjs:82-84`）存 UI meta |
| A2 | 🔴 | `P/bunny-actions.mjs:550-558` `background_task` 在同一回合 `await work(run.worker, ..., 'worker', depth+1)`；`:588` `await work(run.model, ...)`；`H/bunny-text-executor.mjs:124` 单 `active` 槽 | 无独立调度/串行队列、无独立取消范围、无等待/追加/结算；主聊被工作模型耗时阻塞 |
| A3 | 🔴 | `P/bunny-preview.mjs:82-84,195-198` 仅 `preview_messages` 与固定 `state()` 字段；`:199-250` 路由仅 history/files/permission/stop/attachment/test/model/skip/send | 无任务事件表/事件读写接口/游标分页/派单/工具/审批/产物事件/两次同名调用区分 |
| A4 | 🔴 | 同 A1–A3；`P/bunny-preview.mjs:290-313` 无任务详情/审批路由；`UI/bunny_home.dart` 无任务卡/深链 | 无独立任务会话、来源、共享请求 ID/版本、跨视图审批、完成回传主聊、追加/停止/重试 |
| C1 | 🟡 | `P/bunny-actions.mjs:338-372` `executeAttachment`（`list_attachments` 最多 40 项含 path；`read_attachment` 仅本轮附件匹配否则 `attachment_not_found`；ZIP 最多 120 项/单条目 32000 字符；普通文本 32000 字符）；`:374-416` 交付物 CRUD；`P/bunny-files.mjs:324` 起 `handle` | 仅本轮附件与交付物文本；无通用授权下 read/grep/glob 查读写替换、无版本冲突校验、无任务范围/凭据保护；`deliver_file` 同名覆盖直接 `updateFileContent`（`bunny-files.mjs:172-176`） |
| C2 | 🔴 | 全仓 Bunny 无受限 JS 执行器/run_code/沙箱服务 | 无独立隔离 UID 解释器、无只读输入/输出暂存/时间内存输出限额/运行记录 |
| C3 | 🔴 | 无 | 无工作模型执行-读错-修复-复跑-发布链，无主助手 run_code 编排 |
| N1 | 🔴 | `UI/` 与 `bunny-preview.mjs` grep `Notification|AlarmManager|WorkManager|schedule|reminder` 无命中；`UI/bunny_settings.dart:` 仅 SnackBar `_notify`；旧 `notify/ChatNotifier.kt` 存在但未接 Bunny | 无 Bunny 六类事件、前后台判断、本地渠道、去重、点击路由、未读；`AndroidManifest.xml` 有权限声明不等于接通 |
| N2 | 🔴 | 同上无提醒/每日任务 UI 与 Runtime 路由 | 无时区/下次时间/动作/确认生效/编辑失效/暂停删除；权限审批 P2 亦未可靠 |
| N3 | 🔴 | 同上无进程存活定时触发/提醒与任务区分 | 无重入幂等、离线失败原因、模型任务手动确认 |
| D1 | 🔴 | `H/bunny-text-executor.mjs:47,76-82,89-98` 固定最近 40 条 + 当前请求；`P/bunny-actions.mjs:323-335` 仅 16MB 字节裁剪 | 无按会话/模型/effort 的 token 预算、无输出预留/系统提示/工具定义/附件扣除、无供应商用量校准、无 1M→小窗口重新预算 |
| D2 | 🔴 | 无摘要/压缩实现；`bunny-gap` 提及官方 `bunny-compaction-features` 未接 | 无增量摘要、来源范围、工具调用与返回不可拆、无后台压缩 |
| D3 | 🔴 | 无 | 无每会话摘要单写/截止序号版本校验/并发合并/失败保留旧摘要/可检索大输出优先移除 |
| H1 | 🔴 | `UI/bunny_files.dart:1111,1207,1427-1433` 仅交付物页按名称/内容搜索 | 无聊天历史全局/当前会话搜索、日期/任务/发言人/附件筛选、命中片段/定位/高亮/返回；`bunny_home.dart` 无搜索入口 |
| H2 | 🔴 | `UI/bunny_files.dart` 有文件删除但非聊天历史管理 | 无消息/附件/缓存占用分栏、「仅看上下文外」、逐条勾选/整回合选择/跨页固定清单/默认零选中 |
| H3 | 🔴 | 无聊天历史清理/确认页/派生摘要失效；交付物删除是另一套（`bunny-files.mjs` `deleteFile/deleteFolder`） | 无预览确认、引用清理、共享附件保留、幂等与空间统计 |
| B1 | 🟠 | `P/bunny-preview.mjs:74-76` 已实例化 `ArtifactLibraryService`、`BunnyWorklineService` 但产物未用；`bunny-files.mjs:80-82` 自建 `preview_folders/preview_files` | 无官方 library 索引接入/imported 标签/分类 Doc·Web·Image·Sheet·Link·File/按 sessionId 反查任务/迁移与旧文件兼容；文档已注明，需作为 B1 起点而非重复建表 |
| B2 | 🟡 | `UI/bunny_home.dart` 单附件槽；`:78-134` `uploadAttachment` 384KiB 分块；`A/bunny_attachments.dart:11-17` 限值；`:393-426` `ChannelBunnyVideoUploader`；`P/bunny-attachments.mjs:151-181` 分块落盘；`K/.../BunnyFileUploadPlugin.kt:23,95-101,133-169` 视频 ≤512MiB 上传 Files API 回 fileId；`P/bunny-actions.mjs:78-120` `fileOf` | 单条仅 1 附件（官方 4）；无原生 FD 导入/任务显式继承/分预算；各层大小不一致（DEF-03/DEF-05/DEF-06）；视频 ref 仅 `anthropic-messages` 且非 PDF 接受（`bunny-actions.mjs:103-110`），但 UI 对所有模型允许上传；ZIP 总量未执行（DEF-07）；path 分支不在 Flutter 预检 128MiB，仅 JS `begin` 拒绝（`bunny-attachments.mjs:155`） |
| B3 | 🟡 | `P/bunny-preview.mjs:147-165` 模型投影/默认 `MiniMax` effort 列表/窗口覆盖；`:228-239` 接受并保存 `contextWindow`；`UI/bunny_model_sheet.dart:150-154,164-172` effort 过滤排序、`:307` 只读显示「来自模型设置」；`P/bunny-actions.mjs` 双模型独立 effort 通过 run 传递 | UI `_confirm()` 不发送 `contextWindow`（`bunny-gap:96` 已注明）；无窗口编辑/有效性校验/目录变动处理/删模型后提示重选（只回 null）/任务模型校验；模型侧历史检索未做（压缩归 D1–D3） |
| B4 | 🔴 | Bunny 无工作账本/记忆表读写或注入路径 | 无约束/纠正/未决问题账本、无长期记忆默认关闭/查来源/改/忘 |
| B5 | 🟠 | `H/bunny-store-session.mjs:230-232` `createSpace/updateSpace/linkSession` 底层存在；`H/bunny-text-executor.mjs:49-74` 有 `bunnySpace` 归属 | 产品 HTTP 拒绝 `spaceId`（`bunny-preview.mjs:250`），无目标/摘要/项目/授权目录产品入口，无自动归档/对账；内部 Space 仅底层 |
| B6 | 🔴 | 无官方提示词组装/引用块/`send_to_user` 分段/网页工具/只读复核/技能/skill 声明能力 | 现有自定义工具与可见文本分段（`bunny-actions.mjs` `segments`）不等同 B6 |
| B7 | 🔴 | `dsh-go/app/lib/main.dart:38` `BUNNY_PREVIEW` 才进 `BunnyHome`，正式入口仍 `BotEntry`；无 `/new-bunny`、重置前快照/恢复/迁移演练 | 无新对话/快照/恢复/迁移；正式入口切换与 ARM64 未验；旧包数据迁移未决策 |


**汇总**：🟡 5 张（P1、P3、C1、B2、B3）；🟠 2 张（B1、B5）；⚠️ 1 张（P2）；🔴 21 张（P0、U1、U2、A1–A4、C2、C3、N1–N3、D1–D3、H1–H3、B4、B6、B7）；✅/🟢 0 张。

## 4. 重点审计逐项

### 4.1 官方工具实际注册与模型请求中的工具清单

- **工具定义是手工数组，不是统一注册表**：`P/bunny-actions.mjs:10-36` 定义 12 个工具：`ask_user`、`background_task`、`deliver_file`、`list_deliverables`、`rename_deliverable`、`move_deliverable`、`rename_folder`、`move_folder`、`delete_deliverable`、`delete_folder`、`list_attachments`、`read_attachment`。没有集中描述角色/输入/风险/可用条件/回填格式/失败码的注册表，也没有从同一注册表派生模型清单与设置页清单。
- **实际下发逻辑**：`P/bunny-actions.mjs:582` 仅当本轮 `files?.attachments?.items?.length` 为真才加入 `listAttachments/readAttachment`；`:583-587` `workerTools`（交付物 8 个 + 附件工具），`assistantTools = [ask, ...(run.worker ? [delegate] : []), ...(allowDeliverables ? workerTools : [])]`；`:424-426` `isGreetingOnly(latestUserText)` 为真时不下发交付物工具（防「hello」回放旧 `deliver_file`）；`:588` 以 `run.model` 调 `work(..., 'assistant', 0)`，工作模型在 `background_task` 内以 `'worker'` 执行并在 `depth>0` 拒绝进一步委派（`:551`）。`ask_user` 始终存在。
- **已具备的防线**：`:544` 对不在 `tools` 列表中的动作名抛 `unexpected_action`；`:344,416` 附件/交付物分支对非本工具抛 `unexpected_action`；`read_attachment` 只匹配本轮 `run.attachments` 否则 `attachment_not_found`（`:338-372`），跨轮附件 ID 不能读。`MAX_TOOL_STEPS=6`（`:41,539`），超限抛 `tool_loop_limit`。
- **缺口**：无工具注册表；`P/bunny-preview.mjs:195-198` `state()` 不暴露工具状态/不可用原因；`UI/bunny_settings.dart` 无「当前可用工具」只读页；无四协议请求序列化清单的契约测试记录（现有 `test-bunny-permission.mjs` 仅覆盖权限/删除，`HANDOFF.md:33`）。

### 4.2 权限三档是否真正影响执行

- **确实拦截执行**：`P/bunny-actions.mjs:150-160` `permissionRequired(mode,name,params)`：非敏感操作返回 null；`default` 拦截全部 6 个敏感操作；`auto` 仅拦截 `delete_deliverable/delete_folder` 与移动到 Trash/回收站/废纸篓/垃圾桶/.trash 路径的 `move_deliverable`；`bypassPermissions` 全部放行。拦截时不执行原工具，而是生成 `ask.permission = {action, params, risk}`（`:204-216` 确认卡选项 allow/deny），`/send` 把回答写入新 run 的 `permission` 对象（`P/bunny-preview.mjs:265-273`），`coordinate` 在下一回合模型调用前执行批准/拒绝（`bunny-actions.mjs:428-447`），拒绝返回 `permission_denied`；`:561-569` 同回合相同签名重试返回缓存结果不重复执行。
- **严重缺口**：
  1. 批准由 `permissionAnswerAllows(body.text)` 自然语言前缀决定（`:174-179`），不是结构化决定。
  2. 过期/跳过仍可执行：`P/bunny-preview.mjs:88-97` 60 秒后把 pending ask 元数据改 `skipped`，但 `:252` `/send` 仅拒绝 `ask.status === 'answered'`，遗留 `ask.permission` 仍被 `:265-273` 读取并凭新文本置 `allow`；`UI/bunny_ask_card.dart:327-366` 对 skipped 状态仍显示「回答问题」并可展开提交；`UI/bunny_home.dart:758-760` `_answerAsk` 照常发送 `{text, askId}`。
  3. `deliver_file` 及同名覆盖完全不受权限门控：`SENSITIVE_ACTIONS` 不含 `deliver_file`（`bunny-actions.mjs:139`），`bunny-files.mjs:164-181` `deliver` 同名直接 `updateFileContent`（`:172-176`），模型一次普通交付即可覆盖已有同名文件。
  4. 无 requestId/来源/目标版本/有效期/一次性原子消费/重启持久化；审批状态仅存在 preview_messages 的 ask meta，且 UI 直接 `/bunny/files` 操作文件绕过同一审批（`bunny-preview.mjs:200`，`bunny-files.mjs:324`）。
- 结论：三档权限**部分真实影响执行**，但 P2 安全目标未达成，属于必须优先修复的高风险缺陷（DEF-01/DEF-02/DEF-04）。

### 4.3 任务模型是否拥有独立会话、调度和取消能力

- **没有**。`P/bunny-actions.mjs:550-558` `background_task` 在当前模型工具循环内 `await work(run.worker, ..., 'worker', depth+1)`，同步阻塞主聊；`H/bunny-text-executor.mjs:124` `if (active || !allowed() || !entry) return ...` 单活动槽，`bunny-preview.mjs` `current` 单 run；唯一取消路径是宿主 `/bunny/stop` 调执行器 abort/stop 当前回合（`UI/bunny_home.dart:735-743`），无法只停工作模型任务。
- 无任务表、任务事件表、任务队列、任务取消/追加/结算，无任务级模型快照与来源；`/bunny/send` 明确拒绝 `body.role`、`body.spaceId`（`P/bunny-preview.mjs:250`）。
- 官方 store 已有能力与产品接入之间断层：`H/bunny-store-session.mjs:230-232` 的 `createSpace/updateSpace/linkSession` 仅底层；`H/bunny-workline-service.mjs`（文档 `bunny-gap` 提及）未在产品路由使用；`bunny-preview.mjs:74-76` 实例化 `ArtifactLibraryService`、`BunnyWorklineService` 但返回对象未被后续使用（B1/B5 的 🟠 依据）。

### 4.4 动态上下文压缩与历史检索

- **D1–D3 全未实现**。当前上下文仅两部分：`H/bunny-text-executor.mjs:47` `messages.list(sessionId, {limit:40})`，`:49-74` 仅收集同一 Space 内已完成的 user/assistant 文本对（不含工具、审批、任务事件、时间戳），`:89-98` `messages: input` 原样传给模型；`P/bunny-actions.mjs:323-335` `fitRequest` 仅在 JSON 字节 >16,000,000 时从最早 user 轮 `splice`，超限仍抛 `request_too_large`。无按 token 预算、无输出预留、无系统提示/工具定义/附件扣除、无供应商用量校准、无摘要/压缩/版本校验/恢复。
- **模型侧历史检索**：无工具向模型提供历史搜索（只有 `list_attachments` / `read_attachment` 的本轮附件范围，`bunny-actions.mjs:338-372`；`list_deliverables` 交付物清单 `:374-416`）。
- **用户侧历史检索**：无聊天搜索；`UI/bunny_files.dart` 的搜索仅限交付物名称/内容（`UI/bunny_files.dart:1111,1207,1427-1433`）。
- 副作用：因为上下文固定 40 条且无压缩，长会话早期约定会丢失；同时 1MiB 原生上限使长历史/大请求更容易整体失败（DEF-03）。

### 4.5 主聊天和任务对话的审批同步

- 无任务对话，因此 A4 的跨视图审批同步、共享 requestId/版本、主聊任务卡深链、完成回传等 **全部不存在**。现有审批仅单主聊 Ask 卡内完成：`bunny-actions.mjs:204-216` 生成卡片 → `bunny_home.dart:758-760` → `bunny-preview.mjs:250-282` → 下一 run 的 `coordinate` 执行。审批与 Ask 共用同一个 ask 槽，`ask.status` 只有 pending/answered/skipped，没有来源任务/版本/消费记录。

### 4.6 附件大小限制在 Flutter、JS、JNI、Kotlin 各层对照

| 层/位置 | 限制 | 实际作用 |
|---|---|---|
| Flutter 选择器/校验 `A/bunny_attachments.dart:11-17` | 图片 10MiB、视频 512MiB、文档 10MiB、文本内联 512KiB、视频失败内联回退 512KiB、缩略图 120KiB；`:338-378` 任意文件本地分支 path 不预检 128MiB（bytes 分支 `:363` 限 128MiB） | UI 提示「最大 10MB」等；path 分支超限依赖 JS 拒绝 |
| Flutter 聊天页 `UI/bunny_home.dart:787,801,1334` | 文案 10MB / 「仅保留在本地，不上传云端」/「仅本地 · 未上传云端」 | 文案与实际模型可见附件元数据/文本不一致（DEF-05） |
| JS 附件上传 `P/bunny-attachments.mjs:9-12,155,161-181` | 单文件 128MiB；分块 384KiB（Flutter 端 `UI/bunny_home.dart:78-134` 块 384KiB）；ZIP 200 项/单项 8MiB/总量常量 32MiB 未引用；finish 校验 received===size | 单文件/分块上限真实执行；ZIP 总量未执行（DEF-07） |
| JS 模型请求 `P/bunny-actions.mjs:38-44,78-120,323-335` | 请求 16,000,000B、单个图片 10MiB、视频 50MiB、文档 10MiB、分段文本 262144、动作参数 64000、工具步数 6 | `fileOf` 对本地附件多降级为 metadata + `unsupported_mime` 文本（`:232-240`）；内联 text ≤32000；PDF 在 openai-completions 拒绝；`mm_file://` ref 仅 `anthropic-messages` 且非 PDF 接受（`:103-110`）；base64 图受限 |
| 原生 JNI `P/src/main/cpp/node_probe.cpp:72-96` | `OpenModel` 参数 id ≤128 且第二参数 UTF-8 ≤1MiB（`:81`），否则 `broker_request_invalid`；并发 open 上限 4（`:77-79`） | **产品链路的实际瓶颈**：`H/bunny-text-executor.mjs:21` 用 `createNativeProbeClient`；`H/native-probe-client.mjs:16-31` → `acquireModelFd(..., request ? {providerId,modelId,request} : ...)` → `binding.open(id, JSON.stringify(payload))`；`bunny-actions.mjs:467-468` 把含 base64 的完整 request 传入；因此任何请求 JSON >1MiB 失败，10MiB 图片不可达（原始图约 <0.75MiB 即可能超），长会话也可能失败 |
| Kotlin `K/isolation/ModelRequestClient.kt:19-20,26,33-66` | 内联 64KiB、总 20MiB、inline 以上走 OPEN_FD；注释称生产 JNI async/cancel 尚未接线 | 公开上限 20MiB 与 JNI 实施 1MiB 不一致；`K/model/NativeModelBroker.kt:107-112` 与 `K/bot/NativeModelChannel.kt:161` 校验 ≤20MiB，但不绕过 C++ 1MiB |
| Kotlin 视频上传 `K/bot/BunnyFileUploadPlugin.kt:23,95-101,133-169` | 仅 mp4/mov/avi/mkv ≤512MiB 上传 MiniMax Files API，响应 ≤1,000,000 字符，只回 fileId | 与 Flutter 512MiB 匹配；但模型是否吃 `mm_file://` 取决于协议（仅 anthropic-messages） |
| 测试 `P/test-bunny-preview.py` | 未覆盖上述任何大小边界 | 无边界/超限/取消验证证据 |

### 4.7 本地通知和定时任务

- **N1–N3 全未实现**。`UI/` 与 `bunny-preview.mjs` 内无通知渠道、`AlarmManager`、`WorkManager`、调度/提醒相关引用（grep 无命中）；`UI/bunny_settings.dart` 的 `_notify` 只是 SnackBar。`AndroidManifest.xml` 声明了 `RECEIVE_BOOT_COMPLETED`、`POST_NOTIFICATIONS`，旧 `notify/ChatNotifier.kt` 有渠道、锁屏脱敏、点击处理（文档/源码存在），但未绑定 Bunny 身份/路由（`BUNNY-ROADMAP.md:111` 本身也要求重新绑定）。
- 无调度表/下一次 UTC 时间/原时区/下次时间展示/确认生效/编辑失效/幂等重入/离线失败原因。

### 4.8 ASR、模型设置、思考等级

- **ASR**：`UI/bunny_settings.dart:48-57` 独立 `bunny_asr` Key 存 `SecretStore`（`SecureSecretStore`），麦克风偏好 `bunny_asr_mic` 存 SharedPreferences；`:91-120` `BunnyAsr` 直接 POST `https://api.minimax.cn/v1/speech_to_text`，`model=asr-1.0`，`file=speech.wav`，不传 `stream`，发送超时 90s / 读体超时 20s，错误泛化不泄露 Key。`UI/bunny_home.dart:881-934` 停止录音后转写并插入草稿光标处，录音 ≤120s。API Key 不走 native broker（与模型 Key 边界不同，需如实记录）。无流式；`bunny-gap` 也写 `stream=true` SSE 未启用。无真实转写/设备验收记录。
- **模型设置**：`P/bunny-preview.mjs:147-165` `available` 由 descriptor 投影模型目录，内置 MiniMax 默认 context/output/efforts；`:167` `createProviderBroker({modelBroker: createNativeProbeClient(models)})`；`:223-225` `/bunny/test` 走 broker 测试四协议；`UI/bunny_home.dart:585-591` 设置页回调调用 `/test`（后端存在且 UI 已接，但无真实供应商下 Bunny 设备验证）。`UI/bunny_model_sheet.dart:111-173` 选择模型/effort；`:164-172` `_confirm()` 只回 `{role, providerId, modelId, effort?}` 不发 `contextWindow`，`:307` 仅只读显示「来自模型设置」。`P/bunny-preview.mjs:228-239` 后端实际接受并保存 `contextWindow` 覆盖（`MAX_CONTEXT_WINDOW=2_147_483_647`，`:87`），形成 UI 不可达。
- **思考等级**：`P/bunny-preview.mjs:23-47,150-156` 排序/过滤 effort（`reasoning===false` 返回空，默认 `low/medium/high/xhigh/max`）；`UI/bunny_model_sheet.dart:150-154` 过滤 `default` 并排序；`H/bunny-text-executor.mjs` 与 `bunny-actions.mjs` 分别用 assistant/task 的 model+effort 调 `client.stream`，双模型独立 effort 存在。缺：模型删除后显式提示重选（当前仅回 null，`bunny_model_sheet.dart:` 相关逻辑）、任务模型校验、窗口编辑与有效性校验。

### 4.9 资料空间与官方 ArtifactLibraryService 的差异

- **产品资料空间是自建表**：`P/bunny-files.mjs:80-82` 建 `preview_folders/preview_files`，`:164-181` `deliver` 写文本文件（同名更新），`:324` 起 `handle` 响应 `/bunny/files`。Flutter `UI/bunny_files.dart` 提供资料页/文件夹/查看器/删除/~/本地镜像 `DeviceBunnyDeliverablesMirror`（`:81`）。查看器只支持 Markdown/CSV–TSV/代码/JSON/TXT，图片/视频/音频/PDF 判 `unsupported`（`:216,229-244,805-844`，提示文案 `:841`）。
- **官方 ArtifactLibraryService 已实例化但未用**：`P/bunny-preview.mjs:74-76` 创建后没有把产物交给 library，也没有从 library 读；交付文件无 `imported` 标签、分类、单页 200 条、`sessionId` 反查任务会话、`/library` 语义或迁移兼容；差异文档 `bunny-gap:93` 已写明。B1 = 🟠。
- 差异文档 `:93` 末尾「无删除 op」相对 `62fe924` 过时：现在 `bunny-files.mjs` 有 `deleteFile/deleteFolder` 且工具 `delete_deliverable/delete_folder` 存在（`bunny-actions.mjs:10-36`）；但 `:4` 已有「以计划/交接为准」caveat。

### 4.10 Android 隔离、Key 安全和代码执行边界

- **Key 存储**：`K/bot/BotProviderStore.kt:29-33` 与 `K/bot/BotSettingsStore.kt:27-33` 用 AndroidKeyStore AES；`K/bot/BunnyFileUploadPlugin.kt:53-55` 原生注入 Authorization 只返回 `fileId`，`K/bot/BotProviderStore.kt:225-248` `BunnyFileUploadTarget` `toString=REDACTED`；`K/model/NativeProvider.kt:12,94` 响应含 `apiKey` 抛 `SENSITIVE_RESPONSE`；`K/model/NativeModelBroker.kt:26-33` 注释 host-only capability/no credentials。模型请求由 guest Node 经绑定 FD 交给宿主 Kotlin，宿主不把 Key 回给 guest（设计如此；设备未实测）。
- **代码执行边界**：没有任何受限 JS 执行器（C2）——当前 guest Node 内直接跑 `bunny-actions.mjs` 工具循环，但没有 `eval` 用户脚本；Roadmap「不要在持有数据库、模型 FD 或宿主桥的 Node 进程中直接 eval」的建议尚未落到新隔离服务。因此「有代码执行」属于未来能力，不能称已实现。
- **需要关注的风险点**：`ModelRequestClient.kt:26` 注释「Production JNI async/cancel wiring is not implemented by this client」与真实设备 Bunny 模型回合的取消/清理关系需设备确认（列入未确认事项）；`OpenModel` 1MiB 与 Kotlin 20MiB 不一致（DEF-03）；`/bunny/attachment` 请求体上限 20,000,000B（`bunny-preview.mjs:290-313`）与 JS 自行分块；socketpair 测试的 FD 上限问题（P0）本身也是隔离边界回归风险：工具回合新增连接可能耗尽假 FD，测试基础设施失效会掩盖真实回归。
- **未发现**：本轮未发现 Key 被写入日志/工具参数/通知/任务记录的路径；`fileOf` 未把本地绝对路径放入模型 metadata，只给虚拟 `/attachments/<id>/<name>`（`bunny-attachments.mjs:141-149`；`bunny-actions.mjs:232-240`）。但附件元数据/读出的文本会进入模型请求（见 DEF-05）。

### 4.11 UI 中已经出现但实际上不可用的功能/口径不符

| 位置 | 现象 | 实际 |
|---|---|---|
| `UI/bunny_home.dart:1586,1608` | 左上双横线 tooltip「交付物空间」 | 只打开交付物页，不是 Roadmap U2 抽屉/任务列表 |
| `UI/bunny_ask_card.dart:327-366` | skipped 状态仍有「回答问题」并发送 allow 文本 | 过期权限卡可执行（DEF-01） |
| `UI/bunny_home.dart:787` | 图片「最大 10MB」 | 原生 1MiB 请求上限下实际不可达（DEF-03） |
| `UI/bunny_home.dart:801,1334` | 「仅保留在本地，不上传云端」/「仅本地 · 未上传云端」 | 本地文件内容/元数据会经 `list_attachments/read_attachment` 进入模型请求（DEF-05） |
| `UI/bunny_model_sheet.dart:307` | 「来自模型设置」只读展示 contextWindow | 后端有覆盖参数但 UI 不能改（DEF-09）；非不可用但功能未接全 |
| `UI/bunny_home.dart:1728` | 未选模型显示「设置模型」按钮 | 确实可打开设置，可达；不是缺陷 |
| `UI/bunny_files.dart:838-841` | 图片/视频/PDF 等显示「该格式暂不支持应用内预览」 | 与实现一致，非假入口 |
| `UI/bunny_home.dart:881-912` | 麦克风录音转写 | 已接 ASR，但未真实供应商/设备验证；不显示为自动可用 |

## 5. 文档描述与实际实现对照表

| 文档位置 | 文档描述 | 实际（HEAD 证据） | 判定 |
|---|---|---|---|
| `HANDOFF.md:6,10,18` | H1–H3、A4、U2、N1、D1–D3、侧栏/时间戳/独立任务/代码执行/定时/通知尚未实现/验收 | 源码均无对应实现（见 §3、§4） | 基本准确 |
| `HANDOFF.md:14,22` | 图标/开屏阶段「未构建或运行 App」 | 同文件 `:34-35` 记录 `62fe924` 构建 x64 APK 264,596,235B、模拟器安装、`am start`、`bot_ready`、截图 | ⚠️ 矛盾：两段范围未注明（图标/开屏提交 vs 后续 62fe924），易被读成 Bunny Preview 从未构建运行 |
| `HANDOFF.md:29` | 三档权限「现按语义执行」；拦截复用 Ask 卡；「跳过/超时不执行」 | 三档与 6 操作拦截存在；但 60s 后 `ask` 置 `skipped` 后仍可发「允许」被 /send 接受（`bunny-preview.mjs:88-97,252,265-273`；`bunny_ask_card.dart:327-366`）；`deliver_file` 覆盖不受控 | ⚠️ 高估/错误，见 DEF-01/DEF-02 |
| `HANDOFF.md:29` | `bunny-actions.mjs`、`bunny-files.mjs` 增加删除工具、`/bunny/files` 接删除、本地镜像同步删除 | 工具/常量/路由/镜像类存在（`bunny-actions.mjs:10-36`；`bunny-files.mjs` `deleteFile/deleteFolder`；`bunny_files.dart:81`） | 基本准确（本轮未重跑删除流程/镜像同步） |
| `HANDOFF.md:32` | analyze 无问题、11 个 bots 文件 59 项通过、`bunny_redesign_test` 模糊层断言 | 本轮未运行，无法独立复验；测试存在但工作区该测试有未提交改动（不计入 HEAD） | 文档记录（未独立复验） |
| `HANDOFF.md:33` | `node --check` 通过；`test-bunny-permission.mjs` PASS；`run-bunny-device.py --preview --bundle-only` 通过；`test-bunny-preview.py` 仅语法检查、Linux 集成测试 Windows 未运行 | 与 `BUNNY-ROADMAP.md:152` 和 `test-bunny-preview.py:17,64,67` 一致；测试内容确实只覆盖权限/删除 | 准确，且明确边界 |
| `HANDOFF.md:35` | 模拟器 API35/x86_64 安装运行、`bot_ready`、截图；未在设备触发权限确认/删除/真实模型回合；无 ARM64 | 无相反证据；Bunny 设备证据仅 L3 启动级 | 准确（文档中罕见的诚实边界） |
| `HANDOFF.md:41` | 已复用官方 `ArtifactLibraryService`、`BunnyWorklineService` 初始化；文本交付物空间 | 两服务在 `bunny-preview.mjs:74-76` 被实例化但产物未用，产品交付物走自建 `preview_files` | 字面准确但易高估，实际 🟠（B1/B5） |
| `HANDOFF.md:199-235` | 真实 MiniMax 文本/取消/取消后继续通过（旧 mbot `e9d0beb` 基线） | 文档自身写明不是 Bunny Preview、非 ARM64；本轮未复核旧证据 | 准确但须与其他段落严格区分，不能算 Bunny 验证 |
| `BUNNY-ROADMAP.md:26` | 图片选择器 10MiB；JS 16,000,000B；Kotlin 20MiB；`OpenModel` 仍限 1MiB；ZIP 128MiB/200 项/单项 8MiB/总量 32MiB；附件清单/读出文本可能进模型请求 | 数值常量全部核对存在；但 ZIP 总量 32MiB 未执行（`bunny-attachments.mjs:12` 未引用）；未把「1MiB 原生 → Bunny 10MiB 图片不可达」写明为产品断点；「不能声称永不外发」与实际 UI 文案冲突 | ⚠️ 部分错误/表述不足（DEF-03/DEF-05/DEF-07） |
| `BUNNY-ROADMAP.md:49-57` | P1/P2/P3 为待做卡（注册表、结构化审批、字节预算） | 62fe924 已有部分：手工工具/未注册拒绝/三档/确认卡/同签名缓存、16MB trim/JS 常量、原生 probe 1MiB | 卡片目标本身未达成；但外部读者若只看卡会误以为相关代码从零开始（见 §8） |
| `BUNNY-ROADMAP.md:152` | 6a47829 31 项宿主单测；100 对 socket 减 13 模型连接后 87 入口超 64 首请求重置；临时 64 入口/14 模型连接后 Anthropic 场景通过；62fe924 权限脚本通过；临时改动未入仓，P0 待修 | 与源码一致（13 model_ids、100 socketpair、87 入口）；是否「31 项/Anthropic 通过」本轮未重跑 | 准确且边界清楚 |
| `T-Bunny-Start.md:11-27` | P1/P2 要求（统一注册表、设置页只读清单、结构化审批、过期拒绝、同名覆盖敏感） | 均为**要求/目标**，现状未达到（P1 无注册表/无设置页清单；P2 过期可执行、覆盖不受控） | 不是现状声明，但 HANDOFF:10「Windows 可直接做 P1/P2」未说明已有 62fe924 部分，易重复开工 |
| `bunny-gap:4,10,104-108` | 基线 0d52912；以最新计划/交接为准；宿主夹具与正式入口 `BotEntry` 边界 | 明确 caveat；`main.dart:38` 正式入口仍 `BotEntry` | 准确（有效防止过时基线误导） |
| `bunny-gap:9,24-27,29,43,44,80` | 无 Space 产品线、Assignments、记忆/压缩/检索、定时、附件单条 1 个、同步委派、模型仅 descriptor 投影 | 与本次静态核对一致 | 准确 |
| `bunny-gap:85,93` | 工具列表缺删除；无删除 op | `delete_deliverable/delete_folder` 已存在；`/bunny/files` 与 UI 删除已接入（62fe924） | 过时（有 :4 caveat 缓解） |
| `bunny-gap:93` | 交付物自建 preview_folders/preview_files、无任务反查/分类/导入、`ArtifactLibraryService` 未接 | 与 `bunny-files.mjs:80-82`、`bunny-preview.mjs:74-76` 一致 | 准确 |
| `bunny-gap:94` | 附件单条 1 个、384KiB 分块、128MiB、zip 200/8MiB/32MiB 总量、文本 32000、图片 10MB、视频 512MB、`mm_file://` 上传/失败 512KB 回退 | 除 ZIP 总量 32MiB 未执行外，其余与源码一致 | 大部分准确；总量错误（同 DEF-07） |
| `bunny-gap:95` | 三档/自然语言前缀/同名写入可能覆盖；门控为模拟 snapshot | 与 `bunny-actions.mjs:174-179`、`bunny-preview.mjs:86-97`、`bunny-files.mjs:172-176` 一致；且比 HANDOFF:29 准确 | 准确（与 HANDOFF:29 矛盾） |
| `bunny-gap:96` | `/bunny/model` 后端接受 `contextWindow`，UI `_confirm()` 不发 | 与 `bunny-preview.mjs:228-239`、`bunny_model_sheet.dart:164-172` 一致 | 准确 |
| `docs/feature-parity.md` | grep Bunny 无命中 | 无 Bunny 声明，不构成冲突；Bunny 以 ROADMAP/gap/HANDOFF 为准 | 说明 |
| `docs/HANDOFF.md:10` vs `BUNNY-ROADMAP.md:150` | HANDOFF：Windows 可直接做 P1/P2，P0 Linux 单列；ROADMAP §7：先并行 P0/P1/A1、P3、U1/U2 布局 | 两份入口的分工/先后顺序不一致 | ⚠️ 文档不一致（非代码缺陷，建议统一） |

## 6. 文档高估的功能

1. **审批安全（最严重）**：`HANDOFF.md:29` 写「跳过/超时不执行」「按语义执行」，实际过期/跳过权限卡仍可回答 allow 执行（DEF-01），`deliver_file` 同名覆盖不经审批（DEF-02）。差异文档 `:95` 反而更准确。
2. **ZIP 32MiB 总解压量**：`BUNNY-ROADMAP.md:26` 与 `bunny-gap:94` 宣称总量 32MiB，`MAX_ZIP_TOTAL_BYTES` 仅定义未引用（DEF-07）。
3. **10MiB 图片可用性**：`BUNNY-ROADMAP.md:26` 虽列出 `OpenModel` 1MiB，但未明确结论「Bunny 产品经 `createNativeProbeClient` → `binding.open`，因此任何 >1MiB 请求失败、10MiB 图片不可达、长历史也会提前撞墙」；`bunny_home.dart:787` 仍标「最大 10MB」（DEF-03）。
4. **本地附件隐私口径**：`bunny_home.dart:801,1334` 「仅保留在本地，不上传云端/未上传云端」；实际附件 metadata（含虚拟路径）与 `list_attachments/read_attachment` 返回的文本/zip 条目会进入模型请求（`bunny-actions.mjs:232-240,338-372`）。Roadmap:26 已提醒「不能声称文件内容永不外发」，但 UI 文案未改（DEF-05）。
5. **服务复用程度**：`HANDOFF.md:41` 「已复用 … `ArtifactLibraryService`、`BunnyWorklineService` 初始化」容易被读成资料空间/工作线已接通；实际仅实例化未用于产品路径（B1/B5 🟠）。
6. **视频上传通用性**：`bunny_home.dart` 所有模型都可上传 ≤512MiB 视频并得到 `mm_file://`，但 `bunny-actions.mjs:103-110` 仅 `anthropic-messages` 接收 `mm_file://` ref，其他协议在 /send 报错并泛化为 HTTP 409 `preview_unavailable`（DEF-06）。文档 `bunny-gap:94` 未点出协议限制。

## 7. 文档遗漏的已完成功能

以下能力在源码中存在且有 Flutter/Node 测试记录或 `HANDOFF` 历史段提及，但 `BUNNY-ROADMAP.md` 的 §2 现状表/任务卡基线未完整列出，容易在后续排期中重复实现：

1. **模型目录投影与内置 MiniMax 默认值**：`P/bunny-preview.mjs:147-165` 的 `projectNativeCatalog` 投影、`contextWindow` 覆盖保存（`:228-239`）、默认 `low/medium/high/xhigh/max` 与 `reasoning===false` 清空、`sortEfforts`（`:23-47`）；Flutter `bunny_model_sheet.dart:150-154` 排序过滤。
2. **四协议 provider 测试入口**：`P/bunny-preview.mjs:167,223-225` 经 `createProviderBroker({modelBroker: createNativeProbeClient(models)})` 接 `/bunny/test`；`UI/bunny_home.dart:585-591` 设置页调用。
3. **交付物本地镜像与删除同步**：`UI/bunny_files.dart:81` `DeviceBunnyDeliverablesMirror`；`HANDOFF.md:30` 仅一句带过，Roadmap §2 未列。
4. **交付物页功能面**：搜索、类型筛选、排序、文件夹增删改移、代码/JSON/Markdown/CSV–TSV 表格预览、删除确认、地址复制（`UI/bunny_files.dart:216,229-244,805-844,1111,1207,1427-1433`；差异文档 :93 有提）。
5. **Ask 卡细节**：60 秒倒计时、skipped 相对时间、权限盾牌、allow/deny 本地化为「允许/拒绝」(`bunny_ask_card.dart:17,68-79,201-204,306-366`)；权限选项文案「仅本次允许/不执行此操作」(`:78-79`)。
6. **本地附件分块 loopback 上传与虚拟路径**：Flutter 384KiB 分块（`bunny_home.dart:78-134`），JS `begin/chunk/finish/cancel`（`bunny-attachments.mjs:151-181`），`metaOf` 返回虚拟 `/attachments/<id>/<name>`（`:141-149`），`preview_attachments` 表（`:133-136`）。
7. **四协议 payload 序列化与附件降级**：`P/bunny-actions.mjs:78-120` `fileOf`（PDF 在 openai-completions 拒绝、`mm_file://` 仅 anthropic-messages 非 PDF、内联文本/图 base64）、`:244-320` payload 组装。
8. **三档权限/删除工具/同名覆盖风险**：Roadmap §2 有描述，但任务卡表未反映「62fe924 已有部分，缺的是结构化与覆盖门控」。
9. **主题/毛玻璃/气泡固定 36 间距/兔子图标与开屏资源**：`HANDOFF.md:24-31` 有记录，Roadmap §2 只写「开屏与入口 Preview 已有…无需重复开发」，可补一句指向 HANDOFF。

## 8. 重复或过时任务卡

| 问题 | 详情 | 建议 |
|---|---|---|
| 过时描述 | `bunny-gap:85`「工具列表缺删除」、`:93`「无删除 op」 | 更新为 62fe924 已加 `delete_deliverable/delete_folder`；保留 :4 caveat |
| 卡片未反映已有部分，易重复实现 | P2 未列已有三档/6 操作/确认卡/同签名缓存；P3 未列已有 16MB trim/JS 常量/原生 probe 1MiB；C1 未列已有本轮附件 list/read/zip/交付物 CRUD；B2 未列已有 384KiB 分块/原生视频上传；B3 未列已有 effort 排序/只读窗口/后端 `contextWindow` 参数 | 在卡内加「已有/待补」现状列或先更新 §2 表，避免并行开发者重写 |
| 入口顺序冲突 | `HANDOFF.md:10` 说 Windows 直接做 P1/P2；`ROADMAP.md:150` 分工先并行 P0/P1/A1、P3、U1/U2 布局 | 以 ROADMAP §7 为排期主表，HANDOFF 更新为「先读 Roadmap 分工」；或明确 P1/P2 可先动但 P0 必须并行修复 |
| B6 与 C3 重叠 | `ROADMAP.md:135` B6 含「`run_code` 编排已授权工具」；`:57` C3 主助手可用 `run_code` 编排已授权工具 | 规定 C3 交付 `run_code` 宿主编排，B6 只管官方提示词/工具一致性/只读复核/技能；避免两卡各做一套 |
| P1 与 B6 重叠 | P1 工具注册表/清单 vs B6「按已接能力组装官方提示词、引用块、工具清单一致」 | 指定 P1 为唯一工具注册表来源，B6 消费它；否则 B6 再建一套 |
| B3 与 D1–D3 边界 | B3 原文提及压缩与历史检索；Roadmap 已把压缩提前 D1–D3 并写「用户检索与清理见 H1–H3，压缩见 D1–D3」 | 保留；建议 B3 删除「模型侧历史检索」模糊表述或明确依赖 D1（预算/检索接口）后再做 |
| 文档内部不一致 | `HANDOFF.md:14,22` 与 `:35`；`HANDOFF.md:29` 与 `bunny-gap:95` 审批结论 | 在下一阶段更新 HANDOFF 时合并澄清（本轮按要求未改现有文档） |

## 9. 潜在缺陷及严重程度

> 严重程度：高 = 安全/数据完整性/主链不可用；中高 = 审批可靠性；中 = 功能错误/误导风险；低 = 体验/可维护性。本轮未运行任何复现，以下为静态代码证据推断。

| 编号 | 严重度 | 缺陷 | 证据（HEAD 行号） | 影响 | 建议 |
|---|---|---|---|---|---|
| DEF-01 | 高 | 已过期/已跳过（skipped）的权限卡仍可回答「允许」并执行 | `P/bunny-preview.mjs:88-97`（60s pending → skipped）；`:252`（/send 仅拦 answered）；`:265-273`（读取 `ask.permission` 并以新文本决定 `allow`）；`UI/bunny_ask_card.dart:327-366`（skipped 仍显示「回答问题」并提交）；`UI/bunny_home.dart:758-760`（`_answerAsk` 照常发送） | 用户以为超时/跳过即安全，实际可被后续任何回答（含模型/UI 误触）授权执行删除/移动等操作；违反 P2 与 `HANDOFF.md:29` | 服务端为权限请求建立独立、持久、一次性的结构化待决记录；skipped/expired/answered 一律拒绝再授权；过期只能由模型重新发起新请求；skipped 卡仅允许作为普通补充信息或直接禁用；补回归测试 |
| DEF-02 | 高 | `deliver_file` 同名覆盖不经审批；资料页操作无版本/审批一致性 | `P/bunny-actions.mjs:139`（`SENSITIVE_ACTIONS` 不含 deliver_file）；`:150-151`（非敏感直接 null）；`P/bunny-files.mjs:164-181`（`deliver` 同名 `updateFileContent`，`:172-176`）；`:324` 起 handle；`P/bunny-preview.mjs:200` `/files` 直接处理 | 模型普通交付即可静默覆盖同名交付物，绕过三档权限；用户无法察觉内容被替换 | 同名覆盖纳入敏感/版本校验；执行前校验 base version/hash，不匹配则返回冲突；覆盖动作走同一结构化审批；把 `deliver_file` 的覆盖路径补进 `permissionRequired` 与回归测试 |
| DEF-03 | 高 | 模型请求字节上限各层不一致，产品链路被原生 1MiB 截断；10MiB 图片/长请求不可用 | `P/src/main/cpp/node_probe.cpp:72-96`（`:81` >1MiB 拒绝）；`H/bunny-text-executor.mjs:21` → `H/native-probe-client.mjs:16-31`（`binding.open`）；`P/bunny-actions.mjs:467-468`（完整 request 含 base64 交 stream）；`UI/bunny_home.dart:787`（10MB 文案）；`A/bunny_attachments.dart:11`（10MiB）；`P/bunny-actions.mjs:38,42`（16,000,000B/10MiB）；`K/isolation/ModelRequestClient.kt:19-20`（64KiB/20MiB）；`H/model-sdk-fetch.mjs:7`（1MiB，另一路） | 图片稍大、或多轮历史累积、或 ZIP 读文本后请求超 1MiB，回合即失败（`broker_request_invalid`），且 UI 承诺 10MB；测试未覆盖 | P3 统一预算常量与错误码；短期 UI 改为真实可用上限并给出明确超限提示；实现原生授权引用流式读取（不重复复制 base64）；添加 1MiB 两侧、10MiB、超限、取消与图片特有内容识别验证 |
| DEF-04 | 中高 | 审批非结构化、可被自然语言前缀绕过；无 requestId/来源/规范化参数/目标版本/有效期/一次性原子消费/持久化；仅同回合签名缓存 | `P/bunny-actions.mjs:174-179`（`permissionAnswerAllows` 前缀）；`:204-216`（卡片 options allow/deny）；`:428-447`（下回合执行）；`:561-569`（同签名缓存仅同回合内存） | 含否定或混合文本可能被错误判为允许/拒绝；重复点击、并发、跨轮/重启、改目标无法验证；UI 回传文本可任意构造 | P2 改造：服务端保存待决操作（callId、规范化参数摘要、目标版本、来源任务、有效期），UI 仅回 `{requestId, decision, version}`；消费原子且持久；旧卡/缺字段一律拒绝；测试覆盖允许一次、拒绝、超时、重复、并发、换目标、重启、已停止、结果不确定 |
| DEF-05 | 中 | 本地附件 UI 文案「仅本地 · 未上传云端」与实际模型可见内容不一致 | `UI/bunny_home.dart:801,1334`；`P/bunny-actions.mjs:78-120`（本地附件 metadata 进入请求）；`:232-240`（`<attachment ... reason="unsupported_mime">` + Local path 文本）；`:338-372`（`list_attachments/read_attachment` 返回 path/文本/zip 内容）；`bunny-attachments.mjs:141-149`（虚拟 path） | 用户误以为文件内容绝不外发；实际清单/路径/可读文本会发给模型 | 改文案为「原文件不上传 MiniMax 视频/文件上传服务；模型可获取附件清单并按需读取文本内容（见隐私说明）」；或限制自动降级文本；文档口径与 UI 同步 |
| DEF-06 | 中 | 所有模型可上传视频并得到 `mm_file://`，但仅 `anthropic-messages` 接受该 ref；失败被泛化为 HTTP 409 `preview_unavailable` | `P/bunny-actions.mjs:103-110`（ref 仅 anthropic-messages 且非 PDF）；`UI/bunny_home.dart:834-859`（任意模型上传/≤512KiB 回退）；`P/bunny-preview.mjs:267`（`unsupported_file`）、`:313`（统一 409 `preview_unavailable`） | 非 anthropic 协议模型下视频必定失败且用户只看到通用错误；浪费上传流量 | 上传前按模型协议能力提示/禁用；错误带可读原因；补跨协议视频矩阵测试 |
| DEF-07 | 中 | ZIP 总解压 32MiB 仅定义未执行；文档却宣称已限制 | `P/bunny-attachments.mjs:12`（常量）；全仓 grep 仅定义处出现；`:57-97`（`zipDirectory` 仅检查 count/单项 8MiB）；`:103-131`（`readZipEntry` 单条 inflate 上限 8MiB）；`BUNNY-ROADMAP.md:26`、`bunny-gap:94` | 恶意或大 ZIP 多项累计可超过声称的 32MiB 预算，内存/CPU 消耗超预期 | 在 `zipDirectory` 累计未压缩总量并在超 32MiB 抛错；补累计总量测试；同步文档 |
| DEF-08 | 中 | P0 测试基础设施失效：13 模型连接+100 对 socketpair → 87 入口超 64 上限；Windows 仅语法检查；无新工具回合 FD 用例 | `P/test-bunny-preview.py:17,64,67`；`BUNNY-ROADMAP.md:152`；`HANDOFF.md:33`；`P/src/main/cpp/node_probe.cpp:77-79`（active opens 上限 4 与入口模型分配相关，行号以原生源码为准） | 唯一集成脚本在 Linux 原版不能跑通，工具/权限/FD 回归无端到端保护；新增工具可能耗尽假 FD 而未被发现 | 按 Roadmap P0 修 socket/响应分配与按请求释放连接，保留 64 上限与原断言；加「新工具回合不耗尽假 FD」用例；CI 在 Linux 实际运行 |
| DEF-09 | 低 | 模型窗口只读、后端 `contextWindow` 参数 UI 不可达；删模型无显式重选引导 | `UI/bunny_model_sheet.dart:164-172,307`；`P/bunny-preview.mjs:228-239`；`bunny-gap:96` 已注明 | 用户无法修正窗口，预算相关后续（D1）缺输入 | B3 补窗口编辑与校验、删模型后提示重选；补 widget 测试 |
| DEF-10 | 中 | 刷新/轮询后分页状态被覆盖；消息无时间戳、历史投影无 createdAt，无法跨日定位 | `UI/bunny_home.dart:244-290`（`_load` 覆盖 messages/nextCursor）、`:292-313`（`_loadOlder`）、`:315-343`（`_poll` 完成后 `_load`）；`H/bunny-store-session.mjs:145-168`（只返 id/role/text） | 长会话加载旧页后一次刷新即丢失旧页；无法区分跨日消息；U1/H1 基础缺失 | U1 透传 `createdAtMs`、按游标去重合并、保留已加载旧页；补 1,000 条混合消息/跨日/翻页/切后台测试 |
| DEF-11 | 低 | 附件 path 分支不在 Flutter 预检 128MiB，仅服务端 begin 拒绝 | `A/bunny_attachments.dart:338-378`（path 分支无大小校验，bytes 分支 `:363` 有）；`P/bunny-attachments.mjs:155`（`begin` 校验 ≤128MiB 抛 `file_too_large`） | 超大文件经 loopback 分块传输后在 begin 即被拒，浪费一次交互但不会写入；错误呈现路径未测试 | 选择后本地预检大小；补失败文案与测试 |

> 说明：`K/isolation/ModelRequestClient.kt:26`「Production JNI async/cancel wiring is not implemented by this client」与真实设备 Bunny 模型回合取消/清理的关系尚未确认，列入 §11 而非已确认缺陷。

## 10. 建议调整后的开发顺序与依赖关系

现状：P0–P3、U1–U2、A1–A4、C1–C3、N1–N3、D1–D3、H1–H3 均未完成；既有部分实现（P1/P2/P3/C1/B2/B3）。建议把「安全与测试地基」放在新功能之前：

1. **P0（立即，独立于其他卡）**：修复 `test-bunny-preview.py` 连接分配与按请求释放，保留 64 连接上限与原断言，补新工具回合 FD 用例，并在 Linux CI 实跑。没有可执行端到端测试，P1/P2 的后续改动都不可信。
2. **P1 + P2 安全整改（立即，先于任何任务/通知/码执行）**：
   - P1：唯一工具注册表（角色、输入 schema、风险、可用条件、回填、失败码）→ 派生模型请求工具清单 + 设置页只读清单 + 四协议契约测试。
   - P2：结构化审批（请求 ID、来源、callId、规范化参数摘要、目标版本、有效期、持久一次性原子消费），封堵 DEF-01（过期/跳过）、DEF-02（`deliver_file` 覆盖）、DEF-04（前缀解析）；普通 Ask 补答保留；旧卡缺字段拒绝。补允许一次/拒绝/超时/重复/并发/重启/改参/同名覆盖/普通 Ask 补答回归。
   - 同时修正 DEF-07（ZIP 总量）与 DEF-05（文案），属小改动。
3. **P3 对齐现实上限**：短期把 UI 图片/视频承诺、错误提示与 1MiB 实际限制对齐（DEF-03/DEF-06），并确保超限错误可读；再实现原生授权引用流式读取大媒体，按 Roadmap 验收「1MiB 两侧、10MiB 图片边界、超限、取消；模型说出图片特有信息」。P3 依赖真实供应商与设备，可在 P1/P2 之后并行于任务链。
4. **U1 先做（可与 P1/P2 并行但不改 `bunny-actions.mjs` 冲突文件）**：`createdAtMs` 透传、分页合并/去重、时间戳显示。U1 是 U2、A3/A4 深链、H1 的基础。
5. **首批任务链 A1 → A2 → A3 → U2 → A4**（按 Roadmap 依赖）：
   - A1 创建官方 Assignment/独立 session/内部 Space/目标完成标准/模型快照/幂等（依赖 P0 稳定集成测试；可复用官方 store 能力，避免新建同名任务库）。
   - A2 独立调度/串行/独立取消/追加/结算（依赖 A1）。
   - A3 任务事件表+游标分页（依赖 A1、P1）。
   - U2 侧栏/任务列表/详情只读（依赖 A3 契约；保留现有资料页与草稿/滚动位置）。
   - A4 跨视图审批/追加/停止/完成回传/深链（依赖 A2、A3、P2、U2）。
6. **D1 → D2 → D3**：D1 可独立先行（预算模型/用量校准，按会话/模型/effort，不再只靠 40 条）；A1 确定会话身份后接 D2/D3。D2/D3 需工具调用与返回不可拆、摘要版本/并发/失败回滚；注意「不能把摘要当审批证据」。
7. **P2 后并行**：C1（通用读/查/写/替换 + 版本冲突，依赖 P1、P2）、N2（提醒/每日任务，依赖 A1、P2）。
8. **A3 后**：N1（六类本地通知/前后台/去重/深链，依赖 A3；复用 `ChatNotifier.kt` 重新绑定 Bunny）。
9. **C2 → C3**：C2 受限 JS 执行器（A3、C1；独立隔离 UID、只读输入/输出暂存/超时/内存/输出限额/运行记录，勿在持有 DB/模型 FD/宿主桥的 Node 进程 eval）；C3 执行-读错-修复-复跑-发布（依赖 A4、C2）。
10. **N3**（依赖 A2、N1、N2）与 **H1–H3**：H1 可随 U1 做（本地搜索，禁止把查询发给模型）；H2/H3 依赖 D1–D3 上下文来源记录；H3 删除需校验版本/状态/引用，摘要先失效再重建。
11. **后续对齐 B 系**：B1（official library 接入，消费型重构，先兼容旧 `preview_files` 与镜像）→ B5（Space 目标/摘要/项目/授权目录/自动归档；可复用 H 层 `createSpace/updateSpace/linkSession`）→ B2（4 附件、原生 FD 导入、任务显式继承、分预算）→ B3（窗口编辑/删模型重选/协议能力矩阵）→ B4（工作账本/长期记忆默认关闭/查来源改忘）→ B6（官方提示词/引用块/`send_to_user` 分段/只读复核/技能；消费 P1 注册表，与 C3 划清边界）→ B7（新对话/重置快照/恢复/迁移演练；正式入口切换与 ARM64 最后单独决策）。
12. **文档同步（仅建议，本轮不改）**：更新 `bunny-gap` 过时删除/tool 清单；修正 ZIP 32MiB 口径；澄清 `HANDOFF.md:14,22` 与 `:35` 构建范围；在 Roadmap 任务卡中标注 62fe924 已有部分并按「只补缺口」修订；统一 `HANDOFF.md:10` 与 Roadmap §7 的入口顺序；把 §7 遗漏能力补入基线。

**关键依赖图（文字）**：
`P0` → 可信测试；`P1` → `P2` → (`C1`, `N2`, `A4`)；`A1` → `A2` → `A3`；`A1+P1` → `A3` → (`U2`, `N1`, `C2`)；`A2+A3+P2+U2` → `A4`；`A4+C2` → `C3`；`D1` → (`D2` → `D3`) → `H2/H3`；`A2+N1+N2` → `N3`；`U1` → (`U2`, `H1`)；`P3` 依赖 P1/P2 回归保护但可并行。

## 11. 尚无法确认事项

1. **未运行验证**：本轮未运行任何 Node/Flutter/Python 测试、未构建 APK、未启动模拟器、未调用真实供应商。所有「测试通过」仅转述文档记录（HANDOFF:32-33 等），未独立复验；工作区并行未提交改动可能影响当前本地工作树表现，本轮结论只对 HEAD `5358d54` 有效。
2. **Bunny Preview 设备级能力**：文档只到 install/am start/`bot_ready` 截图；未触发真实模型、权限确认、删除、附件、ASR、通知、UI 自动化；ARM64 真机完全未验。
3. **`ModelRequestClient.kt:26` 注释**：「Production JNI async/cancel wiring is not implemented by this client」是否影响 Bunny 真实模型回合的取消/资源清理，需设备 + 真实供应商验证；本轮只确认注释存在与 `OpenModel` 1MiB 限制。
4. **真实供应商下 1MiB 失败的实际边界**：静态推断任何 >1MiB 请求 JSON 会 `broker_request_invalid`；但「原始图片多大开始超」「长会话多少条开始超」「不同协议 payload 大小差异」需实测（可用无费用合成请求边界测试，但本轮未跑）。
5. **ASR 真实转写与网络错误表现**：仅静态确认端点/模型/超时/错误泛化，未验证真实录音转写、断网/超时/超大音频行为；独立 Key 存 `SecretStore` 的具体实现映射未逐行核对安全属性（仅确认 `SecureSecretStore`）。
6. **`DeviceBunnyDeliverablesMirror` 同步**：类存在、文档称删除同步，未在设备验证目录权限/失败处理/大文件表现。
7. **门控策略**：Preview 使用模拟 snapshot（`bunny-preview.mjs` 与 `bunny-gap:95` 说明），未验证真实 App 签名/Apollo/官方账号策略下的行为；`enabled=()=>!closed&&!signal.aborted` 之类的 Preview 回调需在正式入口切换时重审。
8. **官方 787f87a 之后的能力**：本轮未审计超过该基线（v0.8.5）的官方新能力；差异文档/官方缓存仅作参考，未重新拉取官方仓库树。
9. **旧 mbot `e9d0beb` 真实设备证据**：仅按文档引用，未独立复核旧日志/记录；明确不归给 Bunny Preview。
10. **部分行号范围**：报告中对长函数使用起止行号概括（如 `bunny-actions.mjs:78-120`、`bunny-preview.mjs:290-313`），结论以对应函数体与关键断言为准；工作区未提交改动（`bunny_home.dart` 等）不在范围。
11. **`K/bot/NativeModelChannel.kt:161`、`K/bot/NativeModelRequestHost.kt:88,95,124` 等 20MiB 校验路径**是否全部被 Bunny 使用、是否有第二套模型调用绕过 `node_probe.cpp`，本轮只确认 `bunny-text-executor.mjs:21` → `native-probe-client.mjs:16-31` → `binding.open` 主路径；`bot-runtime-start.mjs:95` 亦使用同客户端，其他旧路径未逐一展开。

## 12. 附：本轮实际核查范围与未执行项

**已核查（只读 L1 + 文档核对）**：

- 文档：`docs/HANDOFF.md`（重点前 270 行及与 Bunny/真实模型相关段）、`docs/BUNNY-ROADMAP.md` 全文、`docs/handoff/T-Bunny-Start.md` 全文、`docs/research/bunny-gap-mobile-vs-official.md` 关键段、`docs/DEVELOPMENT.md`、`docs/sandbox.md`、`dsh-go/AGENTS.md`、`docs/feature-parity.md`（无 Bunny 命中）。
- JS/Runtime：`P/bunny-preview.mjs`、`P/bunny-actions.mjs`、`P/bunny-files.mjs`、`P/bunny-attachments.mjs`、`H/bunny-text-executor.mjs`、`H/bunny-store-session.mjs`、`H/native-probe-client.mjs`、`H/model-sdk-fetch.mjs`、`P/test-bunny-preview.py`、`P/test-bunny-permission.mjs` 相关断言（以文档/源码核对为主）。
- Flutter：`dsh-go/app/lib/main.dart`、`UI/bunny_home.dart`、`UI/bunny_ask_card.dart`、`UI/bunny_model_sheet.dart`、`UI/bunny_files.dart`、`UI/bunny_settings.dart`、`UI/bunny_attachments.dart`、`UI/bunny_theme.dart` 相关引用。
- 原生/Kotlin：`P/src/main/cpp/node_probe.cpp`、`K/isolation/ModelRequestClient.kt`、`K/model/NativeModelBroker.kt`、`K/model/NativeProvider.kt`、`K/bot/BotProviderStore.kt`、`K/bot/BotSettingsStore.kt`、`K/bot/BunnyFileUploadPlugin.kt`、`K/bot/NativeModelChannel.kt`、`K/bot/NativeModelRequestHost.kt`、`AndroidManifest.xml`、旧 `notify/ChatNotifier.kt` 存在性与未接状态。
- 子代理只读辅助：3 个只读探索子代理分别汇总文档声明/行号、官方 787f87a 功能面、移动端已实现功能面；关键结论已由主代理逐条读取 HEAD 文件复核；1 个原生链路子代理超时取消，其结论未采用，原生部分由主代理直接核对源码。

**未执行**：

- 未运行 `node --check`、`test-bunny-permission.mjs`、`test-bunny-preview.py`、`run-bunny-device.py`；未运行 `flutter analyze` 或任何 `flutter test`；未构建 APK；未启动模拟器/真机；未使用真实 Key/真实模型/真实 ASR。
- 未修改任何现有文件；仅新增本报告 `docs/research/bunny-roadmap-audit.md`。

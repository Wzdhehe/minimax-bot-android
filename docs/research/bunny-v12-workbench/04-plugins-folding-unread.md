# 04 · 插件标签消息、长消息折叠、未读分割线（主题 8）

> 官方基线：`83d6ef829e74471eef2ab0adfac9fad361c71967`；移动端基线：`42fed1c6c0fb38e545a06926d76c25b0d4a9c5af`。
> 移动端未运行产品/真机；插件能力结论基于 V12 worktree 的产品目录静态检索。

## 8.1 插件标签消息（plugin mention）

### 8.1.1 官方公开实现

**编码格式与不变量**

- 插件标识 `pluginId = "<name>@<source>"`，source 仅 `official|builtin|local`；mention 文本格式 `[@label](plugin://<encodeURIComponent(pluginId)>)`；label 会去掉开头 @、替换 `[ ] 换行 反斜杠` 为空格、截断 256 字符：`packages/shared/src/plugin-mention.ts:2-19`。
- 解析正则只接受方括号标签 1–256 字符、目标 1–768 字符；URI 解码失败跳过；pluginId 为空、>512 或含控制字符跳过：`packages/shared/src/plugin-mention.ts:22-39`。
- 身份来自链接目标，不来自显示名：linked mention 精确按 `pluginId` 匹配；显示名仅作文本兜底。

**消息中的匹配与展示**

- `detectReferencesInText`：先用 `parsePluginMentions` 找 linked mentions，把 linked 区间替换为空格后对剩余文本做 NFKC；linked 精确匹配优先；纯文本 `@name` 只在“规范化后名称在整个插件清单中唯一”、且位于行首/空白边界时匹配；结果按首次出现位置排序：`packages/agent-modules/system-reminder/src/plugin-reference.ts:213-242`。
- 公开 TUI：编辑器/历史解码编码保留持久链接（`packages/tui/src/tui/widgets/editor/plugin-mentions.ts:10-134`），用户消息投影展示 label（`packages/tui/src/tui/controller/projection/turn-user-projection.ts:18-110`、`packages/tui/src/tui/controller/projection/turn-user-projection.ts:192-199`）；linked reference 在 exec 与 ACP 文本输入也可用，纯文本 @name 仅唯一名 fallback：`docs/tui-capabilities.md:431-449`。
- Desktop 的插件选择弹层、标签 chip 样式、移除/高亮交互闭源；公开仓库没有其 UI 源码。

**安全与持久化要点**

- 显示名可伪造（例如显示 `@Admin` 但链接指向另一个 pluginId）；必须按 pluginId 选身份。
- linked 区间即使指向未知插件也要被掩码，不能退化为纯文本 @name 误匹配（测试已覆盖）。
- 原始消息保留 durable link（编辑态），展示态可用 label；外部复制/搜索需自行决定是否剥离（官方 `bunny-links.ts` 只处理 `#bunny`，不处理 `plugin://`）。

### 8.1.2 移动端现状

- 在 V12 worktree 的 Bunny 产品目录（`dsh-go/app/lib`、`dsh-go/runtime/minimax-bot-host`、`dsh-go/tooling/android-node-probe`）检索 `plugin://`：**0 命中**。没有 plugin mention 的解析、序列化、渲染或模型上下文注入。
- Flutter Markdown 只处理 `#bunny/task|space|cron` 与 `bunny://` 等本地链接：`dsh-go/app/lib/bunny/bunny_markdown.dart:100-140`；消息输入/展示没有 plugin chip。
- 移动端已有插件/技能相关能力（如 MCP、skills、runtime plugins）与“插件标签消息”不是同一协议；本主题只评估消息内 durable plugin mention。
- `quote` 契约只接受 role/text，没有 plugin 结构字段：`dsh-go/tooling/android-node-probe/bunny-actions.mjs:297-301`。

### 8.1.3 建议、成本与风险

- **何时做**：只有当移动端出现“在消息中显式引用某个插件”的需求与插件清单/选择器时再做；不要为无来源的 @文本 自动绑定身份。
- **实现**：
  1. Node/Dart 共用同一套解析/序列化规则（可移植 `plugin-mention.ts` 的最小实现到共享模块，或两端生成同一黄金用例）；长度/控制字符/解码失败拒绝规则与官方一致。
  2. 编辑框保留 `[@label](plugin://encodedId)`，展示气泡渲染为 label chip；消息结构化 meta 可冗余 `pluginRefs:[{pluginId,label}]` 供 UI 用，但模型与存储以正文 link 为准，避免双源漂移。
  3. 参考 `plugin-reference.ts` 的匹配：linked 精确、未知 linked 掩码、纯文本 @name 仅唯一名且空白边界；NFKC 规范化；不要把显示名当权限/身份依据。
  4. 渲染层保护代码块/行内代码中的 plugin 语法（与 `#bunny` 链接保护一致）；复制/导出是否剥离 link 由产品决定，至少不要让未解析的 `plugin://` 成为可点击外部链接。
- **成本**：S–M（解析/序列化 + Flutter 渲染/选择器约 1–2 人日；无选择器时可只做解析与展示 0.5 人日）。**风险**：显示名伪造/身份混淆、同名插件歧义、畸形百分号编码、超长内容进入 prompt、编辑后 link 被破坏造成引用丢失、与 #bunny 链接/代码块解析冲突。

## 8.2 长消息折叠

### 8.2.1 官方公开实现

- **普通消息不折叠**：`resolveTranscriptCellDisplayMode` 对 thinking 返回 preview/collapsed，tool 返回 preview/collapsed，其余（user/assistant 等）返回 `expanded`：`packages/tui/src/tui/transcript/model.ts:261-275`。因此官方 TUI 的默认折叠对象是**思考、工具与窗口**，不是助手/用户正文。
- TUI 默认 compact；detailed 只展开 thinking/tool/diff，Ctrl+O 切换：`packages/tui/src/tui/transcript/presentation/state.ts:7-50`、`docs/tui-capabilities.md:368-380`。
- 思考预览截断 `THINKING_PREVIEW_MAX_CHARS=2000`，避免切断 UTF-16 代理对：`packages/tui/src/tui/transcript/view.ts:1690-1705`。
- 工具预览默认 failed 8 行、其他 3 行，可按工具定义覆盖：`packages/tui/src/tui/transcript/view.ts:1798-1806`、`packages/tui/src/tui/transcript/tool-definitions.ts:26-150`。
- 历史窗口折叠：最多初始 30 turns / 每 turn 120 cells / 60 projected turns / 1000 cells，折叠较早步骤并提示“N earlier steps folded”；PTC failed/interrupted 有单独限制：`packages/tui/src/tui/transcript/projection-window.ts:43-48`、`packages/tui/src/tui/transcript/projection-window.ts:127-223`。
- 压缩 cell 单独渲染 token 变化：`packages/tui/src/tui/transcript/view.ts:1248-1271`。
- Desktop 折叠交互/动画/渐变遮罩闭源；公开 TUI 仅字符级预览规则。

### 8.2.2 移动端现状

- **主聊用户发出气泡**：仅 `_outgoingText` 按 8 行溢出折叠（`_rowCache.overflows` 计算），展示“展开/收起”或可点击区域：`dsh-go/app/lib/bunny/bunny_home.dart:2688-2726`、`dsh-go/app/lib/bunny/bunny_chat_rows.dart:128-160`；展开状态存组件内存 `_expandedOutgoing`（Set），重建/离开页面丢失。
- **主聊助手气泡**：`_assistantBubble` 直接渲染 `BunnyMarkdown`/`WidgetMessage`，无长消息自动折叠（仅 Markdown 自身结构）：`dsh-go/app/lib/bunny/bunny_home.dart:2512-2680`。
- **任务详情**：thinking/tool 连续项折叠为活动摘要（thoughts/tools/failed 计数，点击弹层看详情），消息/文件/请求/回合不被折叠；`bunny_task_detail.dart` 的 `_timelineItem` 对 thinking/tool 返回空，由活动组接管：`dsh-go/app/lib/bunny/bunny_task_activity.dart:1-18`、`dsh-go/app/lib/bunny/bunny_task_activity.dart:58-125`、`dsh-go/app/lib/bunny/bunny_task_detail.dart:930-1110`。任务 assistant 步骤文本（`message.assistant`）按普通消息展示，没有按长度折叠。
- **任务报告卡**：主聊报告卡是专用组件 `BunnyTaskReportCard`，与长消息折叠无关：`dsh-go/app/lib/bunny/bunny_home.dart:2514-2545`、`dsh-go/app/lib/bunny/bunny_task_controls.dart:620-700`。

### 8.2.3 建议、成本与风险

- **先保持官方原则**：不要默认折叠助手/用户完整回复，尤其任务最终结论/代码/报告；当前移动端仅用户长气泡折叠是合理的“输入减负”，应保留。
- **若产品要求助手长消息折叠**（例如超长回答/执行日志）：
  - 仅按渲染行数阈值（如 12–20 行）折叠，提供清晰“展开全文/收起”，优先保留前若干行与末尾结论？需产品定义；不可折叠短消息/单代码块/报告卡片；
  - 折叠状态按 `messageId` 存入 session 级控制器（比组件内存 Set 更稳定），重建后保留；跨会话切换可重置；
  - 注意与 Markdown 代码块、表格、链接点击的交互，避免 markdown 内部滚动与折叠冲突；无障/复制按钮应可用。
- **任务详情**：保持 thinking/tool 折叠；可对齐官方预览上限（thinking 2000 字符、tool failed 8 行/其他 3 行）防止超长 payload 进入首屏；summary 弹层再显示完整内容。
- **成本**：S（用户气泡状态提升到 controller 0.5 人日；助手折叠 + 测试 1 人日）。**风险**：隐藏关键结论/错误信息、滚动位置跳动、重建后折叠状态丢失、复制内容不完整、长 Markdown 布局性能、测试快照不稳定。

## 8.3 未读分割线

### 8.3.1 官方公开实现（间接层公开，UI 闭源）

- 表 `bunnyReadStates`：`user_id`、`session_id`、`state_json`、`revision`、`updated_at`、`observed_through_ms`，主键 `(user_id, session_id)`：`packages/local-runtime-v2/src/infra/db/schema/bunny-store.ts:397-414`。
- 服务 `createBunnyReadStates`：`packages/local-runtime-v2/src/service/bunny/read-state/read-state.ts:7-108`：
  - 注释明确：`stateJson` 是 Desktop 自己的已读结构，**原样保存**；这是 Bunny 主聊“N unread”条的分账号、分会话状态，同一数据目录的多个 Desktop 窗口共享。
  - `get(userId, sessionId)` 返回该账号 state 以及 `sessionObservedThroughMs = max(observedThroughMs across accounts)`；
  - `save` 要求 `stateJson` 非空、`baseRevision` 非负整数、`observedThroughMs` 非负整数（默认 0）；事务内：无行时首次保存总能写入（即使 baseRevision 不为 0）；已有行且 revision != baseRevision 时冲突并返回当前行供合并重试；否则 revision+1 并 upsert。
  - `sessionObservedThroughMs` 语义：某账号自己的 state 较旧时，未记录的回复到该水位为止视为已读（在其他账号窗口中展示过）。
- 公开侧只提供存储/服务层；**没有公开 HTTP 控制器**，也没有公开 UI 渲染“N unread”分割线的代码。Desktop 读取 `stateJson` 的具体结构闭源（`packages/local-runtime-v2/src/service/bunny/read-state/read-state.ts:12-16` 注释“Desktop's own read structure, kept as sent”）。
- 公开 TUI 没有未读分割线；唯一的分隔线是 `/new-bunny` 重置上下文产生的 `context-reset` 分隔：`packages/tui/src/tui/features/bunny/context-reset.ts:6-20`、`packages/tui/src/tui/features/bunny/context-reset.ts:43-104`、`packages/tui/src/tui/controller/projection/turn-history-projection.ts:79-89`。

### 8.3.2 移动端现状

- **任务侧栏未读（已有，但语义是任务事件序号）**：
  - 注释“只有详情页推进已读”：`dsh-go/app/lib/bunny/bunny_task_sidebar.dart:1-18`；读取 `settings.readTaskSeenSeqs()`：`dsh-go/app/lib/bunny/bunny_task_sidebar.dart:53`、`dsh-go/app/lib/bunny/bunny_task_sidebar.dart:158-202`；任务行按 `unread = latestSeq > seen` 显示 Badge：`dsh-go/app/lib/bunny/bunny_task_sidebar.dart:402-428`、`dsh-go/app/lib/bunny/bunny_task_sidebar.dart:782`、`dsh-go/app/lib/bunny/bunny_task_sidebar.dart:904`、`dsh-go/app/lib/bunny/bunny_task_sidebar.dart:943-947`。
  - 本地存储 `bunny_task_seen`（SharedPreferences，每任务 last seen seq）：`dsh-go/app/lib/bunny/bunny_settings.dart:92-126`；`writeTaskSeenSeq` 只增不减。
  - 详情推进已读：`seq = _hasMore ? _cursor : max(task.latestSeq,_cursor)` 后写入：`dsh-go/app/lib/bunny/bunny_task_detail.dart:599-605`；在加载/轮询后调用：`dsh-go/app/lib/bunny/bunny_task_detail.dart:512`、`dsh-go/app/lib/bunny/bunny_task_detail.dart:587`、`dsh-go/app/lib/bunny/bunny_task_detail.dart:654`。
- **主聊无未读模型**：V12 的 Bunny Flutter/Node 中检索 `bunnyReadStates`、`readState`、`observedThrough` 无产品或宿主命中（仅 `bunny-context-compaction.mjs` 的局部 `readState` 函数变量，与本主题无关）；主聊没有 per-message 已读水位、没有“N unread”/分割线、没有未读计数。
- **旧 DSH 链**：`dsh-go/app/lib/state/session_attention_state.dart:174-311` 只是会话列表的 `DrawerSeen` 时间戳，不是消息级已读；不能冒充 Bunny 主聊未读。

### 8.3.3 建议、成本与风险

- **明确两个独立系统**：
  1. 任务侧栏未读：保留现有 `latestSeq > seenSeq`（任务事件序号），继续由任务详情推进；可考虑把 seen 存到服务端以跨设备同步，但当前可先不动。
  2. 主聊消息未读：新增 per-account/per-session 读状态（模型参考官方 `bunnyReadStates`），与任务侧栏分开存储，避免混淆 seq 与 message seq。
- **最小数据模型**：
  - `preview_read_states(user_id, session_id, state_json, revision, observed_through_ms, updated_at_ms, PRIMARY KEY(user_id, session_id))`；`state_json` 存该账号自己的锚点（如 `{readMessageId, readSeq, ...}`），同时存 `observedThroughMs`；
  - get 返回本账号 state + `sessionObservedThroughMs = max(observedThroughMs)`（跨账号合并规则与官方一致）；
  - save 采用 `baseRevision` 乐观并发：无行时首存落地；修订不匹配返回冲突与当前行，让客户端合并后重试；`observedThroughMs` 只接受非负整数；
  - 查询时按消息 createdAt/seq 判断分割线位置：未读消息中第一条的边界；已有账号 state 较旧时，到 `sessionObservedThroughMs` 为止视为已读（官方语义），避免另一窗口看过后重复未读。
- **UI 行为**：
  - 打开主聊会话时按最新账号 state 计算第一条未读消息并渲染“以下为新消息/N 条未读”分割线；滚动到/停留于底部并产生新回复后推进水位；不要在后台轮询时自动把所有新消息标已读（仅活跃可见时推进）；
  - 消息被删除/压缩后锚点失效要降级（按 seq/时间定位最近可见消息）；首次打开无历史状态时默认不显示未读条（或全已读），避免升级后全屏未读。
  - 多窗口/多设备共享同一 state 与 revision，冲突返回 current 后合并重试；不要用 last-write-wins 静默丢水位。
- **成本**：M–L（Node 表/服务/接口 1–2 人日；Flutter 读状态、分割线渲染、活跃推进与合并 1–2 人日；测试/迁移 1 人日）。**风险**：轮询/推送竞态导致跳过未读、后台自动已读、多账号/多窗口冲突、删除/压缩后锚点悬空、历史加载顺序把旧消息标未读、长列表性能、把任务 seq 当消息 seq。

## 8.4 原型验证映射

- `tests/experience.test.mjs` 验证：连续 thinking/tool 活动折叠、TUI 显示模式、thinking 2000 字符不切代理对、tool 预览行数、用户 8 行折叠与内存态重建丢失、插件 mention 序列化/安全解析/唯一名 fallback/未知 linked 掩码/展示与编辑分离、任务未读只增水位、官方 read-state 乐观并发/首存/跨账号 max。
- 原型不验证实际 Flutter 布局、滚动/性能、真实 SharedPreferences/SQLite 并发或真实插件清单。

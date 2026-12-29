# V16 · 给 Codex B 的交接（DSH Go 与主聊增量同步）

## 0. 交接对象与边界

- 基线：`Wzdhehe/minimax-bot-android`，`origin/fix/v15-combined @ 2335517184bbb50ae05b49c20772f4c023c64792`
- 本分支：`qa/v16-dsh`（工作树 `/workspace/v16/dsh`）；本分支**只新增**研究文档与离线夹具：
  - `docs/research/v16-dsh/`
  - `dsh-go/tooling/bunny-reliability/v16-dsh/`
- 产品代码、既有测试断言、锁文件、CI/签名/上游 pin 均未改；未合入联合分支、未建 PR、未发布 APK。
- 本文件所在分支是独立研究分支；请在自己的任务分支上应用后续修改，不要直接把研究分支当产品分支合并。

## 1. 先读什么

按顺序：
1. `docs/research/v16-dsh/SUMMARY.md`（一页结论，先看边界和 P0/P1/P2）
2. `docs/research/v16-dsh/CALL_CHAIN.md`（Bunny 真实调用链与行号）
3. `docs/research/v16-dsh/UPSTREAM_COMPARE.md`（上游/本仓保留路径/Bunny 三路对照）
4. `docs/research/v16-dsh/SCENARIOS.md` 与 `raw/v16-results.json`（16 场景与原始计数）
5. 复跑夹具（见第 5 节）。

## 2. 已核实的事实（按证据强度）

**源码证据（固定基线行号）**
- `BUNNY_PREVIEW` 为真时入口 `BunnyHome()`（`dsh-go/app/lib/main.dart:38`）；`bunny_home.dart` 不导入 `package:dsh_client`。
- `BunnyClient.call` 走本地 HTTP `/bunny/$action`（`bunny_home.dart:88,187-202`）；`_load` 先 `state`（`:1155`），默认 `refreshInbox: true`（`:1128,1323-1326`）；桥接上限 20 页/600 行（`:84-85,1173-1195`）。
- `_poll` 在 `active == null`、turn 不匹配、`active.progress > _progressCount` 时触发 `_load(reconnect:false)`（`:1407-1419`）。
- `_refreshTaskInbox` 检测 `mainSessionId` 变化时只 `_resetReferences(sessionChanged: true)` + `_segment++` + picker clear（`:1478-1481`）；`_resetReferences` 不清 `messages`、`nextCursor`、`draft`（`:2764-2776`）。
- `mergeBunnyLatest` 保留 anchor 之前旧前缀、latest 覆盖同 ID；无 anchor 直接替换；`mergeBunnyOlder` 只按 ID 去重、不排序不补洞（`bunny_timeline.dart:100-154`）。
- `_ChatHistoryIndex` 每次构建遍历全部消息并生成 timeline marks（`bunny_chat_rows.dart:6-25`）；主聊列表懒构建可见行。
- `bunny-store-session.mjs:157-185` 只导出展示字段，过滤非 user/assistant、kind 非空、空文本；校验 limit 1..100、before 与 hasMore/nextCursor。
- `_submitSteering` 校验 `accepted/requestId/id/sessionId/withdraw status`，仅草稿仍等于原文时清空，失败重试在 target/text 相同时复用 requestId（`bunny_main_steering.dart:15-80`）。
- 上游 `ccch1mneyyy/dsh-Go @ 8d197d8a...` 三个 DSH 文件与本仓同属 typed `DshEvent` + `session/page` / `watch` + `ChatTranscript` 路径；上游更长（+277/+236/+665 行），且 `ChatState.loadOlder` 有 `_dropEchoed(page.events)`，本仓对应版本没有该调用。

**实测（离线夹具，合成数据）**
- 无变化刷新：动作期 1 state + 1 inbox，18,931 字节，2 次解析，合并扫描 241 行，索引扫描 90 行；已加载仍 90。
- 仅 activity/read 变化 3 次 progress：3 请求、362 字节、0 state、0 索引扫描。
- 纯 progress 递增 5 次：5 progress → 5 state + 5 inbox，15 请求、95,675 字节、150 条水合、450 行索引扫描；已加载仍 90。
- 断线新增 620 条：20 页/600 行桥接，动作期 22 请求、146,475 字节；已加载 600、DB 1,820、30 行只是移出视图且可再取回。
- 旧页修改/删除在最新窗口之外保持陈旧（幽灵行）；掉序旧页漏 1 行且游标越过；切号同 ID 时 60 条 A 旧前缀 + 30 条 B 新窗口 = 90 条混合；切号不同 ID 时靠 3 页桥接替换旧 90 条。
- 延迟响应 generation 丢弃生效，但旧响应仍解析（3 state + 1 history，62,211 字节）。
- 草稿普通重载不清空；引导回执失败重试复用 requestId，成功且原文未变才清空；用户编辑中保留新草稿。

**推断/未覆盖（不要当实测）**
- 未运行 Flutter/Dart、Android 真机、WebView、帧率/功耗测试。
- 未直接导入完整 `bunny-preview.mjs`（缺 `node_modules/re2js`）；服务端除真实 `bunny-store-session.mjs` 外按源码行号建模，不是生产字节级复刻。
- 真实工具目录大小、真实网络延迟、后台生命周期切换时序、真实账号切换行为未测；不要把合成 state 约 11,800 字节的固定元数据当成生产精确值。

## 3. 建议 Codex B 做的最小修改（按优先级）

### P0-1：切号原子清理与归属校验（先修）

目标文件：`dsh-go/app/lib/bunny/bunny_home.dart`（必要时 `bunny_timeline.dart` / server `bunny-preview.mjs`）。

- 在 `_refreshTaskInbox` 检测到 `_mainSession != null && _mainSession != session` 时，先原子清空：`messages = const []`、`nextCursor = null`、`_history = null`、`_pivot = null`、`_unread.clear()`、未读/定位/选择状态；再 `_resetReferences(sessionChanged:true)` + `_segment++` + picker clear，然后才允许应用新 state。注意当前 `setState(() => _segment++)` 没有处理消息列表。
- 草稿与账号归属：当前 `_resetReferences` 不清草稿，若产品希望“切换账号不带走 A 草稿”，按 session/account 分离草稿存储或在切换时清空；若产品希望保留输入框体验，需要明确仅同一账号重载保留，不能把 A 草稿发给 B。请结合产品交互决策；至少在测试中固定行为。
- 给所有异步读（state/history/locate/inbox）加 session 归属校验：响应回来时若 `mainSessionId` 已变化或 generation/epoch 过期，丢弃而不是合并；避免旧账号响应在新账号界面落地。
- 验收：同 ID/不同 ID 两个切号场景的结果都不包含旧账号行、`nextCursor` 来自新会话、未读不跨号；所有已加载行可由新会话重新取回。

### P0-2：旧页连续性与缺口校验

目标文件：`bunny_home.dart`（`_fetchOlder` / `_locate`）、`bunny_timeline.dart`（`mergeBunnyOlder`）。

- 现状：`mergeBunnyOlder` 只按 ID 去重，返回 `[...fresh, ...current]`，不验证顺序与缺口；`_fetchOlder` 直接采用 `page['nextCursor']`。掉序/漏行会永久漏消息。
- 最小安全改法：让合并返回/检测连续性（例如页内 ID 与当前边界必须按预期方向衔接、无未解释的缺口、nextCursor 不得在缺口未解决时越过）；若服务端能提供明确 `prevCursor`/`seq` 或 `hasMore`，优先使用。发现缺口时先重试同一 cursor 或回退完整 state，而不是静默前进。
- 注意不要破坏现有 `bunny_scrolling_test.dart` / `bunny_timeline_test.dart` 的既有断言（不能修改原断言；新增测试文件覆盖新语义）。
- 目标：掉序重复页不重复显示、漏行不会被游标越过、非单调输入能被修正或明确拒绝并恢复。

### P1-1：游标增量（先 HTTP，不要先长连接）

目标：在保留现有路由兼容性的前提下减少“progress 递增 → 完整 state + inbox”的放大。

建议最小协议（可命名/调整，但语义保持）：
- `GET /bunny/state` 与 `GET /bunny/progress` 返回一个服务端版本/游标字段（例如 `historyVersion` 或 `cursor`；必须能标识会话与本窗口状态；不要复用 `before` 历史游标的语义而不说明）。
- 新增可选 `POST /bunny/delta { since: <version>, sessionId? }`：返回
  - 追加/更新的展示行（保持 `bunny-store-session.history` 的 display-only 投影与安全校验）；
  - 明确删除/隐藏的 ID（tombstone）或“旧消息修改/删除不可见”的说明（若没有版本化行，至少返回 `requiresRefresh`）；
  - 轻量 `active`、`terminal`、task report 签名（或让客户端分开读 inbox）；
  - 新版本号；当 `since` 过期、跨页、跨会话或检测到缺口时返回可识别的 `refreshRequired`，客户端回退 `/bunny/state`。
- `/progress` 携带相同版本号；`_poll` 发现 progress 递增但版本未变时，只更新 activity/widgetDraft/read，不触发完整 state；版本变化才走 delta。
- 将 `task/inbox` 与 `_load` 解耦：不要让每次 state 重载默认附带 inbox；若需要任务报告，作为独立轮询或 delta 的轻量字段。现有 `_refreshTaskInbox` 已有自己节奏（4/8/16/30 秒），避免两套轮询互相放大。
- 何时必须完整刷新：冷启动、切号、游标失效/版本跳跃、断线超过增量窗口、检测到缺口、旧消息修改/删除且协议未提供 tombstone、从后台恢复且版本不匹配。
- 何时复用本地：无变化、仅 activity/read/草稿编辑、同一版本下的本地引导回执、已在本地的同 ID 新消息（仅当无 tombstone/版本变化）。
- 防线：所有 delta 结果也走 generation + session 校验；保留 `/state` 为唯一冷启动/兜底入口，不允许新端点失败导致白屏。

### P1-2：旧消息修改/删除可见性

- 当前最新 30 条窗口之外的修改/删除不可见；若产品需要跨窗口实时一致，delta 必须带变更/删除事件（或版本化行）；否则至少在进入可见区域/拉旧页/回前台时校验并刷新受影响窗口。
- 不要把“最新页没有某 ID”当成删除：桥接上限/分页窗口会合法地缺少旧行（`disconnect_600`、`cap_recovery_proof`）。只有显式 tombstone 或完整快照的差异才能删除。

### P2：传输与后台策略（不要盲加长连接）

- 先保持现有 HTTP 轮询 + 游标增量；不优先引入 WebSocket/SSE。理由：
  - 本地事件（乐观消息、草稿、引导回执）几乎零网络，已能覆盖交互即时性；
  - 游标增量每次只传变化行 + 小元数据，仍可复用现有 loopback 鉴权与超时/重试逻辑；
  - 常驻长连接要处理重连、鉴权、顺序、后台冻结/唤醒、代理与耗电，当前没有真机帧率/功耗证据证明值得。
- 仅当在真实 Android 设备上测出轮询唤醒/流量/耗电是瓶颈，或增量按小时级高频时，再评估 SSE/WebSocket；无论哪种，都要保留低频完整刷新兜底与可见性恢复校验。

## 4. 建议新增测试（不要改既有断言）

新增测试文件/夹具，至少覆盖：
1. 切号同 ID 与不同 ID：切换后 loaded messages 全属于新会话；旧 `nextCursor` 不保留；旧未读/引用清空；新 state 正常加载。
2. 切号时旧账号延迟响应返回：generation/session 检查丢弃，不污染新账号。
3. `mergeBunnyOlder` 掉序/重复/缺口：不重复、不静默越洞；缺口触发重试/回退。
4. 桥接 600 行上限：被移出视图的旧行仍在服务端并可再取回；不能把缺页当删除。
5. progress 仅 activity/read 变化：不发 state；progress 递增但版本未变：在增量协议接入后不发完整 state。
6. 旧页修改/删除：若协议支持 tombstone/版本则更新；否则明确保持“已知陈旧”的产品行为并有提示/刷新策略，不能当新数据。
7. 草稿：普通重载/拉旧页/report 重载保留；发送期间用户继续编辑保留新草稿；切号明确草稿归属策略。
8. 引导回执：409/不匹配不误清草稿；重试复用 requestId；成功且原文未变才清空；撤回状态校验。
9. 增量回退：delta 过期/跨会话/缺口 → 回退 state 后仍能恢复；服务端旧路由仍兼容。

## 5. 复现与原始数据

```bash
cd /workspace/v16/dsh
node dsh-go/tooling/bunny-reliability/v16-dsh/run.mjs \
  --root /workspace/v16/dsh \
  --seed 20261230 --warmup 1 --repeats 5 \
  --out docs/research/v16-dsh/raw/v16-results.json
```

- 运行环境：Node v22.19.0、`node:sqlite`（会打印 ExperimentalWarning，属预期）。
- 原始 JSON 字段：`result`（动作断言结果）、`workload`（`loadedRows` / `dbTotal` / `rendered`）、`timingMs`、`metrics.totals`（累计）、`metrics.action`（动作期差分）、`metrics.sampleMetrics`（单样本完整 metrics）。
- 夹具文件修改后建议先 `node --check` 每个 `.mjs`，再重跑并确认所有场景 `deterministic` 为 true。
- 本分支的当前 git 状态、提交与远端核对由交付者在最终消息给出；若你在另一工作树继续，请先 `git fetch` 并确认基线仍是 `23355171`，不要把自己的改动混入并行工作树（`v16/flutter`、`v16/telegram`）。

## 6. 不要做的事

- 不要把上游 DSH 的 `ChatTranscript/watch` 语义直接套到 Bunny 行快照上，也不要假设上游修复等于 Bunny 修复。
- 不要修改既有测试断言、锁文件、CI、签名、上游 pin 或发布 APK。
- 不要把合成 state 约 11,800 字节的元数据、Node 毫秒计时、或 12 个可见渲染行写成 Android 帧率/功耗/生产精确值。
- 不要用“最新页没有 ID”推断删除；不要把 600 行视图上限当成数据丢失。
- 不要在未验证真机成本前盲加常驻长连接。

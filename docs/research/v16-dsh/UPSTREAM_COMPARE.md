# V16 · 上游、本仓保留路径与 Bunny 实际路径对照

## 1. 取样与校验

- 上游仓库：`ccch1mneyyy/dsh-Go`，许可证 AGPL-3.0；固定只读提交：`8d197d8a9f0f77bdcaf953cc5c05e514425a1032`（通过 GitHub API 核对提交与仓库信息）。
- 取文件方式：`api.github.com/repos/ccch1mneyyy/dsh-Go/contents/<path>?ref=8d197d8a...` 的 raw 响应；`raw.githubusercontent.com` 直连失败、`codeload` 全仓归档过大，未采用。下载文件仅保存在仓库外临时目录，未提交、未复制源码。
- 本仓基线：`Wzdhehe/minimax-bot-android @ 2335517184bbb50ae05b49c20772f4c023c64792`。

| 文件 | 上游行数 / SHA-256 前 16 位 | 本仓行数 / SHA-256 前 16 位 | 差值 |
|---|---|---|---|
| `packages/dsh_client/lib/src/transcript.dart` | 1530 / `0e370e8e737c3999` | 1253 / `2f150c3f073b7f29` | -277 |
| `packages/dsh_client/lib/src/session_api.dart` | 1478 / `20be3c4fc5580651` | 1242 / `eca507c032efa22f` | -236 |
| `app/lib/state/chat_state.dart` | 2705 / `94c1e3a020893db8` | 2040 / `1a04682cc712abe9` | -665 |

> `pubspec.yaml` 在该提交的对应路径返回 404，未纳入；不影响三个目标文件的固定提交核对。上述哈希/行数用于证明只读对照的是固定版本，而非“最新 main”。

## 2. 三处同步路径的定位

| 维度 | 上游 DSH（`8d197d8a`） | 本仓保留的 DSH 路径（基线 `23355171`） | Bunny 主聊实际路径（基线 `23355171`） |
|---|---|---|---|
| 入口/选择 | 上游 DSH 客户端 | `main.dart:38` 的 `BotEntry()`（`BUNNY_PREVIEW` 为假时）；DSH 屏幕/状态导入 `state/chat_state.dart` | `main.dart:38` 的 `BunnyHome()`（`BUNNY_PREVIEW` 为真时） |
| 传输 | typed RPC + `session/follow` 流 | `SessionApi`：`session/page` RPC + `watch(sessionId)` 的 `Stream<DshEvent>`（`session_api.dart:571-609`） | `BunnyClient` 的本地 HTTP JSON：`/bunny/state`、`/progress`、`/history`、`/task/inbox`、`/send`（`bunny_home.dart:88,187-202`） |
| 实时/增量模型 | snapshot + durable `seq` 事件流，重连 resync，`ConnectionStateEvent` / `SessionSnapshotEvent`（`session_api.dart:727-736` 附近） | 同左，本仓也有 `WatchOptions`、`TurnWindow`、snapshot/resync 语义 | 无 `DshEvent` 流；`/progress` 轮询 `active`；变化时重新拉完整 `/state` |
| 历史读取 | `SessionApi.history(sessionId, throughSeq, beforeSeq, maxMessages, turnWindow)`（上游 `:699-736`） | 同签名，`session_api.dart:571-595` | `BunnyClient.call('history', {'before': cursor})`（`bunny_home.dart:1363`），服务端固定 `limit:30` |
| 客户端日志/折叠 | `ChatTranscript.apply(DshEvent)` / `prependHistory(HistoryPage)` 按 `seq` 维护日志并重建 `ChatItem`（上游 `transcript.dart:377,493`） | `transcript.dart:276,375` 同样按 `seq` 日志折叠；`ChatState.loadOlder()`（`chat_state.dart:1782-1821`）走 `throughSeq/beforeSeq` 并 `prependHistory` | 无事件折叠；保存原始行列表，`mergeBunnyLatest` / `mergeBunnyOlder` 按消息 ID 合并（`bunny_timeline.dart:100-154`） |
| 旧页边界处理 | `ChatTranscript.prependHistory` 写 `_log[e.seq]`，再 `_logChanged`；上游 `loadOlder` 还调用 `_dropEchoed(page.events)`（上游 `chat_state.dart:2452`） | `prependHistory` 写 `_log[e.seq]`（`transcript.dart:375-382`）；本仓 `loadOlder` 没有上游那次 `_dropEchoed(page.events)` 调用 | `mergeBunnyOlder` 只按 ID 去重且不排序、不补洞（`bunny_timeline.dart:142-154`）；600 行/20 页桥接上限在 `bunny_home.dart:84-85,1173-1195` |
| 页面大小/窗口 | 500 上限 + `TurnWindow(50, 2)`（上游/本仓 `loadOlder`） | 同左 | `history` 固定 `limit:30`（`bunny-preview.mjs:1160`） |
| 会话切换 | 由 RPC/session id 与 `watch` 生命周期管理 | 由 `ChatState`/mux generation 管理 | `_refreshTaskInbox` 只 `_resetReferences` + `_segment++` + picker clear，不清 `messages`/`nextCursor`（`bunny_home.dart:1478-1481,2764-2776`） |
| 草稿/引导 | DSH 侧的 ChatState 逻辑（不在本次调用链） | DSH 侧的 ChatState 逻辑 | `TextEditingController` 草稿；`_submitSteering` 校验 `accepted/requestId/id/sessionId/status`，仅在原文未变时 clear（`bunny_main_steering.dart:15-80`） |

## 3. 结论：不能把三条路径混为一谈

1. **上游与本仓 DSH 路径是同一类模型**：typed `DshEvent` + 数值 `seq` 游标 + `ChatTranscript` 日志折叠 + `session/page`/`session/follow`。两者也有版本差：上游三个文件明显更长（+277/+236/+665 行），且上游 `loadOlder` 有 `_dropEchoed(page.events)` 调用；本仓不是上游的逐行等价拷贝。因此“上游修了某处”不能机械推断“本仓 DSH 路径已修”，更不能推断“Bunny 已修”。
2. **Bunny 是独立实现**：入口、HTTP 客户端、消息模型、合并算法、草稿/引导状态都在 `dsh-go/app/lib/bunny/` + `dsh-go/tooling/android-node-probe/bunny-preview.mjs` + `dsh-go/runtime/minimax-bot-host/` 这一套里；`bunny_home.dart` 不导入 `package:dsh_client`，也不经过 `ChatState/ChatTranscript/SessionApi`。
3. **上游的 `watch` 流式模型不能直接解释 Bunny 的同步问题**：Bunny 目前没有事件流消费，只有 HTTP JSON 的行快照；其问题（全量 `state` 重发、旧页不刷新、掉序漏行、切号残留、600 行视图上限）必须在 Bunny 协议/客户端上单独验证和修复。
4. 本报告只做了只读源码对照与合成夹具，不复制上游源码，也不把上游行为当作本仓基线断言；任何移植建议应先确认许可证与目标路径。

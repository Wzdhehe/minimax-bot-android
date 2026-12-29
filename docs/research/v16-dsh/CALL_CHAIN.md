# V16 · Bunny 主聊真实调用链

基线：`2335517184bbb50ae05b49c20772f4c023c64792`。以下行号均指该基线（工作树 `/workspace/v16/dsh`）。本文只记录源码可证的路径，不把上游 DSH 路径当成 Bunny 路径。

## 1. 入口与客户端

```
Android/Flutter
  main.dart:38
    BUNNY_PREVIEW == true ? BunnyHome() : BotEntry()
      -> bunny_home.dart :: BunnyHomeState
         -> BunnyClient (bunny_home.dart:88)
            HTTP 127.0.0.1 /bunny/{state,progress,history,task/inbox,send,...}
              -> dsh-go/tooling/android-node-probe/bunny-preview.mjs
                 -> bunny-store-session.mjs :: history()
                    -> query.listMessages(sessionId, {limit, before})
                       -> bunny-probe-parts.mjs :: attachMessageTimes()
                          -> local_runtime_message_rows.created_at_ms
```

- 入口选择：`dsh-go/app/lib/main.dart:38` 用 `bool.fromEnvironment('BUNNY_PREVIEW')` 决定 `BunnyHome()` 或 `BotEntry()`；`dsh-go/app/android/app/build.gradle.kts:24-28` 校验单一 `BUNNY_PREVIEW` 定义，`:111-113` 切换 `src/bunny/` 资源。
- `BunnyHome` 的导入清单见 `dsh-go/app/lib/bunny/bunny_home.dart:1-55`：没有 `package:dsh_client`、`state/chat_state.dart`、`transcript.dart` 或 `session_api.dart`。
- 客户端请求封装在 `bunny_home.dart:88` 的 `BunnyClient`：`:187-202` 按 `GET/POST` 访问 `/bunny/$action`；连接、重连与本地探测在 `:99`、`:158`。主聊代码显式调用 `client.call('state')`（`:1155`）、`client.call('progress')`（`:1399`）、`client.call('history', {'before': cursor})`（`:1363`，定位处 `:591`）、`client.call('task/inbox')`（`:1472`）。
- 这是本地 Node 运行时桥接，不是公网服务；`bunny-preview.mjs:2498-2517` 处理 loopback HTTP 响应。

## 2. 服务端路由（`bunny-preview.mjs`）

| 路由 | 位置 | 行为摘要 |
|---|---|---|
| `GET /bunny/state` | `:2507` → `state()` `:1998-2009` | 返回 `preview:true`、`contextMetrics`、模型、权限、`tools` 工具目录、`...await history()`（最新页）、`active()`、`terminal`。**工具目录与模型等固定元数据随每次 state 重发**。 |
| `GET /bunny/progress` | `:2508-2511` | 只返回 `{active: active(), ...(helpers ? {helpers, sessionId} : {})}`；不携带历史消息、不携带工具目录。 |
| `POST /bunny/history` | `:2160` → `history(body.before)` `:1159-1166` | 调用 `session.history({limit:30, before})`，给 user 消息附加 steering 历史，再 `hydrate`。 |
| `GET /bunny/task/inbox` | `:2517` → `taskInbox()` `:2010-2015` | 返回 `mainSessionId`、`active`、`requests`、`reports`（含 `replies` 版本）；会 flush pending reports、sweep recall。 |
| 其他 POST | `:2518` 白名单 | 包含 `/send`、`/stop`、`/model`、`/permission` 等；主聊引导走 `/send`。 |

### 2.1 历史页投影的真实产品模块

`dsh-go/runtime/minimax-bot-host/bunny-store-session.mjs:157-185`：

- 入口参数 `{limit = 40, before}`，校验 `limit` 为 `1..100` 的整数、`before` 为去空白字符串且长度 ≤ 256；非法直接抛 `bunny_history_invalid`。
- 委托 `query.listMessages(sessionId, {limit, ...(before ? {before} : {})})`，要求返回 `messages` 数组、`hasMore` 布尔值；`hasMore` 为真时必须有非空、不等于 `before`、长度 ≤ 256 的 `nextCursor`，否则同样 `bunny_history_invalid`。
- 投影只导出展示字段：`{id, role, text, createdAtMs?}`，拒绝非 `user/assistant`、`row.kind` 为真、空 `text` 的行；明确不导出 raw 记录、工具参数、私有 reasoning、附件位置或调用方指定的其他会话。
- 时间来自 `historyTime()`：依次尝试 `row.createdAtMs`、`row.raw?.createdAtMs`、`row.raw?.timestamp`、`row.raw?.created_at`，只接受正的安全整数且 ≤ 8640000000000000；否则丢弃时间。真实查询层在 `bunny-probe-parts.mjs:75-120` 通过 `attachMessageTimes()` 用 `local_runtime_message_rows.created_at_ms` 补时间。

注意：夹具中使用 `seq:<rowid>` 形式的合成游标，生产环境的真实游标格式由 `query.listMessages` 决定；夹具验证的是客户端对“不透明游标 + 30 行页”的行为，不声称生产游标就是该字符串格式。

## 3. 客户端同步状态机（`bunny_home.dart`）

### 3.1 首次加载与刷新：`_load()` `:1128-1344`

1. `_load({reconnect = true, refreshInbox = true})` 取消 poll，自增 `generation`（`:1131`），设置 `_readingState = id`；`discardRead()`（`:1135-1145`）用 generation、mounted、`_resumeDue`、`_visibilityEpoch` 判断响应是否过期。
2. 可选 `client.connect()`（`:1151-1153`），随后 `client.call('state').timeout(12s)`（`:1155`）；状态必须是 `preview == true`（`:1157`）。
3. 复制最新页消息（`:1158-1163`）；用现有历史集合计算是否有 ID 重叠（`:1165-1176` 附近）。
4. 若已有历史、最新页非空且**不重叠**，进入历史桥接循环（`:1173`）：最多 `_historyBridgeMaxPages = 20` 页，受 `_historyBridgeMaxRows = 600`（`:84-85`）限制；每页调 `client.call('history', {'before': cursor})`，只保留新 ID，超过 600 行即停止并丢弃该页剩余新行（`:1195`）。
5. 合并方式（`:1203-1211` 附近）：`bridgedWithoutOverlap` 为真用空 current 调 `mergeBunnyLatest`，否则带现有 `messages` 调 `mergeBunnyLatest`；后者保留 older 前缀（见下节）。
6. 更新 state/data/messages/nextCursor/active/_progressCount，构建 `_ChatHistoryIndex`，处理未读、锚点、到达标记，重置 `sending/busy/loadingOlder`。
7. 若 `refreshInbox` 为真（默认），调用/调度 `_refreshTaskInbox()`（`:1323-1326`）。因此一次普通 `_load` 通常至少是 **state + task/inbox** 两次读。

### 3.2 轮询：`_poll()` `:1384-1449`

- 进度轮询先调 `client.call('progress')`（`:1399`），然后：
  - `active == null`：`_load(reconnect:false)`（`:1407-1410`）；
  - `turnId != active.id`：`_load(reconnect:false)`（`:1412-1415`）；
  - `active.progress > _progressCount`：`_load(reconnect:false)`（`:1416-1419`）；
  - 否则只更新 `_updateSteer(active)`、activity、widgetDraft、read 状态并继续下一次轮询（`:1420-1431`）。
- 由于 `_load` 默认 `refreshInbox:true`，上述每次升级都会再带一次 `task/inbox`；这是夹具 `progress_only` 观察到 5 次 progress → 5 次 state + 5 次 task/inbox 的源码依据。
- 轮询有 `_progressInFlight` 与 trailing 保护（`:1390-1394`、`:1440-1446`），并且有可见性/后台节奏（`_canTrackTurn`、`_progressPace`）。

### 3.3 拉旧页与定位

- `_fetchOlder()` `:1357-1382`：直接 `client.call('history', {'before': cursor})`，用 `mergeBunnyOlder` 合并，`nextCursor = page['nextCursor']`；没有排序、缺口检查或页面连续性校验。
- `_locate()` `:569-649`：从 `nextCursor` 起循环请求 history，直到命中目标；上限 `visited.length < 400`、`seen.length < 12000`、30 秒（`:589-590`）；命中后把收集的页倒序 `mergeBunnyOlder`，再设置 `_pivot` 挂载目标（`:605-620`）。最后会检查 `_mountedRows[target]`（`:623-624`）。

### 3.4 切号时发生了什么

- `_refreshTaskInbox()` `:1462-1529` 读取 `task/inbox`，在 `mainSessionId` 变化时（`:1478-1481`）只做：
  - `_resetReferences(sessionChanged: true)`（`bunny_home.dart:2764-2776`：取消定位、清展开集合、清 rowCache、清 pivot/titles/references/unread/quote，不清 `messages`、不清 `nextCursor`、不清 `draft`）；
  - `setState(() => _segment++)`；
  - `_pickerKey.currentState?.clear()`；
  - 然后更新 `_mainSession` 与 quote links（`:1483-1488`）。
- 后续 `_load` 仍按旧 `messages` 与新 state 做重叠判断与合并；这就是同 ID 场景混入旧账号前缀、不同 ID 场景靠桥接替换旧列表的源码原因。
- 若 `task/inbox` 的 report 签名变化且当前不 busy/sending，会再次触发 `_load(reconnect:false, refreshInbox:false)`（`:1514-1518`）。

### 3.5 草稿与引导

- 草稿由 `TextEditingController` 持有；普通 `_load`、`_fetchOlder` 与 report 触发的重载不清空输入框。
- `bunny_main_steering.dart:15-80` 的 `_submitSteering`：按 target（session/turn）校验，失败重试在 target 与文本相同且上次是重试尝试时复用同一 `requestId`（`:38-44`）；对回执校验 `accepted == true`、`requestId`、`id`、`sessionId`，撤回还要求 `status == 'withdrawn'`（`:59-65`）；成功且草稿仍等于提交前原文才 `draft.clear()`（`:66-69`）；随后 `_load(reconnect:false, refreshInbox:false)`（`:78-80`）。
- 引导历史由服务端 `bunny-main-steering.mjs` / `mainSteering` 按 message ID 注入 `history` 与 `hydrate`（`bunny-preview.mjs:1161-1165` 及 `bunny-main-steering.mjs` 相关导出）。

## 4. 行合并的真实语义（`bunny_timeline.dart`）

- `mergeBunnyLatest`（`:100-138`）：
  - 丢弃 current/latest 中的临时乐观行（`_temporaryBunnyRow`），latest 同 ID 去重；
  - 在 current 中寻找第一个出现在 latest 的 ID 作为 anchor；若找不到 anchor，**直接返回 latestRows 并替换 current**（`:124-126`）；
  - 若找到 anchor，保留 current 中 anchor 之前的 older 前缀（去掉与 latest 重复的 ID），最终顺序为 `prefix + latestRows`；`nextCursor` 在前缀非空时保留 currentCursor，否则用 latestCursor（`:127-137`）。
  - 因此：最新页与旧前缀“重叠”时保留旧前缀；完全不重叠时旧前缀被替换（桥接循环正是为了在无重叠时先补页；若补页达到 20 页/600 行上限仍未重叠，则替换/丢弃旧前缀）。
- `mergeBunnyOlder`（`:142-154`）：`seen = current IDs`，逐条按 older 原顺序把未见过的 ID 塞到前面，返回 `[...fresh, ...current]`；不排序、不检查时间/ID 单调性、不补洞。
- `_ChatHistoryIndex`（`bunny_chat_rows.dart:6-25`）：每次构建遍历全部消息，生成 `bunnyTimelineMarks`、committed ID 集合、approvals 以及 regular 列表/位置表。夹具的 `indexRowsVisited` 对应这次全量遍历；`_ChatRowCache`（`bunny_chat_rows.dart:118-171` 附近）只缓存预览/缩略图/折叠测量，不等于消息索引。
- 主聊列表只懒构建可见行：夹具中每个场景 `rendered.visibleLast = 12`（合成视口），而加载量可为 600/1,172；不要把加载量或 DB 总量当成渲染量。

## 5. 与 DSH 路径的边界（只列差异，不混用）

- `dsh-go/app/lib/main.dart:38` 在 `BUNNY_PREVIEW` 为假时进入 `BotEntry()`；`dsh-go/app/lib/ui/chat/`、`pet_overlay_actions.dart` 等文件导入 `state/chat_state.dart`。这是 Bunny 之外保留的 DSH UI/状态路径，不是 Bunny 主聊的调用链。
- `dsh-go/packages/dsh_client/lib/src/session_api.dart:571-595` 的 `history(sessionId, throughSeq, beforeSeq, maxMessages, turnWindow)` 调 `rpc.call('session/page')`，`:608-609` 的 `watch(sessionId)` 返回 `Stream<DshEvent>`；`transcript.dart:276-382` 用 `apply(DshEvent)` 维护 seq 日志、用 `prependHistory(HistoryPage)` 合并旧页；`chat_state.dart:1782-1821` 的 `loadOlder()` 按 `throughSeq/beforeSeq` 取页并 `prependHistory`。Bunny 均未导入或调用这些 API。

# HANDOFF · Codex A（Telegram Android 对照）

- 你的输入：固定仓库 `TelegramMessenger/Telegram-Android`（原 `DrKLO/Telegram`）@ `4a0740dc2a41e53bbb563eee9dafdcf3999bb8d7`。
- 证据与阻塞、逐项行号见 `02-telegram-upstream.md`；许可证为 GPLv2（根 `LICENSE`），`ChatActivity.java` 头为 GPL v2 or later。不要拷贝源码进本仓；只复用机制。
- 本次未编译/运行上游（无 Android 工具链、离线），未取得 `MessagesAdapter.java`（该提交路径 404）。所有结论都是源码静态证据，不是实测。

## 建议复用的机制

1. **尾部到达的增量定位 + 单条通知**：`ChatActivity.processNewMessages` 在已填满尾部时逐条 `placeToPaste` 插到 `messages`，随后 `notifyItemChanged(messagesStartRow + placeToPaste)` + `notifyItemInserted(messagesStartRow + placeToPaste)`（`ChatActivity.java:27396-27397`）。对应到 V16：新事件批只对受影响 timeline item 做合并/更新，不整表重排。
2. **前插先记锚点再恢复**：`messagesDidLoad` 记录顶部可见对象 `scrollToMessageObject` 与 `top`，插入后 `scrollToPositionWithOffset(messagesStartRow + scrollToIndex, top)`（`22768-22773`、`22880-22912`）。对应到 V16：继续依赖 `_TaskRows.positions` + `ValueKey` + `findChildIndexCallback`；前插旧页时保持当前视口锚点条目（现有 `_pivot` 逻辑只在 >100 行且首次设，需额外验证前插时的锚点保持）。
3. **批量更新合并到空闲批次**：`replaceMessagesObjects` 经 `doOnIdle(() -> replaceMessageObjects(...))`（`24703-24731`）；`updateVisibleRows` 只遍历当前挂载 child（`36561-36565`）。对应到 V16：同一 poll 返回的 N 条持久事件只触发一次列表通知/一次构建；live 文本流只更新局部 `live` notifier，不动持久列表（本仓已做到）。
4. **行几何变化才全量回退**：`updateRowsSafe()` 仅在行数/特殊行变化时 `notifyDataSetChanged(false)`（`38627-38653`）。对应到 V16：保留现有“普通追加不重建 `_TaskRows`/不重建 mark/activity”的复用判断，只有 items 身份变化或 focus 变化才重建。

## 应保留的现有实现（V16 基线）

- 首屏两段请求：先无 `afterSeq` 取首屏，再在 `hasMore && latestSeq > 50` 时 `afterSeq = latestSeq - 50` 取最新 50 条窗口（`bunny_task_detail.dart:603-704`）；后端默认 `limit=50`（`bunny-task-events.mjs:39-42,419-430`）。
- `_observeTail` 去掉 `todos/todoCompleted/todoCurrent/todoTotal/updatedAtMs` 再快照比较（`272-286`）；`BunnyPollSnapshot` 的 JSON 投影比较（`bunny_poll_policy.dart:27-36`）；`BunnyPollPace` 的静默退避（`5-23`）。
- live-only delta：`_refreshTail` 对 `changed=false` 且文本/truncated 变化只做 `bunnyBuildTaskTimeline([live]).single` 与 `_timeline.live` 更新（`806-860`）。
- `_updateTail` 的触发条件 `eventsChanged || hadLive || _live != null`（`302-310`），避免 todo/updatedAt 重建时间线。
- `_TaskRows` 的 `identical(items)` 复用（`1172-1181`）、`_pivot` 仅 >100 行（`1255-1257`）、`findChildIndexCallback`（`1272-1275`）、`BunnyChatList` 的双 sliver 结构（`bunny_chat_interactions.dart:152-215`）。
- `bunnyTaskActivity` 有界 64 条屏障扫描（`bunny_activity.dart:54-75`）——不是热点，不要改。

## 最小改动（把上游机制映射到 V16，而非重写 UI）

1. 在纯模型层增加可测试的增量构建函数（例如 `bunnyMergeTaskTimeline(previousDrafts, appendedEvents)` 或等价内部实现），沿用 `bunnyBuildTaskTimeline` 的合并键与字段白名单；严格尾部递增（新 `seq > lastSeq` 且批内递增）走 O(批大小) 更新，一旦遇到重复 seq、乱序（新 seq ≤ lastSeq 且非重复）、旧页前插、首条 live 出现等条件回退全量 `bunnyBuildTaskTimeline`。
2. 在 `_rebuildTimeline` 用增量驱动替换每次 `bunnyBuildTaskTimeline([..._events, ?_live])`（`bunny_task_detail.dart:314-317`）；保留不可变 item list 输出与现有 `_TaskRows`/key 模型，避免改变 `BunnyChatList` 的公开契约。
3. 仅当 `events.isNotEmpty` 时调用增量追加；保持 live-only delta 不进入持久列表；保持 `_loadEarlier` 前插和首次 `_updateTail` 走全量回退。
4. 不要改 `_TaskRows` 的 marks/activity/positions 语义，除非另有实测证明其成为新瓶颈；先做增量 builder + 现有 oracle/探针复跑。
5. 若后续要减少 `_TaskRows` 重建：同样以“只更新受影响行 + 保持 positions/byMessage/byEvent 一致”为前提交互验证，不要删掉现有 `findChildIndexCallback`/pivot 复用。

## 反例（不要做）

- **不要**为了“省排序”在 UI 把 50k 事件全量加载后再显示；正常打开只应加载最新 50 条（widget 契约测试已验证请求只有 `{sessionId}` 与 `{afterSeq: latest-50}`）。
- **不要**把 todo/updatedAt/草稿变化或 live 文本每次 delta 当作时间线重建触发条件（探针 30s 空轮询 0 重建、30s 流式 live 0 全量重建）。
- **不要**在每条新事件上重新 `[...events]..sort()` 或对每个事件做列表 `indexOf`（上游 `replaceMessageObjects` 的 `messages.indexOf(old)` 是反例，不是模板）。
- **不要**为每批事件逐条更新 `_timeline.value`（应一次通知）；也不要在 live 文本刷新时重建整页 `setState`。
- **不要**把 `notifyDataSetChanged(true)` 式全量刷新当默认回退；上游仅在几何/结构不可控变化时使用，且本仓已有明确的 `eventsChanged`/`hasLive` 条件可收敛。
- **不要**把宿主测试毫秒数换算成手机帧率/功耗；没有 Android ARM64 真机/APK/WebView 条件。
- **不要**复制上游 GPL 源码；本仓 AGPL-3.0-only，且上游仍有全范围 `notifyItemRangeChanged`（删除收尾 `ChatActivity:28104`）等全量操作。

## 验收命令（独立复测 V16）

在目标 V16 工作树根目录执行（本夹具自身即 `dsh-go/tooling/bunny-reliability/v16-telegram/`）：

```bash
# 1) 只读运行全部夹具并生成原始 JSON（不修改产品代码）
node dsh-go/tooling/bunny-reliability/v16-telegram/run.mjs \
  --root <V16工作树根> \
  --expect-head 2335517184bbb50ae05b49c20772f4c023c64792 \
  --with-probe

# 2) 单独运行插桩副本探针（会自动复制→打补丁→跑测试→反向还原→校验哈希→删除副本）
node dsh-go/tooling/bunny-reliability/v16-telegram/run-probe.mjs --root <V16工作树根>

# 3) 只跑单个测试（需在 dsh-go/app 下且配置离线 PUB_CACHE/HOME）
cd <V16工作树根>/dsh-go/app
PUB_CACHE=/workspace/.tools/pub-cache HOME=/workspace/.home \
  /workspace/.tools/flutter/bin/flutter --no-version-check test --no-pub -r expanded \
  --concurrency=1 --dart-define=BUNNY_PREVIEW=true \
  ../tooling/bunny-reliability/v16-telegram/flutter/v16_oracle_test.dart
```

验收判据：
- `results-v16.json` 中 `tests.bench/oracle/widget.status == PASS`，`probe.status == PASS`，`probe.restoredMatchesOriginal == true`，`productCheck.headMatches == true`。
- oracle：随机 5 seed、425 步逐步比对 `mismatches == 0`，`oldCardChangesObserved > 0`，定向 `firstSeqAfterPrepend=901`、`lastSeqAfterOutOfOrder=2000` 且 `matchesFull=true`。
- widget：打开 `latestSeq=50000` 仅发 2 个请求（无 afterSeq + afterSeq=49950），`itemCount=53`（50 行 + 2 前缀 + 1 尾部），只渲染末尾消息 key；轮询追加 1 条/8 条时 `itemCount` 精确 +1/+8；live-only 时 cursor 保持 60、持久行数不增（首条 live 只多 1 条临时行）。
- probe：打开 50k 仅 1 次 `_rebuildTimeline` 且 `buildInputEvents=50`；30s 空轮询 32 次、0 重建、0 页面重建；append 1/8 各 1 次重建、输入 51/59、`timelineValueNotifications=1`；30s live 流 108 次轮询、0 全量重建；todo 15s 17 次轮询、0 重建。

## 证据路径

- `docs/research/v16-telegram/02-telegram-upstream.md`（上游源码证据/阻塞）
- `docs/research/v16-telegram/01-callchain-v16.md`（本仓调用链/全量点）
- `docs/research/v16-telegram/03-results.md`、`results/` 或工具目录 `results/`（原始 JSON 与日志）
- 上游只读副本（任务结束前可清理）：`/workspace/.tmp/telegram-upstream/`

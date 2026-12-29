# V16 任务时间线调用链与全量点（本仓基线）

- 唯一产品基线：`origin/fix/v15-combined @ 2335517184bbb50ae05b49c20772f4c023c64792`，独立工作树 `/workspace/v16-telegram`，分支 `qa/v16-telegram`。
- 目标平台路径：Android ARM64、`BUNNY_PREVIEW=true`。`V10_WIRING` 在本基线只出现在 `dsh-go/app/test/plugin_compat/v10_plugin_entry_test.dart:11`，`lib/` 内未查到该常量，因此时间线页面按实际 `BUNNY_PREVIEW` 调用路径检查，不假设存在额外开关分支。
- `BUNNY_PREVIEW` 出现位置：`dsh-go/app/lib/app.dart:43`、`lib/main.dart:38`、`lib/bunny/bunny_browser.dart:58`、`lib/bunny/bunny_preferences.dart:542`、`lib/launch/launch_overlay.dart:24`。

## 1. 打开与分页加载

入口 `BunnyTaskDetailPage`（`dsh-go/app/lib/bunny/bunny_task_detail.dart`）：

1. `_load()`（`bunny_task_detail.dart:603-704`）先调用 `widget.call('task', {'sessionId': ...})`（首屏无 `afterSeq`，也无 `limit`）。
   - 后端 `dsh-go/runtime/minimax-bot-host/bunny-task-events.mjs:39-42` 定义 `TASK_EVENT_LIMITS.defaultLimit = 50`、`maxLimit = 100`；`validateEventQuery`（`419-430`）未给 `limit` 时取 `defaultLimit`。
   - `bunnyParseTaskPage`（`bunny_tasks.dart:1301-1343`）要求事件 `seq` 严格递增、`seq > afterSeq`、`nextCursor` 等于最后一条事件 `seq`（空页等于 `afterSeq`）、每条事件 `sessionId` 匹配。
2. 若首屏 `parsed['hasMore'] == true && latestSeq > 50`，计算 `older = latestSeq - 50`，再请求 `{'sessionId': ..., 'afterSeq': older}`（同样不带 `limit`，后端默认返回 50 条，即最新尾部窗口）。`_load`（`671-677`）随后以该页替换/合并：
   - 首次加载：`_events.clear(); _events.addAll(events)`，并设 `_olderThrough = older`。
   - 只有非首次且 `older > _olderThrough && older <= _cursor && latest >= _cursor` 才 `keepPrefix`，保留已加载前缀并裁掉 `seq > older` 的尾部。
3. `_loadEarlier()`（`706-735`）取 `after = end > 50 ? end - 50 : 0`，请求 `{'sessionId': ..., 'afterSeq': after, 'limit': end - after}`（≤50），把 `seq <= end` 的旧页 `_events.insertAll(0, earlier)` 后调用 `_rebuildTimeline()`，并设 `_olderThrough = after`。
4. `_loadMore()`（`737-778`）按 `{'sessionId': ..., 'afterSeq': _cursor}` 追加下一页，`_events.addAll(events)` 后 `_updateTail(parsed)`。

结论：默认打开 5 万条数据库总量时，客户端只拉两页、共加载最新 50 条持久事件（首屏 50 条 + 最新 50 条窗口覆盖），不会加载 5 万条。要加载到 5 万，必须用户反复点“加载更早”（每页 50 条，约 1000 次）或反复“加载更多”（每页 50 条）。

## 2. 尾部轮询、live 与重建条件

- `_schedulePoll`（`788-804`）：仅 active（`queued/running/waiting_*`）或 `review.verdict == 'checking'` 才调度；运行中且 `_live == null` 正常间隔 650 ms，有 `_live` 280 ms，上限 1000 ms；非运行 3 s；`BunnyPollPace`（`bunny_poll_policy.dart:5-23`）连续相同（`changed=false`）4 次后取 `(normal+ceiling)/2`，8 次后取 `ceiling`。页面 hidden/covered（含切到浏览器）会取消计时器并递增可见性 epoch（`244-267`）。
- `_refreshTail()`（`806-860`）请求 `{'sessionId': ..., 'afterSeq': _cursor}`：
  1. `parsed = bunnyParseTaskPage(response, sessionId, _cursor)`。
  2. `changed = _observeTail(response, parsed) || events.isNotEmpty`。`_observeTail`（`272-286`）把任务投影去掉 `todos/todoCompleted/todoCurrent/todoTotal/updatedAtMs`，再与 `widgetsEnabled`、live 的 `roundId`、`live.payload.step`、`nextCursor`、`hasMore` 一起交给 `BunnyPollSnapshot.update`（`jsonEncode` 前后比较）。
  3. 若 `changed == false` 且 `live` 存在且 `payload.text`/`payload.truncated` 与 `_live` 不同，进入 live-only delta：`_live = live; _timeline.live.value = bunnyBuildTaskTimeline([live]).single;`（只构建 1 条临时 thinking 项，不写 `_events`）。
  4. `_tailPace.observe(changed: changed || delta || draft 变化)`。
  5. `if (!changed) return;`（todo/更新时间/草稿/live 文本变化不触发 `setState` 与整页重建；`_todos` 有自己的 `BunnyTodoFeed`）。
  6. `changed` 时：`_unread.appendTaskEvents(...)`、`_markNewEvents(...)`、`setState` 中 `_task = ...`、`_events.addAll(events)`、`_updateTail(parsed, eventsChanged: events.isNotEmpty)`；`events.isNotEmpty` 才 `_markSeen`。
- `_updateTail`（`302-310`）：更新 `_cursor`/`_hasMore`，`_timeline.live.value = null`，记录 `hadLive` 与新 `_live`；仅当 `eventsChanged || hadLive || _live != null` 才 `_rebuildTimeline()`。因此：
  - 发布事件追加：重建一次（无论该批多少条）。
  - 首次出现 live（`hadLive=false`, `_live!=null`, `eventsChanged=false`）：重建一次，且 `[..._events, ?_live]` 把 live 临时项一起纳入。
  - 后续 live 文本只变化：`_observeTail` 因 `roundId/step` 未变返回 false，走 delta，不重建。
  - 仅 todo/updatedAt（在投影外）变化：`changed=false`，不重建。
- `_rebuildTimeline`（`314-317`）每次都执行：
  ```dart
  _taskActivity = bunnyTaskActivity(_events);
  _timeline.value = bunnyBuildTaskTimeline([..._events, ?_live]);
  ```
  即：**先复制整份已加载事件列表，再调用全量构建器**。这是本仓 V16 的主要全量热点。

## 3. `bunnyBuildTaskTimeline` / `bunnyTaskActivity`

`dsh-go/app/lib/bunny/bunny_tasks.dart:1010-1296`：

1. `final sorted = [...events]..sort((a, b) => _positiveInt(a['seq']).compareTo(_positiveInt(b['seq'])))`（1011）：O(N log N) 复制排序。
2. 遍历 `sorted`：`seq <= 0 || seq <= lastSeq` 丢弃（1022-1025）；读取 `type/payload/createdAtMs/roundId/truncated/eventId`。
3. 跳过 `message.user` 且 `payload.kind == 'permission'` 的合成权限续写（1035）。
4. 合并规则：
   - 消息：独立项，`role` 为 user/assistant，`messageExtras` 只挑 `messageId/quote/file/fileSize/fileKind`。
   - `thinking.summary`：空文本跳过；`id = thinking:$roundId:$step`（有 roundId 且 step>0），否则 `eventId`；不合并。
   - `tool.started` / `tool.finished`：按 `tool:$toolCallId` 合并；缺 `toolCallId` 时 `round:${roundId ?? 'unknown'}:$seq`；先到先建卡，started 填 `description/args/startedAtMs/truncated`，finished 填 `status/durationMs/result/error/replayed/finishedAtMs`；卡的位置/`seq` 保持首次创建事件。
   - `artifact.delivered`：有 `toolCallId` 且能命中已存在 tool 草稿则挂到该 tool 的 `artifacts`（可修改旧卡）；否则独立 `artifact:$seq` 项。
   - `request.created` / `request.resolved`：按 `request:$requestId` 合并，复制白名单字段；resolved 另写 `resolvedAtMs`；缺 requestId 的 created 跳过。
   - `round.started` / `round.ended`：按 `round:${roundId ?? seq}` 合并；ended 计算 `durationMs`。
   - `task.ended`：独立 terminal 项。
   - 其它类型：更新 `lastSeq` 后忽略。
5. 最终 `draftList` 再按 `(seq, id)` 排序（1231-1235），然后逐项构建 `BunnyTaskTimelineItem`。

`bunnyTaskActivity`（`dsh-go/app/lib/bunny/bunny_activity.dart:54-75`）：只反向扫描最多 64 条事件，遇到 `round.started/round.ended/task.ended/message.assistant/message.user` 屏障立即停止；只读取 `tool.started/tool.finished` 的 `toolCallId/description/name`。这是有界小窗口，不是随加载量线性增长的热点（本次测试 64 条最坏约 0.096 ms，常见尾窗只扫 1–7 条）。

## 4. 行模型、列表与通知边界

- `_TaskRows`（`dsh-go/app/lib/bunny/bunny_task_rows.dart:6-53`）构造时全量计算 `bunnyTimelineMarks`、`_activityGroups(items)`，并建立 `rows/positions/byMessage/byEvent`。
- `build`（`bunny_task_detail.dart:1172-1181`）只有在 `identical(previous.items, items)` 且 focus 未变时才复用 `_TaskRows`；否则整套重建。
- 列表：`plan.rows.length > 100` 且无 focus 时才设 `_pivot` 为最后一行 key（`1255-1257`）；`findChildIndexCallback` 用 `positions` 定位（`1272-1275`，越界/前缀/尾部由 `edges` 映射）；`BunnyChatList`（`bunny_chat_interactions.dart:152-215`）在 pivot 存在时用 `CustomScrollView(center: pivot)` + 两个 `SliverList.builder`，`anchor: reverse ? .38 : .5`，否则单 `ListView.builder`。
- 通知语义：`_timeline` 是 `ValueNotifier<List<BunnyTaskTimelineItem>>`（`bunny_task_activity.dart:60-73`）；每次 `_rebuildTimeline` 赋新 list 即触发一次时间线通知；live 文本 delta 只更新 `_timeline.live`（`ValueNotifier<BunnyTaskTimelineItem?>`），不通知持久列表。
- `build` 中 `_rows` 重建与 `SliverList` 按视口懒构建：已加载/构建的行数不等于屏幕实际挂载子视图数。探针中 50 条消息打开时 `itemBuilderCalls=53`（含前缀/尾部），追加 1 条/8 条时分别为 23/31 次（滚动后局部重建）。

## 5. V15 “50k 全量构建中位约 109.93 ms”的核实

- 在本基线仓库、`docs/`、`dsh-go/tooling/` 以及可读的 V15 交付目录 `/workspace/output/bunny-v15-surface-v15/` 中未检索到 `109.93` 的原始 JSON/日志或该指标的计算脚本；V15 的 `results-v15-perf.json` 只记录读请求/重建/帧请求/计时器唤醒计数（`task_detail_running_60s`: reads=61, rebuilds=240, frames=61, timerWakeups=107），没有 50k timeline 构建耗时字段。**因此该数字的来源无法在本次环境中独立验证，只能作为待核对的旧口述/旧工件数字引用。**
- 本次在同一类 Linux 沙箱、Flutter 测试 VM、合成事件下重新测量（最终数值见 `03-results.md` 与 `../dsh-go/tooling/bunny-reliability/v16-telegram/results/results-v16.json`）：50k 已加载全量构建中位约 80–130 ms 量级，和 109.93 ms 同数量级；但波动较大（排序+GC），不同机器不可直接对比。
- **实际触发频率**（探针实测）：
  - 正常打开 5 万事件库：只加载 50 条，初始 1 次全量构建（输入 50 条）。
  - 运行中空轮询 30 s：32 次请求、0 次重建、0 次页面重建。
  - live 文本流式变化 30 s：108 次轮询（约 3.6 次/秒）、0 次持久时间线全量重建、0 次页面重建；仅 108 次单条 live 构建与 live 通知。
  - 仅 todo/updatedAt 变化 15 s：17 次轮询、0 次重建、0 次页面重建。
  - 只有持久事件批次到达、旧页前插、加载更多、首次出现 live 才会 `_rebuildTimeline`；每次重建处理全部已加载事件，重复频率=带持久事件的轮询次数（每批事件一次，不是每条事件一次）。
- 所以不能假设“正常打开/每次 live 刷新都会做 5 万条全量构建”；但一旦用户已加载到 1 万/5 万且后台持续产生持久事件（例如长任务高频工具步骤），每个事件批都会付出全量构建与整页重建成本。

## 6. 与本仓相关的风险与边界

1. `bunnyBuildTaskTimeline([..._events, ?_live])` 每次都在 UI 线程同步执行，已加载 N 大时随 N 线性/近线性增长；50k 时 100 ms 量级可造成明显卡顿（但需真机验证帧率）。
2. 每批持久事件都会重建 `_TaskRows`（marks、activity groups、positions 等）并重新构建可见行；探针显示追加时 `itemBuilderCalls` 23–31 次，未测量真实 GPU/布局耗时。
3. `_TaskRows.items` 只有 `identical` 才复用；增量构建即使只改少数 item，仍须产出新 list 才能驱动 `ValueNotifier`；`_TaskRows` 重建成本仍然存在。
4. 列表通知粒度是一次整体 `ValueNotifier.value` 替换，不是逐项 `notifyItemInserted/Changed`；Flutter 侧靠 key/`findChildIndexCallback`/pivot 复用元素。
5. `bunnyTaskActivity` 有界 64 条，不是瓶颈；无需为它设计增量结构。

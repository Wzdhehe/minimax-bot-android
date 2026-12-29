# HANDOFF · Codex B（V16 任务时间线增量）

- 基线：`origin/fix/v15-combined @ 2335517184bbb50ae05b49c20772f4c023c64792`；产品代码当前未改。
- 事实基础：`01-callchain-v16.md`（调用链与全量点）、`03-results.md`（原始数值）。所有夹具在 `dsh-go/tooling/bunny-reliability/v16-telegram/`，可用 `--root` 独立复测。
- 关键事实：正常打开 5 万事件库只加载 50 条；全量重建真实触发只在持久事件变化、首次 live 出现、加载更早/更多时；todo/updatedAt 与 live 文本 delta 不触发。已加载 50k 时每次持久事件批全量构建约 82.7–105.1 ms（n=5），主要成本是复制+排序+逐事件合并+全量 item 构造；活动摘要扫描有界 64 条（最坏 0.07 ms），不是热点。

## 建议复用的机制

1. **尾部追加快速路径**：新增夹具已验证的增量候选思路——保留合并草稿/条目状态，只在严格递增尾部追加时更新受影响 key（tool/request/round/artifact 挂旧卡/单例消息），新条目按 `(seq, id)` 插入；不在每批事件上重排全表。
2. **明确回退条件**：出现非递增/重复 `seq`、乱序（新 `seq <= lastSeq` 且非简单重复）、旧页前插（`_loadEarlier`）、首次 live 出现（`_updateTail` 中 `_live != null` 且旧 `_live == null`）时回退 `bunnyBuildTaskTimeline` 全量重放，保持产品语义严格一致。
3. **批量合并通知**：一次 poll 的 N 条事件只产生一次 `_timeline.value` 通知（探针 append8：1 次重建、1 次通知）；不要按事件逐条 setState/通知。
4. **局部 live 通道**：保持 live 文本 delta 只走 `_timeline.live.value = bunnyBuildTaskTimeline([live]).single`，不写 `_events`、不触发全量重建；首条 live 出现仍走一次全量（因 `_updateTail` 会纳入 `[..._events, ?_live]`），需在增量函数中单独处理。
5. **上游可借鉴的锚点/可见行机制**（详见 `HANDOFF-codexA.md`）：前插记录可见锚点再恢复、只刷新挂载视图、批量更新合并到空闲批次；但不要照搬上游 `messages.indexOf` 线性定位与全范围 `notifyItemRangeChanged`/`notifyDataSetChanged(true)`。

## 应保留的现有实现

- 首屏两段请求与每页 50 条：`bunny_task_detail.dart:603-704`、`706-778`；后端默认 `limit=50`（`bunny-task-events.mjs:39-42,419-430`）。
- `_observeTail` 的任务投影裁剪（去掉 todos/todo* /updatedAtMs）与 `BunnyPollSnapshot`/`BunnyPollPace`（`bunny_task_detail.dart:272-286`、`bunny_poll_policy.dart`）。
- `_updateTail` 重建条件 `eventsChanged || hadLive || _live != null`（`302-310`）与 `_refreshTail` 的 `if (!changed) return`、live-only delta（`806-860`）。
- `_TaskRows` 的 `identical(items)`/focus 复用（`1172-1181`）、`positions/byMessage/byEvent`、`_pivot` 仅 >100 行（`1255-1257`）、`findChildIndexCallback`（`1272-1275`）、`BunnyChatList` 双 sliver + anchor（`bunny_chat_interactions.dart:152-215`）。
- `bunnyTaskActivity` 的 64 条有界扫描（`bunny_activity.dart:54-75`）和合并键/字段白名单语义（`bunny_tasks.dart:1010-1296`）。
- 现有测试：`test/bots/bunny_tasks_test.dart`（打开尾部/旧页、分页、工具思考合并）、`test/bots/bunny_performance_test.dart` 等不改断言。

## 最小改动

1. 先在纯模型层实现可测试增量构建（内部 API 即可），语义逐字段对齐 `bunnyBuildTaskTimeline`：tool 按 `tool:$toolCallId`、request 按 `request:$requestId`、round 按 `round:${roundId ?? seq}`、artifact 命中旧 tool 挂载否则独立、message/thinking/terminal 单例；跳过 `seq<=0`/`seq<=lastSeq`、permission 类型 message.user、空 thinking；最终按 `(seq,id)` 排序。
2. 在 `_rebuildTimeline` 接入：仅当本次为“纯尾部持久事件追加”时走增量，其它情况（`_load` 首次/前插/首次 live/乱序）回退全量；保持 `_timeline.value` 只赋一次新不可变 list。
3. 保持 `_TaskRows`/widget 模型不变，先验证“全量构建耗时”降下来且行为不变；不要同时重写列表 UI。
4. 若继续优化 `_TaskRows`：单独设计受影响行更新并维护 `positions/byMessage/byEvent/marks/activityGroups` 的等价性；先用现有 oracle + 探针证明 item list 一致，再考虑局部 rows 重建。
5. 不建议在本次改动里尝试把 `bunnyBuildTaskTimeline` 改成异步/isolate；先做确定性同步增量，避免改变时序与现有测试行为。

## 反例

- 不要假设正常打开会加载 5 万，也不要把 50k 作为默认首屏负载测试；不要为“压测 50k”改成一次请求大 limit（后端 `maxLimit=100`、默认 50，client 也不该绕过分页）。
- 不要因为 live 文本每 280 ms 变化或 todo/updatedAt 变化就重建持久时间线（探针：30 s live 流 108 次轮询、0 全量重建；todo 15 s 17 次轮询、0 重建）。
- 不要每条事件逐个 setState/通知（一次批量一次通知）；不要在热路径做 `messages.indexOf` 式逐条线性查找（上游编辑替换也是反例）。
- 不要删除/绕过 `_observeTail` 投影或把 `todos/updatedAtMs` 加回快照；不要去掉 `_rows` 复用判断、`findChildIndexCallback` 或 pivot 门限。
- 不要只优化到 `mismatches` 漏测就合入：必须覆盖旧卡被新事件修改（tool.finished、artifact 挂旧 tool、request.resolved、round.ended）、乱序/重复 seq、旧页前插回退、live-only。
- 不要把 `bunnyBuildTaskTimeline([live]).single` 的临时 live 状态并入持久 `_events` 或 cursor。
- 不要把宿主毫秒/计数换算成手机帧率或功耗，也不要把夹具候选直接宣称为产品实现已完成。

## 验收命令

```bash
# 全量复跑（干净树 + 一次性插桩副本 + 还原校验）
node dsh-go/tooling/bunny-reliability/v16-telegram/run.mjs \
  --root <V16工作树根> \
  --expect-head 2335517184bbb50ae05b49c20772f4c023c64792 \
  --with-probe

# 单独跑 oracle（改完增量后最先看）
cd <V16工作树根>/dsh-go/app
PUB_CACHE=/workspace/.tools/pub-cache HOME=/workspace/.home \
  /workspace/.tools/flutter/bin/flutter --no-version-check test --no-pub -r expanded \
  --concurrency=1 --dart-define=BUNNY_PREVIEW=true \
  ../tooling/bunny-reliability/v16-telegram/flutter/v16_oracle_test.dart
```

验收标准：
- `results-v16.json.ok=true`，bench/oracle/widget/probe 全部 PASS，`probe.restoredMatchesOriginal=true`。
- oracle `mismatches=0`、`oldCardChangesObserved>0`、`targeted-fixtures.mergeMatchesFull=true`、乱序/前插均 matchesFull。
- widget：5 万库仍只加载 50（请求无 afterSeq + afterSeq=49950），追加 1/8 精确 +1/+8 行，live-only cursor 不前进。
- probe：打开 50k `rebuildTimelineCalls=1, buildInputEvents=50`；30 s 空轮询 0 重建；append1/8 各 1 次重建且输入 51/59、通知 1；live 30 s 108 次轮询 0 全量重建；todo-only 0 重建。
- 性能不退化：1k/10k/50k 的 `append1/append8` 全量（或接入增量后对应指标）在 `results-v16.json` 中记录 n/中位/范围；接入增量后 50k 单条追加应低于当前全量中位 82.7 ms（参考候选 7.96 ms），且不得以放宽测试/改断言换取通过。

## 证据路径

- 调用链与全量点：`docs/research/v16-telegram/01-callchain-v16.md`
- 原始结果：`dsh-go/tooling/bunny-reliability/v16-telegram/results/results-v16.json`、`results-v16-probe.json` 与 `.log`
- 夹具说明：`dsh-go/tooling/bunny-reliability/v16-telegram/README.md`
- 插桩补丁/还原：`.../instrumentation/detail-probe.patch`、`RESTORE-EVIDENCE.md`

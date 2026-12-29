# V16 Telegram 与任务时间线研究结论（QA / qa/v16-telegram）

- 基线：`origin/fix/v15-combined @ 2335517184bbb50ae05b49c20772f4c023c64792`（tree `4c278f3c5b043a5ab87bd66a8b7d818ee91248e4`），独立工作树 `/workspace/v16-telegram`。上游：`TelegramMessenger/Telegram-Android @ 4a0740dc2a41e53bbb563eee9dafdcf3999bb8d7`（GPLv2，只读）。
- 方法：按 Android ARM64、`BUNNY_PREVIEW=true` 实际路径做源码追踪；全部数据为合成；离线夹具固定 seed、warmup=2、reps=5（n=5）；插桩只作用于一次性副本，原树未改，补丁可逆且哈希已核对。

## 一页结论

1. **正常打开 5 万事件库不会加载 5 万条**：只发 2 个 `task` 请求（`{sessionId}` 与 `{sessionId, afterSeq: 49950}`），加载最新 50 条；探针显示初始仅 1 次全量重建，输入 50 条，`taskRowsCount=50`，首屏构建/挂载 53 次 `itemBuilder`。加载 5 万需要用户手动翻 1000 页（每页 50）。
2. **全量重建真实触发频率低但条件明确**：只在持久事件到达、旧页前插/加载更多、首次出现 live 时 `_rebuildTimeline`；todo/updatedAt 变化、空轮询、live 文本流都不触发。探针实测：运行中 30 s 空轮询 32 次→0 重建/0 页面重建；live 文本流 30 s 108 次轮询（3.6 次/秒）→0 持久时间线重建、0 页面重建，仅 108 次单条 live 构建/live 通知；todo-only 15 s 17 次轮询→0 重建。只有每批持久事件会全量重建一次（不是每条事件一次）。
3. **已加载量大时成本量级**：50k 全量构建中位 open 105.096 ms（72.8–129.397）、单条追加 82.71 ms（68.328–124.872）、8 条批量 104.238 ms（91.857–126.778）；1k 约 6.3/5.9/5.9 ms；10k 约 9.1/9.3/9.2 ms。50k 单条追加的工作量：复制 50,001 事件、镜像排序比较 519,814 次、计数 Map 读取/包含 1,746,403 次、输出 32,399 条 timeline item；另有 `_rebuildTimeline` 的 1 次外层列表复制。瓶颈在“全量复制+排序+逐事件合并+全量 item 构造”，不在活动摘要。
4. **活动摘要扫描不是热点**：`bunnyTaskActivity` 仅反向扫描最多 64 条并遇屏障停止；真实尾部扫描 1–7 条（约 0.002–0.008 ms），构造的 64 条最坏尾部中位 0.07 ms（0.065–0.078 ms），192 次 Map 读取。
5. **增量 oracle 通过**：夹具侧候选采用“严格尾部递增快速路径 + 乱序/重复 seq/旧页前插回退全量重放”，在 5 个 seed、425 步随机序列逐步与产品全量 `bunnyBuildTaskTimeline` 比对：`mismatches=0`、`fallbacks=325`、观测到 279 次旧卡被新事件修改（tool.finished/artifact.delivered/request.resolved/round.ended 等）、丢弃重复/无效 seq 135 次；定向用例覆盖默认 50（50 事件→32 项）、跨页 tool 合并、权限决策（request 合并、permission message 跳过）、live-only（单条临时 thinking 且不写持久事件）、乱序（lastSeq=2000）与旧页前插（首项 seq=901）。
6. **增量候选速度参考（仅夹具）**：50k 单条追加 7.957 ms（4.768–10.005）、8 条批量 5.208 ms（4.474–9.278），相对全量约 10–20 倍；但候选仍每次物化全部 32,399 个 `BunnyTaskTimelineItem`，并非 O(delta) 输出，且未解决 `_TaskRows` 全量构造，产品化前需进一步设计。
7. **V15 “50k 全量构建中位约 109.93 ms”**：在仓库、`docs/research` 与可读 V15 交付目录中未找到该数字的原始工件或脚本（V15 perf JSON 只有读/重建/帧/计时器计数）。本次同环境复测得 50k 中位 82.7–105.1 ms，量级一致，但不能确认旧数字的计算条件；**该数字只能当作旧报告口述，不可当作本版本可复现基线**。
8. **上游 Telegram 对照**：常规新消息尾部到达是逐条 `notifyItemChanged/Inserted`（但每条先在 `messages` 线性找 `placeToPaste`）；删除收尾对**全部已加载消息**发 `notifyItemRangeChanged(messagesStartRow, size)` + `updateVisibleRows`；`updateAllMessages` 直接 `notifyDataSetChanged(false)`；编辑批量经 `doOnIdle` 后逐条 `messages.indexOf` + `updateRowAtPosition`，部分 `replace=true` 回退 `notifyDataSetChanged(true)`；历史前插有锚点 `scrollToPositionWithOffset` + range 通知，但多处分支回退全量；Adapter 每个 notify 覆写先 `updateRowsInternal`，`updateRowsSafe` 行几何变化即全量。可借鉴的是“增量通知 + 锚点 + 可见行刷新 + 空闲批处理”，不可照搬其线性定位/全量回退与 GPL 源码。

## 风险与未覆盖

- 未覆盖：Android ARM64 真机/APK 构建、真实 WebView/滚动帧率、耗电/刷新率/Doze；上游 Telegram 未编译未运行（离线无 Android 工具链，`MessagesAdapter.java` 404 未取得）；无微信/QQ 内部实现推测。
- 宿主测试的毫秒数与计数是 Flutter 测试 VM 的合成负载，**不能换算为手机帧率或功耗**。
- 增量候选只存在于夹具，未提交任何产品代码；`_TaskRows`/`marks`/`activity groups`/`positions` 的全量重建仍未优化，是下一热点。
- 探针通过 `detail-probe.patch` 在一次性副本插桩并反向还原；原始/打补丁/还原哈希一致（见 `instrumentation/RESTORE-EVIDENCE.md`）。

## 下一步

1. 产品侧（Codex B）按 `HANDOFF-codexB.md` 实现最小增量构建（保语义、可回退），保留现有 50 条分页、`_observeTail` 投影、live-only delta、行复用与 pivot/锚点；先让 oracle + 三套探针在改动后全绿，再评估 `_TaskRows` 增量。
2. 对应 Codex A 按 `HANDOFF-codexA.md` 用上游证据补齐方案讨论；不要引入上游源码/依赖。
3. 真机/APK 能力具备后，在 Android ARM64 复测打开/前插/高频持久事件时的帧耗时与功耗；在此之前只报宿主计数与合成耗时。

## 复现命令与证据

```bash
node dsh-go/tooling/bunny-reliability/v16-telegram/run.mjs \
  --root /workspace/v16-telegram \
  --expect-head 2335517184bbb50ae05b49c20772f4c023c64792 \
  --with-probe
```

- 一页结论：本文件；调用链：`01-callchain-v16.md`；上游证据：`02-telegram-upstream.md`；结果明细：`03-results.md`。
- 原始结果：`dsh-go/tooling/bunny-reliability/v16-telegram/results/results-v16.json`、`results-v16-probe.json`、`bench-flutter.log`、`oracle-flutter.log`、`widget-flutter.log`、`probe-flutter.log`。
- 交接：`HANDOFF.md`、`HANDOFF-codexA.md`、`HANDOFF-codexB.md`；夹具说明：`dsh-go/tooling/bunny-reliability/v16-telegram/README.md`；插桩补丁：`.../instrumentation/detail-probe.patch`。

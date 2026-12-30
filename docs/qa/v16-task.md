# V16 · Codex A · 任务时间线增量更新

产品固定起点 `2335517184bbb50ae05b49c20772f4c023c64792`，分支 `fix/v16-task`。
独立只读对照 `qa/v16-telegram@38ea8c4e64d1533ac29b2c55ca507e348037ae5a` 的
`docs/research/v16-telegram/HANDOFF{,-codexA,-codexB}.md`、01 调用链、原始 oracle/probe 日志和工具。只借鉴增量定位、按批通知与稳定锚点。没有合入研究提交、Telegram 源码或候选实现。

## 调用链与修复

- Android ARM64 Preview 的 Flutter 入口为 main.dart:38 → bunny_home.dart:2676 新路由 → BunnyTaskDetailPage。V10_WIRING 只在兼容测试生效。保留首屏取尾部 50、滚动跟随条件、审批归属、Todo、未读、轮询节奏和 bunny_activity.dart:54 的 64 条上限。
- V15 bunny_task_detail.dart:314 将全部事件和临时项展开，bunny_tasks.dart:1010 再复制排序，全量聚合后又排草稿。bunny_task_rows.dart:14 重算 marks、分组、positions 和消息索引，打开活动面板还会全表查找。红测在 1000 条合成消息后加 1 条，旧顶层事件 Map 读 19907 次，预期 0。换成产品投影通过。
- 每页持有一个投影。按 seq 严格递增的批复用同一字段白名单和 toolCallId、requestId、roundId 草稿，附件按 toolCallId 找归属，缺失归属遵循旧版独立文件语义。seq 不要求连续，迟到补洞时重放。按首次触达顺序每草稿只发布一次。
- 条目、活动组、文件及行快照用带子树大小的持久 AVL 路径复制。键是 (seq, slot)，旧卡补文件时不重编号后续行。查找行及反查位置 O(log n)，焦点请求只隐藏一个秩。单批变动 k 项的树操作 O(k log n)，索引和原始 growable buffer 按摊销计，内存随已加载历史线性增长。保留局部 live 通知，首次 live 只覆盖显示根，持久化时直接从持久根更新。移除或销毁时释放索引。
- 首载、显式刷新、更正和前插按现有缓冲重建。乱序、重复重放并计数。冲突重复保守继续重放以保持旧版非稳定排序的等序结果。旧卡缺时间后补齐时另计 retimeFallbacks 并重算行，避免污染相邻日期分隔。生产不双跑。
- 阶段验证：首轮随机差分 5 seeds / 425 步，旧卡变化 279 次，0 差异。现有任务、活动、时间标记、Worker 滚动与性能套件通过。下述复核使用固定 V15 独立代码作对照。

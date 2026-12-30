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

## 可复现步骤

Linux x86_64，Flutter 3.47.9 stable，Dart 3.13.7，JIT Flutter test，已有离线依赖和测试字体。产品、QA 通过独立 worktree 核对，未改锁。只用合成数据。先抓取两个固定对象，确认 QA 的 FETCH_HEAD。以下在产品工作树根执行，要求测试副本具备本机匹配的 Flutter package_config 和依赖（本次复制已有 .dart_tool、.flutter-plugins-dependencies，DSH_TEST_FONT_DIR 指向离线字体）。脚本会拒绝在 Git 树内插桩。

```bash
git fetch origin refs/heads/qa/v16-telegram
test "$(git rev-parse FETCH_HEAD)" = 38ea8c4e64d1533ac29b2c55ca507e348037ae5a
git merge-base --is-ancestor 2335517184bbb50ae05b49c20772f4c023c64792 HEAD
git rev-parse HEAD
root=$PWD
scratch=$(mktemp -d)
git archive HEAD dsh-go/app dsh-go/packages packages/mbot_settings | tar -xC "$scratch"
app=$scratch/dsh-go/app
flags=(--no-pub --concurrency=1 --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true -r expanded)
# 在副本中准备上述依赖，并在未插桩时执行
(cd "$app" && dart analyze lib/bunny/bunny_task{_detail,s,_activity,_rows}.dart lib/bunny/bunny_v16_sequence.dart test/bots/bunny_v16_task_test.dart)
(cd "$app" && flutter test "${flags[@]}" test/bots/bunny_{v16_task,tasks,worker_scrolling,activity,timeline,performance,v12_workbench}_test.dart)
python3 dsh-go/app/test/bots/bunny_v16_fixture.py "$app" --probe
(cd "$app" && flutter test "${flags[@]}" test/v16fixture/v16_widget_{probe,contract}_test.dart)
# 另取干净副本，按上方步骤准备离线依赖，重新设置 app
# 不加 --probe，排除页面计数器对耗时的影响
python3 dsh-go/app/test/bots/bunny_v16_fixture.py "$app"
(cd "$app" && flutter test "${flags[@]}" test/v16fixture/v16_{oracle,compare}_test.dart)
```

夹具从 git show 读取固定 QA 的生成器和断言，改为实例化产品 BunnyTaskProjection。V15 的草稿、全量函数和行计划只在临时副本中改名并编译。每步额外执行真实 _TaskTimeline.update，分别带/不带 focus 比对行键、反查、文件顺序、活动成员、marks、消息与事件定位。探针的 buildInputEvents 沿用旧断言，表示已加载逻辑事件数（含 live），actualBatch 单列本次持久输入。未执行旧 run.mjs 的候选实现打分或对产品工作树打补丁。
## 已加载混合历史的尾部追加

被测产品与夹具 `466a25570d317bc377f3596d8a5ab8801dd2d3b7`。V16EventStream(seed=20261230) 先生成历史，再追加普通助手消息。每格预热 2 次、记录 5 次，同一进程同输入对照。表内单位为宿主微秒，中位数 [最小, 最大]。范围包含投影、行计划、时间标记和一次有界活动摘要，不含网络、首载、界面布局或 GPU。旧函数收到已拼好的持久缓冲，新路径还包含追加写入。计数另跑包装历史 Map 的预热轮，耗时轮不用包装。临时节点计数包含旋转分配，未计运行库容器扩容，无法据此推算堆字节。主机 2 核配额，有其他验证进程并行，尤其小样本有抖动。

|历史+新增|V15 μs|增量 μs|旧 Map 访问 前/后|生成条目 前/后|构造行 前/后|增量树节点|
|---|---:|---:|---:|---:|---:|---:|
|1000+1|18985 [15813, 53060]|283 [206, 1607]|27042/0|652/1|668/1|26|
|1000+8|15711 [14240, 56887]|284 [246, 4938]|27079/0|659/8|675/8|208|
|1000+10|21228 [12937, 52959]|1259 [212, 6018]|27091/0|661/10|677/10|260|
|10000+1|229344 [178121, 338642]|121 [110, 4047]|323206/0|6492/1|6667/1|32|
|10000+8|314309 [204745, 719315]|243 [159, 1839]|323281/0|6499/8|6674/8|256|
|10000+10|232031 [145409, 544674]|191 [159, 314]|323301/0|6501/10|6676/10|320|
|50000+1|800799 [797537, 1732103]|113 [110, 154]|1746370/0|32399/1|33334/1|37|
|50000+8|934904 [649476, 1876089]|252 [164, 1022]|1746475/0|32406/8|33341/8|296|
|50000+10|796471 [594043, 1145913]|175 [151, 373]|1746521/0|32408/10|33343/10|370|

- 9 组每组 7 批（含 2 次预热），63 批普通追加全部走增量，0 全量回退，每批 1 次通知。V15 每次展开和排序副本至少复制 2×(n+k) 个事件引用，另做 2 次排序、1 次整表重建。增量每批向原缓冲写 k 个引用，显式历史数组复制、全表排序、全量重建均为 0。旧 Map 访问是 QA 包装器计数（含 payload），不是访问的独立对象数。追加助手消息在首项即停止摘要扫描，其他类型仍可能读到前面最多 64 条。
- 对抗序列 5 seeds (1/7/20261230/424242/99991)，425 步中普通路径 100，重放 325，差异 0，旧卡变化 279。生成器先插入超前 500 的序号，随后多批仍低于最高序号，不能把这个回退比例作为线上发生率。定向补页、乱序合计 2 次回退。一次连续 10000 项活动组首次 live、落盘、旧工具结束及补文件共 3 次通知，0 回退。单独宿主压力检查 50000 个乱序 (seq, slot)，4546 次替换，逐项校验新旧快照与反查通过。

## 接线与边界

- 主控无需新增 API。保留 task 接口、按 sessionId 打开独立路由与覆盖页暂停机制。原始页仍须通过 bunnyParseTaskPage 的会话、严格递增与 cursor 验证。畸形回包不通过投影绕过校验。显式历史更正须替换缓冲后调用 rebuild，不能原地改已发布 payload。
- 没有增设轮询、全局缓存或抢焦点逻辑。维持 _browserChanged 的当前会话和底部跟随门槛，审批、浏览器控制权和主聊汇报仲裁未改。跨会话 WebView 接管期间审批与汇报是否抢焦点仍需主控联测。
- 更早历史前插、显式重载仍涉及全量重放，超长变高列表布局、用户阅读位置之前新增文件引起的几何变化、低内存下 GC 与路由栈长期保留需真机复核。未测 Android ARM64 Profile、真实 120 Hz、耗电与内存峰值。无需把 5 万条预加载到手机，建议用合成分页逐步加载，分别采样大幅反向 fling、首条 live、旧卡补文件和切回浏览器。不发布 APK。

## 验收记录

|阶段与范围|PASS|FAIL|备注|
|---|---:|---:|---|
|开发中组合回归|94|0|上述 7 个 bots 文件（当时新增测试 1 项）及 QA oracle、widget contract，Flutter 输出 06:11|
|466a255 纯产品 tasks + v16_task|46|0|02:09，含新增 4 项，取消重试、重复恢复、历史更正、上滑后追加 10 条保持 offset=100 与第 5 条屏幕坐标|
|466a255 临时插桩|10|0|01:53，4 项专项重跑、3 项原探针、3 项原 widget 契约|
|466a255 独立 V15 差分及同机对照|4|0|02:01，2 项 oracle、长历史对照、巨型活动组|
|Dart analyze|1|0|产品五个 Dart 文件及专项测试无问题|

Flutter 时间为测试器日志耗时，不含环境准备。分次结果重叠，不相加。提交版本去重 56 项 Flutter 通过。初始红测不计通过。未执行完整 App 套件、ARM64 构建或真机，未触碰签名、CI、锁文件、上游 pin。

合成时钟下，50000 库请求为无 afterSeq、afterSeq=49950，取尾部 50 行。空闲 30 秒 32 次轮询、Todo 元数据 15 秒 17 次轮询，均无列表通知。追加 1/8 的 actualBatch 为 1/8，逻辑总量 51/59，通知各 1 次。首条 live 通知 1 次，流式 30 秒 108 次局部通知、0 次列表通知、持久 cursor 不前进。既有性能回归中 4 个活动路由的尾部请求为 [62,0,0,0]。这些是模拟时钟、合成页面结果。

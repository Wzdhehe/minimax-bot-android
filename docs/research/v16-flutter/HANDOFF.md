# V16 Flutter · 给 Codex C 的 HANDOFF

## 0. 依据与边界

- 基线：`origin/fix/v15-combined @ 2335517184bbb50ae05b49c20772f4c023c64792`；本任务只读研究与测试，未改产品代码、
  既有测试、锁文件、CI、签名、上游 pin，未合入联合分支/未建 PR/未发布 APK。
- 证据：`docs/research/v16-flutter/evidence/summary.json`（n/中位数/范围/按场景分类）、
  `evidence/flutter.log`（5 次重复+预热）、`evidence/flutter-mcode08-reference.log`（原夹具同环境复验）、
  `evidence/v16-instrumentation.json`（重建类型/键、计时器/帧栈样本）、`evidence/instrumentation/`（一次性副本叠加补丁与还原哈希）。
- 详细归因见 `04-ATTRIBUTION.md`；上游对照见 `02-UPSTREAM-COMPARE.md`；调用链见 `01-CALLCHAIN.md`；
  后台提问测试见 `05-BACKGROUND-QUESTIONS.md`。
- **所有计数是 Linux Flutter 测试绑定计数，不是手机帧率/CPU/功耗。** 真机 ARM64 / WebView / 真实 IME / 真实网络未验证。

## 1. 建议复用的机制（本仓已有，不要再造一套）

1. **反向消息列表与跳转**：`BunnyChatList`（`bunny_chat_interactions.dart:152-214`）默认 `reverse=true`，普通时
   `ListView.builder + findChildIndexCallback`，远跳时 `CustomScrollView(center: pivot, anchor:.38)` + 两个
   `SliverList`；保留 `_ChatAnchor` / `_ChatDecoration` / `_mountedRows` / `locate` / `_ChatRowCache`
   （`bunny_chat_rows.dart:29-186,255-293`）的定位、未读线、高亮与有界缓存。
   **不要**为了“像 flutter_chat_ui”引入 `provider` / `diffutil_dart` / `scrollview_observer` / `CrossCache`。
2. **局部 notifier，而不是全局重建**：`_widgetDraft`、`_activity`、`_steer`、`_highlight`、`_showJumpToBottom`
   已让 streaming/thinking/引导按钮只重建局部（`bunny_home.dart:4284-4300`，`bunny_main_steering.dart:83-101`）。
   继续沿用 `ValueListenableBuilder`/`ListenableBuilder`，不要把高频变化重新塞回整页 `setState`。
3. **单飞轮询与代次保护**：`_poll` 的 `_progressInFlight` + 单次 trailing `_progressDue`（`bunny_home.dart:1384-1449`），
   `_refreshTaskInbox` 的 `_taskInboxFetching` + `_inboxTrailing` + `epoch == _visibilityEpoch`（1452-1529），
   `_loadOlder` 的 `_paging` 单飞（1348-1356），`generation` 防过期响应（996-1029 等）。任何优化必须保留这些不变量。
4. **可见性/生命周期门控**：`_ChatVisibility`（`bunny_chat_rows.dart:281-293`）→ `_visibilityChanged`
   （`bunny_home.dart:729-760`）；`didChangeAppLifecycleState`（943-977）在 hidden/paused 取消非本地 turn 的
   `pollTimer` 与 `_taskInboxTimer`、清行缓存、`_backgrounded=true`；`_trackInbox` 定义在 `bunny_foreground.dart:14`。
   保留 `_visibilityEpoch`、`_backgrounded`、`_localTurnAuthorized` 判定，避免优化引入后台唤醒。
5. **审批/后台提问共享闩锁与折叠队列**：`ApprovalLedger.shared`（`bunny_permission_panel.dart:17-93`）只存 id、
   不存参数，`closed/busy/uncertain` 防重复；`BunnyApprovalQueue`（142-300）
   - `initState/didUpdateWidget` 里 `mini = backgroundOnly && publicBrowserIds.isEmpty`（172,177-188）——到达不自动展开；
   - `schedule()`（191-214）只为最近 `expires` 建 1 个 Timer，相同 deadline 且活跃时去重；
   - build 用 `ListenableBuilder(ApprovalLedger.shared)` 去重/过滤，标题 `任务待处理 · N`，
     `KeyedSubtree(ValueKey(current.id))`，可选 `skip_next`，`restore`/`minimize` 键；
   - `backgroundOnly = liveBrowser && approvals.isEmpty`，`questions` 是 ask requestId 集合（`bunny_home.dart:4391-4395`）；
   - `liveBrowser` 时任务请求不进 tail（4102-4107），所以不会与 `_taskRequestBubble` 重复。
   保留“默认折叠、手动展开一次、不重复、不抢焦点、草稿文本保留”。
6. **现状已验的清理路径**：`BunnyHome.dispose`（996-1029）、`_QueueState.dispose`（216-221）、
   `BunnyThinkingDots.dispose`（`bunny_motion.dart:97-101`）；扩展夹具销毁场景实测 30 s 后 0 timer/0 唤醒/0 帧/0 读。
7. **夹具/验收**：沿用 `dsh-go/tooling/bunny-reliability/v16-flutter/run.mjs` 的
   “一次性副本 + 只叠加测试文件 + 树哈希还原证据”；新增优化后用同命令复跑并对比 `summary.json`。

## 2. 应保留的现有实现（避免优化时退化的行为）

- 主聊保留 composer 与草稿（V15 的 `draftVisible=true`），不因后台审批/提问把草稿输入框移走或清空；
  折叠入口 `bunny.approvals.restore` 一直在，不自动弹出或切换卡片。
- `liveBrowser` 时把其他任务的权限/提问放在折叠队列而不是消息流尾行的气泡；`_taskRequests` 到达只新增一次；
  同 id 不重复卡（`seen` 去重 + `ApprovalLedger.closed`）。
- 进度/收件箱的单飞、trailing、12 s 超时、4/8/16/30 s 退避、`epoch/generation` 丢弃过期响应；
  不因优化新增第二个周期 timer、提高轮询频率或把 `task/inbox` 改成逐秒请求。
- `history` 分页 `nextCursor` 与 `mergeBunnyOlder` 的合并语义（已加载 48 vs DB 600 vs 渲染 8 要维持分开口径）。
- `bunny-preview.mjs` 当前 `taskReport:{reportKey, taskId, title, state, createdAtMs}` 契约；不混入旧 `reportReply`。
- `_ChatRowCache` 双上限与内存压力清理、页面销毁清理；不缓存完整文件/段落/交互回调。

## 3. 最小改动建议（按优先级）

### P1：收件箱快照未变时不要整页 `setState`（当前 8077 重建的主因）

- **证据**：`main_browser_approval_60s` 读 15（全 `task/inbox`）、重建 8077；`buildsByKey` 显示每条消息行、
  `__browser__bunny_main`、折叠入口等每 key 均 14 次，等于 14 次整页 `BunnyHome` 重建（~577 widget/次）；
  与焦点无关（unfocused 仍 8077，covered 8053）。
- **最小改动位置**：`bunny_home.dart:1510-1512` 的 `if (requests.isNotEmpty || _taskRequests.isNotEmpty)
  setState(() => _taskRequests = requests);`
  - 先比较新 `requests` 与当前 `_taskRequests` 的不可变签名（`requestId + kind + status + question + expiresAtMs + task.sessionId/latestSeq`），
    若相同则跳过 `setState`（仍需执行本轮的 `_workersActive`/退避/首轮的 `_dispatchPending()` 等副作用，按现有顺序保持）；
  - 需要视觉变化（新增/移除/状态/问题/截止变化）时才 `setState`；首次到达保持即时折叠入口出现；
  - 阈值是 0 新依赖、0 新 timer。**不要**直接把 `_taskRequests` 改成全局 `ChangeNotifier` 让每行订阅（会退化回上游反例）。
- **可选第二步（如 P1 仍不够）**：把 `_taskRequests` 变成 `ValueNotifier<List<BunnyTaskInboxEntry>>`，只在
  `BunnyApprovalQueue(pendingPermissions...)` 与 tail 相关位置包 `ValueListenableBuilder`，将整页重建降为局部重建；
  但必须同时更新所有读取 `_taskRequests` 的地方（含 `pendingPermissions`、`_taskRequestBubble`、`_dispatchPending`），改动更大，建议先做签名相等跳过。
- **验收**：扩展夹具 `main_browser_approval_60s`：`rebuilds` 中位数应从 8077 明显下降（目标：仅到达/状态变化时重建，
  稳态不再每 4 s 整页重建）；同时 `reads` 仍 15、`frames`/`wakes` 不高于基线（59/136）、`draftVisible=true`、
  `approvalRestoreShown=true`、`draftFocusedAfter=true`、`draftText=性能草稿`；`idle_main_600s` 仍 23 读/0 重建/0 帧；
  原 MCode08 夹具参考值只作为历史对照（产品改动后原夹具重建数自然变化，不要为保持 8077 而阻止优化）。

### P2：页面被路由覆盖时跳过不可见整页重建（覆盖场景 8053 重建）

- **证据**：`main_browser_approval_60s_covered` 读 15、重建 8053、帧 15、唤醒 15；路由 push 后草稿失焦，
  但 `active:true` 使 `_trackInbox` 仍为 true，收件箱仍每 4 s 触发整页 `setState`（页面不可见）。
- **最小改动**：在 `_refreshTaskInbox` 更新状态但 `!_inboxVisible`（或 `_covered`）时不要 `setState` 整页；
  记录 dirty/在回到可见时（`_visibilityChanged` 或 didChangeDependencies）补一次同步；保留 `_workersActive` 读与退避规则。
  **不要**一刀切停掉所有收件箱读（产品可能在后台 worker 运行时需要获知新请求）。
- **验收**：`covered` 场景 `rebuilds` 接近 0（保留必要的 1 次恢复同步），`reads` 仍 15（或产品决定降低时需说明），
  返回主聊后折叠入口/待处理卡立即正确；`background` 仍 0 读/0 重建/0 帧；`dispose` 仍 `disposeClean=true`。

### P2：草稿逐键触发的多个 builder 合并/测量缓存（1640 重建）

- **证据**：`busy_main_typing_20` 重建 1640 vs 有焦点空闲 85；20 次输入约 +1555（≈82/次键入）；
  `buildsByKey` 中 `bunny.steer` 20 次；`buildsByType` 中 `ValueListenableBuilder<TextEditingValue>` 40 次
 正是 2 条逐键监听链（`bunny_main_steering.dart:83-101` 的 `_guideButton` 与 `bunny_home.dart:3810-3830` 的展开按钮；
  另外 `bunny_home.dart:3852` 发送按钮 builder 在本场景被停止按钮替换）；同时 `EditableText`/InputDecorator/Focus/overlay
  随文本与选区更新产生其余重建。
- **最小改动方向**（任选其一，先小后大）：
  1. 将展开按钮的 `TextPainter.layout` 测量结果按 `(text, style, maxWidth, textScale, maxLines)` 缓存（可用已有页面级缓存思路，
     LRU/上限小，内存压力清理）；文本长度明显不足 2 行（如不含换行且长度短）时跳过 layout，避免每次键入布局；
  2. 评估将 `_guideButton` 的 `ValueListenableBuilder<TextEditingValue>` 与发送/展开判断合并为一个局部 builder，
     或只在 `waiting && active`/可展开条件下挂载监听，避免空闲/忙碌态无效监听；
  3. 不要在 `draft` listener 里调用 `setState` 整页或 `_onComposerSize` 无条件 `setState`（当前 `_MeasureSize` 只在高度差 ≥0.5 才 setState，保留）。
- **验收**：`busy_main_typing_20` 重建中位数低于 1640，`bunny.steer` 出现、草稿文本「输入-20」、`draftFocusedAfter=true`、
  `stopVisible=true` 不变；`busy_main_idle_focus_20s`/`nofocus` 不增；`frames` 不高于 40、`wakes` 不高于 130（注意其中 `other 20`
  是测试绑定 `idle` timer，不应试图在产品代码里消除）；相关既有 `bunny_v15_work_test.dart` 等通过。

### P3（产品决定）：展开审批/提问卡时是否保留可见停止入口/输入框

- **现状（源码 + widget 测试均已核）**：`bunny_permission_panel.dart:239-252` 折叠分支显示 `restore + composer`；
  展开分支 `254-299` 只返回审批卡，`widget.composer` 不在树中，因此展开时 `bunny.draft`/`bunny.stop` 不可见但草稿文本
  （由 `BunnyHome` controller 持有）保留，最小化后恢复；到达/展开/skip_next/轮询均不把焦点移入审批卡（测试 25 项 PASS）。
- 如果验收要求“展开时也保留停止入口/输入区”，最小改动是在展开分支卡片下方渲染 `widget.composer`（或头部保留一个
  停止按钮），并回归高度约束/键盘；但这是对既有审批面板布局的产品变更，需产品确认。若不改，请在文档中明确该行为，
  不要把“草稿文本保留 + 最小化恢复”误判为丢失。

### P3：无焦点/后台的光标 timer（可选，仅真机验证后再做）

- 有焦点 136 唤醒/59 帧 vs 无焦点 16/15：120 唤醒/44 帧来自 `EditableText` 光标 blink（测试绑定）；
  这属于保留 composer 聚焦的成本。若产品要在浏览器会话期间进一步降耗，需在 ARM64 真机测输入法/键盘/刷新率后决定
  （例如失去可见性时不自动聚焦，但**不要**在后台请求到达时强制 unfocus 草稿，否则破坏 V15/V16 的草稿保留与无抢焦点断言）。
- 后台测试绑定下 `EditableText` timer 仍会唤醒（121）但 0 帧/0 读/0 重建；不要据宿主计数断言真机后台功耗。

## 4. 反例（明确不要做）

- **不要**整包照搬 `flyerhq/flutter_chat_ui` 或引入 `provider`/`diffutil_dart`/`scrollview_observer`/`cross_cache`；
  它是独立 workspace 项目（Apache-2.0，`flutter_chat_ui 2.12.0` / `flutter_chat_core 2.9.1`），不是本仓的业务页面实现。
- **不要**给每条消息行注册全局广播/ChangeNotifier 监听并在回调里按 id 过滤（上游每行 `operationsStream.listen`
  在挂载行多时是 O(挂载行) 回调）；更不要用 provider 重建整页。
- **不要**在 build 里用 `DateTime.now()` 计算分组/过期（上游 `_resolveGroupStatus` 反例），重复重建会抖动；
  审批截止用 `_QueueState` 单 timer + wall-clock 检查即可。
- **不要**把审批 request 参数/问题正文放进 `ApprovalLedger`（它只存 id；保留隐私/内存边界），不要绕过
  `busy/closed/uncertain` 防重复闩锁。
- **不要**在 `liveBrowser` 时把任务请求同时放折叠队列和消息流气泡（当前 tail 排除，避免重复）；不要自动展开/自动聚焦。
- **不要**为降低重建而删掉草稿保留、折叠入口、停止入口或 `backgroundOnly` 逻辑；不要为 40→136 的差异把浏览器场景
  composer 卸掉（V14 的 `draftVisible=false` 正是回归前的行为）。
- **不要**把 `_trackInbox` 全关来换覆盖场景 0 读；后台/覆盖/活跃 workers 的语义不同（`bunny_foreground.dart:14`）。
- **不要**改 `taskReport` 的 5 个键或把旧 `reportReply` 混入当前 `taskReport` 行；不要改锁文件/CI/签名/上游 pin/原测试断言。
- **不要**把 Flutter 测试绑定计数写成手机帧率/功耗/FPS 结论；也不要用宿主计数替代 ARM64 真机验证。

## 5. 验收命令

基线/当前交付复跑（独立 `--root`，固定 seed，预热 1 + 实测 5 次，含 MCode08 参考夹具）：

```bash
cd /workspace/v16/flutter
node dsh-go/tooling/bunny-reliability/v16-flutter/run.mjs \
  --root /workspace/v16/flutter \
  --repeats 5 --warmup 1 --seed 20261230 \
  --out docs/research/v16-flutter/evidence \
  --include-reference
```

快速冒烟（2 个新测试文件、1 次无预热，约几十秒）：

```bash
node dsh-go/tooling/bunny-reliability/v16-flutter/run.mjs \
  --root /workspace/v16/flutter --repeats 1 --warmup 0 --seed 20261230 \
  --out /tmp/v16-smoke
```

runner 行为：只复制 `dsh-go/app/{lib,assets,android,pubspec*,l10n.yaml,.metadata,analysis_options.yaml}` 与
`dsh-go/packages`、`packages` 到一次性目录；叠加 `test/v16_flutter/` 三个测试文件；运行
`flutter pub get --offline --enforce-lockfile` 与 `flutter test --no-pub -r expanded --concurrency=1
--dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true --dart-define=V16_SEED=... --dart-define=V16_REPEATS=...
--dart-define=V16_WARMUP=... --dart-define=V16_OUT=...`；随后删除叠加文件并比对树哈希（`instrumentation/restore.json`）。

预期当前基线（未优化前）关键验收点：

- `flutter.status=PASS`、`reference.status=PASS`、`taskReportContract.passed=true`、`productCheck.appMatchesBaseline=true`、
  `productCheck.outsideAllowed=[]`、`disposable.productRestored=true`、`disposable.overlayRemoved=true`。
- 12 个场景 `n=5`；MCode08 四场景参考值：`23/0/0/24`、`15/8077/59/136`、`34/1640/40/130`、`61/240/61/107`。
- `widgetChecks`：`background_questions_collapse_expand status=PASS checks=25`。
- 扩展夹具参考中位：`main_browser_approval_60s` 15/8077/59/136；无焦点 15/8077/15/16；覆盖 15/8053/15/15；
  后台 0/0/0/121（仅测试绑定光标）；销毁 `disposeClean=true`；`history_paged_600_24` 24→48 / db 600 / 渲染 8；
  `task_detail_running_60s` 61/240/61/107。

优化后的验收（Codex C）：

```bash
cd /workspace/v16/flutter
git diff --stat   # 只改产品目标文件，不加依赖/锁文件/CI/签名
git diff --check
# 重新跑上面的 run.mjs；检查 summary.json 中：
#  - main_browser_approval_60s.rebuilds 中位数低于 8077，reads=15，frames<=59，wakes<=136,
#    且 flags draftVisible/approvalRestoreShown/draftFocusedAfter=true
#  - main_browser_approval_60s_covered.rebuilds 接近 0（若做 P2），reads 行为已解释
#  - busy_main_typing_20.rebuilds 中位数低于 1640（若做 P2），draftValue=输入-20/guideVisible/stopVisible 不变
#  - idle_main_600s 仍 23 读/0 重建/0 帧；background 仍 0 读/0 重建/0 帧；disposeClean=true
#  - widgetChecks 仍 PASS（25 项）
#  - flutter/reference 均 EXIT=0 且 taskReport 5 键契约仍 passed
```

## 6. 未覆盖与风险

- 未构建 APK、未用真机/Android ARM64/WebView/真实 IME/真实网络；宿主计数不可换算为设备帧率或功耗。
- 上游 `flutter_chat_ui` 只做了固定提交 `ba7b2ebc...` 的只读对照，未运行其测试/构建/依赖安装；未复制其源码。
- 后台提问 widget 测试验证折叠、一次手动展开、无重复、无程序化抢焦点、草稿文本保留、折叠态/最小化后停止入口与一次 `stop`；
  不覆盖真机键盘、无障碍焦点、多屏/横竖屏、真实审批回执。
- `taskReport` 只做了当前 `bunny-preview.mjs` 源码契约与静态检查，未启动 Preview 服务做端到端投递。
- 若后续产品决定在展开审批卡时重排 composer（P3），需重新检查键盘 inset、安全区、滚动位置与草稿焦点，并在真机复测。

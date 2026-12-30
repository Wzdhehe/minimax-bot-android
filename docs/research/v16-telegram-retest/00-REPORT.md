# V16 联合复验报告（Telegram/任务时间线 / qa/v16-telegram-retest）

- 被测：`origin/fix/v16-combined @ cc5a6d9b59a3cb5f691fda362499b67ffdd2d3af`（tree `2f9ebe3da74d157e5dc150112a2893ab0e296b6f`，subject `Isolate inbox answers and late receipts across V16 owner changes [skip ci]`）。
- 对照：V15 `2335517184bbb50ae05b49c20772f4c023c64792`；旧复验保留在 `qa/v16-telegram @ 38ea8c4e64d1533ac29b2c55ca507e348037ae5a`（`/workspace/v16-telegram` 及其旧结果 ZIP 未改动）。
- 分支/工作树：`qa/v16-telegram-retest`，只读被测工作树 `/workspace/v16-telegram-retest`；未修改产品源码、旧测试、依赖、锁文件或 CI；全部数据为合成，不触发 APK、真实账号、付费模型或手机。
- 复核口径：历史复验指令开头已用 `git ls-remote` 核对远端完整 SHA（fix/v16-combined、fix/v15-combined、旧 qa/v16-telegram 均与上述一致，且当时无 qa/v16-telegram-retest）；本轮后续网络 `git fetch`/第二次 `ls-remote` 遇到 TLS 失败/超时，但本地对象完整，`git archive`、`git show` 与测试均从本地对象完成。
- 运行环境：Linux x64 沙箱，Node `v22.19.0`，Flutter `3.50.4` / Dart 3.14.4，离线 `PUB_CACHE`、测试字体目录；Flutter 测试 VM 宿主测量。

## 一页结论

1. **A 的实际产品投影与全量 oracle 逐步一致**：`BunnyTaskProjection` 对 `bunnyBuildTaskTimeline`（全量重放）在 5 个固定 seed、425 步随机序列中 `mismatches=0`、`fallbacks=325`、观测旧卡变化 279 次、丢弃/重复事件 135 次；产品夹具生成的独立差分（对 V15 reducer）也是 425 步、0 差异、325 回退、279 旧卡变化、135 丢弃。覆盖 late tool（跨页 start/finish/artifact）、跨页审批（`req-cross` 在页 1 创建、页 2 answered，权限气泡跳过、工具保留 `permissionRequestId`）、更正回退（替换持久 buffer 后 `rebuild()`：`fullRebuildFallbacks+1`、全量一致、旧已发布快照不变、下一次追加恢复快路径）以及 live 首次出现与落盘（live 项不写入持久 events，落盘后同 id 仅 1 项、seq/createdAtMs 正确）。默认 50 条事件窗口仍为 32 个 timeline item、0 回退。
2. **“默认打开 5 万事件库”≠“已加载 5 万条”**：默认打开 50k running 库只发 2 个 `task` 请求（`{sessionId}` 与 `{sessionId, afterSeq: 49950}`，无 `limit>50`），只取最新 50 条（seq 49951..50000）；真实页面 `BunnyChatList.itemCount=53`（50 行 + 2 前缀 + 1 尾部），仅 `message.50000` 可见，`message.1`/`49951` 未构建。纯基准 50 条打开中位 0.601 ms [0.375, 0.827]（n=5，warmup=2），仅 813 次 Map 操作，输出 35 个 timeline item；探针显示初始 `rebuildTimelineCalls=1`、`buildInputEvents=50`、`actualBatch=50`、`taskRowsBuilt=1`、`taskRowsCount=50`、`itemBuilderCalls=53`。加载全部 5 万条需另外翻 1000 个 50 条页（或定位历史找到目标），不是默认打开成本。
3. **已加载 5 万条后追加 1/8/10 条为 O(delta) 量级**：实际产品投影对旧事件 Map 的访问为 **0**（legacy 全量重建分别是 1,746,370 / 1,746,475 / 1,746,521 次操作）。纯投影追加中位 0.027 / 0.034 / 0.035 ms（范围 [0.026,0.085] / [0.033,0.042] / [0.035,0.044]，n=5）；含活动扫描 0.066 / 0.064 / 0.061 ms；产品夹具的“投影 + 行计划 + 活动扫描”中位 0.056 / 0.079 / 0.084 ms，而 legacy 全量同条件中位 273.845 / 187.4 / 274.184 ms。行计划 `rows 33333 → 33334/33341/33343`（每次仅 +k）、`rowWritesDelta=k`、`changed=k`、树节点复制 37/296/370（在 k..64k 断言内）、`fallbacks=0`；50k 时 `verify(null)` 与焦点请求 `req-1` 的 `verify(focus)` 全量核对行 key/位置/时间标记/事件与消息反查通过（焦点只隐藏一个秩）。项目级锚点 `TaskSequence.position` 在 50k 追加前后保持 16199，末尾旧项位置保持 32397 且对象 identity 不变；widget 加载 50 条后追加 10 条，`scroll.offset` 保持 100、锚点 `message.5` 顶部偏移保持 (16,304)，行数 52→62。
4. **空轮询、todo、live 流均不触发持久时间线重建**：探针 30 s 空轮询 32 次 → 0 重建/0 行构造/0 列表通知/0 页面构建；追加 1 条持久事件 `actualBatch=1`、`buildInputEvents=51`、1 次行计划/通知、`itemBuilderCalls=23`；批量 8 条 `actualBatch=8`、`buildInputEvents=59`、行数 59、`itemBuilderCalls=31`；live 首次出现 1 次重建（输入 51、行 51、通知 1），随后 live 纯文本变化 `liveDeltaPolls=1`/`liveNotifications=1` 但 0 重建/0 行构造；30 s 流式 108 次轮询（3.6 次/s）全部为局部 live 通知、0 持久时间线重建、0 页面重建；同文本 live 空闲 30 s 34 次轮询 0 通知；todo/updatedAt-only 15 s 17 次轮询 0 重建/0 行构造/0 通知/0 页面构建。live 落盘时旧瞬态行被同 seq 持久项替换：widget 行数 53→54（首次 live）→54（文本变化）→54（落盘），游标 60 在下一请求变为 61；oracle 持久 events 不含瞬态、落盘后同 id 仅 1 项。
5. **V16 联修改回归检查**：联合版自带产品测试全部通过——`bunny_v16_task_test.dart`（4 项）、`bunny_v16_combined_test.dart`（2 项）、`bunny_v16_main_test.dart`（10 项）、`bunny_v16_ui_test.dart`（6 项）、`bunny_v16_cost_test.dart`（12 轮）。主聊逐条进度用例输出 `v16 state=5 progress=5 inbox=0 bytes=30400 reused=true`；cost 追加=false 六轮均 `states=5 progress=5 inbox=0 bytes=12500 builds=0 reused=5 replacedRows=0`，追加=true 六轮均 `builds=5 reused=5 replacedRows=0`（仅每轮新消息重建，历史/复用符合夹具预期）；浏览器审批/输入局部更新用例（稳定非空收件箱保留页面与草稿、同 id 选项变化失效旧答案、自动队列、最短截止期重折、卡片字段替换、后台到达/编辑/撤回时草稿保持挂载）全部通过。未发现这些联修改引入的任务时间线、主聊历史复用、审批/输入局部更新退化；更广的任务/收件箱/浏览器真实多会话焦点仲裁仍未在真机/真实后端上覆盖。
6. **适配记录**：旧工具硬编码旧 SHA/行号只在独立副本适配，详见 `01-ADAPTATION.md` 与工具目录 `ADAPTATION.md`。旧 oracle 候选 `V16IncrementalTimeline` 已替换为实际产品 `BunnyTaskProjection`，全量 oracle 为 `bunnyBuildTaskTimeline`（并由产品夹具额外对照独立 V15 reducer）；旧探针补丁按联合版行号/上下文重新生成，旧断言全部保留并新增 `actualBatch` 断言。未放宽任何行为断言。

## 退化、风险与未覆盖

- **未发现阻断性宿主缺陷**；全部门禁 `results-v16-retest.json.ok=true`（productRegression 5/5、cleanRetest 3/3、productFixture 4/4、retestPlan、probe 全 PASS；探针补丁还原哈希一致）。
- 已知行为/边界：乱序、重复 seq、旧页前插、显式更正会触发全量回退（随机 oracle 325 次回退、定向 prepend/前插 2 次回退，均与全量一致）；这是设计上的保守路径，不是隐藏退化。更早前插和显式重载仍全量重放；`bunnyTaskActivity(_events)` 每次持久更新仍会调用，但只扫描尾部（探针最多 1 条；最坏 64 条合成中位 0.040 ms）。`retimeFallbacks` 触发路径未单独构造定向用例。
- 基准噪声：共享宿主 VM 上 50k open 与个别样本存在 GC/调度离群（例如追加 1 纯投影 max 0.085 ms、全量打开 max 207.508 ms），已保留全部原始样本，不删样本；全量打开 50k 实际投影中位 118.091 ms 与 legacy 92.563 ms 属同一量级且相互交叉，不能据此宣称全量打开加速。
- **未覆盖**：Android ARM64 构建/APK/真机；真实 WebView、IME/键盘、120 Hz 刷新率、GPU、帧耗时、功耗/Doze、低内存 GC；真实页面加载全部 5 万条后的长列表滚动与滚动位置/变高几何（本轮只做 50k 纯投影/行计划锚点与 50 条 widget 锚点；UI 加载 50k 需 1000 页，未在 widget 中强制）；完整 App 测试套件；上游 Telegram Android 本轮未编译运行（旧报告证据保留在 `qa/v16-telegram`）；真实账号/付费模型。
- **是否建议真机**：建议在合并发布前做 Android ARM64 Preview 真机抽测，重点看：打开 5 万事件库后快速反向 fling、加载 50k 后连续尾部追加、首条 live 出现/流式思考、旧卡迟到文件补挂、切到浏览器审批再返回、账号/身份切换与长历史补页。宿主数据不能换算手机功耗或帧率，不能替代真机验收。

## 复现命令与证据

```bash
node dsh-go/tooling/bunny-reliability/v16-telegram-retest/run.mjs \
  --root /workspace/v16-telegram-retest
# 只跑适配后的旧插桩探针（一次性副本 + 反向补丁哈希校验）
node dsh-go/tooling/bunny-reliability/v16-telegram-retest/run-probe.mjs \
  --root /workspace/v16-telegram-retest
```

- 原始总结果：`dsh-go/tooling/bunny-reliability/v16-telegram-retest/results/results-v16-retest.json`（`ok=true`）。
- 探针原始结果：`dsh-go/tooling/bunny-reliability/v16-telegram-retest/results/results-v16-retest-probe.json`（补丁 apply/reverse 均 status=0，3 文件还原 sha256 与原始逐一相同，`restoredMatchesOriginal=true`，`patchedDiffersFromOriginal=true`；探针补丁 sha256 `1a19f45b8aafa556baf59b27028f7003caf9741e7a0df9fb056ccfa156eca8f0`）。
- 日志：`results/product-{task,combined,main,ui,cost}.log`、`retest-{oracle,bench,widget}.log`、`fixture-{oracle,compare,widget,probe}.log`、`retest-anchor-plan.log`、`probe-flutter.log`。
- 明细表与完整数值：`03-results.md`；适配逐项记录：`01-ADAPTATION.md`；交接：`HANDOFF.md`；工具说明：`dsh-go/tooling/bunny-reliability/v16-telegram-retest/README.md`；补丁还原证据：`.../instrumentation/RESTORE-EVIDENCE.md`。

# V16 联合复验报告（flutter-retest）

## 结论

- 固定被测：`origin/fix/v16-combined @ cc5a6d9b59a3cb5f691fda362499b67ffdd2d3af`（本地提交与远端核对一致，tree `2f9ebe3da74d157e5dc150112a2893ab0e296b6f`）。
- 固定对照：V15 `2335517184bbb50ae05b49c20772f4c023c64792`（独立 detached 工作树，tree `4c278f3c5b043a5ab87bd66a8b7d818ee91248e4`）。
- 独立分支：`qa/v16-flutter-retest`，工作树 `/workspace/v16/flutter-retest`；只新增
  `docs/research/v16-flutter-retest/` 与 `dsh-go/tooling/bunny-reliability/v16-flutter-retest/`，产品源码/旧测试/依赖/锁/CI 未改。
- 结果：Flutter 夹具 `PASS`（12 场景，每组预热 1 + 实测 5，全部 n=5 且最小=中位=最大；背景提问 25 项 PASS；
  新增契约 2 项 PASS；MCode08 原夹具 4/4 PASS）；V15 对照 `PASS`（同条件 12 场景 + 原夹具 4/4）。
  一次性副本还原校验 `productRestored=true`、`overlayRemoved=true`、`testRunChangedPaths=[]`。
- 定向产品测试 10 个文件共 86 项全部通过，含 `bunny_v16_combined_test.dart` 2/2（归属切换、迟到回执两种提交态）、
  `bunny_v16_ui_test.dart` 7 项（等价非空快照、选项变化清答案、审批自动派发/期限/浏览器草稿等）、审批面板 16 项、
  浏览器 17 项、前台/后台 12 项、引导/浏览器并发 3 项等。
- **未发现相对 V15 的退化**：读请求数、轮询唤醒分类、光标唤醒/绘制、销毁后清理均与 V15 相同；
  待处理审批 60 s 整页构建由 14 次降到 **2 次**（到达 + composer 尺寸），全量重建 8077→**1175**（-85.5%），
  覆盖场景 8053→**1151**，忙碌输入重建 1640→**1032**（-37.1%）。
  但注意：有焦点光标 `121 唤醒`、59 帧与后台测试绑定光标 `121 唤醒`仍在；覆盖时仍轮询收件箱 15 次。宿主计数不能外推手机功耗/帧率。

## 同条件对照（seed=20261230，warmup=1，repeats=5；每组 n=5）

以下来自同机 Linux x86_64、Flutter 3.50.4/Dart 3.14.4、同一份合成夹具与同一套一次性副本流程。
表中为“中位数[最小–最大]”；本轮所有 12 个场景的全部数值指标均满足 **最小=中位=最大**，故每个指标的范围为单值
（完整原值和每次样本见 `evidence/comparison.json`、两份 `summary.json`）。

|场景（模拟时长）|读|整页 build|全量 rebuild|帧请求|计时器唤醒|V16 唤醒分类|V16 帧分类|
|---|---:|---:|---:|---:|---:|---|---|
|idle_main_600s（600 s）V15→V16|23→23|0→0|0→0|0→0|23→23|polling23|无|
|main_browser_approval_60s（60 s）|15→15|**14→2**|**8077→1175**|59→59|136→136|cursor121+polling15|cursor57+rebuild1+other1|
|main_browser_approval_60s_unfocused|15→15|**14→2**|**8077→1175**|**15→3**|16→16|cursor1+polling15|rebuild2+other1|
|main_browser_approval_60s_covered|15→15|**14→2**|**8053→1151**|**15→3**|15→15|polling15|rebuild2+other1|
|main_browser_approval_60s_background|0→0|0→0|0→0|0→0|121→121|cursor121|无|
|main_browser_approval_20s_dispose（卸载后另测 30 s）|5→5|**4→2**|**2327→1175**|19→19|46→46|cursor41+polling5|cursor17+rebuild1+other1|
|busy_main_typing_20（20 次输入）|34→34|0→0|**1640→1032**|40→40|130→130|cursor60+polling34+animation16+other20|animation39+other1|
|busy_main_idle_nofocus_20s|34→34|0→0|80→80|21→21|50→50|polling34+animation16|animation21|
|busy_main_idle_focus_20s|34→34|0→0|85→85|20→20|92→92|cursor41+polling34+animation16+other1|animation20|
|keyboard_inset_20s|34→34|2→2|1049→1049|22→22|92→92|cursor41+polling34+animation16+other1|animation22|
|history_paged_600_24（10 s）|2→2|1→1|858→858|2→2|1→1|polling1|other2|
|task_detail_running_60s（60 s）|61→61|0→0|240→240|61→61|107→107|polling61+animation46|animation61|

补充结果：历史分页两侧均为已加载 24→48、DB 600、渲染 6→8；销毁场景卸载后
`pendingTimersAfterDispose=0 / wakesAfterDispose=0 / framesAfterDispose=0 / readsAfterDispose=0`，
5/5 次 `disposeClean=true`（V15 与 V16 相同）。MCode08 原夹具在 V16 联合上 4/4 通过：
`idle_main_600s` 23 读/0 重建/0 帧/24 唤醒（原夹具无分类）、
`main_browser_approval_60s` 15/1175/59/136、`busy_main_typing_20` 34/1032/40/130、
`task_detail_running_60s` 61/240/61/107；其审批场景与本文扩展夹具的 V16 结果一致，证明差异来自产品提交而非夹具改动。

### 验证点逐项

1. **有焦点、无焦点、路由覆盖、后台、销毁**：五组场景全部复测；整页刷新减少同时发生在有焦点与无焦点，
   说明收益来自等价收件箱快照不再整页 `setState`，不是取消焦点；覆盖路由仍有 15 次收件箱读但只有 2 次整页构建；
   后台 0 读/0 构建/0 帧；销毁后稳定 30 s 全 0。详见 `02-ATTRIBUTION.md`。
2. **等价非空 inbox 不重复整页刷新**：60 s 收件箱收到 15 次响应，到达后 14 次为等价非空快照；V16 整页构建为 2
   （首次到达 1 + composer 尺寸 1），其余轮询 0 次；V15 为 14。新增 `v16_retest_contracts_test.dart` 直接断言：
   连续 3 次等价非空轮询时 `BunnyHome` 重建 0 次、`BunnyApprovalQueue` 实例不变、已输入答案保留，
   同时 `task/inbox` 仍被调用 3 次（没有跳过行为副作用）。源码 `bunny_home.dart:1710-1714` 的
   `_sameViews(_requestViews, views)` 仅在投影变化时 `setState`；投影定义在 `bunny_inbox_view.dart:5-69`。
3. **同 ID 换选项或归属时旧答案清除**：新增契约测试断言同 requestId 选项 A→B 触发页面投影更新且自定义答案清空；
   `historyScope` 从 first→second（同 requestId、同内容）后自定义答案清空。产品套件
   `bunny_v16_ui_test.dart` 的 `changed options under same id invalidate old answer` PASS；
   `bunny_v16_combined_test.dart` 的 `inbox rotation isolates identical questions, pending submit=false/true` 2/2 PASS
   （含提交在途时旧回执迟到不得移除新卡、新答案保留）。
4. **复跑 bunny_v16_combined_test.dart 与审批/引导/浏览器并发场景**：10 个产品测试文件 86 项全 PASS；
   明细见 `03-TESTS-EVIDENCE.md`。后台提问夹具 25 项断言 PASS（先折叠、手动展开一次仅 1 张卡、无重复卡、
   无程序化抢焦点、skip_next 单卡、持续轮询不重复、最小化后草稿文本保留且停止入口恢复、stop 只调用一次）。
5. **区分光标与轮询**：`main_browser_approval_60s` 唤醒 136 = 光标 121 + 收件箱轮询 15；帧 59 = 光标重绘 57 +
   composer 尺寸重建 1 + 滚动语义 1；无焦点保留轮询 15、光标仅 1，证明旧 V15 的 40→136 唤醒主要来自聚焦草稿光标 blink，
   而 8077 重建来自轮询整页刷新。分类依据见栈样本（`v16-instrumentation.json` 的 timerSamples/frameSamples）与
   `02-ATTRIBUTION.md`。
6. **相同条件、固定种子、预热后 5 次**：`--seed 20261230 --warmup 1 --repeats 5`；两侧相同模拟负载、相同事件时序；
   中位数与范围见上表（全为单值范围），每轮原始值在 `summary.json` 的 `metrics.*.values`。

## 退化与风险

- **未观察到计数退化**：受影响场景（审批/输入/契约）均持平或下降；读、轮询、动画、键盘、历史分页、销毁不变或持平。
- **仍存在的成本（非本次修复目标）**：
  - 有焦点草稿光标 timer：121 唤醒、57 帧仍存在，与 V15 相同，属于 Flutter EditableText 光标 blink；
    后台测试绑定下光标 121 唤醒仍在（0 帧/0 读），不能当作真机后台耗电。
  - 覆盖路由时收件箱每 4 s 轮询仍继续（15 次读），只是不再每轮整页重建（2 次构建来自到达与 composer 尺寸）。
  - 忙碌输入仍有 1032 次重建（相对有焦点空闲 85 增加 947，约 47.4 次/输入；V15 为增加 1555，约 77.8 次/输入）；
    其中 `other20` 为测试绑定 `enterText` 的定时器，非产品计时器；`cursor60` 含输入触发的 44 个新光标 timer。
  - 任务详情 60 s 的 240 重建全部来自思考点动效（Container 180 + AnimatedBuilder 60），107 唤醒 = 轮询 61 + 动效 46，未改。
- **未覆盖**：Android ARM64 真机/APK、WebView、真实系统刷新率/软键盘 IME/GPU/功耗；真实账号、模型、网络与 Preview 服务端；
  全仓测试套件（本次只跑 10 个定向文件 + 3 个夹具文件）；旧 QA 分支合入产品（禁止）；旧 `reportReply` 字段（当前契约只用五键 taskReport）。
- **真机建议**：建议进入真机验证，但必须区分目标：在 ARM64 Profile 上复核大幅快速滑动、输入焦点下的光标 blink 与轮询分离、
  浏览器审批到达/无焦点/路由覆盖、切后台与恢复、销毁释放、切号与长历史补页；真机重点观察功耗/帧率/IME/WebView，
  不能用本报告宿主计数换算。若资源有限，优先“浏览器审批到达 + 输入中”和“切后台/返回”两组。

## 复现命令

工具位于 `dsh-go/tooling/bunny-reliability/v16-flutter-retest/`（独立副本适配说明见 `01-ADAPTATION.md`）。

```bash
# 1) V16 联合正式复验（12 场景 + 后台提问 + 契约 + 原夹具 + 10 个定向产品测试）
cd /workspace/v16/flutter-retest
PUB_CACHE=/workspace/.tools/pub-cache DSH_TEST_FONT_DIR=/workspace/.tools/fonts \
node dsh-go/tooling/bunny-reliability/v16-flutter-retest/run.mjs \
  --root /workspace/v16/flutter-retest \
  --baseline cc5a6d9b59a3cb5f691fda362499b67ffdd2d3af \
  --repeats 5 --warmup 1 --seed 20261230 \
  --out docs/research/v16-flutter-retest/evidence/v16-combined \
  --include-reference \
  --product-tests test/bots/bunny_v16_combined_test.dart,test/bots/bunny_v16_ui_test.dart,test/bots/bunny_v16_main_test.dart,test/bots/bunny_v16_task_test.dart,test/bots/bunny_v15_work_test.dart,test/bots/bunny_permission_panel_test.dart,test/bots/bunny_browser_test.dart,test/bots/bunny_foreground_test.dart,test/bots/bunny_home_test.dart,test/bots/bunny_poll_wiring_test.dart

# 2) V15 精确对照（临时 detached 工作树 23355171；跳过仅针对 V16 的新增行为契约）
git -C /workspace/repo worktree add --no-checkout --detach /workspace/v16/flutter-v15-baseline 2335517184bbb50ae05b49c20772f4c023c64792
git -C /workspace/v16/flutter-v15-baseline reset --hard HEAD
PUB_CACHE=/workspace/.tools/pub-cache DSH_TEST_FONT_DIR=/workspace/.tools/fonts \
node dsh-go/tooling/bunny-reliability/v16-flutter-retest/run.mjs \
  --root /workspace/v16/flutter-v15-baseline \
  --baseline 2335517184bbb50ae05b49c20772f4c023c64792 \
  --repeats 5 --warmup 1 --seed 20261230 \
  --out docs/research/v16-flutter-retest/evidence/v15-baseline \
  --include-reference --skip-contracts

# 3) 生成对照表（中位/范围）
node dsh-go/tooling/bunny-reliability/v16-flutter-retest/compare.mjs \
  --v15 docs/research/v16-flutter-retest/evidence/v15-baseline/summary.json \
  --v16 docs/research/v16-flutter-retest/evidence/v16-combined/summary.json \
  --out docs/research/v16-flutter-retest/evidence/comparison.json \
  > docs/research/v16-flutter-retest/evidence/comparison.md
```

验收字段：`productCheck.head=cc5a6d9b...`、`appMatchesBaseline=true`、`outsideAllowed=[]`、
`flutterRun.status=PASS`、`referenceRun.status=PASS`、`productRun.status=PASS`、`productRestored=true`、
`overlayRemoved=true`、`taskReportContract.passed=true`（5 键）、V16 锚点 28/28 命中
（V15 对照为 25/28，缺的 3 个是 V16 新增实现锚点，属预期）。环境阻断与处理：partial clone 历史有 46 个缺失 blob
且普通 fetch 遇 GnuTLS -110；因为 `cc5a6d9b` 树内 blob 均已存在，使用
`GIT_NO_LAZY_FETCH=1 git worktree add --no-checkout ...` 后 `GIT_NO_LAZY_FETCH=1 git reset --hard HEAD` 成功检出，
未修改仓库历史或依赖。

## 证据路径（均在 docs/research/v16-flutter-retest/）

- `evidence/v16-combined/summary.json`、`flutter.log`、`flutter-mcode08-reference.log`、`flutter-product.log`、`v16-instrumentation.json`
- `evidence/v15-baseline/summary.json`、`flutter.log`、`flutter-mcode08-reference.log`、`v16-instrumentation.json`
- `evidence/comparison.json`、`comparison.md`、`tooling-adaptation.diff`
- `evidence/{v16-combined,v15-baseline}/instrumentation/{overlay.patch,restore.json,manifest.json,overlay/*.dart}`
- `01-ADAPTATION.md`、`02-ATTRIBUTION.md`、`03-TESTS-EVIDENCE.md`、`HANDOFF.md`

# V16 Flutter 消息列表与局部刷新 · 独立研究测试结论

## 结论

- 在唯一基线 `origin/fix/v15-combined @ 2335517184bbb50ae05b49c20772f4c023c64792` 上建立独立分支 `qa/v16-flutter`
  与工作树，核对 `HEAD`/树一致、产品代码与既有测试未改，只新增允许的两个目录。
- **MCode08 四场景已直接复验**（原夹具逐字副本，同环境、同合成载荷）：`idle_main_600s` 23/0/0/24、
  `main_browser_approval_60s` 15/8077/59/136、`busy_main_typing_20` 34/1640/40/130、
  `task_detail_running_60s` 61/240/61/107（读/重建/帧/计时器唤醒），逐项复现 V15 报告数值，4/4 PASS。
- **扩展夹具**（同一 `run.mjs`，seed 20261230，预热 1 + 实测 5 次，每轮重新挂载）12 个场景全部 PASS，
  所有实测计数的最小=中位=最大，`n=5` 范围见 `03-MCODE08-RETEST.md`；已分别统计已加载量、DB 总量与渲染行
  （600 行分页：已加载 24→48、DB 600、渲染 6→8）。
- **归因明确**：
  - 40→136 唤醒 / 25→59 帧：有焦点草稿的 `EditableText` 光标 blink 贡献 120 次唤醒与 44 帧（136=121 光标+15 收件箱轮询；
    59=57 光标重绘+1 重建帧+1 滚动语义）；无焦点对照为 16 唤醒/15 帧、重建仍 8077。MCode08 的 40→136 主要是 V15 保留
    聚焦 composer 后光标持续闪烁（V14 `draftVisible=false`），不是新增轮询。
  - 8077 重建 = 收件箱待处理请求持续存在时，每 4 s 轮询后整页 `BunnyHome` `setState` 14 次（~577 widget/次）；
    与焦点无关，覆盖场景仍 8053，切后台 0，销毁后 30 s 0 timer/0 唤醒/0 帧/0 读（`disposeClean=true`）。
  - 999→1640 重建（+641）：20 次键入约 +1555 重建（相对有焦点空闲 85），来自逐键 `ValueListenableBuilder<TextEditingValue>`
    两条监听链（引导按钮/展开按钮）与输入装饰/焦点/overlay 重建；读与轮询不变，`frame` 仍 40；
    其中 `other 20` 唤醒是测试绑定 `idle` timer，非产品。
  - 任务详情 60 s：读 61、重建 240 全部为思考点动效（Container 180 + AnimatedBuilder 60）、帧 61、唤醒 107（61 轮询+46 动效）。
  - 键盘 inset 对照：重建 1049、帧 22、唤醒 92（光标 41+轮询 34+动效 16+其它 1）。
- **上游 `flyerhq/flutter_chat_ui @ ba7b2ebc...`**（Apache-2.0，独立 workspace 项目，`flutter_chat_ui 2.12.0`/
  `flutter_chat_core 2.9.1`）已核实 controller 操作流/全量 diff、每行订阅、稳定键、反向列表、历史锚定、
  动态行高与退出清理。**结论**：不可整体替换也不引入其依赖；可复用其稳定 id key、增量/无变化不发通知、
  锚点 id 与释放责任纪律；本仓的反向列表 + pivot 双 sliver、行级 notifier、有界行缓存、
  `ApprovalLedger` 闩锁应保留（详见 `02-UPSTREAM-COMPARE.md`）。
- **后台提问 widget 测试**：25 项断言 PASS——到达先折叠、手动展开一次仅 1 张卡、无重复 `task.inbox.bubble`、
  标题 `任务待处理 · 2`、无程序化抢焦点、skip_next 单卡、持续轮询不重复、最小化后草稿文本保留且停止入口恢复、
  点击停止只调用 1 次 `stop(id=running)`。注意展开分支按现有设计替换 composer，展开期间草稿输入框/停止按钮不在树中，
  最小化后恢复（已在测试与 `HANDOFF.md` 明确，产品是否改由 Codex C/产品决定）。
- **当前 `bunny-preview.mjs` 的 `taskReport`**：源码契约核对为 5 键 `{reportKey, taskId, title, state, createdAtMs}`
  （`bunny-preview.mjs:1143-1151`），hydrate 行无旧 `reportReply` 字段；未将旧 `reportReply` 混入本次报告或夹具。

## 关键验收与命令

```bash
cd /workspace/v16/flutter
node dsh-go/tooling/bunny-reliability/v16-flutter/run.mjs \
  --root /workspace/v16/flutter --repeats 5 --warmup 1 --seed 20261230 \
  --out docs/research/v16-flutter/evidence --include-reference
```

结果：`flutter.status=PASS`（EXIT=0，5 次重复+背景提问 25 项）、`reference.status=PASS`（EXIT=0，4/4）、
`productCheck.appMatchesBaseline=true`、`outsideAllowed=[]`、`productRestored=true`、`overlayRemoved=true`、
`taskReportContract.passed=true`。夹具通过 `--root` 独立复测，支持 `--repeats/--warmup/--seed/--out/--include-reference`。

## 已验证 / 未覆盖 / 风险与下一步

| 类别 | 内容 |
|---|---|
| 已验证 | 基线 SHA/树、只增两个目录；MCode08 原夹具四场景复验；扩展 12 场景 5 次统计（样本/中位/范围/工作量/加载-总量-渲染分开）；无焦点、覆盖路由、后台暂停、销毁、键盘 inset 对照；构建类型/键与 timer/frame 栈样本；后台提问 25 项 widget 测试；上游固定提交只读核实；taskReport 源码契约；一次性副本叠加/还原哈希证据。 |
| 未覆盖/不能跑 | Android ARM64 真机/APK/WebView、真实系统刷新率/IME/GPU/功耗（环境无 Android SDK/NDK/adb，禁止用宿主计数换算）；真实账号/付费模型/真实服务（仅合成数据与假客户端）；Preview 服务端 `taskReport` 端到端投递（仅静态契约）；上游测试/构建未运行（仅只读源码对照）；未测超大历史滑动的实际帧率。 |
| 风险 | ① 8077 重建来自收件箱轮询整页 `setState`，是真机耗电/掉帧风险点；② 覆盖页仍 8053 重建；③ 1640 重建来自逐键多 builder/输入装饰，需真机高频输入确认；④ 展开审批卡替换 composer 时停止入口不可见（草稿文本保留）；⑤ 后台测试绑定下光标 timer 仍唤醒，不能当设备功耗；⑥ 未推送/未合并（本任务约束）。 |
| 下一步（Codex C） | 按 `HANDOFF.md` 先做 P1（请求快照未变跳过整页 `setState`，或局部 notifier），再评估 P2（覆盖页跳过不可见重建、草稿 builder 合并/测量缓存）；保持折叠/无重复/无抢焦点/草稿保留、轮询退避与 epoch/单飞不变量；改后用同一 `run.mjs` 重跑并对比 summary；ARM64 真机复测帧率/功耗/IME/WebView 后再定论。 |

## 证据路径（均在 `docs/research/v16-flutter/`）

- `evidence/summary.json`（n/中位/范围/分类/构建归因/契约/参数/环境）
- `evidence/flutter.log`、`evidence/flutter-mcode08-reference.log`
- `evidence/v16-instrumentation.json`（栈样本与重建类型/键）
- `evidence/instrumentation/{overlay.patch,restore.json,manifest.json,overlay/*.dart}`
- `01-CALLCHAIN.md`、`02-UPSTREAM-COMPARE.md`、`03-MCODE08-RETEST.md`、`04-ATTRIBUTION.md`、
  `05-BACKGROUND-QUESTIONS.md`、`HANDOFF.md`
- 夹具：`dsh-go/tooling/bunny-reliability/v16-flutter/{run.mjs,flutter/*.dart}`

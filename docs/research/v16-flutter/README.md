# V16 Flutter 消息列表与局部刷新研究

基线 `origin/fix/v15-combined @ 2335517184bbb50ae05b49c20772f4c023c64792`，独立分支 `qa/v16-flutter`。
只新增 `docs/research/v16-flutter/` 与 `dsh-go/tooling/bunny-reliability/v16-flutter/`，未改产品代码、既有测试、
锁文件、CI、签名、上游 pin。

## 先读哪几份

| 文件 | 内容 |
|---|---|
| `00-REPORT.md` | 一页结论：已验证/未覆盖/风险/下一步与证据路径 |
| `01-CALLCHAIN.md` | `main.dart -> BunnyHome -> _load/_poll/_scheduleTaskInbox -> BunnyApprovalQueue/BunnyChatList` 调用链与行号 |
| `02-UPSTREAM-COMPARE.md` | `flyerhq/flutter_chat_ui @ ba7b2ebc...` 只读对照（独立项目、Apache-2.0）与机制取舍 |
| `03-MCODE08-RETEST.md` | MCode08 四场景复验与扩展夹具 5 次统计、`taskReport` 契约、未覆盖项 |
| `04-ATTRIBUTION.md` | 136 唤醒/59 帧/8077 重建、1640 重建的来源；焦点/覆盖/后台/销毁/键盘对照 |
| `05-BACKGROUND-QUESTIONS.md` | 后台提问最小 widget 测试（25 项断言）与展开时的 composer 行为说明 |
| `HANDOFF.md` | 给 Codex C：复用机制、保留实现、最小改动优先级、反例、验收命令 |
| `evidence/` | summary/logs/instrumentation 与一次性副本补丁/还原哈希 |
| `SHA256SUMS`、`evidence/SHA256SUMS` | 交付文件与证据文件校验和（`sha256sum -c` 可复验） |

## 复测

需要 Node 22+、Flutter（环境已有 `/workspace/.tools/flutter/bin/flutter`，Flutter 3.50.4 / Dart 3.14.4）、
离线 `PUB_CACHE` 与测试字体；不需要 Android 设备或网络。

```bash
cd /workspace/v16/flutter
node dsh-go/tooling/bunny-reliability/v16-flutter/run.mjs \
  --root /workspace/v16/flutter --repeats 5 --warmup 1 --seed 20261230 \
  --out docs/research/v16-flutter/evidence --include-reference
```

- `--root` 指向任一基线工作树即可独立复测；`--repeats`/`--warmup`/`--seed`/`--out`/`--include-reference` 可调，
  `--disposable-dir`/`--keep-disposable` 便于检查一次性副本；`--skip-flutter` 可只做静态检查。
- runner 只把产品 app 的 `lib/assets/android/pubspec*/l10n.yaml/.metadata/analysis_options.yaml` 与
  `dsh-go/packages`、`packages` 复制到一次性目录，再叠加测试文件跑 Flutter 测试绑定（
  `BUNNY_PREVIEW=true`、`V10_WIRING=true`、`--concurrency=1`）；结束后删除叠加并比对树哈希。
- 输出：`evidence/summary.json`（样本数/中位数/范围/按场景读数与分类/构建归因/基线检查/契约）、
  `evidence/flutter.log`、`evidence/flutter-mcode08-reference.log`、`evidence/v16-instrumentation.json`、
  `evidence/instrumentation/overlay.patch`、`restore.json`、`manifest.json`、`overlay/*.dart`。

快速冒烟：

```bash
node dsh-go/tooling/bunny-reliability/v16-flutter/run.mjs \
  --root /workspace/v16/flutter --repeats 1 --warmup 0 --seed 20261230 --out /tmp/v16-smoke
```

## 夹具与数据

- `v16_flutter_perf_test.dart`：12 个场景，保留 MCode08 四场景载荷/时序，扩展无焦点/覆盖/后台/销毁/
  忙碌空闲有焦点/键盘 inset/600 行分页；每轮挂新树，预热不计入统计；`V16_OUT` 写 `v16-instrumentation.json`。
- `v16_background_questions_test.dart`：后台审批+提问折叠、一次手动展开、无重复、无抢焦点、草稿/停止入口保留、
  持续轮询、最小化恢复、仅一次停止调用。
- `mcode08_reference_perf_test.dart`：MCode08 原夹具逐字副本，用于同环境直接复验。
- 全部为合成数据与假客户端/mock MethodChannel；**宿主测试绑定计数不能换算成手机帧率、CPU 或功耗**。

## 边界与未覆盖

- 未构建 APK、未使用 Android ARM64 真机/WebView/真实 IME/真实网络/真实账号/付费模型；
  真机帧率、功耗、GPU 合成与 IME 动画需另行验收。
- 上游 `flyerhq/flutter_chat_ui` 仅以 Git 只读固定提交在 `/workspace/v16/upstream/flutter_chat_ui` 查证，
  未复制源码/引入依赖/运行其测试。
- 后台提问展开分支按现有实现替换 composer；草稿文本保留、最小化后恢复，展开时停止入口不可见的取舍详见
  `05-BACKGROUND-QUESTIONS.md` 与 `HANDOFF.md`（如需改变属产品变更）。
- `taskReport` 仅做当前 `bunny-preview.mjs` 源码契约与本任务输出检查；未启动 Preview 服务端做端到端投递。

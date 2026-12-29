# V16 Telegram / 任务时间线离线对照夹具

本目录只含合成数据驱动的离线测试与探针，不修改产品代码、既有测试、锁文件、CI、签名或上游 pin。对应研究说明在 `docs/research/v16-telegram/`。

## 快速运行

```bash
# 全部夹具（基准 + 增量 oracle + 控件契约 + 一次性插桩探针）
node dsh-go/tooling/bunny-reliability/v16-telegram/run.mjs \
  --root <仓库根目录> \
  --expect-head 2335517184bbb50ae05b49c20772f4c023c64792 \
  --with-probe

# 仅探针（复制 app 到 throwaway tree → 打补丁 → 跑测试 → 反向补丁 → 校验哈希 → 删除）
node dsh-go/tooling/bunny-reliability/v16-telegram/run-probe.mjs --root <仓库根目录>
```

`--root` 指向任意包含 `dsh-go/app`、`dsh-go/packages`、`packages/mbot_settings` 以及本夹具目录的 V16 工作树即可独立复测。默认输出到 `<root>/dsh-go/tooling/bunny-reliability/v16-telegram/results/`（可用 `--out`、`--out-dir` 覆盖）。需要 Flutter（默认寻找 `/workspace/.tools/flutter/bin/flutter`，或设置 `FLUTTER_BIN`）；`.dart_tool/package_config.json` 缺失时 runner 会先尝试 `flutter pub get --offline`（使用 `PUB_CACHE`/`HOME`）。

## 文件

| 文件 | 作用 |
| --- | --- |
| `flutter/v16_support.dart` | 固定 seed 合成事件流/随机序列、工作量计数（计数 Map/sort 比较 mirror/activity 扫描 mirror）、`v16Measure`（warmup=2, reps=5, n/median/range）、夹具侧增量候选与规范化快照/oracle 比较 |
| `flutter/v16_timeline_bench_test.dart` | 50 / 1k / 10k / 50k 预加载后的打开、单条追加、8 条批量追加全量构建计时与工作量；live-only 单条构建；活动摘要扫描（含 64 条最坏尾部）；1k/10k/50k 增量候选对比（先在每档校验与全量一致） |
| `flutter/v16_oracle_test.dart` | 增量候选 vs 全量构建逐步 oracle：5 个 seed、随机批次、跨页旧 tool 结束/旧 request 决策/旧 round 结束/artifact 挂旧卡、乱序 ahead 事件、重复 seq、旧页前插、定向 fixture（默认 50、跨页工具合并、权限决策、live-only、activity） |
| `flutter/v16_widget_contract_test.dart` | 干净产品树上的 `BunnyTaskDetailPage` 契约：5 万事件库只加载最新 50、运行中 1/8 条追加、live-only 不改 cursor/持久行数 |
| `flutter/v16_widget_probe_test.dart` | 仅在插桩副本运行：读取 `v16Diag` 统计重建/输入事件/行构造/列表通知/itemBuilder/live 通知；空轮询 30s、append1/8、live 流 30s、todo-only 15s |
| `instrumentation/detail-probe.patch` | 一次性插桩补丁（4 个产品文件 + 新 `v16_diag.dart`）；由 `run-probe.mjs` 在临时副本应用并反向还原，原树从不修改 |
| `run.mjs` | 主 runner，支持 `--root`，记录 HEAD/tree/status、环境、命令、各测试日志 sha256 与结构化原始记录 |
| `run-probe.mjs` | 插桩探针 runner，记录原始/打补丁/还原后的文件 sha256 与补丁反向结果 |
| `results/` | 本次原始结果：`results-v16.json`、`results-v16-probe.json` 与三份 Flutter 日志 |

## 固定参数与口径

- seed：事件流 `20261230`；oracle 随机序列 seeds `1, 7, 20261230, 424242, 99991`；6 个随机序列各自 `startSeq=1000`，旧页序列 `startSeq=0`。
- 计时：warmup=2，reps=5（`n=5`），报中位数、min、max、medianUs 与 5 个样本；计时为同一 Linux 沙箱 Flutter 测试 VM 的进程内 wall-clock，不是手机帧率/功耗/APK。
- 计数：`mapReads/mapContainsKey/mapIterations` 通过夹具包装 Map 统计产品构建器的逻辑读取；排序比较数用同一输入顺序的镜像比较器计数（不改产品排序）；activity 扫描数用镜像循环统计被检查事件条数。
- 三量分开：`loadedEvents`（已加载事件数）、`dbTotalEvents`（合成数据库总量，仅 50/5 万场景区分）、`outputTimelineItems/taskRowsCount/itemBuilderCalls`（时间线条目、行模型与本次构建/挂载代理量）。
- 不做：真实账号/付费模型/手机/APK/WebView/真实刷新率/功耗；不上游编译运行；不运行微信/QQ 内部实现推测。

## 读结果

`results-v16.json`：
- `tests.bench.records[0]`：`scenarios`（每档 `openFullBuild/append1FullBuild/append8FullBuild/append1BuilderWork/append8BuilderWork/append1ActivityScanWork/append1IncrementalCandidate/append8IncrementalCandidate`）、`liveOnlyBuild`、`activityWorst64`。
- `tests.oracle.records`：`random-step-compare`（steps/mismatches/fallbacks/oldCardChangesObserved/mutationExamples）与 `targeted-fixtures`（cross-page merge、default50、liveOnly、outOfOrderAndPrepend、activity）。
- `tests.widget.records`：`open_50000`、`append_1_then_8`、`live_only` 的请求体与 `BunnyChatList.itemCount`。
- `results-v16-probe.json`：`cases`（`open_idle_append`、`live_only`、`todo_metadata_only`）、原始/打补丁/还原哈希、`restoredMatchesOriginal`。

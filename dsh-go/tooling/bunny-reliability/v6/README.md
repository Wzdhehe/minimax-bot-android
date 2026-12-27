# bunny-reliability/v6 · 测试、基准、Soak 与故障注入工具

> 集成说明：本报告记录 3eb06818a 的历史结果。DEF-V6-001 已在后续集成中修复，S5-14 已改为验证普通读取和过期写入不改变修订号。原长时间测试未覆盖后续性能采样改动。
T-MCode-Bunny-Reliability-V6 的可复现工具集：全部针对**真实移动端产品模块**（`dsh-go/runtime/minimax-bot-host`、`dsh-go/tooling/android-node-probe`、`dsh-go/runtime/bunny-ubuntu/tools.mjs` 等）执行，模型/网络/入口仅使用本地替身，不访问真实账号、手机或付费模型。

- 基线：`3eb06818ad3389ccb59612d82917d8f9d478d97d`（feat/t-plugins）
- 运行环境：Node.js ≥ 22.19（`node:sqlite` 可用）；无 npm 依赖；无需网络
- 运行根：`V6_RUNS` 环境变量（未设置时默认 `os.tmpdir()/bunny-reliability-v6`）；本轮实际使用 `/workspace/review/v6-runs`
- 报告：`docs/research/bunny-reliability-v6/`（00–17 与 JSON）

## 目录

```text
run.mjs                      统一入口（--resume / --stage / --verify / --list）
helpers/env.mjs              参数解析、运行根、内存/FD/活跃资源采样、统计（mean/quartiles/linearSlope）
helpers/sqlite.mjs           openDb/walPragmas/sidecarBytes/countRows/checkpoint（与产品相同的 WAL/NORMAL 设置）
helpers/world.mjs            合成生命周期世界：真实 bunny-permissions / bunny-preview 发送控制器与审批队列 /
                             bunny-actions / bunny-runtime-diagnostics / bunny-browser / bunny-dispatch-receipts /
                             bunny-task-events / bunny-notes / bunny-briefs / bunny-schedules + V3 调度器世界
helpers/faults.mjs           runFault(id,name,trials,fn) 逐次试验并追加 results/s4-faults.jsonl；faultNote()
tests/s1-resource-lifecycle.test.mjs    Stage 1：10 个资源生命周期测试（timer unref/close、重开恢复、流重试/空闲超时、能力探测丢弃、审批恢复、staging、诊断环）
tests/s4-stream-context.test.mjs        Stage 4 场景 1-5、22、26（断流/重试/限流/额度/取消后迟到/切小上下文）
tests/s4-approval.test.mjs              Stage 4 场景 6-10、28、30（取消/进程退出/排队过期/重复/迟到/模式变化/多次恢复）
tests/s4-browser-ubuntu.test.mjs        Stage 4 场景 11-15（浏览器手动关闭/接管取消；Ubuntu 启动失败/执行中断/临时盘不足）
tests/s4-storage-schedule.test.mjs      Stage 4 场景 16-21、23-25、27、29（SQLite 写失败/busy/压缩强退/任务失败/定时任务崩溃/报告去重/文件回滚/诊断导出/插件禁用/子 Agent 递归）
tests/s5-v5-regression.test.mjs         Stage 5：14 个 V5/V6 回归用例（含 DEF-V6-001 行为锁定 S5-14）
tests/s7-diagnostics.test.mjs           Stage 7：4 个诊断白名单特征化用例（运行时/插件码→unknown、动作/工具名→other、别名保留、无自由文本）
fixtures/s4-compaction-child.mjs        真实子进程：压缩事务写入后被父进程 SIGKILL（S4-18）
fixtures/s4-schedule-child.mjs          真实子进程：定时任务 dispatching 认领后被 SIGKILL（S4-20）
bench/db-scale.mjs                      Stage 2：100/1000/5000/10000/50000/100000 消息规模基准 → results/db-scale.json
soak/soak.mjs                           Stage 3 轨道 A（连续 120 min）/ 轨道 B（每段 5 min 新进程）：真实墙钟
soak/track-c.mjs                        Stage 3 轨道 C：≥10000 轮完整生命周期（含 19 次关闭重开 DB 的进程重启模拟）
faults/scenarios.json                   Stage 4 30 场景清单（id/名称/试验数/所属测试文件）
tools/analyze-soak.mjs                  Soak 后分析：预热/稳态窗口、四分位、线性斜率、GC 保留值
tools/fixture-footprint.mjs             夹具 ask 字符串 Map 的单条 V8 堆占用（区分夹具 vs 产品增长）
tools/build-benchmarks.mjs              从原始结果重建 docs/research/bunny-reliability-v6/benchmarks.json（不手写数字）
tools/check-refs.mjs                    校验文档中所有 file:line 引用（产品 + 官方只读参考树）
tools/sanitize-check.mjs                证据/交付物脱敏扫描（密钥、Cookie、Authorization、邮箱、手机号等）
```

## 快速开始

```bash
cd dsh-go/tooling/bunny-reliability/v6
export V6_RUNS=/path/to/v6-runs          # 所有结果/日志/临时库写到 <V6_RUNS>/results、logs、tmp、soak

node run.mjs --list                      # 列出可运行阶段与检查点状态
node run.mjs --stage=s1                  # Stage 1：10/10
node run.mjs --stage=s2                  # Stage 2：db-scale.mjs（100 → 100000，约 2 分 45 秒；NAS 上）
node run.mjs --stage=s4                  # Stage 4：30 场景 5752 次试验（约 27 秒）；会先清空 results/s4-faults.jsonl
node run.mjs --stage=s5                  # Stage 5：14/14
node run.mjs --stage=s7                  # Stage 7：诊断白名单特征化 4/4
node run.mjs --resume                    # 读取 CHECKPOINT.json，跳过已 completed 的阶段，重跑其余阶段
node run.mjs --verify                    # check-refs + sanitize-check + git status
```

`--resume` 只自动重跑非 Soak 阶段；Soak 是真实墙钟任务，用下面命令显式启动（`--stage=s3 --track=A|B|C --run` 或直接运行）：

```bash
# 轨道 A：120 分钟连续进程（每 30 s 采样；--expose-gc 记录 GC 后保留量）
node --expose-gc soak/soak.mjs --minutes=120 --label=trackA-120m --sampleMs=30000

# 轨道 B：24 段 × 5 分钟独立新进程（驱动脚本等价于）
for i in $(seq -w 1 24); do
  node --expose-gc soak/soak.mjs --minutes=5 --label=trackB-seg-$i --sampleMs=30000
  echo "seg $i rc=$? $(date -u +%FT%TZ)" >> "$V6_RUNS/logs/trackB-status.log"
done
touch "$V6_RUNS/logs/trackB.ALLDONE"

# 轨道 C：≥10000 轮完整生命周期（每 500 轮关闭并重开 SQLite 句柄/所有 store 模拟进程重启）
node --expose-gc soak/track-c.mjs --rounds=10000 --label=trackC-10k --maxMinutes=90 --sampleMs=30000 --restartEvery=500

# 分析
node tools/analyze-soak.mjs --label=trackA-120m --out="$V6_RUNS/results/soak-analysis-trackA.json"
node tools/analyze-soak.mjs --label=trackB --track=B --out="$V6_RUNS/results/soak-analysis-trackB.json"
node tools/analyze-soak.mjs --label=trackC-10k --out="$V6_RUNS/results/soak-analysis-trackC.json"
node --expose-gc tools/fixture-footprint.mjs
```

## 本轮结果（2026-12-27 UTC）

| 阶段 | 命令 | 结果 | 证据（V6_RUNS 下） |
|---|---|---|---|
| Stage 1 | `tests/s1-resource-lifecycle.test.mjs` | 10/10 通过（1.15 s） | `logs/s1.log` |
| Stage 2 | `bench/db-scale.mjs` | 6 个规模 0 错误；100k：121.29 MiB、last-50 P50 18.5 ms、FD 23 | `results/db-scale.json` |
| Stage 3A | `soak.mjs --minutes=120` | 见 `06-SOAK.md` | `soak/trackA-120m/{samples.jsonl,summary.json}` |
| Stage 3B | 24 × `soak.mjs --minutes=5` | 见 `06-SOAK.md` | `soak/trackB-seg-01..24/`、`logs/trackB-status.log` |
| Stage 3C | `soak/track-c.mjs --rounds=10000` | 10000 轮 / 0 错误 / 19 次重启模拟；其余见 `06-SOAK.md` | `soak/trackC-10k/{samples.jsonl,summary.json}` |
| Stage 4 | 4 个 `tests/s4-*.test.mjs` | 30 场景、5752/5752 试验通过 | `results/s4-faults.jsonl`（32 行 = 30 + 2 条真实 SIGKILL faultNote） |
| Stage 5 | `tests/s5-v5-regression.test.mjs` | 14/14 通过；既有 host 155 + ubuntu tools 6 + probe 94 = 255 项复跑通过 | `logs/s5.log`、`logs/s5-existing-*.log` |
| Stage 6 | 静态（官方 TS 不可运行） | 13 主题、四类结论 | `11-OFFICIAL-GAP.md`、`official-gap.json` |
| Stage 7 | 静态 + `tests/s7-diagnostics.test.mjs` | 静态导出结构；JS 白名单行为 4/4 通过 | `12-DIAGNOSTICS-GAP.md`、`logs/s7.log` |

唯一的确认缺陷：`DEF-V6-001`（P3，`bunny-briefs.mjs` 修订号副作用，S5-14 100% 复现）；其余 `OBS-V6-01..03` 为观察项。

## 设计约定（重要，避免误读）

1. **真实墙钟**：Soak 不使用模拟时钟、不压缩时间；`soak.mjs` 每轮做真实 DB 写入 + 真实控制器/审批/调度/诊断调用，轮间 `sleep(5–15 ms)` 让出事件循环。
2. **沙箱 I/O 口径**：`/workspace` 为 NAS，单次 autocommit 约 50 ms（实测 `appendAutocommit_ms` P50 ≈ 55 ms）。Soak 与基准把每轮/每批写入包在一个显式事务中（`BEGIN IMMEDIATE … COMMIT`），只改变 fsync 频率，不改变产品逻辑；报告同时给出事务内与 autocommit 对照（`03-DATABASE-SCALE.md`、`17-ENVIRONMENT.md`）。
3. **替身边界**：只替换模型/网络/入口/时钟夹具；产品算法（权限认领、审批队列、流重试、调度状态机、报告认领、上下文压缩、笔记/简报/任务事件/定时任务）一律运行真实模块。`helpers/world.mjs` 的 `world.trim(8)` 只裁剪测试夹具保存的数组，不触碰产品状态。
4. **夹具内存**：`createLifecycleWorld` 的 `askStrings` Map 在轨道 A 中每轮新增一条合成卡片（约 1.2 KB/条，`tools/fixture-footprint.mjs` 实测 1227.6 B/条），这是**夹具增长**而非产品泄漏；轨道 C 通过 64 个 askId 复用槽消除该增长作为对照（见 `04-MEMORY-LEAK.md`）。
5. **证据等级**：Node 侧真实执行 = `EXECUTED_MOBILE`；官方源码 = `STATIC_CONFIRMED`；Flutter/Kotlin/Java/APK/真机 = `BLOCKED` 或 `UNKNOWN`（沙箱无工具链、禁止连手机）。
6. **SDK 限制**：`node:sqlite` 在 Node 22.19 仍打印 ExperimentalWarning，属正常；`gpt-tokenizer` 不可加载，notes 上下文上界走产品自带的字节回退分支。

## 结果文件约定

- `results/db-scale.json`：Stage 2 各规模完整指标（`startedAt`/`finishedAt`/`errors`）。
- `results/s4-faults.jsonl`：每场景一行 `{id,name,trials,passed,ms,at}`，另有 2 条 `faultNote`（真实 SIGKILL 次数/版本）。
- `soak/<label>/samples.jsonl`：每 30 s 一行 `{at,elapsedMs,rounds,rss,heapUsed,heapTotal,external,arrayBuffers,cpuPercentOneCore,loopDelayMeanMs,loopDelayMaxMs,activeResources,fds,dbBytes,walBytes,gcRss,gcHeapUsed,counters,fixture,...}`。
- `soak/<label>/summary.json`：结束时汇总（rounds、errors、峰值、DB 行数等）；`done.json` 只有正常结束才写（可用于断点判定）。
  - 字段注意：`soak.mjs`/`track-c.mjs` 在 2026-12-27 05:41Z 修正了 `summary.startedAt`（旧版误写为收尾时刻，本轮 trackA、trackC 与 trackB seg-01..12 仍是旧写法；seg-13..24 已带 `startedAt`/`finishedAt`）。实际起止时间以 `samples.jsonl` 首末行的 `at` 与 `summary.actualMs` 为准（`tools/analyze-soak.mjs` 的 `sampleStats.firstAt/lastAt` 即由此得出，分析不依赖 `summary.startedAt`）。
- `results/soak-analysis-*.json`：`tools/analyze-soak.mjs` 的统计输出（预热跳过 15%、四分位均值、每小时/每千轮斜率）。

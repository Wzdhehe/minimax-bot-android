# V14 独立长稳、审批历史与诊断隐私验收工具

只读产品树下运行，可指定任意产品根目录（`--root` 或 `PRODUCT_ROOT`）；主测试环境为
**Node v24.22.3**（`PATH` 指向该版本即可）：

```bash
ROOT=/path/to/product
TOOL="$ROOT/dsh-go/tooling/bunny-reliability/v14-soak"
NODE_DIR=/path/to/node24/bin   # Node v24.22.3

PATH="$NODE_DIR:$PATH" NODE_NO_WARNINGS=1 node "$TOOL/run-tests.mjs" --root="$ROOT" --out="$TOOL/out/tests"
PATH="$NODE_DIR:$PATH" NODE_NO_WARNINGS=1 node "$TOOL/run-existing.mjs" --root="$ROOT" --out="$TOOL/out/existing"
PATH="$NODE_DIR:$PATH" NODE_NO_WARNINGS=1 node "$TOOL/run-v13-host.mjs" --root="$ROOT" --out="$TOOL/out/v13-host"
PATH="$NODE_DIR:$PATH" NODE_NO_WARNINGS=1 node "$TOOL/bench/compare.mjs" --root="$ROOT" --out="$TOOL/out/bench" --duration=8 --reps=5 --interval=3 --max-rate=9
ROOT="$ROOT" OUT="$TOOL/out/soak" TOTAL=5520 SEGMENT=900 bash "$TOOL/soak/run-arms.sh"
PATH="$NODE_DIR:$PATH" node "$TOOL/soak/analyze.mjs" --out="$TOOL/out/soak" --tags=bounded,no-cleanup,empty
PATH="$NODE_DIR:$PATH" node "$TOOL/collect-evidence.mjs" --root="$ROOT" --out="$TOOL/out" --generated-file=/path/to/mobile.generated.mjs
PATH="$NODE_DIR:$PATH" node "$TOOL/verify-evidence.mjs" --root="$ROOT" --baseline=<被测 SHA>
```

- 如已有独立构建的插件生成物目录，可给 `run-v13-host.mjs` / `run-existing.mjs` 加
  `--generated-dir=/path/to/plugin-build`；脚本仅在运行期间创建符号链接，结束后删除。
- 前置（不改锁文件；生成物不入库）：`dsh-go/tooling/mobile-runtime-bundle` 与
  `dsh-go/tooling/bunny-plugins` 各执行 `npm ci --ignore-scripts` 以取得 re2js/esbuild
  等锁定依赖。插件相关测试/探针还需要用固定官方 `minimax-code@83d6ef82` 构建
  `mobile.generated.mjs`；本工具默认的审批、诊断与 soak 不依赖它。
- `collect-evidence.mjs` 只复制脱敏摘要、TAP、soak 分段摘要与 gzip 样本到
  `docs/research/v14-soak/evidence/`，复制前对每个文本（含 gzip 解压后）扫描合成敏感串，命中即失败。

## 模式（同机同夹具）

- `bounded`：每轮写入历史终态审批（executed/failed/denied/expired，rotate）、
  每 50 轮一条保留的 `needs_review`、以及有界环内的 pending/claimed 进行中记录；
  每 50 轮调用产品保留期清理 API（存在时）或明确计数的夹具侧限额清理（V13 基线
  没有 API 时）。修复后应能看到 `productPruned>0`、`fixturePruned=0`。
- `no-cleanup`：完全相同的负载，绝不删除产品审批行（不设夹具清理），作为
  “不主动删产品审批”的对照；仅在 `--max-rows`（默认 120000）处有安全阀并计数。
- `empty`：只建空表并采样，作为 Node/V8/采样器本身的空夹具对照。

每 15 秒（`--interval`）固定间隔采样：RSS、GC 前/后 heapTotal/heapUsed、
external、arrayBuffers（`--expose-gc`，每次采样调用两次 `global.gc()`，
分别记录 before/after）、fd 数（/proc/self/fd）、活动资源类型计数、
SQLite 主库/WAL/SHM 字节、审批按状态/结果计数（pending、claimed、completed
executed/failed/denied/expired/queue_cancelled/queue_expired/needs_review 等）、
夹具创建/修剪/内存保留量。所有样本逐行追加 JSONL，内存中仅保留最后一个样本。

## 分段、续跑与统计

`soak/launcher.mjs` 每段启动全新 Node 进程（新 V8 堆），共用同一 SQLite 文件，
并在每段启动时调用 `recoverInterrupted` 模拟重启恢复；进度保存在
`<tag>-status.json`、`<tag>-segNNN.json`、`<tag>-samples.jsonl`。重复执行
`run-arms.sh` 会从已完成段继续直到累计实际运行时间达到 `TOTAL` 秒；分段
时长、失败重试（最多 3 次）与阶段均记录在状态文件。`soak/analyze.mjs` 生成
`soak-analysis.json`：按时间顺序的首/末值、四分位均值、增长百分比、GC 回收量、
GC 后保留增量、fd/活动资源/SQLite 峰值、审批最终计数与夹具保留量。

## 用例与基线缺口

- `tests/t01-approval-states.mjs`：全部审批状态、重复 create/claim 幂等、
  receipt 最小化、finish/recover 幂等、DB 重开恢复。V13 基线通过。
- `tests/t02-approval-retention.mjs`：保留期（30 天 vs 365 天）、限量清理
  （limit=3）、needs_review/进行中/过期语义、幂等、重启恢复。V13 基线没有
  `prune/cleanup/sweep` API，4 项以 `retention_api_missing` 失败并单独列为
  基线缺口，不计为通过。V14 实现后由 `lib/retention.mjs` 适配实际签名。
- `tests/t03-diagnostic-privacy.mjs`：向 runtime diagnostics、任务事件、
  permission receipt 与子进程 stdout/stderr 注入合成敏感串（`sk-`、Bearer、
  `password=`、`api_key=`、私钥块、URL 凭据、Cookie、`token=` 与敏感键），
  断言快照/落库 payload/日志无残留，环形上限 96/24/32。
- `soak/probe-plugin.mjs`（如插件生成物可用）：按 V12 soak 的插件账号切换/
  启用/单技能切换负载复查 external/arrayBuffers 来源；未构建时在报告中标注。

## 边界

只使用合成数据、本地临时/内存 SQLite、模拟时钟与空夹具；不联网、不接真实
账号/模型/手机。宿主 Node 堆、GC、fd、SQLite 数字不代表 Android 进程、系统
唤醒、耗电或真机 FPS；Android/Flutter/WebView/Kotlin 项必须单独在真机验收。

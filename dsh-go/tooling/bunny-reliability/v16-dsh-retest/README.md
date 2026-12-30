# V16 联合提交独立复验离线夹具（v16-dsh-retest）

V16 联合提交的独立复验离线夹具。只使用合成数据、Node 原生 ESM 与 `node:sqlite`，不安装依赖、不访问网络。旧夹具保留在 `qa/v16-dsh @ 8bb6e3e6` 的 `dsh-go/tooling/bunny-reliability/v16-dsh/`，本目录是独立适配副本，不改动旧夹具与旧结果。

## 一键运行

```bash
cd /workspace/v16/dsh-retest
node dsh-go/tooling/bunny-reliability/v16-dsh-retest/run.mjs \
  --root /workspace/v16/dsh-retest-target \
  --seed 20261230 \
  --warmup 1 \
  --repeats 5 \
  --out docs/research/v16-dsh-retest/raw/v16-retest-results.json
```

- 默认 `--repeats 5`（少于 5 会报错），默认 seed `20261230`，默认预热 1 次。
- `--out` 省略时把完整 JSON 输出到 stdout，摘要行改走 stderr，stdout 可直接 `> result.json`。
- 本次正式运行环境：Node v22.19.0（与旧 V15 原始结果同 Node 版本，便于对照）；`node:sqlite` 会打印 ExperimentalWarning，属预期。
- 输出摘要会列出每个场景的 n、动作中位耗时与范围、已加载/DB/渲染可见行、确定性标记。

## 文件

| 文件 | 作用 |
|---|---|
| `run.mjs` | 参数解析、预热、重复运行、统计汇总、JSON 输出 |
| `lib/stats.mjs` | 中位数/区间/指标扁平化/差分 |
| `lib/dataset.mjs` | 固定 seed 的合成消息、内存 SQLite 表、增删改辅助 |
| `lib/server.mjs` | 联合协议的 `/bunny/state`、`/progress`、`/history`、`/task/inbox`、`/send` 离线建模；`history` 调用**真实产品** `bunny-store-session.mjs`；含身份/代次、before 回显、错页覆盖与迟到响应闸门 |
| `lib/client.mjs` | `BunnyHomeState` 联合行为镜像：`HistoryIndex`/`tailOverlap`/`append`、`reconcileBunnyWindow`、`_bindOwner`、`_sameSnapshot`、`_visibleRun`、`_readPage` 同游标重试与拒绝、`progressOnly`、`_pastCursors` |
| `lib/scenarios.mjs` | 24 个场景及断言（保留并适配旧 16 项，新增 8 项） |
| `README.md` | 本文件 |

## 设计边界（重要）

- **不是 Flutter/Dart 实测**：客户端行为是 JS 镜像，不产生 Android 帧率/功耗/内存结论；真实 Dart 结果见 `docs/research/v16-dsh-retest/SUMMARY.md` 的独立章节。
- **服务端不是生产字节级复刻**：完整 `bunny-preview.mjs` 的启动与插件依赖走单独 Linux Preview 临时环境；本离线镜像只有 `history()` 直接调用真实 `dsh-go/runtime/minimax-bot-host/bunny-store-session.mjs`，其余路由按联合提交 `bunny-preview.mjs` 的结构与新增字段建模（合成工具目录/模型/任务报告/steering 行）。因此请求字节数与绝对耗时只用于同一夹具内比较，不代表生产数值。
- **只使用合成数据**：无真实账号、手机、密钥、外部模型或网络；不包含微信/QQ 内部实现推测。
- **确定性近似**：产品的 `_refreshTaskInbox()` 在 `_load` 中是 `unawaited`，夹具中按顺序等待，以便每次重复的请求计数确定；`/state` 的固定元数据体积来自合成目录，不代表生产具体值。
- **旧工具适配**：旧夹具硬编码的 V15 行为与行号只在本独立副本中适配为联合协议，没有放宽任何行为断言；具体变更见 `docs/research/v16-dsh-retest/ADAPTATIONS.md`。
- 24 个场景全部在本分支当前代码与上述合成世界下通过；修改夹具后需重新运行并确认 `deterministic` 为 true。

## 输出格式

`docs/research/v16-dsh-retest/raw/v16-retest-results.json` 顶层：

```
meta: { fixture, seed, repeats, warmup, root, node, note }
scenarios: [
  {
    name, description, n,
    deterministic: { result, metrics, workload },
    result,                    // 场景动作返回/断言摘要
    workload: { loadedRows, dbTotal, renderedVisibleLast, renderedRowCount, renderedItemCount, renderedCumulativeVisible, ... },
    timingMs: { setup: {n, median, min, max}, action: {...} },
    metrics: {
      totals,                  // 含 setup 的累计指标中位数/范围/确定性
      action,                  // 动作期差分的指标中位数/范围/确定性
      sampleMetrics            // 单次样本的完整原始 metrics
    }
  }
]
```

关键口径：`loadedRows` = 客户端当前持有消息数；`dbTotal` = 当前会话 SQLite 行数；`renderedVisibleLast` = 懒渲染可见行（合成视口 12）。请求/字节/解析分别来自 `byEndpoint.*.requests`、`responseBytes`、`parses`；合并扫描 `client.mergeRowsScanned`；索引扫描 `client.indexRowsVisited`；桥接 `client.bridgePages`；定位 `client.locatePages`。

## 复现输出校验

本次结果：24 个场景、每场景 n=5、预热 1、seed=20261230、Node v22.19.0，全部场景 `deterministic.result/metrics/workload = true`。完整结果见 `docs/research/v16-dsh-retest/raw/v16-retest-results.json`，表格与解释见 `docs/research/v16-dsh-retest/SCENARIOS.md`。

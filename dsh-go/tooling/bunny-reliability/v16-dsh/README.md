# V16 Bunny 主聊离线对照夹具

V16 「DSH Go 与主聊增量同步」的可复现离线研究夹具。只使用合成数据、Node 原生 ESM 与 `node:sqlite`，不安装依赖、不访问网络。

## 一键运行

```bash
# 在仓库任意位置均可，只要 --root 指向含 dsh-go/runtime/minimax-bot-host/bunny-store-session.mjs 的基线检出
node dsh-go/tooling/bunny-reliability/v16-dsh/run.mjs \
  --root /workspace/v16/dsh \
  --seed 20261230 \
  --warmup 1 \
  --repeats 5 \
  --out docs/research/v16-dsh/raw/v16-results.json
```

- 默认 `--repeats 5`（少于 5 会报错），默认 seed `20261230`，默认预热 1 次。
- `--out` 省略时把完整 JSON 输出到 stdout，摘要行改走 stderr，stdout 可直接 `> result.json`。
- 环境：Node 22+（本次宿主 Node v22.19.0）；`node:sqlite` 会打印 ExperimentalWarning，属预期。
- 输出摘要会列出每个场景的 n、动作中位耗时与范围、已加载/DB/渲染可见行、确定性标记。

## 文件

| 文件 | 作用 |
|---|---|
| `run.mjs` | 参数解析、预热、重复运行、统计汇总、JSON 输出 |
| `lib/stats.mjs` | 中位数/区间/指标扁平化/差分 |
| `lib/dataset.mjs` | 固定 seed 的合成消息、内存 SQLite 表、增删改辅助 |
| `lib/server.mjs` | `/bunny/state`、`/progress`、`/history`、`/task/inbox`、`/send` 离线建模；`history` 调用**真实产品** `bunny-store-session.mjs` |
| `lib/client.mjs` | `BunnyHomeState` 关键行为镜像：`_load`、`_poll`、`_fetchOlder`、`_locate`、`_refreshTaskInbox`、`mergeBunnyLatest/Older`、索引、渲染、草稿与引导回执 |
| `lib/scenarios.mjs` | 16 个场景及断言 |
| `README.md` | 本文件 |

## 设计边界（重要）

- **不是 Flutter/Dart 实测**：环境无 `dart` / `flutter`，客户端行为是 JS 镜像，不产生 Android 帧率/功耗/内存结论。
- **服务端不是生产字节级复刻**：完整 `bunny-preview.mjs` 依赖未提交的 `node_modules/re2js`，本次禁止安装依赖；因此只有 `history()` 直接调用真实 `dsh-go/runtime/minimax-bot-host/bunny-store-session.mjs`，其余路由按固定基线 `bunny-preview.mjs` 行号与结构近似建模（合成工具目录/模型/任务报告/steering 行）。
- **只使用合成数据**：无真实账号、手机、密钥、外部模型或网络；不包含微信/QQ 内部实现推测。
- **确定性近似**：产品的 `_refreshTaskInbox()` 在 `_load` 中是 `unawaited`，夹具中按顺序等待，以便每次重复的请求计数确定；`/state` 的固定元数据体积来自合成目录，不代表生产具体值。
- 十六个场景全部在本分支当前代码与上述合成世界下通过；修改夹具后需重新运行并确认 `deterministic` 为 true。

## 输出格式

`docs/research/v16-dsh/raw/v16-results.json` 顶层：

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

本次结果：16 个场景、每场景 n=5、预热 1、seed=20261230，全部场景 `deterministic.result/metrics/workload = true`。完整结果见 `docs/research/v16-dsh/raw/v16-results.json`，表格与解释见 `docs/research/v16-dsh/SCENARIOS.md`。

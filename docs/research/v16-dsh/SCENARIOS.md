# V16 · 离线夹具、场景与原始指标

## 1. 夹具结构与边界

- 位置：`dsh-go/tooling/bunny-reliability/v16-dsh/`
  - `lib/dataset.mjs`：确定性 `mulberry32` 合成语料 + `node:sqlite` 内存库（`messages`、`preview_messages`、`steering`）；无真实账号、无密钥、无网络。
  - `lib/server.mjs`：按固定基线 `bunny-preview.mjs` 的 `state/progress/history/task/inbox/send` 路由与行号建模；历史投影**直接调用真实产品** `dsh-go/runtime/minimax-bot-host/bunny-store-session.mjs :: history()`（含 limit/cursor 校验、display-only 投影、kind/空文本过滤、时间字段规则）。`preview_messages` meta 与 `steering` 注入、state 固定元数据按源码结构用合成内容近似。
  - `lib/client.mjs`：`BunnyHomeModel`，按 `bunny_home.dart` / `bunny_timeline.dart` / `bunny_chat_rows.dart` / `bunny_main_steering.dart` 的函数和行号镜像 `_load`、`_poll`、`_fetchOlder`、`_locate`、`_refreshTaskInbox`、`mergeBunnyLatest`、`mergeBunnyOlder`、历史索引、未读、草稿与引导回执。
  - `lib/scenarios.mjs`：16 个场景，每个场景使用全新的内存世界和客户端；断言失败直接让夹具失败。
  - `run.mjs`：支持 `--root`、固定 seed、预热、重复次数与 JSON 输出。
- 为什么是镜像而不是 Flutter 实测：环境没有 `dart` / `flutter`；完整 `bunny-preview.mjs` 依赖仓库未提交的 `node_modules/re2js`，本次禁止引入依赖。因此：**服务端历史层是真实产品模块，客户端是经源码逐项对照的 JS 镜像；夹具不等于 Flutter 运行时，也不等同于生产字节级响应**。
- 为确定性做的两处显式近似：客户端 `loadState` 中把 `_refreshTaskInbox()` 的调度在夹具里按顺序等待完成（产品源码是 `unawaited`）；`/state` 的模型/工具目录为合成固定目录，只用于测量固定元数据与频次，不代表生产具体工具数量。

## 2. 运行方式与样本

```bash
cd /workspace/v16/dsh
node dsh-go/tooling/bunny-reliability/v16-dsh/run.mjs \
  --root /workspace/v16/dsh \
  --seed 20261230 --warmup 1 --repeats 5 \
  --out docs/research/v16-dsh/raw/v16-results.json
```

- 固定 seed：`20261230`；先对全部场景做 1 次预热（不计入样本），再每个场景重复 5 次（n=5）。
- 原始结果：`raw/v16-results.json`。每场景包含：`result`（动作返回）、`workload`（已加载/数据库/渲染）、`timingMs`（setup/action 的中位数与 min-max）、`metrics.totals`（含 setup 的累计）、`metrics.action`（动作期差分，用于下表）、`metrics.sampleMetrics`（原始单次样本）。
- 所有 16 个场景的 `deterministic.result/metrics/workload` 均为 `true`（同一 seed 下结果与计数可复现）。
- 计时是宿主 Node（v22.19.0）在内存 SQLite 上的毫秒数，**不是 Android 帧耗时、帧率、内存或功耗**；表内范围为 5 次样本的 min-max。

## 3. 场景指标表（动作期，n=5）

列说明：`S/P/H/I/G` = `state/progress/history/task/inbox/send` 请求次数；字节 = 动作期响应字节中位数；解析 = 动作期 JSON 解析次数；合并扫描 = `mergeRowsScanned`；索引扫描 = 历史索引遍历行数（`indexRowsVisited`）；“已加载 / DB / 渲染”为动作结束后的 `loadedRows / dbTotal / rendered.visibleLast`。所有场景渲染可见行恒为 12（合成视口），与加载量和 DB 总量分开统计。

| 场景 | S/P/H/I/G | 响应字节 | 解析 | 合并扫描 | 索引扫描 | 已加载 / DB / 渲染 | 动作中位 ms [范围] |
|---|---|---:|---:|---:|---:|---|---|
| `no_change` | 1/0/0/1/0 | 18,931 | 2 | 241 | 90 | 90 / 1,200 / 12 | 0.649 [0.634–1.168] |
| `progress_activity_only` | 0/3/0/0/0 | 362 | 3 | 0 | 0 | 60 / 300 / 12 | 0.151 [0.125–0.19] |
| `progress_only` | 5/5/0/5/0 | 95,675 | 15 | 1,205 | 450 | 90 / 1,200 / 12 | 3.251 [2.884–3.854] |
| `new_message` | 1/1/0/1/0 | 18,874 | 3 | 243 | 91 | 91 / 1,201 / 12 | 0.784 [0.732–0.82] |
| `old_modified_deleted` | 1/0/0/0/0 | 18,840 | 1 | 239 | 89 | 89 / 1,198 / 12 | 0.779 [0.756–1.302] |
| `disconnect_30` | 1/0/1/1/0 | 25,301 | 3 | 101 | 65 | 65 / 1,235 / 12 | 1.201 [1.183–1.246] |
| `disconnect_600` | 1/0/20/1/0 | 146,475 | 22 | 600 | 600 | 600 / 1,820 / 12 | 19.465 [10.338–20.219] |
| `cap_recovery_proof` | 0/0/2/0/0 | 13,499 | 2 | 1,290 | 1,290 | 660 / 1,820 / 12 | 1.323 [1.291–2.197] |
| `out_of_order_pages` | 0/0/1/0/0 | 6,586 | 1 | 60 | 59 | 59 / 120 / 12 | 0.478 [0.452–0.639] |
| `delayed_response` | 3/0/1/0/0 | 62,211 | 4 | 127 | 62 | 31 / 301 / 12 | 2.642 [2.539–3.012] |
| `account_switch_same_id` | 1/0/0/2/0 | 18,678 | 3 | 241 | 90 | 90 / 120 / 12 | 0.644 [0.625–0.8] |
| `account_switch_distinct` | 1/0/3/2/0 | 38,573 | 6 | 120 | 120 | 120 / 120 / 12 | 1.481 [1.441–1.514] |
| `draft` | 2/1/1/2/0 | 44,145 | 6 | 482 | 240 | 90 / 300 / 12 | 1.473 [1.377–2.212] |
| `guidance_receipt` | 3/0/0/0/3 | 56,523 | 6 | 183 | 90 | 30 / 300 / 12 | 2.43 [1.563–2.7] |
| `guidance_draft_edit` | 1/0/0/0/1 | 18,880 | 2 | 61 | 30 | 30 / 300 / 12 | 0.586 [0.584–0.827] |
| `unread_locate` | 1/0/38/0/0 | 269,542 | 39 | 1,237 | 1,204 | 1,172 / 1,202 / 12 | 11.816 [10.956–14.206] |

补充固定元数据：夹具中 `/state` 去掉 `messages` 后的 JSON 体积（`server.stateNonMessageBytesLast`）约 **11,798–11,928 字节**；无变化刷新动作期共 18,931 字节（其中 state 约 18,828 字节、inbox 约 103 字节），即多数体积是每次重发的固定元数据而不是增量消息。生产工具目录大小会变化，此处只说明结构成本。

## 4. 逐场景结果与解释

1. `no_change`（已加载 90，刷新无变化）：动作期 1 次 state + 1 次 inbox，无 history；旧 60 条前缀全部保留，`nextCursor` 不变，无未读、无误删。**即使无变化也解析 18,931 字节并重新扫描 90 行索引。**
2. `progress_activity_only`（active.progress 不增加，仅 widgetDraft/read 变化 3 次）：只发 3 次 progress，共 362 字节，0 次 state、0 次索引扫描、0 次合并扫描；这是最值得保留的轻量路径。
3. `progress_only`（progress 从 1 增到 5，历史不变）：5 次 progress 每次触发完整 state，并因默认 `refreshInbox` 再触发 5 次 inbox；动作期 15 请求、95,675 字节、150 条服务端水合、5 次索引重建/450 行索引扫描；已加载仍为 90。**这是 V16 最直接的成本放大点。**
4. `new_message`（回合末新增 1 条 assistant，用户滚离底部）：1 progress + 1 state + 1 inbox；已加载 91，旧 90 条保留，新增未读 1、边界 `m1200`；合并扫描 243、索引扫描 91。
5. `old_modified_deleted`（修改旧页 `m1120`、删除旧页 `m1125`、删除最新窗口 `m1195`）：最新窗口删除被合并移除（89 条：60 旧前缀 + 29 最新）；旧页修改客户端仍保留旧文本（未变成 `modified-stale`），旧页删除仍在客户端（幽灵行），但 DB 中该行确已删除（DB 总量 1,198）。**旧页修改/删除不可由当前 state+history 窗口发现。**
6. `disconnect_30`（断线新增 35 条，跨 30 条窗口）：state 不重叠后桥接 1 页，找回旧 30 条，已加载 65，DB 1,235，无丢失、无错误删除。
7. `disconnect_600`（断线新增 620 条）：桥接 20 页/600 行达到上限，动作期 22 请求、146,475 字节；已加载 600，DB 1,820；30 条被替换出已加载视图（`evictedLoadedNotDeleted=30`），仍保留 `nextCursor` 供恢复，不是 30 条删除。
8. `cap_recovery_proof`（600 行后再拉 2 页）：从 600 恢复到 660，找回此前移出视图的 30 条，DB 仍 1,820，`nextCursor` 正常推进；证明 600 行是视图/桥接上限而非存储删除。
9. `out_of_order_pages`（旧页倒序、边界重复、漏 `m0089`）：30 行返回只接受 29 个新 ID，重复 ID 去掉；漏行 `m0089` 永远未加载，合并结果非单调（存在 `id[i] < id[i-1]`），游标按页推进越过漏行。`mergeBunnyOlder` 只做 ID 去重、不排序不补洞。
10. `delayed_response`（延迟 state/history 与较新 state 竞争）：动作期 3 次 state + 1 次 history 全部解析（62,211 字节），其中旧 state 与旧 history 各 1 次被 generation 丢弃；最终最新消息 `m0300` 保留，旧前缀使已加载为 31（30 新窗口 + 1 保留旧前缀）。**正确性成立，但旧响应流量/解析成本无法回收。**
11. `account_switch_same_id`（A/B 账号消息 ID 相同）：refreshInbox 只触发 1 次 session 重置，切换时旧 90 条未清；随后 state 与 A 旧前缀同 ID 重叠，未触发桥接，客户端变成 60 条 A 旧前缀 + 30 条 B 新窗口，仍保留旧游标（跨账号混合）。
12. `account_switch_distinct`（A/B 消息 ID 不同）：同样不清理旧 90 条；新 state 与 A 完全不重叠，桥接 3 页耗尽 B 后把 A 的 90 条替换为 B 的 120 条，`nextCursor` 置空；结果虽全为 B，但代价是额外 3 页 history，且依赖“ID 不重叠”才偶然正确。
13. `draft`（草稿存在）：进度递增触发 state、拉旧页、report 签名变化触发 state，草稿文本始终保留，`draftClears=0`；动作期 2 state + 1 progress + 1 history + 2 inbox。
14. `guidance_receipt`（引导回执）：首次发送服务端返回 409/changed；重试复用同一 `requestId`，最终回执校验通过并清空草稿；撤回返回 `withdrawn`；共 3 次 send + 3 次 state，`requestIdReusedOnRetry=true`。
15. `guidance_draft_edit`（发送期间用户继续编辑草稿）：回执通过后因草稿不再等于原文而保留新草稿，`draftClears=0`；证明“只在原文未变时清空”的防守逻辑有效。
16. `unread_locate`（滚离底部新增 2 条后定位 `m0050`）：未读 2、边界 `m1200`；定位从游标逐页回取 38 页（38 次 history），合并后已加载 1,172、DB 1,202，目标挂载成功；动作期 39 请求、269,542 字节、39 次解析、1,237 行合并扫描、1,204 行索引扫描。定位是单次最重的路径，且大量中间页都被加载进列表。

## 5. 指标口径与限制

- **已加载量**：客户端 `messages.length`（当前列表持有的行数，可受 600 行桥接/替换逻辑影响）。
- **数据库总量**：当前会话在内存 SQLite `messages` 表中的行数（夹具不把客户端视图当 DB 总量）；包含尚未加载或被桥接上限移出视图的行。
- **渲染量**：`lastRender.visible`（合成视口 12）；产品 Flutter 只懒构建可见行，索引/合并遍历与渲染可见行不是同一指标。
- **请求/字节/解析/合并/索引**：分别来自动作期差分 `metrics.action`；`indexRowsVisited` 对应 `_ChatHistoryIndex` 的全量遍历，`timelineRowsScanned` 在原始 JSON 的 totals 中也保留。
- 未覆盖：Flutter widget 行为、真实 Android 渲染管线、帧率/功耗、真实 HTTP 延迟分布、真实工具目录大小、真实账号会话历史、并发后台/生命周期切换的时序、服务端 schema 迁移、跨设备同步、上游/本仓 DSH 路径的 Darwin/Flutter 实测。
- 夹具失败会抛出 assertion 并终止该场景；本次 16 个场景全部通过，原始结果中 `deterministic` 全部为 true。

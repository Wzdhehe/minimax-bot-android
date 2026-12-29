# V16 · DSH Go 与主聊增量同步（一页结论）

- 基线：`Wzdhehe/minimax-bot-android @ origin/fix/v15-combined`，提交 `2335517184bbb50ae05b49c20772f4c023c64792`
- 研究分支/工作树：`qa/v16-dsh` / `/workspace/v16/dsh`
- 上游只读对照：`ccch1mneyyy/dsh-Go @ 8d197d8a9f0f77bdcaf953cc5c05e514425a1032`（AGPL-3.0）
- 夹具：`dsh-go/tooling/bunny-reliability/v16-dsh/`，固定 seed `20261230`，预热 1 次，重复 5 次；原始结果 `raw/v16-results.json`
- 重要边界：夹具是 Node 离线镜像，历史投影调用真实产品 `bunny-store-session.mjs`，但**不是 Flutter/Dart 实测，也不是 Android 真机帧率或功耗**；合成数据不含真实账号或外部服务。

## 结论（先看这五条）

1. **Bunny 主聊没有走 DSH 的 `ChatState / ChatTranscript / SessionApi`。** `BUNNY_PREVIEW` 为真时入口直接挂 `BunnyHome()`（`dsh-go/app/lib/main.dart:38`）；`BunnyHome` 不导入 `package:dsh_client`，而是通过自有 `BunnyClient` 调 `/bunny/state`、`/bunny/progress`、`/bunny/history`、`/bunny/task/inbox`。上游与本仓的 `watch()` + seq 事件折叠路径是另一条路径，不能假设上游修复会自动覆盖 Bunny。
2. **当前同步的主要成本不是“历史页”，而是每次触发都重取完整 `state` 并顺带读 `task/inbox`。** `/bunny/state` 每次携带最新 30 条消息与约 11,800 字节的固定元数据（模型/工具目录/权限等，合成载荷测量）；`_load()` 默认再调用 `_refreshTaskInbox()`（`bunny_home.dart:1128`、`:1323`）。夹具中“纯进度递增 5 次”在动作期产生 **15 次请求 / 95,675 字节 / 150 条服务端水合 / 450 行索引扫描**；“无变化刷新一次”仍有 **2 次请求 / 18,931 字节**。
3. **没有进度变化时，`/bunny/progress` 很便宜。** 仅 activity/read 变化的 3 次轮询只产生 **3 次请求 / 362 字节 / 0 次 state / 0 行索引扫描**。因此应保留“轻量进度轮询”，但不要让 progress 的每次递增都升级为全量 `state`。
4. **600 行桥接上限是“已加载视图上限”，不是删除，也不是数据库总量。** 断线新增 620 条后，动作期桥接 20 页、取回 600 条，客户端已加载 600 条，数据库总量 1,820 条，被移出视图的 30 条仍在库中并可由旧页再次取回（`disconnect_600`、`cap_recovery_proof`）。所有场景的渲染可见行恒为 12（合成视口），加载量 600/1,172 不代表渲染量。
5. **需要修的同步正确性问题集中在旧页与切号。**
   - 已加载旧消息的修改/删除在最新 30 条窗口之外不会刷新，形成陈旧文本与“幽灵行”（`old_modified_deleted`：60 条旧前缀保持原状，1 条旧删除仍在客户端）。
   - 旧页掉序且漏 1 条时，`mergeBunnyOlder` 只按 ID 去重、不排序不补洞，游标继续前进，漏行永远不加载（`out_of_order_pages`：30 行返回、29 行接受、1 行丢失、顺序非单调）。
   - 切号时 `_refreshTaskInbox` 只重置引用、不清理 `messages`（`bunny_home.dart:1478-1481`、`:2764-2776`）。若两账号消息 ID 相同，A 的 60 条旧前缀被接到 B 的 30 条新窗口，形成 90 条跨账号混合视图且保留旧游标（`account_switch_same_id`）；ID 不同的场景则靠桥接 3 页覆盖掉旧 90 条（`account_switch_distinct`）。
   - 延迟响应有 generation 丢弃保护，正确性成立，但旧响应仍完成网络与 JSON 解析（`delayed_response`：动作期 3 次 state + 1 次 history 全部解析，其中 1+1 被丢弃，消耗 62,211 字节）。
   - 草稿在普通重载、拉旧页、报告变化触发的重载中都不被清空；引导回执校验、requestId 重试复用、草稿变更保护均符合源码预期（`draft`、`guidance_receipt`、`guidance_draft_edit`）。

## 最小兼容方案（建议顺序）

- **P0（正确性，先做）**：切号检测到 `mainSessionId` 变化时，在应用新 state 前原子清空 `messages`、`nextCursor`、未读边界与相关引用分片；所有读取/分页/定位都校验 generation 与 session 归属。旧页合并增加游标连续性与顺序/缺口检查，发现缺口时不要静默前进游标。保持现有 `/state` 兜底。
- **P1（成本，再降频）**：在响应中增加服务端版本/游标（如 `historyVersion` 或 `stateCursor`），先加可选的增量端点（例如 `/bunny/delta?since=...`）返回新增/变更/删除 ID、轻量 active 与 task 报告签名；客户端仅在游标有效且会话一致时走增量，失败/过期/冷启动回退完整 `state`。`progress` 载荷可携带同一版本号，版本不变就不升级为 `state`。同时把 `task/inbox` 的轮询与 state 读解耦，避免每次 `_load` 都附带一次 inbox。
- **P2（更远）**：本地事件/乐观草稿/引导回执继续本地持有，只在服务端确认或回合结束时对齐；不要为省轮询就直接盲加常驻长连接（WebSocket/SSE）。先做 HTTP 游标增量 + 低频完整刷新兜底；只有在真机测得轮询开销/后台唤醒确有瓶颈时，再评估长连接的重连、鉴权、顺序、后台限制成本。
- **何时必须完整刷新**：冷启动、切号/会话切换、游标失效或服务端 epoch 变化、断线超过游标窗口、旧消息修改/删除需要跨窗口可见时（除非增量协议提供 tombstone/版本）、应用回到前台且版本不一致。**何时可复用本地状态**：无变化、纯进度/activity、草稿编辑、已在本地的同 ID 新消息、已确认的引导回执。

## 未运行 / 未覆盖（如实列出）

- 未运行 `flutter test` / `flutter analyze`：环境没有 `dart` / `flutter` SDK。
- 未构建或运行 Android ARM64 APK、WebView、真机/模拟器；没有帧率、jank、内存、功耗、后台唤醒数据。
- 未能直接导入完整 `bunny-preview.mjs` / `bunny-actions.mjs`：缺少仓库未提交的 `node_modules/re2js`，且本次禁止引入依赖；夹具只调用真实 `dsh-go/runtime/minimax-bot-host/bunny-store-session.mjs` 的历史投影，其余 state/progress/inbox 路由按固定基线源码行号近似建模，**不是生产字节级复刻**。
- 未访问真实账号、真实模型或线上服务；没有测试微信/QQ 内部实现，也没有据此推测其行为。
- 未合入联合分支、未建 PR、未修改产品代码与既有测试断言。

## 证据路径

- 调用链与源码行号：`docs/research/v16-dsh/CALL_CHAIN.md`
- 三处同步路径对照：`docs/research/v16-dsh/UPSTREAM_COMPARE.md`
- 16 个场景与指标口径：`docs/research/v16-dsh/SCENARIOS.md`
- 原始结果（5 次重复，每场景 n=5）：`docs/research/v16-dsh/raw/v16-results.json`
- 给 Codex B 的交接：`docs/research/v16-dsh/HANDOFF.md`
- 夹具与一键复现：`dsh-go/tooling/bunny-reliability/v16-dsh/run.mjs`、`README.md`

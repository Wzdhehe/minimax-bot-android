# 09 主控接线要求（V14 集成交接）

本文件给后续 V14 集成/主控使用；V13 首轮验收已完成的部分不重复要求，只列复测与接线要点。

## 1. 必须由主控提供的输入

1. **V14 集成后的完整 SHA**（40 位）与可访问的干净工作树/分支；不能用 V13 基线或移动中的分支代替。
2. 若 V14 改变了插件生成物/上游 pin，请给出可复现的生成物或构建命令；本轮独立构建的
   `mobile.generated.mjs` sha256 为 `0ac4b51e5d8f5d6a47998b9b22df4fd75d843d2eec6e6cfa3106b7b9ede5ffca`。
3. 若 V14 的 Node/SDK 版本变化，请说明；本工具主环境固定 **Node v24.22.3**，Node 22 只作对照。

## 2. 审批历史清理 API 的接线要求（DEF-V14SOAK-001）

V13 没有保留期/清理 API，t02 4 项预期红；V14 集成需让同一套 t02 转绿，并满足：

- **导出位置**：`dsh-go/tooling/android-node-probe/bunny-permissions.mjs` 的 permission store 对象
  （或模块导出）提供名称含 `prune|cleanup|sweep|trim|retain|purge|compact` 的函数；
  `lib/retention.mjs` 会自动发现（建议命名 `pruneHistory` 或 `cleanupHistory`，避免与既有
  `create/get/claim/finish/recoverInterrupted` 混淆）。
- **调用签名（两种任一）**：
  - store 方法：`store.pruneHistory({ nowMs, retentionMs, limit, olderThanMs, cutoffMs })`；
  - 或模块函数：`pruneHistory(db, { nowMs, retentionMs, limit, ... })`。
  返回 number 或含 `deleted/removed/count/changes/pruned` 的对象；适配器会读取。
- **语义**：
  1. 仅删除终态（`status='completed'`）且超过保留期（默认 30 天量级，支持参数覆盖）的行；
  2. `outcome='needs_review'` 永不自动删除；
  3. `pending`/`claimed` 进行中行保留；过期 pending 不得继续以活动 pending 堆积
     （置为 `completed/expired` 后再按保留期处理，或等价安全转换）；
  4. 单次删除不超过 `limit`（如 200–500），积压需多轮清理；返回准确删除计数；
  5. 重复调用幂等、不报错、不改保留行；重启后先 `recoverInterrupted`（claimed→needs_review）
     再清理，关闭/重开 DB 结果一致。
- **触发时机**：Preview 启动 `recoverInterrupted` 之后、空闲维护或低优先级定时维护中调用；
  不阻塞首屏/审批交互；不把整个表一次删光；失败只记录闭集错误码，不记录参数/结果原文。
- **可观测**：日志/诊断只记录删除计数或闭集错误码（如 `approval_history_pruned`），不包含
  `params_json/result_json` 或用户路径；如需导出，沿用现有闭集/脱敏规则。

## 2b. 插件 store 重开内存保留（DEF-V14SOAK-002，P2，Node 宿主已确认）

- 现象：owner 切换时 `owner-store.mjs:61-64,74-87` 丢弃 active 并重开 store，`mobile.mjs:124-151,185,300,323-340`
  每次重开解析内置技能与 owner 插件行；30 次重开 GC 后 Node24 external +1.11 MB（+37.1 KiB/次）、
  Node22 +0.385 MB（+12.8 KiB/次），RSS 同步 +5.9/+4.9 MiB；10 分钟探针 Node24 +7.66 MiB、GC 不回落。
  V12 66 分钟 +17.45 MiB 与 1,429 次切换 ×12.8 KiB 吻合。
- 要求：保持账号/回执隔离，不得让不同 owner 共享可变状态；评估缓存不可变内置核心解析结果、
  避免每次切换重复解析/分配 Buffer、显式释放旧 store；在真机重复账号切换/重启场景验证
  RSS/external 是否回落。V14 复测时运行 `probe-store-open.mjs` 与 `probe-plugin.mjs --long-only`。

## 3. V14 合并后的复测清单（同一套 `--root` 工具）

```bash
export PATH=/workspace/v14/node24/bin:$PATH NODE_NO_WARNINGS=1
ROOT=/path/to/v14-worktree
TOOL="$ROOT/dsh-go/tooling/bunny-reliability/v14-soak"
# 只读产品树；若 V14 生成物不在产品树，加 --generated-dir=...
node "$TOOL/run-tests.mjs" --root="$ROOT" --out="$TOOL/out-v14/tests"
node "$TOOL/run-existing.mjs" --root="$ROOT" --out="$TOOL/out-v14/existing" --generated-dir=/path/to/plugin-build
node "$TOOL/run-v13-host.mjs" --root="$ROOT" --out="$TOOL/out-v14/v13-host" --generated-dir=/path/to/plugin-build
```

- **必须**：`t01` 2/2 保持通过、`t02` 4/4 从预期红转绿、`t03` 4/4 保持通过；既有专项 81/81
  与 V13 文档宿主 606/606 保持通过（Node 24）。
- **必须**：用 V14 SHA 重新跑 90+ 分钟真实墙钟 soak（不能复用 V13 数据），预期
  `bounded` 臂 `productPruned>0`、`fixturePruned=0`，而 `no-cleanup`/`empty` 对照仍成立；
  行数在 bounded 臂保持有界（needs_review 除外），GC 后 heap/external/arrayBuffers 无持续
  线性增长，fd/活动资源无泄漏。
- **必须**：如果 V14 修改了插件 store/生成物，重跑 `probe-plugin`、`probe-plugin --long-only`、
  `probe-store-open`；否则说明未变并可复用本轮 V13 基线数据（需在 V14 报告中引用 V13 SHA）。
  DEF-V14SOAK-002 需复核 `external/arrayBuffers/RSS` 是否停止随 store 重开线性增长。
- **保留**：完整离线双环境、默认节能、不加电量档位、不限制正常滚动帧率、不靠延长全部间隔掩盖
  问题、模型选择工具、不做自然语言关键词路由、原生授权/用户接管/后台限制/取消/到点提醒/
  诊断脱敏/账号隔离。任何为清理/性能改动而触碰这些边界的方案需先评审。

## 4. 交付/推进约定

- 本组只写 `docs/research/v14-soak/` 与 `dsh-go/tooling/bunny-reliability/v14-soak/`，不建 PR、
  不合并联合分支；V13 首轮交付在 `qa/v14-soak`（仅本组文件）。
- V14 集成后在同一对话提供 SHA；我复用同一套工具与用例复测，并把 V13/V14 结果分开记录。
- 真机项（Flutter/Kotlin/WebView/ARM64 Preview/系统授权/原生 Guest）仍需设备环境单独验收，
  Node 结果不能替代。

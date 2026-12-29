# V15 MCode05 多会话审批竞态与重复执行 · 首轮基线报告

生成时间（UTC）：2026-12-29T13:25:29.111Z
分支：`qa/v15-races`
工作树：`/workspace/v15/races`
被测产品基线/HEAD：`f411d72ff246aa0153a8c7fa5c9ff3a6771451bf`（tree
`c85bf86b74d37ea5595a85c67500aeea2f1d77e2`，`origin/fix/v14-combined`）

## 1. 结论摘要

- 首轮在 V14 固定基线完成；V15 集成 SHA 尚未收到，`notrun:v15-retest` 为 `NOT_RUN`。
- 官方只读参考：`MiniMax-AI/minimax-code @ 83d6ef829e74471eef2ab0adfac9fad361c71967`
  （本地 `/workspace/v14/official-src`），只读静态取证，未编译/未执行官方测试。
- 验收分列：**PASS 57 / FAIL 2 / BLOCKED 2 / NOT_RUN 3（总计 64）**。
- **P0/P1 缺陷：0**。
- **P2 缺陷 1 项**：`DEF-V15R-01` 任务取消未结算权限存储（2 个 FAIL 红测，
  `task:cancel-while-waiting`、`task:cancel-after-allow-queued`）；失败均为预期红测，
  已保留为 FAIL，**未计为 PASS**。
- P3 观察 2 项：`OBS-V15R-03`（主聊过期后权限行保持 pending，仅回执投影/再次 claim
  呈现 expired）、`OBS-V15R-02`（任务过期后旧版本请求返回
  `bunny_task_request_mismatch` 而非 `bunny_task_request_expired`）。
- 真实 Android ARM64 进程/APK、Flutter Widget、WebView/Kotlin 租约、真机锁屏/断线
  端到端因沙箱无工具链与设备标为 BLOCKED；真实账号切换运行时、官方 TypeScript 运行时
  编译执行标为 NOT_RUN。其余 57 项均在本地真实产品 Node 模块 + SQLite 上执行通过。
- 本组只新增 `docs/research/v15-races/` 与
  `dsh-go/tooling/bunny-reliability/v15-races/`，未修改产品源码、既有测试、构建配置、
  CI 或锁文件。

## 2. 环境与工具链

| 项 | 实测 |
| --- | --- |
| 宿主 | Linux x64（`linux` / `x64`） |
| Node | `v22.19.0`（`node:sqlite` 可用） |
| Android/Flutter/Kotlin 工具链 | `flutter=null`、`dart=null`、`gradle=null`、`java=null`、`javac=null`、`kotlinc=null`、`adb=null` |
| 官方快照 | `/workspace/v14/official-src`，HEAD `83d6ef829e74471eef2ab0adfac9fad361c71967` |
| 权限时钟 | 模拟基准 `1800000000000`，TTL `60000`ms（`PERMISSION_TTL_MS`）；基准测试宿主墙钟单独统计 |
| 依赖说明 | 产品 `bunny-file-tools.mjs` 导入 `re2js`；本沙箱以未跟踪的本地 `node_modules` 软链提供（不提交） |

所有竞态用可控时钟 `advance()` 与同步/微任务栅栏推进；模型输出为脚本化合成事件，
任务 repo/ingress/executor 与主聊模型/提交边界使用测试替身；权限校验、claim、
队列、调度、SQLite 持久化、交付文件存储与 `bunny-actions.coordinate` 执行均调用
`--root` 下的真实产品模块。

## 3. 可复制命令与结果文件

```bash
cd /workspace/v15/races
NODE_NO_WARNINGS=1 node dsh-go/tooling/bunny-reliability/v15-races/run.mjs \
  --root /workspace/v15/races \
  --out /workspace/v15/races/docs/research/v15-races/evidence/results.json
```

实际输出：

```text
{"PASS":57,"FAIL":2,"BLOCKED":2,"NOT_RUN":3,"total":64}
results: /workspace/v15/races/docs/research/v15-races/evidence/results.json
```

产物：

- `evidence/results.json`：全量 64 用例、meta、summary、defects、observations、bench、gaps。
- `evidence/SUMMARY.md`：运行器自动生成的摘要。
- `evidence/SHA256SUMS`：文档与证据校验和。

查看单项实测：

```bash
jq '.cases[] | select(.id=="task:cancel-after-allow-queued")' \
  docs/research/v15-races/evidence/results.json
```

## 4. 套件统计

| 套件 | 用例数 | PASS | FAIL | BLOCKED | NOT_RUN |
| --- | ---: | ---: | ---: | ---: | ---: |
| environment | 4 | 4 | 0 | 0 | 0 |
| staticWiring | 11 | 11 | 0 | 0 | 0 |
| official | 2 | 2 | 0 | 0 | 0 |
| permissionStore | 6 | 6 | 0 | 0 | 0 |
| mainQueue | 16 | 16 | 0 | 0 | 0 |
| taskRaces | 19 | 17 | 2 | 0 | 0 |
| benchmark | 1 | 1 | 0 | 0 | 0 |
| blocked | 2 | 0 | 0 | 2 | 0 |
| notrun | 3 | 0 | 0 | 0 | 3 |
| **合计** | **64** | **57** | **2** | **2** | **3** |

## 5. 关键结论（按用户场景）

1. **主聊忙碌时任务 B/C 同时申请、逆序审批 C→B**（`task:main-busy-BC-reverse`）：
   PASS。主聊保持忙碌，任务 B/C 各自只执行一次，实际执行顺序 `["C","B"]`，任务
   B/C 均 `completed`，主聊 pending ask 行保持不变；任务审批不阻塞主聊。
2. **主聊自身审批队列逆序 C→B**（`main:busy-BC-reverse-approve`）：PASS。忙碌期间
   两张卡均持久 `claimed` 且零变更；结束后按批准入队顺序执行，B/C 各一次，持久
   `executed`，回执 `accepted=true, decision=allow, outcome=executed`。
3. **一张审批不影响另一张（同标题不同 ID）**（`task:one-approval-isolation`）：
   PASS。任务 B/C 标题同为「同标题任务」但 requestId 不同；只批准 B 后仅 B 执行一次，
   C 保持 `waiting_approval`、权限行 `pending`、目标文件夹未动；随后批准 C 再执行一次，
   分别落到「归档B」「归档C」。
4. **并发相同工具同参数**（`task:same-tool-same-params`）：PASS。B/C 的 action+params
   相同（digest 相同）但 requestId 不同；批准 B 只执行一次，C 未批不执行；之后批准 C
   因目标版本已变化执行失败（`outcome=failed`），不产生第二次写入，最终目录仍为「归档」。
5. **重复点击与 allow/deny 竞争**：PASS。主聊并发同 allow 只接受 1 次（另一次
   `ask_busy`）、claim 1 次、执行 1 次；并发 allow/deny 仅 1 次生效且持久结果/执行一致；
   顺序重复提交被拒。任务侧并发重复点击 accepted=1、claims=1、executions=1；
   并发 allow/deny 仅一次生效；顺序重复第二次被拒。
6. **过期前后**：
   - 权限存储 TTL 边界（`store:ttl-before-exact-after`）：`expiresAt-1` 可 claim 并执行；
     `now == expiresAt` 及之后拒绝 `permission_expired`/`permission_closed`，行落
     `completed/expired`。
   - 任务 TTL 前 1ms 批准执行一次（`task:expiry-before`）；到期边界及之后批准被拒、
     任务 `failed/permission_expired`、请求 `expired`、零执行（`task:expiry-exact-after`）。
   - 主聊过期后批准：拒绝 `permission_expired`、零执行、回执投影 `expired`
     （`main:late-after-expiry`）。
7. **已 claim allow 但排队超过 TTL**：
   - 主聊：`main:queue-expired` 全部 `queue_expired`、零执行；边界用例中早批准者
     排队过期取消，晚且未过期者继续执行一次（`main:queue-expired-boundary`）。
   - 任务：`task:claimed-queued-expired` 在执行前 `checkClaim` 复核失败，记录
     `queue_expired`，零执行，权限行 `completed/allow/queue_expired`，任务终态
     `failed`，任务请求 `answered/outcome=queue_expired`。
8. **权限撤回**：`main:revoke-pending` PASS：pending 撤回后行 `completed/expired`，
   回执 `expired`，迟到批准被拒、零执行；`store:revoke-only-pending` 证明
   `revoke` 只作用于 pending，已 claim 的 allow 不会被静默回滚。
9. **取消后迟到批准**：`task:cancel-late-approval` PASS：取消后旧/新版本批准均被拒，
   任务保持 `cancelled`、零执行。**但取消本身未结算权限存储，见 DEF-V15R-01**。
10. **账号/来源变化**：`main:source-change-account` PASS：模拟切号后另一主聊会话
    认领旧卡返回 `permission_source_mismatch`、零执行、行保持 pending；原来源仍可
    批准并执行一次。跨 session 任务回执与主聊错 askId 回执均 `permission_missing`
    （`store:source-and-receipt-isolation`）。真实账号切换运行时未测（`NOT_RUN`）。
11. **SQLite 重启与断线**：
    - `store:sqlite-restart`、`task:restart-claimed-queued`、
      `task:restart-running-claimed`、`main:restart-claimed-queued`：claimed allow
      恢复为 `completed/needs_review`，旧队列不重放，零执行，任务 /`main` 不误执行。
    - `task:restart-pending-approval`：待审批请求跨重启保留，重启后可批准且只执行一次。
    - `main:disconnect-receipt`、`task:disconnect-receipt`：回包丢失后重试被拒，不重复
      入队/执行；`/permission receipt` 返回已持久决定且执行次数为 1。
12. **执行失败不自动重放**：`main:execute-failure-no-replay` PASS：目标缺失记
    `completed/allow/failed`（`file_missing`），零实际变更，重复批准被拒。
13. **模式变化导致旧自动批准失效**：`main:mode-change-stale-automatic` 拒绝
    `permission_changed`、行保持 pending，显式批准执行一次；任务侧
    `task:automatic-mode-mismatch` 拒绝旧 `automaticMode`，显式批准执行一次。
14. **权限存储直接竞态**：200 轮 × 5 并发认领，每轮 1 接受 4 拒绝，总计
    accepted=200、rejected=800、badRounds=0；重复 requestId 相同内容幂等、冲突报
    `permission_duplicate_conflict`、不同 ID 同 digest 并存互不影响。

## 6. 缺陷与观察

### DEF-V15R-01（P2）任务取消未结算权限存储

- 触发用例：`task:cancel-while-waiting`、`task:cancel-after-allow-queued`。
- 现象：
  - 等待审批时取消：任务 `cancelled`、零执行、迟到批准被拒，但
    `preview_permission_requests` 行在取消时保持 `status=pending, decision=null,
    outcome=null`；TTL 内 `permissionReceipt` 返回 `accepted=false, outcome=pending`；
    TTL 后行仍 `pending`，仅回执投影为 `expired`。
  - 已批准 allow 排队时取消：任务 `cancelled`、零执行，但行永久保持
    `status=claimed, decision=allow, outcome=null`；回执 `accepted=true,
    outcome=claimed`。
- 位置：`dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs:1688-1768`
  `cancelTask` 只调用 `store.cancelPendingInputs`（:1717）与
  `store.cancelSessionRequests`（:1718），函数窗口内无 `permissions.revoke/finish`
  调用（`static:task-cancel-window` PASS，start=1688、end=1768）。
- 最短复现、时间线、期望/实测、修复建议见 `04-DEFECTS-RISKS-WIRING.md` 与
  `03-CASES.md`。

### 观察

- `OBS-V15R-03`（P3）：主聊过期后权限行保持 pending，仅 `permissionReceipt` 投影或
  再次 claim 时呈现 expired；不影响零执行/拒绝结论，但持久行不是终态。
- `OBS-V15R-02`（P3）：任务审批在 TTL 到期边界后，旧版本请求先因版本/session
  校验返回 `bunny_task_request_mismatch`，未直接返回 `bunny_task_request_expired`。

## 7. 宿主机基准（非真机）

最近一次运行（`bench:permission-contention`，`results.bench`）：

| 项 | 结果 |
| --- | --- |
| 环境 | `linux-x64`，Node `v22.19.0`，模拟时钟基准 `1800000000000` |
| 权限认领争用 | 200 轮 × 5 并发：accepted=200、rejected=800、宿主墙钟 `69.59ms` |
| 任务审批周期 | 20 个任务、并发 4：宿主墙钟 `54.52ms`、执行 20 次 |
| Android 真机 | `BLOCKED`（无设备/工具链） |

说明：TTL 与队列推进用模拟时钟 `advance`，上述耗时为宿主 Node 墙钟，不含真机
WebView/Flutter/Android 调度开销；不得当作真机性能。

## 8. BLOCKED / NOT_RUN

| 状态 | ID | 原因与已覆盖范围 |
| --- | --- | --- |
| BLOCKED | `blocked:android-arm64-preview` | 沙箱无 Android SDK/NDK/Gradle/设备，无法构建或运行 Android ARM64 `BUNNY_PREVIEW=true` APK；已用真实 Node 产品模块与 SQLite 覆盖协议/调度/执行路径 |
| BLOCKED | `blocked:flutter-widget-ledger` | 无 Flutter/Dart SDK；仅静态核对 Dart `ApprovalLedger`/归属/回执代码与服务器回执测试 |
| NOT_RUN | `notrun:account-switch-runtime` | 需 Flutter/Android 账号切换环境；模块级已覆盖 source.sessionId 错配拒绝、回执 askId/sessionId 拒绝与权限表无账号列静态风险 |
| NOT_RUN | `notrun:official-runtime` | 官方仅只读源码快照；本仓无官方 workspace 依赖/编译产物，未执行官方测试 |
| NOT_RUN | `notrun:v15-retest` | 尚未收到 V15 集成 SHA；收到后同一会话用同一 `--root`/夹具复测并分目录留存 |

## 9. 风险与主控接线点

完整清单见 `04-DEFECTS-RISKS-WIRING.md`。摘要：

- 先修复 `DEF-V15R-01`：在 `cancelTask` 中结算权限行（pending 用既有 `revoke`，
  已 claim allow 排队用 `finish(..., 'queue_cancelled')`），通过可选回调接入并保留
  旧宿主回退；Flutter 依据回执终态关闭卡片。
- A 组（调度与引导）：`bunny-task-scheduler.mjs` `cancelTask/resolvePermission/`
  `expireRequestsLocked/recover`；保持任务 `requestId=permission.requestId`、版本/
  session/automaticMode 校验与持久输入队列。
- B 组（审批决策与回执）：`bunny-preview.mjs` `createPreviewSendController`/  `createApprovalQueue`/`/permission receipt`/`/stop`；`bunny-permissions.mjs`
  `claim/revoke/finish/recoverInterrupted/permissionReceipt`。
- C 组（WebView 与浏览器会话）：本组未修改浏览器/WebView/Kotlin；任何浏览器卡仍须
  走同一结构化权限卡与归属校验，自动路径不得绕过人工接管与 Android 原生权限。
- 主控 Flutter：`bunny_permission_panel.dart` `ApprovalLedger`（单飞锁、
  `_closed/_unknown`、回执对账）、`bunny_home.dart:2180-2194` 主聊 owner
  `{requestId, askId}`、`bunny_task_detail.dart:376,1091` 任务 owner
  `{sessionId, requestId}` 与 `queue_cancelled/queue_expired/expired` 文案。

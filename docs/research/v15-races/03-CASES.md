# 用例结果、事件时间线与复现

运行命令（首轮基线）：

```bash
cd /workspace/v15/races
NODE_NO_WARNINGS=1 node dsh-go/tooling/bunny-reliability/v15-races/run.mjs \
  --root /workspace/v15/races \
  --official /workspace/v14/official-src \
  --out docs/research/v15-races/evidence/results.json
```

机器可读全量结果：`evidence/results.json`（`meta`、`summary`、`defects`、
`observations`、`bench`、`cases[64]`、`gaps[5]`）。查看单项实测：

```bash
jq '.cases[] | select(.id=="main:busy-BC-reverse-approve")' \
  docs/research/v15-races/evidence/results.json
```

## 1. 套件统计

| 套件 | 用例 | PASS | FAIL | BLOCKED | NOT_RUN |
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

数据来源 `meta.generatedAt = 2026-12-29T13:25:29.111Z`；
被测树 `/workspace/v15/races`，HEAD `f411d72ff246aa0153a8c7fa5c9ff3a6771451bf`（branch `qa/v15-races`）。

## 2. 全量 64 项用例

| 套件 | ID | 状态 | 标题 |
| --- | --- | --- | --- |
| environment | `env:baseline-commit` | PASS | V14 固定基线提交与 tree 可解析 |
| environment | `env:head` | PASS | 被测工作树 HEAD / branch 记录 |
| environment | `env:worktree-status` | PASS | 工作树改动仅限本组允许目录与只读依赖链接 |
| environment | `env:toolchain` | PASS | 宿主工具链探测 |
| staticWiring | `static:main-ledger-single-latch` | PASS | Flutter ApprovalLedger 同一 requestId 单飞锁与 /permission receipt 对账 |
| staticWiring | `static:main-owner-askid` | PASS | 主聊审批发送携带 acknowledge 与 askId 归属 |
| staticWiring | `static:task-owner-session` | PASS | 任务审批 owner 绑定 sessionId+requestId 与权限到期时间 |
| staticWiring | `static:preview-queue-expiry` | PASS | 主聊审批 FIFO 超时/取消落库以及 acknowledge 先回执 |
| staticWiring | `static:server-receipt-owner` | PASS | 服务端 /permission receipt 按 askId/sessionId 分主聊与任务归属 |
| staticWiring | `static:permission-store-contract` | PASS | 权限表一次性 claim、TTL、finish 与重启 needs_review 约束 |
| staticWiring | `static:task-resolve-owner` | PASS | 任务审批 resolvePermission 版本/归属校验与持久输入队列 |
| staticWiring | `static:task-queued-ttl-check` | PASS | 任务已批准排队超 TTL 时在执行前复核并记 queue_expired |
| staticWiring | `static:task-cancel-no-settle` | PASS | 任务取消路径取消任务请求与待发输入（未调用权限存储撤销/结算） |
| staticWiring | `static:task-cancel-window` | PASS | 静态核对 cancelTask 函数窗口内没有 permissions.revoke/finish 调用 |
| staticWiring | `static:permission-no-account-column` | PASS | 权限表无账号列；跨账号隔离依赖外层独立存储与 source.sessionId 校验 |
| official | `official:sha` | PASS | 官方参考源码固定 SHA 可访问 |
| official | `official:approval-semantics` | PASS | 官方审批服务实证：内存 pending、指纹去重、claim 单次、session abort、无 TTL/SQLite |
| permissionStore | `store:ttl-before-exact-after` | PASS | 权限 store TTL 边界：expiresAt-1 可认领并执行；== expiresAt 过期；之后拒绝 |
| permissionStore | `store:revoke-only-pending` | PASS | revoke 仅作用于 pending：撤销后不可再认领；已 claim 的 allow 不会被 revoke 静默回滚 |
| permissionStore | `store:concurrent-claims` | PASS | 同一 requestId 并发认领（200 轮×5 并发）只有一次 allow 成功 |
| permissionStore | `store:duplicate-create` | PASS | 重复 requestId：相同内容幂等返回；参数冲突拒绝；不同 ID 同 digest 并存互不影响 |
| permissionStore | `store:source-and-receipt-isolation` | PASS | 来源/归属隔离：跨 session source 拒绝；主聊 askId 错配与任务跨 session 回执均拒绝 |
| permissionStore | `store:sqlite-restart` | PASS | SQLite 重启：claimed allow 恢复为 needs_review 且不可重放；pending 保留且重启后可认领 |
| mainQueue | `main:busy-BC-reverse-approve` | PASS | 主聊忙碌时同时批准 B/C（逆序发送 C→B）：各执行一次，按批准入队顺序执行，不丢不重 |
| mainQueue | `main:busy-BC-mixed-deny` | PASS | 主聊忙碌时 B 拒绝、C 允许：拒绝立即持久且不执行，C 排队后仅执行一次 |
| mainQueue | `main:queue-expired` | PASS | 主聊忙碌导致审批排队超过原 TTL：全部以 queue_expired 结束、零执行、回执可核对 |
| mainQueue | `main:queue-expired-boundary` | PASS | 排队过期边界：早先批准者在忙碌结束前过期取消，较晚且未过期者继续执行一次 |
| mainQueue | `main:duplicate-concurrent` | PASS | 主聊审批并发重复点击（同 allow 并发）：只接受一次、只 claim 一次、只执行一次 |
| mainQueue | `main:duplicate-allow-deny` | PASS | 主聊并发重复点击 allow/deny 竞争：先到一次为准，持久结果与执行一致，不混写 |
| mainQueue | `main:deny-then-late-allow` | PASS | 先拒绝后迟到允许：拒绝已持久且零执行，迟到允许被拒且不覆盖结果 |
| mainQueue | `main:stop-cancels-queued` | PASS | 停止当前轮：排队审批全部 queue_cancelled、零执行，当前轮中断不误标执行 |
| mainQueue | `main:late-after-expiry` | PASS | 主聊过期后批准：拒绝 permission_expired，零执行，回执按当前时间判为 expired |
| mainQueue | `main:source-change-account` | PASS | 主聊来源会话变化（模拟切号后旧卡）：旧 ask 不可被新会话认领，原来源仍可用 |
| mainQueue | `main:same-action-isolation` | PASS | 同操作并发不同 requestId：批准一张只执行对应一张，另一张保持 pending，随后各自一次 |
| mainQueue | `main:disconnect-receipt` | PASS | 主聊断线后重发同一批准：不重复执行，/permission receipt 返回已接受的持久决定 |
| mainQueue | `main:execute-failure-no-replay` | PASS | 批准后工具失败（目标缺失）：记 failed、零实际变更，重复批准被拒且不自动重放 |
| mainQueue | `main:restart-claimed-queued` | PASS | 主聊已 claim 排队进程重启：SQLite 恢复 needs_review，旧队列不重放、零执行 |
| mainQueue | `main:revoke-pending` | PASS | 待决主聊审批被撤回：持久标记 expired，稍后批准被拒、零执行 |
| mainQueue | `main:mode-change-stale-automatic` | PASS | 权限模式变化后旧自动模式批准被拒：不落 claim，显式批准仍可一次执行 |
| taskRaces | `task:main-busy-BC-reverse` | PASS | 主聊忙碌时任务 B/C 同时申请，逆序批准 C→B：各自执行一次且不阻塞主聊 |
| taskRaces | `task:one-approval-isolation` | PASS | 同标题不同 ID：只批准 B 时仅 B 执行，C 保持 waitingApproval/pending 且文件未动 |
| taskRaces | `task:same-tool-same-params` | PASS | 并发相同工具同参数：requestId/digest 区分；批准 B 只变一次，C 未批不执行，之后批准 C 版本冲突不二次写入 |
| taskRaces | `task:duplicate-concurrent` | PASS | 任务审批并发重复点击：同一 requestId 只接受一次、只 claim 一次、只执行一次 |
| taskRaces | `task:duplicate-allow-deny` | PASS | 任务审批并发 allow/deny：仅一次生效且持久结果/执行次数与胜者一致 |
| taskRaces | `task:duplicate-sequential` | PASS | 任务审批顺序重复提交：第二次被拒，不产生第二个输入/第二次执行 |
| taskRaces | `task:expiry-before` | PASS | 任务审批在 TTL 前 1ms 批准：正常认领并执行一次，持久 executed |
| taskRaces | `task:expiry-exact-after` | PASS | 任务审批在 TTL 到期边界及之后批准：拒绝、任务 permission_expired、请求 expired、零执行 |
| taskRaces | `task:claimed-queued-expired` | PASS | 任务已 claim allow 但排队超过原 TTL：执行前复核 queue_expired，工具零执行，回执/持久一致 |
| taskRaces | `task:cancel-while-waiting` | FAIL | 任务等待审批时取消：持久权限请求应终态且回执不再 pending；取消后迟到批准零执行 |
| taskRaces | `task:cancel-after-allow-queued` | FAIL | 任务已批准 allow 但排队时取消：零执行且权限/回执应终态 queue_cancelled，而不是永久 claimed |
| taskRaces | `task:cancel-late-approval` | PASS | 任务取消后迟到批准（旧/新版本）：均被拒且零执行，任务保持 cancelled |
| taskRaces | `task:restart-claimed-queued` | PASS | 任务已 claim allow 排队时 SQLite 重启：恢复 needs_review，不重放，任务失败中断且零执行 |
| taskRaces | `task:restart-running-claimed` | PASS | 任务已开始执行已批准操作时进程中断：重启恢复 needs_review，不重放该操作 |
| taskRaces | `task:restart-pending-approval` | PASS | 任务待审批请求跨 SQLite 重启保留：重启后仍可批准并只执行一次 |
| taskRaces | `task:disconnect-receipt` | PASS | 任务审批回包丢失后重试：不重复入队/执行，/permission receipt 返回已接受决定 |
| taskRaces | `task:source-session-mismatch` | PASS | 任务审批归属错配（错误 sessionId / 版本）：拒绝且不落 claim，正确归属只执行一次 |
| taskRaces | `task:automatic-mode-mismatch` | PASS | 任务自动授权模式变化：旧 automaticMode 批准被拒且保持 pending，显式批准执行一次 |
| taskRaces | `task:deny` | PASS | 任务审批拒绝：持久 denied、零工具变更、任务结束且回执 decision=deny |
| benchmark | `bench:permission-contention` | PASS | 宿主机基准：权限争用 200 轮×5 并发与 20 个任务审批周期（模拟时钟，非真机） |
| blocked | `blocked:android-arm64-preview` | BLOCKED | Android ARM64 BUNNY_PREVIEW=true 真机进程/HTTP/Flutter 审批 UI 端到端竞态 |
| blocked | `blocked:flutter-widget-ledger` | BLOCKED | Flutter ApprovalLedger/BunnyApprovalQueue Widget 竞态与帧延迟 |
| notrun | `notrun:account-switch-runtime` | NOT_RUN | 真实切换账号时旧审批卡/旧任务请求/旧 SQLite 串线实测 |
| notrun | `notrun:official-runtime` | NOT_RUN | 官方 TypeScript 运行时编译执行对照 |
| notrun | `notrun:v15-retest` | NOT_RUN | V15 集成 SHA 收到后同夹具复测 |

## 3. 关键事件时间线（复现、期望、实测）

以下时间为可控模拟时钟的逻辑顺序（基准 `1800000000000`，TTL `60000`ms）；
requestId 为每次运行随机生成的合成 `perm_*`，不写入参数/正文/凭据。

### 3.1 主聊忙碌：B/C 同时申请、逆序审批 C→B

- 代码：`bunny-preview.mjs:246-260`（FIFO）、`:442-462`（acknowledge）、
  `:595-601`（checkClaim）；`bunny-actions.mjs:1356-1364`。
- 复现：`main:busy-BC-reverse-approve`（`run.mjs:495-524`）。
- 时间线：
  1. 主聊先启动普通轮次占用 `current`（busy=true）。
  2. 写入 B/C 两张 `move_deliverable` 审批卡（合成文件 `main-b.md`/`main-c.md`）。
  3. 先提交 C allow、再提交 B allow：两者均返回 accepted，权限行均持久 `claimed`，
     忙碌期间零文件变更。
  4. 完成普通轮次后队列按 FIFO 启动：C 先执行、B 后执行。
- 期望：`executionsB=1, executionsC=1, order=["C","B"]`。
- 实测：PASS；`order=["C","B"]`、B/C 行均 `executed`、回执均为
  `{accepted:true, decision:'allow', outcome:'executed'}`、各 1 次文件移动。

### 3.2 任务 B/C 同时申请、逆序审批与一张审批隔离

- 代码：`bunny-task-scheduler.mjs:1612-1686`（resolvePermission）、
  `bunny-actions.mjs:555-587`（独立 requestId）。
- 复现：`task:main-busy-BC-reverse`、`task:one-approval-isolation`、
  `task:same-tool-same-params`（`run.mjs:906-1019`）。
- 时间线（`task:main-busy-BC-reverse`）：
  1. 主聊处于忙碌轮次（保持 busy），任务 B/C 各自出 permission 卡并进入
     `waiting_approval`。
  2. 逆序先批准 C 再批准 B；任务调度器分别校验 sessionId/version/runtime 后 claim。
  3. 并发槽允许下按持久输入队列执行 C→B；主聊 busy 状态未被任务审批改变。
- 期望：B=1、C=1、顺序 `["C","B"]`、`mainStillBusy=true`。
- 实测：PASS；`order=["C","B"]`、`executionsB=1, executionsC=1`、
  `mainStillBusy=true`、B/C 任务均 `completed`，主聊 ask 行保持 pending。
- 同标题隔离（`task:one-approval-isolation`）：B/C 标题都为「同标题任务」但
  requestId 不同；只批准 B 后 `executionsB=1, executionsC=0`，C 保持
  `waiting_approval`、权限行 `pending`、C 文件夹未创建；再批准 C 后 B/C 各 1 次，
  分别落在「归档B」「归档C」。PASS。
- 并发相同工具同参数（`task:same-tool-same-params`）：B/C 的 action+params 相同，
  `distinctIds=true, sameDigest=true`；批准 B 后 `executionsB=1, executionsC=0`，
  C 行 `pending`、C 仍 `waiting_approval`、目录为「归档」；再批准 C 时由于 B 已改动
  目标版本，C 执行失败：`rowC={status:'completed',decision:'allow',outcome:'failed'}`，
  `executionsB=1, executionsC=0`，最终目录仍「归档」。PASS（不产生第二次写入）。

### 3.3 重复点击与 allow/deny 竞争

- 复现：主聊 `main:duplicate-concurrent`、`main:duplicate-allow-deny`；
  任务 `task:duplicate-concurrent`、`task:duplicate-allow-deny`、
  `task:duplicate-sequential`。
- 时间线（主聊并发同 allow）：
  1. 同一 requestId 同时提交两次 allow（`Promise.all`）。
  2. 一次成功进入 claim/执行；另一次被 `claim` 条件 UPDATE 拒绝
     （`permission_closed`），Flutter 层另有 `ApprovalLedger` 单飞锁
     （`bunny_permission_panel.dart:58-66`）。
  3. 完成后第三次提交被拒 `permission_closed`。
- 期望：accepted=1、executions=1。
- 实测：PASS；主聊 accepted=1、rejected=`["ask_busy"]`、executions=1、行
  `executed`、再次提交 `permission_closed`；任务 accepted=1、rejected 1
  （`bunny_task_request_mismatch`）、claims=1、executions=1、行 `executed`。
- 并发 allow/deny：主聊仅 1 次生效（本次 winner=allow），行
  `{status:'completed',decision:'allow',outcome:'executed'}`、变更 1 次；
  任务仅 1 次生效（winner=allow）、行 `executed`、执行 1 次；持久结果与执行一致。
- 顺序重复：任务第一次 accepted，第二次 `bunny_task_request_mismatch`，claims=1、
  executions=1。
- 先拒后迟到允许（`main:deny-then-late-allow`）：deny 持久 `denied`、零执行；
  迟到 allow 返回 `permission_closed`，不覆盖结果。PASS。

### 3.4 过期前后与已 claim 排队超过 TTL

- 复现：`store:ttl-before-exact-after`、`task:expiry-before`、
  `task:expiry-exact-after`、`task:claimed-queued-expired`、
  `main:queue-expired`、`main:queue-expired-boundary`、`main:late-after-expiry`。
- 存储边界：
  1. `now=expiresAt-1ms` claim allow 成功 `claimed`，finish 一次成功，重复 finish 失败。
  2. `now=expiresAt` claim 抛 `permission_expired`，行落
     `completed/outcome=expired/decision=null`；之后 claim 抛 `permission_closed`。
- 任务 TTL 前 1ms：`task:expiry-before` 批准成功、执行 1 次、行
  `completed/allow/executed`。PASS。
- 任务到期边界及之后：`task:expiry-exact-after` 批准被拒
  （`bunny_task_request_mismatch`，OBS-V15R-02）、任务
  `failed/error=permission_expired`、任务请求 `expired`、零执行；权限行仍
  `pending`（未落 expired 行，与主聊 OBS-V15R-03 同类）。PASS（拒绝/零执行）。
- 任务已 claim allow 但排队超 TTL（`task:claimed-queued-expired`）：
  1. 先 claim B allow（行 `claimed`）；任务 A 占并发槽，B `queued`。
  2. `clock.advance(TTL+1)` 后 A 完成触发 B 执行；执行前
     `checkClaim` 判过期，`onPermissionOutcome(...,'queue_expired',null)`。
  3. 结果：行 `completed/decision=allow/outcome=queue_expired`；任务 B
     `failed/error=bunny_task_failed`；任务请求 `answered/outcome=queue_expired`；
     零文件变更；`world.records` 记录 `queue_expired`。PASS。
- 主聊排队过期：`main:queue-expired` 两张卡均 `completed/allow/queue_expired`、
  零执行、回执 `outcome=queue_expired`；`main:queue-expired-boundary` 中早先批准者
  B 排队过期取消（执行 0），晚且未过期者 C 执行 1 次。PASS。

### 3.5 取消、撤回与取消后迟到批准（含 DEF-V15R-01）

- 主聊撤回（`main:revoke-pending`）：pending 行 revoke 后
  `completed/outcome=expired`，回执 `accepted=false,outcome=expired`，迟到批准
  `permission_closed`、零执行。PASS。
- 主聊停止（`main:stop-cancels-queued`）：/stop 后队列两张卡均
  `completed/allow/queue_cancelled`，回执 `outcome=queue_cancelled`，零执行。PASS。
- 任务取消后迟到批准（`task:cancel-late-approval`）：旧请求返回
  `bunny_task_request_mismatch`、当前/新请求返回 `bunny_task_request_closed`，
  任务保持 `cancelled`、零执行。PASS。
- **任务取消本身（DEF-V15R-01，2 红测）**：
  - `task:cancel-while-waiting`：取消后任务 `cancelled`、零执行，但权限行
    `pending/decision=null/outcome=null`；取消时回执
    `{accepted:false,decision:null,outcome:'pending'}`；TTL 后行仍 `pending`，回执仅
    投影 `{accepted:false,outcome:'expired'}`。FAIL（`permission_row_not_terminal`）。
  - `task:cancel-after-allow-queued`：先允许 allow 进入 queued，取消后任务
    `cancelled`、零执行，但行永久 `claimed/decision=allow/outcome=null`，回执
    `{accepted:true,decision:'allow',outcome:'claimed'}`。FAIL
    （`permission_row_still_claimed`）。
  - 完整时间线、根因与修复接线见 `02-REQUEST-LIFECYCLE.md` 与
    `04-DEFECTS-RISKS-WIRING.md`。

### 3.6 账号/来源变化与回执归属

- 复现：`main:source-change-account`、`store:source-and-receipt-isolation`、
  `task:source-session-mismatch`、`task:automatic-mode-mismatch`。
- 时间线（主聊来源变化）：主聊 A（source.sessionId=main-A）出卡；切到主聊 B
  （main-B）用旧 ask 卡批准 → `permission_source_mismatch`，零执行、行仍 `pending`、
  回执 `permission_missing`；切回原来源 A 后批准成功并执行 1 次。PASS。
- 存储隔离：任务 A 回执只对 `{kind:'task',sessionId:task-a,requestId}` 可见
  （`accepted:true,outcome:'claimed'`）；任务 B 查 A 回执或主聊错 askId 均
  `permission_missing`；跨 session source claim 返回 `permission_source_mismatch`。PASS。
- 任务归属错配：错误 sessionId 或错误 version 均 `bunny_task_request_mismatch`，行保持
  `pending`；正确归属批准执行 1 次。自动模式不匹配同样拒绝旧 `automaticMode`
  （`bunny_task_request_mismatch`），显式批准执行 1 次。PASS。
- 真实账号切换运行时未测（`notrun:account-switch-runtime`）；权限表无账号列
  （`static:permission-no-account-column` PASS）。

### 3.7 SQLite 重启与断线

- 复现：`store:sqlite-restart`、`main:restart-claimed-queued`、
  `task:restart-claimed-queued`、`task:restart-running-claimed`、
  `task:restart-pending-approval`、`main:disconnect-receipt`、
  `task:disconnect-receipt`。
- 重启时间线（任务已 claim allow 排队）：
  1. 文件型 SQLite（非 `:memory:`）写入权限行/任务状态；B 已 allow 但排队。
  2. 关闭 DB/调度器，重启后 `permissions.recoverInterrupted(now())` 返回 1。
  3. 权限行 `completed/needs_review`；任务 `recover()` 后 `failed/error=
     bunny_task_interrupted`（或终态），旧队列不重放，零执行。PASS。
- 重启时 B 正在执行已批准动作（`task:restart-running-claimed`）：持久化冻结在
  `running` 且权限行 `claimed/allow` 时重启；恢复 `needs_review`，重启后执行 0 次，
  任务 `failed/bunny_task_interrupted`。PASS。
- 待审批跨重启（`task:restart-pending-approval`）：`recover` 汇总 `waiting=1`，
  `recovered=0`，请求仍 `pending`；重启后批准执行 1 次，行 `executed`。PASS。
- 主聊已 claim 排队重启（`main:restart-claimed-queued`）：恢复 1 行
  `completed/allow/needs_review`，重发旧 ask 返回 `permission_closed`，旧队列不重放，
  执行 0。PASS。
- 断线回执：
  - 主聊第一次批准返回 `accepted:true,outcome:claimed`，模拟回包丢失后重试被拒
    `permission_closed`；查 `/permission receipt` 返回 `accepted:true,
    decision:'allow',outcome:'executed'`；执行 1 次。PASS。
  - 任务第一次 `answered`，重试被拒 `bunny_task_request_mismatch`；回执
    `accepted:true,outcome:'executed'`；claims=1、执行 1 次。PASS。

### 3.8 执行失败不重放、模式变化与存储直接竞态

- `main:execute-failure-no-replay`：批准移动的目标文件缺失，执行记录
  `completed/allow/outcome=failed`、`result={ok:false,error:'file_missing'}`；
  文件变更 0；重复批准 `permission_closed`，不自动重放。PASS。
- `main:mode-change-stale-automatic`：旧自动模式批准被拒 `permission_changed`，
  行保持 `pending`；显式批准执行 1 次。PASS。
- `store:concurrent-claims`：200 轮 × 5 并发，每轮 1 接受 4 拒绝；总计
  accepted=200、rejected=800、badRounds=0（宿主墙钟见 benchmark）。PASS。
- `store:duplicate-create`：同 requestId 同内容幂等返回；同 requestId 内容冲突抛
  `permission_duplicate_conflict`；不同 requestId 同 digest 两张并存（均为 pending）。PASS。
- `store:revoke-only-pending`：pending revoke 成功、随后 claim
  `permission_closed`；已 claim allow 行 revoke 返回 false 且仍 `claimed`，但
  finish 可正常写终态。PASS。
- `store:sqlite-restart`：文件 DB 关闭重开后 claimed→`needs_review`，再次恢复 0；
  重放被拒 `permission_closed`，finish 重放 false；pending 保留且可 claim 一次。PASS。

## 4. 静态接线核对（11 项 PASS）

运行器 `staticWiring` 按行级模式匹配真实源码并输出行号；关键结果：

- `static:main-ledger-single-latch`：`bunny_permission_panel.dart` 的
  `_inflight`/`_closed`/`_single latch`/receipt 锚点命中（33/33/60/42 行）。
- `static:main-owner-askid`：`bunny_home.dart` 的 `acknowledge:true` 与
  `{requestId,askId}` owner 命中。
- `static:task-owner-session`：`bunny_permission_panel.dart` 的 owner
  `{sessionId,requestId}`、`task/permission` 路由、deadline 取值命中。
- `static:preview-queue-expiry`：`bunny-preview.mjs` 队列入口/expired/cancel finish/
  acknowledge 先回执锚点命中（246/448/453/442 行）。
- `static:server-receipt-owner`：`bunny-preview.mjs` 按 `askId` 分主聊/任务并调
  `permissionReceipt` 命中（2309/2312/2310 行）。
- `static:permission-store-contract`：`bunny-permissions.mjs` 表、pending-only claim、
  claimed-allow finish、recover 锚点命中（53/81/87/92 行）。
- `static:task-resolve-owner`：调度器 session/version 校验、claim、inputInsert、
  queueKey 锚点命中（1620/1621/1651/1518/1643 行）。
- `static:task-queued-ttl-check`：`bunny-actions.mjs` checkClaim 与
  `queue_expired` 锚点命中（1359/1360 行）。
- `static:task-cancel-no-settle`：调度器 cancelRequests=1391、cancelInputs=1377 命中。
- `static:task-cancel-window`：`cancelTask` 函数窗口实测 1688-1768，
  `hasPermissionSettlement=false`。
- `static:permission-no-account-column`：权限表 DDL 行 53 起，无 account/owner_uid/
  generation 列。

## 5. 环境与官方用例

- environment 4 项：基线提交/tree 可解析；HEAD/branch 记录；改动仅本组允许目录与只读
  依赖软链；工具链探测（`flutter/dart/gradle/java/javac/kotlinc/adb` 均为 null）。
- official 2 项：官方 HEAD 匹配 `83d6ef82`；审批语义静态实证（内存 pending、指纹去重、
  claim 单次、abortSession、无 TTL/SQLite）全部符合。详见 `01-OFFICIAL-REFERENCE.md`。

## 6. BLOCKED / NOT_RUN 与基准

| 状态 | ID | 说明 |
| --- | --- | --- |
| BLOCKED | `blocked:android-arm64-preview` | 无 Android SDK/NDK/Gradle/设备；无法构建/运行真实 APK 与进程/HTTP/Flutter 端到端竞态 |
| BLOCKED | `blocked:flutter-widget-ledger` | 无 Flutter/Dart SDK；仅静态核对台账/归属与回执对账 |
| NOT_RUN | `notrun:account-switch-runtime` | 真实切号/旧 SQLite 串线未测；模块级覆盖见 3.6 |
| NOT_RUN | `notrun:official-runtime` | 官方 TypeScript 运行时未编译执行 |
| NOT_RUN | `notrun:v15-retest` | 未收到 V15 集成 SHA |

基准（`bench:permission-contention`，最近一次结果）：权限争用 200 轮 × 5 并发，
accepted=200、rejected=800，宿主墙钟 `69.59ms`；
20 个任务审批周期并发 4，宿主墙钟 `54.52ms`、执行
20 次；`androidDevice=BLOCKED`。
TTL 用模拟时钟推进，耗时为宿主 Node 墙钟，不含真机/Flutter/WebView/Android 调度开销。

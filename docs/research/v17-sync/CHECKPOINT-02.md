# V17 阶段 2 CHECKPOINT：审批同步、焦点、跨账号与进度节奏

基线：`origin/fix/v16-combined @ cc5a6d9b59a3cb5f691fda362499b67ffdd2d3af`
工作区：`D:\Bunny-V17\MCode01`，分支 `qa/v17-sync`
测试入口：`dsh-go/tooling/bunny-reliability/v17-sync/{approval_sync_test,approval_matrix_test,local_progress_test}.dart`
原始日志：`docs/research/v17-sync/raw/phase2-approval-sync.log`、`phase2-approval-matrix.log`、`phase2-local-progress.log`

## 口径

- 全部是真实 `BunnyHome` widget 测试 + 合成 `BunnyData`，时间由 Flutter 测试虚拟时钟或 `ControlledBunnyClient` 队列控制；不是真机验证，也不是墙钟性能数字。
- 权限/审批断言只统计实际发出的 `task/permission` 请求及其 body；`browserApprove/browserRevoke` 只统计 `BunnyBrowser.channel` 上对应方法（该 channel 同时承载 `mmxState` 等其他探测，不计入浏览器审批）。
- `v17-s2-04` 的过期截止使用真实墙钟 `DateTime.now()`，过期后的 timer 由虚拟 pump 触发，单独标注。

## 实测结果（全部通过）

| 用例 | 场景 | 关键计数（虚拟时间） |
|---|---|---|
| v17-s2-01 | 主聊工作 + 浏览器前台（mainOwner），任务 B 到达 2 审批 + 1 汇报 | 首见折叠恢复 4000ms（=4s 收件箱轮询等待），响应→可见 0ms/1 帧，汇报 0 帧；折叠态显示“任务待处理 · 2”，浏览器占用时气泡不显示；draft 焦点到达前后均保留，展开后转到按钮；先 deny 后自动重新折叠；deny/allow 各 1 次 `task/permission`（共 2），body 均带 `sessionId=task-b`、对应 `version`（3/4）、无 `automaticMode`；allow 仅 1 次 `browserApprove`，args=`{task: task-b, id, question}`、无 `automatic`；提交中指示可见；4s 后重放 0 新请求；draft 文本保留 |
| v17-s2-02 | 设置页覆盖 + 锁屏，workers 空闲（`active:false`） | 覆盖期间 inbox 调用 0、审批 0；返回后 4000ms 才发起 inbox，响应→可见 0ms/1 帧；到达→可见 14000ms；返回后 draft 焦点 false（打开设置时已 unfocus），primaryFocus 为 `_FocusScopeWithExternalFocusNode`；deny 1 次、closed=true |
| v17-s2-02b | 设置页覆盖 + `workersActive:true` | 覆盖期间仍每 4s 轮询：8s 内 inbox 调用 2 次；回到主聊后已到达的待审批卡 **0ms/0 帧** 立即可见；deny 1 次、closed=true |
| v17-s2-03 | 锁屏期间请求到达，解锁恢复 | 暂停期间 inbox 0；恢复后立即（0ms）发起 1 次 inbox；响应→可见 0ms/1 帧；到达→可见 6000ms；draft 焦点保持 true；deny 1 次 |
| v17-s2-04 | 审批过期（真实墙钟 deadline + 虚拟 timer） | deadline 2500ms，剩余真实等待 2394ms；过期前 allow 可见；过期后 restore/allow 均消失；审批调用 0 |
| v17-s2-05 | 收件箱响应丢失（错误）后重试 | 丢失前卡可见；丢失后保留待处理卡、无审批调用；4s 后重试恢复并移除卡；失败轮开始→恢复轮开始 8000ms（含失败轮自身等待 4s + 重试 4s） |
| v17-s2-06 | 完全访问 `bypassPermissions` + 主浏览器 mainOwner 占用 | bash 请求：`bunny/ubuntu automatic` 1 次 args=`{session: task-b, id, mode: bypassPermissions}`；`task/permission` 1 次 body 含 `decision=allow`、`version=5`、`automaticMode=bypassPermissions`；任务 B 浏览器请求因主浏览器占用不自动批准：`browserApprove=0`，手动 allow 仍可见，审批调用总数保持 1 |
| v17-s2-07 | 手动接管 `manual:true` 阻止自动浏览器批准，解除后只批一次 | 接管期间 allow 可见、`browserApprove=0`、审批 0；`manual:false` 后 `browserApprove` 1 次 args 含 `automatic:true`，`task/permission` 1 次 body `automaticMode=bypassPermissions`、`version=7`；后续不再重复 |
| v17-s2-08 | 自动浏览器批准在途时手动接管 | 浏览器方法序列（过滤后）=`[browserApprove, browserRevoke]`；`task/permission` 0；重试批准仍为 1 次，无执行 |
| v17-s2-09 | 切账号后旧账号迟到 inbox 响应 | 旧请求气泡/卡不显示；新账号请求气泡与 allow 可见；messages=[m-b]；inbox 调用累计 3；审批调用 0。旧响应在 owner/visibility 校验处被丢弃 |
| v17-s2-10 | 切账号后旧账号在途审批完成 | 恢复后新账号卡可见延迟 4000ms（resume 时首个 inbox 与 state 并发绑定账号，scope epoch 变化使首个 inbox 响应被丢弃，只能等下一个 4s 轮询）；旧账号完成仅关闭旧 id（oldClosed=true），新 id 仍 open（newClosed=false）且卡仍可见；审批调用总数 1（仅旧账号）；messages=[m-b] |
| v17-s2-11 | **首个可复现反例**：跨账号复用同一 requestId | 账号 A 关闭 `v17p2-reused-id` 后切到 `acct-b`（bypass），B 的 inbox 同时含同 id 的 bash 请求与对照 `v17p2-control-id`：自动派发仅 `['v17p2-control-id']`；`task/permission`（task-b）仅 1 次；同 id 卡、restore 按钮、气泡均不可见。即进程全局 `ApprovalLedger.shared.closed(requestId)` 把新账号的合规请求隐藏，并阻断 bypass 自动执行 |
| v17-s2-12 | 本机文件授权/锁屏期间释放 | 发送前 authorize 1 次（lf_V17Local_1234），wire file=`{name: report.pdf, mime: application/pdf, local: true, fileId, size: 2048}`；锁屏期间仍进行 2 次 progress 轮询（本地授权 turn 继续跟踪）；终态后 `endTurn` 1 次、`revokeTurn` 0、`release` 0；恢复/卸载不再重复 |
| v17-s2-13 | `_progressPace` 仅看 `read` 对实际活动的影响（虚拟时钟 25ms 步进） | 13 次 progress 采样，间隔序列 `[350,350,350,525,525,525,525,700,700,700,350,350]`ms；前 10 次 `read:true` 时退避到 700ms，第 11 轮 `read:false` 重置为 350ms；每轮 activity tool 都变化且 UI 文案 13/13 命中最新标签——退避期间活动仍更新，但轮询频率只看 `read`，不看 activity `changed` |

## 发现与最小修正建议

### 1. 首个可复现反例：审批去重账本跨账号全局共享

证据：`app/lib/bunny/bunny_home.dart`（`_bindOwner` 清空 `_handledTaskRequests`、重建 `_taskRequests`）与 `bunny_permission_panel.dart`/`bunny_foreground.dart` 中 `ApprovalLedger.shared` 的 `_closed/_inflight/_unknown` 只按 `requestId` 存、进程全局且切号不清；`bunny_foreground.dart` 顶层 `_attemptedGrants/_granting` 同样未按账号作用域。`v17-s2-11` 在真实组件 + 真实审批逻辑下稳定复现：同 id 在 B 账号被隐藏、bypass 不自动执行。

最小修正建议（本轮不修改产品，仅交付反例与方案）：
- 将 `ApprovalLedger` 的身份键改为 `(scopeEpoch, requestId)`，或在检测到 `historyScope`/`historyEpoch` 变化时 `reset()` 并递增 epoch；所有在途完成回调必须校验发起时的 epoch，旧在途 finally 不得清除新作用域的 busy。
- `_attemptedGrants/_granting` 同步改为按 `(scopeEpoch, requestId)` 键控或按 epoch 清空。
- 回归断言：账号 A 关闭 id X 后切 B（bypass），B 的 inbox 使用同 id X 时必须可见且自动批准/执行恰好一次；A 的迟到完成不得关闭 B 的卡或解除 B 的 busy。`v17-s2-11` 可直接改为期望通过。

### 2. 设置页覆盖期间的行为取决于 `workersActive`

`_trackInbox = !_backgrounded && (_inboxVisible || _autoMode || _workersActive)`。空闲时（`active:false`，`v17-s2-02`）设置页+锁屏期间 0 次 inbox，返回后需等 4s 轮询才首见审批；活跃时（`active:true`，`v17-s2-02b`）覆盖期间仍每 4s 轮询，代价是后台网络/DB，但返回时待审批卡 0ms 可见。锁屏期间无论哪种情况都停止轮询（`_backgrounded`），恢复立即刷新（`v17-s2-03`）。

### 3. 切账号恢复时首个 inbox 响应会被并发 state 绑定丢弃

`v17-s2-10` 实测新账号审批首见需等下一个 4s 轮询（resumeToNewAccountVisibleMs=4000）。原因：恢复时 `_recoverState()` 先发起 state，`_refreshTaskInbox()` 同栈发起 inbox；state 先完成并因 owner 变化递增 `_scopeEpoch`，inbox 返回时 `ownerEpoch != _scopeEpoch` 被丢弃，只留 4s 后重试。丢弃旧账号响应本身正确（`v17-s2-09`），但新账号自己的首个 inbox 也被误伤。可选修法：在响应里携带 response scope 或在 `_bindOwner` 变更时对同作用域响应放行/标记 trailing 立即重试；需补回归断言避免放行旧账号迟到响应。

### 4. 其他结论

- `BunnyApprovalQueue` 不抢 draft 焦点；浏览器前台时两条审批折叠为一个 restore 按钮，处理掉第一条后重新折叠（同位置防误触），4s 重放不重发。
- 完全访问下任务 bash 自动批准路径正常（一次、带 automaticMode）；任务浏览器请求在主浏览器被 mainOwner 占用时不会自动批准；手动接管优先级高于 bypass，在途批准会被 `browserRevoke` 撤销且不执行。
- 本机文件授权在锁屏期间由本地 turn 跟踪继续 progress，终态只 `endTurn` 一次，无 `revokeTurn/release` 重复。
- `_progressPace` 退避只依据 `read` 是否变化；activity 每轮变化不重置 350ms，但 UI 仍展示最新 activity。若希望持续活动保持更快刷新，现有观测维度不足。

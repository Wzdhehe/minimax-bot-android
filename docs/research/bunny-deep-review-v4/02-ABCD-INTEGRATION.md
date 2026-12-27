# 02 A/B/C/D 与协调者联合行为审查

审查对象是四组并行改动的**业务交汇点**，不是各自单测是否通过。方法：从 Flutter 入口沿 `BunnyClient → /bunny/* → bunny-preview → 权限存储/动作/调度器 → 历史对账` 逐条走查。

## 1. 联合调用链（主聊审批）

1. 权限请求产生：`bunny-actions.mjs:2354-2358, 2470-2476` 的 `permissionRequired`/`gate` 检查；浏览器先于 bypass 分支（`bunny-actions.mjs:416` vs `:422`）。
2. ask 卡片持久化进消息 meta；主聊 `send` 控制器在 `bunny-preview.mjs:259` 的 `createPreviewSendController` 中校验结构化决策（`readPermissionDecision` `:224-239`），调用 `permissions.claim`（`:359-369` 区段）落盘。
3. `acknowledge === true` 时立即用 `permissionReceipt` 回执（`bunny-preview.mjs:417-431`），任务经 `createApprovalQueue`（`:243-256`）排队，待 `current` 清空后 `resume()`。
4. 执行：`bunny-actions.mjs:1262-1375` 在下一回合执行一次，`onPermissionOutcome` → `permissions.finish`；拒绝/失败写 `run.webDenied` 或 `blockBrowser`。
5. UI 对账：`bunny_permission_panel.dart:16-79` 的 `ApprovalLedger`（`_inflight/_closed/_unknown`）与 `/permission op=receipt`（`bunny-preview.mjs:2131-2137`）。
6. 历史：`history()` 过滤已决策的权限行；`projectPermissionAsk`（`bunny-permissions.mjs:199-240`）把过期未决策投影为 skipped。

## 2. 交叉发现

### 2.1 B 组审批 × 协调者主聊控制器：FIFO 排队过期（DEF-V4-001，P2，CONFIRMED）

- `createApprovalQueue.advance()`（`bunny-preview.mjs:245-252`）在启动前检查 `job.expired()`，过期即 `job.cancel()`。
- 该 job 的 `cancel` 在 `bunny-preview.mjs:423-425` 把**已经 claim 成功**的授权写成 `outcome='failed'`，`resume()` 永不执行。
- 触发条件：主聊已有活动 turn（或前一个已批准 turn 仍在流式输出）时又提交第二个允许；剩余 TTL（`PERMISSION_TTL_MS`）耗尽。测试 `r02` 用例 “DEF-V4-001” 用真实控制器 + 真实队列复现：第二项 `decision='allow'`、`accepted=true`，但 `submissions` 只有 1、`outcome='failed'`。
- 这是语义冲突：B 组的 TTL 是“卡片待决策有效期”，控制器却把它继续用于“已决策但排队等待执行”；A/D 的停止与恢复不会给排队授权续期。

### 2.2 C 组浏览器路由 × D 组任务追加：普通引导撤销授权并关闭页面（DEF-V4-003，P2，STATIC_CONFIRMED）

- `/task/append` 在入队前调用 `onUserConstraint → routes.user(sessionId, text)`（`bunny-preview.mjs:2096`，由 `c698a4c` 引入）。
- `browserPolicy.user`（`bunny-browser.mjs:207-222`）对既非 deny、既非 explicit、也非交互式动作文本的普通消息，执行 `put.run(id,'data')`（`:220`）。只有裸的 `继续/继续操作/continue/retry/重试` 被豁免。
- 追加返回后 `bunny-preview.mjs:2103` 若 `!routes.allowed(sessionId)` 就 `releaseBrowser(sessionId)`，向 broker 发送 `browser:'release'`（`:1103-1110`），已打开页面被关闭。
- 测试 `r03` 用例 “ordinary task guidance downgrades an inherited interactive route” 复现：继承 interactive 的任务收到“重点看价格那一栏”或“好的，继续”后 `allowed=false`。这直接削弱“任务追加引导立即生效”的初衷，并让长页面任务中途丢页。

### 2.3 C 组浏览器拒绝解析 × 主聊路由：拒绝变启用（DEF-V4-002，P1，STATIC_CONFIRMED + 策略测试执行）

- `deny` 正则（`bunny-browser.mjs:210`）不含“不希望/不想/别打开网页/浏览器别用了”；`explicit` 正则（`:216`）却会匹配“使用浏览器”里的“用浏览器”子串。
- “我不希望使用浏览器” → 先不命中 deny，再命中 explicit → `route('main')='interactive'`（测试 r03 矩阵中断言为当前实际行为）。
- 其它拒绝表达（“不要打开网页”“浏览器别用了”）落到 `:220` 的 `data`，不写 `deny`；`allowed(id)=route('main')!=='deny' && route(id)==='interactive'`（`:205`）因此不会撤销已有 interactive 任务会话，也不会触发 `:1761-1763` 的租约清理。
- 对应旧真机反馈 #19 的一部分仍未解决：主聊被错误启用浏览器（单次动作仍需审批卡），任务会话保留授权。

### 2.4 协调者诊断 × B 组回执：结果覆盖风险（观察项，未定缺陷）

- `onPermissionOutcome` 在 `bunny-actions.mjs:1355` 调用 `permissions.finish(...)`；若记录已被 `markUncertain` 置为 `needs_review`，`finish` 返回 false 并抛 `permission_outcome_not_recorded`。本轮测试（r02/r09）验证了 `needs_review` 不可被覆盖是优点；但主聊 `markUncertain` 只在 turn `status!=='completed'` 时触发（`bunny-preview.mjs:387-393`），需在真机确认没有“工具已成功但 turn 被标失败导致重复审批”的路径。结论保持 UNKNOWN。

### 2.5 D 组任务错误细节 × Chief 恢复

- `recordTaskEnded` 的 `error` 仍为 `bunny_task_failed`，细节放事件 `round.failure`（`e3733ff`）。Dart 任务模型已解析 `queuedHeld`（`bunny_tasks.dart:230`）与错误展示；本轮只验证服务端状态机（r04），Dart 呈现为 BLOCKED。

## 3. 接线一致性检查（字段/枚举）

| 字段 | Node | Dart | 结论 |
|---|---|---|---|
| `queuedHeld` | `bunny-task-scheduler.mjs:1248` | `bunny_tasks.dart:230` | 一致；测试 r04 验证服务端 |
| `interruptVersion` | `:1247` | 任务控制使用 | 未发现失配 |
| `outcome: needs_review/failed/expired` | `bunny-permissions.mjs` | `ApprovalLedger` 仅 `accepted/outcome/expired/pending` 分支处理 | `failed` 落入“已接受”分支 → UI 关闭卡片，不提示未执行 → 加重 DEF-V4-001 |
| `permission mode` | `default/auto/bypassPermissions` | 同名 | 一致；浏览器 bypass 仍在服务端要求确认（`:416`），与 settings 文案“前台可自动浏览公开网页”（`bunny_settings.dart:36`）一致 |
| 诊断动作名 | Node 白名单 `bunny-runtime-diagnostics.mjs:4-35` | Flutter `_actions` 缺 `diagnostics`（DEF-V4-005） | 不一致 |

## 4. 联调阻塞项

- `test-bunny-preview-ask` 等 15 个宿主探测脚本通过；`test-bunny-chat`（需多进程 argv 与构建产物）、`test-bunny-assignment`（明确 BLOCKED：需 Linux SQLite FD addon 与官方源）、`test-bunny-store`（缺 esbuild）无法在本沙箱执行。
- Flutter 与 Kotlin 侧的联合行为只能依赖仓库内既有测试声明（HANDOFF），本轮未重新执行，不计入通过。

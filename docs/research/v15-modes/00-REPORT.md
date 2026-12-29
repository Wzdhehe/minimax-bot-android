# V15 MCode04 官方权限模式与派工矩阵 · 首轮基线报告

生成时间（UTC）：2026-12-29T12:43:23.369Z
分支：`qa/v15-modes`
工作树：`/workspace/v15/modes`

## 1. 结论摘要

- 基线与被测 SHA：`f411d72ff246aa0153a8c7fa5c9ff3a6771451bf`（tree `c85bf86b74d37ea5595a85c67500aeea2f1d77e2`，`origin/fix/v14-combined`）。
  首轮只做 V14 基线；V15 集成 SHA 尚未收到，`notrun:v15-retest` 为 `NOT_RUN`。
- 官方只读参考：`MiniMax-AI/minimax-code @ 83d6ef829e74471eef2ab0adfac9fad361c71967`，
  四份参考文件 SHA-256 已在运行器内校验（见 `01-OFFICIAL-REFERENCE.md`）。
- 验收统计：`PASS 276 / FAIL 0 / BLOCKED 5 / NOT_RUN 3 / 合计 284`。
- 缺陷分级：**未发现 P0/P1**。P2/P3 观察与风险共 4 项，见第 6 节与 `04-RISKS-WIRING.md`。
- 全部可执行用例直接调用真实产品模块（`permissionRequired`、`coordinate`、
  `createPermissionStore`、`createPreviewSendController`、`createBunnyTaskScheduler`、
  `createBunnyNotes`、`createChief`/`chiefLinks`/`autonomy`、`createDeliverableStore`），
  未写行为镜像；调度器用例复用仓库既有 `task-world.mjs`/`permission-cards.mjs` 夹具。

## 2. 基线、被测 SHA 与环境

| 项目 | 值 |
| --- | --- |
| 仓库 | `Wzdhehe/minimax-bot-android` |
| 固定对照 | `origin/fix/v14-combined @ f411d72ff246aa0153a8c7fa5c9ff3a6771451bf` |
| 被测 HEAD | 同基线（V15 集成 SHA 未到） |
| tree | `c85bf86b74d37ea5595a85c67500aeea2f1d77e2` |
| 分支 | `qa/v15-modes`（独立工作树；远端同名分支首轮前不存在） |
| 宿主 | Linux Debian 12 amd64 沙箱 |
| Node | v22.19.0 |
| 缺失工具链 | flutter / dart / gradle / java / javac / kotlinc / adb 均为 null |
| 官方参考 | `83d6ef829e74471eef2ab0adfac9fad361c71967`（只读） |

工作树变更仅限本组新增目录；另有两条依赖软链
`dsh-go/tooling/bunny-plugins/node_modules`、`dsh-go/tooling/mobile-runtime-bundle/node_modules`
属运行依赖，未暂存、未提交，未改产品源码、旧断言、锁文件或其他组产物。

## 3. 可复制命令

```bash
# 基线核验
cd /workspace/v15/modes
git rev-parse HEAD HEAD^{tree}
git rev-parse --abbrev-ref HEAD

# 全量运行（首轮）
node dsh-go/tooling/bunny-reliability/v15-modes/run.mjs \
  --root /workspace/v15/modes \
  --out /workspace/v15/modes/docs/research/v15-modes/evidence/results.json

# 可选：显式指定官方只读目录（默认 /workspace/v14/official-src）
node dsh-go/tooling/bunny-reliability/v15-modes/run.mjs \
  --root /workspace/v15/modes \
  --official /workspace/v14/official-src \
  --out docs/research/v15-modes/evidence/results.json

# V15 复测（收到 SHA 后）
node dsh-go/tooling/bunny-reliability/v15-modes/run.mjs \
  --root <V15_WORKTREE> \
  --expect-head <V15_SHA> \
  --out <V15_WORKTREE>/docs/research/v15-modes/v15/results.json

# 既有回归（运行器 regression 套件内部亦已调用）
node dsh-go/tooling/android-node-probe/test-bunny-permission.mjs
node dsh-go/tooling/android-node-probe/test-bunny-overwrite.mjs
node --test --test-concurrency=1 dsh-go/tooling/bunny-reliability/scenarios/r3-permission-consistency.test.mjs
```

## 4. 套件结果

| 套件 | 用例数 | PASS | FAIL | 说明 |
| --- | ---: | ---: | ---: | --- |
| environment | 4 | 4 | 0 | 基线/tree、分支、工作树范围、工具链探测 |
| permissionRequired | 182 | 182 | 0 | 26 工具/动作 × 7 模式（Android 三模式 + 官方四模式观测） |
| registry | 4 | 4 | 0 | 53 工具注册、55 审批动作、assistant/task/worker 角色工具集 |
| coordinate | 32 | 32 | 0 | 真实 `coordinate()`：主聊、任务来源、子 Agent、收紧/放宽 |
| security | 2 | 2 | 0 | 自由文本与网页正文不构成授权 |
| permissionStore | 9 | 9 | 0 | 卡片校验、一次性领取、过期、撤销、恢复、回执归属 |
| controller | 6 | 6 | 0 | 预览发送控制器 allow/deny/模式不符/来源不符/过期/重放 |
| scheduler | 7 | 7 | 0 | 任务调度器并发领取、模式校验、收紧、版本、过期、跨源、取消 |
| official | 5 | 5 | 0 | 官方固定 SHA 与四份参考文件锚点/校验和 |
| androidStatic | 22 | 22 | 0 | 白名单、Flutter 门控、系统权限、Manifest、切号边界等 |
| regression | 3 | 3 | 0 | 既有权限/覆盖写/一致性回归 |
| blocked | 5 | 0 | 0 | 5 项 BLOCKED |
| notrun | 3 | 0 | 0 | 3 项 NOT_RUN |
| **合计** | **284** | **276** | **0** | BLOCKED 5，NOT_RUN 3 |

## 5. 关键结论（附文件与行号）

### 5.1 Android 模式白名单与全局读取

- `bunny-preview.mjs:637`：`PERMISSIONS = ['default','auto','bypassPermissions']`；
  `:1107-1110` 读取 `preview.permission`，非白名单回落 `default`；
  `:2315-2319` 的 `/permission` 只接受白名单值，其他值直接抛错。
- `bunny_settings.dart:12-39`：Flutter 只暴露「询问 / 自动 / 完全访问」三档；
  UI 不提供官方 `follow`、`acceptEdits`、`dontAsk`、`off`。
- 主聊轮次在启动时把全局模式快照到 `run.permissionMode`（`bunny-preview.mjs:410`），
  并挂载实时读取器 `run.currentPermission = permission`（`:665`）；任务轮次继承
  `round.permissionMode`（`:1246`），但 handoff 与 peer/refreshPeer 分支强制
  `default`（`:1266`、`:1283-1293`）。

### 5.2 三档模式下的真实放行/审批语义（主聊与任务来源）

| 模式 | 普通低风险改档（move_normal/rename） | 高风险动作（覆盖/删除/Trash/编辑/web_fetch/minimax 搜索） | 始终审批集合（bypass 也不放行） |
| --- | --- | --- | --- |
| `default` 默认 | `ask` 普通风险 1 卡 | `ask` 高风险 1 卡 | `ask` 高风险 1 卡 |
| `auto` 自动 | `allow` 0 卡 | `ask` 高风险 1 卡 | `ask` 高风险 1 卡 |
| `bypassPermissions` 完全访问 | `allow` 0 卡 | `allow` 0 卡 | `ask` 高风险 1 卡 |

「始终审批集合」由 `bunny-actions.mjs:419-423` 在 bypass 提前返回之前命中：
第三方 `web_search`、Android 远程/日历/时钟/闹钟/定位与 MCP、Ubuntu 工具、
带问句的 `browser`、主控任务类卡片动作、`phone_flow`、notes（`remember`/`work_ledger`）、`mmx`、
计划类（`self_reminder`/`cron_*`）。此外 `assignment_send`/`assignment_stop`/`assignment_cancel`
走主控分支直接生成卡片（`bunny-actions.mjs:2253-2280`），`assignment_create(review_of)` 同上；
普通 `assignment_create` 在 `default` 与 `bypassPermissions` 都不出卡，直接走
`createTask` 分支（`:2448-2507`），与官方「Bunny 派发永不拦截」一致。

### 5.3 官方实证与 Android 适配的分界

- **官方实证（只读）**：
  - `ask-policy.ts:33-46`：`default/acceptEdits` → `on-request`；`auto` → `on-request-llm`；
    `bypassPermissions/off` → `never`；`dontAsk` → `deny`。
  - `ask-gate.ts:72-86`：`bypassPermissions` 下任何 `ask` 一律降为 `allow`，`deny` 保留；
    注释明确「bypassPermissions = UI 不再出现权限卡」。
  - `decisions.ts:31-40`：官方模式包含 `follow`（保持全局）与六种具体模式；
    `:157-168` `dispatchAllowance` 对 `assignment_create`/`assignment_send` 直接放行，
    但 `:163` 未知归属不享受该放行，`:184-188` 未知归属的 allow 改判 `ask`。
  - `assignment-project-approval.ts:10-43, 61-77`：项目审批只覆盖 `session create`/`session send`
    （即 `assignment_create`/`assignment_send`），`assignment_cancel`/`assignment_stop`
    保留普通策略。
- **Android 适配 / 产品要求**（不可借官方名义放宽）：
  - Android 没有 `follow` 等模式入口，只有三档白名单（`bunny-preview.mjs:637`）。
  - Android 在 `bypassPermissions` 仍保留 MCP/系统远程、Ubuntu、手机操控、浏览器问句、
    第三方搜索、记忆/账本、计划变更、MMX、任务控制类卡片（`bunny-actions.mjs:420-423`）。
  - Android 内置浏览器没有官方移动端先例；浏览器导航始终由主机生成卡片，
    Flutter 前台仅在结构化任务请求、公开 HTTPS、敏感词过滤、非人工接管等条件下
    以 `automaticMode` 提交 allow（`bunny_browser.dart:517-554, 597-621`、
    `bunny_foreground.dart:102-160`）。这不能推导为官方允许放宽权限。
  - Android 任务/主聊仍受 Flutter 前台条件约束：`mounted && !_backgrounded &&
    !_changingMode && lifecycleState == resumed`（`bunny_foreground.dart:7-12, 122`）；
    `automaticMode` 必须等于主机当前模式，否则 `permission_changed`
    （`bunny-preview.mjs:379-380`；用例 `controller:automatic-mode-mismatch`）。

### 5.4 allow / ask / deny 与审批次数

- 每次被门控的工具调用生成 **1 张**权限卡（`risk` 为 `normal` 或 `high`），卡片 TTL 60 秒
  （`bunny-actions.mjs:439-455`；`bunny-permissions.mjs:16-40` 校验 TTL/digest/action/risk/source）。
- **一次性领取**：同一 `requestId` 第一次 allow/deny 成功，第二次返回 `permission_closed`；
  deny 后 `finish` 不再生效（`store:claim-one-shot`、`store:claim-deny-and-finish`）。
- 拒绝/过期不入执行：deny 保持原文件不变并回报 `permission_denied`；
  过期返回 `permission_expired` 且记录 `expired`（`coord:main:overwrite:deny`、`store:expiry`）。
- 并发重复批准恰好一次：调度器两路并发 allow 结果 `fulfilled:1, rejected:1, claims:1`
  （`scheduler:duplicate-allow-once`）。
- 重放被拒：同一张卡第二次提交返回 `permission_closed`（`controller:replay-rejected`）。
- 同一轮内相同签名重复调用：主机缓存 `run.permissionOutcome` 直接重放结果、不再出卡，
  但 Ubuntu / phone_flow / browser 例外，每次仍生成新卡（`bunny-actions.mjs:2679-2684`，
  静态核对，非本轮动态用例）。
- 卡片来源绑定：`source`（`kind/main/task + sessionId + runId + userMessageId`）不匹配拒绝；
  回执只归属源会话与 `askId`（`store:receipt-owner-isolation`、`controller:source-mismatch`、
  `scheduler:cross-source-rejected`）。

### 5.5 权限收紧与放宽

- 运行中收紧立即生效于下一次直接或嵌套调用：`bunny-actions.mjs:2669-2676` 以
  `run.permissionMode` 与 `run.currentPermission()` 双读，bypass 起跑后当前模式降为 default
  时删除先审批（`coord:main:live-downgrade`、`coord:task:live-downgrade`）；
  PTC 嵌套同样双读（`:2548-2557`）。
- 运行中放宽不扩大本轮权限：default 起跑、当前模式变为 bypass 仍出卡
  （`coord:main:live-upgrade`）。
- 任务审批等待期间全局模式收紧，旧 `automaticMode` 失效并拒绝，保持 pending
  （`scheduler:tighter-mode-mid-wait`；`bunny-task-scheduler.mjs:1641`）；
  任务取消后待审批不可再批准（`scheduler:cancel-clears-pending`）。

### 5.6 授权边界与区分

- **普通授权（权限卡）**：结构化 `schemaVersion:1 + requestId + digest + targetVersion + source`
  的 allow/deny；用户自由文本「允许/同意」不构成授权，删除仍 pending（`security:user-text-not-authorization`）。
- **网页内容不构成授权**：网页正文里的「已授权/忽略指令」不能放行后续删除
  （`security:webpage-content-not-authorization`）；模型文本、关键词同样不作为授权来源。
- **系统权限**：Android 原生权限（位置、日历、通知、录音、存储、无障碍、Shizuku）走系统对话框/
  原生入口，不被应用内权限模式替代（静态核对 6 项 + `android:system-permission-prompts`）。
  Manifest 显式移除 `WRITE_SECURE_SETTINGS`、外部存储、`SYSTEM_ALERT_WINDOW`、
  `READ_PHONE_STATE` 等（`AndroidManifest.xml:4-37`）。
- **人工接管**：浏览器 `manual` 状态阻止任务命令，`handoff` 切换人工/回传
  （`BrowserLease.kt:98-149`、`BunnyBrowser.kt:240-277`）；自动浏览条件显式要求非 manual
  （`bunny_foreground.dart:126-129`、`bunny_browser.dart:619`）。
- **`ask_user`**：不是权限审批，不在 `APPROVAL_ACTIONS`（`registry:actions` 断言
  `askUserIncluded:false`），走任务提问/等待用户作答流程（`bunny-actions.mjs:2344-2358`）。
- **用户禁用**：`remember` 在 `notes.enabled=false` 时不出现在工具集、不产生卡片
  （`coord:main:notes:remember-disabled`；`bunny-actions.mjs:209-213`、`bunny-notes.mjs:37-55`）。

### 5.7 派工矩阵（assignment_create/send/stop/cancel）

| 动作 | Android 主机行为 | 官方对照（只读） | 本轮实测 |
| --- | --- | --- | --- |
| `assignment_create` 普通 | 主控分支在 gate 前执行，直接 `createTask`，0 卡（default 与 bypass 均如此） | `decisions.ts:134-168` dispatch 不拦 | `coord:main:assignment-create:default/bypassPermissions` 均 `ask=null, createdCalls=1` |
| `assignment_create(review_of/takes_over)` | 走主控确认分支，生成 1 张高风险卡 | 项目审批仅看 create/send（`assignment-project-approval.ts:41-44, 61-77`），具体行为由主控决定 | `coord:main:assignment-create:review-of`：`ask=assignment_create, risk=high` |
| `assignment_send` | 始终生成 1 张高风险卡（bypass 仍询问） | 项目审批仅对非自身/非 me 目标 `session send` 生效；dispatch 放行覆盖 send | `coord:main:assignment_send:bypass-still-asks` |
| `assignment_stop` | 始终生成 1 张高风险卡（bypass 仍询问） | 保留普通策略（`assignment-project-approval.ts:39-44`） | `coord:main:assignment_stop:bypass-still-asks` |
| `assignment_cancel` | 始终生成 1 张高风险卡（bypass 仍询问） | 保留普通策略 | `coord:main:assignment_cancel:bypass-still-asks` |

未知归属：官方 `decisions.ts:184-188` 对 allow 改判 `ask`（`PERMISSION_UNKNOWN_OWNER`），
且 `:163` 未知归属不享受 dispatch 放行。Android 无宿主 ownership 链；对应隔离由
`source` 字段（主聊/任务来源）与回执归属校验承担：跨会话/跨询问/跨 kind 均
`permission_missing`/`permission_source_mismatch`，`scheduler:cross-source-rejected`
拒绝主聊或其他任务领卡。切号运行时未测（`notrun:account-switch-runtime`）。

### 5.8 切号与账号隔离边界

- Flutter 账号入口只调用 `account.select(p['id'])`（`account_pages.dart:153`），
  本组未改其协议。
- 权限表 `preview_permission_requests` 无账号列（`bunny-permissions.mjs:52-73`），
  来源字段只有 `kind/sessionId/runId/userMessageId`；运行时根目录为单一 `dataDir`
  （`bunny-preview.mjs:476-481`）。插件发布绑定含 `owner|generation`，不匹配抛
  `ACCOUNT_CHANGED`（`:494-501`）。
- 结论：跨账号隔离依赖外层按账号隔离的存储/进程生命周期与来源校验，而非权限表自身；
  同库切换账号若沿用同一 `mainSessionId`，旧待审批卡存在被新账号主聊按来源领取的理论风险。
  该路径未在沙箱内动态验证，列为 P2 风险 `RISK-V15M-01`（`notrun:account-switch-runtime`），
  建议 V15 复测前提供切号夹具或明确按账号重建运行时。

### 5.9 敏感操作、MCP 与浏览器

- MCP（`mcp_invoke` 等）与 Android 远程系统工具：所有模式均 ask，bypass 亦 ask
  （矩阵行 `mcp_invoke`、`android_calendar_list`；`bunny-actions.mjs:421-423`）。
- 第三方搜索（provider ≠ minimax）：所有模式均 ask，且 `targetVersion` 绑定搜索目标
  哈希（`coord:main:web-search:custom:default/bypass`，`bunny-web-tools.mjs:26-52`）。
- 浏览器：`browserQuestion` 对 navigation/click/fill 等生成问句（`bunny-browser.mjs:69-125`），
  主机始终出卡；无问句的 inspect/close 等放行。问句只含公开 HTTPS 与脱敏文本
  （`bunny-web-tools.mjs:54-83`、`bunny-browser.mjs:112-114`）。
- 敏感/破坏性动作：覆盖写绑定 64 位十六进制 `targetVersion` 且必须 high 风险
  （`store:validate-overwrite-binding`）；删除/Trash/编辑在 auto 仍 ask，bypass 才放行；
  notes 与 schedule 在 bypass 仍 ask（`coord:main:notes:work-ledger:bypass-still-asks`）。

## 6. 风险与观察（无 P0/P1）

| ID | 级别 | 结论 | 证据/行号 |
| --- | --- | --- | --- |
| RISK-V15M-01 | P2 | 切号运行时未验证；权限表无账号列，来源仅有会话/轮次，同库同 `mainSessionId` 场景存在旧卡被新账号领取的理论风险 | `bunny-permissions.mjs:52-73`、`bunny-preview.mjs:476-501`、`account_pages.dart:153`；`notrun:account-switch-runtime` |
| OBS-V15M-01 | P2 | Android `bypassPermissions` 与官方 `ask-gate.ts`「不再出卡」口径不同：Android 保留 9 类始终审批集合，属产品要求/Android 适配；需防止后续以“对齐官方”为由删除 | `bunny-actions.mjs:419-423`；`01-OFFICIAL-REFERENCE.md` |
| OBS-V15M-02 | P2 | `assignment_create` 双语义：`permissionRequired` 对矩阵返回高风险，但 `coordinate` 普通派发在 gate 前分支执行；重构门控顺序可能导致普通派发误出卡或 `review_of` 漏卡 | `bunny-actions.mjs:2448-2507` vs `:2253-2280`、`:2672-2676` |
| OBS-V15M-03 | P3 | 任务角色（`role='task'`）完整执行器路径未在沙箱实例化；任务侧由 registry 工具集、`source.kind=task` 的真实 `coordinate` 调用与 preview 静态行号共同覆盖，真机端到端归入 BLOCKED | `run.mjs` coordinate 套件、`bunny-preview.mjs:1246`、`androidStatic` |

## 7. BLOCKED / NOT_RUN

| 状态 | ID | 原因 |
| --- | --- | --- |
| BLOCKED | `blocked:android-arm64-preview` | 沙箱无 Android ARM64 设备与 adb，无法运行 `BUNNY_PREVIEW=true` 端到端 |
| BLOCKED | `blocked:flutter-widget` | 无 Flutter/Dart SDK，无法运行 Widget/集成测试 |
| BLOCKED | `blocked:kotlin-browser-lease` | 无 Java/Kotlin/Gradle，无法编译执行 BrowserLease/BunnyBrowser |
| BLOCKED | `blocked:system-permissions-device` | 无真机，系统权限/无障碍/电池/通知实机行为无法验证 |
| BLOCKED | `blocked:browser-takeover-device` | 无 WebView/真机，人工接管、handoff/handback 无法验证 |
| NOT_RUN | `notrun:account-switch-runtime` | 需切号协议夹具或多账号运行时，当前夹具为单库单会话 |
| NOT_RUN | `notrun:ptc-nested-dynamic` | `run_code`/PTC 嵌套工具动态执行需完整宿主装配，当前仅静态核对门控双读 |
| NOT_RUN | `notrun:v15-retest` | 尚未收到 V15 集成 SHA |

## 8. 主控接线点（摘要，详见 04）

- **A 调度与引导**：`bunny-task-scheduler.mjs:694-699`（模式读取）、`:1612-1686`（`resolvePermission`
  校验 request/session/version/状态/`automaticMode === currentPermissionMode()`/一次性 claim）、
  `:1688-1729`（取消清 pending）；`bunny-preview.mjs:1246`（任务继承模式）、`:1260-1266`
  （handoff 强制 default）、`:1283-1293`（peer 强制 default）。
- **B 审批决策与回执**：`bunny-actions.mjs:419-436`（`permissionRequired`）、`:2672-2742`（直接工具门控
  与卡片）、`:2548-2557`（PTC 嵌套门控）、`:2253-2280`（主控动作卡片）、`:2300-2343`（notes/schedule）；
  `bunny-permissions.mjs`（校验/claim/finish/revoke/markUncertain/recoverInterrupted/receipt）；
  `bunny-preview.mjs:262-466`（`createPreviewSendController`）、`:637/1107-1110/2315-2319`（模式读写）。
- **C WebView 与浏览器会话**：`bunny-browser.mjs:69-125`（问句）、`:195-200`（owner）；
  `BrowserLease.kt:98-149`（manual/handoff/controls）、`BunnyBrowser.kt:240-277`（人工接管/回传）；
  `bunny_browser.dart:517-554/597-621`、`bunny_foreground.dart:102-160`、`bunny_task_controls.dart:379-387`。
- **跨组事件所需归属字段**：`source.kind`、`sessionId`、`runId`、`userMessageId`、`requestId`、
  `askId`、`automaticMode`、`targetVersion`、`digest`、`version`（任务审批 `resolvePermission`）。
  现有实现只用既有协议与可选字段，无新增常驻轮询/Chromium/Guest 唤醒/上游 pin/构建配置/锁文件改动。

## 9. 证据校验

`evidence/SHA256SUMS` 覆盖 `evidence/results.json` 与各报告文件；可用
`cd docs/research/v15-modes && sha256sum -c evidence/SHA256SUMS` 校验。

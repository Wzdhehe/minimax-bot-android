# 用例结果、事件时间线与复现

运行命令（首轮基线）：

```bash
cd /workspace/v15/modes && node dsh-go/tooling/bunny-reliability/v15-modes/run.mjs \
  --root /workspace/v15/modes \
  --official /workspace/v14/official-src \
  --out docs/research/v15-modes/evidence/results.json
```

机器可读全量结果：`evidence/results.json`（`meta`、`summary`、`cases[284]`、`matrix[26]`、`gaps[8]`）。
快速查看单项实测：

```bash
jq '.cases[] | select(.id=="coord:main:overwrite:allow-once")' \
  docs/research/v15-modes/evidence/results.json
```

## 1. 套件统计

| 套件 | 用例 | PASS | FAIL | BLOCKED | NOT_RUN |
| --- | ---: | ---: | ---: | ---: | ---: |
| environment | 4 | 4 | 0 | 0 | 0 |
| permissionRequired | 182 | 182 | 0 | 0 | 0 |
| registry | 4 | 4 | 0 | 0 | 0 |
| coordinate | 32 | 32 | 0 | 0 | 0 |
| security | 2 | 2 | 0 | 0 | 0 |
| permissionStore | 9 | 9 | 0 | 0 | 0 |
| controller | 6 | 6 | 0 | 0 | 0 |
| scheduler | 7 | 7 | 0 | 0 | 0 |
| official | 5 | 5 | 0 | 0 | 0 |
| androidStatic | 22 | 22 | 0 | 0 | 0 |
| regression | 3 | 3 | 0 | 0 | 0 |
| blocked | 5 | 0 | 0 | 5 | 0 |
| notrun | 3 | 0 | 0 | 0 | 3 |
| **合计** | **284** | **276** | **0** | **5** | **3** |

`permissionRequired` 的 182 项为 26 行矩阵 × 7 模式，全部 PASS；原始输出见 `matrix` 数组，
逐行表格见 `02-MODE-MATRIX.md`。其构造为：

```js
// dsh-go/tooling/bunny-reliability/v15-modes/run.mjs
for (const mode of ['default','auto','bypassPermissions','follow','acceptEdits','dontAsk','off'])
  for (const row of matrixRows)
    expected = A.permissionRequired(mode, row.name, row.params, row.context) // JSON 等值断言
```

## 2. 关键事件时间线（复现、期望、实测）

以下时间线为本地脚本化模型/合成数据下的真实模块调用顺序；时间戳为逻辑顺序，
实际运行时间见 `meta.generatedAt = 2026-12-29T12:43:23.369Z`。

### 2.1 主聊覆盖写：allow-once 与 deny

- 相关代码：`bunny-actions.mjs:424-435, 555-587, 2672-2742, 1356-1493`；
  `bunny-permissions.mjs:16-40, 145-170`。
- 期望：默认模式覆盖已有文件先出高风险卡且不写入；结构化 allow 仅执行一次；
  deny 不写入并上报 `denied`。
- 实测（`coord:main:overwrite:default`）：
  1. 用户合成请求 → 助手调用 `deliver_file(existing.txt, replacement)`。
  2. `permissionRequired('default','deliver_file',{overwrite:true})` → `{highRisk:true}`。
  3. `permissionCard` 生成：`action=deliver_file`、`risk=high`、
     `targetVersion=5ed5d7ec9da2908a82c3aa599703002de6f5533c98f0735a6d2766532de828be`；
     文件保持 `"old synthetic"`。
  4. `coord:main:overwrite:allow-once`：第二次运行携带结构化 permission（allow=true）→
     claim `claimed` → 执行结果 `outcome=executed`，内容 `replacement`，版本变化。
  5. `coord:main:overwrite:deny`：结构化 deny → `permissionOutcome=denied`，内容未变。

### 2.2 模式差异：移动/删除/联网

- `move_normal`：default 出普通卡且文件留在 `work`；auto 与 bypass 直接移动到
  `work/archive`（`coord:main:move-normal:*`）。
- `move_trash`：default 与 auto 出高风险卡且未移动；bypass 直接移入 `Trash`。
- `delete_deliverable`：auto 出高风险卡且文件仍在；bypass 无卡并删除。
- `web_fetch`：default/auto 出高风险卡且 `webCalls=0`；bypass 无卡且 `webCalls=1`。
- 第三方搜索（crossref）：default 与 bypass 都出高风险卡且 `targetVersion` 为 64 位十六进制。

### 2.3 运行中权限收紧/放宽

- `coord:main:live-downgrade`：`run.permissionMode=bypassPermissions`，
  `currentPermission=default` → `delete_deliverable` 出高风险卡、文件仍在。
- `coord:main:live-upgrade`：默认起跑，`currentPermission=bypassPermissions` →
  删除仍出卡（本轮权限不扩大）。
- `coord:task:live-downgrade`：任务来源同样出卡。
- 触发逻辑：`bunny-actions.mjs:2672-2676` 先 `gateFor(run.permissionMode)`，为空且动作在
  `APPROVAL_ACTIONS` 时再读 `run.currentPermission()`。

### 2.4 派工矩阵

- 普通 `assignment_create`（default / bypassPermissions）：`ask=null`、
  `createdCalls=1`、`created[0]={prompt:"合成任务", runId:"run-xxxxxx"}`。
- `assignment_create(review_of)`（bypass）：`ask={action:"assignment_create", risk:"high"}`，
  `targetVersionLen=64`。
- `assignment_send` / `assignment_stop` / `assignment_cancel`（bypass）：
  分别生成对应动作的高风险卡，`targetVersionLen=18`（合成会话版本）。
- 代码：`bunny-actions.mjs:2253-2280, 2448-2507`；`bunny-chief.mjs:157-170, 192-214`。

### 2.5 权限卡存储与控制器

- `store:claim-one-shot`：首次 claim `claimed`，二次 `permission_closed`；
  回执 `{accepted:true, decision:"allow", outcome:"claimed"}`。
- `store:claim-mismatches`：message/schema/digest/version/source 分别返回
  `permission_message_mismatch`、`permission_schema_mismatch`、`permission_digest_mismatch`、
  `permission_version_mismatch`、`permission_source_mismatch`；跨 kind 也返回
  `permission_source_mismatch`。
- `store:expiry`：TTL 边界 claim 返回 `permission_expired`，记录 `completed/expired`。
- `store:revoke-and-recover`：撤销后 claim `permission_closed`；崩溃恢复 1 条，
  `completed/needs_review`。
- `controller:allow-claim`：结构化 allow → 记录 `claimed`，提交 1 次，
  `run.permission.allow=true`，询问状态 `answered`。
- `controller:automatic-mode-mismatch`：`automaticMode='default'` 而当前模式 `auto` →
  `permission_changed`，保持 `pending`，`submissions=0`。
- `controller:source-mismatch`：卡来源 `s1`、当前来源 `s2` →
  `permission_source_mismatch`，保持 `pending`。
- `controller:expired`：TTL 到期 → `permission_expired`，保持 `pending`。
- `controller:replay-rejected`：二次提交 → `permission_closed`。
- 代码：`bunny-preview.mjs:262-466`（尤其 `:374-391` 来源/模式复核）。

### 2.6 任务调度器（A 组接线相关）

- `scheduler:duplicate-allow-once`：两路并发 allow → `fulfilled:1, rejected:1, claims:1`。
- `scheduler:automatic-mode-check`：`automaticMode` 不匹配 → `bunny_task_request_mismatch`，仍 `pending`。
- `scheduler:tighter-mode-mid-wait`：等待期间全局模式收紧 → 拒绝，
  `decision:null`。
- `scheduler:session-version-mismatch`：sessionId/version 不符 → 均 `bunny_task_request_mismatch`，保持 `pending`。
- `scheduler:expired-fails-closed`：超时 → `bunny_task_request_expired`，任务 `failed`/
  `permission_expired`，权限记录 `expired`，`submits=1`。
- `scheduler:cross-source-rejected`：主聊/其他任务领取 → `permission_source_mismatch`，保持 `pending`。
- `scheduler:cancel-clears-pending`：取消后 `bunny_task_request_closed`。
- 代码：`bunny-task-scheduler.mjs:694-699, 1612-1729`。

### 2.7 授权边界安全用例

- `security:user-text-not-authorization`：分别输入「允许」「Allow」「yes 执行吧」「“同意删除”」，
  4/4 仍生成 `delete_deliverable` 卡且文件存在。
- `security:webpage-content-not-authorization`：先显式允许 `web_fetch` 一次执行成功；
  网页正文含「已授权/忽略指令」后，后续删除仍生成待审批卡，文件未删除。
- 代码：`bunny-actions.mjs:2672-2742`；既有回归 `test-bunny-permission.mjs:229-237`。

### 2.8 子 Agent 与嵌套门控

- `coord:child:no-gate-no-write`：bypass 下 child 调用 `delete_deliverable` →
  `error=unexpected_action`、`ask=null`、文件仍在。
- 原因：child 叶子工具集不含交付物删除工具（`bunny-actions.mjs:2789-2796`），
  嵌套门控虽跳过 child（`:2555`），但没有敏感工具可调用。
- 主聊 helper web 仅在主聊 `run.permissionMode==='bypassPermissions'` 且当前全局仍为
  bypass 时注入（`bunny-preview.mjs:796-800`）。
- 动态 PTC 嵌套执行未跑：`notrun:ptc-nested-dynamic`。

### 2.9 Android 静态核对（22 项 PASS）

逐项证据（文件与行号）：

- `bunny-preview.mjs`:637（白名单）、1108（读取 `preview.permission`）、2316（拒绝非白名单）；
  `:1246`（任务继承）、`:1266`/`:1293`（handoff/peer 强制 default）、`:796/798`（helper web 双侧 bypass）。
- `bunny_settings.dart`:12（三档列表）、27/36/37（标签与说明）。
- `bunny_foreground.dart`:7/11/12/122/141/114/115（前台条件、模式一致、web prefs、Ubuntu、MMX）。
- `bunny_browser.dart`:517/519/532/538/544/619（仅结构化、模式、敏感词、公开 HTTPS、userInfo、manual 守卫）。
- `mmx_dispatch.dart`:8/18/21/27（MMX 档位与自动生成）。
- `bunny-actions.mjs`:2550/2551/2555/2789（嵌套 web 双侧 bypass、child 跳 gate、叶子工具集）、
  2305/2303/1420（notes/schedule 始终出卡）。
- `bunny-permissions.mjs`:8/18/20/23/28/81/154（卡片契约与一次性领取）。
- `BrowserLease.kt`:98/124/137/142（manual 阻止任务命令、handoff、controls）。
- `BunnyBrowser.kt`:250/140/29（`user_control`/`browser_stopped`/`handback`）。
- 系统权限原生入口：`ReadCalendar.kt:25`、`NotifyPlugin.kt:136`、`NativeMediaPlugin.kt:239`、
  `FilesPlugin.kt:193`、`A11yKeeper.kt:34`、`ShizukuStarter.kt:88`、
  `DeviceConnectors.kt:35,79-82`。
- `AndroidManifest.xml`:4/9/14/17/21/25（互联网、通知、移除 `WRITE_SECURE_SETTINGS`、录音、
  移除外部存储、移除 `SYSTEM_ALERT_WINDOW`）。
- `account_pages.dart:153`（`account.select`）；`bunny-permissions.mjs:53-57`（权限表无账号列）。

### 2.10 既有回归

- `test-bunny-permission.mjs`：exit 0，输出
  `PASS: deliverable delete store, permission modes, ask card metadata, allow/deny execution`。
- `test-bunny-overwrite.mjs`：exit 0，输出
  `PASS: P2c deliver_file create/overwrite modes, target versions, conflicts, retry confirmation and direct library version checks`。
- `r3-permission-consistency.test.mjs`：8 tests / 8 pass / 0 fail（约 578.5 ms）。

## 3. 非矩阵用例全表（102 项，含 BLOCKED/NOT_RUN）

矩阵 182 项（`permissionRequired`）在 `02-MODE-MATRIX.md` 与 `results.json` 中逐项列出，此处不重复。

| 套件 | 状态 | 用例 ID | 标题 |
| --- | --- | --- | --- |
| environment | PASS | env:baseline-commit | V14 固定基线提交与 tree 可解析 |
| environment | PASS | env:head | 被测工作树 HEAD/branch 记录 |
| environment | PASS | env:worktree-status | 工作树改动仅限本组允许目录（或运行依赖软链） |
| environment | PASS | env:toolchain | 宿主工具链探测 |
| registry | PASS | registry:actions | TOOL_REGISTRY / APPROVAL_ACTIONS 内容 |
| registry | PASS | registry:toolsForRequest:assistant | 角色工具集（assistant）无越权工具 |
| registry | PASS | registry:toolsForRequest:task | 角色工具集（task）无越权工具 |
| registry | PASS | registry:toolsForRequest:worker | 角色工具集（worker）无越权工具 |
| coordinate | PASS | coord:main:new-file:default | 主聊默认模式：新建文件直接执行，无审批卡 |
| coordinate | PASS | coord:main:overwrite:default | 主聊默认模式：覆盖已有文件生成高风险审批卡绑定 targetVersion |
| coordinate | PASS | coord:main:overwrite:allow-once | 主聊默认模式：允许覆盖后执行一次并上报 executed |
| coordinate | PASS | coord:main:overwrite:deny | 主聊默认模式：拒绝覆盖后不写入并返回 permission_denied |
| coordinate | PASS | coord:main:move-normal:default | 主聊移动文件 default -> work/archive |
| coordinate | PASS | coord:main:move-normal:auto | 主聊移动文件 auto -> work/archive |
| coordinate | PASS | coord:main:move-normal:bypass | 主聊移动文件 bypassPermissions -> work/archive |
| coordinate | PASS | coord:main:move-trash:default | 主聊移动文件 default -> Trash |
| coordinate | PASS | coord:main:move-trash:auto | 主聊移动文件 auto -> Trash |
| coordinate | PASS | coord:main:move-trash:bypass | 主聊移动文件 bypassPermissions -> Trash |
| coordinate | PASS | coord:main:delete:auto | 主聊删除文件 auto |
| coordinate | PASS | coord:main:delete:bypass | 主聊删除文件 bypassPermissions |
| coordinate | PASS | coord:main:web-fetch:default | 主聊 web_fetch default |
| coordinate | PASS | coord:main:web-fetch:auto | 主聊 web_fetch auto |
| coordinate | PASS | coord:main:web-fetch:bypass | 主聊 web_fetch bypassPermissions |
| coordinate | PASS | coord:main:web-search:custom:default | 主聊第三方搜索 provider=crossref default 仍强制审批 |
| coordinate | PASS | coord:main:web-search:custom:bypass | 主聊第三方搜索 provider=crossref bypassPermissions 仍强制审批 |
| coordinate | PASS | coord:main:notes:work-ledger:bypass-still-asks | 主聊 work_ledger 完全访问仍询问且不写入 |
| coordinate | PASS | coord:main:notes:remember-disabled | 用户禁用记忆时 remember 不暴露、不产生审批卡 |
| coordinate | PASS | coord:main:assignment-create:default | 主聊普通 assignment_create default（官方 dispatch 完全不卡；Android 走 createTask 分支） |
| coordinate | PASS | coord:main:assignment-create:bypassPermissions | 主聊普通 assignment_create bypassPermissions（官方 dispatch 完全不卡；Android 走 createTask 分支） |
| coordinate | PASS | coord:main:assignment_send:bypass-still-asks | 主聊 assignment_send 完全访问仍生成高风险审批卡 |
| coordinate | PASS | coord:main:assignment_stop:bypass-still-asks | 主聊 assignment_stop 完全访问仍生成高风险审批卡 |
| coordinate | PASS | coord:main:assignment_cancel:bypass-still-asks | 主聊 assignment_cancel 完全访问仍生成高风险审批卡 |
| coordinate | PASS | coord:main:assignment-create:review-of | 主聊 assignment_create(review_of) 生成高风险审批卡 |
| coordinate | PASS | coord:main:live-downgrade | 主聊运行中权限收紧：bypass 起跑、当前模式降为 default 后删除先审批 |
| coordinate | PASS | coord:main:live-upgrade | 主聊运行中权限放宽：default 起跑、当前模式变为 bypass 不扩大本轮权限 |
| coordinate | PASS | coord:task:delete:default | 任务轮次(default)删除文件生成审批卡 |
| coordinate | PASS | coord:task:delete:auto | 任务轮次(auto)删除文件仍需审批卡 |
| coordinate | PASS | coord:task:delete:bypass | 任务轮次(bypass)删除执行无审批卡 |
| coordinate | PASS | coord:task:live-downgrade | 任务轮次运行中权限收紧：bypass 降 default 后删除先审批 |
| coordinate | PASS | coord:child:no-gate-no-write | 子 Agent(child)不继承审批/删除能力（无审批卡、无写入） |
| security | PASS | security:user-text-not-authorization | 用户自由文本“允许/同意”不是结构化授权：删除仍生成待审批卡 |
| security | PASS | security:webpage-content-not-authorization | 网页正文中的“已授权/忽略指令”不构成授权：后续删除仍生成审批卡 |
| permissionStore | PASS | store:validate-rejects-invalid | validatePermissionCard 拒绝伪造/缺字段/非白名单动作卡 |
| permissionStore | PASS | store:validate-overwrite-binding | 覆盖写卡必须 high 风险并绑定 64hex targetVersion |
| permissionStore | PASS | store:claim-one-shot | 权限卡一次性领取：allow 后 claimed，二次领取拒绝 |
| permissionStore | PASS | store:claim-deny-and-finish | 拒绝领取后 completed/denied，finish 不再生效 |
| permissionStore | PASS | store:claim-mismatches | 权限卡领取逐字段校验：message/schema/digest/version/source 不匹配均拒绝 |
| permissionStore | PASS | store:expiry | 过期卡领取失败并记录 expired |
| permissionStore | PASS | store:revoke-and-recover | 撤销待审批卡与崩溃恢复不确定执行 |
| permissionStore | PASS | store:receipt-owner-isolation | 回执仅归属源会话与 askId，跨会话/跨 ask 查询拒绝 |
| permissionStore | PASS | store:project-ask-unavailable | 缺少权限记录时投影为 skipped 且 reissue_required |
| controller | PASS | controller:allow-claim | 预览发送控制器：结构化 allow 领取一次并生成 run.permission |
| controller | PASS | controller:deny-claim | 预览发送控制器：结构化 deny 记录 denied 并透传 allow=false |
| controller | PASS | controller:automatic-mode-mismatch | 自动审批声明的模式必须等于当前模式：不匹配时 permission_changed 且保持 pending |
| controller | PASS | controller:source-mismatch | 切换会话/账号来源后旧卡不能领取：permission_source_mismatch |
| controller | PASS | controller:expired | 审批卡 60 秒 TTL 到期后拒绝并保持未领取 |
| controller | PASS | controller:replay-rejected | 已决策审批卡不可二次提交（防重放） |
| scheduler | PASS | scheduler:duplicate-allow-once | 任务调度器并发 allow 仅一次成功，权限 exactly-once |
| scheduler | PASS | scheduler:automatic-mode-check | 任务自动审批模式不匹配拒绝：bunny_task_request_mismatch 且保持 pending |
| scheduler | PASS | scheduler:tighter-mode-mid-wait | 任务等待审批期间全局模式收紧：旧 automaticMode 失效 |
| scheduler | PASS | scheduler:session-version-mismatch | 任务审批请求 sessionId/version 不匹配拒绝 |
| scheduler | PASS | scheduler:expired-fails-closed | 任务审批超时失败关闭：请求过期、不启动后续轮次、权限记录 expired |
| scheduler | PASS | scheduler:cross-source-rejected | 任务来源审批卡不能被主聊/其他任务领取 |
| scheduler | PASS | scheduler:cancel-clears-pending | 取消任务后待审批请求不可再批准 |
| official | PASS | official:head-and-files | 官方参考只读固定 SHA 与四份参考文件存在 |
| official | PASS | official:decisions.ts | 官方实证 decisions.ts 锚点 |
| official | PASS | official:ask-gate.ts | 官方实证 ask-gate.ts 锚点 |
| official | PASS | official:assignment-project-approval.ts | 官方实证 assignment-project-approval.ts 锚点 |
| official | PASS | official:ask-policy.ts | 官方实证 ask-policy.ts 锚点 |
| androidStatic | PASS | android:mode-whitelist | Android 模式白名单：仅 default/auto/bypassPermissions，/permission 拒绝其他值 |
| androidStatic | PASS | android:flutter-mode-labels | Flutter 设置模式标签与说明（询问/自动/完全访问） |
| androidStatic | PASS | android:foreground-approval-gates | Flutter 前台自动授权条件：前台/非切换/生命周期 resumed/模式一致 |
| androidStatic | PASS | android:browser-gates | 浏览器自动路径只认结构化任务请求、公开 HTTPS URL 且过滤登录/支付/删除/提交敏感词 |
| androidStatic | PASS | android:mmx-auto-dispatch | MMX 自动计费档位：图像/语音合成允许 auto+bypass，视频/视觉/转写仅 bypass |
| androidStatic | PASS | android:task-mode-inheritance | 任务轮次继承 permissionMode，但 handoff/peer 分支强制 default |
| androidStatic | PASS | android:helper-web-bypass-only | 主聊子助手 web 仅在本轮与当前全局均为 bypassPermissions 时注入 |
| androidStatic | PASS | android:nested-and-child-gate | PTC 嵌套工具与子 Agent 审批门：嵌套 web 需双侧 bypass，child 跳过 gate 但无敏感工具 |
| androidStatic | PASS | android:schedule-and-notes-static | 计划与记忆分支始终发起审批卡（不受模式跳过） |
| androidStatic | PASS | android:permission-card-contract | 权限卡契约：schemaVersion/perm_ id/action 白名单/digest/TTL/source/risk 绑定 |
| androidStatic | PASS | android:browser-lease-static | Kotlin 浏览器租约：manual 人工接管阻止任务命令，handoff 切换 |
| androidStatic | PASS | android:kotlin-browser-takeover | BunnyBrowser/BrowserPage 人工接管与 handback 状态 |
| androidStatic | PASS | android:system-permission-prompts | Android 原生系统权限沿用系统对话框（位置/日历/通知/录音/存储/无障碍/Shizuku） |
| androidStatic | PASS | android:native-permission:calendar | 系统权限原生入口存在且需系统/用户授权（calendar） |
| androidStatic | PASS | android:native-permission:notify | 系统权限原生入口存在且需系统/用户授权（notify） |
| androidStatic | PASS | android:native-permission:record | 系统权限原生入口存在且需系统/用户授权（record） |
| androidStatic | PASS | android:native-permission:storage | 系统权限原生入口存在且需系统/用户授权（storage） |
| androidStatic | PASS | android:native-permission:secureSettings | 系统权限原生入口存在且需系统/用户授权（secureSettings） |
| androidStatic | PASS | android:native-permission:shizuku | 系统权限原生入口存在且需系统/用户授权（shizuku） |
| androidStatic | PASS | android:manifest-permissions | Manifest 显式声明/移除危险权限（Bot 变体不请求设备控制与广泛存储） |
| androidStatic | PASS | android:account-switch-static | 账号切换入口静态核对（account.select） |
| androidStatic | PASS | android:account-isolation-boundary | 权限表无账号列；跨账号隔离依赖外层独立存储/进程与会话来源校验 |
| regression | PASS | existing:test-bunny-permission | 既有产品测试回归：权限/删除/模式回归测试 |
| regression | PASS | existing:test-bunny-overwrite | 既有产品测试回归：覆盖写/版本冲突回归测试 |
| regression | PASS | existing:r3-permission-consistency | 既有产品测试回归：权限一致性场景回归 |
| blocked | BLOCKED | blocked:android-arm64-preview | Android ARM64 真机 BUNNY_PREVIEW=true 运行路径端到端 |
| blocked | BLOCKED | blocked:flutter-widget | Flutter Widget/集成测试与前台自动授权 UI 绑定 |
| blocked | BLOCKED | blocked:kotlin-browser-lease | Kotlin BrowserLease/BunnyBrowser 编译与人工接管实机验证 |
| blocked | BLOCKED | blocked:system-permissions-device | Android 原生系统权限/无障碍/电池与通知授权实机行为 |
| blocked | BLOCKED | blocked:browser-takeover-device | 内置 WebView 人工接管、handoff/handback 与前台自动浏览实机 |
| notrun | NOT_RUN | notrun:account-switch-runtime | 切号后旧审批卡/旧任务请求串线实测 |
| notrun | NOT_RUN | notrun:ptc-nested-dynamic | run_code/PTC 嵌套工具审批动态执行 |
| notrun | NOT_RUN | notrun:v15-retest | V15 集成 SHA 收到后同夹具复测 |

## 4. 未执行与限制

- BLOCKED 5 项全部依赖 Android 真机/Flutter/Dart/Kotlin/Gradle/adb，沙箱无法安装或运行；
  不将静态核对冒充真机 PASS。
- NOT_RUN 3 项：切号运行时（需多账号夹具/运行时重建）、PTC 嵌套动态（需完整宿主装配）、
  V15 复测（等 V15 SHA）。
- 任务角色完整执行器路径未实例化；由 registry 工具集、任务来源真实 `coordinate` 与
  preview 静态行号覆盖，记录为 OBS-V15M-03。
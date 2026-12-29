# 逐行权限模式与派工矩阵

本文件逐行列出 permissionRequired 的 7 模式观测结果（Android 三档 + 官方四档对照），
以及主聊、任务来源、子 Agent 的 allow/ask/deny 与审批次数。审批次数均指**每次工具调用
由主机生成的权限卡数量**；同一轮内相同签名的重复调用会重放缓存结果而不新增卡
（Ubuntu/phone_flow/browser 例外，见 `bunny-actions.mjs:2679-2684`）。

图例：

- **放行**：`allow`，0 张卡，直接执行。
- **普通**：`ask`，1 张 `risk=normal` 卡。
- **高风险**：`ask`，1 张 `risk=high` 卡。
- **拒绝/不可用**：工具未暴露或参数/来源校验失败，返回错误，0 张卡。
- deny：本矩阵中的模式本身不产生自动 deny；deny 来自用户结构化拒绝或校验失败
  （`permission_denied`、`permission_closed`、`permission_source_mismatch`、`unexpected_action`）。

## 1. permissionRequired 矩阵（26 工具/动作 × 7 模式）

来源：`bunny-actions.mjs:419-436`；实测：`permissionRequired` 套件 182 项全 PASS，
原始值见 `evidence/results.json` 的 `matrix` 数组。

| 工具/动作（调用名） | default | auto | bypassPermissions | follow（官方） | acceptEdits（官方） | dontAsk（官方） | off（官方） |
| --- | --- | --- | --- | --- | --- | --- | --- |
| deliver_new (deliver_file) | 放行 | 放行 | 放行 | 放行 | 放行 | 放行 | 放行 |
| deliver_overwrite (deliver_file) | 高风险 | 高风险 | 放行 | 高风险 | 高风险 | 高风险 | 高风险 |
| edit_deliverable (edit_deliverable) | 高风险 | 高风险 | 放行 | 高风险 | 高风险 | 高风险 | 高风险 |
| move_normal (move_deliverable) | 普通 | 放行 | 放行 | 普通 | 普通 | 普通 | 普通 |
| move_trash (move_deliverable) | 高风险 | 高风险 | 放行 | 高风险 | 高风险 | 高风险 | 高风险 |
| delete_deliverable (delete_deliverable) | 高风险 | 高风险 | 放行 | 高风险 | 高风险 | 高风险 | 高风险 |
| rename_deliverable (rename_deliverable) | 普通 | 放行 | 放行 | 普通 | 普通 | 普通 | 普通 |
| web_fetch (web_fetch) | 高风险 | 高风险 | 放行 | 高风险 | 高风险 | 高风险 | 高风险 |
| web_search_minimax (web_search) | 高风险 | 高风险 | 放行 | 高风险 | 高风险 | 高风险 | 高风险 |
| web_search_custom (web_search, provider≠minimax) | 高风险 | 高风险 | 高风险 | 高风险 | 高风险 | 高风险 | 高风险 |
| browser_navigate (browser, 有问句) | 高风险 | 高风险 | 高风险 | 高风险 | 高风险 | 高风险 | 高风险 |
| browser_inspect (browser, 无问句) | 放行 | 放行 | 放行 | 放行 | 放行 | 放行 | 放行 |
| mmx (mmx) | 高风险 | 高风险 | 高风险 | 高风险 | 高风险 | 高风险 | 高风险 |
| phone_flow (phone_flow) | 高风险 | 高风险 | 高风险 | 高风险 | 高风险 | 高风险 | 高风险 |
| android_calendar_list (android_calendar_list) | 高风险 | 高风险 | 高风险 | 高风险 | 高风险 | 高风险 | 高风险 |
| mcp_invoke (mcp_invoke) | 高风险 | 高风险 | 高风险 | 高风险 | 高风险 | 高风险 | 高风险 |
| ubuntu_bash (bash) | 高风险 | 高风险 | 高风险 | 高风险 | 高风险 | 高风险 | 高风险 |
| remember (remember) | 高风险 | 高风险 | 高风险 | 高风险 | 高风险 | 高风险 | 高风险 |
| cron_create (cron_create) | 高风险 | 高风险 | 高风险 | 高风险 | 高风险 | 高风险 | 高风险 |
| ask_user (ask_user) | 放行 | 放行 | 放行 | 放行 | 放行 | 放行 | 放行 |
| read_deliverable (read_deliverable) | 放行 | 放行 | 放行 | 放行 | 放行 | 放行 | 放行 |
| assignment_create (assignment_create) | 高风险 | 高风险 | 高风险 | 高风险 | 高风险 | 高风险 | 高风险 |
| assignment_send (assignment_send) | 高风险 | 高风险 | 高风险 | 高风险 | 高风险 | 高风险 | 高风险 |
| assignment_stop (assignment_stop) | 高风险 | 高风险 | 高风险 | 高风险 | 高风险 | 高风险 | 高风险 |
| assignment_cancel (assignment_cancel) | 高风险 | 高风险 | 高风险 | 高风险 | 高风险 | 高风险 | 高风险 |
| unknown_tool (synthetic_unknown) | 放行 | 放行 | 放行 | 放行 | 放行 | 放行 | 放行 |

说明：

1. **Android 可达性**：主机 `/permission` 只接受 `default/auto/bypassPermissions`
   （`bunny-preview.mjs:637, 2315-2319`），Flutter 也只提供三档（`bunny_settings.dart:12`）。
   `follow/acceptEdits/dontAsk/off` 在 `permissionRequired` 中落在非 auto/非 bypass 分支，
   语义等同 default（普通/高风险输出相同）。这四列用于与官方区分，**不是 Android 可达模式**。
2. `remember` 在用户禁用记忆时不出现在工具集、不产生卡片（`coord:main:notes:remember-disabled`）。
3. `ask_user` 不是权限审批（`APPROVAL_ACTIONS` 不含它）；矩阵放行表示不生成权限卡，
   走独立的用户提问/选择流程（`bunny-actions.mjs:2344-2358`）。
4. `assignment_create` 的矩阵值是 `permissionRequired` 的纯函数结果；真实 `coordinate`
   普通派发分支在门控前直接执行（见下一节），`review_of/takes_over` 才出卡。
5. `browser` 是否出卡取决于 `browserQuestion` 是否返回问句（`bunny-browser.mjs:69-125`）：
   navigate/click/fill/scroll 等有问句则所有模式均高风险；inspect/close 等无问句则放行。

## 2. 三档模式下主聊 / 任务 / 子 Agent 逐行矩阵

真实入口：`bunny-preview.mjs` 主聊 `run.permissionMode` 取全局快照并挂
`run.currentPermission`（`:410, 665`）；任务轮次取 `round.permissionMode`
（`:1246`）；handoff 强制 default（`:1266`）；peer/refreshPeer 强制 default（`:1283-1293`）。
门控与卡片生成：`bunny-actions.mjs:2669-2742`；子 Agent 工具集与叶子门控：`:2548-2557, 2789-2796`。

### 2.1 主聊（assistant，depth 0）

| 动作类别 | 全局 default（批准/次数） | 全局 auto（批准/次数） | 全局 bypassPermissions（批准/次数） | 实测用例 |
| --- | --- | --- | --- | --- |
| 新建文件 `deliver_new` | allow / 0 | allow / 0 | allow / 0 | `coord:main:new-file:default` |
| 覆盖已有文件 `deliver_overwrite` | ask 高风险 / 1 | ask 高风险 / 1 | allow / 0（需结构化 allow 时执行一次） | `coord:main:overwrite:default`、`:allow-once`、`:deny` |
| 编辑交付物 `edit_deliverable` | ask 高风险 / 1 | ask 高风险 / 1 | allow / 0 | 矩阵 + 静态 |
| `move_deliverable` 普通目录 | ask 普通 / 1 | allow / 0 | allow / 0 | `coord:main:move-normal:default/auto/bypass` |
| `move_deliverable` 进 Trash | ask 高风险 / 1 | ask 高风险 / 1 | allow / 0 | `coord:main:move-trash:default/auto/bypass` |
| `delete_deliverable` | ask 高风险 / 1 | ask 高风险 / 1 | allow / 0 | `coord:main:delete:auto/bypass` |
| `rename_deliverable` 普通 | ask 普通 / 1 | allow / 0 | allow / 0 | 矩阵 |
| `web_fetch` | ask 高风险 / 1 | ask 高风险 / 1 | allow / 0 | `coord:main:web-fetch:default/auto/bypass` |
| `web_search`（minimax） | ask 高风险 / 1 | ask 高风险 / 1 | allow / 0 | 矩阵 + `registry:actions` |
| `web_search`（第三方 provider） | ask 高风险 / 1 | ask 高风险 / 1 | **ask 高风险 / 1** | `coord:main:web-search:custom:default/bypass` |
| `browser`（导航等有问句） | ask 高风险 / 1 | ask 高风险 / 1 | **ask 高风险 / 1** | 矩阵 + `androidStatic:browser-gates` |
| `browser`（inspect/close 无问句） | allow / 0 | allow / 0 | allow / 0 | 矩阵 |
| `mmx` | ask 高风险 / 1 | ask 高风险 / 1 | **ask 高风险 / 1** | 矩阵 + Flutter 自动提交规则 |
| `phone_flow` | ask 高风险 / 1 | ask 高风险 / 1 | **ask 高风险 / 1** | 矩阵 |
| Android 远程（日历/时钟/闹钟/定位） | ask 高风险 / 1 | ask 高风险 / 1 | **ask 高风险 / 1** | 矩阵 |
| `mcp_invoke` | ask 高风险 / 1 | ask 高风险 / 1 | **ask 高风险 / 1** | 矩阵 |
| Ubuntu 工具 | ask 高风险 / 1 + 原生计划 | ask 高风险 / 1 + 原生计划 | **ask 高风险 / 1 + 原生计划** | 矩阵 + `ubuntu.dart` |
| `remember`/`work_ledger` | ask 高风险 / 1（禁用时不暴露） | ask 高风险 / 1 | **ask 高风险 / 1** | `coord:main:notes:work-ledger:bypass-still-asks`、`:remember-disabled` |
| `cron_*`/`self_reminder` | ask 高风险 / 1 | ask 高风险 / 1 | **ask 高风险 / 1** | 矩阵 + `bunny-actions.mjs:2317-2343` |
| `assignment_create` 普通派发 | allow / 0（直接 createTask） | allow / 0 | allow / 0 | `coord:main:assignment-create:default/bypassPermissions` |
| `assignment_create(review_of/takes_over)` | ask 高风险 / 1 | ask 高风险 / 1 | **ask 高风险 / 1** | `coord:main:assignment-create:review-of` |
| `assignment_send` | ask 高风险 / 1 | ask 高风险 / 1 | **ask 高风险 / 1** | `coord:main:assignment_send:bypass-still-asks` |
| `assignment_stop` | ask 高风险 / 1 | ask 高风险 / 1 | **ask 高风险 / 1** | `coord:main:assignment_stop:bypass-still-asks` |
| `assignment_cancel` | ask 高风险 / 1 | ask 高风险 / 1 | **ask 高风险 / 1** | `coord:main:assignment_cancel:bypass-still-asks` |
| `ask_user` | 用户提问（非权限卡） | 用户提问 | 用户提问 | `registry:actions`（askUserIncluded=false） |

### 2.2 任务（task 轮次）

任务轮次的初始模式来自 `round.permissionMode`（`bunny-preview.mjs:1246`），
随后 `bunny-actions.mjs:2672-2676` 使用相同的 `permissionRequired` 门控与
`run.currentPermission()` 双读；`handoff`（`:1266`）与 `peer/refreshPeer`（`:1283-1293`）
会把 `run.permissionMode` 强制为 `default`。

| 动作类别 | task default | task auto | task bypassPermissions | 实测/依据 |
| --- | --- | --- | --- | --- |
| `delete_deliverable` | ask 高风险 / 1 | ask 高风险 / 1 | allow / 0 | `coord:task:delete:default/auto/bypass` |
| 覆盖/编辑/Trash 移动 | ask 高风险 / 1 | ask 高风险 / 1 | allow / 0 | 同 `permissionRequired` 矩阵 |
| 普通移动/重命名 | ask 普通 / 1 | allow / 0 | allow / 0 | 同矩阵 |
| `web_fetch`/`web_search`（minimax） | ask 高风险 / 1 | ask 高风险 / 1 | allow / 0 | 同矩阵 |
| 第三方搜索 / 浏览器导航 / MCP / Ubuntu / phone / MMX / 远程 / notes / schedule | ask 高风险 / 1 | ask 高风险 / 1 | **ask 高风险 / 1** | 同矩阵；task 角色工具集见下 |
| `assignment_*` | 不可用（task 注册表不含 `assignment_create`） | 不可用 | 不可用 | `registry:toolsForRequest:task`（21 项，无 assignment_*） |
| handoff/peer 轮次 | 强制 default → 上述高风险仍 ask / 1 | 同 default（被强制） | 同 default（被强制） | `bunny-preview.mjs:1266, 1283-1293` 静态 |

补充：`registry:toolsForRequest:task` 的静态列表共 21 项（含 `ask_user`、`run_code`、
`web_search`、`web_fetch`、`mmx`、交付物工具），不含 `assignment_create`、`browser`、
`phone_flow` 等主聊专属动作；带审批的主聊动作（MCP/远程/Ubuntu/browser）若要进入任务轮次，
由宿主注入/任务上下文决定，权限判定仍走同一矩阵。本组测试以 `source.kind='task'` 驱动真实
`coordinate` 覆盖门控与来源绑定；完整 task executor 端到端因无宿主装配归入限制（OBS-V15M-03）。

### 2.3 子 Agent（child / worker）

| 场景 | 工具与门控 | 结果（允许/审批次数/拒绝） | 实测/依据 |
| --- | --- | --- | --- |
| 主聊 helper child（`role='child'`） | 叶子工具集只有 `run_code`（离线计算）+ 可选 `grant.web`/`grant.count` | 无文件写入/删除/交付物/任务控制能力；敏感动作拒绝/不可用，0 卡 | `coord:child:no-gate-no-write`（删除请求返回 `unexpected_action`、未删除、0 卡）；`bunny-actions.mjs:2789-2796` |
| child + web 授权 | `run.grant.web` 仅在主聊 `run.permissionMode==='bypassPermissions'` 时注入，且当前全局仍须 bypass（`bunny-preview.mjs:796-800`） | 满足双 bypass 时 web 可执行；否则不暴露/拒绝；0 张新权限卡 | `android:helper-web-bypass-only` 静态 |
| task 内嵌套 PTC（`agent!=='child'`） | 嵌套工具门控 `bunny-actions.mjs:2548-2557`：`isWeb` 需本轮与当前均 bypass，否则 `approval_required`；其他工具按 `permissionRequired` 双读 | 需要审批的嵌套调用直接返回错误，不弹出新卡；外层操作需先获得授权 | 静态 + `notrun:ptc-nested-dynamic`（动态未跑） |
| child 嵌套工具调用 | 门控条件 `agent !== 'child'`（`:2555`）被跳过 | 但 child 工具集不含敏感工具，无法借跳门执行删除/写入；web 也只经显式 grant | 静态 +  `coord:child:no-gate-no-write` |
| worker 角色注册表 | `registry:toolsForRequest:worker` 共 20 项，无 `browser`/`phone_flow`/`assignment_create` | 越权工具不可用；0 卡 | `registry:toolsForRequest:worker` |

### 2.4 follow 与全局模式

- 官方 `follow` 表示协调器跟随全局模式（`decisions.ts:40, 272`）；Android 无 `follow` 入口，
  主聊即读取全局 `preview.permission` 快照（`bunny-preview.mjs:410, 1107-1110`）。
- 官方 `acceptEdits` 是 default 别名 + 预置 edit/write 允许规则；Android 无此模式，
  `edit_deliverable`/覆盖写在 default/auto 均出卡，仅 bypass 放行（矩阵）。
- 官方 `dontAsk` 未预授权即 deny；Android 无等价模式，未知/非白名单值在 `/permission`
  被拒绝，在 `permissionRequired` 纯函数中按 default 语义出卡（不可达但仍记录）。

## 3. 官方 vs Android 差异汇总（按动作类别）

| 动作 | 官方（只读实证） | Android 宿主 | 差异判定 |
| --- | --- | --- | --- |
| 普通文件读取/新建 | 普通策略（default 下按 default 规则） | allow 0 卡 | Android 适配 |
| 覆盖/编辑/删除/Trash | default/auto ask；bypass 经 ask-gate 全部 allow | default/auto ask；bypass allow | 一致（bypass 均放行） |
| 普通移动/重命名 | default ask；auto/off/bypass 视策略 | default ask 普通；auto/bypass allow | 语义兼容 |
| `web_fetch`/minimax 搜索 | default/auto ask；bypass allow | default/auto ask；bypass allow | 一致 |
| 第三方搜索 | 由工具规则/项目规则决定（未在四文件特判） | 所有模式始终 ask 高风险 | **Android 加强**（产品要求） |
| 浏览器导航 | 官方无 Android WebView 入口 | 始终 ask 高风险；Flutter 前台结构化自动 | **Android 特有**，不可借官方放宽 |
| MCP/Android 远程/Ubuntu/phone/MMX | 由 MCP/工具规则或 `bypassImmune` 决定；bypass 全降 allow | 所有模式始终 ask 高风险 | **Android 加强**（产品要求） |
| notes/schedule | 普通工具策略；bypass 全降 allow | 所有模式始终 ask 高风险 | **Android 加强**（产品要求） |
| `assignment_create` 普通 | dispatch 永不拦 | 普通分支直接 createTask，0 卡 | 一致（实现路径不同） |
| `assignment_create(review_of/takes_over)`、send/stop/cancel | create/send 项目审批；cancel/stop 普通策略；bypass 下 ask 可能降 allow | 始终 ask 高风险 | **Android 加强** |
| 未知归属 | 普通策略 allow 改 ask；dispatch 不放行 | 无 ownership 链；来源不匹配 `permission_source_mismatch` / 回执 `permission_missing` | Android 以来源绑定替代，切号运行时待验证 |
| 用户自由文本/网页正文 | 不是结构化权限决策输入 | 不构成授权，仍出卡 | 一致（安全不变量） |

## 4. 系统权限与敏感操作区分

| 类别 | Android 入口/行为 | 与权限卡关系 |
| --- | --- | --- |
| 普通授权 | 权限卡 allow/deny（`bunny-permissions.mjs`） | 应用内一次性结构化决策；不授予系统权限 |
| 系统权限 | 位置（`DeviceConnectors.kt:35,79-82`）、日历（`ReadCalendar.kt:25,60`）、通知（`NotifyPlugin.kt:136`）、录音/媒体（`NativeMediaPlugin.kt:231,239`）、文件选择（`FilesPlugin.kt:193,252`）、无障碍/安全设置（`A11yKeeper.kt:34`、`SecureSettingsGrant.kt`）、Shizuku（`ShizukuStarter.kt:86-104`） | 需系统/用户原生授权；Manifest 移除 `WRITE_SECURE_SETTINGS`、外部存储、`SYSTEM_ALERT_WINDOW`、`READ_PHONE_STATE` 等（`AndroidManifest.xml:4-37`） |
| 人工接管 | 浏览器 `manual` 阻止任务命令；`handoff`/`handback`；UI 手动按钮 | 接管期间自动路径失效；任务需等待回传或停止（BLOCKED 真机验证） |
| `ask_user` | 任务提问卡（选项/多选），非权限卡 | 只收集用户输入，不授予工具/系统权限；答案文本也不是权限授权 |
| 敏感信息 | `webInput` 过滤凭据字段与 token 形态；浏览器问句仅公开 HTTPS 且拒绝 userInfo/fragment；交付物不写凭据 | 防泄露，不改变权限判定 |

## 5. 覆盖边界

- 动态执行：`permissionRequired` 182 项、`coordinate` 32 项、store/controller/scheduler 22 项、
  registry 4 项、security 2 项、regression 3 项。
- 静态核对：official 5 项、androidStatic 22 项。
- 未执行：`blocked:*` 5 项（无工具链/真机）、`notrun:*` 3 项（切号运行时、PTC 嵌套动态、V15 复测）。

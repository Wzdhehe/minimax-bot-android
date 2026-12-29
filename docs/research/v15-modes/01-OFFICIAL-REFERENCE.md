# 官方只读对照：MiniMax-AI/minimax-code @ 83d6ef82

> 性质：**官方实证（只读）**。本地源码位于 `/workspace/v14/official-src`，只读访问，
> 未修改、未编译、未执行官方测试；官方侧结论均为源码静态实证。官方仓库没有
> Android `BUNNY_PREVIEW=true` 移动宿主与内置 WebView 浏览器入口，不能据此放宽
> Android 浏览器/系统权限。

## 1. 固定 SHA 与校验和

- HEAD：`83d6ef829e74471eef2ab0adfac9fad361c71967`
- 文件 SHA-256（`official:head-and-files` 实测）：

| 参考文件 | 相对路径（默认自 `packages/local-runtime-v2/src/` 起） | 行数 | SHA-256 |
| --- | --- | ---: | --- |
| decisions.ts | `service/assignment/permission/decisions.ts` | 301 | `26bbd1ae29d51772103fa4dbe36e32f3d0f6228b318a425efc61525a6d476e06` |
| ask-gate.ts | `service/permission/decision/ask-gate.ts` | 87 | `afe9d0e244d4fc06ec856c06aba7e19686becbeb5ef7fdc55e13fbeb683c5351` |
| assignment-project-approval.ts | `packages/agent-tools/src/desktop/assignment-project-approval.ts` | 77 | `f40524e1f2b59527cdc039e768dc6654afaf749987d9aeee1ad6f6403487ca19` |
| ask-policy.ts | `packages/agent-modules/permission/src/ask-policy.ts` | 87 | `4fb1091b67bf7a90285d80119cc61f4a5a3479c996a4c04ccbdfc4f199d8e245` |

运行器 `official` 套件 5 项全部 PASS：HEAD 与文件存在、四份文件锚点与 SHA-256。

## 2. 官方模式与 ask 策略

**官方实证**：`ask-policy.ts:33-46` 的 `modeToAskPolicy`：

| PermissionMode | AskForApproval | 行号 | 语义（文件注释，`:20-31`） |
| --- | --- | --- | --- |
| `default` | `on-request` | 42-46 | Ask，按请求审批 |
| `acceptEdits` | `on-request` | 43-46 | default 别名；启动时预置 edit/write 允许规则，运行时按 default |
| `auto` | `on-request-llm` | 38-39 | Smart approval，云端 LLM 参与 |
| `bypassPermissions` | `never` | 35-37 | Always allow |
| `off` | `never` | 36-37 | Always allow |
| `dontAsk` | `deny` | 40-41 | 不询问；未预授权则 deny |
| `follow` | —（协调器层） | `decisions.ts:40, 272` | 保持全局模式：`mode === 'follow' ? input : {...input, permissionMode: mode}` |

**官方实证**：`ask-gate.ts:72-86` 的 `applyAskGate`：

- 非 `bypassPermissions`：原样返回（`:76`）。
- `bypassPermissions` 且 verdict 不是 `ask`：原样返回（`:77`）。
- `bypassPermissions` 且 verdict 为 `ask`：降为 `allow`（`:83`），保留 `rewrittenInput`。
- 文件头注释（`:1-10, 46-59`）声明产品不变量：`bypassPermissions = UI never surfaces a
  permission card`，即使 `bypassImmune` 标记的 ask 也降为 allow；`deny` 保留。
- `off` 在 ask-policy 层也是 `never`，但 `applyAskGate` 只特判 `bypassPermissions`；
  其余阶段由上层按 `never` 处理（本报告只记录直接读到的代码，不推断其他文件实现）。

## 3. assignment 权限与项目审批

**官方实证**：

- `assignment-project-approval.ts:10-16` 的 `ASSIGNMENT_TOOL_COMMANDS`：

  | 工具 | 命令 |
  | --- | --- |
  | `assignment_create` | `session create` |
  | `assignment_send` | `session send` |
  | `assignment_cancel` | `assignment cancel` |
  | `assignment_stop` | `assignment stop` |

- `:41-44` `isProjectApprovedAssignmentTool`：仅 `session create` 与 `session send` 命中；
  cancel/stop 保留普通策略。
- `:61-77` `needsAssignmentProjectApproval`：`assignment_create` 仅当参数带 `project`
  时需要项目审批；`assignment_send` 仅当 `session_id` 不等于 `me` 且不等于调用者会话时。
- `decisions.ts:134-168` `dispatchAllowance`：
  - `:163` 未知归属（`unknownOwner`）或非项目审批派工工具直接返回 `undefined`（不覆盖普通策略）。
  - `:164-165` 无法解析项目的 deny 集合（`:127-132`）保持 deny，不覆盖。
  - `:166-168` 读取本轮/全局模式，若可读则返回 `{ behavior: 'allow', reason: 'Bunny dispatch (<mode>)' }`。
  - 注释（`:134-156`）明确「Bunny 自己的 dispatch 永不被拦截」，含用户配置的 deny；
    `assignment cancel/stop` 仍走普通策略。
- `decisions.ts:184-193` `ownedDecision`：
  - 未知归属且普通策略为 allow → 改判 `ask`，reason `PERMISSION_UNKNOWN_OWNER`（`:184-188`）。
  - 默认工作区派工且非 deny → 直接 allow，reason `Default workspace assignment`（`:190-193`）。
- `decisions.ts:31-40, 258-275`：
  - `DispatchMode` 含 `default/acceptEdits/bypassPermissions/auto/dontAsk/off`；
    `CoordinatorPermissionMode = 'follow' | ...`。
  - `withBunnyMode` 对 Bunny 自有会话写入任务模式，`follow` 时保持输入不变；
    `spaceWriteTarget` 对 Bunny 自有空间的 write/edit 目标加入可信路径（`:277-301` 附近）。
- `decisions.ts:86-124` 仅 coordinator-owned 会话进入上述逻辑；非 owned 会话直接
  `decisions.check(request)` 保持普通策略；未知归属仍会进入 owned 分支并触发 ask 兜底。

## 4. 官方 / Android 适配 / 产品要求分层

| 主题 | 官方实证（只读） | Android 适配 | 产品要求（不可放宽） |
| --- | --- | --- | --- |
| 模式集合 | 7 种含 follow/acceptEdits/dontAsk/off | 仅 `default/auto/bypassPermissions`（`bunny-preview.mjs:637`） | 设置页三档，`/permission` 拒绝其他值 |
| 完全访问 | 所有 ask 降 allow（`ask-gate.ts:72-86`） | 仅普通门控工具放行；9 类始终审批集合仍出卡（`bunny-actions.mjs:419-423`） | 保留 MCP/Ubuntu/手机/浏览器/记忆/计划/任务控制审批 |
| 自动 | `auto` 由 LLM 参与（`on-request-llm`） | `auto` 只自动放行普通低风险动作；高风险仍 ask（`bunny-actions.mjs:428-435`） | Flutter 前台可对公开浏览器/MMX/已有任务授权做结构化自动提交，但服务端仍先出卡并校验模式 |
| 派工 create/send | dispatch 永不拦；项目审批可 Ask | 普通 `assignment_create` 直接 `createTask`；send 走主控卡片 | 任务派发不因权限模式被阻断；控制类动作仍需确认 |
| 派工 cancel/stop | 保留普通策略（项目审批不覆盖） | 始终出高风险卡（bypass 亦 ask） | 任务停止/取消需用户确认 |
| 未知归属 | allow 改判 ask；dispatch 不放行 | 无 ownership 链；以 source/回执归属校验替代 | 过期、跨会话、跨来源卡必须拒绝 |
| 浏览器 | 官方无 Android 内置 WebView 入口 | 主机始终对导航问句出卡；Flutter 自动仅限结构化任务、公开 HTTPS、敏感词过滤、前台非 manual | 不得以官方名义放宽浏览器权限或绕过人工接管 |
| 系统权限 | 不在上述参考文件范围 | 原生系统对话框/权限入口（Manifest 移除危险权限） | 应用内模式不能替代 Android 原生权限 |

## 5. 缺口

- 官方仅提供静态源码实证；沙箱未安装官方 workspace 依赖与构建工具链，未执行官方测试。
- 官方无 Android ARM64 `BUNNY_PREVIEW=true` 宿主、WebView/Kotlin 租约路径，相关行为只能以
  Android 真实源码与静态/本地 Node 用例验证，真机端到端归入 BLOCKED。

# 05 权限审批全链路与故障矩阵

## 1. 链路图（代码位置均已核对 9c938a9）

```
用户点击（bunny_permission_panel.dart:16-79 ApprovalQueue/ApprovalLedger）
  → BunnyClient._request: /bunny/send {acknowledge:true, askId, permission{...}}（bunny_home.dart:83-118, 150-199）
  → bunny-preview.mjs:259 createPreviewSendController
     - classifyAskSend + readPermissionDecision(:224-239) 校验 schemaVersion/requestId/digest/targetVersion
     - permissions.claim(:359-369) 条件 UPDATE：WHERE status='pending' AND expires_at > now AND message_id/schema/...（bunny-permissions.mjs:79-82）
  → 持久化决策（preview_permission_requests：status=claimed, decision, claimed_by=source+runId）
  → 立即回执 permissionReceipt(:2136)；acknowledge 时先回执再排队（:417-431）
  → 工具执行 bunny-actions.mjs:1262-1375（run.permission 分支；browser/phone/mmx/task/chief/note/schedule/deliverable/ubuntu/remote）
  → onPermissionOutcome → permissions.finish(executed|failed)（bunny-actions.mjs:1355；bunny-permissions.mjs:177-182）
  → 模型续接（结果写回 input.at(-1).content，bunny-actions.mjs:1336-1348）
  → UI 对账 /permission op=receipt（bunny-preview.mjs:2131-2137；ApprovalLedger.refresh）
  → 历史：projectPermissionAsk（bunny-permissions.mjs:199-240）已决策显示 answered，过期未决策 skipped
```

## 2. 各授权入口

| 入口 | 服务端产生/校验 | 本轮证据 | 备注 |
|---|---|---|---|
| 主聊授权 | 主聊 controller + ApprovalLedger | r02 5 项通过 | 队列过期见 DEF-V4-001 |
| 任务会话授权 | `tasks.resolvePermission` → `/task/permission`（bunny-preview.mjs:2127-2130） | 静态 + V3 调度器夹具；未执行 resolvePermission 专项 | 需真机/补测 |
| 主聊代任务授权 | 同上，source.kind/sessionId 绑定 | 静态 | — |
| 浏览器 | `browserQuestion` 逐动作；`permissionRequired` 在 bypass 前仍返回 highRisk（bunny-actions.mjs:416）；Flutter 仅任务侧自动（bunny_browser.dart:450-487） | r03 5 项 + 1 项 | bypass 主聊仍会弹卡（DESIGN，见 HANDOFF:331） |
| Phone Use | 一次性原生授权 + 步骤绑定；最新提交限制 seek≤1/计划≤6 步 + 终态 expect（bunny-phone.mjs:26-51, 196-199） | 既有 test-bunny-phone 29 项通过；Kotlin 未运行 | 需真机 |
| 文件写入/删除 | `permissionRequired` overwrite/edit/move/delete 规则，`targetVersion` 绑定 | 既有 test-bunny-permission* 通过；V3 33/33 | — |
| Ubuntu | `isUbuntu` 始终 highRisk（:415），bypass 仍询问 | 静态 | — |
| MCP | `isRemote` 始终 highRisk（:415） | 静态 | — |
| 项目创建/更新 | `bunny_task_space_create` 等；主聊 onStart 恢复原用户话（bunny-preview.mjs:1768-1780） | 静态；旧反馈 #15 需真机复测 | — |
| 定时任务 | `isSchedule` 需批准；`/schedules` 校验 op | 既有 test 通过 | — |
| Ask 问答 | 普通 Ask 无 permission 字段，`classifyAskSend` 区分 | r02 未对普通 Ask 误判；既有 preview-ask 通过 | — |

## 3. 16 项故障场景矩阵

| # | 场景 | 结果 | 证据 |
|---|---|---|---|
| 1 | 连续双击允许 | 至多一次成功；第二次 `ask_state_changed/permission_closed/ask_busy` | r02 第 2 项，CONFIRMED |
| 2 | 允许与拒绝快速交替 | 两个并发请求仅 1 个 fulfilled，只恢复一次 | r02 第 2 项，CONFIRMED |
| 3 | 授权后立即退出页面 | claim 已持久化、回执只读；退出客户端不清除决策；若进程被杀，重启后 needs_review | 静态 + r09，部分 CONFIRMED |
| 4 | 授权后应用进入后台 | Node 队列不依赖 Flutter 生命周期；恢复后 receipt 对账 | 静态；UI 待真机 |
| 5 | 请求已送达但回执失败 | `/permission op=receipt` 按 requestId+source 对账；不泄露参数/跨会话 | r02 第 3 项，CONFIRMED |
| 6 | 数据库写入后进程终止 | `recoverInterrupted` → completed/needs_review；迟到 finish 不可覆盖 | r09，CONFIRMED |
| 7 | 工具成功后模型失败 | 先 finish(executed) 后模型续接；markUncertain 仅改 claimed，不覆盖 executed | 静态 + r09 finish 一次性，STATIC_CONFIRMED |
| 8 | 过期与提交同时发生 | claim SQL 条件 `expires_at > now`；过期返回 permission_expired 且写 expired | r02 第 1/5 项，CONFIRMED |
| 9 | 过期回执没有 decision | receipt `accepted:false, decision:null, outcome:'expired'`；投影 skipped | r02 第 1/3 项，CONFIRMED |
| 10 | 同时多个权限请求 | 主聊 FIFO；第二项排队超过 TTL 被静默 failed | **DEF-V4-001**，r02 用例，CONFIRMED |
| 11 | 同一请求主聊和任务页同时显示 | 回执按 source.kind/sessionId/messageId 校验，错会话抛 permission_missing | r02 第 3 项，CONFIRMED |
| 12 | 旧页面提交已关闭授权 | claim 要求 status=pending；二次提交拒绝 | r02 第 1/2 项，CONFIRMED |
| 13 | 权限模式切换 | 新请求按当前 mode；浏览器在 bypass 仍 highRisk；任务侧 auto/bypass 自动提交有限正则 | 静态 + DESIGN；设备核对自动路径 |
| 14 | 任务取消后迟到授权 | 任务请求状态机由 scheduler 管理；本轮未执行 | UNKNOWN（需补测） |
| 15 | 关闭浏览器后模型继续调用 | `run.browser=false` + onBrowserClosed → browser_disabled；下一步工具删除 | r03 第 5 项 + 静态，CONFIRMED（服务端） |
| 16 | 操作已执行但用户重试 | finish 只写一次；重复 claim 被拒；receipt 返回 executed | r02 第 1 项 + r09，CONFIRMED |

## 4. 缺陷与设计说明

- **DEF-V4-001（P2）**：见 11-DEFECTS。修复方向：已 claim 的允许不应因原始卡片 TTL 静默失败；应将过期排队项标为 `needs_review` 并回传 UI 冲突/重新授权，或以“决策受理时刻 + 执行窗口”计时；Flutter `ApprovalLedger` 对 `outcome='failed'` 需提示未执行，而不是直接当作成功关闭（`bunny_permission_panel.dart:29-33, 52-73` 把 accepted/expired 直接加入 `_closed`）。
- **设计取舍（DESIGN）**：完全访问/自动模式仍保留浏览器原生单次确认（`bunny-actions.mjs:416` 先于 `:422`），与设置说明 `bunny_settings.dart:36` 及 HANDOFF:331 一致；Flutter 任务侧 `bunnyBrowserAutomatic` 对公开 URL/同站点击自动允许（`bunny_browser.dart:450-487`），登录/支付/提交/删除等关键词拒绝自动。主聊是否同样自动未接到该函数（只接受 `BunnyTaskRequest`），旧反馈 #11 需在真机按模式复测。
- 普通 Ask 不会被误当权限：`projectPermissionAsk` 仅处理含 `ask.permission` 的对象；r02 第 3 项验证缺少记录时投影为 skipped/unavailable。
- 未降低任何敏感操作阈值；浏览器/Phone/Ubuntu/MCP 仍逐次确认。

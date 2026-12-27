# 16 架构评估与建议

## 1. 当前形态

```
Flutter UI (Dart)
 ├─ BunnyHome / TaskDetail / ApprovalQueue / BrowserDispatch / Diagnostics
 │     ├─ HTTP 127.0.0.1 <token>（BunnyClient）
 │     └─ MethodChannel minimax/bot-runtime、dsh/diagnostics、minimax/bunny-files、dsh/voice
 └─ 本地状态：BunnyBrowser.state、ApprovalLedger(shared)、BunnyLog
           │
Kotlin 宿主 (Android)
 ├─ BotRuntime 隔离进程/Foreground Service、Node FD-VFS SQLite
 ├─ BrowserPage/BunnyBrowser/BrowserLease（WebView 页面与租约）
 ├─ PhoneFlow/PhoneOverlay/BunnyPhoneService（无障碍/截屏/计划）
 └─ DiagnosticsPlugin + BunnyProcessSample（只读进程采样）
           │
Node Runtime (fork 97818b2)
 ├─ bunny-preview.mjs：HTTP 路由、主聊发送控制器、审批队列、历史投影、诊断入口
 ├─ bunny-actions.mjs：工具目录/权限判定（permissionRequired）/执行/派工回执
 ├─ bunny-permissions.mjs：SQLite 持久化权限状态机（pending→claimed→completed/needs_review）
 ├─ bunny-browser.mjs + browserPolicy：owner/route/lease 与题目校验
 ├─ bunny-task-scheduler.mjs：任务 round 状态机、队列/held/版本、恢复
 ├─ bunny-text-executor.mjs / bunny-stream-v3.mjs：模型流与公开错误码
 └─ bunny-runtime-diagnostics.mjs / bunny-schedules.mjs / bunny-context-*
```

## 2. 做得好的部分

1. **持久化审批状态机**：claim 用单条条件 UPDATE 绑定 message/schema/digest/targetVersion/expires，天然防双点、防跨会话、防过期执行；r02/r09 验证一次消费与 needs_review 不可覆盖。
2. **派工回执**：宿主回执与模型自称分离，`confirmedDispatch` 立刻发布，`claims` 过滤否定/定义句；对旧反馈 #23 是结构性修复。
3. **诊断日志**：producer 端封闭词表（不存正文/参数/异常原文），环形容量 96/24/32，事件驱动采样，导出失败隔离；r07 脱敏 5000 回合无泄漏。
4. **生命周期意识**：主聊被覆盖暂停 + epoch 丢弃旧回包、任务详情 hidden/covered、schedules/motion 按 TickerMode/lifecycle 暂停，说明 A 组方向正确。
5. **任务引导 held 机制**：停止/失败不丢用户追加，版本化显式恢复，重复/过期版本拒绝，避免“自动续跑”副作用。

## 3. 结构性问题（本次缺陷的上游原因）

1. **同一授权存在三个状态源**：`preview_browser_route(route)`、`browserLeases` 内存 map、任务 DB 的 route 行 + 运行中 run 的 `browserAllowed/refreshBrowser` 快照。DEF-V4-002/003 都源于 route 判定/传播与 lease 释放之间缺少单一权威策略函数；建议把“用户输入→新 route→是否释放 lease/是否传播”收敛为一个纯函数返回 `{route, propagate, release, reason}`，preview 只执行结果。
2. **审批生命周期跨三层**（卡片 TTL、FIFO、执行回执）：claim 之后卡片 TTL 仍生效造成 DEF-V4-001；建议显式状态 `pending → claimed(queued|running) → executed|denied|needs_review`，TTL 只作用于 pending；queued/running 生命周期由 run/session 控制，停止/关闭统一走 needs_review。
3. **错误码词表多份手写**：Node `bunny-runtime-diagnostics.codes`、`bunny-text-executor.publicChatCode/localCodes`、Flutter `BunnyLog._codes/_actions` 各自维护，DEF-V4-005 即漏项；建议从一份契约 JSON 生成三端白名单并加跨端一致性测试。
4. **轮询/生命周期逻辑按 widget 复制粘贴**：home/task_detail/schedules/motion/mmx 各写一套，mmx 漏接（DEF-V4-004）；建议抽象 `_VisiblePollingMixin`（TickerMode+lifecycle+ModalRoute 当前性+epoch）并统一测试。
5. **派工“成功但回复失败”缺乏显式事件**：trace 只能靠 tool executed + turn failed 推断；建议 dispatch 事件与任务 turn 序号关联（不存正文）。
6. **APK/安装体积缺少可观测基线**：Debug 分发与首启解压/升级残留导致 478MB→831MB；建议 CI 固定输出 APK 分层资产表（lib/assets/runtime/rootfs）并设置阈值回归。

## 4. 建议的演进顺序

P1 修复（DEF-V4-002/003）→ P2 审批队列语义（DEF-V4-001）→ 真机复测（15 清单）→ 诊断/动作白名单契约化（DEF-V4-005）→ 轮询 mixin（DEF-V4-004）→ 体积治理（09）与长期压力补测（14-T11）。每一步都保留“授权最多一次、不重复副作用、不降权限门槛”的不变量测试。

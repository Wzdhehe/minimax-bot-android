# 14 按 Codex 分组的开发任务书

规则：修复必须保持“授权最多消费一次、副作用不重复、过期不执行、不降低敏感操作门槛”；只改列出的产品文件与对应测试，不改 CI/签名/pin/HANDOFF（由总协调统一收尾）。每项完成需贴出原始测试输出与提交 SHA。

## P1/P2 立即修复（按依赖顺序）

### V4-T1（C + D）修复浏览器拒绝解析与传播 — DEF-V4-002（P1）
- 文件：`dsh-go/tooling/android-node-probe/bunny-browser.mjs:201-234`；`dsh-go/tooling/android-node-probe/bunny-preview.mjs:1759-1764`（与 append 处 `:2096` 同步）；测试 `tooling/android-node-probe/test-bunny-browser-v4.mjs` / `test-bunny-dispatch-browser.mjs`，V4 用例在 `tooling/bunny-reliability/v4/tests/r03-browser.test.mjs`。
- 要求：
  1. 先归一化（NFKC/小写），先判 deny 再判 explicit；explicit 不得命中“使用/不希望使用/不要使用/别使用”中的“用…浏览器”子串。
  2. deny 覆盖“不希望/不想/别用/别打开网页/不要打开网页/浏览器别用了/上网搜/仅用 web_search|web_fetch|mmx”等中英表达。
  3. 任何拒绝导致的拒绝态都写 `deny` 并把已有 `interactive` 会话改为 `deny`；preview 释放全部 browser leases。
  4. 保持普通调研默认 `data`、交互或显式才 `interactive` 的既有语义（防止模型把普通查询变浏览器）。
- 验收：`r03` 语言矩阵 ≥30 句全过；新增 preview 级 onStart 测试（替身记录 releaseBrowser）证明拒绝触发释放；既有 `test-bunny-browser-v4`、`test-bunny-dispatch-browser` 通过；不允许以降低 browserQuestion 审批要求换“流畅”。

### V4-T2（C + D）任务追加引导保留既有浏览器路由 — DEF-V4-003（P2）
- 文件：`bunny-browser.mjs:207-222`；`bunny-preview.mjs:2066-2107`；测试同上 + `test-bunny-task-scheduler` 相关或 V3/V4 夹具。
- 要求：已 `interactive` 的 task 在收到非明确 deny 的追加文本（含引用/附件/带“好的，继续”）时保持 interactive 且不释放 lease；明确 deny/停用才 deny+release；主聊每条新消息仍按现有语义重判（主聊普通消息→data 可以保留，但需产品确认并写入测试）。
- 验收：V4 r03 中 DEF-V4-003 用例改为新断言；新增“引用/附件追加不降级”“明确拒绝降级并释放”两用例；任务调度器 33+ 项不回归。

### V4-T3（B + 协调者）审批排队不再按卡片 TTL 作废，失败态可感知 — DEF-V4-001（P2）
- 文件：`bunny-preview.mjs:243-256,417-431,1753`；`dsh-go/app/lib/bunny/bunny_permission_panel.dart:16-79`；测试 `test-bunny-preview-ask.mjs`、V4 `r02-approval.test.mjs`、Flutter `test/bots/bunny_permission_panel_test.dart`（实际文件名以仓库为准）。
- 要求：
  1. claim 成功后排队执行不因原卡片 `expiresAt` 过期而失败；至少给“claim 受理时刻 + 执行窗口”或在队列内不设卡片 TTL。
  2. 若必须终止（停止/关闭/进程退出），使用 `markUncertain(requestId, now, 'approval_queue_expired'|'turn_interrupted')`，不得 `finish('failed')` 冒充执行失败。
  3. Flutter `ApprovalLedger` 区分 `outcome='failed'|'needs_review'`：显示未执行、允许用户以新 requestId 重新请求；不得把 accepted 直接当成功关闭。
  4. 保持 claim 条件更新与“一请求最多一次执行”。
- 验收：V4 `r02` 的 DEF 用例预期改为“仍执行一次且 outcome=executed”；新增停止时排队项=needs_review；Flutter widget 测试；`test-bunny-preview-ask` 通过。

### V4-T4（A）MMX 页 15 秒定时器随可见性/前后台暂停 — DEF-V4-004（P3）
- 文件：`dsh-go/app/lib/bunny/bunny_mmx.dart:84-114`。
- 要求：按 `bunny_schedules.dart:106-121` 的 `_syncTimer` 模式 mix `WidgetsBindingObserver`、didChangeDependencies 读 TickerMode；不可见/非 resumed 取消，恢复重建；dispose removeObserver。
- 验收：新增 Flutter widget 测试（TickerMode=false → timer 为 null；resume+可见重建）；`flutter analyze` 无新增告警。

### V4-T5（协调者）诊断动作白名单加入 diagnostics — DEF-V4-005（P3）
- 文件：`dsh-go/app/lib/bunny/bunny_diagnostics.dart:20-51`；测试 `dsh-go/app/test/bots/bunny_diagnostics_test.dart`。
- 验收：导出后 `requests['diagnostics']` 存在且 `other` 不增加；现有诊断容量/脱敏测试通过。

## P1 真机复测与补齐（发布前）

### V4-T6（A）小米 14 功耗/帧率复测方案
- 用新版诊断导出 `uiProcessSamples`（uptimeMs/cpuMs/thermalStatus/frameStages）与系统耗电页面按 10 分钟窗口记录：空闲、聊天、审批等待、任务运行、后台 5 种状态各一次；记录散热背夹有/无。
- 单独验证 `bunny_home.dart:391-406` 被覆盖/后台暂停、`bunny_schedules/motion` 暂停、`bunny_mmx` 修复后暂停；检查 BackdropFilter 在低端 GPU/高刷屏的 frameStages over 计数。
- 不在 Node 侧推算手机功耗；只提交设备实测数字。

### V4-T7（C）Android WebView 真机场景（Chromium 不能替代）
- 场景：#7 成功率/白屏/断网重试；#8 地址改变画面同步；#9 停止后不出现“操作未确认”卡顿；#10 模型 close_tab 后页面消失且下轮不复活；#11 主聊/任务 × auto/bypass 的自动审批边界（登录/支付/删除绝不自动）；前后台切换、重复打开关闭 10 次后内存/页面数；WebView 缓存清理。
- 每次记录页面状态（URL/加载进度/错误码）与 lease 释放日志；若主聊 bypass 仍弹卡，与产品确认是保留单次确认还是同步设置文案。

### V4-T8（D）聊天/任务真机回归
- #14/#16/#22 错误文案与无原始 JSON/UUID；#21 阶段汇报不消失；#23 任务已创建但模型失败时只显示回执+核对提示、不重复派发；#17 任务审批卡不再埋在历史（审批队列置顶）；#18 held 引导按钮出现在停止/失败后且可恢复一次；Ask 60s 过期与重发；连续双击/允许后退出。
- 后端配合：用假模型复现 SSE 首事件前断流、工具执行后模型失败、`onPermissionOutcome` 与 `markUncertain` 竞争（当前无测试）。

### V4-T9（协调者）诊断日志补齐
- 增加 `approval queued/expired`、`dispatch accepted` 事件（仅枚举/序号，不存正文与 taskId 明文可选短哈希），跨 Flutter/Node 统一 trace 序号；速率字段（requestsPerMinute）；页面加载失败 code 从 WebView 状态映射；更新能力矩阵测试。
- 确认 Kotlin `BunnyProcessSample` 在 API 26–37 上返回值类型经 MethodChannel 可序列化（当前静态未编译）。

## P2/P3 改进与长期项

### V4-T10（协调者）APK 与安装体积（09-APK-SIZE）
- 用 release/profile 构建对比 478,404,645 字节；`unzip -l` 统计 lib/*.so、assets、Node/ICU/Ubuntu 资产；定位 831MB 安装多出约 353MB 的来源；优先“只解压一次/升级清理旧目录/剥离符号”。任何收益先给构建实测字节，再谈 ESTIMATED。

### V4-T11（A/B/C/D 共同）补测清单（本轮未完成）
- 2 小时连续 soak、6 小时分段 soak（沙箱仅完成 30 分钟）；10000/50000 条消息上下文压力；100 次子进程 kill 恢复；任务并发 1/2/4 在真实 Node 宿主（本轮为夹具）；task cancel 后迟到 permission；旧审批并发+停止组合；官方 pin 83d6ef82 逐项 diff 刷新；完整 Flutter/Kotlin/Chromium 套件在有工具链环境复跑并贴原始输出。

## 需总协调决策的产品问题

1. 浏览器“每轮消息授权” vs “任务会话持续授权”：明确语义后再定 DEF-V4-003 最终修复方向。
2. bypass 模式下浏览器是否在主聊也自动确认合规公开请求：当前仅任务侧 `bunnyBrowserAutomatic`；若保留主聊单次确认，应在设置文案与验收中明确。
3. 权限记录保留策略：是否清理 30 天前 completed（保留 needs_review）。

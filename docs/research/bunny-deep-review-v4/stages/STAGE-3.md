# Stage 3 — 权限、浏览器、聊天、Agent、诊断日志专项

- 状态：完成。
- 权限：完整链路与 16 项故障矩阵；r02 5 项用例（1000 次转换、双点/竞争、回执丢失、过期、DEF-V4-001）。
- 浏览器：`browserPolicy/browserQuestion/browserResult` r03 6 项；30 句语言矩阵；关闭 `close_tab` 服务端验证；DEF-V4-002（P1）、DEF-V4-003（P2）。
- 聊天/Agent：`publicChatCode` 封闭词表、派工回执 r01 4 项；任务 held/advance/cancel r04 4 项（真实 scheduler）；V3 33/33 重跑。
- 诊断：r07 3 项（5000 回合、脱敏 10 类、容量、失败保留、重试/首事件/采样）；DEF-V4-005（P3）。
- 既有宿主探测：15 文件 153 项通过；3 文件阻塞（原因见 13）。
- 遗留 UNKNOWN：任务 cancel 后迟到 permission、onPermissionOutcome 与 markUncertain 竞争、主聊 bypass 自动审批、WebView 页面同步。

产出：`05-PERMISSIONS.md`、`06-BROWSER-SEARCH.md`、`07-CHAT-AGENT.md`、`08-DIAGNOSTICS.md`。

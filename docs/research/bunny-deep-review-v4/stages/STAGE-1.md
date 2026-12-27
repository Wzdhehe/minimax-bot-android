# Stage 1 — 基线冻结、仓库地图、ABCD 调用链与高风险初审

- 状态：完成。
- 基线：`feat/t-plugins` @ `9c938a968831e1a01bddbd646b7d60f0009005c0`（2026-12-26T16:57:25Z）；已知联合交付 `098cd397`；其后新增 `8ac1c82cfd`、`9c938a9688`；旧 APK `678a2f631fc3`；V4 起点 `e0703ca`。
- 方法：GitHub 连接器确认提交与 pin；codeload tarball 获取源码并在本地仓库重建历史；只读 worktree 保存 `e0703ca`、`678a2f6` 对照；导出 `preview/actions/perm-browser/host/flutter/kotlin` 分区 diff。
- 环境：Node v22.19.0（非任务书 24.22.3）、Python 3.11.2、git 2.39.5、2 核/5 GiB、无 flutter/dart/java/gh；为宿主测试安装 re2js 依赖（gitignore）。
- 初审高风险点（后续验证/定级）：
  1. 主聊审批 FIFO 与 claim 后 TTL（→ DEF-V4-001）。
  2. browserPolicy 自然语言 deny/explicit 正则与 route/lease 联动（→ DEF-V4-002/003）。
  3. 主聊 onStart 只在 deny 时传播与释放（→ DEF-V4-002）。
  4. 任务 append onUserConstraint 在准入前改写 route 并 append 后 release（→ DEF-V4-003）。
  5. MMX 15s 定时器仅 dispose 取消（→ DEF-V4-004）。
  6. Flutter 诊断白名单与 Node 词表不同步（→ DEF-V4-005）。
  7. Flutter watchFrames/unwatchFrames 守卫一致，未构成泄漏。
- 交接：进入 Stage 2 功耗/内存/生命周期/存储。

产出：`01-BASELINE.md`、`02-ABCD-INTEGRATION.md`（CV 初稿）、`CHECKPOINT.json`。

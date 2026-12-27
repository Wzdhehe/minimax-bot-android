# 13 回归与测试统计

所有数字来自本轮原始输出；失败、跳过、阻塞分开统计。原始日志：`/workspace/review/logs/`（工作副本），压缩后随交付 ZIP 的 `evidence/` 提供；V4 测试日志原件在交付 ZIP 的 `evidence/logs/v4-test-logs/`（仓库内保留 `results/test-runs/summary.json`）。

## 1. 本轮自写 V4 套件（Node 宿主机）

命令：`cd dsh-go/tooling/bunny-reliability/v4 && node run-v4.mjs`
结果：**7 个文件，25 项用例，25 通过，0 失败，0 跳过**（Runner 最终全量跑，见 `results/test-runs/summary.json`）。

| 文件 | 用例数 | 覆盖 | 证据 |
|---|---|---|---|
| r01-model-recovery.test.mjs | 4 | publicChatCode 封闭词表；派工回执 claims/finish/失败/延迟；wake 摘要 | 通过 |
| r02-approval.test.mjs | 5 | 1000 次权限状态转换；双点/允许拒绝竞争；回执丢失/跨会话；过期未决策；**DEF-V4-001 复现** | 通过（含缺陷复现用例） |
| r03-browser.test.mjs | 6 | 路由默认/继承/传播；30 句语言矩阵；**DEF-V4-002/003 复现**；question 校验；browserResult 关闭/禁用/失败 | 通过（含缺陷复现用例） |
| r04-task-control.test.mjs | 4 | stop→held→显式 advance 一次；stale version；cancel 后拒 append；stopped no-op；队列上限 32 与幂等 | 通过 |
| r07-diagnostics.test.mjs | 3 | 5000 回合容量与脱敏；300 健康回合后失败保留；重试/首事件/采样节流 | 通过 |
| r08-concurrency.test.mjs | 2 | 并发 1/2/4 任务完成与句柄回归；50 轮创建/取消 | 通过 |
| r09-storage.test.mjs | 1 | 1000 条落盘权限、重开、recoverInterrupted→needs_review、迟到 finish 拒绝 | 通过 |

## 2. V3 既有行为测试（重跑）

`node --test --test-concurrency=1 dsh-go/tooling/bunny-reliability/v3/tests/t*.mjs` → **33/33 通过，0 失败，0 跳过**（约 2.1 s，Node 22.19）。覆盖上下文压缩、任务总结/复核/返工、追加、失败恢复、模型窗口/思考强度、工具边界、大结果外置、子上下文隔离。证明 V4 改动未破坏上下文与调度引擎基础行为。

## 3. 既有宿主探测脚本（`dsh-go/tooling/android-node-probe/test-*.mjs`）

对 18 个与 B/C/D 与调度相关的脚本逐个运行 `node --test`：

- **15 个文件通过，合计 153 项测试全部通过**：preview-ask 1、permission 1、permission-decisions 1、browser 15、browser-v4 6、dispatch-browser 17、runtime-diagnostics 4、continuity 38、chief-mobile 13、coordinator 7、context-safety 1、timeline 1、phone 29、autonomy 18、model-budget 1。
- **3 个阻塞（不计入通过）**：
  1. `test-bunny-chat.mjs`：不是独立 `node:test` 文件，需以 `process.argv` 传入 SQLite 库、wrapper、构建 bundle 与 phase 的多进程夹具；沙箱缺构建产物。
  2. `test-bunny-assignment.mjs`：脚本首行明确输出 `BLOCKED: Linux SQLite FD addon, wrapper and the pinned official Bunny source are required`。
  3. `test-bunny-store.mjs`：缺 `tooling/model-sdk-probe/node_modules/esbuild`（未安装测试构建依赖）。
- 备注：本轮未运行 Chromium 行为组、Kotlin JVM、Flutter 测试与任何 APK 构建（无工具链）；HANDOFF 中“Flutter 146/146、Node 614/614、Kotlin 21、Chromium 15 组”等数字属于他人声明，本轮未复核，不作为本轮通过数。

## 4. 步骤级复核结论

- 审批/任务/诊断/浏览器策略的核心不变量在本轮可执行范围内成立（见 05/07/08 的矩阵）。
- 发现的 5 项缺陷已在 `11-DEFECTS.md` 给出可复现步骤或完整静态调用链；DEF-V4-002/003 的修复回归已写成 r03 用例，交付后可直接改为新预期。
- 无“加载失败即通过”计数；3 个阻塞文件单独列出。

## 5. 回归风险清单（建议发布前 CI 必跑）

1. V4 `r01–r09` + V3 33 项 + 15 个宿主探测脚本（需补 esbuild / 构建产物）。
2. Flutter `dsh-go/app/test` 全量（尤其 bunny_permission_panel、bunny_browser、bunny_home_state、bunny_diagnostics、bunny_tasks、bunny_ask_card）。
3. Kotlin `PhoneFlowTest`、浏览器/诊断单测（JDK + Gradle）。
4. 在真实工具链环境跑 Chromium 夹具与 Android WebView 真机清单（15）。

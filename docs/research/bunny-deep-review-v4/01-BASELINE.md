# 01 基线、环境与证据边界

## 1. 基线冻结

| 项 | 值 |
|---|---|
| 仓库 | https://github.com/Wzdhehe/minimax-bot-android（public） |
| 分支 | `feat/t-plugins` |
| 实际 HEAD | `9c938a968831e1a01bddbd646b7d60f0009005c0` |
| HEAD 提交时间 | 2026-12-26T16:57:25Z（`Bound Skydive phone searches and verify terminal assertions after conditional steps`） |
| 本地工作树 | `/workspace/review/repo`，跟踪文件干净；仅新增本轮两个允许目录与 gitignore 的 node_modules |
| 主分支 | `main = e32fbd7383cd9bdc268aa7df2ec9150e8bc4e48e`（未动） |
| 已知联合交付 | `098cd3970f2663725970a14d1be0aa05422751b8` |
| 其后新增 | `8ac1c82cfd`（长按/水平滚动）、`9c938a9688`（Skydive 搜索上限与条件步骤终态断言） |
| 用户真机 APK | `678a2f631fc315f32f5b8d75d2788c0c080f8e4f`（Bunny Preview 1.0.9，ARM64） |
| V4 起点 | `e0703ca59f6ea711b016137ff623645ef81c9481`（只读 worktree `/workspace/review/wt-old`） |
| 上游 pin | `dsh-go/runtime/minimax-bot-host/upstream-runtime-pin.mjs:35` = `97818b2890b4acae1c6bd1200a226ff506680628` |
| 官方参考 | `MiniMax-AI/minimax-code@83d6ef829e74471eef2ab0adfac9fad361c71967`（本轮未重新拉取全文，见 10） |

提交顺序（自旧到新）：`c433611` → `e3733ff` → `c698a4c` → `67ea14f` → `fbac85f` → `098cd39` → `8ac1c82` → `9c938a9`。所有缺陷行号以 `9c938a9` 为准。

## 2. 沙箱环境（实际探测）

| 项 | 实际值 | 任务书期望 | 影响 |
|---|---|---|---|
| Node | **v22.19.0**（内置 `node:sqlite` Experimental） | 24.22.3 | 宿主测试可运行；Node 24 特有行为未覆盖 |
| CPU / 内存 | 2 核 / 5 GiB | — | 基准仅代表该沙箱；soak 单进程 |
| 工作区 | 500G 挂载，平台配额 5 GB | — | 大文件已按需清理 |
| Python / git | 3.11.2 / 2.39.5 | — | 仅辅助分析 |
| Chromium / ffmpeg | 存在 | 可选 | 本轮未运行真实 Chromium 行为组 |
| Flutter / Dart | **不存在** | 需要 | Flutter 测试无法运行 → BLOCKED |
| Java / Kotlin / Android SDK / Gradle | **不存在** | 需要 | Kotlin 与构建无法运行 → BLOCKED |
| gh CLI | 不存在 | 可用连接器 | 提交与文件读取使用 GitHub 连接器 / codeload |

源码获取：`git fetch` 在本沙箱多次 TLS 失败，改用 `codeload.github.com` tarball（349,145,487 字节）解压后与已有 git 对象包重建索引。仓库完整历史（含 `e0703ca`、`678a2f6`）可离线访问，已建只读 worktree 对照。

## 3. 测试依赖

既有产品宿主模块 `bunny-actions.mjs` 经 `bunny-file-tools.mjs` 导入 `tooling/mobile-runtime-bundle/node_modules/re2js`。本轮在 `tooling/mobile-runtime-bundle` 执行 `npm install --no-save re2js@2.11.0`（共安装 284 包，约 1 分钟，`node_modules` 被 .gitignore 忽略，不进入补丁与 ZIP）。安装后 `bunny-preview.mjs`、`bunny-actions.mjs`、`bunny-permissions.mjs` 均可独立导入。复现步骤见 README。

## 4. 审查范围与方法

- 静态：逐文件阅读 Flutter `dsh-go/app/lib/bunny/`、Kotlin `dsh-go/app/android/app/src/main/kotlin/.../bot|diagnostics/`、Node `tooling/android-node-probe/` 与 `runtime/minimax-bot-host/` 的关键调用链，重点在共享文件上下游而非 diff 本身。
- 动态：在 `dsh-go/tooling/bunny-reliability/v4/` 编写 7 个测试文件 25 项用例，全部直接导入产品模块；在 V3 调度器夹具上验证 `holdAppends/queuedHeld/interrupt`；在内存/文件 SQLite 上验证权限记录；30 分钟真实时长 soak。
- 不做的声明：没有手机、没有 APK 文件、没有 Flutter/Kotlin 编译器、没有真实模型；不把 Node 宿主机 CPU/RSS 换算成手机功耗，不把 Chromium 或宿主测试当作 Android WebView 验收。

## 5. 统计口径

- 测试分三类：通过 / 失败 / 阻塞；阻塞不计入通过。
- 体积/性能标注 `MEASURED`（本轮沙箱实测）、`DERIVED`（由代码/配置推导）、`ESTIMATED`、`UNKNOWN`、以及 `MEASURED BY OTHERS`（HANDOFF 或用户报告）。
- 证据等级：`CONFIRMED` / `STATIC_CONFIRMED` / `LIKELY` / `UNKNOWN` / `DESIGN` / `FIXED`。

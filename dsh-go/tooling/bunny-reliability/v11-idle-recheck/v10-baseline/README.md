# V11 idle/resource 插件基准工具（V10 基线）

独立 QA 研究与测量工具，基线为 `fix/v10-combined @ 42fed1c6c0fb38e545a06926d76c25b0d4a9c5af`。不修改产品代码、原有测试、依赖或构建；不提交生成物、`node_modules`、缓存或用户数据。完整报告见 [docs/research/v11-idle/README.md](../../../docs/research/v11-idle/README.md)。

**状态：仅 V10 基线测量。尚未收到 V11 集成 SHA，未验证 V11。** 所有指标来自 Windows 宿主上的 Node 子进程与 `flutter_tester`，不能换算为 Android 手机功耗或帧率。

## 文件与职责

| 文件 | 职责 |
|---|---|
| `posix-path-hook.mjs` | 仅 Windows 宿主的 Node ESM `--import` shim：只把 `mobile.generated.mjs` 的 ESM `node:path` 导入换成 `path.posix`，不改生成文件字节，不得用于 Android 构建。用于绕开宿主 memfs POSIX 路径与 `path.sep` 不一致造成的 `INVALID_SKILL`。 |
| `node-fixtures.mjs` | 生成合成插件 ZIP 与市场目录页（`fflate` 来自 bunny-plugins 的依赖），通过真实 `mobile.generated.mjs` 安装/启用并写入 `marketPage` 缓存。 |
| `node-store-child.mjs` | 独立 Node 子进程，模式 `prepare` / `measure` / `idle` / `cycles` / `limit`。阻断并计数 `fetch`/`http`/`https`/`net`，计数解压/压缩/哈希/`JSON.parse`，用 PowerShell 读取目标 PID 的 CPU/RSS/私有字节/句柄与整机 LoadPercentage。 |
| `node-store-run.mjs` | 按 fixture 启动独立子进程；0/100 运行真实 60 秒 idle；`cycles` 使用 `--expose-gc` 并显式 GC；聚合 `results/node-results.json`，末尾清理临时 SQLite 数据库。 |
| `flutter/plugin_idle_test.dart` | Preview 控件测试（外部路径运行）。自定义 `_Frames` 统计去重后的 `scheduleFrame`，`Recorder` 统计 rebuild/paint 与真实耗时，Zone `_TimerTracker` 统计 Timer，`FakeHost` + mock MethodChannel 提供合成插件/账号/MCP/Ubuntu 响应。使用真实 `mobileMarket(MobileAdmin(...))` 与真实 `BunnyHome` 入口。 |
| `flutter-idle-run.mjs` | 每个 fixture 启动独立的 `flutter test` 进程；N=0/100 设置 `V11_REAL_IDLE=1`；聚合单组 JSON 与 `results/flutter-results.json`。 |
| `results/*.json` | 脱敏原始结果、样本、环境与噪声记录。 |

所有 fixture 名称、描述、服务地址均为合成值（`cat*/sample*/item*`、`https://example.invalid/mcp`），不含凭据、真实账号、真实模型或用户数据。测试不访问外部网络；Node 子进程对全局网络入口直接阻断，任何尝试都会抛 `V11_NETWORK_BLOCKED`。Flutter 测试不发起网络请求，但未在 OS/socket 层做全局网络拦截（见报告边界）。

## Fixture 映射与产品上限

产品 store 的已安装记录总量上限是 128 条（`dsh-go/tooling/bunny-plugins/mobile.mjs:192-200`，含内置记录，实测安装第 128 条时报 `LIMIT`，即用户插件最多 127 个）；单页市场目录最多 50 项（`market-cache.mjs:5`），客户端最多合并 20 页（`market_page.dart:176`）。因此“1000 项”用 20 个包 × 50 技能（以及 20 页目录）表示，而不是 1000 个已安装插件：

| N（项/技能数） | 包数 | 每包技能数 | 合成 ZIP 总字节 | 预先写入目录页 | Flutter FakeHost 已安装行 |
|---:|---:|---:|---:|---:|---:|
| 0 | 0 | 0 | 0 | 0 | 0 |
| 10 | 1 | 10 | 4,204 | 1 | 1 |
| 100 | 2 | 50 | 39,275 | 2 | 2 |
| 1000 | 20 | 50 | 393,640 | 20 | 20 |

Flutter FakeHost 的目录页固定每页 50 项（N=0/10/100/1000 共 0/1/2/20 页），已安装包第一行 `scriptCount=1`，其余为 0；因此 N>0 时 `MobileAdmin.list()` 会查询一次 `bunny/ubuntu.status`，N=0 不会。MCP 服务行在所有 fixture 中返回 N 个合成服务（N=0 为空）；已安装行的 `servers` 为空，故 `MobileAdmin.list()` 的远程 MCP 合并分支（`mobile_bridge.dart:36-50`）没有被动态触发，属静态观察。

## 环境与前置

- 工作树：`D:/mbotapp-qa-v11-idle`，分支 `qa/v11-idle`，基线 `42fed1c6c0fb38e545a06926d76c25b0d4a9c5af`。
- 宿主：Windows 11 10.0.26300 x64；Node `v24.14.0`；Flutter `3.47.9` / Dart `3.13.7`（`D:/toolchains/flutter`）；测试字体 `D:/toolchains/test-fonts`。
- 上游 pin：MiniMax-AI/minimax-code `83d6ef829e74471eef2ab0adfac9fad361c71967`（`D:/tmp/v11-reference/official`），mcode-webui `78ff70e617f6a778b799f2759d4b362de9fa512f`（`D:/tmp/v11-reference/webui`）。
- 依赖缓存放 D 盘；本任务未在 C 盘留下持久依赖。生成的 `mobile.generated.mjs` 等为 gitignore 产物，不提交；本次生成物 sha256 为 `037fe4ce33974cf2bb85ba062ad9e2918cf9af1f8ef99806fd01b35c6e58a2f9`（记录在 `results/node-results.json` 的 `meta.generatedSha256`）。

生成本地 Node bundle（在独立工作树中）：

```powershell
cd D:/mbotapp-qa-v11-idle/dsh-go/tooling/bunny-plugins
npm ci --ignore-scripts --cache D:/tmp/v11-idle/npm-cache
$env:OFFICIAL='D:/tmp/v11-reference/official'
$env:WEBUI='D:/tmp/v11-reference/webui'
node build.mjs
cd ../mobile-runtime-bundle
npm ci --ignore-scripts --cache D:/tmp/v11-idle/npm-cache
```

Flutter 离线 pub 缓存：`PUB_CACHE=D:\android-setup\pub-cache`。本机执行离线 `flutter pub get --offline` 时曾出现 `pubspec.lock`（离线 `test_api 0.7.12` 与锁文件 `0.7.14` 差异）和 `lib/l10n/gen/app_localizations.dart` 改动，已用 `git checkout --` 还原并确认工作树干净。这是与 V10 A 文档一致的离线环境差异；不要提交这些文件，复跑前先检查 `git status --short`。

## 精确命令

### 1. V10 基线回归

```powershell
# Node：Windows 无 shim 会因宿主 path.sep/memfs 差异失败（27 pass / 45 fail）
cd D:/mbotapp-qa-v11-idle/dsh-go/tooling/bunny-plugins
$env:NODE_OPTIONS=$null
node --test --test-reporter=spec mobile.test.mjs test.mjs store-v10.test.mjs

# Node：加载本工具的 Windows 宿主 shim 后 72/72
$env:NODE_OPTIONS='--import file:///D:/mbotapp-qa-v11-idle/dsh-go/tooling/bunny-reliability/v11-idle/posix-path-hook.mjs'
node --test --test-reporter=spec mobile.test.mjs test.mjs store-v10.test.mjs
$env:NODE_OPTIONS=$null

# Flutter V10 回归（独立工作树 dsh-go/app 下）
cd D:/mbotapp-qa-v11-idle/dsh-go/app
$env:DSH_TEST_FONT_DIR='D:/toolchains/test-fonts'
& 'D:/toolchains/flutter/bin/flutter.bat' test --no-pub -r expanded --concurrency=3 `
  --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true `
  test/plugin_compat test/bots/bunny_skill_market_test.dart `
  test/bots/bunny_v8_wiring_test.dart test/bots/bunny_v9_render_idle_test.dart `
  test/bots/bunny_v9_idle_test.dart test/bots/bunny_v8_performance_test.dart
```

在 Linux/macOS 上不需要 `posix-path-hook.mjs`，不要设置 `NODE_OPTIONS` 的 Windows 绝对路径。

### 2. Node 基准（约 2.5–3 分钟，含两次 60 秒真实静置）

```powershell
$env:V11_GIT_SHA='42fed1c6c0fb38e545a06926d76c25b0d4a9c5af'
node D:/mbotapp-qa-v11-idle/dsh-go/tooling/bunny-reliability/v11-idle/node-store-run.mjs `
  --out D:/mbotapp-qa-v11-idle/dsh-go/tooling/bunny-reliability/v11-idle/results `
  --tmp D:/tmp/v11-idle
```

Runner 在 Windows 上自动给子进程设置 `NODE_OPTIONS=--import <本目录>/posix-path-hook.mjs`；临时 SQLite 在结束时清理。`results/node-results.json` 记录每次子进程退出码、编译摘要、样本与环境噪声。

### 3. Flutter Preview 基准（每 fixture 独立 flutter test 进程；N=0/100 自动真实 60 秒静置）

```powershell
node D:/mbotapp-qa-v11-idle/dsh-go/tooling/bunny-reliability/v11-idle/flutter-idle-run.mjs `
  --out D:/mbotapp-qa-v11-idle/dsh-go/tooling/bunny-reliability/v11-idle/results `
  --app D:/mbotapp-qa-v11-idle/dsh-go/app `
  --flutter D:/toolchains/flutter/bin/flutter.bat `
  --fonts D:/toolchains/test-fonts
```

单组手动运行（以 N=0 为例；输出路径在仓库外）：

```powershell
cd D:/mbotapp-qa-v11-idle/dsh-go/app
$env:DSH_TEST_FONT_DIR='D:/toolchains/test-fonts'
$env:V11_N='0'
$env:V11_IDLE_OUT='D:/tmp/v11-idle/out/flutter-0.json'
$env:V11_REAL_IDLE='1'
& 'D:/toolchains/flutter/bin/flutter.bat' test --no-pub -r expanded `
  --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true `
  ../tooling/bunny-reliability/v11-idle/flutter/plugin_idle_test.dart
```

外部测试文件不会加载 app 的 `test/flutter_test_config.dart`，因此测试在 `setUpAll` 中手动加载测试字体并设置 `PetSheets.enabled=false`、`QuietPerformanceChannel`、`AppLocale.zhCN`。测试通过相对路径导入 app 的既有测试支持（只复用，不修改原测试文件）。

### 4. 静态分析

`dart analyze` 对包外文件不会解析 `dsh-go/app/.dart_tool/package_config.json`，直接分析会报 import 找不到。本次将新测试文件临时复制到 `dsh-go/app/test/`、把三个相对测试支持导入改为包内路径，执行：

```powershell
cd D:/mbotapp-qa-v11-idle/dsh-go/app
& 'D:/toolchains/flutter/bin/dart.bat' analyze test/.v11_idle_probe_test.dart
```

结果为 0 error / 0 warning，仅有 28 条 info（`prefer_interpolation_to_compose_strings`，来自新测试文件；另 1 条临时文件名风格提示）并退出 0。临时副本已删除，未改动任何现有测试。

## 测量口径与已知陷阱

- **Node 子进程隔离**：每个 fixture 的 `prepare`/`measure`/`cycles`（以及 N=0/100 的 `idle`）都是独立 `node` 进程；`cycles` 加 `--expose-gc` 并在首尾显式 GC。RSS 用 `process.memoryUsage().rss`；OS CPU/RSS/句柄与整机负载通过 PowerShell `Get-Process -Id <pid>` / `Win32_Processor.LoadPercentage` 采样，只查目标 PID 与整机负载，不采集其他应用详情。
- **网络阻断**：Node 子进程重写 `globalThis.fetch`、`http.request`、`https.request`、`net.connect`，每次调用计数后抛 `V11_NETWORK_BLOCKED`；同时代理 `zlib.inflateRawSync`/`deflateRawSync`、`crypto.createHash`、`JSON.parse` 计数。
- **计时窗口与噪声**：
  - `coldInit` 是首次 `await mobilePlugins(db)`（`first`）加 5 次重复打开关闭；中位数/尾值按 n=6 汇总（p95 在 n=6 时等于最大值）。
  - `first_*` 是首次未预热调用。**注意**：子进程在 `openStore` 的 6 次初始化期间未重置计数器，所以 `first_list` 的 `opCounters` 包含这 6 次初始化累计，不能把 6000 次 deflate 当作首次 `list` 单独成本；其比例用于证实冷启动扫描随技能线性增长。稳态、`view`、`market_read`、`market_write` 计数器是在预热后重置的。
  - Node `idle` 的 `elapsedMs` 是真实墙钟 60 秒；产品请求通过包装 `m.request` 计数，产品 Timer 通过保存的真实 `setTimeout/setInterval/setImmediate` 原语包装后计数（30 秒与 mid 快照使用保存的原语）。`countersDuringIdle.jsonParse=1` 来自窗口起始时的 `osSnapshot()` PowerShell JSON 解析（harness 噪声，不是 store 请求）；mid 的 `activeResources` 出现 `Timeout` 是 harness 的 30 秒定时器，首尾只有 `PipeWrap`×2，产品 timers created/active 为 0。
  - Node 未直接统计 OS 层文件读取次数；“目录读取”以 store 请求次数与解压/哈希/解析计数表示。Guest 启动不在 Node 范围。
- **Flutter Preview 口径**：
  - 单组测试进程 420×870 逻辑像素、DPR=1；真实 `mobileMarket(MobileAdmin(host.call))`，FakeHost 仅模拟 `minimax/bot-settings` 与 `bunny/ubuntu` 两个 MethodChannel。
  - `frames` 是 `scheduleFrame()` 从无挂起到有挂起帧的去重请求计数；`builds`/`paints` 是 `debugOnRebuildDirtyWidget`/`debugOnProfilePaint` 计数（仅 debug 模式测试钩子）；`ms` 是测试体 `Stopwatch` 真实墙钟，包含测试绑定 pump/settle 开销，不是设备 UI 线程帧耗时。`flutter_tester` 无真实 vsync/GPU，不能用来声称手机帧率或功耗。
  - startup/scroll/tabs/back 测试均先跑 1 次预热再记录（startup/scroll/back 丢弃第 1 次取 7 次；tabs 丢弃第 1 轮取 5 轮；30 次进入退出先做 1 次预热再记录 30 次）。`real_entry` 和 idle 为单次补充测量，未做重复统计。startup 的 cold 列仅记录该测试进程第 1 次，N=0 还承担首次 flutter test 编译/缓存建立，不能与后续 fixture 的 cold 直接比较；稳态列才是可比的预热后指标。
  - Flutter 60 秒静置分两段：**虚拟时钟** `600 × pump(100ms)`（不耗时 60 秒墙钟），统计帧/重建/Timer/宿主调用与进程 OS 增量；**真实墙钟** 仅在 N=0/100 用 `tester.runAsync(Future.delayed(60s))` 等 60 秒，期间不推进虚拟时钟、不 pump 帧，用于观察 OS CPU/RSS/句柄空闲。两者语义不同，不能混称为“设备上静置 60 秒”。
  - Flutter 测试未在 `HttpClient`/OS socket 层全局拦截网络；网络尝试证据来自 FakeHost 通道计数与代码路径（无网络客户端）。Guest 启动计数通过 mock `bunny/ubuntu` 通道观察：只出现 `status`（且只在 `MobileAdmin.list()` 发现已安装包有脚本时），未出现 `start` 或其他启动 op，未真正启动 Guest。
  - 30 次进入退出在同一个 `flutter_tester` 进程中用 Navigator push/pop 市场路由（+`pumpAndSettle`），不是每次重新打开真实 `BunnyHome`；RSS 是 `ProcessInfo.currentRss`，未显式结束 Dart VM/GC。观测到 RSS 单调增长（+40.27 到 +96.52 MiB），而句柄/帧调度回落；不能仅据此断言内存泄漏，需真机 Profile/VMService 或强制 GC 复验。
- **其他噪声**：宿主有并行会话与 git 工作树，未绑定 CPU/隔离核心；`sysLoad`（整机 LoadPercentage）在每次子进程/runner 前后及 Flutter idle 的 OS 快照中记录，范围约 0–84，波动明显。它不归属目标进程，只用于说明绝对计时的噪声边界。

## 结果文件（基线 42fed1c6）

| 文件 | 内容 | SHA256 |
|---|---|---|
| `results/node-results.json` | Node 4 fixture × prepare/measure/cycles、N=0/100 idle、limit、meta、warnings | `55C606BC6047AB3CF475218D04CDD428392721CF7F677E2A9A5BE128BFC3D1A2` |
| `results/flutter-results.json` | 4 个 flutter test 进程退出码/耗时/tail/嵌入结果/噪声 | `217CC7F074DBDF39DE5C9B635B4BE3C0CB02EBA0D385AAD6C175221C0248A239` |
| `results/flutter-0.json` | N=0 Preview 全量样本 | `FB7CBE27F82B84D4CB42B0947B33E4DD9F3BF047A6CBB4F3CBEF27FDA3D5F171` |
| `results/flutter-10.json` | N=10 Preview 全量样本 | `3BA4DD440E224ACDAB55475060465722C367D6E26EE2ACB2547096C6AA4881F6` |
| `results/flutter-100.json` | N=100 Preview 全量样本 | `129A725CBF3554D6781093FD36576D7233349715E55B32919C3504F9D2D33C0B` |
| `results/flutter-1000.json` | N=1000 Preview 全量样本 | `0342EDE7F0E56F3161B4F33F5A16BF11DC39DBA72497887099A12A7673EB1936` |

## 已知边界与待办

- **尚未收到 V11 集成 SHA**；收到后请用同一工具链重跑两套基准和基线回归，在报告中更新基线 SHA 与结果，不要沿用本 V10 结论声称 V11 已验证。
- 未接手机、未打 APK、未跑真实 Guest/Release/Profile/DevTools/功耗/帧率；未访问真实账号/OAuth/MCP/付费模型/生产服务；未跑 Linux 复跑、全仓测试、CI/KVM/Python/JVM 套件。
- Flutter 的 1000 场景滚动场景只触发第二页加载，未穷尽 20 页；MCP servers 合并分支未动态触发；Flutter 全局网络/socket 与 OS 文件读取未直接插桩；N=10/1000 的 idle 用例按设计提前返回。

# V11 插件空闲与资源开销复验工具

本目录是 `docs/research/v11-idle-recheck/README.md` 的配套可复现工具与原始结果。用于在独立工作树 `qa/v11-idle-recheck` 上对基线 `fix/v11-combined @ 685b0a634403a460a514de7533bb7d2e2426abcb` 做合成数据复验；**不修改产品代码、原有测试、依赖、构建、上游 pin、CI 或签名**。只使用本地合成数据、临时 SQLite、模拟传输和假模型，不访问真实账号/网络服务，不连接手机、不打 APK。

## 目录内容

| 路径 | 作用 |
|---|---|
| `node-fixtures.mjs` | 合成数据定义：N=0/10/100/1000；100=2 包×50 技能，1000=20 包×50 技能+20 目录页（并非 1000 个已安装插件；真实安装上限为 127 个用户插件/128 条记录，单页 ≤50，客户端 ≤20 页） |
| `node-store-child.mjs` | Node 独立子进程入口，模式：prepare / measure / cycles / composer / idle / limit；统计进程 CPU、RSS、句柄、DB ops、zlib/hash/JSON 计数和 Product timers |
| `node-store-run.mjs` | 启动 4 档各自独立子进程（23 个子进程合计，含 0/100 两档 60s idle 与 limit 探针），聚合写 `results/node-results.json`，结束后删除临时 SQLite |
| `posix-path-hook.mjs` | 仅 Windows 测试器：把 `mobile.generated.mjs` 的 `node:path` 导入重定向到 `path.posix`，规避 bundle 内 memfs POSIX 路径与 Windows `path.sep` 的测试差异；不修改生成物，不是产品补丁，Android/Linux 不需要 |
| `flutter-idle-run.mjs` | 四档各起独立 `flutter test` 进程跑 `flutter/plugin_idle_test.dart`，写 `results/flutter-{0,10,100,1000}.json` 与 `flutter-results.json`；0/100 档额外做真实 60s 静置 |
| `flutter/plugin_idle_test.dart` | Preview 控件/帧调度基准：cache-first 启动、显式 live 启动、滚动、标签、返回、后台/销毁、虚拟 60s、可选真实 60s、真实 BunnyHome 入口、30 次进出；同时导出 `FakeHost`、`Recorder` 等供内存/composer 测试复用 |
| `flutter/v11_composer_test.dart` | V11 新功能与资源测试：500 次目录读取、30 次进出+后台、BunnyHome 加号/技能/插件/斜杠/连续搜索/取消/重选/发送前校验、后台保留选择；由 `V11_COMPOSER_OUT` 指定结果文件 |
| `flutter-memory-run.mjs` | 四档各起独立 `flutter test --enable-vmservice --concurrency=1` 进程跑 100 次进出内存专项，写 `results/memory-{n}.json` 与 `memory-results.json` |
| `flutter/v11_memory_test.dart` | VM Service 主动 GC、allocation profile、`HeapSnapshotGraph` 堆快照、对象存活与 retaining path；使用固定的 GC→fake-async pump→GC 测量协议 |
| `prototypes/node-prototype-run.mjs` | 独立 Node 原型：启动元数据缓存/延迟解包、composer 目录投影缓存、market cache 写入预编译语句；写 `results/prototype-node-results.json` |
| `prototypes/market-cache-fast.mjs` | market cache 写入原型的独立实现，仅被原型 runner 引用 |
| `flutter/v11_prototype_test.dart` | 连接器页全量构建原型：产品 `ListView(children:)` vs 原型 `ListView.builder`；由 `V11_PROTOTYPE_OUT` 指定结果文件 |
| `summarize-results.mjs` | 读取 `results/` 与 `v10-baseline/results/` 生成 `results/summary.json` 并打印 Node 对照摘要 |
| `v10-baseline/` | 旧 V10 任务的方法、脚本与原始结果原样副本；仅作对照与追溯，不要覆盖或当作 V11 运行入口。复制后已与旧工作树逐文件核对 SHA256 |
| `results/` | 本次 V11 全部合成原始结果（见下方清单）；无真实用户数据、无 VM Service URI/token、无凭据 |

`results/` 文件说明：

- `node-results.json`：V11 Node 四档全部子进程结果 + limit 探针 + warnings（预期 `[]`）。
- `flutter-results.json` / `flutter-{0,10,100,1000}.json`：V11 Preview 基准主结果。
- `flutter-10-run1-slow.json`：N=10 首次完整运行异常慢的原始结果（保留，不混入主表中位数）。
- `flutter-0-recheck-ee30.json` / `flutter-0-recheck-real-entry.json`：N=0 两个偏慢用例的独立进程定向复测（ee30 回到 91.7ms；real_entry 仍 545.6ms，未解释）。
- `composer-results.json`：V11 新功能与资源结果（500 读取、30 进出/后台、BunnyHome 流程/后台）。
- `memory-results.json` / `memory-{0,10,100,1000}.json`：100 次进出内存专项原始快照与 6 个断点。`diagnostics-gc-boundary.json`：正式测试前验证 GC 边界假象的脱敏诊断证据（临时探针文件已删除）。
- `prototype-node-results.json` / `prototype-flutter-results.json`：四个独立原型结果。
- `summary.json`：汇总索引；`rawFiles` 列出生成时 `results/` 下全部 JSON。新增复测 JSON 不会自动被 `summarize-results.mjs` 纳入计算，但文件仍在 `results/` 作为证据。

## 运行前置与命令

工作树：`D:/mbotapp-qa-v11-idle-recheck`；Flutter 在 `D:/toolchains/flutter/bin/flutter.bat`，测试字体 `D:/toolchains/test-fonts`，pub 缓存放 D 盘（`PUB_CACHE=D:/android-setup/pub-cache`）。`mobile.generated.mjs` 必须由 `bunny-plugins/build.mjs` 生成且不提交；本次生成物 SHA256 为 `d5106f9c4d9d8a8eec390dfb9b9261dce98566ff78becdd5f2f5b10388742915`。

```powershell
# Node 回归（85/85）
Set-Location 'D:/mbotapp-qa-v11-idle-recheck/dsh-go/tooling/bunny-plugins'
$env:NODE_OPTIONS='--import file:///D:/mbotapp-qa-v11-idle-recheck/dsh-go/tooling/bunny-reliability/v11-idle-recheck/posix-path-hook.mjs'
node --test --test-reporter=spec mobile.test.mjs test.mjs store-v10.test.mjs store-v11.test.mjs

# Node 基准 + 原型
$tool = 'D:/mbotapp-qa-v11-idle-recheck/dsh-go/tooling/bunny-reliability/v11-idle-recheck'
$env:V11_GIT_SHA = '685b0a634403a460a514de7533bb7d2e2426abcb'
node "$tool/node-store-run.mjs" --out "$tool/results" --tmp 'D:/tmp/v11-idle'
node "$tool/prototypes/node-prototype-run.mjs"

# Flutter Preview 基准（四档独立进程）
$env:PUB_CACHE = 'D:/android-setup/pub-cache'
node "$tool/flutter-idle-run.mjs" --out "$tool/results" --app 'D:/mbotapp-qa-v11-idle-recheck/dsh-go/app' --flutter 'D:/toolchains/flutter/bin/flutter.bat' --fonts 'D:/toolchains/test-fonts'

# V11 composer 测试（从 app 目录运行相对路径）
Set-Location 'D:/mbotapp-qa-v11-idle-recheck/dsh-go/app'
$env:DSH_TEST_FONT_DIR = 'D:/toolchains/test-fonts'
$env:V11_COMPOSER_OUT = "$tool/results/composer-results.json"
& 'D:/toolchains/flutter/bin/flutter.bat' test --no-pub -r expanded --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true ../tooling/bunny-reliability/v11-idle-recheck/flutter/v11_composer_test.dart

# 100 次内存专项
node "$tool/flutter-memory-run.mjs" --out "$tool/results" --app 'D:/mbotapp-qa-v11-idle-recheck/dsh-go/app' --flutter 'D:/toolchains/flutter/bin/flutter.bat' --fonts 'D:/toolchains/test-fonts'

# 连接器原型
$env:V11_PROTOTYPE_OUT = "$tool/results/prototype-flutter-results.json"
& 'D:/toolchains/flutter/bin/flutter.bat' test --no-pub -r expanded --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true ../tooling/bunny-reliability/v11-idle-recheck/flutter/v11_prototype_test.dart

# 重新生成 summary.json
node "$tool/summarize-results.mjs"
```

说明：`$tool` 在 `Set-Location` 到 app 后仍作为 PowerShell 变量可用；若新开终端需重新定义。`node-store-run.mjs` 自己给子进程设置 Windows hook，不依赖外层 `NODE_OPTIONS`；`node-prototype-run.mjs` 内部固定写 `results/prototype-node-results.json` 并使用 `D:/tmp/v11-idle` 临时域。`flutter-memory-run.mjs` 可用 `--fixtures 0,100` 只跑部分档。

## 口径、陷阱与清理

- **单位和样本**：耗时 ms；内存 MiB；Node 稳态 n=7（market_write n=5）、冷启动 n=6；Flutter startup/scroll/back 预热后 n=7、tabs n=5；idle/real_entry 为单次补充。不要合并冷启动与稳态，也不要把 `flutter_tester` debug Preview 指标外推为 Android FPS/jank/功耗。
- **V11 vs V10 路径**：V11 `localFirst=true` 首开 cache-first；legacy workload 在 cache-miss 后显式点击联网，多一次 `marketPage` 请求（hostDelta `marketPage:3` vs V10 `:2`）。V10 结果来自 `v10-baseline/results`，不是本次重新执行 V10。
- **内存测量协议**：必须在 `t.runAsync` 内 GC×2 → 回到 fake-async `t.pump(50ms)` → `t.runAsync` 内 GC×3 后采样；若在单个 `runAsync` 挂起期间读取，已 pop 的页面树会因 fake-async 过渡/动画监听器仍可达（20 个 `_Market` 等），这是测试测量假象，不是应用泄漏。证据在 `results/diagnostics-gc-boundary.json`。`null` 计数字段表示该 allocation profile 未含该类（0），`_Timer` 4 是框架基线。
- **VM Service 敏感值**：`v11_memory_test.dart` 只使用本地 VM Service URI 连接自身测试 isolate；绝不把 URI/token 写入结果 JSON 或日志。查看输出时仍请勿把原始 VM Service URI 贴到聊天或提交。
- **Android 默认平台**：`flutter test` 下 `defaultTargetPlatform` 默认为 android，`composer_picker.dart` 的 `_scope` 会调用本地平台通道 `accountCall('status')`；测试中每次目录读取 2 次（前后 epoch 校验），是本地 mock 通道，不是网络或真实账号。
- **Windows 路径差异**：Node 回归在 Windows 下必须带 `posix-path-hook.mjs`（否则 bundle 内 memfs POSIX 路径触发 `INVALID_SKILL`，是旧 V10 已知宿主测试差异）；不要把这个 hook 带入产品。
- **临时物清理**：`node-store-run.mjs` 结束会删除其临时 SQLite；`D:/tmp/v11-idle` 与 npm 缓存 `D:/tmp/v11-idle/npm-cache` 是本次任务临时目录，可在结果归档并提交后整体删除。不要删除 `results/`、`v10-baseline/` 或旧工作树 `D:/mbotapp-qa-v11-idle`。
- **Git 范围**：只暂存本目录与 `docs/research/v11-idle-recheck/`；不要把 `node_modules`、生成物 `mobile.generated.mjs`、SQLite 临时文件或产品改动加入提交。

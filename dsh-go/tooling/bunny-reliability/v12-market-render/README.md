# V12 插件市场渲染基准工具与原始结果

本目录是 [V12 插件市场渲染报告](../../../../docs/research/v12-market-render/README.md) 的配套可复现工具与原始结果。用于在独立工作树 `D:/mbotapp-v12-market-render` 的分支 `fix/v12-market-render` 上，对基线 `165bf1b2aa9be35ca5f83339a570745ded50fc7a` 与本次优化做同环境前后对照；只使用合成数据、内存宿主替身和模拟插件目录，不访问真实账号、网络服务、手机或付费模型，不修改依赖、构建、CI、签名或上游 pin。

**指标边界**：全部动态数据来自 Windows `flutter_tester` debug Preview 的控件/帧/调用计数与单进程内存观测，不等于 Android 真机 FPS、jank、RAM 或功耗结论。

## 目录内容

| 路径 | 作用 |
|---|---|
| `run-bench.mjs` | 每档 fixture 启独立 `flutter test` 进程跑基准，写 `bench-{fixture}.json` 与 `bench-results.json`（含 Windows CPU 负载采样） |
| `run-memory.mjs` | 每档 fixture 启独立 `flutter test --enable-vmservice` 进程跑 100 次进出，写 `memory-{fixture}.json` 与 `memory-results.json` |
| `summarize-results.mjs` | 读取四组最终结果，校验并写 `results/summary.json`，打印前后对照简表 |
| `flutter/market_render_bench_test.dart` | 合成 `BenchmarkHost` 与基准主体：生产 `mobileMarket` 缓存/联网/返回、冷缓存、直接页单批读取、全量翻页+过滤+标签+返回、Skills 回退、虚拟/真实 60s 静置、字段读取探针 |
| `flutter/market_render_memory_test.dart` | 100 次进入退出、0/20/40/60/80/100 断点、起止堆快照、强制 GC 后选定类计数与留存对象 |
| `results/bench-before` | 同窗口基线（HEAD `165bf1b2` 的 `market_page.dart`，SHA256 `DF9C71B7F87CCAC370720649B489ABA8EBA6F5F0E32895145FCD6CC22125A922`） |
| `results/bench-after` | 同窗口优化版（`market_page.dart` SHA256 `52B63E27123F9B69F7BE6ED413F5AD50E33798E260D6778FB3BED856505F7455` + `market_list.dart`） |
| `results/memory-before` | 100 次进出基线的 `memory-normal.json` / `memory-1000.json`；`memory-results.json` 仅保留最后一次 1000 档运行器汇总 |
| `results/memory-after` | 100 次进出优化后的 `memory-normal.json` / `memory-1000.json` 与两档汇总 |
| `results/summary.json` | 由 `summarize-results.mjs` 从上述原始 JSON 机械汇总；不额外计算未记录的指标 |
| `results/SHA256SUMS` | 结果文件与汇总脚本的 SHA256 清单 |

## Fixture 与测量口径

- `normal`：127 个已安装插件 × 2 技能（254 技能）、127 个目录项 / 3 页。对应当前产品安装上限附近（127 个用户插件）。
- `1000`：20 个已安装插件 × 50 技能（1000 技能）、1000 个目录项 / 20 页。合成压力，用来暴露全量投影与页数上限附近的成本，不是现实账号规模。
- `open_cached_live_back`：生产 `mobileMarket(localFirst:true)` 预置缓存首开 → 显式联网 → 返回聊天。
- `open_cold_live_back`：同入口但空缓存，验证 miss 与旧缓存/失败回退未改变。
- `direct_open_batch`：直接 `BunnyMarketPage(localFirst:false)` 带缓存种子单次打开；可暴露同一次 `load` 内缓存页与联网页两次 `withState` 重复 `admin.list()`。
- `full_workflow`：生产入口连续翻页（normal 3 轮 × 3 页，1000 2 轮 × 20 页）、输入 `entry 12` 本地过滤、清空、标签 `MCP`/全部、四标签切换、返回；统计 host 调用增量、build、paint、墙钟和滚动偏移。
- `projection_probe`：`ProbeAdmin` 单页 1000 行，按字段计数 getter 读取，验证每次 build 的全量 lowercase 投影是否消除；不用于宣称生产桥接行为。
- `skills_fallback`：直接页不注入 skills 时的 `_Skills` 回退列表。曾试 `ListView.builder`，builds/paints 与旧版完全相同（775/908），无稳定收益，已撤回，仅保留测量与测试。
- `idle_60s`：先加载全部页面，虚拟 60s（600×100ms）检查帧/重建/绘制/timer/host 调用；`--real-idle 1` 时追加真实 60s 墙钟并读取进程 CPU/RSS/句柄。
- 内存：在 `t.runAsync` 内 GC×2 → 回到 fake-async `pump(50ms)` → `t.runAsync` 内 GC×3 后采样。只读取本地测试 isolate 的 VM Service；URI/token 不写入结果或日志。`null` 表示该次 allocation profile 未包含该类。

## 复现命令（Windows / PowerShell）

工作树 `D:/mbotapp-v12-market-render`，Flutter `D:/toolchains/flutter/bin/flutter.bat`，测试字体 `D:/toolchains/test-fonts`，pub cache 与临时目录放 D 盘：

```powershell
$env:PUB_CACHE = 'D:/android-setup/pub-cache'
$env:TMP = 'D:/tmp/v12-market-render/tmp'
$env:TEMP = $env:TMP; $env:TMPDIR = $env:TMP
$env:DSH_TEST_FONT_DIR = 'D:/toolchains/test-fonts'
$tool = 'D:/mbotapp-v12-market-render/dsh-go/tooling/bunny-reliability/v12-market-render'

# 基线：用基线提交的 market_page.dart 覆盖工作树后运行（结束后恢复优化版并核对 SHA256）
node "$tool/run-bench.mjs" --fixtures normal,1000 --real-idle 1 --out "$tool/results/bench-before"
node "$tool/run-memory.mjs" --fixtures normal,1000 --out "$tool/results/memory-before"

# 优化版：恢复工作树优化文件后运行
node "$tool/run-bench.mjs" --fixtures normal,1000 --real-idle 1 --out "$tool/results/bench-after"
node "$tool/run-memory.mjs" --fixtures normal,1000 --out "$tool/results/memory-after"

node "$tool/summarize-results.mjs"
```

本次切换基线用的等价命令：

```powershell
$app = 'D:/mbotapp-v12-market-render/dsh-go/app/lib/bunny/plugin_compat/market_page.dart'
Copy-Item $app 'D:/tmp/v12-market-render/swap/market_page.modified.dart'
git -C 'D:/mbotapp-v12-market-render' checkout HEAD -- dsh-go/app/lib/bunny/plugin_compat/market_page.dart
# 运行基线后：
Copy-Item 'D:/tmp/v12-market-render/swap/market_page.modified.dart' $app
(Get-FileHash $app -Algorithm SHA256).Hash  # 52B63E27...
```

## 结果目录说明与陷阱

- 最终提交只包含 `bench-before`、`bench-after`、`memory-before`、`memory-after`、`summary.json` 与 `SHA256SUMS`；早期草稿结果已移出仓库，不混入对照。
- **墙钟不可证加速**：同窗口宿主机 CPU 负载采样约 35%–57%，normal 多项墙钟中位数优化后反而更高（如 pages 159.6→204.9ms），1000 有升有降；另有复跑整体偏快。报告只把确定性调用/读取/build/paint/可见卡片数当收益证据，墙钟原样列出，不宣称提速或省电。
- **首次过滤无读取收益**：第一次带关键词过滤仍需一次 1000 行搜索文本构建，`rowReads` 4066→4066；第二次过滤与带过滤切标签才降到 6。不要写“过滤全量消除”。
- **build 小幅增加**：抽出 `MarketPluginList` 后父级重建多约 1–2 次 build（如首开 1307→1309），paint 不变；属于组件拆分的确定成本，报告已单列。
- **内存只观测**：基线在 100 次进出后选定类同样全为 `null`（0 残留），本任务没有发现可复现泄漏，也不宣称修复泄漏；RSS/堆使用量差异受测试进程和 GC 边界影响，不外推节电比例。
- **Windows 临时兼容环境**：本轮全部 Flutter 基准直接在 Windows `flutter_tester` 运行，不需要也不使用 V11 Node 的 POSIX 路径垫片；Windows 结果与 Android/Linux 分开记录。未连接手机、未打 APK。
- **既有 V10 工具测试差异**：`dsh-go/tooling/bunny-reliability/v10/t03_market_ui_test.dart` 首项在基线与优化版均为 1 失败 7 通过（期望 `catalogReads` 1，实际 0，行 75），为改动前既有入口/夹具差异，未修改该测试或旧断言。
- **临时物清理**：`D:/tmp/v12-market-render/tmp` 与 `D:/tmp/v12-market-render/old-results-*` 为本次临时/归档目录，可在提交后清理；不要删除 `results/` 或其它工作树。
- 结果 JSON 中无凭据、无 VM Service URI/token、无真实账号或私有数据。

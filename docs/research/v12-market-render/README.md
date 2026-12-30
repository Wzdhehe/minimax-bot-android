# V12 插件市场渲染优化与同环境对照

> **范围声明**：只在独立工作树 `D:/mbotapp-v12-market-render` 的 `fix/v12-market-render` 分支工作，基线为 `fix/v12-combined @ 165bf1b2aa9be35ca5f83339a570745ded50fc7a`。产品源码只改 `market_page.dart`、新增独立列表组件 `market_list.dart` 与对应控件测试 `v12_market_render_test.dart`；不改 MCP、存储、账号桥、`mobile_bridge.dart`、`plugins_page.dart`、聊天页面、依赖、构建、CI、签名或上游 pin。测量与报告放在独立目录。
>
> 所有账号、插件目录、技能、宿主调用与传输均为合成夹具；未使用真实账号、凭据、付费模型、真实服务、手机或 APK。全部动态数据来自 **Windows `flutter_tester` debug Preview** 的控件/帧/调用计数及单进程内存观测，**不能换算 Android FPS、jank、功耗或真实设备内存**。

## 基线与交付物

| 项目 | 值 |
|---|---|
| 基线提交 | `fix/v12-combined @ 165bf1b2aa9be35ca5f83339a570745ded50fc7a` |
| 独立分支 / 工作树 | `fix/v12-market-render` / `D:/mbotapp-v12-market-render` |
| 运行环境 | Windows 11 家庭版 26300 x64；Flutter `D:/toolchains/flutter`（Dart 3.13.7）；`flutter_tester` debug Preview；`PUB_CACHE=D:/android-setup/pub-cache`、`DSH_TEST_FONT_DIR=D:/toolchains/test-fonts` |
| 产品改动 | `dsh-go/app/lib/bunny/plugin_compat/market_page.dart`（改）、`market_list.dart`（新增）、`dsh-go/app/test/plugin_compat/v12_market_render_test.dart`（新增） |
| 配套工具 | `dsh-go/tooling/bunny-reliability/v12-market-render/`（说明、运行器、断言测试、原始结果、`results/summary.json`、`results/SHA256SUMS`） |

## 结论速览

| 项目 | 改动前 → 后（同环境确定性指标） | 证据强度 |
|---|---|---|
| 直接 `BunnyMarketPage(localFirst:false)` 单次打开（缓存+联网同批） | `plugins.list` 2→1；`list.rows` normal 254→127、1000 40→20 | 动态（控件宿主机计数，5 轮） |
| 生产 `mobileMarket(localFirst:true)` 缓存首开 + 显式联网 | host 调用各 1 次，保持不变（两个批次，未被错误合并为长期缓存） | 动态（5 轮） |
| 1000 行页内投影字段读取 | 初始 6066→2066；切 Skills/连接器/已安装 4000→0；切回发现 4066→66；第二次过滤 4006→6；带过滤切标签 4006→6 | 动态（单页探针） |
| 首次关键词过滤 | 4066→4066，仍构建一次搜索文本缓存，无首次读取收益 | 动态 |
| 可见卡片 / 列表项 | 直接/缓存首开 6→6；全流程加载后 normal 8→8、1000 7→7；过滤 6、标签切换各标签卡片/ListTile 数与旧断言一致 | 动态 |
| build / paint | paint 全部不变；抽出 `MarketPluginList` 使父级重建 +1～2 build（如首开 1307→1309、翻页 3030→3031） | 动态 |
| 墙钟 | 噪声大且有反向样本，**不宣称加速或节电** | 动态（仅记录） |
| 60 秒静置（虚拟与真实） | 基线/优化均 0 帧、0 build、0 paint、0 host 调用、0 timer；真实 60s CPU 增量 ≤0.016s | 动态 |
| 100 次进入退出 + 强制 GC | 基线/优化在全部断点与结束 profile 中相关市场类均为 0（null）；无证据称修复泄漏 | 动态（VM Service 单进程） |

## 改动明细

### 1. 独立发现列表组件 `MarketPluginList`（`market_list.dart`）

- 将发现页卡片列表从 `market_page.dart` 抽为独立 `StatelessWidget`，保留原 `ListView.builder`、`PageStorageKey('plugins.discover')`、`ScrollController`、`AlwaysScrollableScrollPhysics`、16dp padding、header/footer 结构。
- 卡片渲染与全部状态文案（`查看` / `已安装 · 已启用/停用` / `可更新` / `本地` / `不可用` / `待刷新`、能力声明、兼容性、紧凑布局）原样迁移，仅构建视口与 cache extent 内卡片，可见卡片数与旧行为一致。
- 基线发现页原本已是 `ListView.builder`，本次是**保留并确认惰性**，不是把全量 `ListView(children:)` 改成惰性；如后文“未采用/撤回”所述，尝试把 `_Skills` 回退列表也改为惰性没有稳定收益，已撤回。

### 2. 页内投影缓存 `MarketProjection`（`market_list.dart`）

- 缓存键为“当前已加载 `plugins` 列表对象 identity + 当前 keyword + 当前 tag”，只存在于 `_Market` State 生命周期内；不持久化、不轮询、不跨页面保留。
- 空 keyword 与空 tag 直接返回源列表，避免每次 build 做全量 `join().toLowerCase()`；仅按标签过滤时简单遍历 `tags`。
- 首次遇到非空 keyword 时单遍构造每行小写搜索文本并过滤；之后同源列表的关键词变化复用已构造文本。
- 刷新、`sync`、安装/更新、版本变更、切号重新加载等路径都会把 `data` 替换为新列表（或新 `_Market` State），源 identity 改变后缓存、搜索文本与结果立即重置。所有数据变更路径仍走既有 epoch/可见性检查与旧响应丢弃。

### 3. 同批次只读合并 `_MarketReads`（`market_page.dart`）

- 单次 `load()` 或 `sync()` 内创建独立 `_MarketReads(admin)`，`installed()` 对同一批次的 `admin.list()` 做单飞缓存；`withState` 接收该批次对象，移除每次 `accept` 重复 `list()`。
- `list()` 失败时清除 future 并返回 `null`，允许同一批次后续页（如 live 页或缓存回退页）重试；下一次 `load`/`sync` 总是新建对象，不缓存已安装全量列表。
- 生产 `mobileMarket(localFirst:true)` 的缓存首开与显式联网是两个天然批次，调用次数保持各 1 次；该合并只消除同一批次缓存页+联网页重复读取（直接 `BunnyMarketPage(localFirst:false)` 以及同批回退路径）。MobileAdmin 在每页投影里仍按现有协议调用 `plugins.versions` / `account.status`，属于 `mobile_bridge.dart` 范围，本次未改。

### 4. 账号页返回后等待路由完成（`market_page.dart`）

- `inspect` 中“前往账号登录”返回后改为先 `await accountRoute.completed`，再检查 `mounted / epoch / visible` 并调用 `sync()`。原实现 pop 过渡期间 `visible` 仍为 false，会跳过同步；新增测试复现并在优化版验证。此改动影响返回后的同步时序，见“风险与接线”。

### 5. 撤回无效改动

- 尝试把 `_Skills` 回退列表改为 `ListView.builder` 原型：`skills_fallback` 对比 builds 775→775、paints 908→908，墙钟在噪声内无稳定收益（normal 37.065→46.819ms，1000 35.665→35.662ms）；按要求撤回，`_Skills` 保持原 `ListView(children: rows)`，保留探针与“滚动至最后一行”测试。

## 同环境前后对照

环境同前表。基线文件 SHA256 `DF9C71B7F87CCAC370720649B489ABA8EBA6F5F0E32895145FCD6CC22125A922`；优化版 `market_page.dart` SHA256 `52B63E27123F9B69F7BE6ED413F5AD50E33798E260D6778FB3BED856505F7455` + `market_list.dart`。前后基准各在独立 `flutter test` 进程按 fixture 运行，`--no-pub --concurrency=1 --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true`。

Fixture：

- `normal`：127 个已安装插件 × 2 技能（254 技能）、127 个目录项 / 3 页（产品上限附近）。
- `1000`：20 个已安装插件 × 50 技能（1000 技能）、1000 个目录项 / 20 页（合成压力）。

### 调用次数（确定性）

直接页单次打开（缓存+联网同批，5 轮，normal/1000 相同行数变化）：

| host 调用 | 改前 | 改后 |
|---|---|---|
| `plugins.list` | 2 | **1** |
| `list.rows`（normal） | 254 | **127** |
| `list.rows`（1000） | 40 | **20** |
| `plugins.versions` / `versions.entries` | 2 / 100 | 2 / 100 |
| `account.status` | 2 | 2 |
| `account.catalog` | 1 | 1 |
| `marketPage.write` | 1 | 1 |

生产入口 `mobileMarket(localFirst:true)` 缓存首开 → 显式联网 → 返回（normal 5 轮；1000 5 轮）：

- 首开：`marketPage.read 1, plugins.versions 1, versions.entries 50, account.status 1, plugins.list 1, list.rows 127/20`，前后一致；显示缓存提示与联网按钮。
- 显式联网：`plugins.versions 1/50, account.status 1, plugins.list 1, list.rows 127/20, account.catalog 1, marketPage.write 1`，前后一致。
- 返回聊天：无 host 调用；冷缓存 miss 首开仅 `marketPage.read 1`，前后一致。

全流程（翻页 / 本地过滤 / 清空 / 标签 / 四标签切换 / 返回）：

- normal 3 轮 × 3 页：`pageHostDeltaTotal` 为 `plugins.versions 6, versions.entries 231, account.status 6, plugins.list 6, list.rows 762, account.catalog 6, marketPage.write 6`，前后一致；每个第 2/3 页各 1 次 `plugins.list`。
- 1000 2 轮 × 20 页：共 38 次翻页，`plugins.versions 38, versions.entries 1900, account.status 38, account.catalog 38, marketPage.write 38`，无额外 `plugins.list`，前后一致。
- 本地过滤、清空、标签切换、返回：两档前后 `hostDelta` 均为空 `{}`；标签切换 host 调用（Skills 的 `plugins.skills`、已安装的 `plugins.list`、连接器的 `bunnyMcp.list/plugins.mcpSources`）前后一致。
- 滚动偏移与最后页：normal 标签切换前后偏移 600→600；1000 加载至末项时记录 offsetAtLoad=120698，切标签前统一设到 600 且切换后仍为 600；过滤/标签结果数与旧断言一致。

### 每页投影字段读取（`projection_probe`，1000 行）

| 场景 | 改前 rowReads | 改后 rowReads | 可见卡片（前→后） |
|---|---|---|---|
| 初次发现页 | 6066 | **2066**（约 2000 为列表合并/状态投影读取 + 66 为可见卡片） | 8→8 |
| 切 Skills | 4000 | **0** | 0→0 |
| 切连接器 | 4000 | **0** | 0→0 |
| 切已安装 | 4000 | **0** | 0→0 |
| 切回发现 | 4066 | **66** | 8→8 |
| 第一次关键词过滤 | 4066 | 4066（无首次收益） | 8→8 |
| 第二次关键词过滤 | 4006 | **6** | 1→1 |
| 带过滤切标签 | 4006 | **6** | 1→1 |

### build / paint 与可见卡片

| 阶段（normal 3 轮 / 1000 2 轮，取中位） | 改前 builds → 后 | 改前 paints → 后 | 可见卡片/列表项（前后一致） |
|---|---|---|---|
| 发现首开 | 1307 → 1309 | 559 → 559 | 全流程 loadedCards：normal 8 / 1000 7（缓存首开场景卡片 6） |
| 显式联网 | 727 → 728 | 119 → 119 | 6 / 6 |
| 翻页（末页记录） | normal 3030→3031；1000 2942→2943 | 218→218；191→191 | 每页加载后记录的 cards：normal 8 / 1000 7，前后一致 |
| 本地过滤 / 清空 | 724→725 / 751→752 | 329→329 / 298→298 | 6 / 6 |
| 标签切换 / 重置标签 | 740→741 / 740→741 | 631→631 / 630→630 | 6 / 6 |
| 四标签：Skills / 连接器 / 已安装 / 发现 | Skills 1015→1015；连接器 576→576；已安装 1001→1001；发现 1085→1086 | 1498、1379、1533、1426 均不变 | normal: 卡片 8/0/2/8，ListTile 9/0/8/8；1000: 8/0/1/8，9/0/4/8 |
| 返回 | 264→264 | 96→96 | — |
| 直接页单批打开 | 1099→1101 | 463→463 | 6 / 6 |
| 冷缓存 miss | 894→896 | 368→368 | 0 / 0 |
| Skills 回退（撤回原型，同一旧代码） | 775→775 | 908→908 | 11 ListTile；最后一行可滚达 |

### 墙钟（不可作加速结论）

同窗口采样宿主机 CPU 负载约 35%–57%（`bench-results.json` 各 fixture 前后采样 35/49、42/39、57/42、42/45）。结果出现反向波动：

| 中位墙钟 ms（normal / 1000） | 改前 | 改后 | 说明 |
|---|---|---|---|
| 首开 cached open | 107.4 / 103.4 | 110.1 / 104.3 | 无改善，仅噪声 |
| 全流程翻页 page | 159.6 / 115.9 | 204.9 / 109.5 | normal 反向 |
| 第一次过滤 filter | 39.3 / 77.9 | 43.7 / 77.6 | normal 反向 |
| 已安装标签 | 59.4 / 63.9 | 100.2 / 69.2 | normal 反向 |
| 直接页单批 | 71.0 / 74.2 | 82.6 / 69.1 | 方向不一致 |
| Skills 标签 | 71.5 / 121.1 | 86.0 / 116.3 | 方向不一致 |
| Tags / Back | 45.1/17.3；21.3（1000 back） | 49.4/18.5；24.4 | 无稳定收益 |

结论只基于调用/读取/build/paint 等确定性计数；不宣称墙钟加速、帧率提升或节电比例。

### 60 秒静置

全部页面加载完成后静置：虚拟 60 秒（600×100ms）与真实 60 秒墙钟各跑 normal/1000 档，前后版本一致：

| 指标 | normal 改前/后 | 1000 改前/后 |
|---|---|---|
| 可见卡片 `loadedCards` | 8 / 8 | 7 / 7 |
| 虚拟 60s frames / builds / paints | 0/0/0 两版相同 | 0/0/0 两版相同 |
| `hostDelta` | `{}` 两版相同 | `{}` 两版相同 |
| 新建 timer 数 | 0 两版相同 | 0 两版相同 |
| 真实 60s wallMs | 60002.8 / 60002.4 | 60003.0 / 60002.6 |
| 真实 CPU delta | 0.016s / 0.016s | 0.016s / 0s |
| 真实 RSS delta | −204,800 / +65,536 B | −188,416 / −172,032 B |
| 真实 handles delta | −1 / −1 | −2 / −1 |
| 真实 `hostDelta` | `{}` / `{}` | `{}` / `{}` |

### 100 次进入退出与强制 GC 留存

`--enable-vmservice`，每档独立进程；每个断点协议为 `runAsync` 内 GC×2 → fake-async `pump(50ms)` → `runAsync` 内 GC×3；0/20/40/60/80/100 断点及起止堆快照。VM Service 两版均可用（`available:true`，URI/token 不写入结果）。

| 指标 | normal 改前 | normal 改后 | 1000 改前 | 1000 改后 |
|---|---|---|---|---|
| 100 次 cycle median / p95 ms | 102.537 / 166.191 | 94.422 / 151.697 | 96.318 / 162.775 | 87.586 / 148.725 |
| `rssWarmup → rssAfter` | 679,772,160 → 789,307,392 | 543,129,600 → 624,529,408 | 679,202,816 → 794,587,136 | 541,261,824 → 625,504,256 |
| `rssDelta` | 109,535,232 | 81,399,808 | 115,384,320 | 84,242,432 |
| 结束 profile `heapUsage` | 299,662,400 | 203,260,848 | 300,451,008 | 203,785,264 |
| 产品类残留（`_Market` / `BunnyMarketPage` / `MarketPluginList` / `MarketProjection` / `_Skills` / `MarketSkillList`） | 全断点/快照均 null（0） | 全为 null（0） | 全为 null（0） | 全为 null（0） |
| 结束 profile 非 null 仅框架基线 | `ScrollController:2, StatefulElement:97, StatelessElement:32, _RenderObjectSemantics:85, MaterialPageRoute:2, _RouteEntry:2, OverlayEntry:4, FocusNode:7, _Timer:4` | 相同 | 相同 | 相同 |
| 结束静置 10s | `hostDelta:{}, hasScheduledFrame:false, transientCallbacks 0→0` | 相同 | 相同 | 相同 |
| 周期 host ops | `plugins.list:200, list.rows:25400`（1000 为 4000）等，前后完全相同 | 相同 | 同左 | 相同 |

**不得据此宣称修复泄漏或节电比例**：基线在 100 次进入退出后相关市场类同样全为 `null`，本次未发现可复现泄漏；两版单进程 RSS/heap 差异受进程、GC 与快照时序影响，且 100 次 cycle 时间与同窗口墙钟一样受宿主机负载干扰，均只作观测记录。

## 测试与验证

当前优化版上实际执行的检查（PowerShell，`--no-pub`，`DSH_TEST_FONT_DIR=D:/toolchains/test-fonts`，临时目录 `D:/tmp/v12-market-render/tmp`）：

| 检查 | 结果 |
|---|---|
| `dart analyze lib/bunny/plugin_compat/market_page.dart lib/bunny/plugin_compat/market_list.dart test/plugin_compat/v12_market_render_test.dart` | **0 条告警** |
| 5 文件：`test/plugin_compat/pages_test.dart`、`v10_plugin_ui_test.dart`、`v11_connectors_test.dart`、`test/bots/bunny_skill_market_test.dart`、`test/plugin_compat/v12_market_render_test.dart` | **32/32 通过**（既有 26 + 新增 6） |
| `test/plugin_compat/v7_settings_test.dart` + `v10_plugin_entry_test.dart` | **9/9 通过** |
| `test/bots/bunny_v9_idle_test.dart` + `bunny_v9_render_idle_test.dart` + `../tooling/bunny-reliability/v10/t04_rollback_ui_test.dart` | **30/30 通过** |
| `../tooling/bunny-reliability/v10/t03_market_ui_test.dart`（旧 V10 工具验收） | **7 通过 / 1 失败**（既有，见下） |
| 基准（前后 normal/1000，含真实 60s 静置） | 4 次 fixture 进程均 exit 0；输出完整 |
| 内存（100 次进出，前后 normal/1000） | VM Service `available:true`，4 份原始结果均生成；runner 汇总见注 |

**本轮合计 79 项控件/单元测试：78 通过，1 失败（既有，非本次引入），0 阻塞。** 新增 6 项为：`MarketProjection` 身份/关键词/标签单测、同批缓存+联网 list 合并与刷新失效、投影缓存与刷新失效、账号页返回 fresh sync、更新/版本变更后 fresh sync、1000 行发现页惰性与 Skills 回退滚动至末项；未削弱旧断言。

既有失败详情：`t03_market_ui_test.dart` 首项 `T03 sidebar and settings separately open the market; each open reads one catalog page` 在行 75 期望 `backend.catalogReads == 1` 实际 `0`。用基线 `market_page.dart`（SHA256 `DF9C71B7...`）同环境复跑得到相同 7 通过/1 失败，再恢复优化版并核对 SHA `52B63E27...`，确认与本次改动无关；未修改该旧测试或旧断言。它属于 V10 工具入口/夹具与当前基线的既有差异，不阻碍本分支验收。

内存 runner 注：`memory-before/memory-results.json` 是该次运行器最后写入的 1000 档汇总；`memory-before/memory-normal.json` 为保留的单独 normal 微基准原始结果，`summarize-results.mjs` 直接读取两份原始文件。`memory-after/memory-results.json` 同时包含 normal 与 1000。

## 复现命令与证据位置

所有原始 JSON、汇总与校验清单在 `dsh-go/tooling/bunny-reliability/v12-market-render/results/`：

- `bench-before/`、`bench-after/`：`bench-normal.json`、`bench-1000.json`、`bench-results.json`（含运行噪声采样）。
- `memory-before/`、`memory-after/`：`memory-normal.json`、`memory-1000.json`、`memory-results.json`。
- `summary.json`：`summarize-results.mjs` 机械汇总；`SHA256SUMS`：结果文件与运行/汇总脚本哈希。

关键命令（完整版见工具目录 README）：

```powershell
$env:PUB_CACHE='D:/android-setup/pub-cache'
$env:TMP='D:/tmp/v12-market-render/tmp'; $env:TEMP=$env:TMP; $env:TMPDIR=$env:TMP
$env:DSH_TEST_FONT_DIR='D:/toolchains/test-fonts'

# 控件/单元测试
Push-Location 'D:/mbotapp-v12-market-render/dsh-go/app'
& 'D:/toolchains/flutter/bin/flutter.bat' test --no-pub -r expanded --concurrency=1 --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true test/plugin_compat/pages_test.dart test/plugin_compat/v10_plugin_ui_test.dart test/plugin_compat/v11_connectors_test.dart test/bots/bunny_skill_market_test.dart test/plugin_compat/v12_market_render_test.dart
& 'D:/toolchains/flutter/bin/cache/dart-sdk/bin/dart.exe' analyze lib/bunny/plugin_compat/market_page.dart lib/bunny/plugin_compat/market_list.dart test/plugin_compat/v12_market_render_test.dart

# 前后基准与内存（--out 分别指向 bench-before/bench-after/memory-before/memory-after）
$tool='D:/mbotapp-v12-market-render/dsh-go/tooling/bunny-reliability/v12-market-render'
node "$tool/run-bench.mjs" --fixtures normal,1000 --real-idle 1 --out "$tool/results/bench-after"
node "$tool/run-memory.mjs" --fixtures normal,1000 --out "$tool/results/memory-after"
node "$tool/summarize-results.mjs"
```

新增 6 项测试命令（同一环境）：

```powershell
& 'D:/toolchains/flutter/bin/flutter.bat' test --no-pub -r expanded --concurrency=1 --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true test/plugin_compat/v12_market_render_test.dart
```

## Windows 临时兼容环境结果（单列）

- 上述全部结果都在 **Windows 11 build 26300 x64 + Windows `flutter_tester` debug Preview + Dart 3.13.7** 取得；没有使用 Linux/Android 运行时，也没有使用 V11 Node 测试的 POSIX 路径垫片（本轮 Flutter 探针不需要）。
- `run-bench.mjs` / `run-memory.mjs` 在 win32 上用 `flutter.bat` 与 PowerShell 采样整机 CPU 负载，用于记录环境噪声，不是产品代码行为。
- Windows 上 `t03_market_ui_test.dart` 首项失败在基线与优化版同为 1 失败/7 通过，已按上文归因；未用“Windows 兼容”掩盖为通过。
- 未在 Android/ARM64、小米 14、Linux Preview、真实账号、真实网络服务、付费模型或 APK 上验证；未执行整包构建、真机帧率/内存/功耗测试。所有 Android 侧结论仍待设备复验。

## 风险与接线

1. **账号页返回时序变更（行为变化）**：`inspect` 等待 `accountRoute.completed` 后再 `sync`。这修正了 pop 过渡期间 `visible=false` 导致不刷新的问题，但改变了返回账号页后触发的时机；仍受 `mounted / epoch / visible` 约束，且新增测试覆盖。真实账号页和 Android 返回手势未在本轮验证，合入后应在真机或 Preview 手工确认登录后返回能刷新且不重复安装。
2. **投影失效契约**：`MarketProjection` 依赖“源列表替换后才失效”。现有 `load / sync / merge / fallback / 新 State` 都替换 `data` 或其 `plugins` 列表，已由刷新、账号返回、更新/版本变更测试覆盖；后续若引入原地修改 `data['plugins']` 的新路径，必须显式让列表 identity 变化或清空投影，否则会读到旧过滤结果。
3. **同批合并范围**：`_MarketReads` 只在单次 `load`/`sync` 内生效；失败不清空外部状态、下一次批次重新读取。不会缓存已安装列表或跨刷新复用；账号切换仍由既有 epoch、页面销毁和旧响应丢弃保护。直接页单批 `plugins.list` 2→1 的收益在按页调用的生产入口不会出现（生产缓存首开与联网本就分批），不要把它宣传为所有入口的请求减半。
4. **首次过滤无读取收益**：首次非空关键词仍需扫描当前行构造搜索文本（1000 行探针 4066→4066），收益从后续关键词/标签复用与切回发现开始；若产品希望首次过滤也零扫描，需要持久化索引（本任务明确禁止长驻全量缓存，未做）。
5. **内存/构建成本**：`_Market` 在挂着时保留一份当前关键词的短字符串列表（随源数据替换释放，不持久化）；抽出 `MarketPluginList` 增加 1–2 次父级 build/刷新（paint 不变）。100 次进出测试未见市场类残留，但不代表 Android 常驻或低端机功耗。
6. **Skills 回退列表未惰性化**：原型无稳定收益已撤回，`_Skills` 仍用 `ListView(children: rows)`；若未来 50 技能×多插件场景在真机上出现构建卡顿，应作为独立任务带 Android 帧数据评估。
7. **接线范围**：无需改 `mobile_bridge.dart`、`plugins_page.dart`、MCP、存储、账号桥或聊天页；`BunnyMarketPage` 构造参数/公共接口不变，`MarketPluginList` 仅被市场页引用，`MarketProjection` 为页内私有生命周期对象；接线方只需按原入口打开市场，无新配置项、无轮询、无迁移。

## 边界与未验证

未验证且不在本轮范围：Android 真机/模拟器渲染与输入、ARM64 构建、APK 打包/签名、CI、上游 pin、真实 MiniMax 账号与服务、付费模型、真实插件下载/安装、多账号真机切换、系统返回/电量/发热。报告中的“无残留”“零帧”“0.016s CPU”均仅限 Windows `flutter_tester` 合成单进程观测。

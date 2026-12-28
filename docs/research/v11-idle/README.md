# 电脑 MCode 3 · 插件空闲与资源开销（V11 独立 QA · V10 基线对照）

> **状态声明**：本文是 V10 基线的独立 QA 对照研究，不是 V11 验证。基线固定为 `fix/v10-combined @ 42fed1c6c0fb38e545a06926d76c25b0d4a9c5af`（已核对本地与远端 SHA 一致），工作树 `D:/mbotapp-qa-v11-idle`，分支 `qa/v11-idle`。任务开始时尚未收到主控提供的 V11 集成 SHA；收到后需用同一工具链按同一命令复验，不能把本文数值称为 V11 已通过。本文最终提交 SHA 见交付消息与远端 `refs/heads/qa/v11-idle`。
>
> 约束执行情况：只新增 `docs/research/v11-idle/` 与 `dsh-go/tooling/bunny-reliability/v11-idle/` 下文件；未修改产品、原有测试、依赖、构建、上游 pin、CI 或签名；未启动子代理；未连接手机、未打 APK、未发外部消息；只使用合成账号/数据、临时目录、本地模拟传输和假模型；未访问真实凭据、用户数据、付费模型或生产服务。所有依赖与临时目录位于 D 盘，临时探针与包内分析副本已清理，未提交生成物、`node_modules`、缓存或原始数据。

## 实测状态表

| 验证项 | 入口/命令摘要 | 通过 | 失败 | 跳过/设计内跳过 | 结果摘要 |
|---|---|---:|---:|---:|---|
| V10 Node 基线（无 shim） | `bunny-plugins` 下 `node --test ... mobile.test.mjs test.mjs store-v10.test.mjs` | 27 | 45 | 0 | 失败全部由 Windows 宿主 `path.sep` 与 bundle 内 memfs POSIX 路径差异触发 `INVALID_SKILL`；不是 Android/Linux 产品失败 |
| V10 Node 基线（Windows host shim） | 同上，`NODE_OPTIONS=--import .../posix-path-hook.mjs` | 72 | 0 | 0 | 退出 0，72/72 |
| V10 Flutter 回归 | `flutter test --no-pub -r expanded --concurrency=3 --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true test/plugin_compat ...`（完整命令见下） | 93 | 0 | 0 | 退出 0，93/93 |
| Node 插件基准 | `node-store-run.mjs`，4 fixture 独立子进程 × prepare/measure/cycles + 0/100 idle + limit | 15 个子进程 | 0 | 0 | `warnings=[]`，所有子进程 exit 0；样本与噪声见下文 |
| Flutter Preview 基准 | `flutter-idle-run.mjs`，4 个独立 `flutter test` 进程 × 8 个 `testWidgets` | 32 | 0 | 0（但 N=10/1000 的 idle 用例按设计提前返回，未测量） | 4/4 进程 exit 0；实际测量 30 个 testWidgets，有效 idle 仅 N=0/100 |
| 静态分析 | 临时包内副本 `dart analyze test/.v11_idle_probe_test.dart`（已删除副本） | 0 error / 0 warning | 0 | 28 info（风格） | 退出 0；info 均为新测试的 `prefer_interpolation_to_compose_strings`，另 1 条临时文件名提示 |
| V11 复验 | 待收到 V11 集成 SHA | — | — | 未执行 | **未验证 V11**；后续按本文同命令重跑 |

指标全部来自 Windows 11 宿主上的独立 Node 子进程和 `flutter_tester` Preview 控件测试。**不能把电脑 CPU/RSS/帧调度换算为 Android 手机功耗、FPS 或 jank。**

## 基线、环境与交付文件

- 基线：`fix/v10-combined @ 42fed1c6c0fb38e545a06926d76c25b0d4a9c5af`；工作树基线 HEAD 同 SHA。
- 环境：Windows 11 10.0.26300 x64；CPU `13th Gen Intel(R) Core(TM) i5-13500HX`（20 逻辑核）；Node `v24.14.0`；Flutter `3.47.9` / Dart `3.13.7`（`D:/toolchains/flutter`）；测试字体 `D:/toolchains/test-fonts`；`PUB_CACHE=D:\android-setup\pub-cache`。
- 上游固定检出：MiniMax-AI/minimax-code `83d6ef829e74471eef2ab0adfac9fad361c71967`、mcode-webui `78ff70e617f6a778b799f2759d4b362de9fa512f`。用 `dsh-go/tooling/bunny-plugins/build.mjs` 生成 gitignore 的 `mobile.generated.mjs`；生成物 sha256 `037fe4ce33974cf2bb85ba062ad9e2918cf9af1f8ef99806fd01b35c6e58a2f9`，记录于 `node-results.json.meta`，不提交。
- 环境差异：离线 pub 缓存解析 `test_api 0.7.12`，而 `pubspec.lock` 锁定 `0.7.14`（与 V10 A 文档一致）；`flutter pub get --offline` 曾改动 `pubspec.lock` 与 `lib/l10n/gen/app_localizations.dart`，已还原，未提交。
- 新增交付文件（仅这两个允许目录）：
  - `docs/research/v11-idle/README.md`（本报告）
  - `dsh-go/tooling/bunny-reliability/v11-idle/README.md`（工具、命令、口径与陷阱）
  - `dsh-go/tooling/bunny-reliability/v11-idle/{posix-path-hook.mjs,node-fixtures.mjs,node-store-child.mjs,node-store-run.mjs,flutter-idle-run.mjs}`
  - `dsh-go/tooling/bunny-reliability/v11-idle/flutter/plugin_idle_test.dart`
  - `dsh-go/tooling/bunny-reliability/v11-idle/results/{node-results.json,flutter-results.json,flutter-0.json,flutter-10.json,flutter-100.json,flutter-1000.json}`

## 动态复现

### 1. V10 基线回归

```powershell
cd D:/mbotapp-qa-v11-idle/dsh-go/tooling/bunny-plugins
$env:NODE_OPTIONS=$null
node --test --test-reporter=spec mobile.test.mjs test.mjs store-v10.test.mjs
# 结果：tests 72 / pass 27 / fail 45 / skipped 0，退出 1

$env:NODE_OPTIONS='--import file:///D:/mbotapp-qa-v11-idle/dsh-go/tooling/bunny-reliability/v11-idle/posix-path-hook.mjs'
node --test --test-reporter=spec mobile.test.mjs test.mjs store-v10.test.mjs
# 结果：tests 72 / pass 72 / fail 0 / skipped 0，退出 0
$env:NODE_OPTIONS=$null

cd D:/mbotapp-qa-v11-idle/dsh-go/app
$env:DSH_TEST_FONT_DIR='D:/toolchains/test-fonts'
& 'D:/toolchains/flutter/bin/flutter.bat' test --no-pub -r expanded --concurrency=3 --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true test/plugin_compat test/bots/bunny_skill_market_test.dart test/bots/bunny_v8_wiring_test.dart test/bots/bunny_v9_render_idle_test.dart test/bots/bunny_v9_idle_test.dart test/bots/bunny_v8_performance_test.dart
# 结果：All tests passed! (+93)，退出 0
```

**Windows 无 shim 失败的根因（宿主差异，非产品缺陷）**：`mobile.mjs:25-66` 的 `standalone()` 在加载内置技能时用 `SkillRegistry.refresh()` 校验临时目录，bundle 内联的 memfs 返回 POSIX 路径 `/scratch/...`，而上游在 Windows 上用 `node:path.sep`（`\`）做 `isInsideRoot` 前缀比较，导致所有条目被判定 `skill_outside_root`、`entries` 为空并抛 `INVALID_SKILL`。`posix-path-hook.mjs:1-8` 只把 `mobile.generated.mjs` 的 ESM `node:path` 导入重定向为 `path.posix`，不改生成文件字节，不用于 Android/Linux 产品。Android/Linux 使用 POSIX 路径，不需要该 shim；产品侧未修改。

### 2. Node 插件 store 基准（0/10/100/1000 项）

命令（详见工具 README）：

```powershell
$env:V11_GIT_SHA='42fed1c6c0fb38e545a06926d76c25b0d4a9c5af'
node D:/mbotapp-qa-v11-idle/dsh-go/tooling/bunny-reliability/v11-idle/node-store-run.mjs --out D:/mbotapp-qa-v11-idle/dsh-go/tooling/bunny-reliability/v11-idle/results --tmp D:/tmp/v11-idle
```

**Fixture 映射（合成数据）**：产品已安装记录总量上限是 128 条（含内置，见静态观察），单页市场目录最多 50 项（`market-cache.mjs:5`），客户端最多 20 页（`market_page.dart:176`）。因此“1000 项”用 20 个包 × 50 技能、20 页目录表示，而非 1000 个已安装插件。

| N | 包数 × 每包技能 | 合成 ZIP 总字节 | 预写目录页 | Flutter 已安装行 |
|---:|---:|---:|---:|---:|
| 0 | 0 | 0 | 0 | 0 |
| 10 | 1 × 10 | 4,204 | 1 | 1 |
| 100 | 2 × 50 | 39,275 | 2 | 2 |
| 1000 | 20 × 50 | 393,640 | 20 | 20 |

#### 2.1 冷启动 `await mobilePlugins(db)`（每个 fixture 独立进程，n=6：首次 + 5 次重复）

| N | 首次 first ms | 中位 ms | 最大 ms | 最小 ms | 样本（ms） |
|---:|---:|---:|---:|---:|---|
| 0 | 12.141 | 2.045 | 12.141 | 1.321 | first 12.1408；重复 2.0454 / 2.2125 / 1.4512 / 1.5935 / 1.3206 |
| 10 | 200.351 | 51.258 | 200.351 | 27.638 | 首次 200.3505；中位 51.2578 |
| 100 | 127.178 | 64.074 | 127.178 | 51.823 | 首次 127.1783；中位 64.0739 |
| 1000 | 2360.247 | 1867.792 | 2360.247 | 1552.232 | first 2360.2474；重复 2007.7917 / 1867.7919 / 1807.4949 / 1852.4384 / 1552.2316 |

注：Node 汇总的 p95 在 n=6 时取到最大值；上表直接列中位/最大/最小避免误读。1000 场景冷启动中位约 1.87 秒，为空目录中位的约 913 倍；样本量小且宿主有并行噪声，绝对值应结合样本轨迹理解。

#### 2.2 首次读取（fresh store 后第一次调用，ms）

| N | list | skills | versions | turn.prompt | view（N>0） |
|---:|---:|---:|---:|---:|---:|
| 0 | 0.546 | 0.098 | 0.030 | 0.225 | — |
| 10 | 1.169 | 0.427 | 0.484 | 1.121 | 0.554 |
| 100 | 0.632 | 0.282 | 0.200 | 0.591 | 0.283 |
| 1000 | 2.348 | 2.048 | 3.225 | 3.299 | 1.456 |

#### 2.3 预热后稳态（每操作 n=7；`market_write` n=5；单位 ms，中位 / p95 / 最大）

| N | list | skills | versions | turn.prompt | market_read | view（N>0） | market_write（中位/p95/最大） |
|---:|---|---|---|---|---|---|---|
| 0 | 0.0189 / 0.0388 / 0.0388 | 0.0061 / 0.0240 / 0.0240 | 0.0039 / 0.0226 / 0.0226 | 0.0012 / 0.0142 / 0.0142 | 0.0173 / 0.0562 / 0.0562 | — | 6.095 / 15.456 / 15.456 |
| 10 | 0.1349 / 0.1988 / 0.1988 | 0.0267 / 0.0791 / 0.0791 | 0.0521 / 0.1085 / 0.1085 | 0.0255 / 0.0821 / 0.0821 | 0.2076 / 0.9885 / 0.9885 | 0.0713 / 0.2491 / 0.2491 | 7.381 / 8.238 / 8.238 |
| 100 | 0.0362 / 0.0649 / 0.0649 | 0.0523 / 0.0754 / 0.0754 | 0.0963 / 0.1214 / 0.1214 | 0.0085 / 0.0436 / 0.0436 | 0.0953 / 0.2475 / 0.2475 | 0.0251 / 0.0711 / 0.0711 | 5.366 / 6.042 / 6.042 |
| 1000 | 0.2147 / 0.3728 / 0.3728 | 0.7583 / 0.8527 / 0.8527 | 0.8360 / 0.9739 / 0.9739 | 0.0241 / 0.1289 / 0.1289 | 0.3559 / 0.7378 / 0.7378 | 0.4052 / 0.8247 / 0.8247 | 10.539 / 18.252 / 18.252 |

**计数观察（低于毫秒级读取与写放大）**：

- 6 次冷初始化 + 首次 list 的统一计数窗口中，`deflateRawSync` / `createHash` / `JSON.parse` 在 N=10 为 60 / 72 / 12，N=100 为 600 / 624 / 24，N=1000 为 6000 / 6240 / 240；折算每次 `mobilePlugins()` 约 1 次 deflate/技能、约 1 次 hash/技能 + 2 次/包、2 次 JSON.parse/包。`first_*` 计数器包含 6 次初始化累计，**不是首次 list 的单独成本**（工具 README 已标注）。
- 稳态下 `list` / `skills` / `versions` / `turn.prompt`：`fetch`/`http`/`https`/`net`、`inflateRawSync`、`deflateRawSync`、`createHash`、`JSON.parse` 全为 0；`view` 每次 1 次 `inflateRawSync` + 1 次 `JSON.parse`；`market_read` 每次 1 次 `JSON.parse`（校验缓存页）；`market_write` 上述计数全 0，但耗时中位 5.4–10.5 ms。
- 产品上限探针（`limit` 子进程）：成功安装 127 个插件后，第 128 个（含内置记录总量达 128）报 `LIMIT`；传入 51 项目录页报 `invalid_page`（`publicPage` 限 50）。

#### 2.4 60 秒真实静置（Node，N=0 与 N=100）

| N | elapsed ms | 进程 CPU（user+sys） | 进程 RSS 起→止（Δ） | OS 句柄 起→止 | 产品 Timer created/active | store 请求/目录读取 | 网络尝试 / inflate / deflate / hash / JSON.parse | Guest 启动 |
|---:|---:|---:|---|---:|---|---|---|---|
| 0 | 60,013 | 32 ms（16+16） | 69,804,032 → 65,105,920（−4,698,112 B，−4.48 MiB） | 225 → 226（+1） | 0 / 0 | 0（ops {}） | 0 / 0 / 0 / 0 / 1* | N/A（未启动 Guest） |
| 100 | 60,021 | 203 ms（156+47） | 83,304,448 → 72,278,016（−11,026,432 B，−10.52 MiB） | 229 → 230（+1） | 0 / 0 | 0（ops {}） | 0 / 0 / 0 / 0 / 1* | N/A（未启动 Guest） |

`*` 唯一的 `JSON.parse=1` 来自 idle 窗口起始的 `osSnapshot()` PowerShell 输出解析（harness 噪声）；start 的 CPU 到 mid 变化对应前 30 秒：N=0 约 32 ms、后 30 秒约 0 ms；N=100 前 30 秒约 188 ms、后 30 秒约 15 ms（未进一步拆分来源）。产品 timers 为 0；mid 的 `activeResources` 出现 `Timeout` 是 harness 的 30 秒定时器，start/end 仅 `PipeWrap`×2。OS 句柄 +1 无法区分是测量进程波动还是快照句柄，未重复采样，按实际记录，不据此定论。目录读取以 store 请求与解压/哈希/解析计数替代表达，未直接采集 OS 文件 read 次数。Node 子进程不启动 Guest。

#### 2.5 30 次存储调用循环（Node，`--expose-gc`，每周期 list + skills + versions + turn + clearSession；n=30）

| N | 周期中位 ms | p95 ms | 最大 ms | RSS Δ（GC 后） | OS 句柄 Δ | CPU 合计 | 网络 / inflate / hash / JSON.parse |
|---:|---:|---:|---:|---:|---:|---:|---|
| 0 | 0.0312 | 0.2309 | 0.494 | −20,480 B | 0 | 16 ms | 0 / 0 / 0 / 5* |
| 10 | 0.1612 | 0.4921 | 0.8888 | +380,928 B | 0 | 15 ms | 0 / 0 / 0 / 5* |
| 100 | 0.4102 | 0.6756 | 0.957 | +909,312 B | 0 | 63 ms | 0 / 0 / 0 / 5* |
| 1000 | 3.1635 | 4.6634 | 5.176 | +1,748,992 B | 0 | 95 ms | 0 / 0 / 0 / 5* |

`*` `JSON.parse=5` 来自 4 次 checkpoint 与结束时的 `osSnapshot()` 解析（harness 噪声），不是 store 请求；`inflateRawSync` 在循环中为 0，因为已加载元数据被复用。RSS 在显式 GC 后仅有 KB–MB 级波动，句柄稳定。此处的“循环”是 Node store API 调用循环，不是 UI 进入退出；UI 的 30 次进入退出见下一节，两者不可混用。

### 3. Flutter Preview 控件与帧调度基准

命令：`node dsh-go/tooling/bunny-reliability/v11-idle/flutter-idle-run.mjs --out .../results --app D:/mbotapp-qa-v11-idle/dsh-go/app --flutter D:/toolchains/flutter/bin/flutter.bat --fonts D:/toolchains/test-fonts`（单组手动命令见工具 README）。每个 fixture 使用新的 `flutter_tester` 进程，测试体 420×870 逻辑像素、DPR=1，界面为真实 `BunnyMarketPage` / `mobileMarket(MobileAdmin)` 四页及真实 `BunnyHome` 入口；宿主数据由 `FakeHost` 通过 mock `minimax/bot-settings` 与 `bunny/ubuntu` 提供。

**口径**：`frames` = 测试绑定中 `scheduleFrame()` 去重后的新帧请求计数；`builds` = `debugOnRebuildDirtyWidget` 计数；`paints` = `debugOnProfilePaint` 计数；`ms` = `Stopwatch` 真实墙钟耗时，包含 `pump`/`pumpAndSettle` 测试绑定开销。这是 debug Preview 控件/调度测试，不是设备 UI 线程帧耗时、FPS 或功耗。

**样本规则**：startup、scroll、back 每个 fixture 先预热 1 次再取 7 次；tabs 预热 1 轮再取 5 轮；30 次进入退出先做 1 次预热再记录 30 次；`real_entry` 与 idle 为单次补充测量（无重复统计）。startup 的 cold 列是各测试进程第 1 次；N=0 首次进程还承担 Flutter test 首次编译缓存建立，因此 cold 值不能与后续 N 的 cold 直接比较，稳态列才用于比较。

#### 3.1 启动与首次打开（中位 / p95 / 最大；n=7）

| N | cold startup ms（frames/builds/paints） | 稳态 startup 中位/p95/最大（frames/builds/paints） | cold firstOpen ms（frames/builds/paints） | 稳态 firstOpen 中位/p95/最大（frames/builds/paints） | 每次首开 hostDelta（7 次相同） |
|---:|---|---|---|---|---|
| 0 | 2058.442（1/468/266） | 101.587 / 133.371 / 133.371（2/468/266） | 132.002（0/302/64） | 37.684 / 43.143 / 43.143（0/301/64） | `plugins.marketPage:2, account.catalog:1, plugins.versions:1, account.status:1` |
| 10 | 913.808（1/468/266） | 67.182 / 87.413 / 87.413（2/468/266） | 188.758（1/642/239） | 78.197 / 98.164 / 98.164（1/641/239） | 上列 4 项 + `plugins.list:1, ubuntu.status:1` |
| 100 | 819.790（1/468/266） | 53.405 / 71.299 / 71.299（2/468/266） | 174.517（1/687/239） | 61.146 / 102.804 / 102.804（1/686/239） | 上列 4 项 + `plugins.list:1, ubuntu.status:1` |
| 1000 | 807.918（1/468/266） | 53.397 / 85.613 / 85.613（2/468/266） | 187.094（1/732/239） | 62.535 / 99.441 / 99.441（1/731/239） | 上列 4 项 + `plugins.list:1, ubuntu.status:1` |

观察：稳态 startup 保持 2 帧、468 builds、266 paints，N=10/100/1000 比空目录中位 101.6 ms 低（空目录首次进程/顺序噪声与测试采集差异，不能据此断言空目录更慢）；首开 N>0 多 1 帧、多约 25–40 ms 中位，并多出 `plugins.list` 与 `ubuntu.status`。N=0 的目录页为空，`withState()` 没有 `installed/update/local` 行可合并，因此不调用 `list()` / Ubuntu status；N>0 第一页含已安装项 `cat0`（`scriptCount=1`），触发一次 `list` 与一次 `bunny/ubuntu.status`。

#### 3.2 滚动（先 jumpTo 1200，再跳到底触发 nearEnd 翻页；n=7）

| N | 中位 ms | p95 ms | 最大 ms | frames / builds / paints | 末偏移 | hostDelta（7 次相同） |
|---:|---:|---:|---:|---|---:|---|
| 0 | 9.314 | 11.469 | 11.469 | 3 / 20 / 4 | 132.9097 | {} |
| 10 | 45.959 | 52.671 | 52.671 | 4 / 335 / 184 | 650 | {} |
| 100 | 158.300 | 211.061 | 211.061 | 4 / 2780 / 382 | 5878 | `marketPage:1, catalog:1, versions:1, status:1` |
| 1000 | 140.320 | 173.776 | 173.776 | 4 / 2598 / 409 | 4898 | `marketPage:1, catalog:1, versions:1, status:1` |

观察：N=0/10 没有下一页，滚动无宿主调用；N=100/1000 在 nearEnd 加载第二页，每次滚动触发 4 类宿主调用并重建 2.6k–2.8k 个 widget、约 380–410 次 paint，耗时约 140–158 ms 中位（p95 174–211 ms）。N=100 与 N=1000 的 builds 差异（2780 vs 2598）并非线性关系，可能受测试绑定调度/噪声影响；本场景最多只加载 2 页，未穷尽 20 页。100/1000 滚动场景的 `withState` 未额外调用 `list`，因为第二页目录项不是已安装包名。

#### 3.3 四标签切换（预热 1 轮后 n=5；每次 frames 均为 8）

表中每格为“中位 / p95 ms；builds / paints；宿主调用”。

| N | Skills | 连接器 | 已安装 | 发现 |
|---:|---|---|---|---|
| 0 | 53.246 / 65.800；440 / 1064；`plugins.skills:1` | 63.945 / 64.775；574 / 1171；`bunnyMcp.list:1, plugins.mcpSources:1` | 61.070 / 63.910；502 / 1148；`plugins.list:1` | 57.009 / 73.206；380 / 1065；{} |
| 10 | 75.986 / 114.264；940 / 1267；`plugins.skills:1` | 47.355 / 66.179；656 / 1216；`bunnyMcp.list:1, plugins.mcpSources:1` | 45.578 / 61.673；667 / 1232；`plugins.list:1, ubuntu.status:1` | 57.447 / 73.458；720 / 1240；{} |
| 100 | 71.494 / 98.383；940 / 1267；`plugins.skills:1` | 46.733 / 84.465；738 / 1261；`bunnyMcp.list:1, plugins.mcpSources:1` | 47.234 / 53.376；667 / 1232；`plugins.list:1, ubuntu.status:1` | 56.737 / 61.671；765 / 1240；{} |
| 1000 | 86.092 / 116.974；940 / 1267；`plugins.skills:1` | 83.784 / 88.285；1066 / 1396；`bunnyMcp.list:1, plugins.mcpSources:1` | 57.715 / 63.961；667 / 1232；`plugins.list:1, ubuntu.status:1` | 75.637 / 85.103；810 / 1240；{} |

观察：切换任一标签固定触发 8 个新帧；每次进入 Skills/已安装都会重新向宿主取数据，进入连接器固定串行取 `bunnyMcp.list` 与 `plugins.mcpSources`；发现页使用已加载数据、无宿主调用。N=1000 的连接器 builds/paints 最高（1066/1396），Skills 中位上浮到 86.1 ms；N=0 连接器仍有基础设备/空列表重建（574/1171）。`MobileAdmin.list()` 的远程 MCP 合并分支未被当前 fixture 动态触发（已安装行 `servers` 为空）。

#### 3.4 返回聊天（市场路由 push/pop；预热后 n=7）

| N | 进入中位/p95/最大 ms | 进入 frames / builds / paints | 退出中位/p95/最大 ms | 退出 frames / builds / paints | 之后 20×100ms 帧数 | atChat | 进入 hostDelta |
|---:|---|---|---|---|---:|---|---|
| 0 | 77.571 / 95.087 / 95.087 | 7 / 869 / 356 | 20.529 / 25.286 / 25.286 | 6 / 224 / 96 | 全 0 | 全 true | marketPage:2, catalog:1, versions:1, status:1 |
| 10 | 74.592 / 88.308 / 88.308 | 7 / 1209 / 531 | 16.430 / 43.253 / 43.253 | 6 / 256 / 96 | 全 0 | 全 true | 同首开（含 list:1, ubuntu.status:1） |
| 100 | 81.506 / 100.428 / 100.428 | 7 / 1254 / 531 | 19.258 / 26.006 / 26.006 | 6 / 260 / 96 | 全 0 | 全 true | 同首开（含 list:1, ubuntu.status:1） |
| 1000 | 78.363 / 119.095 / 119.095 | 7 / 1299 / 531 | 18.540 / 22.481 / 22.481 | 6 / 264 / 96 | 全 0 | 全 true | 同首开（含 list:1, ubuntu.status:1） |

退出仅发生路由 pop 的 6 帧和 96 paints；返回聊天后稳定 2 秒无新帧、无额外宿主调用（`hostDelta` 仅包含进入市场的一次，退出后样本无新增；post 阶段 20×100ms frames 全 0）。

#### 3.5 切后台与销毁（单次）

所有 N 结果一致：`background10s`（inactive→hidden→paused + 100×100ms）frames 0 / builds 0 / paints 0 / hostDelta {}（测试体 ms 4.7–8.7 为 pump 开销）；`resume` frames 1 / builds 0 / paints 0 / hostDelta {}（1.2–1.5 ms）；`teardown`（替换为 `SizedBox` + pump）frames 2 / builds 15 / paints 1 / hostDelta {}（4.2–6.7 ms）；销毁后再过 10 秒 `destroy10s` frames 0 / builds 0 / paints 0 / hostDelta {}；`afterDestroy.hasScheduledFrame=false`、`transientCallbacks=0`，自打开后的总帧为 3（恢复 1 + 销毁 2）。销毁前后 `ProcessInfo.currentRss`：N=0 721,903,616→723,976,192（+2.07 MB）；N=10 765,145,088→765,210,624（+64 KB）；N=100 786,206,720→786,280,448（+72 KB）；N=1000 781,017,088→780,009,472（−0.98 MB）。无泄漏结论（单次、未 GC）。

#### 3.6 60 秒静置（Flutter：虚拟时钟 + N=0/100 真实墙钟）

| N | 虚拟时钟 600×100ms：frames / builds / paints | 虚拟 timers created/cancelled/fired/active；transient 前后；hasScheduledFrame | 虚拟 OS CPU→（Δ）/ RSS→（Δ）/ handles / sysLoad | 真实墙钟 60s：wall ms / CPU Δs / RSS Δ / handles Δ / hostDelta / sysLoad |
|---:|---|---|---|---|
| 0 | 1 / 14 / 48（第 0 次 pump 1 帧，其余 599 次 0 帧） | 0 / 0 / 0 / 0；0→0；false | CPU 13.625→13.671875（+0.046875 s）；RSS 712,257,536→715,882,496（+3,624,960 B）；handles 225→225；68→60 | 60,001.4 ms；CPU 13.6875→13.6875（0.000 s）；RSS 715,988,992→689,692,672（−26,296,320 B，−25.08 MiB）；handles 225→227（+2）；{}；54→44 |
| 100 | 1 / 14 / 59（第 0 次 pump 1 帧，其余 599 次 0 帧） | 0 / 0 / 0 / 0；0→0；false | CPU 10.109375→10.15625（+0.046875 s）；RSS 768,913,408→762,650,624（−6,262,784 B）；handles 226→226；53→52 | 60,002.0 ms；CPU 10.15625→10.171875（+0.016 s）；RSS 762,662,912→729,759,744（−32,903,168 B，−31.38 MiB）；handles 226→223（−3）；{}；53→31 |

补充：两组的**虚拟 60 秒**都只有第 0 次 pump 产生 1 帧（`frameEvents=[{"pump":0,"newFrames":1}]`），重建类型为 `EditableText×1, Actions×2, _ActionsScope×2, Builder×1, UndoHistory×1, Focus×1, _FocusInheritedScope×1, NotificationListener×1, Scrollable×1, _ScrollableScope×1, RawGestureDetector×1, _ScribbleFocusable×1`，之后 599 次 pump 完全无新帧、无重建/绘制、无宿主调用、无 Timer；`transientCallbacks` 前后均 0、`hasScheduledFrame=false`。这说明空闲期不存在周期刷新或插件轮询，唯一一帧发生在进入静置后的首个 pump（焦点/文本输入相关重建，不是周期帧）。

**虚拟与真实不可混用**：虚拟段用 FakeAsync 虚拟时钟模拟 600×100ms，实际测试体只耗 42.41 ms（N=0）/24.31 ms（N=100）；其中的 OS CPU 增量（约 47 ms）包含 600 次 pump 与两次 PowerShell 快照的 harness 开销，不是 60 秒真实空闲 CPU。真实段只在 N=0/100 用 `tester.runAsync(Future.delayed(60s))` 等 60 秒墙钟且期间不推进虚拟时钟/不 pump；测得 CPU 增量 0.000 s / 0.016 s、宿主调用 0，RSS 下降（−25.08 / −31.38 MiB，疑似分配器/引擎收缩，不能据此断言无泄漏）。**目录读取**：FakeHost 通道调用为 0（未直接采集 OS 文件读取）；**Guest 启动**：mock `bunny/ubuntu` 只会在 `MobileAdmin.list()` 调用 `status`，整个测试未出现 `start` 等 op，idle 期间 `hostDelta={}`，Guest 启动计数 0（并未实际启动 Guest）。**网络尝试**：Flutter 测试未在 OS/socket 层做全局拦截，只能确认 FakeHost 通道调用为 0 且控件路径不创建网络客户端；该边界在未执行项中列明。

虚拟静置测试末尾销毁：teardown frames 2 / builds 15 / paints 1，随后 10 秒虚拟静置 frames/builds/paints 全 0，`hasScheduledFrame=false`、`transientCallbacks=0`。

#### 3.7 真实 BunnyHome 入口（侧栏打开抽屉 → `bunny.drawer.plugins` → 四标签 → 返回；单次补充）

| N | 打开耗时（单次）ms | 打开 frames / builds / paints | 打开 hostDelta | Skills ms | 连接器 ms | 已安装 ms | 发现 ms | 返回 ms（frames/builds/paints） | 返回后 20×100ms 帧 | atChatAfterBack |
|---:|---:|---|---|---:|---:|---:|---:|---|---:|---|
| 0 | 195.185 | 9 / 2429 / 2144 | marketPage:2, catalog:1, versions:1, status:1 | 41.359 | 46.891 | 48.532 | 40.618 | 34.606（4/465/547） | 0 | true |
| 10 | 224.280 | 9 / 2769 / 2319 | 上列 + list:1, ubuntu.status:1 | 80.876 | 47.975 | 55.440 | 68.239 | 40.066（4/497/547） | 0 | true |
| 100 | 210.231 | 9 / 2814 / 2319 | 上列 + list:1, ubuntu.status:1 | 91.850 | 50.988 | 50.860 | 54.627 | 36.316（4/501/547） | 0 | true |
| 1000 | 204.883 | 9 / 2859 / 2319 | 上列 + list:1, ubuntu.status:1 | 76.935 | 83.170 | 54.140 | 54.290 | 39.411（4/505/547） | 0 | true |

四标签的 hostDelta 模式与 3.3 相同（Skills `plugins.skills:1`；连接器 `bunnyMcp.list:1 + plugins.mcpSources:1`；已安装 N>0 为 `plugins.list:1 + ubuntu.status:1`、N=0 仅 list；发现 {}）；返回 `BunnyMarketPage` 消失（`findsNothing`）、post 帧 0。真实入口的打开耗时/重建数比 3.1 的裸 `mobileMarket` push 更高（整棵 `BunnyHome` 与抽屉/路由过渡），但同为 9 帧。

#### 3.8 30 次进入退出（Navigator push/pop 市场路由；预热 1 次，记录 30 次）

| N | 周期中位 / p95 / 最大 ms | 每周期 host ops（首尾 30 次一致） | 30 次后 OS handles Δ | CPU Δs | 进程 RSS 起点 → 第 10/20/30 次 checkpoint → after（Δ） |
|---:|---|---|---:|---:|---|
| 0 | 79.440 / 88.103 / 98.663 | marketPage:2, catalog:1, versions:2, status:2 | 0 | 3.031 | 699,019,264 → 718,127,104 / 729,571,328 / 741,244,928 → 741,244,928（+42,225,664 B，+40.27 MiB） |
| 10 | 96.138 / 132.168 / 142.295 | 上列 + list:2, ubuntu.status:2 | +1 | 3.906 | 769,982,464 → 795,439,104 / 816,001,024 / 835,739,648 → 835,739,648（+65,757,184 B，+62.71 MiB） |
| 100 | 78.327 / 97.735 / 141.843 | 上列 6 项 | +1 | 3.422 | 743,473,152 → 766,967,808 / 796,438,528 / 844,345,344 → 844,677,120（+101,203,968 B，+96.52 MiB） |
| 1000 | 82.896 / 108.946 / 133.191 | 上列 6 项 | +1 | 3.641 | 798,519,296 → 813,604,864 / 846,565,376 / 862,875,648 → 862,875,648（+64,356,352 B，+61.37 MiB） |

补充：所有 N 在第 30 次退出后 2 秒静置中 `frames=0`、`hasScheduledFrame=false`、`transientCallbacks=0`；句柄基本稳定（0 或 +1）。每周期都会重新打开市场路由、首次读缓存页+实时目录页并重复 `versions/status`（N>0 还重复 `list/ubuntu.status`）两次；整个 30 次测试（含 1 次预热）总计 N=0 为 marketPage 62 / catalog 31 / versions 61 / status 61，N>0 为 62/31/61/61/61/61。**异常轨迹**：进程 RSS 在 10/20/30 checkpoint 持续上升，N=100 增长最大（+96.52 MiB），直到第 30 次仍未见平台；这是 `flutter_tester` 未显式触发 Dart VM GC 的结果，不能直接判定为产品泄漏，但必须列为复验风险，见剩余风险。

### 4. 并行噪声记录

整机 `Win32_Processor.LoadPercentage`（只采样整机负载，不采集其他应用信息；宿主当时有并行会话/工作树，未绑核）：

| 套件 | 各 fixture 采样（before → after） |
|---|---|
| Node prepare | N=0 48→62；N=10 13→0；N=100 68→51；N=1000 17→21 |
| Node measure | N=0 54→54；N=10 2→4；N=100 42→51；N=1000 15→23 |
| Node cycles | N=0 51→28；N=10 1→18；N=100 48→31；N=1000 28→21 |
| Node idle | N=0 37→0；N=100 28→8 |
| Node limit | 28→26 |
| Flutter runner（含 idle/真实等待） | N=0 23→59；N=10 84→60；N=100 65→66；N=1000 67→39 |
| Flutter idle 内部 OS 快照 | N=0 虚拟 68→60、真实 54→44；N=100 虚拟 53→52、真实 53→31 |

LoadPercentage 在 0–84 之间波动，说明宿主并非安静环境；小样本毫秒差（例如 45–60 ms 区间）不能过度解读，结论以量级、计数器和线性趋势为主。

## 预期与实际（异常/对照）

| 项目 | 预期（复现假设） | 实际 | 影响/判断 |
|---|---|---|---|
| Node 空闲无周期活动 | 60s 内无请求/Timer/网络 | 请求 0、产品 Timer 0、网络/解压/哈希 0；RSS 下降；CPU 32/203 ms（前 30 秒 32/188 ms、后 30 秒约 0/15 ms；未进一步归因） | 与预期一致；无后台轮询迹象（仅 Node store 层） |
| Flutter 空闲无周期帧 | 静置期间无新帧/无 Timer/无宿主调用 | 第 0 次 pump 有 1 帧/14 builds（焦点/文本重建），其后 599 次 pump 全 0；Timer 0、hostDelta {}、true→false 帧调度结束 | 基本符合；进入静置首帧不计为周期刷新 |
| 1000 项冷启动 | 解析/解压/哈希随技能线性上升，冷启动显著变慢 | 中位 1.87 s（首 2.36 s），空目录 2.0 ms；每 init 约 1000 deflate/1040 hash/40 JSON.parse | 与预期一致，是当前最重路径 |
| 1000 个已安装插件 | 128 条记录上限应拒绝超限 | 第 128 个（用户已装 127 + 内置 1）报 LIMIT；51 项目录页报 invalid_page | Fixture 改用 20 包×50 技能+20 页；产品限制应按设计记录，不作为缺陷 |
| 市场缓存写成本 | 单页写入应远小于读；不应放大 | 中位 5.4–10.5 ms、最大 18.25 ms，空目录也约 6.1 ms；比列表读高 2–3 个数量级 | 写放大值得优化；高页数时每页一次写会累积 |
| 30 次进入退出资源回落 | 帧/句柄/Timer 回落，RSS 稳定或回落 | 帧=0、句柄 0/+1；但进程 RSS 增长 +40.27 至 +96.52 MiB 且 checkpoint 单调上升 | **异常，未判定泄漏**；需真机/Profile/强制 GC/堆快照复验 |
| Windows Node 基线 | V10 在 POSIX 上 72 项通过 | 无 shim 27/45，shim 72/72；失败为 `INVALID_SKILL` 路径差异 | 宿主差异，不修改产品；报告与工具均标注需 shim 运行 |

## 静态观察（基线代码路径）

1. **启动全量重解析与压缩（Node store）**：`dsh-go/tooling/bunny-plugins/mobile.mjs:221-257` 在每次 `mobilePlugins()` 调用时读取 `bunny_mobile_plugins_v1` 全表，对每行 `sha(row.body)` 校验、`JSON.parse`、`decode`，再 `parse()` 走 `archive.mjs:20-78` 的 ZIP 解包（yauzl，逐项校验 CRC）与 `archive.mjs:82-146` 的 `parsePackage`（`SkillRegistry.refresh()` 扫描每个 SKILL.md、scripts/references/资源），随后 `mobile.mjs:103` 对每个技能调用 `skill-snapshot.mjs:13-24` 的 `compactSkill`，其中 `pack()`（`skill-snapshot.mjs:6-11`）对 JSON 元数据做 `deflateRawSync`。启动路径没有持久化的已校验元数据缓存，也没有按需解析；这是 N=1000 冷启动 1.87 s 的根因。`bunny-preview.mjs:464-469` 在 Preview 启动时即等待 `mobilePlugins(...)`，`/plugins` 路由在 `bunny-preview.mjs:1856-1868` 转发请求。
2. **请求路径与缓存**：`mobile.mjs:408-410` 将 `marketPage` 直接转到 `market-cache.mjs`；`mobile.mjs:443-462` 的 `versions` 对最多 1000 条 entries 做线性 map；`mobile.mjs:463-489` 的 `list` 每次查询 `bunny_local_previous_v1` 元数据并重建 rows/scriptCount；`mobile.mjs:490-499` 的 `skills()`（`259-275`）每次全量 `flatMap` 所有包/技能并生成闭包，`view` 每次重新 `skills().find` 后读 `s.read()`，触发一次 `inflateRawSync`+JSON.parse（`skill-snapshot.mjs:19-22`）；`turn()` 有进程内 `catalogs` 缓存（`mobile.mjs:276-296, 297-307`），但任何 `commit` 会 `catalogs.clear()`（`mobile.mjs:218`）。请求整体经 promise 队列串行化（`mobile.mjs:633-645`）。
3. **市场缓存写放大**：`market-cache.mjs:3-27` 的 `publicPage` 限制每页 ≤50 项、白名单字段；`33-45` 每次读缓存都 `JSON.parse`+校验；`46-64` 每次写都开启 `SAVEPOINT`，在 cursor 为空时先 `DELETE FROM bunny_market_public_v1` 清空全链，再 `INSERT OR REPLACE`，并执行按 `rowid DESC LIMIT -1 OFFSET 19` 的旧页裁剪。`mobile_bridge.dart:198-239` 的 `MobileAdmin.page()` 对每个 live 页调用 `project()`（`140-196`：先请求 `plugins.versions`，再串行 `accountCall('status')`），随后才写 `marketPage` 缓存（`224-229`）；缓存页与 live 页分别调用 `project()`，解释了 30 次循环中每次打开 `versions:2, status:2` 的重复链路。
4. **Flutter 宿主串行链**：`mobile_bridge.dart:30-58` 的 `list()` 先请求 `plugins.list`，若 remote 且有 servers 则串行请求 `mcpSources` 与原生 `bunnyMcp list`（本 fixture 未触发），若任一插件 `scriptCount>0` 再串行调用 `bunny/ubuntu.status`；每次进入已安装/发现合并都重新执行。`MobileAdmin.list()` 无缓存，页面切换/重复进入会重复查询。`MobileAdmin.project()` 每页都调 `versions` 与 `account.status`，没有把同一打开/同一缓存页的账号状态复用。
5. **市场 UI 重复加载与全量过滤**：`market_page.dart:131-137` 在 `initState` 后 frame 中 `reload()`；`182-226` 对第一页总是先读缓存（`cached:true`）再发 live 目录请求，live 页走 `project()` 并写缓存；`accept/withState`（`105-127`）在存在 `installed/update/local` 行时调用 `admin.list()`（打开时多一次 list/Ubuntu status）；`merge`（`154-180`）每页都从已有页与当前页重建 rows/tags 映射并限制 `seen.length < 20`；`build`（`344-352`）每次重建都对已加载全部条目做 tag 过滤与四个字段 `join(' ').toLowerCase().contains(keyword)`，`ListView.builder`（`424-430`）只对可见项惰性构建；`nearEnd`（`147-150`）在距底 240 触发下一页；`filter` 有 300 ms 防抖计时器（`228-236`），`dispose` 取消（`140-145`），这是空闲期唯一找到的插件页 Timer，但不会在未输入时挂起。
6. **Skills/连接器/已安装页面**：`mobile_pages.dart:457-462` 把 `mobileMarket` 接到 `MobileSkills` 与 `MobileMcpPage`；`MobileSkills` 在 `initState` 调 `load()`（`471-507`），每次启用/删除仍整页重拉 `plugins.skills`（`618-624, 531-545`），build 为 `ListView.builder`（`549-654`）。`MobileMcpPage`（`mcp_page.dart:13-38`）在 `initState` 和每次 `resumed && active` 时 `load()`，`load()`（`40-66`）先 `bunnyMcp.list`，active 时再 `plugins.mcpSources`；build（`182-210, 240-268`）使用非惰性的 `ListView(children: [...rows.map(service)...])` 一次性构建全部服务与设备卡，不随视口惰性化，N=1000 连接器页 builds/paints 最高。`BunnyPluginsPage`（`plugins_page.dart:90-137`）进入即拉 `list()`，卡片（`198-243`）用单个 Text 展示该包全部 Skills（`skills.join('\n')`，单包最多 64 技能），可见卡片排版成本会随单包技能数上升；外层 `ListView.builder` 惰性（`155-197`）。外层标签切换（`market_page.dart:408-421`）每次切换销毁/重建对应页面（`KeyedSubtree`/`ValueKey(revision)`），所以每次都会重新加载 Skills/连接器/已安装。
7. **真实入口**：`bunny_home.dart:2193-2196` 的 `_openPlugins` 每次 push 新 `BunnySlideRoute` 和新的 `MobileAdmin(_taskCall)`；`_taskCall` 定义在 `2149-2150`；抽屉的 `onPlugins` 接线在 `3475` / `3507`。没有跨打开的目录/账号缓存；路由关闭后页面状态销毁，下一次重新走缓存页+live 页链路。
8. **产品限制与路径**：`mobile.mjs:192-200` 在 `commit()` 检查 `records.has(id) || records.size < 128` 与总字节 ≤32,000,000（计入 `state.bytes` 长度）；因此内置记录加已装记录合计 128 条为上限。Windows 宿主 `INVALID_SKILL` 的来源为 `mobile.mjs:25-66` 的 `standalone()` 调用内联 `SkillRegistry`，根因与宿主 shim 边界见 `posix-path-hook.mjs:1-8`；未改产品生成物或上游 pin。

## 最重三条路径与低开销改进建议

### 1. Node 冷启动全量解析/压缩（最重）

**证据**：空目录 2.05 ms → 1000 技能 1867.79 ms 中位、2360.25 ms 首次（n=6，ZIP 合共 393,640 B）；统一计数窗口每次初始化约 1000 次 `deflateRawSync`、1040 次 `createHash`、40 次 `JSON.parse`，与 `mobile.mjs:233-251` 对每行重新 `parsePackage` + `compactSkill` 对应。`bunny-preview.mjs:464-469` 在运行时启动路径同步等待它，会直接推迟 Preview 就绪。

**低开销建议**：
- 在 `bunny_mobile_plugins_v1` 行内或同库缓存“行 checksum/revision → 经官方校验器验证后的轻量技能元数据/已 compact 的 skill 快照”，启动时只做轻量行校验并复用快照，校验失败或解析器版本变化再回退全量 `parsePackage`；保留官方验证器并在首次安装/更新和快照校验失败时执行完整校验，不能跳过未验证内容的信任边界。
- 把 `compactSkill` 的 deflate 从启动扫描移到首次读取（`view`/脚本资源访问）或改为持久化存储；启动只保留名称/描述/能力摘要，避免每次启动对全部技能重新压缩。至少可先验证“持久化 compact 快照 + 校验和键”对 1000 场景的收益。
- 若安全模型要求启动验证全部字节，也至少把逐包解析/解压改为按需懒加载（先构造 id/修订/能力索引），避免在就绪前串行处理 20 包 1000 技能；把解析成本移出启动关键路径。

### 2. Flutter 首开/翻页/切标签的串行宿主链与重复加载

**证据**：N>0 单次首开有 6 类宿主调用（`marketPage` 2、`catalog` 1、`versions` 1、`status` 1、`list` 1、`ubuntu.status` 1）；30 次进入时因为缓存页与 live 页各投影一次，每周期变成 `versions` 2、`status` 2、`list` 2、`ubuntu.status` 2、`marketPage` 2；滚动第二页 140–158 ms 中位、每次 4 类宿主调用、2598–2780 builds；四标签切换 46–86 ms 中位且每次固定 8 帧；N=1000 连接器 1066 builds/1396 paints；30 次进入每周期重复上述链路（共 61 次 list/versions/status/ubuntu 等）。

**低开销建议**：
- `MobileAdmin.page()` 分开缓存命中与 live 刷新：缓存页只在 dirty/修订变化时重新 `project()`；同一次打开内复用 `account.status`（一次固定登录态查询）和 `versions` 结果，必要时并行而不是在 `project()` 里串行 `versions` → `status`。缓存页和 live 页避免同时执行两套 `project()`/`list()`。
- `BunnyMarketPage.load()` 在缓存已可展示时，不要无差别地再次合并同一首屏的 live 页并触发 `withState`/`list()` 两次；只在缓存缺失/过期/显式刷新时全量同步。目录写入合并为一次批量保存（或在页面级合并写），减少每页一次 `marketPage` 往返。
- 标签切换保留页面状态或复用已加载数据，至少避免每次切换都重建整个页面并重新拉 `plugins.skills`/`plugins.list`/`mcpSources`；仅有写入或修订变化时失效。`MobileAdmin.list()` 可按插件修订缓存同一打开内的 result，避免在发现页 withState、已安装页、30 次循环里反复执行。
- 把加载状态/进度条等短生命周期 setState 从包含列表的大 build 中隔离（`ValueListenableBuilder`/局部子树），降低翻页时 2600+ rebuild；连接器页改为 `ListView.builder`（目前 `mcp_page.dart:185-268` 一次性构造所有子项），已安装卡片默认折叠 `skills` 或按需展示（`plugins_page.dart:238-243` 当前拼接全部技能名）。

### 3. 市场缓存写放大与全量过滤/重建（并伴随 30 次进入 RSS 未回落）

**证据**：`market_write` 中位 5.4–10.5 ms、最大 18.25 ms（空目录也约 6.1 ms），远高于 `market_read` 中位 0.02–0.36 ms；`market-cache.mjs:52-58` 每次写执行 SAVEPOINT +（首屏）`DELETE` 全表 + `INSERT OR REPLACE` + 裁剪子查询。UI 每次 `build` 全量 `join/toLowerCase/contains`（`market_page.dart:344-352`），`merge` 每次重新合并所有页（`154-180`）。30 次进入退出后进程 RSS 增长 +40.27 至 +96.52 MiB，checkpoint 单调上升且未回落，同时帧/句柄已回落。

**低开销建议**：
- 缓存写按页/按事务合并（例如一次打开只写一次缓存批，或首屏刷新成功后再补写分页），首屏刷新时只清理受影响的旧页链而不是每次重走 `DELETE` + 插入全表；避免内容与修订未变化时重复 `market_write`。写放大与 SQLite `SAVEPOINT`/页大小/同步设置有关，可在性能分支上单独测量 WAL/单事务批写的收益，先加基准再做产品改动。
- 在 `project()` 生成行时预计算一次小写搜索字段（title/name/description/author），`build` 按 `(data revision, keyword, tag)` 记忆化过滤结果，避免每次 widget 重建对全部已加载行重新 `join`+`toLowerCase`；`merge` 可增量追加 rows/tags 而非从零重建。
- 对 30 次进入 RSS 未回落做专项复验：在真机 Profile 或开启 VMService 的 Flutter 测试中强制 GC、抓 heap snapshot/Retained size，区分 Dart 引擎未回收、`flutter_tester` 绑定缓存、图片/字体缓存或产品对象残留；在结论前不要把它记为“无内存泄漏”。同时保留路由退出后 `frames=0/hasScheduledFrame=false/transientCallbacks=0` 的回归断言。

## 未执行项与边界

1. **V11 复验未执行**：尚未提供 V11 集成 SHA；本文所有结果只对应 V10 基线 `42fed1c6`，不能声称 V11 已验证。收到 SHA 后需重跑两套基准和 V10/V11 回归，更新 SHA、结果和结论。
2. **真机/构建/发布项未执行**：未连接 Android 手机、未打 APK、未运行真实 Guest/Ubuntu、未在 Release/Profile 模式下测 UI 帧、功耗、热、FPS/jank；未用真机验证 Android 独立 UID Node 与官方宿主的完整链路。电脑指标不换算手机数字。
3. **真实外部路径未执行**：未使用真实 MiniMax 账号、OAuth/MCP 登录、付费模型、生产服务或真实网络；所有数据、目录页、MCP 服务、Ubuntu status 均为本地合成/mock。未测试真实插件下载、安装授权、更新/回退确认流程。
4. **未覆盖分支**：`MobileAdmin.list()` 的远程 MCP 合并分支（`mobile_bridge.dart:36-50`，需 installed rows 带 non-empty servers + remote）未动态触发，仅静态观察；真实 OAuth/令牌刷新/原生保险库路径未验证。Flutter 全局网络/socket 与 OS 文件读取未直接插桩（只有 FakeHost 通道计数与 Node 计数）；N=10/1000 的 idle 用例按设计提前返回；滚动仅触发第二页加载，未穷尽 20 页。`real_entry` 与 idle 为单次补充样本，无重复分布。
5. **未跑的其他套件**：未跑 Linux 宿主复跑（Windows shim 仅宿主适配）、全仓测试、CI/KVM/Python/JVM 套件；未验证完整 APK 构建或签名。`test_api 0.7.12` 离线环境与锁文件 `0.7.14` 差异需由主控在锁定环境再验。
6. **30 次进出 RSS 异常**：仅记录到 `flutter_tester` 进程 RSS 未回落（+40.27 至 +96.52 MiB），没有强制 Dart GC、堆快照或真机 Profile 证据，不能判定为泄漏，也未验证修复。
7. **计时噪声**：宿主并行负载高（LoadPercentage 0–84），未绑核/隔离；Node n=6/7 与 Flutter n=5/7 的 p95 分位对小样本接近最大值，绝对毫秒数有小幅漂移；Node 原生 OS 文件 read 与 Flutter socket 层均未做 syscall 级计数。所有阈值只用于本轮基线，不构成产品性能门禁。

## 剩余风险

- **架构风险**：只要 `mobilePlugins()` 启动仍全量重新解析并压缩每个技能，已装技能增长到数百/一千时启动成本会持续线性上升；Android 上独立 Node 启动预算比桌面更紧，需在设备上复测。
- **重复访存风险**：每次打开市场/切标签/30 次进出都重复 `versions/status/list/ubuntu.status/skills/mcpSources`，N=1000 连接器页非惰性 ListView + 已安装卡全量 skills 文本会放大主线程构建成本；当前 Preview 数值未转换为设备帧预算。
- **缓存写风险**：首屏 `DELETE` 全表 + 每页 savepoint 写在真实 SQLite/闪存设备上的抖动尚未测量；网络/账号失败重试下缓存链与 UI 重复加载可能进一步放大。
- **内存风险**：Flutter 30 次进出 RSS 增长未解释；在真机 Profile/VMService 复验前不能排除页面/路由/闭包引用或引擎缓存积累。
- **环境与结论风险**：Windows host shim、离线 pub 版本差异、合成小 ZIP 体积与真实插件包（更多 references、脚本、资源）不同；V11 若改动 store/UI/bridge，当前 V10 行号与数值可能变化。报告中的 `42fed1c6` 行号需在 V11 SHA 到来后重新核对。

## 复现证据索引

工具使用、依赖安装、精确命令与测量口径详见 `dsh-go/tooling/bunny-reliability/v11-idle/README.md`。核心复现命令：

```powershell
# Node 基准（约 2.5–3 分钟，含 0/100 各 60s 真实静置；临时数据库自动清理）
$env:V11_GIT_SHA='42fed1c6c0fb38e545a06926d76c25b0d4a9c5af'
node D:/mbotapp-qa-v11-idle/dsh-go/tooling/bunny-reliability/v11-idle/node-store-run.mjs --out D:/mbotapp-qa-v11-idle/dsh-go/tooling/bunny-reliability/v11-idle/results --tmp D:/tmp/v11-idle

# Flutter Preview 基准（4 个独立 flutter test 进程；N=0/100 自动真实 60s idle）
node D:/mbotapp-qa-v11-idle/dsh-go/tooling/bunny-reliability/v11-idle/flutter-idle-run.mjs --out D:/mbotapp-qa-v11-idle/dsh-go/tooling/bunny-reliability/v11-idle/results --app D:/mbotapp-qa-v11-idle/dsh-go/app --flutter D:/toolchains/flutter/bin/flutter.bat --fonts D:/toolchains/test-fonts
```

| 证据文件 | 内容 | SHA256 |
|---|---|---|
| `dsh-go/tooling/bunny-reliability/v11-idle/results/node-results.json` | Node 4 fixture prepare/measure/cycles、0/100 idle、limit、meta、warnings（56,237 B） | `55C606BC6047AB3CF475218D04CDD428392721CF7F677E2A9A5BE128BFC3D1A2` |
| `dsh-go/tooling/bunny-reliability/v11-idle/results/flutter-results.json` | Flutter 4 个进程的退出码、stdout tail、内嵌结果、噪声（206,620 B） | `217CC7F074DBDF39DE5C9B635B4BE3C0CB02EBA0D385AAD6C175221C0248A239` |
| `dsh-go/tooling/bunny-reliability/v11-idle/results/flutter-0.json` | N=0 全量样本（37,043 B） | `FB7CBE27F82B84D4CB42B0947B33E4DD9F3BF047A6CBB4F3CBEF27FDA3D5F171` |
| `dsh-go/tooling/bunny-reliability/v11-idle/results/flutter-10.json` | N=10 全量样本（38,933 B） | `3BA4DD440E224ACDAB55475060465722C367D6E26EE2ACB2547096C6AA4881F6` |
| `dsh-go/tooling/bunny-reliability/v11-idle/results/flutter-100.json` | N=100 全量样本（42,649 B） | `129A725CBF3554D6781093FD36576D7233349715E55B32919C3504F9D2D33C0B` |
| `dsh-go/tooling/bunny-reliability/v11-idle/results/flutter-1000.json` | N=1000 全量样本（40,863 B） | `0342EDE7F0E56F3161B4F33F5A16BF11DC39DBA72497887099A12A7673EB1936` |

所有结果 JSON 的 `meta` 记录 Node/Flutter 版本、平台、基线 SHA、生成物 sha256、时间与临时目录；未含真实账号、凭据或用户数据。临时 SQLite 与包内分析副本已清理；结果与脚本可复现，但请按“未执行项”在 V11 SHA、真机/Profile 与锁定依赖环境中补充验证后再作发布判断。

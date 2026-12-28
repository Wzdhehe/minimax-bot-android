# 电脑 MCode 3 · 插件空闲与资源开销（V11 同口径复验）

> **状态声明**：本报告是 V11 插件空闲与资源开销的独立 QA 复验。基线为 `fix/v11-combined @ 685b0a634403a460a514de7533bb7d2e2426abcb`，独立工作树 `D:/mbotapp-qa-v11-idle-recheck`，分支 `qa/v11-idle-recheck`。V10 对照值来自旧任务保留产物（已逐文件复制到 `v10-baseline/` 并核对 SHA256），本次未改写旧工作树 `D:/mbotapp-qa-v11-idle` 或主工作树 `D:/mbotapp`。
>
> 约束执行：只新增 `docs/research/v11-idle-recheck/` 与 `dsh-go/tooling/bunny-reliability/v11-idle-recheck/` 下文件；未修改产品源码、原有测试、依赖、构建、上游 pin、CI 或签名；未连接手机、未打 APK、未访问真实账号/凭据/付费模型/生产服务；仅使用合成账号、合成插件、临时目录、本地模拟传输和假模型。测试不削弱既有断言或权限检查。所有指标来自 Windows 11 宿主机上的 Node 24 子进程和 `flutter_tester` debug Preview 控件测试，**不能换算为 Android 手机功耗、FPS 或 jank**。

## 实测状态表

| 验证项 | 入口/命令摘要 | 通过 | 失败 | 跳过/设计内跳过 | 结果摘要 |
|---|---|---:|---:|---:|---|
| V11 Node 回归 | `bunny-plugins` 下 `node --test ... mobile.test.mjs test.mjs store-v10.test.mjs store-v11.test.mjs`（Windows 测试用 POSIX path shim） | 85 | 0 | 0 | 退出 0，85/85 |
| Node 插件基准（V11，0/10/100/1000 + limit） | `node-store-run.mjs`，每档独立子进程：prepare/measure/cycles/cycles100/composer，0/100 另做 60s idle，最后 limit | 23 子进程 | 0 | 0 | `warnings=[]`，全部 exit 0；127 安装上限与 51 页 `invalid_page` 复现 |
| Flutter Preview 基准（V11） | `flutter-idle-run.mjs`，每档独立 `flutter test` 进程，每进程 9 个 testWidgets | 45 个 testWidgets（5 次进程：N=0/100/1000、N=10 慢跑、N=10 复跑） | 0 | N=10/1000 的真实 60s 静置按设计不执行（只做虚拟 60s） | 全部 exit 0；主表用复跑后的 N=10，慢跑原结果保留 |
| V11 新功能与资源测试 | `v11_composer_test.dart`，4 个 testWidgets | 4 | 0 | 0 | 4/4，约 29s；500 次目录读取、30 次进出/后台、加号技能/插件/斜杠/搜索/取消/重选/发送前校验 |
| 100 次进出内存专项 | `flutter-memory-run.mjs` → `v11_memory_test.dart --enable-vmservice --concurrency=1` | 4/4 fixture（每档 100 次进出） | 0 | 0 | VM Service 可用；6 断点 GC profile、堆快照、保留路径全部落盘 |
| 独立优化原型 | `node-prototype-run.mjs` + `v11_prototype_test.dart` | Node 3 场景 + Flutter 1 testWidgets | 0 | 0 | 完整性/等价性反例均通过；收益与边界见 3.1–3.4 |
| N=0 异常定向复测 | 独立进程仅跑 `30 enter exit cycles` / `real BunnyHome entry open tabs back` | 2 | 0 | 0 | ee30 复测 91.7ms；real_entry 复测 545.6ms，仍偏慢，见“未确认项” |
| 完整既有 Flutter 回归 | — | — | — | 未执行 | 本次只跑 Node 回归、V11 基准/专项测试；见“未执行项” |
| Android 真机/APK | — | — | — | 未执行 | 无设备、无 APK、无 ARM64 验证 |

## 基线、环境与口径

- 基线：`fix/v11-combined @ 685b0a634403a460a514de7533bb7d2e2426abcb`；工作树 `D:/mbotapp-qa-v11-idle-recheck`，分支 `qa/v11-idle-recheck`。
- 环境：Windows 11 10.0.26300 x64；CPU `13th Gen Intel(R) Core(TM) i5-13500HX`（20 逻辑核）；Node `v24.14.0`；Flutter `3.47.9` / Dart `3.13.7`（`D:/toolchains/flutter`）；测试字体 `D:/toolchains/test-fonts`；`PUB_CACHE=D:/android-setup/pub-cache`。
- 生成物：按 `dsh-go/tooling/bunny-plugins/build.mjs` 构建 gitignore 的 `mobile.generated.mjs`，SHA256 `d5106f9c4d9d8a8eec390dfb9b9261dce98566ff78becdd5f2f5b10388742915`；不提交该生成物。
- V10 对照：旧 V10 工具与结果原样保存在 `dsh-go/tooling/bunny-reliability/v11-idle-recheck/v10-baseline/`，复制后逐文件 SHA256 与旧工作树一致。**本次没有重新运行 V10 产品代码**，V10 数值来自该保留基线结果；V11 使用同 fixture 结构、同测量定义复跑。
- 数据规模定义（重要）：产品真实上限是**已安装插件 127 个**（含内置记录总量 128，`mobile.mjs:216`），市场单页最多 50 项（`market-cache.mjs:5`），客户端最多 20 页（`market_page.dart:181`）。`1000` 场景是 **20 个合成包 × 50 个技能、20 个目录页**，不是 1000 个已安装插件；报告同时给出真实 127 limit 探针结果。
- 测量定义：`frames` 为测试绑定去重后的 `scheduleFrame` 新帧请求数；`builds` / `paints` 为 debug 回调计数；`ms` 为 `Stopwatch` 真实墙钟，包含 `pump/pumpAndSettle` 测试绑定开销。进程 CPU/RSS/句柄由 PowerShell 对目标 PID 的 `Get-Process` 统计（Flutter 用 `ProcessInfo.currentRss` 补充）；并行噪声只用 `Win32_Processor LoadPercentage` 采样，不采集其他应用信息。
- 单位：内存统一为 MiB（1024² 字节）；原始 JSON 保留字节原值。节点耗时单位 ms（另有标注除外）。
- 样本：Node `coldInit` 每档 n=6（首次 + 5 次重复），稳态 n=7（`market_write` n=5）；Flutter startup/scroll/back 先预热再取 7 次，tabs 每档 5 轮，30 次进出 1 次预热 + 30 次记录；real_entry、idle 为单次补充测量。N=10 首次完整运行整体异常慢（wall 84,963ms，稳态 cache startup 中位 291.2ms），已保存为 `results/flutter-10-run1-slow.json` 并在新进程复跑（wall 19,467ms）；主表使用复跑结果 `results/flutter-10.json`，`summary.json` 同时保留 `10-first-run-slow` 与 `10`。

## 一、动态复现：V10 / V11 同口径对照

### 1.1 Node 插件 store 基准

#### 冷启动 `await mobilePlugins(db)`（每档独立子进程，n=6：首次 / 中位，ms）

| N（合成规模） | V10 首次 / 中位 | V11 首次 / 中位 | 说明 |
|---:|---:|---:|---|
| 0 | 12.14 / 2.05 | 11.95 / 1.66 | 空 store |
| 10 | 200.35 / 51.26 | 49.37 / 12.92 | 1 包 × 10 技能 |
| 100 | 127.18 / 64.07 | 176.60 / 91.15 | 2 包 × 50 技能；V11 此档高于 V10，样本仅 6 且宿主噪声大 |
| 1000 | 2360.25 / 1867.79 | 634.34 / 528.63 | 20 包 × 50 技能+20 页；合成压力，不是安装上限 |

V11 在 1000 合成压力下冷启动中位约为 V10 的 28%，但 N=100 档出现反向差异；不能只取有利档位外推。

#### 预热后稳态（中位 ms；`list` / `market_read` / `market_write`；n=7，写 n=5）

| N | V11 list | V11 market_read | V11 market_write | V10 list | V10 market_read | V10 market_write |
|---:|---:|---:|---:|---:|---:|---:|
| 0 | 0.020 | 0.018 | 5.76 | 0.019 | 0.017 | 6.10 |
| 10 | 0.028 | 0.035 | 5.69 | 0.135 | 0.208 | 7.38 |
| 100 | 0.063 | 0.112 | 6.25 | 0.036 | 0.095 | 5.37 |
| 1000 | 0.068 | 0.174 | 5.98 | 0.215 | 0.356 | 10.54 |

稳态读路径 V11 在 10/1000 档明显低于 V10；`market_write` 在合成 1000 档约 6ms vs 10.5ms，仍由 SQLite 持久化主导（见原型 3.3）。稳态下网络、inflate、deflate、hash、JSON.parse 计数均为 0；唯一例外是 `market_read` 按现有实现校验缓存页时 1 次 `JSON.parse`（V11/V10 相同口径）。

#### 60 秒真实静置（Node，N=0 与 N=100）

| 版本/N | elapsed ms | 进程 CPU（user+sys） | RSS Δ（MiB） | OS 句柄 Δ | 产品 Timer 峰值/残留 | 网络/请求 | DB ops | 计数（inflate/deflate/hash/JSON.parse） | 宿主 sysLoad 前→后 |
|---|---:|---:|---:|---:|---|---|---|---|---|---|
| V10 / 0 | 60,013 | 32 ms | −4.48 | +1 | 0 / 0 | 0（ops {}） | — | 0 / 0 / 0 / 1* | 37 → 0 |
| V11 / 0 | 60,018 | 63 ms | −4.73 | +1 | 0 / 0 | 0（ops {}） | 全 0 | 0 / 0 / 0 / 0 | 6 → 65 |
| V10 / 100 | 60,021 | 203 ms | −10.52 | +1 | 0 / 0 | 0（ops {}） | — | 0 / 0 / 0 / 1* | 28 → 8 |
| V11 / 100 | 60,023 | 125 ms | −10.52 | +1 | 0 / 0 | 0（ops {}） | 全 0 | 0 / 0 / 0 / 0 | 2 → 36 |

`*` V10 的唯一 `JSON.parse=1` 是 idle 窗口起点的 harness `osSnapshot()` PowerShell JSON 解析噪声；V11 的计数窗口内为 0。V11 idle 期间 `requestsDuringIdle=0`、`ops={}`、`dbOps` 全 0。OS 句柄 +1 未进一步区分是采样 PowerShell 波动还是运行时句柄，按实记录。Node 子进程不启动 Guest；Guest 启动计数为 0。

#### 存储 API 循环（Node，--expose-gc，cycles30 / cycles100）

| N | V11 cyc30 中位 / p95 ms | V11 cyc30 RSS Δ | V11 cyc100 中位 / p95 ms | V11 cyc100 RSS Δ | V11 cyc100 句柄 Δ | V10 cyc30 中位 ms |
|---:|---:|---:|---:|---:|---:|---:|
| 0 | 0.061 / 0.381 | −32,768 B | 0.155 / 0.409 | +671,744 B | +1 | 0.031 |
| 10 | 0.104 / 0.312 | +180,224 B | 0.051 / 0.225 | +1,044,480 B | 0 | 0.161 |
| 100 | 0.131 / 0.398 | +831,488 B | 0.106 / 0.370 | +4,710,400 B | 0 | 0.410 |
| 1000 | 1.037 / 1.601 | −2,547,712 B | 0.746 / 1.064 | +26,628,096 B | 0 | 3.163 |

V11 cycles100 在 N=1000 的循环段 heapUsed 峰值 47.2MiB，末端强制 GC 后回到 17.4MiB，但 RSS 仍高 +25.39MiB（26,628,096 B），句柄不变；这更像 V8/运行时堆页未归还而非 store 对象持续增长，但未做更细的分配归属确认，不单独据此判定泄漏。cycles100 计数中 `JSON.parse=13` 来自 6 次 checkpoint 的 `osSnapshot` 解析（harness 噪声），store 网络/inflate/deflate/hash 均为 0。

#### 500 次目录投影（Node store，V11；V10 无此 API）

| N | catalog 500 次中位 / p95 ms | resolve 500 次中位 / p95 ms | DB ops（catalog/resolve） | N=1000 关键计数（catalog / resolve） |
|---:|---:|---:|---|---|
| 0 | 0.005 / 0.024 | 0 次（空选择短路） | prepare/exec/get/all/run 全 0 | 全 0 |
| 10 | 0.032 / 0.066 | 0.031 / 0.050 | 全 0 | — |
| 100 | 0.246 / 0.499 | 0.265 / 0.606 | 全 0 | — |
| 1000 | 2.214 / 3.056 | 2.385 / 3.217 | 全 0 | createHash 510,000 / 510,000；JSON.stringify 510,000 / 1,021,000 |

`catalog` 500 次不读库，但每次重建 visible 列表、对每条目录项做 `JSON.stringify` + `createHash`；`resolveSelections` 又内部重调 `catalog`，导致放大。错误路径两个档均返回 `SELECTION_STALE` / `INVALID_SELECTION`。

### 1.2 Flutter Preview 控件、帧调度与功耗边界

**路径口径**：V11 `mobileMarket` 为 `localFirst: true`（`mobile_pages.dart:457-462`），首开先走缓存页（cache-first）；无缓存时先显示 cache-miss，再显式点击“联网加载插件目录”才走 live。V10 没有 cache-first 自动路径。为便于对照，本节同时列：
- **V11 cache-first**：仅缓存首开（不点击联网）；
- **V11 live 路径**：cache-miss → 显式点击联网（多一个 `marketPage` cache 请求，hostDelta 中 `marketPage:3` vs V10 `:2`）；
- **V10**：旧实现，首开自动 live（`marketPage:2`）。

因此 V11 的“legacy UI workload”（scroll/tabs/back/background/real_entry/30 cycles）走 live 路径时，不是与 V10 完全同层的纯性能对比，不能把 V11 live 耗时直接当成优化或回归。

#### 启动与首次打开（稳态中位，n=7；ms，括号为合计中位）

| N | V11 cache-first startup / firstOpen（合计中位） | V11 live 总路径中位（冷值） | V10 startup / firstOpen（合计中位） | V11 首开 hostDelta 摘要 |
|---:|---:|---:|---:|---|
| 0 | 58.86 / 22.63（83.13） | 87.43（冷 149.39） | 101.59 / 37.68（139.65） | cache: marketPage1/versions1/status1；live: marketPage3/catalog1/versions1/status1 |
| 10 | 52.74 / 67.71（125.66） | 108.97（冷 178.32） | 67.18 / 78.20（141.79） | cache/live 另加 list1/ubuntu1；live marketPage3 |
| 100 | 72.80 / 87.02（154.56） | 160.16（冷 234.80） | 53.41 / 61.15（115.96） | 同上（5–6 张卡） |
| 1000 | 49.65 / 72.21（125.81） | 122.61（冷 179.33） | 53.40 / 62.54（115.91） | 同上（6 张卡） |

注：合计为同一轮样本 `startup + firstOpen`（V11 live 为 `startup + cacheMiss + liveLoad`）逐样本求和后的中位，不等同于两列中位数直接相加；冷启动单次 cache-first 的 startup / firstOpen 为 0 档 781.79/75.47、10 档 817.60/143.53、100 档 973.20/181.07、1000 档 770.76/148.82，仅作轨迹。

- V11 cache-first 稳态 startup 为 49.6–72.8ms、firstOpen 22.6–87.0ms，合计中位 83.1–154.6ms；对照 V10 合计中位 116.0–141.8ms，**N=0/10 更快，N=100/1000 更慢**（多出 cache-first 的 `project`/scope/列表加载步骤，未逐调用做因果拆分）。
- V11 live 合计中位 87.4–160.2ms 对照 V10 合计 116.0–141.8ms：N=0/10 更快，N=100 较慢（160.16 vs 115.96），N=1000 相近（122.61 vs 115.91）。由于 V11 live 多一次 cache-miss + 显式点击的 `marketPage`（hostDelta `marketPage:3` vs V10 `:2`），这不是同层纯性能对比；差异受宿主并行负载影响，不能只取单个档位下结论。
- V11 live 稳态分段中位（各档范围）：cache-miss 打开 16.9–22.5ms，显式 live 加载 21.7–78.3ms；共 3 帧（startup 1 + cacheMiss 0 + liveLoad 2），1072–1502 builds（V10 与 V11 首开阶段划分不同，不直接比帧数）。

#### 滚动、标签切换与返回聊天

**滚动（中位 ms，n=7；live 路径）**

| N | V11 中位 / p95 | V10 中位 / p95 | V11 builds / paints |
|---:|---:|---:|---|
| 0 | 5.52 / 5.94 | 9.31 / 11.47 | 20 / 4 |
| 10 | 31.73 / 34.45 | 45.96 / 52.67 | 335 / 184 |
| 100 | 172.08 / 237.08 | 158.30 / 211.06 | 2780 / 382 |
| 1000 | 141.00 / 174.44 | 140.32 / 173.78 | 2598 / 409 |

**标签切换（中位 ms，每档 5 轮；每轮固定 8 帧并重载对应数据）**

| N | V11 Skills / 连接器 / 已安装 / 发现 | V10 Skills / 连接器 / 已安装 / 发现 |
|---:|---|---|
| 0 | 40.41 / 44.05 / 41.17 / 35.12 | 53.25 / 63.95 / 61.07 / 57.01 |
| 10 | 67.05 / 43.34 / 45.45 / 50.98 | 75.99 / 47.36 / 45.58 / 57.45 |
| 100 | 78.66 / 60.48 / 54.09 / 61.03 | 71.49 / 46.73 / 47.23 / 56.74 |
| 1000 | 86.24 / 82.32 / 52.17 / 69.94 | 86.09 / 83.78 / 57.72 / 75.64 |

V11 每次切换 hostDelta 与 V10 一致（Skills: `plugins.skills:1`；连接器: `bunnyMcp.list:1, plugins.mcpSources:1`；已安装: `plugins.list:1`，非空档另有 `ubuntu.status:1`；发现无请求），builds 440–1066、paints 1064–1396。V11 在 N=0/10/100 多数标签更快，N=1000 与 V10 同量级；差异含宿主负载噪声。

**返回聊天（中位 ms，n=7；postFrames 均为 0，atChat 均为 true）**

| N | V11 进入 / 退出 | V10 进入 / 退出 | 说明 |
|---:|---:|---:|---|
| 0 | 57.29 / 15.54 | 77.57 / 20.53 | 返回后 20×100ms pump 无新帧 |
| 10 | 46.19 / 12.10 | 74.59 / 16.43 | 同上 |
| 100 | 56.57 / 13.87 | 81.51 / 19.26 | 同上 |
| 1000 | 47.76 / 12.43 | 78.36 / 18.54 | 同上 |

#### 切后台、恢复、销毁与真实静置

- **background/destroy（四档一致）**：切后台 10s：frames 0 / builds 0 / paints 0 / hostDelta {}；恢复：frames 1 / builds 0 / paints 0 / hostDelta {}；`pumpWidget(SizedBox())` teardown：2 帧 / 15 builds / 1 paint；销毁后 10s：0 帧 / 0 builds / 0 paints；`hasScheduledFrame=false`、`transientCallbacks=0`。V10 相同。
- **虚拟 60s 静置（N=0/100）**：599 次 100ms pump 中仅首 pump 触发 1 帧；builds 14、paints 60（V10 48/59），timers created/active/fired 全 0，hostDelta {}，hasScheduledFrame false，transientCallbacks 0。
- **真实 60s 静置（N=0/100）**：

| N | wall ms | 进程 CPU Δ（s） | RSS Δ（MiB） | 句柄 Δ | hostDelta | 宿主 sysLoad 前→后 |
|---:|---:|---:|---:|---:|---|---|
| V11 / 0 | 60,003.004 | 0.016 | −0.29 | +1 | {} | 62 → 22 |
| V11 / 100 | 60,002.899 | 0.016 | −33.07 | −1 | {} | 57 → 73 |
| V10 / 0 | 60,001.426 | 0.000 | −25.08 | +2 | {} | 54 → 44 |
| V10 / 100 | 60,001.979 | 0.016 | −31.38 | −3 | {} | 53 → 31 |

V11 真实静置 60s 进程 CPU 仅增加 16ms（两个档），无新帧、无宿主请求、无计时器残留；RSS 变化与 V10 一样出现回落/波动，未出现静置中的持续增长。宿主前后 LoadPercentage 明显波动（62→22、57→73），说明同时存在其他进程活动，因此**不能把 16ms 直接外推为手机功耗**；能确认的只是本目标测试进程在 60s 墙钟内 CPU 时间增量与调度空闲。

#### 真实 BunnyHome 入口打开、标签、返回（单次测量，ms）

| N | V11 open（frames/builds/paints） | V11 标签 Skills / 连接器 / 已安装 / 发现 | V11 back | V10 open（frames/builds） | V10 back |
|---:|---|---|---:|---|---:|
| 0 | 870.12（11/2744/2240） | 173.37 / 163.01 / 140.03 / 119.37 | 121.75 | 195.19（9/2429） | 34.61 |
| 10 | 204.79（11/3084/2427） | 70.67 / 46.64 / 43.00 / 47.83 | 28.36 | 224.28（9/2769） | 40.07 |
| 100 | 329.50（11/3129/2427） | 123.50 / 88.88 / 70.25 / 100.76 | 45.81 | 210.23（9/2814） | 36.32 |
| 1000 | 253.16（11/3174/2427） | 84.03 / 89.89 / 60.29 / 77.97 | 43.65 | 204.88（9/2859） | 39.41 |

V11 open hostDelta：N=0 为 `marketPage:3, account.catalog:1, versions:1, status:1`；N>0 另包含 `plugins.list:1, ubuntu.status:1`。V10 open 为 `marketPage:2` 加对应 catalog/versions/status/list/ubuntu。N=0 的 870.12ms 是**未解释异常**：独立复测仅跑该 testWidgets 得到 545.64ms（仍慢于其他 N 与 V10，tabs 118.41/73.10/56.39/48.05，back 48.84ms）；无法用“宿主噪声”完全解释，需在真机/Profile 复核。它不改变稳态、静置与内存专项结论。

#### 30 次进入退出（每次 cache-miss + 显式 live + 返回；1 次预热后 30 次）

| N | V11 中位 / p95 ms | V11 RSS Δ | V11 CPU Δ（s） | V11 句柄 Δ | V10 中位 / p95 ms | V10 RSS Δ | V10 CPU Δ（s） | V10 句柄 Δ |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 0 | 328.63 / 521.80* | +40.02 MiB | 9.125 | −1 | 79.44 / 88.10 | +40.27 MiB | 3.031 | 0 |
| 10 | 91.49 / 115.12 | +53.85 MiB | 3.563 | +1 | 96.14 / 132.17 | +62.71 MiB | 3.906 | +1 |
| 100 | 103.19 / 156.78 | +80.73 MiB | 4.469 | +1 | 78.33 / 97.74 | +96.52 MiB | 3.422 | +1 |
| 1000 | 107.05 / 146.82 | +60.89 MiB | 4.250 | 0 | 82.90 / 108.95 | +61.37 MiB | 3.641 | +1 |

`*` N=0 原进程异常偏高；在独立进程只复跑该 testWidgets，得到中位 91.66ms / p95 152.44ms、CPU 4.594s（`flutter-0-recheck-ee30.json`），与其他档一致，因此该 ee30 异常未复现；但原进程数据仍保留在 `flutter-0.json` 与上表。所有档退出后 20×100ms idle 都是 frames 0、hasScheduledFrame false、transientCallbacks 0。每轮 host 采样（N>0）为 `marketPage:2, account.catalog:1, versions:2, status:2, plugins.list:2, ubuntu.status:2`；N=0 没有 list/ubuntu。RSS 是未显式 GC 的进程值，仅作轨迹，不据此判定泄漏（见第 3 节 100 次专项）。

### 1.3 V11 新增功能、目录读取与后台恢复

以下来自 `results/composer-results.json`，在 420×870、DPR=1 的 Preview 测试中运行。测试默认 `defaultTargetPlatform=android`，所以 `_scope` 会调用本地平台通道 `accountCall('status')`；这是本地宿主调用，无网络、无真实账号。`guestOps` 全程 0。

#### 500 次目录读取（500 次打开+关闭 picker）

- 总计 24,928.5ms；单次**中位 43.594ms / p95 80.374ms / max 368.66ms / min 33.732ms**（n=500，包含打开列表、渲染、关闭的完整 widget 测试开销，不是纯 Node 投影时间）。
- `reads=500`；宿主调用 `account.status=1000`（每次读取在 `_Catalog.read` 请求行数据前后各校验一次 scope，`composer_picker.dart:32-49`）；`guestOps=0`。
- 计时器：created 2000 / cancelled 2000 / fired 0 / active 0（每次打开出现 100ms 搜索防抖、8000ms 校验超时、100ms、500ms 测试/框架定时器，全部取消）；frames=6500；结束时列表可见项 0。
- 未访问网络、未启动 Guest；目录读取来自 FakeHost 本地 mock，不是真实 SQLite/账号数据。

#### 30 次进出 + 后台恢复

- 30 次进入/关闭：`reads=30`、`account.status=60`、timers created 150 / cancelled 150 / active 0 / fired 0、frames=7289；选择步骤额外 `account.status +2`、目录读取 +1。
- 后台 10s：frames 0、hostDelta {}、`readsDuringBackground=0`、`chipStillThere=true`；恢复：hostDelta {}、framesTotal 7310。该测试无主动 GC 且与 500 次测试同进程，进程 RSS 增加 80,990,208 B，不用于泄漏判定。

#### BunnyHome 加号 / 技能 / 插件 / 斜杠 / 连续搜索 / 取消 / 重选 / 发送前校验

- 加号入口包含技能和插件入口；打开技能列表 `read #1`。
- 连续搜索“整”“整理章节”：本地过滤，不增加目录读取；取消关闭不产生选择、不发消息。
- 打开插件列表 `read #2`；选中并移除 chip。
- 输入斜杠 `/` 触发 `read #3`；`/大`、`/大纲` 本地过滤；返回取消；重输 `/大` 触发 `read #4` 并选中技能。
- 发送前校验：目录陈旧时 `read #5` 重新读取并阻止发送，显示 `reselectMessage`，保留 chip；恢复目录后 `read #6` 校验通过并发送。
- 发送 payload：`selections=[{kind:"skill",id:"plugin:sample0",name:"sample0:item0",revision:"rev-s0"}]`；chip 清除；`sentBodiesCount=1`；`validationFailureMessageFound=true`。
- 计数：`settings.mmxState=1`、`account.status=12`（6 次读取 ×2 scope 校验）；clientCalls：`state=1, task/inbox=1, composerCatalog=6, send=1`；`guestOps=0`；frames=7388。
- BunnyHome 后台恢复：`chipPreserved=true`；后台前后 reads 各 1；background/resume hostDelta {}；后台期间 frames=0；`settings.mmxState=1, account.status=2`；guestOps=0。

**额外数据库读取 / 宿主请求 / Guest / 空闲计时器小结**：
- Node 500 次 catalog/resolve：DB ops 全 0（但每次 catalog/resolve 大量 hash/stringify，见 1.1）；Flutter 500 次 open/close 触发 1000 次本地 `account.status`（scope 校验），无网络/DB/Guest。
- 稳态 Node 读操作无网络、解压、压缩、哈希或解析；idle（Node 60s 与 Flutter 虚拟/真实 60s）timer 残留 0、hostDelta {}。
- Preview 测试中 Guest 启动/操作计数为 0；未真实启动 Guest。

## 二、动态复现：100 次进出内存专项

### 2.1 方法与测量边界

- 入口：`flutter-memory-run.mjs` 为 N=0/10/100/1000 各启动独立 `flutter test --enable-vmservice --concurrency=1` 进程，每个 fixture 用真实 `mobileMarket(MobileAdmin(host.call))` 做 100 次进入→显式点击 live→返回；在 cycle 0/20/40/60/80/100 记录检查点。
- 每次测量先执行固定清洗协议：**在 `t.runAsync` 内主动 GC×2 → 回到 fake-async `t.pump(50ms)` 让过渡/动画微任务排空 → 再在 `t.runAsync` 内 GC×3**，然后取 `getAllocationProfile`、存活对象计数和保留路径；start 与 end 各取一次堆快照（`HeapSnapshotGraph`）并在快照后再次 GC。VM Service URI/token 不写入结果或报告。
- **为何需要该协议**：诊断探针（`results/diagnostics-gc-boundary.json`）发现，若在单个 `runAsync` 挂起期间采样，被 pop 的页面树仍可达（`_Market` 20、`StatefulElement` 5317、`TextEditingController` 20、`FocusNode` 347），保留路径指向动画/过渡监听器；这会把每轮刚退出的页面误计为“存活”。跨出 fake-async 边界并 pump 后，GC×3 全部回落基线（`_Market` 0、StatefulElement 97、TextEditingController 0）。诊断探针独立文件已删除，证据保存在 `diagnostics-gc-boundary.json`。
- 结果 JSON 中 `null` 表示该 allocation profile 键未出现（计数 0），不是缺失类；`_Timer` 4 为框架基线。

### 2.2 结果（每档 100 次，6 断点）

| N | cycle 中位 / p95 ms | heapUsage cp0→cp100 / endSettled（MiB） | RSS preGC cp0→cp100 / postGC cp0→cp100 / endSnapGc 后（MiB） | 堆快照对象 start→end（Δ） | 句柄 Δ |
|---:|---:|---|---|---|---:|
| 0 | 83.00 / 120.47 | 274.4→281.8 / 283.9 | 727.1→745.9 / 740.6→739.2 / 737.4 | 2,311,566→2,409,784（+98,218，+4.25%） | +5 |
| 10 | 96.75 / 172.40 | 276.8→286.2 / 286.5 | 724.8→785.4 / 736.6→772.3 / 746.7 | 2,319,269→2,413,647（+94,378，+4.07%） | −1 |
| 100 | 94.46 / 156.56 | 280.1→284.6 / 286.7 | 721.5→787.1 / 734.0→762.2 / 752.9 | 2,320,610→2,416,554（+95,944，+4.13%） | +1 |
| 1000 | 105.88 / 163.61 | 280.2→283.5 / 284.7 | 720.9→790.0 / 735.0→760.6 / 749.9 | 2,320,088→2,419,826（+99,738，+4.30%） | +3 |

- **应用对象存活**：四档所有 6 个断点及 endSettled 均为同一基线：`_Market` 0、`BunnyMarketPage` 0、`ComposerPickerState` 0、`TextEditingController` 0、`ScrollController` 2、`MaterialPageRoute` 2、`_RouteEntry` 2、`OverlayEntry` 4、`StatefulElement` 97、`StatelessElement` 32、`_RenderObjectSemantics` 85、`FocusNode` 7、`_Timer` 4、`ImageStreamCompleter` 0、`MemoryImage` 0。**没有观测到控制器、监听器、图片、路由或插件目录缓存随 100 次循环持续保留**。
- **快照增长组成**（start→end，四档范围）：`Code` +2,036–2,386 个 / +0.36–0.42 MiB；`_Uint8List` +16,433–19,947 / +1.38–1.58 MiB；`_List` +17,598–19,445 / +2.53–2.72 MiB；`_OneByteString` +16,697–21,603 / +0.82–1.06 MiB；`_Closure`（allocation profile selected）从约 1,612→2,891–2,924（+1,279–1,312）。总对象数 +94–100k、总 shallowSize +9.1–13.6 MiB，类总数不变（17,453）。结合保留路径（仅框架基线与 `_Timer` 全局堆）和 `Code`/`_Uint8List` 的形态，增长更像 VM/JIT 代码、类型化数据、字符串/列表及 VM Service/测试 harness 本身；**无法把所有残余分配逐个归属**，因此结论是“无应用对象持续保留证据”，不是“证明绝对无泄漏”。
- **RSS 与显式 GC**：每档 heapUsage 在 cp0→end 增加约 4.5–9.7 MiB（显式 GC 后 endSettled 为 283.9–286.7 MiB），但 RSS 在 preGC 时升到 745–790 MiB、postGC 时 739–772 MiB，end snapshot 后再 GC 为 737–753 MiB；RSS 高位不随 GC 完全回落，符合 Dart/VM 堆页高水位而非存活 Dart 对象增长。V8/Dart GC 与堆快照 instrumentation 的进程 CPU 从约 3.1–3.3s 升到 52.6–54.3s（单档墙钟 77–86s），这属于**测量工具成本**，不能当作应用静置 CPU。
- 循环结束后 10s idle：hostDelta {}、hasScheduledFrame false、transientCallbacksBefore/After 0；每档循环 host ops 与单次进入一致（N>0：marketPage 200、catalog 100、versions 200、status 200、list 200、ubuntu 200）。

**结论**：100 次进入/退出、6 个 GC settled 断点、堆快照与保留路径均未发现应用对象/页面树/控制器/图片/路由的累积存活；30 次循环时未 GC 的 RSS 增长不能作为泄漏证据。残余 VM/测试增长与 RSS 高水位仍需真机 Profile 复核，但当前证据不支持“存在持续性插件页面泄漏”的判断。

## 三、动态复现：独立原型验证（不修改产品）

所有原型都在独立脚本/测试内，不写入产品源；合成数据、本地 SQLite、内存模型或 Preview 控件。原型不触碰授权/凭据/联网路径，完整性/撤销/失效反例见各表。

### 3.1 启动扫描与压缩：元数据缓存 + 延迟解包（Node 原型）

基线每次 `mobilePlugins()` 扫描全部行：sha 校验、JSON.parse、解压/解析包、`compactSkill` 对每条技能 `deflateRawSync`（`mobile.mjs:259-278`、`skill-snapshot.mjs:6-24`）。原型缓存已验证元数据和压缩技能，打开时复用；首次读取技能时才解包。

| N | 基线全扫描中位 ms | 原型中位 ms | 加速比（中位） | 一次性 metaBuild ms | 每次打开 deflate / hash（基线→原型） | 等价性 / 回退 |
|---:|---:|---:|---:|---:|---|---|
| 10 | 11.687 | 0.3472 | 33.7× | 44.28 | 10→0 / 11→3 | equivalent=true，fallbacks=0 |
| 100 | 63.779 | 0.8274 | 77.1× | 102.70 | 100→0 / 102→6 | 同上 |
| 1000 | 541.288 | 4.6680 | 116.0× | 1428.34 | 1000→0 / 1020→60 | 同上 |

- 首次技能读取长度 388 字节，expand 文档存在；完整性反例全部通过：行 checksum 篡改被判定损坏且不加载；元数据 checksum 篡改触发完整扫描回退且结果仍有效；字节哈希过期触发回退且结果仍有效。
- 边界：metaBuild 在 N=1000 为 1.43s，若在安装/升级同步路径一次性构建需评估卡顿，建议增量/异步构建并保留版本号、校验和与回退到全扫描的路径；不能跳过授权或行校验。

### 3.2 重复目录投影：失效感知缓存（Node 原型）

N=1000 合成（1020 目录项），500 次 catalog + 500 次 resolve：

| 指标 | 基线 | 原型缓存 | 倍数/变化 |
|---|---:|---:|---:|
| composerCatalog 500 次中位 | 2.2098 ms | 0.0179 ms | 123.5× |
| resolveSelections 500 次中位 | 2.5369 ms | 0.0009 ms | 约 2,800×（亚微秒级） |
| createHash（catalog / resolve） | 510,000 / 510,000 | 0 / 0 | 消除 |
| JSON.stringify（catalog / resolve） | 510,000 / 1,021,000 | 0 / 0 | 消除 |
| 失效次数 | — | 2 | 变更请求（禁用/恢复）触发失效 |

- 等价性：catalog/resolve 全量逐项等价 true；禁用后缓存匹配相等、选中项被移除、恢复启用后一致；陈旧选择返回 `SELECTION_STALE`；非法格式返回 `INVALID_SELECTION`。
- 边界：原型缓存键含 role/binding、对写类 op 统一失效（测试中禁用/恢复触发 2 次）；实际落地应基于 commit/撤销事件或 epoch/changeId 失效，不能只靠 op 白名单，也不能把缓存当作授权。该原型未绕过远程/授权判断。

### 3.3 市场缓存写入：预编译语句与 fresh-head 删除（Node 原型）

20 页种子、每场景 200 次写入：

| 场景 | 基线中位 ms | 原型中位 ms | 速度比 | prepare / exec 次数（基线→原型） | 最终 digest / 错误校验 |
|---|---:|---:|---:|---|---|
| freshHead | 5.5355 | 5.4236 | 1.02× | prepare 401→0；exec 600→400 | digest 相同；错误码同 |
| pageChain | 5.6050 | 5.3839 | 1.04× | prepare 401→0；exec 400→400 | digest 相同；错误码同 |

- 两场景：`invalid_cursor`、`page51=invalid_page`、`selfCursor=invalid_page`、出错后行不变、旧 cursor 可读均保持；最终行摘要相同。
- 边界：收益仅 1.02–1.04×，2/3 时间仍花在 SQLite 持久化/事务上；单独改收益低，若实施需确保 SAVEPOINT/rollback 与 19 页裁剪语义完全一致。建议不作为单独性能修复项。

### 3.4 连接器全量构建：ListView.builder 延迟行（Flutter Preview 原型）

产品 `MobileMcpPage` 使用 `ListView(children: [...rows.map(service)])`（`mcp_page.dart:203`），即使只有首屏可见也构造全部行；独立原型使用 `ListView.builder`，卡片结构、可见首项和 host 调用保持一致。

| N 服务数 | 基线 mount 中位 ms | 原型 mount 中位 ms | 速度比 | 基线 rebuild 中位 ms | 原型 rebuild 中位 ms | 每轮构建行数（基线→原型） | 帧 builds（mount / rebuild） |
|---:|---:|---:|---:|---:|---:|---|---|
| 100 | 96.19 | 81.65 | 1.18× | 28.98 | 32.20 | 100→6 | 924→753 / 722→712 |
| 1000 | 83.94 | 54.87 | 1.53× | 27.52 | 26.54 | 1000→6 | 同上 |

- 两档原型 cardsTotal=6、onstage=4、firstServiceVisible=true 均与基线一致（3 轮样本）。
- 边界：debug Preview 墙钟；N=100 rebuild 反而 0.90×（10% 回退噪声/实现成本），因此列为中低优先级，需真机 Profile 确认滚动 jank/首屏收益后再决定。不要把构建行数 100→6 的减少直接等同于手机帧率提升。

## 四、静态观察（基线文件与行号）

以下为对 V11 基线源码的静态核对（非动态原型结论时单独标注）；这些观察支持上面的热点排序，但不替代真机验证。

1. **启动全表扫描与逐技能压缩** — `dsh-go/tooling/bunny-plugins/mobile.mjs:259-278`（启动遍历 `bunny_mobile_plugins_v1`，sha/JSON.parse/decode/parse/commit）；`mobile.mjs:109` + `skill-snapshot.mjs:6-24`（`compactSkill` 对每个技能 `deflateRawSync({level:1})`，仅在读取时 inflate）。**预期**：启动只恢复元数据，技能正文延迟压缩/解包；**实际**：每个记录全解压/解析并压缩所有技能，成本随技能数线性增长；**影响**：冷启动/每次重启主要热点，1000 合成压力最明显。**建议**：采用原型 3.1 的带校验元数据缓存 + 延迟解包，保留篡改回退与版本迁移。
2. **composerCatalog/resolveSelections 重复投影与哈希** — `dsh-go/tooling/bunny-plugins/mobile.mjs:317-339`（`composerCatalog` 每次遍历 `records`、对每项 `JSON.stringify`+sha 生成 revision token）；`mobile.mjs:340-355`（`resolveSelections` 内先重调 `composerCatalog` 再比较 revision）。**预期**：在 epoch/role/binding 不变时复用投影与索引；**实际**：每次读取/发送校验重算；500 次读取在 N=1000 产生 51 万次 hash / 51 万次 stringify（resolve 另 102 万次）；**影响**：composer 打开/搜索/发送前校验放大；**建议**：采用原型 3.2 缓存并严格按 commit/角色/binding/epoch 失效，保留 `SELECTION_STALE`/`INVALID_SELECTION` 错误。
3. **market cache 写放大** — `dsh-go/tooling/bunny-plugins/market-cache.mjs:46-63`（每次写重新 prepare、SAVEPOINT、空 cursor 时 DELETE 全表、按 OFFSET 19 裁剪）。**实际**：N=1000 合成写中位约 6ms（V10 10.54ms），原型预编译语句仅 1.02–1.04×；**影响**：不是主要瓶颈，SQLite 持久化主导；**建议**：低优先级，不单独改；若要动，必须保留原子回滚与错误路径行不变语义。
4. **空页/缓存页仍发 versions + account.status** — `dsh-go/app/lib/bunny/plugin_compat/mobile_bridge.dart:143-195`（`project` 始终请求 `versions`，再 `accountCall('status')`，即使 `raw` 为空或来自缓存）；每个 `page(cached:true)` 也调用 `project`（`mobile_bridge.dart:201-230`）。**实际**：V11 N=0 cache-first 首开 hostDelta 为 `marketPage:1, versions:1, account.status:1`；V11 空目录 cache-miss + 显式 live 合计 `marketPage:3...`。**影响**：空目录/离线缓存首开多出 2 个宿主调用；**建议**：先确认兼容性展示是否依赖空项时的 remote/signedIn 状态，若不需要则按空列表短路，仅保留必要契约；不要凭猜测删调用。
5. **Android scope 双次 status 调用** — `dsh-go/app/lib/bunny/plugin_compat/composer_picker.dart:32-38`（Android 下 `accountCall('status')` 获取 epoch）；`composer_picker.dart:46-49`（`_Catalog.read` 请求前后各查一次 scope，防止请求期间 epoch 变化）。**实际**：500 次目录读取 → 1000 次本地 `account.status`，2000 个计时器创建/取消；无网络/DB。**影响**：本地通道调用放大，但尚未在测试中分离出其墙钟成本；**建议**：若宿主协议可把 scope/epoch 随 `account.catalog` 响应返回，可减少一次通道往返；在此之前不建议删掉前后校验，否则破坏并发撤销检测。
6. **发送前校验与失败保留 chip** — `dsh-go/app/lib/bunny/bunny_home.dart:1520-1536`（发送前 `_checkSelection`，失败直接 return；成功把 selection 写入发送参数）；`bunny_home.dart:1727`（宿主返回 `selection_changed` 映射 `reselectMessage`）；`composer_picker.dart:134-147`（重新读目录、8s 超时、失败提示）。**实际**：测试中陈旧选择被拦截、chip 保留、恢复后成功发送一次；**影响**：这是产品安全性/一致性路径，V11 行为符合预期；**建议**：不要为性能削弱或缓存该检查，只优化其内部读目录成本（见观察 2/5）。
7. **插件页定时器与 dispose** — `dsh-go/app/lib/bunny/plugin_compat/market_page.dart:136-150`（initState post-frame cache-first；dispose 取消 debounce/search/scroll）；`market_page.dart:235-242`（搜索 300ms debounce Timer）；`composer_picker.dart:125-150` 与测试计数。**实际**：500 次打开/关闭后 active timers=0，30 次后台恢复无新 host 请求；**影响**：未发现 timer/监听器泄漏；**建议**：保持 dispose 路径，若后续将 `filter` 改为列表监听要重新核对取消。
8. **连接器页一次性构建全部行** — `dsh-go/app/lib/bunny/plugin_compat/mcp_page.dart:203`（`ListView(children: [...])` 直接把所有 service/source 映射为子节点）。**实际**：100/1000 服务每轮 eager row 100/1000，原型 lazy 6；debug Preview mount 1.18×/1.53×，但 rebuild N=100 0.90×；**影响**：首屏/大列表构建成本与潜在 jank；**建议**：列为中低优先级，真机 Profile 确认后改为 builder/分页并保留 key、首项可见与语义。
9. **localFirst 行为事实** — `dsh-go/app/lib/bunny/plugin_compat/mobile_pages.dart:457-462` 设置 `localFirst:true`；`market_page.dart:139-140,187-207` 先读缓存再等待显式 live 点击；`mobile_bridge.dart:216-229` live 页写缓存。**实际**：V11 cache-first 合计首开在 N=0/10 快于 V10，在 N=100/1000 慢于 V10；live 路径还多出 cache-miss 与显式点击（hostDelta `marketPage:3` vs V10 `:2`）；**影响**：属产品交互决策而非单纯回归；**建议**：报告中明确区分，是否自动联网由产品决定，不在 QA 脚本中更改。

## 五、未确认项、未执行项与风险

- **N=0 `real_entry.open` 异常未解释**：原进程 870.12ms，独立复测 545.64ms，仍明显慢于 V10（195.19ms）与其他 N（204.79–329.50ms）；frames/builds/paints 与其它档同量级（11/2744/2240），原因未定位。已归档 `flutter-0-recheck-real-entry.json`；需要真机/Profile 或阶段 trace 才能判断是空状态 UI、测试进程/JIT、还是宿主干扰。不要将其当作已确认产品缺陷，也不要用“噪声”掩盖未解释差异。
- **N=0 ee30 原异常**：原进程 328.63ms，独立复测 91.66ms，未复现；主表保留原值并标注复测，100 次内存专项的 N=0 cycle 中位 83ms 与复测一致。
- **N=10 首次完整运行异常**：wall 84,963ms（cache startup 中位 291.2ms、scroll 167.8ms 等）全部保存为 `flutter-10-run1-slow.json`；新进程复跑 wall 19,467ms 后进入主表，summary 记录两次；不对首次慢跑做原因断言。
- **未执行完整既有 Flutter 测试套件**：本任务只跑 Node 回归（85/85）、V11 基准、V11 composer/内存/原型测试与定向复测；未重跑仓库全量 Flutter 测试，也未重新跑 V10 产品基线，V10 对比基于保留的原产物（SHA256 已核）。
- **未做 Android 真机/APK/ARM64 验证**：无设备、未打 APK、未验证真实 Android 通道、Guest 启动或 SQLite 在设备上的性能；不能把 `flutter_tester` debug Preview 的耗时/帧计数换算为手机 FPS、jank 或功耗。
- **宿主噪声不可控**：Node/Flutter 记录 `LoadPercentage` 前后值波动明显（如 44→0、67→68、6→65、57→73），仅采集目标进程资源；其他并行对话/进程造成波动。已通过多进程、预热、中位/尾延迟保留轨迹，但绝对毫秒数仍有不确定性。
- **内存残余分配未完全归属**：快照增长集中在 VM `Code`/`_Uint8List`/`_List`/字符串及 `_Closure`，无应用对象保留路径，但 VM Service/快照本身也贡献对象和 CPU；RSS 高水位不回落不等于泄漏，也不等于已证明所有残余都可忽略。若需要发布级结论，应在 release/profile 模式做 Android 设备长稳测试。
- **原型不是集成结果**：3.1–3.4 均为独立原型，只验证所列等价/校验/错误边界；没有修改产品代码，也没有对真实授权、远端账号、Guest 或完整撤销流程做端到端集成验证。原型 3.3（缓存写）收益过低，不建议单独实施。

## 六、修复优先级建议（基于本次实测与原型）

| 优先级 | 项 | 证据 | 建议与边界 |
|---|---|---|---|
| **P1** | 启动元数据缓存 + 延迟技能解包/压缩 | Node 原型全扫描 33.7×/77.1×/116.0×（N=10/100/1000），打开即用 deflate/hash 归零；完整性反例全通过 | 收益最高，针对冷启动/每次进程重建；需带 schema 版本、校验和、篡改回退与增量构建（N=1000 metaBuild 1.43s 不应阻塞启动）。保留授权/撤销校验。 |
| **P2** | composer 目录投影缓存 + 失效管理 | 500 次 catalog 2.2098→0.0179ms（123.5×），hash/stringify 510k/1M 级归零；禁用/陈旧/非法选择反例通过 | 直接降低打开 picker、连续搜索、发送前校验成本；失效键必须覆盖 role/binding/epoch/commit，保留 `SELECTION_STALE`/`INVALID_SELECTION`；可进一步与宿主协议合并 scope/epoch 查询。 |
| **P2–P3** | 空目录/缓存首开裁剪 versions/account.status（需先确认语义） | 静态 `mobile_bridge.dart:143-195` + V11 N=0 hostDelta；未做独立性能原型 | 先确认空列表兼容性展示是否依赖 remote/signedIn；若可裁剪，减少空目录/缓存首开 2 个宿主调用；不要影响登录态/兼容性语义。 |
| **P3** | 连接器页 `ListView.builder` 延迟构建 | 原型 mount 1.18×/1.53×，eager rows 100→6 / 1000→6；rebuild N=100 0.90× | 仅在真机 Profile 确认首屏/滚动收益后实施；保留 key、可见首项和语义；debug Preview 不足以定论。 |
| **低/不建议单独改** | 市场缓存写入预编译语句 | 原型仅 1.02–1.04×，SQLite 持久化主导；错误/回滚/摘要全通过 | 若未来批量优化 cache 写入可顺带做；当前收益不足以单独承担事务复杂度。 |

## 七、复现命令

以下命令在 `D:/mbotapp-qa-v11-idle-recheck` 独立工作树执行；PowerShell 语法。临时目录与缓存均指向 D 盘，结束后清理。

### 7.1 Node 回归（85/85）

```powershell
Set-Location 'D:/mbotapp-qa-v11-idle-recheck/dsh-go/tooling/bunny-plugins'
$env:NODE_OPTIONS='--import file:///D:/mbotapp-qa-v11-idle-recheck/dsh-go/tooling/bunny-reliability/v11-idle-recheck/posix-path-hook.mjs'
node --test --test-reporter=spec mobile.test.mjs test.mjs store-v10.test.mjs store-v11.test.mjs
# 期望：tests 85 / pass 85 / fail 0；不需要该 shim 的 Android/Linux 宿主无需此设置
```

需要 `mobile.generated.mjs`（gitignore）存在，SHA256 应为 `d5106f9c4d9d8a8eec390dfb9b9261dce98566ff78becdd5f2f5b10388742915`；缺失时先按 `bunny-plugins/build.mjs` 构建，不提交生成物。

### 7.2 Node 基准与原型

```powershell
$tool = 'D:/mbotapp-qa-v11-idle-recheck/dsh-go/tooling/bunny-reliability/v11-idle-recheck'
$env:V11_GIT_SHA = '685b0a634403a460a514de7533bb7d2e2426abcb'
node "$tool/node-store-run.mjs" --out "$tool/results" --tmp 'D:/tmp/v11-idle'
node "$tool/prototypes/node-prototype-run.mjs"
```

`node-store-run.mjs` 内部为 4 档分别启动独立子进程并设置 Windows POSIX path hook；写 `results/node-results.json` 后清理临时 SQLite。原型写 `results/prototype-node-results.json`。

### 7.3 Flutter Preview 基准

```powershell
$tool = 'D:/mbotapp-qa-v11-idle-recheck/dsh-go/tooling/bunny-reliability/v11-idle-recheck'
$app = 'D:/mbotapp-qa-v11-idle-recheck/dsh-go/app'
$env:PUB_CACHE = 'D:/android-setup/pub-cache'
$env:V11_GIT_SHA = '685b0a634403a460a514de7533bb7d2e2426abcb'
node "$tool/flutter-idle-run.mjs" --out "$tool/results" --app "$app" --flutter 'D:/toolchains/flutter/bin/flutter.bat' --fonts 'D:/toolchains/test-fonts'
```

每档独立 `flutter test`，写 `flutter-0.json` / `flutter-10.json` / `flutter-100.json` / `flutter-1000.json` 与 `flutter-results.json`。若 N=10 某次异常慢，可保留旧文件并在新进程单独重跑后替换主表，同时保留慢跑文件；不要把慢跑并入稳态中位。

### 7.4 V11 composer 功能与资源测试

```powershell
Set-Location 'D:/mbotapp-qa-v11-idle-recheck/dsh-go/app'
$env:DSH_TEST_FONT_DIR = 'D:/toolchains/test-fonts'
$env:PUB_CACHE = 'D:/android-setup/pub-cache'
$env:V11_COMPOSER_OUT = 'D:/mbotapp-qa-v11-idle-recheck/dsh-go/tooling/bunny-reliability/v11-idle-recheck/results/composer-results.json'
& 'D:/toolchains/flutter/bin/flutter.bat' test --no-pub -r expanded --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true ../tooling/bunny-reliability/v11-idle-recheck/flutter/v11_composer_test.dart
```

### 7.5 100 次进出内存专项

```powershell
$tool = 'D:/mbotapp-qa-v11-idle-recheck/dsh-go/tooling/bunny-reliability/v11-idle-recheck'
$env:PUB_CACHE = 'D:/android-setup/pub-cache'
$env:V11_GIT_SHA = '685b0a634403a460a514de7533bb7d2e2426abcb'
node "$tool/flutter-memory-run.mjs" --out "$tool/results" --app 'D:/mbotapp-qa-v11-idle-recheck/dsh-go/app' --flutter 'D:/toolchains/flutter/bin/flutter.bat' --fonts 'D:/toolchains/test-fonts'
```

脚本内部启动 `flutter test --no-pub --enable-vmservice --concurrency=1`；可用 `--fixtures 0,100` 只跑部分档。不要将 VM Service URI/token 写入日志。

### 7.6 连接器原型

```powershell
Set-Location 'D:/mbotapp-qa-v11-idle-recheck/dsh-go/app'
$env:DSH_TEST_FONT_DIR = 'D:/toolchains/test-fonts'
$env:PUB_CACHE = 'D:/android-setup/pub-cache'
$env:V11_PROTOTYPE_OUT = 'D:/mbotapp-qa-v11-idle-recheck/dsh-go/tooling/bunny-reliability/v11-idle-recheck/results/prototype-flutter-results.json'
& 'D:/toolchains/flutter/bin/flutter.bat' test --no-pub -r expanded --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true ../tooling/bunny-reliability/v11-idle-recheck/flutter/v11_prototype_test.dart
```

### 7.7 重新生成汇总与 N=0 定向复测

```powershell
node 'D:/mbotapp-qa-v11-idle-recheck/dsh-go/tooling/bunny-reliability/v11-idle-recheck/summarize-results.mjs'

# N=0 定向复测（从 dsh-go/app 启动，输出到 results/）
Set-Location 'D:/mbotapp-qa-v11-idle-recheck/dsh-go/app'
$env:DSH_TEST_FONT_DIR='D:/toolchains/test-fonts'; $env:PUB_CACHE='D:/android-setup/pub-cache'
$env:V11_N='0'; $env:V11_REAL_IDLE='0'
$env:V11_IDLE_OUT='D:/mbotapp-qa-v11-idle-recheck/dsh-go/tooling/bunny-reliability/v11-idle-recheck/results/flutter-0-recheck-ee30.json'
& 'D:/toolchains/flutter/bin/flutter.bat' test --no-pub -r expanded --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true --plain-name '30 enter exit cycles' ../tooling/bunny-reliability/v11-idle-recheck/flutter/plugin_idle_test.dart
```

real_entry 定向复测将上面输出路径改为 `results/flutter-0-recheck-real-entry.json`、`--plain-name` 改为 `'real BunnyHome entry open tabs back'`。

## 八、交付文件与证据索引

- 主报告：`docs/research/v11-idle-recheck/README.md`（本文件）
- 文件校验清单：`docs/research/v11-idle-recheck/SHA256SUMS.txt`（覆盖两个允许目录内全部交付文件，不含该清单自身）
- 工具说明：`dsh-go/tooling/bunny-reliability/v11-idle-recheck/README.md`
- 原始结果（`.../v11-idle-recheck/results/`）：
  - `node-results.json`（V11 Node 四档 + 23 子进程 + limit）、`flutter-results.json` 与 `flutter-{0,10,100,1000}.json`、`flutter-10-run1-slow.json`
  - `flutter-0-recheck-ee30.json`、`flutter-0-recheck-real-entry.json`
  - `composer-results.json`（V11 新功能与资源）
  - `memory-results.json` 与 `memory-{0,10,100,1000}.json`（100 次内存专项）
  - `diagnostics-gc-boundary.json`（GC 边界测量假象诊断证据）
  - `prototype-node-results.json`、`prototype-flutter-results.json`（独立原型）
  - `summary.json`（汇总，由 `summarize-results.mjs` 生成）
- V10 对照副本：`.../v11-idle-recheck/v10-baseline/`（旧工具、旧结果，SHA256 与原工作树一致）
- 工具脚本：`posix-path-hook.mjs`、`node-fixtures.mjs`、`node-store-child.mjs`、`node-store-run.mjs`、`flutter-idle-run.mjs`、`flutter-memory-run.mjs`、`summarize-results.mjs`、`flutter/plugin_idle_test.dart`、`flutter/v11_composer_test.dart`、`flutter/v11_memory_test.dart`、`flutter/v11_prototype_test.dart`、`prototypes/node-prototype-run.mjs`、`prototypes/market-cache-fast.mjs`

提交范围仅上述两个允许目录；产品源码、原有测试、依赖、上游 pin、CI、签名与临时探针均未进入提交。

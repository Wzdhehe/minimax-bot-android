# V13 独立验收报告（基线 `20d96ca6`，V14 禁用开关前置）

- 验收角色：云 MCode 独立验收员
- 仓库：`Wzdhehe/minimax-bot-android`
- 验收分支：`qa/v14-guest`（仅新增 `docs/research/v14-guest/` 与 `dsh-go/tooling/bunny-reliability/v14-guest/`）
- 基线 SHA / 被测 SHA：`20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`（本轮 V13 基线即被测提交；V14 集成 SHA 尚未提供）
- 验收日期：2026-12-29（沙箱日期）
- V12 只读参考：`qa/v12-combined-final @ e0d2a038d575e0e8ae8d1344b3553fdc27fc0918`（独立目录 `/workspace/ref/v12-combined-final`，只作夹具参考，未合入产品）
- 详细命令与证据索引：[`EVIDENCE.md`](EVIDENCE.md)；可复跑工具：[`dsh-go/tooling/bunny-reliability/v14-guest/README.md`](../../../dsh-go/tooling/bunny-reliability/v14-guest/README.md)
- V14 禁用开关验收契约（预置）：[`V14-DISABLED-SWITCH-CONTRACT.md`](V14-DISABLED-SWITCH-CONTRACT.md)

## 0. 结论摘要

在本沙箱可执行的范围内，V13 基线（`20d96ca6`）的 UbuntuHost、TaskBroker、WorkerClient、bunny-ubuntu-runtime 与插件技能验收项**全部通过**，**未发现可归因于基线产品逻辑的缺陷**：

- 宿主/零开机：`HostHarness` 3 个场景（zero-boot / worker-client / isolated-engine）全部通过；新增 Node 静态接线测试 4/4 通过。
- 任务代理边界（真实主机时钟）：60s 审批 `60,411 ms`、45s 空闲 `45,405 ms`、30s 内存压力 `30,400 ms`、120s 传输 `120,410 ms`、过期回调/迟到审批 `45,484 ms`，全部通过。
- 并发/协议/性能：16 并发 open（1 成功/15 busy）、同 offset 并发 append（1 成功/1 `input_fixed`）通过；冷/热 5 次中位 70/50 ms，取消尾延迟中位 34 ms（范围 33–40 ms）。
- Node 合成时钟测试 9/9、插件投影索引测试 1/1；基线回归 Node 25/25、Python 11/11 通过。
- `extend` 与 `smoke` 仅在**NFS-shim 临时副本**（只交换 `JobDirectory.close()` 的清理顺序）下通过；未改源码在 NFS 上带输入开会话会返回 `worker_failed`，原因已定位为 NFS 文件系统语义差异（观察项 O-1，不是 Android 缺陷）。
- 未测（不得计为通过）：真实 ARM64 QEMU 开机/冷暖启动、真机内存压力、Flutter/Dart/Kotlin/Android UI、`bunny-plugins/mobile.test.mjs` 与生成的插件 bundle（缺 `fflate` 与 `.generated.mjs`，固定上游 `mcode-webui` GitHub 404）。

**V13 验收判定**：可测项通过，可以进入 V14 集成；但 V14 集成后必须按预置的禁用开关契约 D0–D11 复测，并在具备真机/QEMU/Flutter/Kotlin/插件生成物的环境补齐本节“未测项”后才能宣称生产就绪。

## 1. 环境与工具版本

| 项 | 实测值 |
|---|---|
| OS / 架构 | Debian GNU/Linux 12 (bookworm), x86_64 |
| 内核 | `Linux 5.10.134-18.0.15.lifsea8.x86_64` |
| 工作树文件系统 | NFS 挂载（沙箱绝对路径略）——见观察项 O-1 |
| JDK | OpenJDK `17.0.21.1+2-1-deb12u1`（`javac 17.0.21.1`） |
| JSON 实现 | `/usr/share/java/json-android.jar`（Debian `libandroid-json-org-java`） |
| Node | `v22.19.0`（仓库既有文档目标为 Node 24.22.3；未在 24 上复验） |
| Python | `3.11.2` |
| git | `2.39.5` |
| 未安装 | Flutter/Dart、Kotlin/Gradle、Android SDK、QEMU/ARM64 镜像、`fflate`、`bunny-plugins/*.generated.mjs` |

## 2. 方法、夹具与证据分级

所有测试代码只存在于本分支新增目录；未修改任何产品源码、既有测试或断言。为区分证据强度，本报告使用以下分级：

| 级别 | 含义 | 适用项 |
|---|---|---|
| **A 未改源码** | 用 JDK 17 直接编译**未修改**的产品 Java（`dsh-go/runtime/bunny-ubuntu` 的 TaskBroker/Guest/Cache/JobDirectory/Boot/UbuntuHost/WorkerClient/IsolatedEngine/WorkerService）与 Node 源码 | approval/idle/pressure/transfer/stale/concurrency/perf、Host 3 场景、Node 3 个新测试、基线 Node/Python 回归 |
| **B NFS-shim 副本** | 只把产品 4 个 Java 文件复制到临时目录，仅交换 `JobDirectory.close()` 删除与解锁顺序（`diff -u` 自动保存）；其余源码逐字一致 | `extend`、`smoke` |
| **C 源码静态断言** | 只读源码做接线/正则断言，不执行 Dart/Kotlin/UI | `static-contract.test.mjs` 4 项（设置页、插件页、任务轮次接线、V13 插件缓存/投影） |
| **D 未运行** | 缺工具/缺服务/缺真机，**不计为通过** | 真实 QEMU 开机、Flutter/Dart/Kotlin/Android UI、真机内存/省电/FPS、`bunny-plugins/mobile.test.mjs` |

**夹具摘要**（详见工具 README）：

- 16 个最小 Android 桩（`java/stubs/android/**`）：Context/ActivityManager/Service/ServiceConnection/AssetManager/Build/Process/Looper/Parcel/Binder/IBinder/ParcelFileDescriptor 等；可控制 SDK_INT、ABI、UID、隔离进程、Looper 线程、Parcel 读写，用于记录 `getNoBackupFilesDir`/`bindService`/`unbindService`/资产读取次数。
- `TestSupport.FakeEngine`：实现产品 `Guest.Engine` 接口与 `BUNNY3` 串口帧协议（`@name size sha256` 输入导入、`+base64`/ACK、`=base64`/END，12 KiB 分片），**不启动任何内核**；可注入延迟、超大响应（>512 KiB 触发 `output_limit`）、导出数据/缺失导出；记录 starts/stops/imports/exports/importedNames/capturedInitrd。文中“引擎”一律指 FakeEngine，不是 QEMU。
- 合成资产：缓存内 `Image` 1024 B、`root.zst` 2048 B（SHA-256 命名，固定种子生成），无真实固件/镜像；全部为合成数据，不含账号、密钥、用户数据。
- Node 合成时钟：`ubuntu-synthetic.test.mjs` 通过覆盖 `performance.now` 与 Node `mock.timers` 推进时间（**真实等待 0 ms**），直接 import 产品 `bunny-ubuntu-inputs.mjs`/`bunny-ubuntu-runtime.mjs`/`runtime/bunny-ubuntu/tools.mjs`/`bunny-plugins/ubuntu-resources.mjs`。

## 3. 需求覆盖矩阵

| 验收要求 | 结果 | 规模/测量 | 证据 |
|---|---|---|---|
| UbuntuHost 纯探测零开机、失败关闭 | 通过 | 1 场景 | `evidence/host-zero-boot.json`、静态断言 |
| WorkerClient 校验、延迟开机、取消 | 通过 | 1 场景 | `evidence/host-worker-client.json` |
| IsolatedEngine/WorkerService 绑定与协议 | 通过 | 1 场景 | `evidence/host-isolated-engine.json` |
| 普通聊天/设置页/插件页零开机接线 | 通过（C 级静态） | 4 断言测试（其中任务轮次接线 1 项） | `evidence/node-summary.txt`、`static-contract.test.mjs` |
| 暂存/审批 proof 绑定/授权矩阵/export/上限/取消/超时/重复/撤销 | 通过（B 级 NFS-shim） | `smoke`：假引擎 7 次、工厂 7 次 | `evidence/smoke-nfs-shim.json` |
| extend 新批次 digest/串口导入 | 通过（B 级 NFS-shim） | 1 场景 | `evidence/extend-nfs-shim.json` |
| 60 秒审批边界（不启动引擎、清理暂存） | 通过 | 1 次，真实时钟 60,411 ms | `evidence/approval-boundary.json` |
| 45 秒空闲 + 15 秒最后块重放 | 通过 | 1 次，真实时钟 45,405 ms | `evidence/idle-boundary.json` |
| 30 秒内存压力回收 | 通过 | 1 次，真实时钟 30,400 ms | `evidence/pressure-boundary.json` |
| 120 秒传输边界（未读结果 + 停滞上传） | 通过 | 2 并发场景/1 次，真实时钟 120,410 ms | `evidence/transfer-boundary.json` |
| 过期回调串到新任务 + 迟到审批 | 通过 | 1 次，真实时钟 45,484 ms；强制旧回调 | `evidence/stale-and-late.json` |
| 并发 | 通过 | 16 并发 open + 8 并发 status + 2 同 offset append | `evidence/concurrency.json` |
| 文件字节传输 | 通过 | 1 MiB+17 合成文件；块 = 49152 B | `evidence/node-summary.txt`、smoke/extend |
| 冷/热执行、CPU、RSS、取消尾延迟 | 通过 | 预热后各 5 次，同机同夹具 | `evidence/perf.json` |
| Node 合成时钟边界/重放/租约/队列/技能归一化/资源限制 | 通过 | 9 测试 | `evidence/node-summary.txt` |
| 插件技能缓存/投影 owner 隔离/防篡改 | 通过（C 级 + 单元） | 1 测试 + 静态断言 | `evidence/node-summary.txt` |
| 基线 Node 回归（Ubuntu 4 文件） | 通过 | 25/25 | `evidence/node-summary.txt` |
| 基线 Python 回归 | 通过 | 11 tests OK | `evidence/python-summary.txt` |
| bunny-plugins `mobile.test.mjs` / 生成 bundle | **未运行（阻塞）** | 启动即缺 `fflate` | `evidence/plugin-mobile-blocked.txt` |
| 真实开机/冷热启动/真机内存/UI/Flutter/Kotlin | **未运行** | 无 QEMU/真机/SDK | 本报告 §5 |

## 4. 关键结果与实测细节

### 4.1 宿主、绑定与零开机（A 级，未改源码）

- `host-zero-boot`（通过）：
  - `UbuntuHost.command(status)` 与 `UbuntuHost.control(status)` 调用 `getNoBackupFilesDir`/`ActivityManager`/assets/bind 次数均为 0，且不创建 `no_backup/ubuntu-v2`、`cache`、`transfer` 目录。
  - 审批类操作在无 broker 时抛 `approval_expired`，且不触发 bind；非 `.bunny.preview` 包返回 `unsupported_device`、非 arm64 ABI 返回 `unsupported_device`、缺 `boot.json`/`root.dat`/`kernel.dat`/`.so` 返回 `not_bundled`，均不创建目录。
  - 正常 `open/status/release` 路径仍保持 `bindCalls=0`、`assetCalls=0`。对应 `UbuntuHost.java:42-58,63-75,77-112`（基线行号）。
- `host-worker-client`（通过）：SDK<29、非 arm64、UID 不匹配、`boot.json` 格式/ABI/catalog 不符均失败关闭；构造只读 `boot.json`，`begin()` 不打开 kernel/root 资产（`assetCalls` 不增）、不 bind；取消时 `begin` 抛 `cancelled`；关闭未启动的 guest 不 bind。对应 `WorkerClient.java:26-39,59-66`。
- `host-isolated-engine`（通过）：主 Looper 上 `start` 抛 `io_thread_required` 且不 bind；`bind_failed`、同 UID 抛 `not_isolated`、单实例 `busy`；成功握手发出 `START`/`BOOTED`/`STOP` 事务（`WorkerService` 线协议 `bunny.ubuntu.isolated.v2`）；`stop` 后 `dead=true` 且调用 `unbindService`。对应 `IsolatedEngine.java:31-72`、`WorkerService.java:16-80`。
- 普通聊天/设置页/插件页零开机（C 级，`static-contract.test.mjs` 4/4 通过）：
  - 设置页 `ubuntu.dart` 仅 `_call('status')`，无 `open/plan/run/append/take/extend` 字面量；`bunny_preferences.dart` 的设置入口只导航到 `UbuntuPage`；插件桥 `mobile_bridge.dart` 只调用 `status`，无 open/plan/run/release/clear/review/approve/grantTask/automatic/revoke 调用。
  - `bunny-preview.mjs` 仅 1 处 `createUbuntuSessions()`、1 处 `ubuntuSessions.connect(`，且 connect 位于 `round.recovery || round.peerWake ? {} :` 守卫内；`onTaskEnded` 调用 `ubuntuSessions.release(sessionId)`；`stage`/`select` 各 1 处且前置 `path==='/files'`。
  - `bunny-ubuntu-runtime.mjs` 的 `connect` 只先发 `status` RPC，不发起 `open`/lease；只有模型实际选择 Ubuntu 工具时，运行时才在权限请求准备阶段执行 `open`/上传/`plan`，并在原生审批返回允许后才 `execute`/`run`。这证明普通聊天轮次**不启动引擎**，而非仅靠提示词约束。
  - 注意：以上为源码级断言（C 级），不等同于 Dart UI 运行测试（见 §5）。

### 4.2 暂存、输入、延期、导出（B 级 NFS-shim 副本）

`smoke`（通过，`engines=7, factoryCalls=7, cancelTailMs=45, timeoutMs=216, relTailMs=16`，见 `evidence/smoke-nfs-shim.json`）覆盖：

- staging：open 携带 `a.txt`（5 B）+ `b.bin`（100 B），append 偏移必须 0→2→5→105，越界返回 `input_limit`；proof 错误返回 `approval_changed`，run 文本不一致返回 `approval_changed`；初始 initrd 内容包含 `work/input/a.txt` 与 `hello` 字节（假引擎捕获）。
- 审批 review/proof 绑定：review 返回 operation/policy/输入文件名与 SHA-256、完整命令文本；错误 proof 拒绝；重复 plan 返回 `duplicate_plan`；replan 后旧 proof 返回 `approval_changed`；`revoke` 后 run 返回 `approval_changed`，重新 approve 后可运行。
- 自动授权矩阵：未 grant 时 `automatic(...)=false`；`grantTask` 模式不匹配返回 `manual_only`；python 任务 grant `auto` 后 `automatic=true` 可运行；bash 不允许 `auto` 授权（`manual_only`）；mode 切换（`bypassPermissions`）后旧授权不生效，需重新 grant；新 plan 后自动授权复位为 false，需重新人工审批。
- export：导出 `EXPORTED-DATA`（14 B）字节一致；缺失导出返回 `artifact_unavailable` 且工作区保持占用/lease 不变。
- output_limit：假引擎返回 524,289 B（>512 KiB）时 run 返回 `output_limit`，工作区被回收、引擎停止、暂存清理。
- 校验与跨任务：非法 timeout（0、300001）与非法 approval id（`bad`，要求 `perm_[a-zA-Z0-9-]{8,64}`，`TaskBroker.java:365`）返回 `invalid_request`；跨任务/错 lease 返回 `workspace_lost`；run timeout 与 plan 不一致返回 `approval_changed`，之后正确重试同一审批仍可运行（该失败不计入消费）。
- 取消/超时/运行中释放：取消 run 返回 `cancelled` 且 `occupied=false`（尾延迟 45 ms）；请求 200 ms 超时在 216 ms 返回 `timeout` 且占用释放；运行中 `release` 使 run 返回 `cancelled`（尾延迟 16 ms），`occupied=false`；运行中 plan 返回 `busy`，status 不改 lease；release 后 review 返回 `approval_expired`、run 返回 `workspace_lost`、不再创建引擎（`engines` 仍为 1）、暂存为 0。
- 压力拒绝 open：压力置 true 后等待 5.2 s（5 秒采样缓存）观察到 open 返回 `memory_pressure`；恢复后等待 5.2 s 才能重新 open（观察项 O-2）。

`extend`（通过，`newDigestOk=true, serialImportOk=true`，见 `evidence/extend-nfs-shim.json`）：

- 基础批次上传 `a.txt`（"hello"）并运行/读完；随后 `extend` 追加 `c.txt`（4 B），扩展后该新批次的 append 从 offset 0 写入 4 字节并返回 offset=4；
- 使用**仅新批次数据**的 digest（`sha256("data")`，与 `bunny-ubuntu-inputs.mjs upload()` 每次调用只对本次新块更新 hash 的行为一致，见 `bunny-ubuntu-inputs.mjs:90-112`）plan 成功，review 同时包含 `a.txt` 与 `c.txt`；run 后假引擎只收到 1 次串口导入（`c.txt`，内容 "data"）。

### 4.3 30/45/60/120 秒边界（真实主机时钟，A 级未改源码）

| 场景 | 边界检查点 | 结果与测量 |
|---|---|---|
| 审批 60 s（`approval-boundary`） | 31 s 压力下 review 仍有效且占用；59.2 s 仍有效；60.4 s review 返回 `approval_expired`，run 返回 `workspace_lost`，`occupied=false`，`engines=0`，暂存为 0 | 通过，墙钟 `60,411 ms`；审批期间压力不提前回收 |
| 空闲 45 s + 重放 15 s（`idle-boundary`） | 14.4 s 读回最后块成功且 SHA 一致；15.4 s 重放返回 `no_output`；25 s status 不续期不回收；44.4 s 仍占用；45.4 s 已回收/引擎停止/暂存清零 | 通过，墙钟 `45,405 ms` |
| 压力 30 s（`pressure-boundary`） | 29.4 s 仍占用；30.4 s 已回收（lease 空、occupied=false），引擎停止 | 通过，墙钟 `30,400 ms` |
| 传输 120 s（`transfer-boundary`，2 线程） | 未读结果：45.4 s/119.4 s 仍占用，120.4 s 回收且引擎停止；停滞上传：45.4 s/119.4 s 仍占用，120.4 s 回收且暂存清理 | 通过，墙钟 `120,410 ms` |

**精度声明**：Java 真实时钟测试在界线前后约 0.4–0.6 s 取样（29.4/30.4、44.4/45.4、59.2/60.4、119.4/120.4 s），不声称毫秒级精确边界；毫秒级边界由 Node 合成时钟测试精确覆盖（见 §4.6）。真实时钟使用主机 `System.nanoTime()` 与 `ScheduledThreadPoolExecutor`，常量 `IDLE=45000, PRESSURE=30000, TRANSFER=120000, APPROVAL=60000`（`TaskBroker.java:21`）未被修改或缩短；空闲阈值不满足 30/45 s 条件时只安排一次下一次唤醒，不使用周期轮询（`TaskBroker.java:174-200`）。

### 4.4 过期回调串到新任务与迟到审批（A 级，`stale-and-late` 通过，墙钟 45,484 ms）

- 任务 A：open → plan → approve，记录其到期 `ScheduledFuture`；测试反射把 `expiry` 置空（仅测试用途，防止 release 取消该定时器），然后 release A。
- 任务 B：open → plan → approve → run → 读完，正常占用；`engines` 仅 1（仅 B 启动）。
- 迟到审批：对 A 的 run 返回 `workspace_lost`；在 B 上使用 A 的 approval id 返回 `approval_expired`；A 的迟到 review 返回 `approval_expired`；B 上使用 A 的 proof approve 返回 `approval_expired`。
- 过期回调：取消 B 自己的定时器（仅测试用途）并置空 `expiry` 字段，等待 45.3 s 后强制调用捕获的 A 旧回调；`occupied()` 仍为 true → 旧回调 **没有** 回收替换任务 B（`TaskBroker.java:193-198` 中 `token!=generation || active!=s || s.running` 守卫；`cancelExpiry()` 递增 `generation`，非运行态的 `release → retire` 会调用它，使旧 token 失效）。
- 说明：该旧回调是**测试强制调用**（`forcedStaleCallback=true`），不是自然墙钟到期（自然到期前 A 的定时器已被置空字段保留下来但测试在约 45.5 s 处结束）；它验证的是“即使旧回调晚到执行也不会误杀新任务”的守卫逻辑。

### 4.5 取消、超时、并发（A 级）

- `concurrency`（通过，见 `evidence/concurrency.json`）：16 线程同时 open 仅 1 成功、15 返回 `busy`；8 线程并发 status 无异常且仅赢家任务携带 lease（其他任务 `occupied=true`、`lease=""`）；2 线程同 offset(0) append 仅 1 成功（返回 offset=4），另一返回 `input_fixed`，随后 offset=4 追加成功到 8，字节未重复；`opensOk=1, opensBusy=15, appendsOk=1`。
- `perf`（见 §4.6）：6 次取消测试（预热 1 + 统计 5）；RunWatch 以 50 ms 为周期检查取消/超时（`TaskBroker.java:427-501`），5 次取消尾延迟中位 34 ms、范围 33–40 ms。
- `smoke` 的取消/超时/运行中释放（§4.2）：全部返回期望错误码并释放占用，尾延迟 <1500 ms 断言通过（实测 45 ms / 216 ms / 16 ms）。

### 4.6 冷热执行、CPU、RSS、取消尾延迟（A 级，`perf` 通过）

同机同进程同夹具；第 1 轮为预热不计入，随后 5 次统计（每次冷执行 = open+plan+approve+run+readAll；热执行 = 同一 lease 上 plan+approve+run+readAll）：

| 指标 | 5 次样本（ms） | 中位 | 范围 |
|---|---|---|---|
| 冷执行 `coldMs` | 66, 79, 64, 70, 83 | **70** | 64–83 |
| 热执行 `warmMs` | 50, 47, 51, 52, 49 | **50** | 47–52 |
| 取消尾延迟 `cancelTailMs` | 34, 34, 33, 33, 40 | **34** | 33–40 |

- `responseBytes=71`（默认合成响应 JSON 字节数）。
- `processCpuMs=560`：整个 `perf` 场景 JVM 进程 utime+stime 增量（`/proc/self/stat` tick×10 ms），包含夹具、JVM、假引擎；不是 Android 应用 CPU，更不是手机耗电。
- `rssKb=93,200` / `rssPeakKb=93,264`：场景结束时 JVM 进程 `VmRSS`/`VmHWM`；包含 JVM 基线，不代表 APK/Android 进程内存。
- 所有性能数字来自无 QEMU 的假引擎，只证明 Broker/协议/Node 侧开销与取消响应；**不能当作真实开机时间、真机 FPS、系统唤醒或耗电**。

### 4.7 Node 合成时钟与插件技能（无需真实等待）

`node --test --test-concurrency=1`（Node v22.19.0，实际耗时 <1 s，模拟时间）：

- `ubuntu-synthetic.test.mjs` **9/9 通过**：
  1. admission 60 s 精确边界：59999 ms 接受、60000 ms 拒绝并保留原因 `busy` / `memory_pressure`；
  2. picker staging 600000 ms：599999 ms 仍存在、600001 ms 过期（Node mock timers）；
  3. receive 120 s 精确边界：119999 ms 成功、120000 ms 返回 `transfer_timeout` 并 release；
  4. 丢失 `take` 最后帧重试一次成功（take 2 次）；连续失败也只重试一次（take 2 次）不循环；
  5. 过期 lease/迟到审批不能在新任务执行：旧 lease 返回 `workspace_lost`，新 lease 上旧审批返回 `denied`，`run=0`；
  6. 上传 1 MiB+17 合成文件：字节级一致、块上限 49152 B、块数 `ceil(size/49152)`、尾块长度 `size%49152`、digest 只覆盖上传数据；
  7. admission 队列最多 8 个等待者，第 9 个立即 `busy`，前 8 个按 FIFO 放行；
  8. skill bundle 归一化：绑定 source/companions/sha256，拒绝坏 SHA、重复文件、保留路径 `scripts/main.py`、`../` 穿越、base64 不一致、>122880 B 文件、>65536 B source、>32 参数、>2048 字符参数；ubuntuTools 名称唯一；
  9. plugin skill 资源遍历：仅允许 `scripts/assets/templates/resources/references` 与 `requirements.txt`；禁用扩展（`scripts/blob.bin`）跳过；50 个文件返回 null；总量 >122880 B 返回 null；`.py` >65536 B 被跳过不致命；文件名 >96 字符返回 null；目录深度 ≥8 返回 null。
  - 未覆盖：upload 的 300 s 传输截止常量仅源码确认，未做边界测试。
- `plugin-projection.test.mjs` **1/1 通过**：`projection.mjs` 直接 import 未生成 bundle，`:memory:` SQLite 验证 `bunny_projection_v13(owner,id)` 主键按 owner 隔离、revision/checksum 不匹配拒绝、篡改 body 被 seal 拒绝、非法形状（含 servers）不落库、remove 仅作用于本 owner。
- `static-contract.test.mjs` **4/4 通过**：UbuntuHost 状态纯探测不再构造 TaskBroker；设置页只 status；插件页只 status；`bunny-preview.mjs` 单处 connect（排除 recovery/peerWake）、onTaskEnded release、stage/select 仅在 `/files`；`mobile.mjs` `skillRows` 缓存与两处清理（`catalogs.clear(); skillRows=undefined;`）、`index.save`/`index?.remove` 接线与 `projection.mjs` owner 主键存在。
- 基线回归（A 级）：Ubuntu Node 4 文件 **25/25**；`python3 -B -m unittest discover -s dsh-go/runtime/bunny-ubuntu/test` **Ran 11 tests OK**。

### 4.8 插件 bundle 的运行阻塞（D 级，未计通过）

- `node --test dsh-go/tooling/bunny-plugins/mobile.test.mjs` 在加载阶段即失败：`ERR_MODULE_NOT_FOUND: Cannot find package 'fflate'`（见 `evidence/plugin-mobile-blocked.txt`）。
- `mobile.generated.mjs`、`official.generated.mjs` 等生成物被 `.gitignore` 忽略且不存在；`build.mjs` 需要固定上游 `MiniMax-AI/minimax-code@83d6ef82...` 与 `mcode-webui@78ff70e6...`，后者 GitHub 404，无法在本沙箱构建。按规则不伪造生成物、不安装依赖、不改依赖锁。
- 因此插件技能只确认了源码级缓存/投影逻辑与资源遍历/归一化单元测试；完整 `mobile.test.mjs` 只能标注为**未测**。

## 5. 缺陷与观察项

### O-1（环境相关观察项，非 Android 缺陷）NFS 上 `JobDirectory.close()` 先删目录后解锁导致带输入开机失败

- **位置**：`dsh-go/runtime/bunny-ubuntu/java/bunny/ubuntu/JobDirectory.java:48-58`（`close()` 在 `finally { lock.release(); channel.close(); }` 之前执行 `Files.deleteIfExists(initrd())`、`.lease`、`dir`）。
- **复现（最小失败用例，未改源码）**：

  ```bash
  SCENARIOS="extend" NFS_SHIM=0 PRODUCT_ROOT=/workspace/worktrees/v14-guest \
    bash dsh-go/tooling/bunny-reliability/v14-guest/run-all.sh
  # 在 NFS 工作树上：extend 失败，stderr 显示 base run = {"ubuntu":true,"ok":false,"error":"worker_failed"}
  # NFS_SHIM=1（仅临时副本把删除移到 finally 之后）时：{"newDigestOk":true,"serialImportOk":true,"ok":true}
  ```

- **期望**：带输入的任务（`extend` / `smoke`，走 `Guest.boot()` 的 `try (JobDirectory job = JobDirectory.create(jobs))`）正常完成并清理 job 目录。
- **实测**：在 NFS 工作树上，`open` `.lease` 后删除打开中的文件发生 NFS silly-rename（`.nfs*`），随后 `Files.deleteIfExists(dir)` 抛 `DirectoryNotEmptyException`；异常从 `JobDirectory.close()` 抛出使 `boot()`/worker 失败，上层映射为 `worker_failed`。Android ext4/f2fs 此类 unlink + rmdir 通常成功，所以归类为沙箱文件系统语义差异；未修改产品源码，NFS-shim 仅改 `JobDirectory.close()` 顺序且 `diff -u` 自动保存（`$OUT/nfs-shim-JobDirectory.diff`）。
- **影响**：NFS 上 CI 不能把未改源码的带输入开机路径计为通过；需使用 `NFS_SHIM=1` 或本地文件系统。若后续希望跨 NFS 更健壮，可留给 V14 评审（本分支无产品源码改动）。
- **证据**：本报告 §4.2；`evidence/extend-nfs-shim.json`、`evidence/smoke-nfs-shim.json`、`EVIDENCE.md` 中失败命令。

### O-2（行为观察，非失败）压力采样有 5 秒缓存

- **位置**：`TaskBroker.java:28-36`（`underPressure()` 每 5000 ms 才重新采样一次 `pressure` 回调）。
- **实测**：`smoke` 中把压力置 true 后必须等待 5.2 s 才能观察到 `open → memory_pressure`；解除后同样等待 5.2 s 才能重新 open。`pressure-boundary` 在 30 s 边界回调时 `underPressure()` 会重新采样，故 30.4 s 回收通过。
- **影响**：内存压力出现/解除后，拒绝新 open 的决策最多滞后约 5 s。属现有设计取舍；主控/V14 若要求更短反应时间需知悉并评估，不应误判为边界测试失败。

### O-3（环境差异）Node 版本与文档目标不一致

- 本沙箱只有 Node `v22.19.0`，仓库既有文档目标为 Node `24.22.3`；本次 Node 测试与基线回归均在 22.19.0 上通过，未在 Node 24 上验证，不得宣称 Node 24 兼容性已通过。

### O-4（未测阻塞）`bunny-plugins/mobile.test.mjs` 无法启动

- 缺 `fflate`（无 `node_modules`）且缺 `.generated.mjs` 生成物；上游 `mcode-webui` GitHub 404。不是代码失败，但按规则记为未测，不能计为通过。

### O-5（测量口径限制）

- Java 真实时钟边界测试的判别窗口约 ±0.4–0.6 s（见 §4.3 精度声明）；性能/CPU/RSS 为 x86 JVM 假引擎夹具数据，不能换算成真机耗时、内存、FPS、耗电或系统唤醒。

## 6. 未测项（不得计为通过）

1. **真实开机与冷暖启动**：无 ARM64 QEMU 二进制/内核 `Image`/rootfs，FakeEngine 只验证串口协议、状态机、超时/取消/导入/导出与资源清理；真实 `BUNNY3` 内核握手、boot 耗时、rootfs 验证未测。
2. **真机内存压力与 Android 生命周期**：无真机 `ActivityManager`/LMK 信号；压力仅由夹具 `AtomicBoolean` 注入。
3. **Flutter/Dart**：无 Flutter/Dart SDK，未运行 `flutter test`/`dart analyze`；设置页、自动授权弹窗、`UbuntuDispatch` 前台/接管 UI 仅源码静态核对。
4. **Kotlin/Android**：无 Gradle/Android SDK，`UbuntuChannel.kt` 主线程/`not_foreground`、Service 绑定、通知/后台限制仅源码审阅与 JVM 桩模拟；未运行仪器测试或真机。
5. **插件全量测试**：`mobile.test.mjs` 及生成 bundle 未运行（O-4）；`store-v13.test.mjs` 等未运行。
6. **普通聊天端到端**：未在真实 App/模型会话中跑完整一轮聊天与 Ubuntu 工具审批流；零开机证据来自 HostHarness + Node 静态断言 + runtime 的 status-only connect 逻辑，不等同于端到端 UI 运行。
7. **300 s 上传截止边界**：常量仅源码确认，未做精确边界测试。
8. **字幕/帧率/耗电/唤醒/FPS**：未测且主机 CPU/计时器/帧回调数据不可代替。

## 7. 主控接线要求与 V14 集成注意事项

1. **基线不可漂移**：V14 集成需基于/记录 `20d96ca6` 与本报告；不要回头改动 30/45/60/120 s、15 s 重放、50 ms RunWatch、5 s 压力采样等常量/语义而不重跑对应夹具。
2. **零开机接线必须保持**：
   - `UbuntuHost.command/control` 的 `status`（及 `release`）走纯探测路径，不构造 `TaskBroker`、不调用 `getNoBackupFilesDir`/`ActivityManager`/assets/bind；
   - 设置页、插件页只允许 `status`（以及显式用户操作后的 revoke 等清理），不得新增 open/plan/run；
   - `bunny-preview.mjs` 仅正常任务轮次 `connect`（recovery/peerWake 排除），`onTaskEnded` 必须 release；`stage/select` 仅 `/files` 路径；
   - Ubuntu 能力必须由模型按工具 schema 选择触发，禁止改为自然语言关键词路由。
3. **授权边界**：保留原生 review/approve/proof 绑定与 `perm_[a-zA-Z0-9-]{8,64}` 校验；`tryUbuntuGrant` 仅在原生 `automatic` 返回 `approved==true` 且前台/可见/有效时提交，失败必须 `revoke`；保留用户接管、前台限制、后台限制、取消、到点/权限提醒与诊断脱敏；账号隔离使用 `owner` 主键 `bunny_projection_v13(owner,id)` 不得放宽。
4. **V14 禁用开关（见契约文件）**：开关必须默认禁用并在**原生边界**（TaskBroker/UbuntuHost/工具暴露层）生效，不只是提示词或 UI 隐藏；禁用后无工具、零开机、旧审批/旧 lease 不可执行、重启一致、进行中任务被清理、重新启用后全新流程恢复且旧审批仍不可用。V14 集成 SHA 到达后先补充开关标识/默认值/入口清单，再按 `V14-DISABLED-SWITCH-CONTRACT.md` D0–D11 逐项留证。
5. **文件/传输**：保持 49152 B 分块与 append offset 校验；`extend` digest 只覆盖新批次（与 `upload()` 一致）；保留 `output_limit` 回收、export 失败不回收工作区语义；压力采样 5 s 缓存行为需在文档/验收口径中写明（O-2）。
6. **CI/环境**：NFS 工作区必须用 `NFS_SHIM=1` 或迁移到本地文件系统，并把未改源码的 `extend/smoke` 失败明确标为环境限制；Node 目标版本 24.22.3 需在具备该版本的环境补跑；插件包需先解决固定上游与依赖再运行 `mobile.test.mjs`；不得修改上游 pin、签名、生产 CI、依赖锁或发布 APK。
7. **V14 复测门禁**：同一对话收到 V14 集成 SHA 后，记录 V14 SHA 与基线 SHA，重跑 `run-all.sh` 全部场景（含 A 级与 B 级分别记录）、D0–D11 契约、并在可用的真机/QEMU/Flutter/Kotlin 环境补齐未测项；任何缺工具、跳过、预期红测均不得计为通过。

## 8. 复跑入口与证据

```bash
# 全量（约 6 分钟墙钟，主要来自真实 30/45/60/120 秒边界等待）
PRODUCT_ROOT=/workspace/worktrees/v14-guest OUT=/workspace/scratch/v14-final \
  bash dsh-go/tooling/bunny-reliability/v14-guest/run-all.sh

# 快速子集（示例：并发 + extend(NFS-shim) + 宿主 + Node + 基线回归）
PRODUCT_ROOT=/workspace/worktrees/v14-guest OUT=/workspace/scratch/v14-subset \
  SCENARIOS="concurrency extend zero-boot node baseline" \
  bash dsh-go/tooling/bunny-reliability/v14-guest/run-all.sh
```

脱敏证据文件位于 `docs/research/v14-guest/evidence/`，字段级索引与原始命令输出见 [`EVIDENCE.md`](EVIDENCE.md)。

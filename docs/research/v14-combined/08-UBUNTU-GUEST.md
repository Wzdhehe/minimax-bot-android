# 08 · Ubuntu Guest 禁用开关与旧审批

**对象**：V14 的 Ubuntu opt-out 开关（`UbuntuHost.java:23-45` 使用 `noBackupFilesDir/ubuntu-disabled` 零字节标记；无标记即允许）、`TaskBroker.java`、`bunny-ubuntu-runtime.mjs`、`UbuntuChannel.kt` 与 `docs/qa/v14-guest.md`。产品源码未改。

## 1. 本轮实际执行

| 检查 | 结果 | 命令/证据 |
| --- | --- | --- |
| 目标仓 Node 测试 | **27/27 通过**，0 失败/跳过，duration_ms 500.87 | `node --test --test-concurrency=1 test/tools.test.mjs test/broker/*.test.mjs`（`guest/node-tests.tap`） |
| Gate JVM 夹具 | **exit 0**；日志：`late release created directory=false`；`start calls=0 boots=0 asset reads=0`；`restart passed`（第二进程见禁用持久化并重新 enable） | `bash test/gate/run.sh "$W" json-20240303.jar`（JDK 17；`guest/gate.log`） |
| probes.mjs | 候选模块：enabled 1,000 次调用耗时 [1.814, 5.211] ms；disabled 1,000 次 [0.734, 9.074] ms；not_bundled 1,000 次仅 1 次调用 [0.525, 0.766] ms（明确缺包记忆） | `node test/gate/probes.mjs ../../tooling/android-node-probe/bunny-ubuntu-runtime.mjs`（`guest/probes.json`） |
| 基线（V13）对照 | 本轮未在本机重跑 probes 基线；QA 分支 V13 结论为基线 1000/1000/1000 次调用 | 仅作背景，不作为 V14 结论 |

Node 27/27 中与重点直接相关的用例（均为本轮实际通过）：

- `disabled status removes tools and invalidates a retained approval without a run or release RPC`（禁用后旧审批不执行、不发 run/release）；
- `expired lease cannot be used to replay an approved command`；
- `task end during native admission releases a late lease before uploading or planning`；
- `approval race cannot dispatch canceled or concurrent work`；
- `nonzero exit, bad result and transport failure do not report success` 等。

## 2. V13 预置契约 D0–D11 对照（严格区分已测/未测）

| 条目 | 本轮状态 | 说明 |
| --- | --- | --- |
| D0 开关事实与默认禁用 | **不符合预置契约（OBS-V14C-01）** | 源码 `UbuntuHost.java:27-35` 无标记时 `enabled=true`，即**默认允许 + opt-out**；`docs/qa/v14-guest.md:24-25` 也写“首装、无标记升级 默认允许”。V13 QA 预置契约 D0 要求默认禁用。这是实现与预置契约的口径差异，需主控确认是否接受 opt-out；不作静默通过 |
| D1 禁用态零暴露 | 部分通过（Node 用例） | 禁用后 `status.available=false` 且工具目录移除的 Node 断言通过；完整 catalog.mjs（27/34/23/34）与提示词/skill 行未在本轮重跑 |
| D2 直接通道拒绝 | 通过（Gate） | 禁用后 `open/extend/append/plan/run/take/enable` 返回 `error=disabled`；`status.available=false`；不创建 ubuntu-v2 目录（`late release created directory=false`） |
| D3 旧审批/旧 lease | 通过（Node 用例） | 见上“invalidates a retained approval without a run or release RPC”；Gate 禁用后直接命令全部拒绝 |
| D4 进行中任务禁用 | 部分通过（Gate busy/race） | `busy()` 验证有预留时 disable 抛 `busy`；32 次并发 open/disable race 通过；完整 Flutter 页面禁用未测 |
| D5 重启一致性 | 通过（Gate restart） | 独立 JVM 进程看到禁用持久化，open 返回 disabled，enable 后可 status available |
| D6 重新启用恢复 | 部分通过 | Gate enable 后 status available；旧 lease 不可复用的完整重启用流程未单独跑 |
| D7 禁用态文件传输/导出/技能 | **未测** | 需 Flutter/完整 broker 套件 |
| D8 设置页/插件页/诊断脱敏 | **未测** | 需 Flutter/Android UI |
| D9 幂等、旧回调、计时器 | **未测** | Deadlines/Grants 时间边界未在本轮重跑 |
| D10 启用路径回归 | 部分通过 | Node 27/27 与 Gate 可用路径通过；完整 catalog/Preview 未重跑 |
| D11 证据/复跑/门禁 | 通过（本组范围） | 命令、结果与脱敏证据见本报告与 `guest/` |

## 3. 未测与边界

- 未运行：`test/gate/Grants --idle/--pressure`、`Deadlines approval/transfer`、`CacheTest`、`catalog.mjs`、真实 Linux QEMU 集成 `live.mjs`、Flutter `bunny_ubuntu_test.dart`、Dart analyze；这些只在 `docs/qa/v14-guest.md` 中有开发侧记录，未经本组复验，不计通过。
- 无 Android 设备/模拟器/QEMU，真实 bindIsolatedService、开机、取消时限、功耗与系统唤醒均未测。
- 结论：**禁用后旧审批拦截**在本轮可执行的 Node 与 Gate 范围内通过；默认口径与预置契约不一致，需主控书面确认；完整 D0–D11 与真机仍阻塞。

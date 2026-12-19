<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Bunny Preview 的 ARM64 真机路线

## S1 后的进展

基于 63ab4ee 补齐预览构建入口、准备和复验、运行时 ABI 检查以及独立验包与真机脚本。构建端请使用[最新步骤](DEVELOPMENT.md)，它已串联下文的手工准备命令，两条路线选一条即可。第 1、2 节保留原审计背景和回归依据。第 3、4 节的真实 APK 和设备验收仍需执行，详见[当前交接](HANDOFF.md)。

## R2 审计背景

审计基线为 R2 提交 `7c5642a`，仓库来源兼容提交为 `10e1f33`。本轮只做静态审计、元数据核验和宿主测试。下文命令是下一阶段操作说明。产品路径均相对 `dsh-go/`，根目录命令另标。参见[交接](HANDOFF.md)、[原 ARM64 执行记录](handoff/ARM64-RUNBOOK.md)、[构建入口](DEVELOPMENT.md)和[保护清单](refactor/CORE-PROTECTION.md)。

## R2 审计结论与范围

**已有默认 Bot ARM64 装配先例。R2 的 Bunny ARM64 Preview 还不能构建并启动。** 首个可交付物是一台指定真机上的独立 Debug 包，打通双库、前后台、模型响应、取消及重启。之后用同源的可测性能构建取基线。保留 x64 Preview 回归和普通 Bot 两条通路，不改应用 ID、namespace、JNI 名称、签名和 Android 数据目录。暂停 R3、历史模块批量删除、Rust 重写和品牌切换。GitHub 名称迁移只影响来源标识。

| 层次 | 已有证据 | 当前仍缺 |
|---|---|---|
| 上游和 Node | 手工生产记录、提交中的独立 ARM64 pin 和消费者，历史上生成过 full ICU 并编译过 addon | 本轮未取到归档，须重验实际文件和最新编译输入 |
| 普通 Bot | 执行手册 B2 记录 76f67a0 的 ARM64 prepare、verify 及另一次本地调试 APK，295445843 字节，SHA-256 前缀 6331421c | 该记录不能证明 Bunny 包、现版引擎或真机运行 |
| Bunny Preview | x64 Debug 入口、双库布局、Linux FD SQLite 和脚本化模型、任务与复核测试 | 无 ARM64 Preview 产物、独立 UID 加载、手机双库或流式性能证据 |
| 16 KiB | 已有 ELF 检查、链接参数和历史普通包对齐记录 | 新包每个库、归档偏移、真 16 KiB 内核逐一验证 |

## 1. 先恢复可复现的输入

根目录 `.github/workflows/android-node-arm64-source.yml` 使用 Ubuntu 24.04、Clang 18、Ninja、ccache、NDK 27.3.13750724。检查 `tooling/android-node-probe/` 下列文件。

- `node-arm64-source-build.json` 固定 RockinChaos/nodejs-mobile 223eec9554b5d344b86d1b411f0255df8cc47f27、Node f7f273a9bb6445f6f7fb6349105e7532972045fb、24.22.2、full-icu、API 26、arm64-v8a。`node-arm64-candidate.json` 对应**手工 Linux x86_64 生产**，模块 ABI 137、ICU 78.3。内层 ZIP 长 43376124 字节，SHA-256 为 `424bee7cf1e9e2cae702fbb797a6a21aeb1ef0a90ab16fe78441a931eb7460ec`，libnode.so 为 `d46110d0505b2f55c13134c907689c0bc5dae35cd7821e2fa79409230ead0a93`。
- 先从原生产者保管位置找回内层归档。用 `prepare-arm64-node.py` 校验提交原字节、生产提交 40c922a1d30f288ee065c77aa5bea66626dfaedf 的祖先关系、四项输入、ZIP 成员、元数据、头文件和 ELF。四项为两份 Node source JSON、build-source.py 和 build-arm64-source.py。浅克隆缺历史时只补提交历史，CRLF 差异使用独立 LF 工作树。此次云端补齐历史后记录及生产输入检查通过，未核验缺失的归档本体。
- 归档不可得时走独立 ARM64 producer，另行评审新输出。Actions 路线用 `verify-arm64-source-run.py` 核查仓库 ID 1442982636、精确名称、分支、workflow、成功作业、同提交输入和有效 artifact。其收据只涵盖外层 ZIP。另核内层、库、许可、配置和源码树，差异必须重新审阅。工作流文件已因仓库名称兼容而变，旧 Actions 运行可能不匹配。禁止以 x64 run 41826964330、通用无 Intl 发布包或旧收据代替。
- `candidateOnly=true` 与 `admittedForProduct=false` 保持原值。候选注释有历史口径，实际判定见 `prepare-product.py:admitted_native_arm64`，它另行校验提交记录、归档摘要、三项能力标志、头文件、NDK、依赖和备份来源。任何单一标志或自报摘要均不构成准入。

### 工具和准备顺序

建议 Linux x86_64 完成来源与交叉编译，Windows x64 或 Linux 负责产品构建、USB 验收。需要 Git、gh、Python 3.11+、Node 24、锁定的 npm 依赖、真实 esbuild 0.28.2 可执行文件、Flutter 与锁文件兼容的 Android arm64 引擎、JDK 17、Gradle 9.3.1、AGP 9.1.0、SDK 36、Build Tools 36.0.0、Platform Tools、NDK r27d、CMake 3.22.1。compileSdk 跟随 Flutter，准备其要求的平台。真机性能另需 Perfetto、ADB、可选外部功耗仪。

在仓库根，以下变量由可信输入路径提供。每批独立工作树和空暂存目录，禁止覆盖曾验收的 x64 目录。

```bash
P=dsh-go/tooling/android-node-probe
M=dsh-go/tooling/mobile-runtime-bundle
python3 "$P/prepare-arm64-node.py" --ndk "$NDK" --archive "$ARM_NODE_ZIP"
python3 "$P/prepare-sqlite.py" --abi arm64-v8a --ndk "$NDK" --esbuild "$ESBUILD" --archive "$SQLITE_TGZ"
python3 "$P/prepare-backup.py" --ndk "$NDK" --archive "$SQLITE_TGZ"
node "$P/test-bunny-store.mjs" --preview "$NEW_BUNDLE" "$OFFICIAL_SOURCE"
```

SQLite 使用 sqlite-runtime-pin.json 的 better-sqlite3 12.11.1，归档 SHA-256 为 `ebf0ed75a7a59dbcb3b24bbd014ef49d9f15bc328e4adcbf516f2a8fadfa2835`。历史 pin 中 x86_64 字段不能当成实际 ELF 的证据。prepare-sqlite.py 按目标检查 Android、V8 arm64、头文件与编译器，校验 FD VFS 和 wrapper 来源。Node 和 addon 进入 `build/abi/arm64-v8a`，备份双目标进入 `build/verified-backup`。逐项匹配 build-inputs、backup-inputs、libc++_shared.so 和许可。预览使用官方 787f87af8420e55fb7f3c51e254db696e6eb3ab2 和 Preview 构建器。默认产品 97818b2890b4acae1c6bd1200a226ff506680628 的资源不得混入。

## 2. R2 审计提出的实施范围与回归门禁

| 必改位置 | 下一阶段改动及验收 |
|---|---|
| `app/android/app/build.gradle.kts:21–23,70–97,135–148` | 两个 flavor、assets/jniLibs 按 ABI 分离、专用 applicationId、debug 资源和 useLegacyPackaging=false 已有。预览任务仅准 preX64DebugBuild，改成明确列出它和 preArm64DebugBuild，两个 verifier 均需成功，拒绝其余构建类型。验证 Dart define 解码、变体和原生包名一致。 |
| `tooling/mobile-runtime-bundle/prepare-product.py:99–125,237–255,289–352` | prepare 和 verify 双向只接受预览白名单 x86_64、arm64-v8a。要求独立输出、primary+bunny、正确 pin、manifest.abi 与 summary.abi 及请求 ABI 全相等。verify-only 同样拒绝缺输出、错布局、跨 ABI、错 pin 和污染目录。沿用两条不同来源链，保留精确文件集合、仓库源摘要和 ELF 核验。 |
| `app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/runtime/IsolatedBotService.kt:47–68,191` | 即使能打包，预览资产读取仍明确拒绝非 x86_64。只扩展为上述两种 ABI，保持 FLAG_DEBUGGABLE、设备支持 ABI、双库、pin、资产集合和摘要检查。验证进程实际架构及 base.apk!/lib/arm64-v8a 的加载路径。 |
| `tooling/android-node-probe/run-bunny-device.py` 旁新增 `run-bunny-arm64-device.py` 与单测 | 原脚本绑定 emulator-5554、API 35、qemu、x64 ZIP 路径和 x64 授权。保留原入口，另建显式序列号真机入口。可提取共用验包函数。禁止自动选第一台设备、清数据、卸载或退回 x64。 |
| 测试 | 补 `test_product_arm64.py`、`test_product_inputs.py`、`test_bunny_device.py` 与 Kotlin 资产读取测试。对两个 Preview 正例、普通 Bot 两 ABI、错误布局/目录/摘要、错误 ELF、非 Debug、伪造单库和混装做矩阵。反例须在模型或数据库写入前失败。 |

门禁完成后才运行以下命令。Windows 按本机路径替换，保持同一 ABI 和来源参数。

```bash
OUT="$M/build/bunny-preview/arm64-v8a"
python3 "$M/prepare-product.py" --abi arm64-v8a --bunny-preview --database-layout primary+bunny \
  --ndk "$NDK" --mobile-bundle "$NEW_BUNDLE" --output "$OUT" --source-build-sha "$REVIEWED_INNER_SHA"
python3 "$M/prepare-product.py" --verify-only --abi arm64-v8a --bunny-preview --output "$OUT"
(cd dsh-go/app && flutter build apk --debug --target-platform android-arm64 --flavor arm64 --dart-define=BUNNY_PREVIEW=true)
```

## 3. 静态验包与 Android 16 KiB

1. 记录 Git SHA、工具链、APK 大小与 SHA-256、Android 包名 `io.github.ccch1mneyyy.dsh_app.bunny.preview`、证书指纹和 Debug 标志。使用 aapt2、apksigner，检查合并 Manifest、服务未导出且 isolatedProcess 生效。只允许 lib/arm64-v8a，逐文件核对 product-inputs.json 与 APK 资源和准备库字节。若 AGP 剥离改变字节，查清产物来源和 strip 规则，不能删掉校验。
2. 分开验 ELF 与 ZIP。Node、libc++_shared、libmbot_node_runtime、libmbot_sqlite_probe、libmbot_sqlite_backup、CMake 生成的 libmbot_runtime_files、Flutter 引擎、插件以及该变体实际包含的其他 .so 全部抽取，用 llvm-readelf -h -lW -d 检查 ELF64 AArch64、依赖闭包、每个 PT_LOAD 的 p_align 至少 0x4000、为二次幂且 offset 与 vaddr 同余。对受控库执行现有 API 和依赖白名单，预编 libc++ 沿用独立规则。探针 libmbot_node_probe 不应替代产品库。
3. `prepare-arm64-node.py:check_android_elf` 已检查 LOAD，SQLite、backup、产品桥和 `app/android/app/src/main/cpp/CMakeLists.txt` 已指定 16384 链接参数。现有产品 verifier 只覆盖 staging。对成品运行 `zipalign -c -P 16 -v 4 "$APK"`，另核所有直接映射库 ZIP_STORED 和数据偏移。检查失败先定位具体引擎、插件或链接目标，禁止用解压到应用私有目录绕开。
4. 分别在 4 KiB 手机和可用的 16 KiB ARM64 手机实测 `adb -s "$SERIAL" shell getconf PAGE_SIZE`。记录 4096 或 16384，确认未借助系统兼容模式。检查页大小相关 mmap、WAL/SHM、重开、备份、JIT、dlopen 和插件路径。SQLite 数据库页大小独立于系统页，不能全局替换 4096。缺第二台时标记 16 KiB 运行待验。

## 4. 真机功能验收

以下 Kotlin 路径相对前述 dsh_app 包。只对用户指定、已授权、boot 完成、非模拟器、支持 arm64-v8a 的设备操作。保留已有数据。若包名相同而证书不符，停止安装并查签名；使用专用测试用户和合成数据。仅升级安装，任何清空操作单独授权。

| 链路与文件 | 操作及通过标准 |
|---|---|
| 冷启动与隔离 | `runtime/BotRuntimeExecution.kt`、`IsolatedBotService.kt`、`BotRuntimeStartBudget.kt`。记录 bot_assets_manifest_verified → bot_isolated_peer_verified → bot_grants_sent → bot_ready 以及 Flutter 首次有效状态和可输入时刻。检查 Main、guest 不同 UID，Binder 校验调用 UID、会话和死亡撤销。不能只看 launcher 或 am start -W。10 秒身份等待、180 秒启动预算是失败边界，不能当性能目标。无 FGS 异常、ANR、SIGSEGV 或加载失败。 |
| JNI、数据库与持久化 | `isolation/RuntimeDatabaseLayout.kt`、`RuntimeDatabaseFiles.kt`、`runtime/native-node/bootstrap.cjs`、`tooling/android-node-probe/src/main/cpp/node_probe.cpp` 和 fd_vfs_node.cpp。Main 获取执行租约，按 db/wal/shm/journal、bunny_db/bunny_wal/bunny_shm/bunny_journal 顺序传 8 个数据库 FD，描述符另传。JNI 允许 4/8，但 Preview 必须 8。主库 v2/sqlite/runtime-state.sqlite、次库 bunny/data/bunny.sqlite 各自读写和 WAL 恢复，拒绝缺项、换序或跨会话授权。检查重复启动、停止、隔离进程意外退出、重新打开、任务恢复、旧请求失效、双库完整性与 FD 无持续泄漏。 |
| 业务回读 | 建两事项、两任务、主聊偏好与工作账本，记录非敏感 ID、版本和计数。并行逆序完成后切换事项，检查任务归属、主聊摘要失效、审批一次性、手动复核与交付文件。重启后再比对，检查已结束回合不重复派发。验证备份服务独立 UID、单库快照内容冻结及只读；未证明双库同一时点一致性前不承诺成组恢复。 |
| 请求和流 | `runtime/minimax-bot-host/{bunny-text-executor,bunny-workbench,native-probe-client,model-fd-client}.mjs`、`isolation/ModelRequestClient.kt`、`bot/NativeModelRequestHost.kt`、`bot/NativeModelChannel.kt`、`model/NativeModelBroker.kt`。先用合成上游经真实 broker、Binder、AF_UNIX FD 和 SSE 回放，64 KiB 内联、超过后走管道、1 MiB 上限按 UTF-8 字节测边界。分片中文、慢首包、流中断、超时、停止后再发、单会话取消不影响其余三条。主聊按设计等正文，任务详情验证增量事件、顺序和去重。凭据只由 Main 持有，不给 guest 配网络或明文 Key。 |
| 设备特有行为 | Home 键、锁屏、息屏、网络切换和系统回收。进程存活时到期提醒、任务结束及审批通知按权限和分类送达，点击只定位不授权。验证文件选择、授权释放、ASR 与 MMX 未配置时安全失败。真实联网与付费请求另获授权后执行，离线回放不能替代真实供应商验收。 |

推荐参照 RuntimeDatabaseLayoutTest、RuntimeDatabaseFilesTest、RuntimeDescriptorTest、RuntimeSnapshotOwnerTest、RuntimeCoordinatorProbeTest 和 test-bunny-preview.py。先核对各探针的 abiFilters、JNI 路径及 runner，不能把 x64 probe 通过算作 ARM64 产品通过。真机报告只留环境、摘要、时序、状态码与脱敏计数，不附 token、聊天原文、私有路径或完整 logcat。

## 5. 性能基线协议

**先验功能，再比较性能。** 当前 Gradle 和 Android 双门禁均不允许普通 Profile。下阶段单独设计内部 benchmark 变体，绑定独立测试入口、可验证的构建标记、签名策略及固定测试资产，保持原 Preview Debug 和发布拒绝规则。需要重新审阅时停在 Debug 诊断，禁止直接关闭 FLAG_DEBUGGABLE 检查。性能结论用同一台手机同一 Profile 或发布等效配置重测，不能用 Debug 或 x64 模拟器外推。

固定 Android 版本、页大小、刷新率、亮度、网络、温度、电量区间和省电模式，记录机型、SoC、RAM、版本与数据规模。先预热 3 次，基线与候选交替运行，热降频单列；每个场景记录成功数、错误和取消数、原始样本及中位数，足量样本给 P95 和最大值，少量长跑报告各轮。固定 Broker 测试替身只替换外部供应商响应，使用相同节奏、长度和种子的无敏感数据，经受控通道传输，不给隔离进程直连。Perfetto 看调度、频率、Binder 和 FrameTimeline，dumpsys meminfo 看 PSS，/proc 可读时记录 FD 与线程数。按 PID 和 UID 区分 Main、运行时、备份 worker；重启后重新采样。

| 场景 | 样本与指标 |
|---|---|
| 启动 | 首次安装或升级首次启动与已有资产的进程冷启分列。独立测试用户记录首次样本，冷启 20 次、热恢复 20 次。单调时钟对齐启动、首帧、资源验证、UID、FD、ready、首个可输入帧，分别给端到端和分段耗时。 |
| 空闲内存、CPU | ready 后静置 2 分钟，再前台和后台各 10 分钟。每 10 秒记录进程 PSS、RSS、堆和线程，CPU 按进程 CPU 时间差除墙钟计算，100% 为一核。比较任务前、峰值、停止后 60 秒及 5 分钟回落，至少 3 轮。 |
| 并行任务 | 1、2、4 个不同会话各做 20 组，每组同一输入、固定 100 个 SSE 分片、间隔 50 ms。再单测四任务占满时主聊、复核和压缩竞争，记录排队、首事件、总耗时、吞吐、PSS 峰值、取消释放时间、失败率。总模型流池 4 个，并发降档不能杀在途；同会话保持串行。 |
| 长会话 | 构造 100、1000、10000 条含 Markdown、工具、问答、权限、任务卡的历史，固定滑动距离与节奏，往返各 10 轮。记录构建、栅格耗时、超帧比例、首屏、分页与锚点跳动。按 1000/实际 Hz 毫秒判断帧预算，检查后台刷新和上下文压缩期间滚动。 |
| 记忆和检索 | B4 空库、6+6、12+12 条，分别测读取、版本写入、主聊注入耗时与额外 token。另测历史 1k/10k 行的命中、未命中、分页和来源回查，每类 30 次。关闭记忆后不得继续注入，账本独立；不要混算全文检索与偏好读取。 |
| 流式输出 | 30 轮固定回放，另加半包 UTF-8、长停顿、断线和取消。分别测提交至出队、首字节、首个有效内容、首个可见任务增量、末包及主聊完整气泡；统计分片间隔、丢重、停止到资源释放。真实网络另表。 |
| 后台耗电 | 同亮度与网络，息屏断充，系统空白、服务空闲、固定定时与任务回放各 60 分钟 × 3。读 batterystats、可用的电荷计数器和 Perfetto 唤醒记录，比较 mAh/h 或电量百分点/h、CPU 时间、唤醒次数、通知延迟和漏报。避免 USB 供电与高频轮询干扰，不重置用户电池统计。 |

首轮只建立观测基线。崩溃、串话、授权越界、数据丢失、重复付费派发、取消后持续占槽均阻断。性能预警建议为同机同负载连续两组 P95 或稳态 PSS 恶化超过 15%，先排除温度、网络和测量噪声，再定位热点。无足量实测前不设绝对达标值。

## 6. 交付顺序与停止条件

1. 云端现在可做源码、来源、反例和模拟数据测试。本次 ARM64 宿主 72 项、产品准备 37 项、x64 来源 6 项、设备脚本宿主 2 项通过。真实 x64 run 只读核对通过。没有本轮 ARM64 二进制、APK 或设备结果。审计环境未定位可用的 NDK 和候选 ZIP，根盘余量约 1.4 GiB，不在这里重建 Node。
2. 受信构建机先恢复候选、复验输入，再做三处准入改动和真机 runner。交付物包括拒绝矩阵、准备清单、验包记录与可回滚提交。没有可验证来源时先停，不更换摘要迎合本机文件。
3. 指定 ARM64 设备完成 Debug 最短闭环，再做双库、并发故障与后台恢复。4 KiB 与 16 KiB 分开签收。保留上一版签名相同的测试包和测试数据副本，升级与回滚须先验证数据库兼容，避免以清数据掩盖失败。
4. 另批批准性能构建和测量。先复现再优化，每次只调整一个已定位热点。完成标准是可重放的设备报告、性能原始样本和缺口清单，不能以安装成功或 bot_ready 单项替代。

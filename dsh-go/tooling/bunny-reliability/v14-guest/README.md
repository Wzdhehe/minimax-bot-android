# V14 Guest 独立验收工具（V13 基线 20d96ca6）

本目录是**测试专用**夹具，不编译进产品，不修改产品源码。用于在无真机、无 QEMU 的 Linux 沙箱里直接编译并驱动未修改的产品 Java（TaskBroker/Guest/JobDirectory/UbuntuHost/WorkerClient/IsolatedEngine/WorkerService）与 Node 运行时，并由 `run-all.sh` 一键复跑。

## 快速开始

```bash
# 默认产品根目录 = 本脚本上溯 4 级（仓库根）；也可以显式指定 PRODUCT_ROOT
PRODUCT_ROOT=/path/to/minimax-bot-android bash dsh-go/tooling/bunny-reliability/v14-guest/run-all.sh

# 只跑指定场景（空格或逗号分隔），结果写到 OUT 目录（默认 $PWD/v14-guest-results-<时间>）
PRODUCT_ROOT=/path/to/repo OUT=/tmp/v14-results \
  SCENARIOS="concurrency extend zero-boot node" \
  bash dsh-go/tooling/bunny-reliability/v14-guest/run-all.sh
```

依赖：OpenJDK 17（`javac`/`java`）、`/usr/share/java/json-android.jar`（Debian `libandroid-json-org-java`，可用 `JSON_JAR=...` 覆盖）、Node >= 22（验收机为 v22.19.0；基线文档目标为 Node 24.22.3，本工具未在 24 上验证）、Python 3.11（基线 Python 测试）。无网络、无真实账号、无 QEMU/ARM64 镜像。

`SCENARIOS=all`（默认）约需 6 分钟墙钟，因为 30/45/60/120/45 秒 TaskBroker 边界使用真实主机时钟，绝不缩短常量。可用下列场景名：

- Broker（未改源码）：`approval-boundary`、`idle-boundary`、`pressure-boundary`、`transfer-boundary`、`stale-and-late`、`concurrency`、`perf`
- Broker（需要 JobDirectory 输入镜像）：`smoke`、`extend`。默认 `NFS_SHIM=1` 在临时副本里只交换 `JobDirectory.close()` 的删除/解锁顺序（用于 NFS 沙箱；见下文）；本地 ext4/f2fs 可设 `NFS_SHIM=0` 直接跑未改源码。
- 宿主：`zero-boot`、`worker-client`、`isolated-engine`
- Node/Python：`node`（新增 3 个独立测试文件）、`baseline`（基线 Ubuntu Node 4 文件 + Python unittest）

## 夹具摘要

- **Android 桩（16 个）**：`java/stubs/android/{content,content/pm,content/res,app,os}/*.java`。提供 Context/ActivityManager/Service/ServiceConnection/ParcelFileDescriptor/Build/Process/Looper/Parcel/Binder/IBinder 等最小 API；`Build`、`Process`、`Looper`、`Parcel` 带测试可控字段（如 `Build.VERSION.SDK_INT`、`Process.is64Bit/myUid/isIsolated`、looper 线程归属、`Parcel` 顺序读写）。
- **FakeEngine（`TestSupport.java`）**：实现真实 `Guest.Engine` 接口与 `BUNNY3` 串口帧协议（`@name size sha256` 输入导入、`+base64`/ACK 请求帧、`=base64`/END 响应帧，12 KiB 分片）。不启动任何内核；可配置延迟（取消/超时）、响应体（>512 KiB 触发 output_limit）、导出数据/缺失导出。记录 starts/stops/imports/exports/importedNames/capturedInitrd。所有“引擎启动”均指 FakeEngine，不代表真实开机。
- **Fixture（`TestSupport.java`）**：临时目录内含 `cache`、`transfer`、`jobs`；合成 `Image`（1024 B，SHA 命名）与 `root.zst`（2048 B）写入 cache；`TaskBroker(transferDir, factory, pressure::get)`；`stagingFiles()` 统计未清理暂存。合成数据全部由固定种子生成，不含凭据/用户数据。
- **NFS 说明**：本验收工作区是 NFS 挂载（沙箱绝对路径略）。基线 `JobDirectory.close()`（`dsh-go/runtime/bunny-ubuntu/java/bunny/ubuntu/JobDirectory.java:48-58`）在 `lock.release()/channel.close()` 之前删除打开中的 `.lease` 与目录；在 NFS 上 `rmdir` 会抛 `DirectoryNotEmptyException`（.nfs 迁名文件），导致任何带输入的开机路径（`extend`、`smoke`）返回 `worker_failed`。`NFS_SHIM=1` 时脚本把 4 个产品 Java 源文件复制到临时目录，**只**把 close 顺序改为先 `finally` 释放锁/关闭通道、再删除 `.lease` 与目录，并保留 `diff -u` 证据；`extend`/`smoke` 的结果必须标注为“NFS-shim 临时副本”，不是未改源码结果。Android ext4/f2fs 上删除已打开文件通常成功，此现象归类为沙箱文件系统差异而非设备缺陷（详见 `docs/research/v14-guest/V13-ACCEPTANCE-REPORT.md` 观察项 O-1）。
- **Node 测试**：`node/ubuntu-synthetic.test.mjs` 通过覆盖 `performance.now` 与 Node `mock.timers` 使用合成时钟（真实等待为 0），直接 import 产品 `bunny-ubuntu-inputs.mjs`、`bunny-ubuntu-runtime.mjs`、`runtime/bunny-ubuntu/tools.mjs`、`bunny-plugins/ubuntu-resources.mjs`；`plugin-projection.test.mjs` 用 `:memory:` SQLite 直接测 `bunny-plugins/projection.mjs` 与 `skill-snapshot.mjs`；`static-contract.test.mjs` 只做源码级接线断言（不替代真机 UI）。
- **构建隔离**：所有 `.class` 与 NFS 测试副本默认写入 `mktemp -d` 临时目录，不写入产品树；`KEEP_BUILD=1` 可保留，`OUT` 指定结果目录。

## 未覆盖（不得计为通过）

真实 ARM64 QEMU 开机/冷暖启动、真机内存压力与低内存杀进程、Flutter/Dart 分析与 widget 测试、Kotlin/Gradle 测试、Android UI/通知/省电/真机 FPS、`bunny-plugins/mobile.test.mjs` 与生成后的 bundle（缺 `fflate` 与 `.generated.mjs`，且 `build.mjs` 固定的上游 `mcode-webui` 在 GitHub 404）。Java 真时钟边界在界线两侧 0.4–0.6 秒取样（非毫秒级精确）；毫秒级边界由 Node 合成时钟覆盖。

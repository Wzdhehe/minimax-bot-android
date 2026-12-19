<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Bunny Android ARM64 构建与诊断交接

仓库 Wzdhehe/minimax-bot-android，开工分支 origin/feat/t-plugins，基线 `018e95946d3f4de83101becc50b0d8be2a009d09`。宿主 Python 3.11+、Node 24、Bash。以下均从仓库根执行，报告放在仓库外。

## 主线合并

先在解压目录运行 `sha256sum -c SHA256SUMS`。在干净、完整历史的 LF 工作树创建自己的集成分支。PATCH_DIR 指向解压目录绝对路径。三份补丁用 git apply，逐条检查退出码。

```bash
git status --short --branch
git rev-parse HEAD
git switch -c integrate/bunny-arm64-checks
git apply --check --index "$PATCH_DIR/0001-arm64.patch"
git apply --index "$PATCH_DIR/0001-arm64.patch"
git diff --cached --check
git diff --cached --stat
git commit -m 'Add independent Bunny ARM64 build checks and performance capture'
```

0001 只新增 dsh-go/tooling/bunny-arm64/。无需注册到应用。0002-bootstrap.patch 是独立可选接线，仅变更共享的 runtime/native-node/bootstrap.cjs 并附 Linux 资源测试。它也影响 x64 与普通 Bot，主线请单独审阅、单独提交，任一调用方不满足资源契约时先不合入。保留现有 JNI 校验、UID、FD、数据库、启动事件和审批逻辑。

```bash
git apply --check --index "$PATCH_DIR/0002-bootstrap.patch"
git apply --index "$PATCH_DIR/0002-bootstrap.patch"
git diff --cached --check
node --expose-gc dsh-go/tooling/bunny-arm64/asset-probe.cjs
git commit -m 'Avoid retaining bootstrap resource buffers in Node loader hooks'
```

0003-preview-build.patch 也是可选接线，可以在 0001 后独立采用。仅修改 test-bunny-store.mjs 的 --preview 打包分支并附复现检查器。用固定的 esbuild 虚拟模块名替代随机临时文件路径，仍从已验证的 store 中间文件加载。所有真实仓库输入继续按字节校验。不会注册工具或修改运行时业务。该改动影响两种 ABI 的 Preview，需重新打包，勿沿用旧 staging。

```bash
git apply --check --index "$PATCH_DIR/0003-preview-build.patch"
git apply --index "$PATCH_DIR/0003-preview-build.patch"
git diff --cached --check
git commit -m 'Use a deterministic store identifier during Preview builds'
```

分支已前进时仍先检查，冲突时在新分支上人工协调，勿覆盖其他开发者版本。资源改动必须重建 staging 和 APK。回退用 git revert 对实际提交逆序撤销并重建。不要删除用户数据。没有改动主线共享业务入口或 HANDOFF.md。

## 已有能力和本轮增量

原有 ARM64 Debug、双库、官方源输入、独立 UID、生产候选准入、静态验包与安装脚本见 docs/ARM64-PLAN.md、docs/DEVELOPMENT.md、docs/HANDOFF.md。直接复用其检查器。新增的 gate.py 交叉核对生产提交、当前提交与工作树四份输入，检查 NDK 精确版本、SQLite 适配器及 backup 输入全集、准备库与最终 staging、备份服务隔离及 APK JNI 导出。native_check.py 允许在缺 Node 归档时独立编译备份与文件发布库，结果不进入产品。device.py 验证设备与安装包后采集。没有加入发行包、Profile 后门或同 UID 回退。

### 来源和独立检查

```bash
A=dsh-go/tooling/bunny-arm64
P=dsh-go/tooling/android-node-probe
SDK="$ANDROID_HOME"
NDK="$SDK/ndk/27.3.13750724"
python3 "$A/gate.py" pins
python3 "$A/native_check.py" --ndk "$NDK" --sqlite "$SQLITE_TGZ"
```

SQLite 取 sqlite-runtime-pin.json 中的 URL 和 SHA-256。NDK r27d 取 Android 官方仓库，按官方元数据核对。pins 只验来源记录。生产提交 40c922a1d30f288ee065c77aa5bea66626dfaedf 必须是祖先。浅克隆补齐历史。Node 24.22.2、模块 ABI 137、ICU 78.3、Android API 26、arm64-v8a。原手工候选内层 ZIP 43376124 字节，SHA-256 为 424bee7cf1e9e2cae702fbb797a6a21aeb1ef0a90ab16fe78441a931eb7460ec。缺件则停止产品装配。不能用外层 Actions 收据、普通 Node 或 x64 库替代。

需重新生产时按 docs/handoff/ARM64-RUNBOOK.md 准备隔离 Linux 构建机和干净的 RockinChaos/nodejs-mobile 223eec9554b5d344b86d1b411f0255df8cc47f27 及 Node 子模块 f7f273a9bb6445f6f7fb6349105e7532972045fb。先用下述命令加 --check-only 预检，再执行完整生产。新候选另行独立评审，禁止改摘要适配产物。保持 candidateOnly 和 admittedForProduct 原值。

```bash
python3 "$P/build-arm64-source.py" --mobile-source "$MOBILE_SOURCE" --ndk "$NDK" --jobs 2 --output "$NEW_CANDIDATE"
```

### 产品构建

使用空 staging 的独立工作树。SDK 36、Build Tools 36.0.0、CMake 3.22.1、JDK 17、兼容锁文件的 Flutter 和 Android arm64 引擎。OFFICIAL_SOURCE 为官方 787f87af8420e55fb7f3c51e254db696e6eb3ab2 源码。新入口依赖同一工作树保留已验证的中间输入，到验收结束前不要清理。失败后保留原目录排查，在新工作树重试。

```bash
set -eu
python3 "$A/gate.py" inputs --node "$ARM_NODE_ZIP" --sqlite "$SQLITE_TGZ"
(cd dsh-go/tooling/model-sdk-probe && npm ci --ignore-scripts)
(cd dsh-go/tooling/mobile-runtime-bundle && npm ci --ignore-scripts)
python3 "$A/gate.py" prepare --sdk "$SDK" --node "$ARM_NODE_ZIP" --sqlite "$SQLITE_TGZ" --source "$OFFICIAL_SOURCE"
python3 "$A/gate.py" verify --sdk "$SDK"
export ORG_GRADLE_PROJECT_mbotPython="$(command -v python3)"
(cd dsh-go/app && flutter pub get && flutter build apk --debug --target-platform android-arm64 --flavor arm64 --dart-define=BUNNY_PREVIEW=true)
APK=dsh-go/app/build/app/outputs/flutter-apk/app-arm64-debug.apk
python3 "$A/gate.py" apk --sdk "$SDK" --apk "$APK"
```

## 真机一键启动验收

只用已授权、无运行任务、已备份的专用测试手机和合成数据。指定 SERIAL、独立来源的可信 Debug 证书 SHA-256（64 位无冒号）、预期页大小 PAGE（4096 或 16384）。首次命令会执行 install -r 和 force-stop，随后冷启、Home、热恢复。已安装相同包可省略 --install。报告文件必须不存在。无自动选机、卸载、清库或放宽隔离。设备 shell 不能读 base.apk、ps 数字 UID、阶段日志或包使用 split APK 时验收阻断，保留失败原因，不降级。

```bash
R=$(mktemp -d)
D=(python3 "$A/device.py" --sdk "$SDK" --apk "$APK" --serial "$SERIAL" --certificate-sha256 "$TRUSTED_DEBUG_CERT_SHA256" --page "$PAGE")
"${D[@]}" --install --allow-stop --report "$R/first.json"
"${D[@]}" --allow-stop --rounds 3 --report "$R/warmup.json"
"${D[@]}" --allow-stop --rounds 20 --report "$R/start.json"
```

分开记录安装后首次和已有资产的进程冷启。elapsed_ms 是设备 date 到各 logcat 事件的相对墙钟毫秒，含 ADB 往返，非单调端到端首帧。各阶段差值可定位 manifest、peer、grants、资源装载、文件系统、模块导入、ready。缺可选阶段不能推算。hot 使用相同 PID/UID 的 am WaitTime，未证明首个可输入帧。结合 Perfetto 手动查看首帧、Binder、调度和频率，校时或热降频时重测。4 KiB 与原生 16 KiB 各签一次，另确认没有页大小兼容模式。

### 性能与业务验收

下列场景只观测，启动和安装标志仅用于上段。分别准备场景，逐行运行。任务数是操作者标签，脚本不会创建、读取或验证聊天和任务，不调用付费模型。报告只保留结构化计数，缺数据为 null 或 partial，incomplete 表示失败。collected 只表示采集完成。

```bash
"${D[@]}" --scene idle --seconds 600 --report "$R/idle.json"
"${D[@]}" --scene background --seconds 600 --report "$R/bg.json"
"${D[@]}" --scene tasks1 --seconds 60 --interval 2 --report "$R/one.json"
"${D[@]}" --scene tasks2 --seconds 60 --interval 2 --report "$R/two.json"
"${D[@]}" --scene tasks4 --seconds 60 --interval 2 --report "$R/four.json"
"${D[@]}" --scene scroll --hz 60 --seconds 30 --interval 1 --report "$R/scroll.json"
python3 "$A/timeline.py" "$FLUTTER_TRACE_JSON" --hz 60
"${D[@]}" --scene battery --seconds 3600 --report "$R/power.json"
node "$A/replay.mjs" 20 > "$R/linux-fd.jsonl"
```

- 固定刷新率、亮度、温度、电量、机型、网络和省电模式。前台 ready 静置 2 分钟后开始，后台先手动 Home。每 10 秒采集，3 轮。CPU 用进程 ticks 或 ps TIME 整秒差，100% 为一核，粗粒度读数不用于短跑判断。看 PSS、RSS、Java/Native 堆 PSS 与任务后 60 秒、5 分钟回落。
- 真机 1/2/4 各 20 组，使用受控合成上游、不同任务会话和固定 100 个 50 ms 分片。4 路需允许 4 个任务并行。单独记录首有效增量、总时长、错误、取消释放与串话，停止一路时其余三路应继续。Linux replay 走实际四槽池和继承 FD，输出队列、首内容、间隔、末片、关闭和吞吐，不含 Android Binder、真实任务调度或 UI。
- 固定 100、1000、10000 条合成历史，各往返滑动 10 次，检查分页、锚点和卡片。--hz 用实测值。gfxinfo 是 HWUI 环形窗口，可能漏帧或不覆盖 Flutter Surface，不能当 Flutter 帧率。另用 timeline.py 离线读取 DevTools Chrome Trace JSON 的 Frame 和 Rasterizer::Draw 等事件，分别统计，避免相加。无轨道时用 Perfetto FrameTimeline 复核。Debug 仅供诊断。
- 耗电使用无线 ADB，断充、息屏后开始，60 分钟 × 3。两端检查 Asleep、放电、无供电，期间无轮询，不重置统计。整机电荷差换算 mAh/h，不能归因给单个应用。中途亮屏、充电、进程变化或计数器异常时废弃。对照系统空白用外部电表或系统电池统计，另测服务空闲、调度、回放，检查通知及唤醒。
- 人工核验双库各自 WAL/SHM、重开持久化、缺失/乱序 FD 拒绝、授权撤销、独立备份 UID、快照只读、热启动不重复派发、取消后恢复、后台回收与崩溃。双库同时点恢复不在本次证明范围。发现异常立即停止，勿以清数据重试。报告不得附原始 trace、完整日志、密钥、聊天或设备序列号。

### 可重复的 Linux 对照实验

以下命令需先按上文准备两处 npm 依赖。MOBILE_SOURCE 为锁定的 nodejs-mobile 工作树。recipes 模式只校验上游脚本、gitlink 和派生脚本的字节，不执行上游代码，也不能代替生产者检查 Node 子模块树、工具链、真实 ICU 配置和产物。

```bash
python3 "$A/gate.py" recipes --mobile "$MOBILE_SOURCE"
python3 -m unittest discover -s "$A"
python3 "$A/stream_report.py" "$R/linux-fd.jsonl" --rounds 20
```

安装 0003 并完成 npm ci 后，运行 `python3 "$A/reproduce.py" --source "$OFFICIAL_SOURCE"`，它在两个临时根目录重新生成 Preview 并核对全量文件集合与字节。范围限于同一工作树、工具和依赖，不等价于 APK 可复现。

安装 0002 后，可在 Linux x86_64 用当前宿主 Node 24 同版本、独立验证的官方头文件目录 HOST_NODE_HEADERS（包含 node.h）运行下列实验。需要 g++、cc 和已有基线 Git 对象。仅加载本机从受信输入生成的 addon、wrapper 和 JS，勿传未知二进制。产物在仓库外，仅供宿主测试，不能用作 Android 输入。

```bash
F=$(mktemp -d)/fixture
python3 "$A/host_fixture.py" --stage "$F" --sqlite "$SQLITE_TGZ" --headers "$HOST_NODE_HEADERS" --source "$OFFICIAL_SOURCE"
python3 "$A/startup_bench.py" --bundle "$F/mobile" --addon "$F/libmbot_sqlite_probe.so" --wrapper "$F/wrapper.cjs" --rounds 40 > "$R/linux-boot.json"
python3 "$P/test-bunny-preview.py" "$F/mobile" "$F/libmbot_sqlite_probe.so" "$F/wrapper.cjs"
```

交替启动基线与候选，各预热 3 轮，再各跑指定轮数。每次新进程、空双库、8 个 FD，固定 Preview 资源。模拟 JNI 入口，模型目录为空。readyMs 从 JS 桥开始至 ready，不含系统建进程、APK 解压、Binder 和 Flutter 首帧。RSS、ArrayBuffer 为 ready 后 4 次显式 GC 的读数。peakRssKiB 为 Linux 进程最大 RSS。比较同一轮实验的分布，不据此设手机性能门槛。

并发统计检查轮数、重复组、分片数、时间序列和吞吐一致性，每组取最慢流再计算中位数和 P95。真机启动报告 stage_ms 按成对事件计算，缺少关键分段或任一采样窗口的 PSS、RSS、CPU 数据时标为 partial。采集按单调时钟对齐，慢 ADB 采样不补造样本。

### 如何解读占用

0002 的 Linux 空闲探针使用上文 F 目录。以下命令对当前启动脚本采样 120 秒，每 5 秒记录进程读数，不强制 GC，不生成任何模型请求。CPU 按 ready 后进程 user+system 时间差除以实际墙钟时间，100% 为一核。只覆盖 Linux 的 Preview 运行时和空双库，不含 Flutter 前台轮询、Android 独立进程、设备后台限频或网络。

```bash
python3 "$A/startup_bench.py" --bundle "$F/mobile" --addon "$F/libmbot_sqlite_probe.so" --wrapper "$F/wrapper.cjs" --idle-seconds 120 > "$R/linux-idle.json"
```

真机优先读 observed_process_totals.pss_kib 和 cpu_pct_one_core。只加总当前已识别的主进程、运行时和可见的备份进程，同一采样点任一进程缺项时舍弃该点的合计，不能代替 GPU 内存或覆盖所有系统代管开销。各进程依次采样，合计近似同步。RSS 仅按进程列出。idle、background、scroll 通过活动管理器的前台记录核对采样场景，只记录布尔值。多窗口请单独复核。前后台不符、不可识别、间隔超过计划的 1.5 倍、时间窗口不完整都标记 partial。采样或启动中观察到进程身份变化则中止，不跨进程比较。任务数标签仍需人工核实。

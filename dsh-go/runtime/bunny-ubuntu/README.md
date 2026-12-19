<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Bunny Android 本地 Ubuntu 执行模块

基线为 Wzdhehe/minimax-bot-android 的 origin/feat/t-plugins，完整提交为
`018e95946d3f4de83101becc50b0d8be2a009d09`。开发分支为 `dev/ubuntu-executor`。
本补丁只新增 `dsh-go/runtime/bunny-ubuntu/`。没有改动现有应用、共享入口、运行时钉点或交接文件。

**单 APK 全内置。** 只有一个 Bunny 应用。ARM64 引擎、内核、Ubuntu、Python、Excel、图片、PDF、数据分析工具都随 APK 提供。手机无需下载运行环境。首次使用只在本地解包并校验。后续允许按需获取的内容限定为插件市场的插件和技能，市场接入在本模块范围之外。Linux 宿主验证已完成，主线尚需接线并在 Android 设备验收。详见 [TESTS.md](TESTS.md)。

## 选择与审计

旧 DSH 的 `runtime/build-runtime.sh` 使用 Ubuntu Base、python-build-standalone 和 Termux PRoot。原 `runtime/lib/rtbuild.py` 会把 Python 放在 /opt/python，补 python 与 pip 的命令链接。旧 Android `RuntimeController.kt` 准备手机存储及多个桥接文件，`DshProcess.kt` 从应用数据目录启动。直接复用该启动链会把应用权限和工具执行混在一起。这里复用两份 ARM64 输入摘要与 ELF 检查代码，不恢复旧 DSH 服务，不把 PRoot 当作隔离边界。

本实现用 QEMU 全系统 TCG 运行 Linux 内核和 Ubuntu 24.04.5 ARM64 用户态。内核取自 Alpine 的 virt 发行件，解释器为 CPython 3.12.15。无需 KVM。代价是安装体积、冷启动和内存占用，首版只开放一个工具任务，普通 Node 聊天和任务调度无需启动它。Android 方案在同一 APK 内声明未导出的 isolatedProcess 服务。已有 Node 继续在自己的进程中执行。Ubuntu 的宿主权限与 Node 和 UI 均分开。当前实现要求此功能运行在 ARM64 Android API 29 及以上，其他设备保留已有功能但不注册 Ubuntu 工具。

官方契约按该分支锁定的 MiniMax-AI/minimax-code `787f87af8420e55fb7f3c51e254db696e6eb3ab2` 核对。参考 `packages/agent-tools/src/core-tools/defs.ts`、`packages/agent-tools/src/desktop/local-bash-input.ts`、`packages/harness/src/agent-host/runner/ptc/run-code-tool.ts`。移动端现有契约见 `tooling/android-node-probe/bunny-actions.mjs` 与 `bunny-file-tools.mjs`。

| 官方工具 | 本模块提供的范围 |
|---|---|
| bash | command、description、timeout_ms，默认 120 秒，上限 300 秒。前台、无交互，每次从 /work 启动，拒绝异步后台，合并 stdout 和 stderr。 |
| read | ubuntu_read 只读 UTF-8 文本，offset 从 1 开始，最多 2000 行、48 KiB，返回 next_offset。现有附件及多媒体读取保持原样。 |
| write | ubuntu_write 使用 path 与 content，创建父目录并原子替换，返回字节数和覆盖标记。 |
| edit | ubuntu_edit 使用 file_path、old_string、new_string、replace_all。默认要求唯一匹配。 |
| run_code | 官方使用 code、description 与可选 timeout_ms，现有手机端使用 script、inputs 等执行受限 JavaScript。保留该接口，不允许从其子调用进入本执行器。新增 python 接受 code、description、timeout_ms。 |

另有 pip_install 和 ubuntu_unzip。字段和输出以 tools.mjs 为准。模型可见的工具均限顶层任务，不能给子代理、定时任务、只读复核或 JS 嵌套调用继承。文件工具的路径检查方便操作，不能限制客体 Bash 或 Python 读取同一客体内的其他文件。交给任务的所有数据应视为该任务代码可读。

## 运行边界与开销

- 主应用持有 Key、模型网络、资料空间、权限和 Phone Use。只有主应用能绑定本包的 WorkerService。服务核对系统隔离标志、调用 UID 和一次性 Binder 所有者。Android 仅在隔离进程加载 JNI 和虚拟机引擎，禁止回退到主 UID 执行。Linux 用的 ProcessBuilder 位于 test/，不要把测试目录编进 APK。
- 跨进程只传内核、含任务授权快照的启动盘及两条串口管道。启动盘和内核是只读普通文件，原生桥检查类型、大小、读写方向，再复制到封闭的匿名内存文件。命令仅发往 Ubuntu。禁用网卡、监控台和宿主共享目录。不传主应用目录、数据库、模型凭据、手机操控句柄或通用网络接口。
- 每个任务独占一个临时客体。首次真正执行才启动，同时只开放一台。文件保留到任务关闭。/work/input 最多装入 64 个已获准文件，合计最多 192 MiB，逐个核对长度和摘要。文件名使用短 ASCII 单段别名，中文原名在主线维护。客体内运行的脚本可以读取该任务已授权的全部数据。
- 1 vCPU，客体内存 1024 MiB，内存文件系统上限 800 MiB，二者不能简单相加。内存中的镜像副本、临时文件和输出均有开销。ZIP 分块解压，最多 10000 项、展开量 256 MiB，拒绝父路径、绝对路径、链接和特殊条目。低内存时可能提前失败。
- 客体 UID 1000，限制文件、进程、CPU、描述符，调用完成后清理子进程。文本输出上限 64 KiB，请求上限 256 KiB，脚本上限 120000 字节。仅导出 /work 顶层单文件，最多 32 MiB，串口吞吐有限。
- 超时含冷启动。取消、超时、会话结束或空闲 120 秒时停止并解绑，进程只使用一次。Binder 所有者死亡时退出。保留本地镜像缓存，任务数据不进入镜像。需验收系统强杀期间的回收和临时文件清理。
- 在构建机把 wheels.json 锁定的 6 个包直接装入镜像。Python 工作任务无需调用 pip_install。客体内的安装只支持本地文件，pip_install 可识别已预装版本，没有通用的网络包源，也不会自动从市场拉取依赖。

## 单 APK 装配

这些命令只在构建机运行。使用 Linux、Python 3.11+、pip、dpkg-deb、readelf。源码不包含第三方二进制。

```bash
WORK=$(mktemp -d)
python3 -B fetch_inputs.py "$WORK"
python3 -B build_image.py --ubuntu "$WORK/arm.tar.gz" --python "$WORK/arm-py.tar.gz" --kernel "$WORK/arm-kernel" --out "$WORK/boot"
python3 -B stage_engine.py --cache "$WORK/debs" --out "$WORK/engine" --fetch
python3 -B verify_bundle.py "$WORK/boot" "$WORK/engine"
```

缓存已备好时，给 fetch_inputs.py 加 --offline，stage_engine.py 省略 --fetch 并使用全新输出目录。上游可能移动或下架旧版本，只使用已核准的同摘要输入。发布前需另审第三方来源、版权通知及相关源码分发。脚本不生成再分发许可包。

1. 主线在现有 Bunny ARM64 源集纳入 java/、client/、android/ 下的 Java 类，按 android/AndroidManifest.example.xml 合入单个 service。不要替换 application，不增加权限，不变更应用身份。仅合入示例中的服务。保留 android/consumer-rules.pro。检查 Application 在隔离进程不初始化模型、数据库、Phone Use 或 Flutter 引擎。
2. ARM64 CMake 通过 add_subdirectory 引入 native/ 并构建 bunny_vm_bridge。保留现有不提取原生库的设置。应用原生库目录纳入生成的 engine/jniLibs。打包时保留库字节，避免二次 strip。引擎和 69 个依赖均采用独立库名，避免替换已有 libc++_shared.so 等。构建机验证 16 KiB 加载段和依赖闭合。保留真实设备对动态链接、TCG、匿名文件和入口 main 的检查。
3. 资源源集仅加入生成的 boot/assets 目录。最终 APK 中应有 assets/ubuntu/boot.json、kernel.dat 和 root.dat。不要把 boot 顶层中间镜像、wheel、deb 或第二个 APK 放入包。主线本地出包后可给 verify_bundle.py 追加 --apk 路径和 --bridge 构建机同版本最终打包的桥库路径（需要 readelf），检查条目、字节一致性和未压缩原生库的 ZIP 对齐。该检查不代替签名、清单和启动验收。
4. 首次执行时从包内资源解压内核、校验两个镜像并原子写入 noBackupFilesDir 下的私有缓存。命中时校验摘要，损坏则从本机 APK 恢复。无需网络、外部安装或登录。引擎及资源合计约 152 MiB，另有首次本地解包缓存约 110 MiB 和按任务产生的临时启动盘。近似数未计最终 APK 中其他模块和对齐。旧镜像缓存回收待主线制定升级策略。

## 主线接线

1. 只在满足设备条件、功能已启用且具有顶层工作任务授权时注册 tools.mjs 中的 ubuntuTools。不要向 run_code 子调用、只读复核、定时任务或子代理暴露。主应用创建 WorkerClient(context)，所有准备、读写和 Binder 操作在后台线程完成。
2. 每个任务创建一次 createUbuntuAdapter，传入可信 taskId、role 为 task、depth 为 0 以及 approve、invoke、cancel。用 adapter.call({name,params,callId,signal}) 调用。approve 向主线申请用户一次性授权，绑定完整命令、request.text 的 UTF-8 字节、超时、输入清单和版本。由可信原生端检查并消费，不信任模型自报的 ID 或授权。
3. 仅在首次调用通过审批后执行一次 WorkerClient.begin(inputs,stop)，按任务持有 Guest。首次启动前固定全部只读输入及版本，后续审批必须匹配该快照。新增或变更输入须另开任务，不允许静默重建客体或丢弃 /work。每个 Guest.Input 包含别名、准确字节数、SHA-256 和只读快照输入流工厂。stop 是取消标记。每个任务复用同一 Guest。把 request.text 的 UTF-8 字节、request.timeoutMs 传给 guest.call，返回字节解码为 UTF-8 JSON 字符串交回适配器。忙碌时退出或排队，不得复用其他任务的 VM。
4. 取消从独立线程调用 guest.close()。导出先由用户明确授权，再调用 guest.export(name,staging,timeoutMs)。主应用只在成功后核验输出并发布，处理重名、类型和大小。严禁把结果解释成授权或自动执行的指令。在 finally 关闭适配器和 Guest。真实设备验证以前保持关闭，禁止降级到主进程执行。

本轮只改独立模块。主线接线、商店、APK 出包及真机验收均未执行。

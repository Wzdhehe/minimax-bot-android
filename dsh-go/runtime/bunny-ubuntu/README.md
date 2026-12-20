<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Bunny Android 本地 Ubuntu 执行模块

T-Ubuntu-Runtime · Wzdhehe/minimax-bot-android · feat/t-plugins 基线
`5eb521aee421c6f96d9a3244015ae7f3cfefe30d`。开发分支 `dev/t-ubuntu-runtime`。

本次接入 Bunny ARM64 Debug Preview。构建机显式指定已校验的资源目录后，单个 APK 内置运行环境，手机无需补下载。未指定资源、普通 Bot、x64 或设备不满足条件时不注册执行工具。已验证 Linux 上的真实 ARM64 客体和 JVM 联调。尚未在 Android 上构建或启动。见 [构建与资源](BUILD.md)、[测试](TESTS.md) 和 [设备验收与风险](DEVICE.md)。

## 接线和使用

1. 进入设置里的 Ubuntu 页面，刷新查看装配状态、版本、运行状态、缓存与传输文件占用以及最近错误。可主动释放，空闲时可清缓存。可用仅表示本机满足初步条件，首次启动才验证实际运行能力。
2. 在任务会话直接附加本地 CSV 或 ZIP，让工作模型使用 Python。首次计划只读取本任务附件仓库或 SAF 授权的一个已知长度文件。走 48 KiB 分块，Node 与 Main 都计算 SHA-256，UI 展示原名、别名、大小、摘要、超时和完整命令。复制暂存不启动虚拟机。模型只得到别名和有限工具结果。旧的内联文本、图片和主聊到任务的隐式转交不增加新授权。
3. 每次 Ubuntu 调用均走高风险请求卡，包括自动模式。用户在 Flutter 前台查阅 Main 保存的原文并批准一次。NativeModelBroker 先分流本地请求，再由 TaskBroker 检查任务、租约、计划、有效期、请求正文和超时。Node 不能从这条通道调用 review 或 approve。首次真正执行经 WorkerClient 和 Binder 启动独立 UID 的 WorkerService，JNI 启动整机模拟。
4. 同一个任务在等待审批、失败修复、后续命令之间复用 Guest。只有文件持久到本次任务结束。首次输入固定，替换附件须开新任务。过期或被杀后原工作区不可恢复，旧批准不能重放。资源忙返回 busy，用户可以在设置手动释放。没有自动重跑副作用命令。
5. 在任务工具事件中查看命令、结果摘要、错误、耗时和交付物，长字段受现有事件长度限制。通过 ubuntu_export 单独批准发布，普通文本进入资料库，二进制与同 ID 的资料行分表保存，按版本分块打开或分享。回收、恢复和清空沿用资料库流程。不会自动外发文件。

## 选择与审计

旧 DSH 的 `runtime/build-runtime.sh` 使用 Ubuntu Base、python-build-standalone 和 Termux PRoot。原 `runtime/lib/rtbuild.py` 会把 Python 放在 /opt/python，补 python 与 pip 的命令链接。旧 Android `RuntimeController.kt` 准备手机存储及多个桥接文件，`DshProcess.kt` 从应用数据目录启动。直接复用该启动链会把应用权限和工具执行混在一起。这里复用两份 ARM64 输入摘要与 ELF 检查代码，不恢复旧 DSH 服务，不把 PRoot 当作隔离边界。

本实现用 QEMU 全系统 TCG 运行 Linux 内核和 Ubuntu 24.04.5 ARM64 用户态。内核取自 Alpine 的 virt 发行件，解释器为 CPython 3.12.15。无需 KVM。代价是安装体积、冷启动和内存占用，首版只开放一个工具任务，普通 Node 聊天和任务调度无需启动它。Android 方案在同一 APK 内声明未导出的 isolatedProcess 服务。已有 Node 继续在自己的进程中执行。Ubuntu 的宿主权限与 Node 和 UI 均分开。当前实现要求此功能运行在 ARM64 Android API 29 及以上，其他设备保留已有功能但不注册 Ubuntu 工具。

官方契约按该分支锁定的 MiniMax-AI/minimax-code `787f87af8420e55fb7f3c51e254db696e6eb3ab2` 核对。参考 `packages/agent-tools/src/core-tools/defs.ts`、`packages/agent-tools/src/desktop/local-bash-input.ts`、`packages/harness/src/agent-host/runner/ptc/run-code-tool.ts`。移动端现有契约见 `tooling/android-node-probe/bunny-actions.mjs` 与 `bunny-file-tools.mjs`。

| 官方工具 | 本模块提供的范围 |
|---|---|
| bash | command、description、timeout_ms，默认 120 秒，上限 300 秒。前台、无交互，每次从 /work 启动，拒绝异步后台，分别返回 stdout 和 stderr，附 exit_code、truncated、duration_ms、cancelled。 |
| read | ubuntu_read 只读 UTF-8 文本，offset 从 1 开始，最多 2000 行、48 KiB，返回 next_offset。现有附件及多媒体读取保持原样。 |
| write | ubuntu_write 使用 path 与 content，创建父目录并原子替换，返回字节数和覆盖标记。 |
| edit | ubuntu_edit 使用 file_path、old_string、new_string、replace_all。默认要求唯一匹配。 |
| grep / glob | ubuntu_grep、ubuntu_glob 使用 pattern、path、offset、limit。支持内容、文件名或计数，单页最多 200 条和 24 KiB。grep 使用 Python 正则，跳过大于 2 MiB 的文件。 |
| run_code | 官方使用 code、description 与可选 timeout_ms，现有手机端使用 script、inputs 等执行受限 JavaScript。保留该接口，不允许从其子调用进入本执行器。新增 python 接受 code、description、timeout_ms。 |

另有 pip_install、ubuntu_unzip 和 ubuntu_export。字段和输出以 tools.mjs 为准。模型可见的工具均限顶层任务，不能给子代理、定时任务、只读复核或 JS 嵌套调用继承。文件工具的路径检查方便操作，不能限制客体 Bash 或 Python 读取同一客体内的其他文件。交给任务的所有数据应视为该任务代码可读。

## 运行边界与开销

- 主应用持有 Key、模型网络、资料空间、权限和 Phone Use。只有主应用能绑定本包的 WorkerService。服务核对系统隔离标志、调用 UID 和一次性 Binder 所有者。Android 仅在隔离进程加载 JNI 和虚拟机引擎，禁止回退到主 UID 执行。Linux 用的 ProcessBuilder 位于 test/，不要把测试目录编进 APK。
- 跨进程只传内核、含任务授权快照的启动盘及两条串口管道。启动盘和内核是只读普通文件，原生桥检查类型、大小、读写方向，再复制到封闭的匿名内存文件。命令仅发往 Ubuntu。禁用网卡、监控台和宿主共享目录。不传主应用目录、数据库、模型凭据、手机操控句柄或通用网络接口。
- 每个任务独占一个临时客体。首次真正执行才启动，同时只开放一台。文件保留到本次任务关闭。产品每任务最多一个输入，底层 /work/input 最多装入 64 个已获准文件，合计最多 192 MiB，逐个核对长度和摘要。文件名使用短 ASCII 单段别名，中文原名在主线维护。客体内运行的脚本可以读取该任务已授权的全部数据。
- 1 vCPU，客体内存 1024 MiB，内存文件系统上限 800 MiB，二者不能简单相加。内存中的镜像副本、临时文件和输出均有开销。ZIP 分块解压，最多 10000 项、展开量 256 MiB，拒绝父路径、绝对路径、链接和特殊条目。低内存时可能提前失败。
- 客体 UID 1000，限制文件、进程、CPU、描述符，调用完成后清理子进程。文本输出上限 64 KiB，请求上限 256 KiB，脚本上限 120000 字节。仅导出 /work 顶层单文件，最多 32 MiB，串口吞吐有限。
- 超时含冷启动。取消、超时、会话结束或空闲 120 秒时停止并解绑，进程只使用一次。Binder 所有者死亡时退出。保留本地镜像缓存，任务数据不进入镜像。需验收系统强杀期间的回收和临时文件清理。
- 在构建机把 wheels.json 锁定的 6 个包直接装入镜像。Python 工作任务无需调用 pip_install。客体内的安装只支持本地文件，pip_install 可识别已预装版本，没有通用的网络包源，也不会自动从市场拉取依赖。

## 接口约束

- 工具实现位于 tools.mjs，注册和会话由 tooling/android-node-probe/bunny-ubuntu-runtime.mjs 管理。现有 run_code、资料库工具、子代理、复核和 Phone Use 不获得新执行权。工具的输出始终作为不可信数据处理。用户允许命令意味着它可以读取本任务全部输入，并将有限的输出返回可能运行在云端的模型。
- 本地 RPC 沿用受控模型 FD 的 web 信封，ubuntu 操作仅有 status、open、append、plan、run、take、release。UI 独占独立频道 bunny/ubuntu。计划有效期 60 秒，空闲租约 120 秒。输入分块总预算 300 秒，结果传输 120 秒，在块之间检查，单次请求还受底层传输超时约束。执行超时另计。资料库只新增顶层 ASCII 名称的新文件，不覆盖。UTF-8 文本最多 256 KiB，PDF、PNG、JPEG、XLSX、ZIP 最大 32 MiB，文件头检查不能证明文件内容安全。
- 构建机预装六个包，另带一个固定版本的 xlrd wheel。pip_install 只支持已有版本检查及单独安装 xlrd==2.0.2。网络依赖当前禁用。若未来接市场，由 Main 代理只接收目录条目 ID、版本、平台、摘要和字节上限，经签名目录核对和单次用户同意后，从固定 HTTPS 来源无重定向下载并复验。不得接收模型指定 URL、Header、凭据或开放代理，只有下个任务可使用已核准的只读快照。此下载接口未开放。
- 旧 PRoot 仅为审计参考。Gradle 不会自动安装依赖或取得镜像。共享接线和模块必须配套合并，原 ARM64 来源准入、插件账号、浏览器与手机操控实现保持不变。

<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Bunny Android 本地 Ubuntu 执行模块

T-Ubuntu-Runtime 第二轮，基线 Wzdhehe/minimax-bot-android 的 feat/t-plugins
`b1267faadca83d45a32f2c5ee4b007f4ee5964a1`。开发分支 `dev/ubuntu-phase2`。

ARM64 Bunny Debug Preview 从标准目录自动装配已校验的 Ubuntu 资源，本地出包使用 required 模式防漏装。手机端一次安装即可离线使用已内置的环境。未准备资源时仍可构建普通 Preview。仅 Linux 上实际启动了 ARM64 Guest。Android 尚未出包或验证。参见 [构建与资源](BUILD.md)、[测试](TESTS.md) 和 [设备验收](DEVICE.md)。

## 任务中的使用方式

1. 在设置的 Ubuntu 页面查看可用性、版本、运行状态、缓存和最近错误，可手动释放或清缓存。可用只代表通过初步条件检查。
2. 进入任务页，点文件夹图标打开“Ubuntu 任务文件”。先选择手机文件或资料空间文件并保存，再发指令。首次计划合并本轮已有附件，最多 16 份，共 192 MiB。手机多选暂存池最多 32 项，共用 64 MiB，10 分钟未活动即过期。资料空间只登记文件 ID 和版本，传输前后复验。工作区创建后不再追加。过期或源文件有变化时需清空重选。
3. Node 按 48 KiB 传到 Main。原生审批页面显示每份原名、客体别名、长度、摘要和完整请求。模型初始只收到客体路径。代码可以读取该工作区全部输入，工具有限输出可能返回云端模型。用户通过普通聊天发送的内联内容仍遵循原流程。
4. 首次获批后按需启动，任务内复用 /work。文件保留到任务结束或环境释放。执行记录沿用任务工具事件，长字段有显示上限。用 ubuntu_export 逐件批准发布到资料空间，可打开、分享、回收和恢复。用户未导出的数据在工作区释放后丢失。不会自动重跑命令。
5. 工作模型先用 skill 读取已启用插件技能，查看 ubuntu_scripts，再向 ubuntu_skill 传入精确技能名、脚本文件名和可选 arguments。只支持技能目录 scripts 下单个 UTF-8 .py 或 .sh 脚本，最多 64 KiB、32 个字面参数。执行前重新解析并匹配获批正文和摘要。插件提供文本，Guest 解释执行。暂不携带同目录资源。单独导入 SKILL.md 不产生脚本权限。
6. 用 `from bunny_office import chinese_pdf, csv_to_xlsx`。例如 `chinese_pdf('report.pdf', '价格汇总', ['合计 42 元'])` 使用内置 Noto Sans SC 并自动换行分页。`csv_to_xlsx('input/price.csv', 'price.xlsx')` 以文本写入单元格，保留前导零与以等号开头的原文。

## 三档权限

| 设置 | 前台审批 |
|---|---|
| 询问 | 每条命令都要用户确认 |
| 自动 | 用户明确选择“本任务允许”后，同一工作区可续批 Python、读取、搜索和通配查找 |
| 完全允许 | 同样需要首次明确授权，续批范围增加 Bash、写入、精确编辑、解压与离线安装 |

“允许一次”不会开启任务授权。技能脚本工具和文件发布工具总是逐次确认。Python 本身能改写工作区并运行其他客体程序。分档针对工具入口，不能限制已获准的任意代码在客体内的行为。续批要求当前可见任务卡、应用在前台、模式一致且原生计划仍有效。原生端发现模式不一致会清掉续批。Node 不能调用审批通道。需立即终止授权时在设置里释放工作区。

## 选择与审计

旧 DSH 的 `runtime/build-runtime.sh` 使用 Ubuntu Base、python-build-standalone 和 Termux PRoot。原 `runtime/lib/rtbuild.py` 会把 Python 放在 /opt/python，补 python 与 pip 的命令链接。旧 Android `RuntimeController.kt` 准备手机存储及多个桥接文件，`DshProcess.kt` 从应用数据目录启动。直接复用该启动链会把应用权限和工具执行混在一起。这里复用两份 ARM64 输入摘要与 ELF 检查代码，不恢复旧 DSH 服务，不把 PRoot 当作隔离边界。

本实现用 QEMU 全系统 TCG 运行 Linux 内核和 Ubuntu 24.04.5 ARM64 用户态。内核取自 Alpine 的 virt 发行件，解释器为 CPython 3.12.15。无需 KVM。代价是安装体积、冷启动和内存占用，同时只运行一个 Guest，普通 Node 聊天和任务调度无需启动它。Android 方案在同一 APK 内声明未导出的 isolatedProcess 服务。已有 Node 继续在自己的进程中执行。Ubuntu 的宿主权限与 Node 和 UI 均分开。当前实现要求此功能运行在 ARM64 Android API 29 及以上，其他设备保留已有功能但不注册 Ubuntu 工具。

官方契约按该分支锁定的 MiniMax-AI/minimax-code `787f87af8420e55fb7f3c51e254db696e6eb3ab2` 核对。参考 `packages/agent-tools/src/core-tools/defs.ts`、`packages/agent-tools/src/desktop/local-bash-input.ts`、`packages/harness/src/agent-host/runner/ptc/run-code-tool.ts`。移动端现有契约见 `tooling/android-node-probe/bunny-actions.mjs` 与 `bunny-file-tools.mjs`。

| 官方工具 | 本模块提供的范围 |
|---|---|
| bash | command、description、timeout_ms，默认 120 秒，上限 300 秒。前台、无交互，每次从 /work 启动，拒绝异步后台，分别返回 stdout 和 stderr，附 exit_code、truncated、duration_ms、cancelled。 |
| read | ubuntu_read 只读 UTF-8 文本，offset 从 1 开始，最多 2000 行、48 KiB，返回 next_offset。现有附件及多媒体读取保持原样。 |
| write | ubuntu_write 使用 path 与 content，创建父目录并原子替换，返回字节数和覆盖标记。 |
| edit | ubuntu_edit 使用 file_path、old_string、new_string、replace_all。默认要求唯一匹配。 |
| grep / glob | ubuntu_grep、ubuntu_glob 使用 pattern、path、offset、limit。支持内容、文件名或计数，单页最多 200 条和 24 KiB。grep 使用 Python 正则，跳过大于 2 MiB 的文件。 |
| run_code | 官方使用 code、description 与可选 timeout_ms，现有手机端使用 script、inputs 等执行受限 JavaScript。保留该接口，不允许从其子调用进入本执行器。新增 python 接受 code、description、timeout_ms。 |

另有 pip_install、ubuntu_skill、ubuntu_unzip 和 ubuntu_export。字段和输出以 tools.mjs 为准。模型可见的工具均限顶层任务，不能给子代理、定时任务、只读复核或 JS 嵌套调用继承。文件工具的路径检查方便操作，不能限制客体 Bash 或 Python 读取同一客体内的其他文件。交给任务的所有数据应视为该任务代码可读。

## 运行边界与开销

- 主应用持有 Key、模型网络、资料空间、权限和 Phone Use。只有主应用能绑定本包的 WorkerService。服务核对系统隔离标志、调用 UID 和一次性 Binder 所有者。Android 仅在隔离进程加载 JNI 和虚拟机引擎，禁止回退到主 UID 执行。Linux 用的 ProcessBuilder 位于 test/，不要把测试目录编进 APK。
- 跨进程只传内核、含任务授权快照的启动盘及两条串口管道。启动盘和内核是只读普通文件，原生桥检查类型、大小、读写方向，再复制到封闭的匿名内存文件。命令仅发往 Ubuntu。禁用网卡、监控台和宿主共享目录。不传主应用目录、数据库、模型凭据、手机操控句柄或通用网络接口。
- 每个任务独占一个临时客体。首次真正执行才启动，同时只开放一台。文件保留到本次任务关闭。产品每任务最多 16 个输入，放在 /work/input 下，合计最多 192 MiB，逐个核对长度和摘要。文件名使用短 ASCII 单段别名，中文原名在主线维护。客体内运行的脚本可以读取该任务已授权的全部数据。
- 1 vCPU，TCG 翻译缓存设为 32 MiB，复制启动盘时同步检验摘要以减少重复读取。客体内存 1024 MiB，内存文件系统上限 800 MiB，二者不能简单相加。内存中的镜像副本、临时文件和输出均有开销。ZIP 分块解压，最多 10000 项、展开量 256 MiB，拒绝父路径、绝对路径、链接和特殊条目。低内存时可能提前失败。
- 客体 UID 1000，限制文件、进程、CPU、描述符，调用完成后清理子进程。文本输出上限 64 KiB，请求上限 256 KiB，脚本上限 120000 字节。仅导出 /work 顶层单文件，最多 32 MiB，串口吞吐有限。
- 超时含冷启动。取消、超时、会话结束或空闲 120 秒时停止并解绑，进程只使用一次。Binder 所有者死亡时退出。保留本地镜像缓存，任务数据不进入镜像。需验收系统强杀期间的回收和临时文件清理。
- 在构建机把 wheels.json 锁定的 6 个包直接装入镜像。Python 工作任务无需调用 pip_install。客体内的安装只支持本地文件，pip_install 可识别已预装版本，没有通用的网络包源，也不会自动从市场拉取依赖。

## 接口约束

- 工具实现位于 tools.mjs，注册和会话由 tooling/android-node-probe/bunny-ubuntu-runtime.mjs 管理。现有 run_code、资料库工具、子代理、复核和 Phone Use 不获得新执行权。工具的输出始终作为不可信数据处理。用户允许命令意味着它可以读取本任务全部输入，并将有限的输出返回可能运行在云端的模型。
- 本地 RPC 沿用受控模型 FD 的 web 信封，ubuntu 操作仅有 status、open、append、plan、run、take、release。UI 独占独立频道 bunny/ubuntu。计划有效期 60 秒，空闲租约 120 秒。输入分块总预算 300 秒，结果传输 120 秒，在块之间检查，单次请求还受底层传输超时约束。执行超时另计。资料库只新增顶层 ASCII 名称的新文件，不覆盖。UTF-8 文本最多 256 KiB，PDF、PNG、JPEG、XLSX、ZIP 最大 32 MiB，文件头检查不能证明文件内容安全。
- 多任务在 Node 端按到达顺序申请单个 Guest，最多 8 个排队申请，每 500 ms 检查取消与空位，等待上限 60 秒，超限返回 busy。普通对话不占用此队列。任务间不复用可写空间。没有多台虚拟机并跑或快照恢复。
- 构建机预装六个包，另带 xlrd==2.0.2、pypdf==6.4.2、xlsxwriter==3.2.9 三个可离线安装的 wheel。新增 catalog.py 仅供构建机按固定目录名获取字体和离线包，限定 HTTPS 域名、大小、哈希并禁止跳转。原有系统资源和预装 wheel 仍走原锁定流程。未启用手机端联网代理。未来市场若需下载，建议由 Main 只接收签名目录 ID、版本、平台、摘要和上限，用户逐次同意，下一任务只读装载。拒绝模型提供 URL、请求头和凭据。
- 模块与 wiring 必须配套合入。共享改动包括插件的只读脚本接口、Preview 调用、任务 UI、生成文案和 Gradle 装配。没有修改账号、浏览器、Phone Use、ARM64 来源准入或 HANDOFF。

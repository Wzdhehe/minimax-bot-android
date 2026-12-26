<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Bunny Android 本地 Ubuntu 执行模块

Codex A · Ubuntu Runtime，基于 `feat/t-plugins` 的 `4cb31e2`。镜像与执行端须一起更新。

ARM64 Bunny Debug Preview 从标准目录自动装配已校验的 Ubuntu 资源，本地出包使用 required 模式防漏装。手机端一次安装即可离线使用已内置的环境。未准备资源时仍可构建普通 Preview。仅 Linux 上实际启动了 ARM64 Guest。Android 尚未出包或验证。参见 [构建与资源](BUILD.md)、[测试](TESTS.md) 和 [设备验收](DEVICE.md)。

## 任务中的使用方式

1. 直接发送任务和附件，例如“从价格表里找出三个最低价，给我一份中文汇总和 Excel”。工作模型可直接选用本机工具，获批后按需启动。普通聊天不会启动 Guest。用户无需进入设置启动、安装 Python 包或停止服务。
2. 需要添加文件时在任务页打开“任务文件”。选择资料空间文件或手机文件后保存，再发指令。首次计划合并已有任务附件，最多 16 份共 192 MiB。手机多选暂存池限 32 项，共用 64 MiB，10 分钟未活动过期。资料文件按版本核验。已有工作区在命令完成后可再选文件。旧输入保持只读，追加通过下一条命令重新审批，旧的任务授权不沿用。审批或传输期间清单锁定。请用新版 BUNNY3 镜像，旧版仅能处理初始输入。未装配环境时隐藏入口。设置仍保留诊断、释放和清理。
3. 模型得到客体路径，Node 按 48 KiB 传到 Main。完整命令、每个文件的原名、别名、长度和摘要可在审批页核对。程序能读取本任务全部输入，有限输出会返回工作模型。通过普通聊天发送的内联内容仍遵循原流程。
4. 文件保留到任务结束或工作区释放。ubuntu_export 逐件批准发布到资料空间，不覆盖同名文件。未导出的数据随工作区清除。恢复仅限无副作用的结果读取和可识别的输入编码等。命令报错时提供结构化错误与修复提示，由模型生成修正操作，仍走原授权流程。

## 命令环境

- Bash 保留官方前台 command、description 和 timeout_ms。通过 Bash 调用 node、python 和 pip。模型、插件和任务本身不需要启动第二个服务。
- Guest 带 Node.js 24.24.0 ARM64 和上游许可证。首次调用 node 时，普通任务用户在 Guest 内展开压缩二进制并核验摘要，后续命中缓存仍核对摘要。不会访问宿主 Node、npm 或网络。首次使用需要额外约 118 MiB 的临时空间。
- 无初始附件时直接使用校验后的镜像。有初始文件时把它们放入只读启动快照。中途追加文件走独立串口帧，按声明长度和 SHA-256 验收，只允许新增。大文件建议首次提交，串口传输也计入执行超时。
- 同一任务复用一个 Guest，工作文件和离线安装可跨命令使用。每次命令仍启动新进程，变量与工作目录变更不跨命令保留。空闲、取消、超时或崩溃释放后不能恢复未导出的文件。

## 技能和文件处理

- 使用 skill 查看启用插件的 ubuntu_scripts。ubuntu_skill 只接收具体技能、文件名和最多 32 个字面参数。入口是 scripts 下单个 UTF-8 .py 或 .sh，单文件上限 64 KiB，最多列出 16 个入口。单独导入 SKILL.md 没有脚本执行权。
- 支持技能内 scripts 下的 Python、Shell、常用文本配置和辅助模块，以及 assets、templates、resources、references 和 requirements.txt。仅限受控 ASCII 路径，最多 8 层，最多 48 份配套文件，含入口原始总量最多 120 KiB，序列化请求最多 256 KiB。超出预算或路径不受支持时可能只保留技能说明。文件使用插件读取器的临时文件系统，模型只看到说明和入口列表。命令与配套文件绑定同一次审批，逐份核对摘要。Android 不执行插件代码。
- 客体中脚本位于临时目录 scripts/，可使用相对 __file__ 的路径或环境变量 BUNNY_SKILL_DIR。工作目录为 /work。退出删除技能临时目录。requirements.txt 及 scripts/requirements.txt 只接受已有包名或精确版本，拒绝外部链接、安装选项及不满足的要求。不执行 setup.py。单任务中已经获准的代码有能力改写该客体的 /work，技能间没有独立安全边界。
- Python 可直接导入 docx、pptx、openpyxl、numpy、PIL、reportlab、xlrd、pypdf、xlsxwriter。使用 `from bunny_office import chinese_pdf, csv_to_xlsx`。例子为 `chinese_pdf('report.pdf', '价格汇总', ['合计 42 元'])` 和 `csv_to_xlsx('input/price.csv','price.xlsx')`。按 BOM 识别 UTF-8/16/32，未带 BOM 时分块检查 UTF-8，解码失败再尝试 GB18030。可以显式指定编码。Excel 按文本保留前导零及等号原文。
- 对大 ZIP 可先用 Python zipfile 查看少量文件名，再用 ubuntu_unzip 的 members 指定最多 64 个精确成员名。未指定则沿用整包解压。对选中项保持越界、链接、重复和展开量校验。选择成员只减少展开量，授权时仍须传入该 ZIP 的完整快照。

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
- 跨进程只传内核、含任务授权快照的启动盘及两条串口管道。启动盘和内核是只读普通文件，原生桥检查类型、大小、读写方向，再复制到封闭的匿名内存文件。主应用收到 Guest 就绪标记后通知隔离服务释放两份快照和输入描述符。命令仅发往 Ubuntu。禁用网卡、监控台和宿主共享目录。不传主应用目录、数据库、模型凭据、手机操控句柄或通用网络接口。
- 每个任务独占一个临时客体。首次真正执行才启动，同时只开放一台。文件保留到本次任务关闭。产品每任务最多 16 个输入，放在 /work/input 下，合计最多 192 MiB，逐个核对长度和摘要。文件名使用短 ASCII 单段别名，中文原名在主线维护。客体内运行的脚本可以读取该任务已授权的全部数据。
- 1 vCPU，TCG 翻译缓存设为 32 MiB，复制启动盘时同步检验摘要以减少重复读取。客体默认 1024 MiB。启动盘超过 144、192、224、256 MiB 时依次使用 1152、1280、1408、1536 MiB 的客体内存上限，避免早期内核解包空间不足。内存文件系统上限 800 MiB，二者不能简单相加。内存中的镜像副本、临时文件和输出均有开销。ZIP 分块解压，最多 10000 项、展开量 256 MiB，拒绝父路径、绝对路径、链接和特殊条目。低内存时可能提前失败。
- 客体 UID 1000，限制文件、进程、CPU、描述符，调用完成后清理子进程。文本输出上限 64 KiB，请求上限 256 KiB，脚本上限 120000 字节。仅导出 /work 顶层单文件，最多 32 MiB，串口吞吐有限。
- 超时含冷启动。取消、超时、会话结束或空闲 45 秒时停止并解绑，进程只使用一次。Binder 所有者死亡时退出。保留本地镜像缓存，任务数据不进入镜像。需验收系统强杀期间的回收和临时文件清理。
- 在构建机把 wheels.json 锁定的 10 个包直接装入镜像。Python 工作任务无需调用 pip_install。客体内的安装只支持本地文件，pip_install 可识别已预装版本，没有通用的网络包源，也不会自动从市场拉取依赖。

## 内存与失败恢复

- 无工作区的状态查询只检查系统支持和安装包资源，成功的安装包检查按进程缓存。查询不创建工作区或续期。申请时才准备传输目录，首次执行通过授权检查后才创建 WorkerClient、准备镜像并绑定独立服务。关闭时保留镜像缓存，未导出的临时文件会丢失。
- 任务结束时取消排队和释放租约。首次申请遭拒或计划失败时释放尚未启动的工作区。空闲时按末块重读窗口、内存检查和释放期限单次调度，执行期间仍保留取消保护。审批有效期和传输超时单独计算。

- 在 Android 主进程采样 ActivityManager.MemoryInfo.lowMemory，结果最多缓存 5 秒。新申请在内存压力下等待，最长 60 秒，逾期报告 memory_pressure。正常空闲释放为 45 秒。内存不足时可提前至 30 秒，仅限无命令、无有效审批且无待传输结果的空闲 Guest。保持单 Guest 以免同时占用多份客体内存。
- 当结果读取遇到连接重置、断管、传输超时或响应丢失时，Node 对同一块再读一次。Main 在最后一块取走后删除输出文件，只保留该块最多 15 秒，收到下一计划立即失效。校验任务、租约、批准 ID 和偏移，整份结果必须匹配大小和 SHA-256。run、导出发布和用户拒绝均不自动重放。

## 接口约束

- 工具实现位于 tools.mjs，注册和会话由 tooling/android-node-probe/bunny-ubuntu-runtime.mjs 管理。现有 run_code、资料库工具、子代理、复核和 Phone Use 不获得新执行权。工具的输出始终作为不可信数据处理。用户允许命令意味着它可以读取本任务全部输入，并将有限的输出返回可能运行在云端的模型。
- 本地 RPC 沿用受控模型 FD 的 web 信封，ubuntu 操作仅有 status、open、append、plan、run、take、release。UI 独占独立频道 bunny/ubuntu。计划有效期 60 秒，常规空闲租约 45 秒。输入分块总预算 300 秒，结果传输 120 秒，在块之间检查，单次请求还受底层传输超时约束。执行超时另计。资料库只新增顶层 ASCII 名称的新文件，不覆盖。UTF-8 文本最多 256 KiB，PDF、PNG、JPEG、XLSX、DOCX、PPTX、ZIP 最大 32 MiB，文件头检查不能证明文件内容安全。
- 多任务在 Node 端按到达顺序申请单个 Guest，最多 8 个排队申请，每 500 ms 检查取消与空位，等待上限 60 秒，超限返回 busy。普通对话不占用此队列。任务间不复用可写空间。没有多台虚拟机并跑或快照恢复。
- 构建机预装十个包，另带 xlrd==2.0.2、pypdf==6.4.2、xlsxwriter==3.2.9 三个可直接从只读路径导入、也可显式离线安装的纯 Python wheel。新增 catalog.py 仅供构建机按固定目录名获取字体和离线包，限定 HTTPS 域名、大小、哈希并禁止跳转。原有系统资源和预装 wheel 仍走原锁定流程。未启用手机端联网代理。未来市场若需下载，建议由 Main 只接收签名目录 ID、版本、平台、摘要和上限，用户逐次同意，下一任务只读装载。拒绝模型提供 URL、请求头和凭据。
- 模块与 wiring 必须配套合入。共享改动包括插件的只读脚本接口、Preview 调用、任务 UI和生成文案。没有修改账号、浏览器、Phone Use、ARM64 来源准入或 HANDOFF。

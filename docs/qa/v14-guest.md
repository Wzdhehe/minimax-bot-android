# V14 CodexA-guest · Ubuntu 按需执行

## 对接契约

B 只移动现有 UbuntuPage。Main 的 bunny/ubuntu 新增无参 enable、disable，沿用 status、release、clear。响应 enabled 是设备本地开关，available 是镜像和平台支持，occupied 包括预留、审批、传输、执行及温租约，running 指 Guest 存活，bytes 只统计解压缓存及传输文件。占用时关闭报 busy，先等待或确认释放。不触发自动重试。无轮询。

Node 仅能通过原有 web.ubuntu 通道探测与执行。关闭时 status 返回 available=false，其余命令返回 disabled。新轮不注册工具，已发出的模型请求不能撤回，原生逐次拦截。重新启用不恢复旧租约或审批。无需主控传开关，无需更改通用诊断或轮询。

## 入口与证据

固定起点 origin/fix/v13-combined 20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff，首次核对无同名远端分支，在独立工作树开发。以下行为按基线行号定位。

- BotRuntimeExecution.kt:132–139 仅为 Bunny Preview 包接入 Main，NativeModelBroker.kt:167–172 在模型请求前转交 web.ubuntu。旧 DSH / PRoot 不参与。bunny-preview.mjs:1235–1238 只在普通任务轮 connect，主聊、恢复轮和 peer 唤醒没有此入口。1435 在终态释放，2092–2099 的文件暂存与选择不执行代码、不提供授权。
- bunny-actions.mjs:2823–2826 依赖 run.ubuntu 注入工具，2161–2170 校验 skill_run，1367–1372 续轮无环境返回 workspace_lost。仅 Ubuntu 脚本桥随开关消失，普通 skill 目录、插件、其他工具和聊天路径未改。
- UbuntuHost.java:40–65 的 status 只检查设备和 APK 条目，成功按 APK 路径复用。反证为基线连续 6000 次 status 没有创建目录。但空进程传入过期 release 仍创建 ubuntu-v2，Gate 在目录不存在断言失败。现在只有 open 构建 broker。设置页沿用 status 汇总磁盘，文件按钮改用 capability，返回 available、enabled，不枚举缓存。
- TaskBroker.java:289–322 的 open 建立独占预留并检查空间，append 传输入，plan 固化摘要和前台审核，run 才消耗一次性授权。WorkerClient.java:24–66 读取目录并按需加载镜像，Guest.java 的启动握手与 IsolatedEngine.java:31–37 的隔离绑定均晚于批准。take 回读，release 回收。保留隔离 UID、离线资源、缓存校验和恢复。
- TaskBroker.java:190–213 为单次到期调度。执行期 453 行的 50 ms RunWatch 读取 NativeModelBroker 的本地 AtomicBoolean，非 Binder 轮询。没有替代取消通知，不调整频率。状态探测不续期。
- bunny-ubuntu-runtime.mjs:120–125 原先每轮都探测。无镜像夹具 100 次 connect 实测 100 次 status，预期 1 次。已关闭的模拟宿主仍收到旧 adapter 发起的 run，返回 invalid_result，预期本地 workspace_lost。现仅记住原生明确返回的不支持设备或 APK 缺包，生命周期限当前 sessions。关闭后保留文件失效标记，拦截旧回执并跳过无效 release。正常任务仍查实时开关，已取消的 connect 提前返回取消。

## 操作矩阵

| 场景 | 工具与设置 | 原生行为 |
|---|---|---|
| 首装、无标记升级 | 默认允许，支持设备显示 Ubuntu 及文件入口 | 查询不预留、不读镜像正文、不绑定 |
| 主聊或任务未选 Guest | 主聊无专属工具，任务仅呈现目录 | 不开机，无 Guest 保活 |
| 关闭后新任务、旧任务下一轮 | 无 Python、bash、pip、ubuntu_*、Ubuntu skill_run；文件按钮同步隐藏 | status.available=false，直调及旧执行均拒绝 |
| 预留、上传、审批、运行、未读结果或闲置租约 | 关闭按钮不可用，提示等待或确认释放；状态过时由宿主返回 busy | 禁止静默中断，释放与任务结束回收，执行中需等取消收尾 |
| 已释放、重启、再次开启 | 可重新发现，须重新预留与审批 | 旧 broker 在锁内关闭，旧租约、proof 不能复用 |
| 已关闭时清缓存 | 可手动清理，保留安装镜像和设置 | 仅删原规则允许的缓存文件，不新建 broker |
| 设备不支持或 APK 缺条目 | 不注册，设置显示原因 | 当前进程可记住明确静态缺失，通道失败或损坏不记忆 |
| 普通设置与授权 | 仅前台可发起切换，状态与磁盘操作在 IO 线程 | 无模型写开关接口，原生审批、后台约束和权限模式不变 |

开关按安装本地生效，不是账号凭据或跨账号授权。切换不会销毁已暂存但未发送到 Guest 的文件选择。文件准备接口仍为 Node 内部暂存，不是执行通道。用户确认释放会丢弃临时工作区，需先导出。设置页不持续刷新，租约自然结束后可手动刷新。此前已经发送的工具目录可能在当前轮保持至下一次 connect，原生仍拒绝关闭后的命令。

## 可复验测试

Linux x86_64，OpenJDK 21.0.13（source/target 17，未提供 ct.sym 的 --release 17 入口不可用），API 35 存根，Node 24.22.3，Flutter 3.47.9 / Dart 3.13.7，QEMU 10.0.13 TCG cortex-a72。仅使用合成会话及本地已有离线素材。未构建 APK。以下命令从 dsh-go/runtime/bunny-ubuntu 执行，JSON 为 org.json jar，W 为独占空目录，建议 tmpfs。所有时间均为宿主墙钟，无虚拟时钟推进。

```sh
node --test test/tools.test.mjs test/broker/*.test.mjs
node test/gate/probes.mjs ../../tooling/android-node-probe/bunny-ubuntu-runtime.mjs
bash test/gate/run.sh "$W" "$JSON"
# 以下四个时间边界可并行执行
java -cp "$W/classes:$JSON" bunny.ubuntu.Grants --idle
java -cp "$W/classes:$JSON" bunny.ubuntu.Grants --idle --pressure
java -cp "$W/classes:$JSON" bunny.ubuntu.Deadlines approval
java -cp "$W/classes:$JSON" bunny.ubuntu.Deadlines transfer
java -cp "$W/classes:$JSON" bunny.ubuntu.CacheTest
# 另选空目录，ASSETS 下有 ubuntu/{boot.json,kernel.dat,root.dat}
ASSETS="$ASSETS" QEMU="$QEMU" bash test/gate/run.sh "$W2" "$JSON"
(cd ../../app && flutter test --no-pub -r expanded test/bots/bunny_ubuntu_test.dart)
(cd ../../app && dart analyze lib/bunny/ubuntu test/bots/bunny_ubuntu_test.dart)
```

### 同机模拟调用对比

probes.mjs 分别指向基线和候选模块。同夹具每组预热一次后 5 次，每次 1000 个不同任务 connect。表内时间是 1000 次合计中位数 [最小,最大]，单位 ms。调用为 mock stream，非 Android IPC 实测。基线的关闭仅模拟宿主 available=false。

| 宿主结果 | 基线调用 → 候选调用（每次一致） | 基线时间 | 候选时间 |
|---|---|---|---|
| 可用 | 1000 → 1000 | 5.404 [3.152,7.890] | 2.917 [2.058,11.246] |
| 关闭 | 1000 → 1000 | 3.681 [1.265,6.894] | 1.308 [1.003,4.892] |
| 明确缺包 | 1000 → 1 | 5.763 [3.667,38.670] | 0.438 [0.290,2.644] |

不将短时波动视为耗电收益。正常 ARM64 Preview 的主要变化是用户可彻底关闭执行和减少文件入口目录读取，没有将缺包数据外推至正常设备。

### 宿主结果

原生与 Node 被测提交 8348a134ac6e49b939dcd29ca12d552eea90dc7e。以下使用同一产品源码，测试结果分层列出。

- Node 专项 27/27，0 跳过，2.365 s。新增两项基线红测如上。真实 coordinate 加模拟模型及模拟状态（node test/gate/catalog.mjs，含准备 3.462 s），主聊、任务开、关、再开目录分别 27、34、23、34 个工具。逐项断言关闭只移除 11 个 Guest 工具，skill 和 run_code 保留，恢复后目录完全一致。未使用市场账号。
- Linux Preview 使用本地依赖与已有生成模块，test-bunny-store.mjs --preview 后运行 BUNNY_V11_COMPOSER=1 python3 test-bunny-chat-preview.py，含准备 18.921 s 通过，覆盖普通聊天错误、进度、停止、派发和冷历史。
- Java API35 编译 java、client、android 下的 bunny/ubuntu/*.java，Kotlin 2.2.21 K2JVMCompiler -jvm-target 17 编译 UbuntuChannel.kt，合计 45.033 s 通过。javac 有未指定 JDK 17 模块路径警告。
- JVM 夹具真实 UbuntuHost / TaskBroker / WorkerClient，替身 Android Context 与引擎边界。损坏 APK、6000 次探测、迟到释放、32 次并发 open 与 disable、已取消预留、审批、忙时关闭、释放、旧凭据、直调及独立 JVM 重启均通过。无执行时 start 0、成功开机 0、读取镜像资产 0。CacheTest 80 项检查通过。
- Grants 与 Deadlines 并行，含编译和以上宿主测试墙钟 153.486 s，单项各一次。内存压力 30071 ms、普通闲置 45008 ms，待批 59699 ms、未传完 119989 ms。计时从命令返回后开始，审批与传输另以请求前时间夹住内部建租时刻，并确认截止前 1.5 s 仍有租约。无定时器快进，任务结束和迟到授权另有回归。
- Linux 真实 QEMU（非 Android）加载本地 boot/assets，模拟服务边界 start 1，收到 Guest 握手 1，读取资产 3 次。两个独立批准的 Python 计算均输出 42，第三次运行 15 s 睡眠，在 +500 ms 发出取消，+562 ms 收到 cancelled 且租约回收。含编译、并发与重启测试墙钟 125.664 s，单样本，不是取消时延保证。Android 真实 bindIsolatedService 次数、设备开机数、功耗和系统唤醒均 UNKNOWN。
- Flutter 测试初次 9 过 1 失败，新测试的 tester.pageBack 找不到返回控件。改用真实 Navigator.pop 退回，保留所有断言，复测 10/10，墙钟 286.418 s（测试体约 11 s）。设置页关闭与重开、已有任务按钮失效、忙时禁用、释放确认、审批与文件选择均通过。测试使用模拟 MethodChannel。初次与最终静态分析均无问题，最终 116.606 s。

### 完整链路与复核

最终产品和测试树 dc5d18d9cd72a51b227695b1f9e334e184c8822c（其后仅交接文档）。在此 SHA 再跑 Node 27/27，1.582 s；catalog.mjs 再验 27/34/23/34，含准备 0.564 s。原生与 Node 同 8348a134ac6e49b939dcd29ca12d552eea90dc7e，Flutter 使用 dc5d18d 的页面和测试。

真实 Linux TCG 集成首次并行负载下外层 240 s 到期，已完成丢帧恢复、文档交付与追加，未计通过。保持产品、断言及内部时限不变，外层 600 s 上限复跑，含准备 189.541 s 退出 0。真实 coordinate → TaskBroker → QEMU 两次启动，覆盖拒绝未授权、CSV、纠错、丢帧恢复、文本/PNG/Word/PPTX 回传、追加输入重新授权、杀进程和重启后隔离。使用 LinuxEngine 代替 Binder，未启用额外 TEST_SKILLS 安装套件；非 Ubuntu skill 保留由目录测试覆盖。复现需准备 Preview 依赖、已构建 boot 目录、离线 QEMU 及相邻宿主库。

```sh
# 在空目录 LIVE 下放置 boot/Image 及 boot/root.zst
mkdir "$LIVE/classes" "$LIVE/jobs"
java com.sun.tools.javac.Main -source 17 -target 17 -cp "$JSON" -d "$LIVE/classes" \
  java/bunny/ubuntu/*.java client/bunny/ubuntu/TaskBroker.java test/*.java test/broker/Host.java
timeout 600 node test/broker/live.mjs "$LIVE" "$QEMU" "$JSON"
```

主控只需整体接入独立分支，B 沿用 UbuntuPage，保持 Android 与 Flutter 通道同版。未改 bunny-preview.mjs、通用轮询、诊断、构建或依赖。建议后续在授权 ARM64 Preview 测试机核验前后台切换、系统杀进程、设置持久化、真实绑定及资源回收。Linux 结果不能代表手机电量、帧率或系统唤醒。

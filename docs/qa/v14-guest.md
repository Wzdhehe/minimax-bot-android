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

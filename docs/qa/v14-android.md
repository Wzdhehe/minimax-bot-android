# V14 · CodexC-android 空闲回调与生命周期

- 仓库 Wzdhehe/minimax-bot-android，独立 worktree 的 fix/v14-android。起点和复核时 origin/fix/v13-combined 均为 `20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`，建分支前本地和远端均无同名分支。被测产品及测试提交 `40ab704112856582b92c40e11871012b64155d4b`。后续交接提交仅改文档。
- 依据根及 dsh-go 的 AGENTS、HANDOFF、DEVELOPMENT、feature-parity、sandbox、V9 idle 和 V13 验收记录。以下行号指基线。Android 路径相对 dsh-go/app/android/app，Kotlin 省略 src/main/kotlin/io/github/ccch1mneyyy/dsh_app。
- 只用合成数据、进程内模拟和本地测试。入口由源码及清单核验，未启动 Android。计数指 JVM 夹具的回调或读取，不能换算系统唤醒、手机耗电或 FPS。

## 1. Preview 仍创建旧 PhoneControl

build.gradle.kts:21–29,70,94–96,110–112 选择 Bunny Preview、.bunny.preview、arm64-v8a 和 bunny 清单。src/main/AndroidManifest.xml:50,81 与 MainActivity.kt:41–77 指向缓存引擎，首次创建同时注册 RuntimePlugin、PhonePlugin 和 BotRuntimePlugin。PhonePlugin.kt:39–46 即调用 PhoneControl.get 并恢复既有通道。无需先打开设置或启动 DSH。PhoneControl.kt:644–653 为进程单例，旧开关默认关。

另一路 src/bunny/AndroidManifest.xml:30 的 bot.BunnyPhoneService 默认禁用、要求 BIND_ACCESSIBILITY_SERVICE。主清单第 14 行移除 WRITE_SECURE_SETTINGS，未声明旧 PhoneA11yService。BunnyPhoneHost.kt:63–83 断线 stop，每个命令复核目标和开关，PhoneGate 校验原生审批，成功 start 后单次延迟 60,100 ms 检查过期。没有证据表明这条路径有空闲 2 s 轮询。两套启用状态独立，未给 Preview 新增旧服务或授权。

**复现**　禁用旧开关、无任务、无订阅，建单例后推进虚拟钟。PhoneControl.kt:149–151,523–545 固定延迟每 2 s 仍跑 expireIdle（无任务返回）、A11yKeeper.check（读开关和连接，只有启用且断开才查授权，已授权才读安全设置）及 pushIfChanged（无订阅立即返回）。所以没有订阅时旧版也没有周期 status() 开销。订阅时 status():436 会读取设置、通知、后台和权限状态。另有启动一次 keep，禁用时由 1 降至 0。期望无需求无周期工作。

**修改**　ced0be57 保留单例与同一个串行执行器。PhoneTicker 每次只排一个可取消的 2 s 回调，取消即出队，代号拦截旧回调，执行中发生重入则结束时复核。任务独立清理，启用且前台可见的订阅才周期算状态，只有 Keeper 确认仍需恢复才重试。首个 resume、最后 pause/destroy、启停、连接变化、已有授权成功、任务与订阅变化驱动刷新。事件首帧推送独立保留。引擎 detach 移除其订阅，不能销毁进程共享任务。稳定连接满 60 s 后即使中间没有检查，断开时也重置原退避，59,999 ms 保留退避。未改变检查授权、重绑间隙或写设置规则。

同机每格预热 1 次、记录 5 次，(0, 3,600,000] ms，任务在 0 开始。旧分支按原固定延迟及调用顺序计数，新分支用实际 PhoneTicker，两边用 PhoneTasks。系统调用计到边界，延迟设为 0。依次为周期回调 / expireIdle / Keeper 检查 / status 计算；不含事件触发和实际 UI 推送。耗时为模拟循环墙钟中位 [最小–最大]，单位 μs，包含夹具开销。

| 场景 | 旧次数 | 新次数 | 旧 μs | 新 μs |
|---|---|---|---|---|
| 禁用 |1800/1800/1800/0|0/0/0/0|639.42 [516.28–1278.90]|71.78 [67.77–105.79]|
| 启用空闲、无订阅 |1800/1800/1800/0|0/0/0/0|576.44 [385.11–1749.49]|71.35 [58.76–748.16]|
| 单任务、无订阅 |1800/1800/1800/0|91/91/0/0|657.02 [507.98–846.21]|239.76 [215.53–1032.62]|
| 前台有订阅 |1800/1800/1800/1800|1800/0/0/1800|601.29 [402.75–1406.76]|1703.04 [818.56–2041.09]|
| 后台有订阅 |1800/1800/1800/1800|0/0/0/0|547.46 [527.45–810.27]|97.90 [89.07–415.64]|
| 持续恢复 |1800/1800/1800/0|1800/0/1800/0|477.90 [462.20–572.06]|4485.54 [2725.99–6053.42]|

前台观察与持续恢复仍跑满 1,800 次，模拟中重新调度、加锁与需求判断比旧计数循环费时。夹具未执行系统查询，不据此推断设备净收益。

暂停或调用中不超时，恢复后空闲严格超过 180 s 才结束，样本两侧均在 182,000 ms。持续恢复为合成的旧 DSH 已授权断开条件，检查次数不等于写次数。撤权后下一次检查停止恢复；前台仍有订阅时只保留状态观察。外部直接变更权限且无事件时，待下次前台/任务/授权等事件复核。PhoneTickerTest 还覆盖重复 refresh 100 次、撤销后旧回调、双订阅、回调中退订、手动停止及重新开始。另一次真实 JVM 执行器冒烟抽取 AppVisibility 和 PhoneControl 的调度、观察、可见性、连接方法，假 Activity/keeper/status。禁用有订阅等待 2,150 ms 得 0，启用前台再等 2,150 ms 得 1。重复 resume、两 Activity、pause、重复 destroy、退订、断开重连、任务起止后队列均符合 0/1 预期。单次冒烟不作为性能样本。

## 2. 保留通知轮询与时钟职责

- DshService.kt:45,93,155–162 的安装和普通 DSH 路径显式 acquire PARTIAL_WAKE_LOCK。Preview 的 BotRuntimePlugin → BotRuntimeService.kt:33–57,75–93 启动特用 FGS，没有在该服务取得上述锁。重复 start 复用 notices/signals；仅启用时接受 sticky 空 intent 恢复，STOP 禁用后台，销毁关闭监听和 reader。FGS 存活并不保证 CPU 常醒。
- BunnyBackground.kt:40–120 用本地闹钟和延迟工作镜像同一期限，网络工作另有联网约束，15 分钟唯一恢复任务 KEEP。触发再查 due/orphan，PULSE KEEP，BunnyWakeWorker.kt:21–81 再查并按 owner 分流。临时 runtime 需要连续四次成功、新鲜且无到期工作；已有 FGS 用 wakeAndConfirm 等发布读取，不再建并行 reader。WorkManager 的执行保障和应用显式持锁分开看。双镜像仍可能带来两次系统派发，逻辑去重无法证明设备只唤醒一次。
- BunnyNotifications.kt:80–150 有界读取、复核 endpoint 和 owner、过滤审批到期、拒绝发布则 ledger.retry。即使通知被禁，POST 仍带 online/wake。只读核对 dsh-go/tooling/android-node-probe/bunny-preview.mjs:2144–2165，读取还触发 checkTime 和网络恢复调度。保留失败重试、通知去重、进程恢复和现有网络策略。
- **复现**　BunnyPolling.kt:12–22 在 1,000 ms 读取到 6,500 ms 本地期限，6,000 ms 读取失败，原版忘记期限，5,000 ms 后才重读。无外部信号、下一次读取成功时，期望 6,500，实测 11,000。基线针对性红测 expected 500 / actual 5000，107 项中失败 1 项。
- **修改**　a49be462 只在本轮询器内记住最后成功快照的本地期限，含审批过期。信号替换计时器也采纳该快照。失败等待取未来期限与 5 s 的较小值，已到期仍等 5 s，100 次连续失败无零间隔。成功空计划清除，不将纯联网期限当成本地触发，不新增并行定时器或持久数据。若到期读也失败或进程被杀，不能保证准时。

60 s 虚拟窗口，BunnyDeadlineTest 旧侧固定失败等待 5 s，已单独用基线类验证。预热一次再各 5 次，两侧均 6 次读取、重载 ledger 后累计发布 1 次，迟到分别 4,500 [4,500–4,500] 和 0 [0–0] ms。墙钟 38.64 [27.85–51.24] → 41.21 [37.78–165.42] μs。

另在两版上分别运行 BunnyIdleSimulationTest，预热 1 次、5 次计入，取 v9=true 行（false 是旧于 V9 的固定间隔）。每个情景虚拟 1 h，HTTP 耗时为零。两版每次结果完全一致，整套含对照组墙钟 38.80 [24.57–75.47] → 38.71 [22.96–50.26] ms。

| 情景 | 旧/新读取 | 两版发布时间或撤销时间，ms |
|---|---|---|
| 空闲、明日到期 |各 122/122|无|
| 持续活动 |720/720|无|
| 审批到期 |224/224|1,000 发布，607,500 撤销，延迟 0|
| 通知权限先拒绝后恢复 |125/125|72,500 发布一次|
| 前台问题切后台 |721/721|72,500 发布一次|
| 在 120,000 重建 reader 和策略 |124/124|1,000 发布一次，恢复不重发|
| 本地到点 |125/125|607,500 发布一次，延迟 0|

## 3. WebView 与 MCP

MainActivity.kt:131,168 调 BunnyBrowser.kt:108–126。非结束 detach 先使租约失效、interrupt、暂停并安排 120,000 ms 回收；重新 attach 取消，结束或配置切换直接关闭。BrowserPage.kt:45–55,81–115,295–300 手动 GET 先验手势再投递。投递与执行间插入暂停、暂停再恢复或失败，旧回调只验证 closed/manual/document，仍调用 open。open 会重置失败状态；此计数不意味着真实网络请求完成。期望中断后旧手势不能继续。b0db9e40 复核可用状态和 interrupt 改变的 fragmentEpoch，保留原网址校验、一次性授权、接管、敏感规则和恢复策略。

取两版 shouldOverrideUrlLoading 条件和 attach/detach 原文，替代 Activity、Handler、时钟与 open，模拟 interrupt 递增代号。每批 8 场景，预热 1 批再 5 批。依次为正常、暂停、重挂载、销毁页面、失败、交还控制、换文档、结束 Activity。每批投递 8 次，open 从 [1,1,1,0,1,0,0,0] 到 [1,0,0,0,0,0,0,0]。暂停后 119,999 ms 未关闭，120,000 ms 关闭一次；重挂载后同期关闭 0 次，均无剩余回收定时器。每批墙钟 53.98 [50.20–170.32] → 55.77 [49.90–126.18] μs。BrowserManualLinkTest 另验新手势有效。

accounts/McpExchange.kt:56–67,100–116 只有 open/read 执行时有 50 ms 取消检查，finally 撤销。已开流另有一次性 35 s 上限。未发现常驻重复检查，产品不改。40ab7041 增补本地拦截器阻塞 open，开始阻塞即请求取消，计至 IOException 返回。相同生产代码两轮，每轮预热一次再 5 次，均每次一次检查，前后队列 0，最后再等 120 ms 无追加。墙钟 50.82 [47.99–51.22] 和 51.45 [50.49–53.36] ms，包含 1 ms 模拟等待与调度抖动。已有取消读取、切换 owner、权限撤回、脱敏和流截止清理用例同跑。

## 4. 复验范围和命令

Linux 宿主 OpenJDK 21.0.13，Kotlin compiler embeddable 2.1.21，JVM target 17，JUnit 4.13.2，Hamcrest 1.3，org.json 20240303，OkHttp 4.12.0，Okio JVM 3.6.0，android-all 15-robolectric-12650502 仅编译 API，Python 3.12.14，Git 2.56.1。依赖放仓库外，org.json 优先于 Android 同名类。先 git cat-file -e、rev-parse、ls-remote、worktree list 核验，再从固定 SHA 执行 git worktree add -b fix/v14-android /workspace/v14-android 20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff。

从仓库根目录用 bash，CP 指上述库及 Kotlin 编译器依赖，D 为新建临时目录，JSON 为 org.json jar。下面重现最终宿主套件。只抽取 Android 宿主文件中可独立编译的声明，其余按文件编译。

```bash
S=dsh-go/app/android/app/src
P=io.github.ccch1mneyyy.dsh_app
K=$S/main/kotlin/${P//.//}
T=$S/test/kotlin/${P//.//}
mkdir -p $D/full
sed -n '1,2p;15,18p' $K/accounts/BunnyMcp.kt >$D/full/Rebind.kt
{ head -1 $K/phone/a11y/A11yKeeper.kt; sed -n '/^class KeeperPlan/,$p' $K/phone/a11y/A11yKeeper.kt; } >$D/full/KeeperPlan.kt
sed -n '1,22p' $K/isolation/ModelRequestClient.kt >$D/full/Wire.kt
{ head -2 $K/bot/BunnyPhoneService.kt; echo 'import java.util.concurrent.atomic.AtomicBoolean'; sed -n '31,49p' $K/bot/BunnyPhoneService.kt; sed -n '147,$p' $K/bot/PhoneOverlay.kt; } >$D/full/Scans.kt
head -9 $K/phone/McpServer.kt >$D/full/Output.kt
head -22 $K/isolation/BunnyLocalFileClient.kt >$D/full/LocalWire.kt
tests=($T/phone/{PhoneTasksPause,PhoneTasksFinish,PhoneTicker,PhoneTaskReturn,PhoneEngineExit,PhoneCorePromptOwner,PhonePrompt,PhoneUnlocksCore,SafetyGate,SafetyGateEnglish,SensitiveWordsRegression,Json,PhoneToolSchema}Test.kt $T/phone/a11y/KeeperPlanTest.kt $T/runtime/Bunny*Test.kt $T/bot/{BrowserLease,BrowserInteractive,BrowserDynamic,BrowserPayload,BrowserManualLink,PhoneFlow}Test.kt $T/accounts/Mcp{Mobile,Rebind}Test.kt)
java -Xmx1400m -cp "$CP" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler -no-reflect -no-stdlib -jvm-target 17 -classpath "$CP" -d $D/classes $D/full/*.kt $K/phone/{PhoneCore,PhoneContracts,PhonePrompt,PhoneToolCatalog,Json,SerialWorker,SystemApi,SafetyGate,SensitiveWords,PhoneTasks,PhoneTicker,PhoneTaskReturn}.kt $K/runtime/{BunnyPolling,BunnyWakePlan,BunnyNoticeLedger}.kt $K/bot/{BrowserFlow,BrowserFrame,BrowserLoadBudget,BrowserLease,BrowserMedia,BrowserUrls,BrowserPixels,PhoneSafety,PhoneFlow,BrowserPage}.kt $K/accounts/{McpRegistry,McpExchange,Profiles,DeviceSession}.kt $K/isolation/BunnyLocalFile{Registry,Bounds}.kt $K/model/{BunnyModelMedia,Mmx,BunnyWeb,NativeModelBroker,NativeProvider,ProviderStream,NativeJsonBudget,NativeModelPayload}.kt "${tests[@]}"
classes=()
for t in "${tests[@]}"; do name=${t#$T/}; name=${name%.kt}; classes+=("$P.${name//\//.}"); done
java -cp "$D/classes:$JSON:$CP" org.junit.runner.JUnitCore "${classes[@]}"
```

最终 208 项通过，JUnit 墙钟 5.651 s，含编译共 66.072 s。前置夹具抽取漏 publicWebClient、ToolOutput、媒体引用和本地文件类型，WebView 夹具漏包声明等编译失败均修正重跑，未计入通过。基线红测单列。未安装 Android SDK/Gradle，未执行完整 Android/Flutter 编译、Manifest 合并、真实无障碍服务绑定、WebView 渲染器、系统通知、断网重联、系统杀进程、Doze 或厂商后台调度。模拟 Activity 仅覆盖接线片段，未把插件整体当作已编译。未接账号、真机或模型，未出包。主控合入 Kotlin 和回归即可，无新参数、Dart 通道或清单接线。

# V15 · CodexC · 浏览器归属与跨页面执行

## 对照与结论

仓库 Wzdhehe/minimax-bot-android，独立工作树 /workspace/v15-browser，fix/v15-browser。建树前核对 git worktree list、branch -a、ls-remote、fetch、cat-file -t 和 rev-parse，无同名分支。固定基线和提交前再次读取的 origin/fix/v14-combined 均为 `f411d72ff246aa0153a8c7fa5c9ff3a6771451bf`。产品、接线和测试被测 SHA 为 `6679e00c97b63ec3e18fb03cd4dc7c1bde6720e5`，其后本组仅追加验收及交接。

| 状态 | 证据及边界 |
|---|---|
| PASS | Node 50 项，最终墙钟 2.781 s，0 跳过。覆盖真实 coordinate、权限卡、取消、代际、状态门控、旧浏览器和派工。 |
| PASS | JVM 34 项，最终墙钟 1.211 s。编译含真实 BunnyBrowser、BrowserPage 与 Flutter embedding，执行纯 JVM 测试，包括既有 Lease、手动链接、交还、动态页、媒体和载荷回归。 |
| PASS | Flutter 浏览器与前台审批 29 项，最终 runner 约 20 s，含 V13 handback、忙碌重试、撤销及新排队/换号用例。 |
| PASS | Linux Preview 主聊与派工各跑旧协议及 V15 共四条。真实 Node 服务、临时 SQLite FD、socketpair，模型与 Android broker 回执为合成。 |
| PASS | 生命周期夹具取产品方法原文，真实队列和租约，替代 Activity、Handler、视图、锁屏信号和 JS 执行终点。预热 1 次后 5 次，每次 100 轮挂载转换，额外加载 0 [0–0]，失效 claim 成功 0 [0–0]。后台回收 120,000 [120,000–120,000] ms 为模拟时间。 |
| PASS | 本地 Playwright 执行 APK 自带 JS 的 DOM、视频夹具。正尺寸允许检查、零宽返回 browser_suspended，隐藏时拒绝播放和定位。既有遮挡、失效引用、受保护页面、媒体接管验证通过。 |
| FAIL | 基线 P1 可复现，见下文。修正后上述最终套件无已知红项。最初缺 re2js、插件生成物、字体路径、JVM 抽取依赖及 Flutter 配置目录不可写的运行均未计通过。派工扩展首次占用附件保留 socket，末轮 failed。仅夹具 worker 数 16 → 20，重跑新旧均通过。 |
| BLOCKED | 无 Android SDK、设备或系统 WebView 可测。真实未挂载 DOM 调度、OEM 冻结、Surface 合成、锁屏/内存通知和渲染器崩溃时序需设备验证。 |
| NOT_RUN | ARM64 APK 构建、真机资源/能耗/帧率、真实账号、付费模型、线上网站、完整仓库全套。未改 pin、构建、CI、依赖锁、公共布局。 |

## 入口、官方证据与适配范围

- 官方只读检出 MiniMax-AI/minimax-code `83d6ef829e74471eef2ab0adfac9fad361c71967`，已核验 rev-parse。相对 packages/local-runtime-v2/src，service/browser-use/session-state.ts:12–36,48–77 按 session 记录技能内容摘要、校验 turn 并清理；policy.ts:7–17,19–44 校验 provider 开关和技能独立步骤。这些代码没有给 Android WebView 发证。FIFO、站点授权和移动宿主生命周期来自本次产品要求。Preview 宿主夹具另按 test-bunny-store.mjs:2,510–553 使用仓库固定的 787f87af8420e55fb7f3c51e254db696e6eb3ab2，不替换上游。
- Android 根为 dsh-go/app/android/app，Kotlin 相对 src/main/kotlin/io/github/ccch1mneyyy/dsh_app。build.gradle.kts:24–28,94–96,110–121 的 BUNNY_PREVIEW=true、arm64-v8a。MainActivity.kt:41–50,131–133,168–174 经 BotSettingsPlugin.kt:14–18,60–65 注册 minimax/browser、转发 browser*；NativeModelBroker.kt:147–154,186–190 处理 release 和命令。Profiles.kt:48–53 与 BotRuntimeExecution.kt:241 触发 retire。未启动旧 DSH/Guest。
- Node 相对 dsh-go/tooling/android-node-probe。bunny-preview.mjs:698,1182–1194,1264,1422–1427,1897–1899,2025,2450 分别覆盖主聊 bunny_main、用户派工任务、结束、取消、会话重置与运行时退出。沿用原有自主任务、恢复、peer 和用户显式拒绝的限制。普通搜索和抓取仍走 web_search/web_fetch，无文本路由。共享接线单独提交 6679e00c，依赖 142cf5a1、350935e2、8f68609f。

## 复现与时序

1. **P1，终止先于首个 claim。** 基线 bot/BrowserLease.kt:108,118,123 和 BunnyBrowser.kt:317–321。注入时钟 0，真实 lease.approve(A,id,nav.question) 后立即 release(A,token,true)，再迟到 claim(nav,id,token)。期望无可执行票。基线 release=false 且 claim 成功，原因是尚未设置 owner。现 BrowserLease.kt:136–168 和 BunnyBrowser.kt:430–438 同时清理待发队列、未消费票和已持有租约。旧票尚无 token 时按任务保守撤销，新票严格比对 token。BrowserSessionTest.terminalBeforeConsumptionRetiresLegacyAndScopedTickets 两种迟到均被拒。
2. **组合时序。** 基线自动审批在宿主被占用时会提前返回，单靠 browserApprove 看不到全部等待者。现在生成导航卡前 reserve，以账号代际、task、turn、request 和随机 lease 登记。B、D 仅进入已有 waiting_approval，未取得页面、原生授权或等待线程。主聊占用时 B 先登记，C 完成独立汇报，D 再登记。用户接管主聊后 inspect 被拒，后台再恢复仍属手动。交还核验同实例、原授权站点、已提交网址和 ready 后，必须重新 inspect。主聊释放后 D 不能越过 B，B 发证后终止，其迟到命令失败，D 才可打开。由 Node 真实协调器、JVM 控制器及 Flutter 夹具分层验证，非一次设备端端到端运行。
3. **公平与撤回。** bot/BrowserQueue.kt:6–33，BunnyBrowser.kt:27–39,251–304,369–438。活动页可继续同主操作；空闲按登记顺序接纳异主。每任务最多一条、总计 32 条，超过上限拒绝。仅排最近一次到期，等待不超过原卡剩余 60 s，发证后最多 30 s 且不超原期限。取消、拒绝、到期、release、撤权均按标识清理；关闭当前页让仍有效的下一位申请，清空/换号/运行时重启/渲染器退出则整批失效。原生超时只关闭仍在执行该命令的自动页。不存在等待者主动抢占，若持有者一直不退出，等待卡会到期。
4. **授权边界。** bunny-browser-sessions.mjs:6–112、bunny-browser.mjs:128–202、bunny-actions.mjs:1361,1484,2677–2701 和 BrowserLease.kt:93–187。旧导航问题只产生一次性票。新导航卡明确告知同站交互范围，只有原生批准并消费导航票后，按匹配的租约、账号代际、任务、有效模式和 HTTPS 主机复用。模式上限和当前模式取保守值，完全访问仍由既有审批入口决定。旧宿主无 accountEpoch 时不发 reserve，原来的一次性审批继续工作。技能和浏览器参数校验不变，模型提供的字段不能指定 scope。跨站需新卡，敏感导航不享受自动复用，定位截图每次单独授权。DOM 仍执行敏感页、可见性、同源引用和危险动作限制。人工跨站后拒绝直接交还，须回原站或关闭后重新授权。失败不自动重放。
5. **页面与可见性。** 基线 BunnyBrowser.kt:101–107,387,431 要求挂载并显示，缺宿主可能耗尽 12 s。现 :133–186,507–568 和 BrowserPage.kt:41–58,299–309 复用同一页面，折叠时停媒体、指针和待用截图。只在前台、未锁屏、已有布局时尝试普通 DOM，通过实际 JS 回执确认。src/bunny/assets/bunny-browser.js:6–8 校验脱离宿主的浏览器视口。无尺寸等候挂载最多约 1.5 s 后显式挂起；重新展示后先检查当前页，不能假定之前的动作未发生。后台中断、重挂取消回收、119,999 ms 保留、120,000 ms 关闭；重建、严重内存压力和账号失效清理。宿主 Chromium 仅为既有离线测试工具，未添加第二套产品浏览器。

## 主控接线

- 沿用 minimax/browser-events 的 state 和 minimax/bot-settings。dsh-go/app/lib/bunny/bunny_browser.dart 的 BunnyBrowser.state 继续按 task 绑定卡片。BunnyBrowser.queue 在无页面时也可监听，仅含代际、归属和状态元数据。waiting 每项为 task、turn、request。nextRequest 表示当前可匹配的队首，仍需等正常审批。用 BunnyBrowser.cancelWait(entry, accountEpoch) 撤销原生等待，同时由 B 的已有拒绝/取消回执结束对应审批卡。代际变化清空旧 UI。勿记录令牌、网址或网页内容。
- ownerRequest、ownerTurn 是站点授权来源，manual、handback、canCollapse、mounted、suspended、phase 和 revision 供主控接管、交还、挂起和折叠。关闭后 task 为空。沿用 browserTake、browserReturn、browserClose 及 instance 校验。手动时保留可见控制面；折叠仅撤下预览 slot，不调用 close/stop。无可用视口或 browser_suspended 时展示恢复入口，恢复后先 inspect。旧宿主缺字段时继续原有卡片和审批。
- A 使用原 waiting_approval，无需持有自动化资源。B 保留原 requestId/digest/targetVersion 与模式、审批收据检查，browserApprove 返回 occupied 表示自动未发证，queued 表示显式等待，Dart 复核后才提交。共享入口 bindBrowser/releaseBrowser、coordinateTurn 引入 bindBrowserSession、browserReuse、reserveBrowser、withdrawBrowser，无需其他组先部署。

## 复验命令

Linux，Git 2.56.1，Node 24.22.3，Python 3.12.14，Playwright 1.62.0，宿主 Chromium 156.0.8078.79，Flutter 3.47.7 / Dart 3.13.5。依赖在工作树外或已忽略目录，无真实服务。准备仓库锁定的 npm 依赖、测试字体、Flutter package_config。OFFICIAL、WEBUI 为插件 README 所需的 83d6ef82 和 78ff70e6 干净目录，PIN_SOURCE 为上文 787f87af。SQLITE_SO、WRAPPER_CJS 采用 test-fd-vfs.py:26–43,54–64 的宿主编译方式和 prepare-sqlite.py:199–201 的 esbuild 包装，better-sqlite3 12.11.1 校验归档，宿主 Node 24.22.3 headers。PREVIEW 指不存在的临时输出目录。

```bash
(cd dsh-go/app && DSH_TEST_FONT_DIR=/tmp/fonts flutter test --no-pub -r expanded test/bots/bunny_browser_test.dart test/bots/bunny_foreground_test.dart)
(cd dsh-go/tooling/bunny-plugins && npm ci --ignore-scripts && npm run build)
cd dsh-go/tooling/android-node-probe
node --test test-bunny-{browser*,permission*,dispatch-browser,preview-ask}.mjs
python3 test-bunny-browser-dom.py
python3 test-bunny-browser-video.py
node test-bunny-store.mjs --preview "$PREVIEW" "$PIN_SOURCE"
for mode in 0 1; do
  for flow in main dispatch; do
    BUNNY_BROWSER_SESSION=$mode python3 test-bunny-$flow-browser-preview.py "$PREVIEW" "$SQLITE_SO" "$WRAPPER_CJS"
  done
done
```

在仓库根运行以下宿主子集。OpenJDK 21.0.13。CP 包括 org.json 20240303（优先）、Kotlin compiler embeddable 2.1.21 及其依赖、JUnit 4.13.2、Hamcrest 1.3、OkHttp 4.12.0、Okio JVM 3.6.0、android-all 15-robolectric-12650502、flutter_embedding_debug 1.0.0-deb287481e3ce9468f3434937ced4240a70539ca。D 为临时目录。仅抽取无关 Android 宿主文件中必要声明，浏览器类完整编译。生命周期夹具再抽取产品方法，替换平台边界。

```bash
S=dsh-go/app/android/app/src
P=io.github.ccch1mneyyy.dsh_app
K=$S/main/kotlin/${P//.//}
T=$S/test/kotlin/${P//.//}
compile(){ java -Xmx1400m -cp "$CP" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler -no-reflect -no-stdlib -jvm-target 17 -classpath "$CP" "$@"; }
mkdir -p $D/full
sed -n '1,2p;15,18p' $K/accounts/BunnyMcp.kt >$D/full/Rebind.kt
sed -n '1,22p' $K/isolation/ModelRequestClient.kt >$D/full/Wire.kt
head -22 $K/isolation/BunnyLocalFileClient.kt >$D/full/LocalWire.kt
tests=($T/bot/Browser*Test.kt)
compile -d $D/classes $D/full/{Wire,LocalWire,Rebind}.kt $K/bot/{Browser*,BunnyBrowser,PhoneSafety}.kt $K/accounts/{McpRegistry,McpExchange,Profiles,DeviceSession}.kt $K/isolation/BunnyLocalFile{Registry,Bounds}.kt $K/model/{BunnyModelMedia,Mmx,BunnyWeb,NativeModelBroker,NativeProvider,ProviderStream,NativeJsonBudget,NativeModelPayload}.kt "${tests[@]}"
classes=()
for t in "${tests[@]}"; do name=${t#$T/}; name=${name%.kt}; classes+=("$P.${name//\//.}"); done
java -cp "$D/classes:$CP" org.junit.runner.JUnitCore "${classes[@]}"
python3 dsh-go/tooling/android-node-probe/test-bunny-browser-lifecycle.py >$D/Life.kt
CP="$D/classes:$CP"
compile -Xfriend-paths=$D/classes -d $D/lifeclasses $D/Life.kt
java -cp "$D/lifeclasses:$CP" $P.bot.LifeKt
```

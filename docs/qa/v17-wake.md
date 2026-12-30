# V17 CodexC · 后台唤醒与按需释放

## CHECKPOINT 1 · 基线与入口

- fix/v17-wake 独立工作树。起始本地无目标对象，fetch 后 rev-parse 和 ls-remote 的 origin/fix/v16-combined 均为 cc5a6d9b59a3cb5f691fda362499b67ffdd2d3af。未见同名分支。qa/v17-runtime 未列出，显式 fetch 报 couldn't find remote ref，自建夹具，无 QA 合并。
- 已查 AGENTS、HANDOFF、开发/安全文档、RuntimeHost/RuntimeBroker/AndroidNode 及 V14–16 记录。dsh-go/tooling/bunny-arm64/README.md:77、app/android/app/build.gradle.kts:24–35,94–121、app/lib/main.dart:38。按 BUNNY_PREVIEW=true、V10_WIRING=true 范围核查移动 Preview，未启动 Android。原生服务由 .bunny.preview 包名区分，未走旧 DshService。
- 下文 Kotlin 文件相对 dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app。runtime/BotRuntimeService.kt:33–55 起单例读循环，BunnyWakeWorker.kt:34–70 以 owner 或 wakeAndConfirm 跟随，BunnyNotifications.kt:80–151 读 /bunny/notifications 后同步镜像。Node bunny-preview.mjs:2234–2268 同步检查时钟、联网恢复和任务，不停轮询。

## CHECKPOINT 2 · 基线红测

- 新增 dsh-go/tooling/bunny-reliability/v17-wake/run.sh。使用真实 Kotlin 通知读取、投递账本、唤醒计划和轮询代码，模拟 Android Handler、偏好、系统通知和 owner，HTTP 只连回环。提交前以基线源码跑 23 项，20 项旧测试通过，3 项新测试按预期失败。
- 无通知时每个读循环仍投递到主线程，6 轮 × 48 次共 288 次，目标为每轮首次对账一次。进程重建首次拒绝入队后仍需撤回持久化通知，但已撤回后的空响应也因 Handler 不可用失败。前台待审批和后台投递受阻时，128→512 条导致单轮分配约 15 倍。定位 BunnyNotifications.kt:121–149 和 BunnyNoticeLedger.kt:32–56，逐次 seen - event 全集复制。

## CHECKPOINT 3 · 首轮验证

- 空快照首次对账，之后只略过 Handler，HTTP/计划同步每轮各 48 次。账本仅在快照已公开后写时复制，保留历史快照。首轮 23/23 通过。Guest Grants 的 100 次纯查状态零启动，空闲和压力释放分别 45004/29995ms。未改 Guest。
- 发现 bunny-preview.mjs:1547–1556 的历史队列最多保留 256 条，空列表并非唯一无消费者情况。下一阶段增加已消费事件和不可省略的失败提醒对照。

## CHECKPOINT 4 · 历史事件与资源

- 首轮产品 cb563534 上，历史完成事件前台消费再转后台，48 次读取仍切主线程 48 次。新增同一事件改为提醒、前台未接收、转后台重试、审批和撤回检查。补跑同一文件内第二个 JUnit 类 BunnyWakeDeliveryTest。
- Browser JVM 34/34，生命周期夹具 100 次切换零重载，手动接管保留、迟到未取得页面、120000ms 回收、队列和回调清空。Node 50/50，含浏览器被占时另会话独立汇报。未改浏览器或 Node。

## CHECKPOINT 5 · 交接与对照

产品与测试提交 `0733350e68c43bde5f1c16d5d0082820a9ff6362`，tree `a7208287b3618dc75f6bbff7779014fe8f3d0208`，此后仅补交接文档。

- `runtime/BunnyNotifications.kt:51–55,125–174`。每个串行 reader 仅保留上一轮已成功对账的事件 ID 列表，包含 session 和 kind，沿用 2048 条解析上限。无待办、无已发系统通知需撤回、所有事件已消费且顺序相同才略过 UI。冷启动、所有权移交后的新 reader、Handler 失败后、事件变化、拒投、待办和已发系统通知均走原路径。没有增加后台线程或计时器。每次照常解析新 wake，检查 owner 和 endpoint，调用 sync。前台提醒没有接收者仍继续尝试。
- `runtime/BunnyNoticeLedger.kt:19–62`。已公开的 delivered 集合在下一次变更前复制一次，批内未公开时原地移除。独立 fresh 集合保证迭代安全。前台问题切后台时发一次，拒投恢复只投仍存活事件，撤回与重启去重通过。
- `BotRuntimeManager.kt:35–49,94–97` 在锁内更换 owner。Worker 持有执行窗口，FGS 运行不代表始终持唤醒锁。Worker 遇常驻服务时等待 wakeAndConfirm 的下一次发布读取。BunnyPollingTest 的栅栏下 100 个并发期间的后续信号合并为一次后续读，旧请求不能确认新唤醒，关闭后无定时线程。未复现需要改 Worker、前台服务或系统调度策略的问题。真实 WorkManager、AlarmManager 和 OEM 调度未运行。

### 同条件计数

Linux x64，OpenJDK 21.0.13，Kotlin compiler embeddable 2.1.21，JVM target 17，JUnit 4.13.2，OkHttp 4.12.0，org.json 20240303，Node 24.22.3。基线用 git show 提取原 4 个生产文件及原测试，加完全相同的新夹具。每项预热 1 轮再测 5 轮。单值为五次一致，存在波动则为中位数 [最小–最大]，分配为 HotSpot 当前线程的字节数，仅覆盖一次 ledger.update。读循环用真实 localhost HTTP 和 OkHttp，Handler 的 post 在夹具中立即执行或拒绝，不含 Android IPC 和排队时间。

|每轮|固定基线|产品|
|---|---:|---:|
|空闲无事件，24 次读，UI post|24|1|
|随后 active 无事件，24 次读，UI post|24|0|
|以上两段 HTTP / sync|48 / 48|48 / 48|
|已消费的完成事件，24 次前台再 24 次后台，UI post|48|1|
|随后未接收提醒、后台投递和已展示复核、审批及撤回，UI post|6|6|
|512 项前台待审批，分配|6412744|53776|
|512 项后台投递失败，分配|6433304 [6433304–6434256]|74336|

- 可复现的收益为减少主线程投递和重复分配，没有减少 HTTP 轮询。只测回调次数与宿主分配，不推算系统唤醒、手机功耗或 FPS。
- 两侧相同的 3600000ms 模拟窗口，使用 BunnyIdleSimulationTest 中 v9=true 的产品策略。空闲读取 122 次，活动 720 次。已知 607500ms 到点提醒和审批撤回均延迟 0ms。6500ms 到期前 6000ms 读取失败，仍在 6500ms 提醒。通知权限恢复及前台转后台在 72500ms 信号点各投递一次。重建两次 reader，完成通知仅一次。
- 无信号且恰好在读后 1ms 到达的未知请求，纯策略最坏相位等待空闲 29999ms、活动 4999ms。已知截止前 137ms 及其后一次失败均按期，唤醒后的发布复核 2000ms。以上假定零 I/O，不是设备上界。原有单次 HTTP 及 UI 等待各 5s 超时仍保留，系统休眠、断网和服务冷启动可另加延迟。

### Guest 和浏览器

- PASS `runtime/bunny-ubuntu/client/bunny/ubuntu/UbuntuHost.java:95–102,124–143` 与 TaskBroker.java:169–223。现有 Grants 的合成引擎下 100 次 status 零启动，执行一次后仅一个引擎，release 后不再 occupied 或 running。真实墙钟各一次，正常 45004ms、压力 29995ms 释放，期间查询没有续期。旧 lease 返回 workspace_lost。未运行 Guest 镜像或实际 VM。
- PASS `bot/BunnyBrowser.kt:68–78,146–164,181–193`、BrowserPage.kt:442–455。JVM 34 项及抽取产品方法的模拟时钟夹具，119999ms 切回不误销毁，完整 120000ms 后释放。A 手动接管期间禁止 Agent 读，A 关闭不清掉 B/D 的合法队列，迟到请求不抢回页面。模拟 handler 清空。WebView 真机渲染器、媒体和网络释放只做源码复查。
- PASS Node 50 项、0 跳过，含 `test-bunny-browser-session.mjs:72` 的持页、异主审批、独立汇报组合。此夹具用主聊持页、B/D 等待、C 汇报。无 Flutter 改动，未把此用例视为手机焦点实测。

### 复现命令与边界

从根目录执行。CP 是仅含 Kotlin compiler embeddable 2.1.21 及运行依赖、stdlib、org.json 20240303、JUnit 4.13.2、Hamcrest 1.3、OkHttp 4.12.0、Okio JVM 3.6.0 的绝对路径 classpath，不能带 android.jar。需要支持 ThreadMXBean 线程分配计数的 HotSpot。为避免改仓库，QA 目录之外使用临时输出。

```bash
export CP
F=dsh-go/tooling/bunny-reliability/v17-wake
bash "$F/run.sh"
B=cc5a6d9b59a3cb5f691fda362499b67ffdd2d3af
S=dsh-go/app/android/app/src
P=io/github/ccch1mneyyy/dsh_app/runtime
D=$(mktemp -d)
mkdir -p "$D/base/$F"
cp "$F"/* "$D/base/$F/"
for f in "$S"/main/kotlin/"$P"/{BunnyNotifications,BunnyNoticeLedger,BunnyPolling,BunnyWakePlan}.kt "$S"/test/kotlin/"$P"/Bunny*Test.kt; do
  mkdir -p "$D/base/$(dirname "$f")"
  git show "$B:$f" >"$D/base/$f"
done
(cd "$D/base" && bash "$F/run.sh") # 基线预期红测
(cd dsh-go/tooling/android-node-probe && node --test test-bunny-{browser*,permission*,dispatch-browser,preview-ask}.mjs)
(
  cd dsh-go/runtime/bunny-ubuntu
  java -jar "$ECJ" -17 -proc:none -cp "$JSON" -d "$D/guest" java/bunny/ubuntu/*.java client/bunny/ubuntu/TaskBroker.java test/*.java test/broker/{Host,Grants}.java
  for mode in '' '--idle' '--idle --pressure'; do java -cp "$D/guest:$JSON" bunny.ubuntu.Grants $mode; done
)
```

- PASS 产品 26 项，JUnit 墙钟 6.519s。FAIL 基线同夹具 26 项中 4 项失败，5.471s。初次编译的 23 项未包含同文件的 BunnyWakeDeliveryTest，最终已显式加入。JDK 21 编译夹具提示 Thread.id 过时，保留 JDK 17 目标。首次 Node 缺稀疏路径及依赖，补入 bunny-widgets，临时缓存安装锁定的 re2js@2.11.0 到 mobile-runtime-bundle/node_modules 后复跑。javac 命令缺失，内置模块不支持 --release 17，改用 Eclipse ECJ 3.39.0，补齐 CacheTest 等原始夹具。JSON 指向上述 org.json jar。浏览器编译与生命周期复现用 docs/qa/v15-browser.md:59–78 的命令，类路径另加 Android 15 android-all 与 Flutter embedding。最初未导出 D 的命令失败，改用可写临时目录重跑成功。
- BLOCKED 研究分支缺失，GitHub 非强推身份验证失败。未改 Flutter、Node、Guest、WebView、权限、构建、CI 或锁文件。主控无需新字段或额外接线。合并保留同一 reader 串行 poll 与每次换 owner 新建 reader 的约定。
- NOT_RUN 真机、实际 FGS/Worker 同时唤醒、Doze、开机恢复、真实登录、VM、WebView 销毁与输入焦点。最短设备复验建议用 ARM64 Preview 的合成账号和测试页，开提醒，设置一分钟后提醒，A 打开网页人工接管，B 汇报并发起审批。切后台再切回，检查草稿、焦点、接管和单次通知。另做后台超过两分钟、重启与关闭 A 后 B 继续。核对系统 alarm、jobscheduler、通知撤回与 WebView 进程，切换通知权限和网络再测。仅记录计数与时差。

## CHECKPOINT 6 · 墙钟复核与交付

48 次空快照回环读取墙钟首轮基线 95.82 [61.85–196.30] ms，产品 217.70 [111.74–392.61] ms。另将上述生产和夹具两版分别编译，JUnitCore 仅运行 WakeChecks，按产品、基线、基线、产品、产品、基线启动独立 JVM。每轮预热一次再测 5 次，每侧 15 样本。基线 152.33 [82.42–380.85] ms，产品 122.05 [46.25–255.31] ms。两个实验方向不一致，不认定总耗时改善。每轮 UI 投递稳定 48→1，仍有 48 次 sync。包内 evidence/{before,after,paired}.txt 留存原始计数。交付分支仅非强推，认证失败时使用增量 bundle 和四封 patch，在只取基线的独立稀疏仓库核验 HEAD 和 tree。

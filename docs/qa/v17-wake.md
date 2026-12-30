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

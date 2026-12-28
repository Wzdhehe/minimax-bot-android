# V9 Android 原生服务与通知唤醒

共同基线 `origin/fix/v8-combined` 的 `19b0732bccad73d1705bfb0a0e7805e746c32284`。独立分支 `fix/v9-android-idle`。仅 Bunny Preview 服务链路，未改 Flutter、Node 产品源码或构建配置。

## 调用链和取舍

- BotRuntimePlugin 附着引擎时经 BotRuntimeManager.requestStart 和 ForegroundStartGate 进入 BotRuntimeService。已有进程复用，Worker 可向前台服务交接。基线每次 START 会重复写开关、重建恢复计划和刷新前台通知。现在只在首次启用或重新启用时初始化，状态变化才刷新。保留 sticky、手动停止、双环境及 Ubuntu 按需启动。
- 基线 BunnyNotifications.start 首次延迟 1 秒，之后每次结束再等 5 秒。每次取 descriptor、检查网络、POST 本机 /bunny/notifications 并解析结果。Android 不另存任务，仅消费 Node 的 events、pending、wake。原有去重已经跳过不变的持久化，不应把 720 次读取当成 720 次写盘或 720 次任务扫描。
- BunnyPolling 单线程串行读取，稳定空闲按 5、10、20、30 秒退避，已知本地期限更近则提前。活动、等待确认、变化和失败回到 5 秒，唤醒后 2 秒复读。BunnyNoticeSignals 监听主界面暂停/恢复、默认网络验证状态变化，服务就绪、分类变更也触发读取。信号合并，读中收到的新请求留给下一次。关闭注销回调、撤销计时、取消 HTTP、解除等待。后台没有永久网络监听器。非事件驱动的新状态若发生在空闲窗口中，最坏需等约 30 秒再加请求与系统调度时间，网络监听注册失败也靠轮询兜底。
- BunnyBackground 保留 15 分钟 KEEP 恢复检查、RTC_WAKEUP 和本地/联网约束两类延时工作。周期检查只在到期或异常退出需要恢复时触发 pulse。闹钟和延时工作可能都执行，统一经 KEEP，执行前重查，避免过期信号二次启动。无网络期限到期时 due 不查询系统网络。独立比较各自时间，仅替换变化的镜像，精确权限单独变化只影响相关闹钟。开机、升级、调时、时区及精确授权广播仍强制恢复镜像。无精确权限或 SecurityException 走 setAndAllowWhileIdle。活动检查点回拨后最多等待两分钟。仅存时间与布尔提示。
- BunnyWakeWorker 无前台服务时临时持有运行时，首次及后续本地到期发送 wake，持续传 online。连续四次成功且无到期工作才结算。fresh 仍按单调时钟小于 10 秒判断，只在成功投递检查和镜像同步后刷新，不能替代本次成功。已有服务时直接唤醒其读取器并等下一次发布确认，活动时保留 Worker 覆盖和原 8 分钟边界。取消或失败不清除异常恢复标记。未给用户增加电池豁免要求。
- 主线程检查 owner、descriptor 和关闭状态后更新 BunnyNoticeLedger，等待执行结果再确认。通知被拒保留重试，已有投递记录跨重启恢复。无过期时间的待确认或阻塞投递留一个 recheck 标记给停止后的周期恢复。过期条目过滤并撤下，有期限时另设系统超时，锁屏解锁重发前也检查。显式停止撤下审批。通知点击仅导航。系统通知与 SharedPreferences.apply 之间没有跨进程原子事务，极端强杀窗口仍需实测。
- 本链未显式申请 WakeLock。DshService 的 dsh-app:runtime 属于另一路。WorkManager、系统闹钟和进程调度可能持锁或合并唤醒，物理唤醒、持锁时长、真实启动、磁盘写入、耗电、帧率和 Node 扫描次数各场景均 UNKNOWN。

## 同一小时虚拟时钟

BunnyIdleSimulationTest 使用 [0,3600000) ms、首读 1000 ms、零耗时成功 HTTP 模型。两组使用同一事件序列，基线按原固定延迟，V9 使用生产节奏和镜像策略。启动次数是夹具输入，读取为模拟 HTTP 次数，账本变化为逻辑写入。未模拟额外启动信号、系统调度、闹钟与 Worker 抢跑或 Doze。延迟以事件发生到首个可观察快照计算，不能外推实际到达保证。

|场景|服务启动 前/后|读取 前/后|账本变化 前/后|重复通知 前/后|延迟 ms 前/后|
|---|---:|---:|---:|---:|---:|
|空闲|1/1|720/122|0/0|0/0|无事件|
|明日提醒|1/1|720/122|0/0|0/0|未到期|
|持续执行|1/1|720/720|0/0|0/0|无事件|
|等待审批，607500 ms 过期|1/1|720/224|2/2|0/0|撤销 3500/0|
|拒绝通知，72500 ms 恢复并触发生命周期信号|1/1|720/125|1/1|0/0|3500/0|
|72500 ms 切后台，审批一直有效|1/1|720/721|1/1|0/0|3500/0|
|120000 ms 退出并模拟立即恢复|2/2|720/124|1/1|0/0|恢复首读 1000/1000|
|607500 ms 本地提醒|1/1|720/125|1/1|0/0|3500/0|

空闲少 598 次模拟读取。等待期间保持响应性，后台切换多一次即时读取。过期精确提前依赖下述接线。通知场景各一次有效投递，恢复后未重复。模拟退出时账本已保存，恢复触发时间由夹具指定。

## 验证和复跑

专项 JVM 24/24。覆盖单调时钟阈值、快照失败、活动复位、离线重连、镜像变化、回拨、关停中断、重复 start、100 次信号合并、发布确认和执行器终止。另取基线的 BunnyNoticeLedger 和 BunnyWakePlan 编译同一夹具的固定延迟分支，八组结果逐行一致。原生模型代理脚本 JVM 131/131、Node 64/64。另用 API 35 和 WorkManager 2.10.1 做 Kotlin 编译检查，外围 Activity、资源、插件、运行时执行器等使用替身，未运行 Android 系统服务或构建 APK。

仓库根目录用 JDK 17、Kotlin、JUnit 4.13.2 和 Hamcrest 1.3。MBOT_NATIVE_DEPS 按原生脚本配置，MBOT_ANDROID_JAR 指向 Android 平台 jar。

```bash
bash dsh-go/tooling/test-native-model-broker.sh
base=dsh-go/app/android/app/src
pkg=kotlin/io/github/ccch1mneyyy/dsh_app/runtime
r=$base/main/$pkg
t=$base/test/$pkg
cp="$MBOT_NATIVE_DEPS/junit-4.13.2.jar:$MBOT_NATIVE_DEPS/hamcrest-core-1.3.jar"
out=$(mktemp -d)
"$KOTLINC" -J-Xmx512m -jvm-target 17 -cp "$cp" \
  "$r"/{BunnyPolling,BunnyWakePlan,BunnyNoticeLedger,ForegroundStartGate}.kt \
  "$t"/{BunnyIdleSimulationTest,BunnyPollingTest,BunnyNoticeLedgerTest,BunnyWakePlanTest,ForegroundStartGateTest}.kt -d "$out/tests.jar"
java -cp "$out/tests.jar:$cp:$(dirname "$KOTLINC")/../lib/kotlin-stdlib.jar" org.junit.runner.JUnitCore \
  io.github.ccch1mneyyy.dsh_app.runtime.{BunnyIdleSimulationTest,BunnyPollingTest,BunnyNoticeLedgerTest,BunnyWakePlanTest,BunnyWakeDeliveryTest,ForegroundStartGateTest}
```

### 主控接线

仅在临时树应用 `docs/qa/v9-android-idle-wiring.patch`。原生 online 请求增加可选 pending[].expiresAtMs，任务沿用 request.expiresAtMs，主聊沿用 askDeadline。未接线仍按 Node 有效列表及 5 秒待审批轮询撤下，进程不在时无法保证及时撤销。模拟主聊与任务均验证审批存在、期限有效、允许后消失，主聊另验证普通请求字段不变。未改授权判定或队列。准备原有 SDK 依赖、插件生成物、固定版本源码和 SQLite 探针后，在临时树使用绝对路径变量运行以下命令。

```bash
git apply --check docs/qa/v9-android-idle-wiring.patch
git apply docs/qa/v9-android-idle-wiring.patch
cd dsh-go/tooling/android-node-probe
node test-bunny-store.mjs --preview "$PREVIEW" "$PIN_SOURCE"
python3 test-bunny-main-browser-preview.py "$PREVIEW" "$SQLITE_SO" "$WRAPPER_CJS"
python3 test-bunny-dispatch-browser-preview.py "$PREVIEW" "$SQLITE_SO" "$WRAPPER_CJS"
```

## 小米 14 纯手机待验

1. 同版本类型、网络、亮度和电量条件下分别运行两版。打开空会话、设置明日提醒后分别锁屏一小时。记录系统耗电详情、诊断导出中的通知轮询差值和服务状态。勿调整电池豁免。
2. 分别在前台、后台和锁屏下触发测试审批。检查移入后台只提示一次、过期或答复后撤下、解锁不重发。关闭通知后再恢复，核对未处理项目及分类静音。
3. 测试短提醒和长任务，记录计划时间与实际显示时间。分别在无精确权限、断网重连、调时、切时区、设备重启后核对。系统强行停止会禁止调度，不能等同普通进程回收。
4. 重复进出应用，Worker 工作期间回前台，核对一份常驻通知、无重复任务。主动停止后等过 15 分钟确认没有自行重启，再手动开启。真实内核持锁时间若手机界面不可见，保持 UNKNOWN。

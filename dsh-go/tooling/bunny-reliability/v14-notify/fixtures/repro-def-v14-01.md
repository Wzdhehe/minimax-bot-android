# 最小失败用例：DEF-V14-01（通知投递与账本落盘非原子）

基线/被测：`20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`（V14 集成 SHA 到达后需复测）。

## 复现

```bash
PRODUCT_ROOT=/workspace/review/repo-v14 TOOLCHAIN_DIR=/workspace/review/toolchain \
bash dsh-go/tooling/bunny-reliability/v14-notify/run-all.sh --android-only --only A15
```

最小步骤（`android/harness/Harness.kt` A15）：

1. 启用后台（`bunny_wake_v1.enabled=true`），服务下发合成事件 `{sessionId:"s1",kind:"chat",id:"c1"}`；
2. `BunnyNotifications.poll(false)` 通过替身 `ChatNotifier.show()` 通知一次，随后 `persist()` 用 `SharedPreferences.Editor.apply()` 写 `bunny_delivery_v1.seen`（未 `commit()`）；
3. 在 `apply()` 落盘前模拟进程被杀（`FakeAndroid.crashBeforeFlush()`：丢弃 pending 写，内存从磁盘旧值重载）；
4. 新进程重新创建 `BunnyNotifications`，Node 侧仍返回同一事件（`bunny-preview.mjs:1473-1485` 队列无投递确认、24 小时内保留；`:2165-2169` 每次返回全部 events）；`poll(false)` 再次投递。
5. 期望：`NotifySink.shows.size == 1`；实测：`2`（重复通知尝试，`ChatNotifier` 同 tag/id 在真实系统通常原地更新，但系统侧展示/提醒计数仍可能变化，真机窗口未测）。

## 相关源码

- `BunnyNotifications.kt:44-49`（`persist()` 使用 `apply()`）、`:121-151`（主线程 `show` 后才 `persist`）、`:169-180`（`retire` 仅显式停服清 attention，非 attention 保留 seen）
- `BunnyNoticeLedger.kt:38-61`（`seen` 仅内存，服务/实例生命周期内不重读）
- `bunny-preview.mjs:1473-1485`、`:2165-2169`（Node 队列无 ack，只按启动时 24h/TTL 与 256 上限淘汰）
- 既有文档已声明残余窗口：`docs/qa/bunny-v9-android-idle.md:12`（“系统通知与 SharedPreferences.apply 之间没有跨进程原子事务，极端强杀窗口仍需实测”）

## 边界

A15 使用替身 `ChatNotifier` 和模拟 SharedPreferences 落盘；未在真机实际强杀窗口验证，不能据此断言真实系统必然出现两条独立通知（同 tag/id 的 `notify` 在真实 Android 通常更新同一条通知）。但“账本落盘前进程死亡 → 重启重报”的逻辑窗口已被可重复夹具证实。

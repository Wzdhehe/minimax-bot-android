# V20.1 普通模式与全双工连续性独立验收（MCode 02）

- 仓库：`Wzdhehe/minimax-bot-android`（私有）
- 固定基线：`f41959fea4b49da24f984f4b218720ab4ebe4d05`（`fix/v20.1-combined`，提交标题 `Integrate V20.1 duplex safety and overlay acknowledgements [skip ci]`）
- 旧 QA 基线：`qa/v20-continuity @ 3fb893d846bad31b49c767e49ee9e3700ef6fa45`（仅用于原样复跑旧测试，不在旧版上冒充复测）
- 验收分支/工作树：`qa/v20.1-continuity`，独立工作树 `/workspace/v20.1-continuity/work`
- 采集环境：Linux 5.10 沙箱 amd64 / Node v22.19.0 / Python 3.11.2 / Flutter 3.50.4 (Dart 3.14.4) / OpenJDK 21.0.5 (Zulu) / Kotlin compiler embeddable 2.1.21；无 Android 设备、无模拟器、无真实网络/账号/付费服务。
- 约束：未修改产品源码、原测试、依赖锁、CI、签名；未连接手机；所有日志均为合成数据。仅新增 `docs/research/v20.1-continuity/` 与 `dsh-go/tooling/bunny-reliability/v20.1-continuity/`。

## 1. 结论摘要

| 项目 | 结果 | 证据性质 |
| --- | --- | --- |
| 基线确认 | `HEAD=f41959f`，`fix/v20.1-combined=f41959f`，`qa/v20.1-continuity` 从该提交建独立工作树 | 仓库实测 |
| 旧 QA Node 原样复跑 | **11/11 PASS**（原文件未改） | 宿主机 Node 实测：真实 `bunny-skydive.mjs`/`bunny-duplex.mjs` + 旧合成 host |
| 旧 QA Dart 原样复跑 | **2 PASS / 2 FAIL**；失败仅为原 141、209 行 `close` 期望 `1` 实际 `0` | `flutter test` 实测（真实控制器 + 假 call/native） |
| 旧 QA Kotlin 直接编译 | **FAIL：13 个缺失 API 编译错误**（旧夹具未含 V20.1 `Session/Handler/BunnyPhoneHost/SkyAccess` 新成员） | 宿主机 JVM 编译实测；原文件未改 |
| 旧 QA Kotlin 临时适配复跑 | 仅扩展临时夹具；`Tests.kt`/`Red.kt`/`Perf.kt` SHA256 不变；**19 PASS / 2 FAIL**（失败保留：`scope_lost` 期望 ERROR 实际 RESTRICTED；旧无 stamp `Frame` 期望 `proofCalls=1` 实际 `2`） | 宿主机 JVM 实测；适配边界已披露 |
| 旧 `Red.kt` 原样复跑 | **GREEN**：`no stale frame enqueued after proof scope changed`（exit 0） | 宿主机 JVM 实测（旧强制交错夹具） |
| 旧 `Perf.kt` | 正常输出宿主 JVM 微基准；非 ART/真机功耗 | 宿主机 JVM 微基准 |
| 独立新 Node 测试 | **15/15 PASS**（t01 9 + t02 4 + t03 2） | 宿主机 Node 实测：真实产品控制器/bridge + 独立合成 host；请求显式 `protocol: 2` |
| 独立新 Dart 测试 | **6/6 PASS** | `flutter test` 实测：真实 `BunnySkydiveController` + 假 call/native |
| 独立新 Kotlin 测试 | **15/15 PASS**（K01–K15） | 宿主机 JVM 实测：真实 `SkyFence/SkydivePolicy/SkyPresentation/SkyNavigation/DuplexLink/DuplexState/OmniEngine/AudioUnits/Frame` + 独立替身 |
| 截图遇切换是否终止连接 | **会终止连接**：无发送、`scope_lost`/`capture_denied`、socket cancel、media close；V20.1 监听器把 `scope_lost/capture_denied/input_revoked/screen_off` 映射为 `RESTRICTED`（旧测试期望的 `ERROR` 已变更） | Kotlin 动态实测（K11/K14）+ 产品静态路径 |
| 141/209 行差异 | 旧断言期望失败即关窗/关 session；V20.1 改为**保留会话窗口（留窗）并发类型化 issue**：D4 渲染 `target_changed` 且不发 `skySwitch/phoneApprove`；D5 渲染 `target_required` 且不发 `resume`，原生暂停保留，恢复 proof 后可正常 foreground+resume | 旧失败原样保留 + 新 D4/D5 实测 |
| 高频/重复校验/空闲 | K15 30 万次重复事件（100k×3）与 1000 次锁重复快速通过；Node 无操作前台 0.012 ms/op、同目标翻页 0.007 ms/op、拒绝 check 0.009 ms/op；普通空闲定时器 0、bridge watchdog 45s 且 unref、无 interval；旧 Perf 见 3.4 | 宿主机微基准/定时器插桩；不等于 Android 功耗 |
| 候选缺陷/观察 | 1 个低严重度候选缺陷（`DuplexPanel` 关闭时覆盖具体终态为 `CLOSED`，UI `failure` 文案仍保留）；1 个低优先级静态观察（Dart `_commands` 仅 close 清空、无上限） | 静态追踪 + K10 characterization；非 Android UI 运行时复现 |
| 真机/ART/真实服务/功耗 | **未测** | 无设备/真实服务，详见第 8 节 |

**总判断**：V20.1 的核心连续性行为（首次执行锁、check/commit 单次消费、连续切换与身份轮换、类型化拒绝留窗、超时/迟到不重放、动作在途暂停收敛、未知结果本地确认闩锁、断流重连、敏感页面停止链路与迟到事件隔离、截图遇切换终止连接）在宿主机可执行层均通过；旧的 2 个 Dart 失败与 2 个 Kotlin 失败都是**断言绑定旧行为**而非新回归，已保留失败并用独立行为测试复验新契约。未发现主路径任务丢失、旧 targetId 复用、未确认结果自动重放。存在 1 个低严重度终态分类覆盖候选缺陷与 1 个静态资源观察。

## 2. 基线与旧 QA 原件校验

- 工作树：`/workspace/v20.1-continuity/work`，分支 `qa/v20.1-continuity`；基线提交 `f41959fea4b49da24f984f4b218720ab4ebe4d05`。
- 旧 QA 原始测试导出到临时目录 `/workspace/v20.1-continuity/tmp/dsh-go/tooling/bunny-reliability/v20-continuity/`（来自 `qa/v20-continuity @ 3fb893d`），未进入提交。
- 旧文件 SHA256（完整清单见 `evidence/old-qa-sha256.txt`）：
  - `dart/v20_continuity_test.dart`：`37df7c48939814175301707110a8d77f7a9af75ba397c24f4c0e5c039b2ee0a6`
  - `kotlin/Tests.kt`：`5d0a59d7422ee80c3695cacaa4f3347d3e24b16924947871b19c141a4f75387a`
  - `kotlin/Red.kt`：`a92654eea83ed4af2e24d7ed2116152180c9cd5a26517110d60e7ad06e850b6f`
  - `kotlin/Perf.kt`：`bbbe27162058b6a4fb5fb09fcbaa7ebb5ad64c446af6b45da214ae1e3d3264ad`
  - `node/t01-skydive-continuity.test.mjs`：`d3aee3edb7b8f462f42ba7dec60ab21e309a2a7598daf0dd9e955d84df9fb1e7`
  - `node/t02-duplex-continuity.test.mjs`：`2e9f619444ad3ecf0a4d2b1670e6a7839c9fab39764abf00a8b0f7933d971c07`
- 采集时间与环境见 `evidence/environment.txt`。

### 2.1 已遇到问题与处理（保留记录）

1. 全量 clone/fetch 超时：改用浅克隆/本地已有远端引用固定提交，未改变基线 SHA。
2. 旧 Node 首次运行报 `ERR_MODULE_NOT_FOUND`（缺 `re2js`）：在 `/workspace/v20.1-continuity/tmp/npm-re2js` 临时安装 `re2js@2.11.0`，仅将 `node_modules` 符号链接到 `dsh-go/tooling/mobile-runtime-bundle/node_modules` 供运行使用；未进入 git，也未改依赖锁。
3. 旧 Kotlin 原样编译失败：旧夹具缺少 V20.1 新 API（13 个编译错误，见 3.3）；保持 `Tests.kt`/`Red.kt` SHA 不变，仅在临时目录 `tmp/kotlin-old-adapted/kotlin/fixtures/` 增补夹具镜像后复跑。
4. Kotlin 编译器首次运行缺少 stdlib/coroutines 相关依赖，出现 `ClassNotFoundException: kotlinx.coroutines.CoroutineScope` / `cannot access built-in declaration kotlin.Any`；补齐完整 compiler classpath 且传 `-no-stdlib -no-reflect` + 显式 stdlib 后正常编译。
5. 新 Dart 测试初次编写时 `nativeEvent` 返回 `Object` 需显式 `as Map<String, dynamic>`，以及初始 session 计数断言写错；已在新增 QA 测试中修正。
6. 新 Kotlin K14 初次运行因测试夹具未同步产品 `inputEpoch`（直接注入 `captured=2L` 而产品 epoch 仍为 0）导致“even epoch audio kept”失败；已在 QA 测试中先调用 `microphone(false/true)` 同步 epoch，非产品缺陷。
7. 新 Kotlin K12/K13 初始 `gesture` 立即 `failed`：新夹具的 `grant/gesture` 请求漏了真实 Node bridge 会携带的 `frame` proof，`same(saved["frame"])` 因此失败；补齐 `screenOf(session)` 后通过，非产品缺陷。另补齐 `FakeSkyWindow.resumed()`。

## 3. 旧 QA 原样复跑结果

命令均在独立工作树 `f41959f` 上执行；旧测试文件未被修改。

### 3.1 旧 Node：11/11 PASS

```bash
cd /workspace/v20.1-continuity/work/dsh-go/tooling/android-node-probe
node --test --test-force-exit --test-timeout=15000 \
  /workspace/v20.1-continuity/tmp/old-qa-run/dsh-go/tooling/bunny-reliability/v20-continuity/node/t01-skydive-continuity.test.mjs \
  /workspace/v20.1-continuity/tmp/old-qa-run/dsh-go/tooling/bunny-reliability/v20-continuity/node/t02-duplex-continuity.test.mjs
```

逐条结果（`evidence/old-node.log`）：

```text
PASS 1  first switch: execution lock, task preserved, fresh observation, return uses new identity
PASS 2  continuous manual foreground: retired ids rejected, approval invalidated, no model replay
PASS 3  foreground with attempted device step blocks replay and keeps unknown result
PASS 4  rejection, same-package error, malformed packages and no side effects
PASS 5  timeout and late receipts never replay or grant new observation
PASS 6  pause during pending switch stops; unknown pause takes over; return requires fresh observation
PASS 7  switch_app is exclusive, consumes observation, keeps task and retires old target
PASS 8  denial/stale/unknown execution outcomes: no replay, unknown requires local confirmation
PASS 9  observation TTL, mid-batch expiry, slow approval and failed control leave task intact
PASS 10 pause during switch waits for receipt, keeps unknown result and stop_unknown latches confirmation
PASS 11 recoverable disconnect reconnects at most twice with unknown mapping and no replay
# tests 11 / pass 11 / fail 0
```

### 3.2 旧 Dart：2 PASS / 2 FAIL（保留失败）

```bash
cd /workspace/v20.1-continuity/work/dsh-go/app
PUB_CACHE=/workspace/.tools/pub-cache HOME=/workspace/.home \
DSH_TEST_FONT_DIR=/workspace/.tools/fonts \
/workspace/.tools/flutter/bin/flutter test --no-pub -r expanded \
  --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true \
  /workspace/v20.1-continuity/tmp/old-qa-run/dsh-go/tooling/bunny-reliability/v20-continuity/dart/v20_continuity_test.dart
```

| 旧用例 | 结果 | 说明 |
| --- | --- | --- |
| `foregroundChanged: not-ready ignored, stale targetId dropped, fresh proof synced` | PASS | — |
| `foregroundChanged: transient target failure does not close; old approval cannot execute after change` | **FAIL** | 原文件第 141 行：`expect(natives.where((m) => m == 'close').length, 1)` 实际 `0`；第 142 行及后续断言因提前失败未执行 |
| `resume requires fresh target proof and foreground sync before resume commit` | **FAIL** | 原文件第 209 行：`expect(natives2.where((m) => m == 'close').length, 1)` 实际 `0` |
| `duplex agent poll failure shuts down once without replaying or answering twice` | PASS | — |

结果汇总：`+2 -2 Some tests failed`，日志见 `evidence/old-dart.log`。

**141/209 行差异解释**：V20.1 的 `BunnySkydiveController._failure`（`dsh-go/app/lib/bunny/bunny_skydive.dart:320-330`）把 `expired/target_required/target_changed/stale/phone_busy/invalid_action/model_changed/phone_outcome_unknown` 视为**可恢复的类型化拒绝**：只写 `_state['issue']` 并 `_render()`，不再关闭 native/session。因此旧断言绑定的是旧版“失败即关窗”行为：
- 141 行对应旧审批目标变化场景：V20.1 仍拒绝执行（不发 `skySwitch`/`phoneApprove`），但**留窗**并渲染 `issue=target_changed`，清除 `approval`；独立 D4 验证会话仍存活且后续 unrelated event 成功。
- 209 行对应无 proof resume 场景：V20.1 不发送 `resume` RPC，**留窗**并渲染 `issue=target_required`，原生暂停保留；补齐 proof 后 D5 验证可正常 foreground 同步并 resume。
- 只有非预期传输错误仍关闭一次且不重放（D6）。

### 3.3 旧 Kotlin：原样编译失败 + 临时夹具适配复跑（保留失败）

**直接编译（原样，未改文件）**：13 个 `unresolved reference` 错误，全部位于旧夹具与 V20.1 产品 API 交界处（`DuplexLink.kt` 依赖的 `Session.completion/accessState/onRevoked/window`、`Handler.removeCallbacks`、`BunnyPhoneHost.blocked`、`SkyAccess.denial`）。完整日志：`evidence/old-kotlin-direct-compile.log`。因此旧 Kotlin 套件在 `f41959f` 上不能“零改动原样”运行，这是旧夹具过期，不是产品编译失败。

**临时适配复跑**：仅在 `/workspace/v20.1-continuity/tmp/kotlin-old-adapted/kotlin/fixtures/` 增补独立镜像（`Handler.removeCallbacks`、`FakeSkyWindow`、`Session.completion/accessState/onRevoked/window`、`BunnyPhoneHost.blocked` 等）；`Tests.kt`、`Red.kt`、`Perf.kt` 与原文件 SHA256 完全一致（未修改断言）。结果 **19 PASS / 2 FAIL**（`evidence/old-kotlin-adapted-tests.log`）：

| 旧用例 | 结果 | 说明 |
| --- | --- | --- |
| duplex port: disconnect maps to recovering and scope loss maps to error | **FAIL** | 旧断言 `scope_lost ends connection in error`：期望 `ERROR`，实际 `RESTRICTED`；V20.1 把 `scope_lost/capture_denied/input_revoked/screen_off` 映射为 `RESTRICTED`（Dart/Node 也以 typed refusal/revocation 体现） |
| omni engine: current frame append sends one input and counts unit | **FAIL** | 旧断言 `final frame proof checked once`：期望 `1`，实际 `2`；V20.1 `Frame.validate()` 对无 stamp 的 legacy provider 会再调一次 `current()`（`Duplex.kt:80`：`current() && media.valid() && (stamp != null || current())`） |
| 其余 19 项 | PASS | 含首切锁、并发第二切、连续切换、错误包、launch 异常、超时/迟到、暂停/未知 handoff、策略导航、断开/scope、stale tool、routedWindow、frame proof/refusal/capture 路径等 |

**旧 `Red.kt` 原样运行**（适配夹具只补新 API 形状，测试逻辑不变）：`GREEN no stale frame enqueued after proof scope changed`，exit 0（`evidence/old-kotlin-red.log`）。机制：V20.1 `Frame.validate`（`Duplex.kt:80`）对无 stamp 的 legacy frame 在入队前调用 `current()` 两次；旧红测的第二次调用抛出 `window_changed-after-check`，`OmniEngine.append` 捕获后 `stop("capture_failed")`，故 `sent=0`、不再复现旧版“切换后仍入队一帧”的 RED。新独立 K14 额外用 scoped stamp/claim/commit/refusal 负例复验不会发送旧帧。

### 3.4 旧 `Perf.kt` 宿主微基准（非 ART/功耗）

输出见 `evidence/old-kotlin-perf.log`（单次运行，仅表示纯 JVM 相对成本）：

```text
PhoneSafety.allowed            100000 ops  nsPerOp=20157.12
PhoneSafety.protected          200000 ops  nsPerOp=9096.92
PhoneSafety.secretText         200000 ops  nsPerOp=1821.49
SkyPresentation.foreground    5000000 ops  nsPerOp=5.10   (sink=4999999，无 UI 变化的 epoch 推进)
SkydivePolicy.sameAppWindowSwitch 200000 ops nsPerOp=329.16
SkydivePolicy.crossAppSwitch   100000 ops  nsPerOp=4263.34
SkyFence.render               1000000 ops  nsPerOp=42.72
```

## 4. 独立新测试与逐条结果

新增测试只放在 `dsh-go/tooling/bunny-reliability/v20.1-continuity/`；不依赖旧测试通过数，使用合成数据/本地模拟，直接执行真实产品模块。运行说明见该目录 `README.md`。

### 4.1 新 Node：15/15 PASS

命令（需临时 `re2js`，见 QA README；不进入提交）：

```bash
cd /workspace/v20.1-continuity/work/dsh-go/tooling/android-node-probe
node --test --test-force-exit --test-timeout=20000 \
  ../bunny-reliability/v20.1-continuity/node/t0*.test.mjs
```

| ID | 用例 | 结果 |
| --- | --- | --- |
| V20.1-01 | first switch lock: check once, commit once, fresh observe, run kept | PASS |
| V20.1-02 | commit without check is refused and clears the offer | PASS |
| V20.1-03 | continuous manual foreground A-B-C-A: retired ids, fresh observe, no model/step replay | PASS |
| V20.1-04 | denial, same-package, malformed packages, navigation off: no side effects | PASS |
| V20.1-05 | protocol 2 in-band refusals and duplicate commandId stay open without replay | PASS |
| V20.1-06 | timeout, late commit and unconfirmed arrivals lock unknown with no replay | PASS |
| V20.1-07 | pause during attempted step converges to paused but stays unknown; no replay | PASS |
| V20.1-08 | pause pending switch clears offer; unknown pause takes over; resume needs fresh observation | PASS |
| V20.1-09 | invalidateOnly cannot bind empty package; beforeInput sync requires fresh observation | PASS |
| V20.1-10 | restricted answer terminates attempt even for expired RPC and isolates next attempt | PASS |
| V20.1-11 | recoverable disconnect reconnects, keeps task, rejects old session scope | PASS |
| V20.1-12 | unknown gesture result latches confirmation, no replay, local confirm clears | PASS |
| V20.1-13 | switch_app exclusive through bridge keeps task and fresh observation | PASS |
| V20.1-14 | high-frequency no-op foreground and repeated check (host timing) | PASS |
| V20.1-15 | idle path: ordinary idle ops schedule no timers; bridge watchdog is single unref timer | PASS |

`evidence/new-node.log` 摘要：`# tests 15 / pass 15 / fail 0 / duration_ms 1593.78`。

### 4.2 新 Dart：6/6 PASS

命令：

```bash
cd /workspace/v20.1-continuity/work/dsh-go/app
PUB_CACHE=/workspace/.tools/pub-cache HOME=/workspace/.home \
DSH_TEST_FONT_DIR=/workspace/.tools/fonts \
/workspace/.tools/flutter/bin/flutter test --no-pub -r expanded \
  --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true \
  ../tooling/bunny-reliability/v20.1-continuity/dart/v201_continuity_test.dart
```

| ID | 用例 | 结果 |
| --- | --- | --- |
| V20.1-D1 | nativeEvent submit ids, accepted match, duplicate and refusal stay open | PASS |
| V20.1-D2 | foregroundChanged: not-ready ignored; superseded proof dropped; only latest syncs | PASS |
| V20.1-D3 | foregroundChanged IME proof failure sends invalidateOnly only, stays open and recovers | PASS |
| V20.1-D4 | stale approval target change keeps session open (old line 141 diff) | PASS |
| V20.1-D5 | resume without target proof keeps session open (old line 209 diff), then recovers | PASS |
| V20.1-D6 | unexpected transport error still closes once without replay | PASS |

`evidence/new-dart.log`：`00:00 +6: All tests passed!`。

### 4.3 新 Kotlin：15/15 PASS

命令（等价于 `kotlin/run-tests.sh`；脚本同时编译独立 `AndroidOs.kt`/`AndroidView.kt` 为 `clock.jar` 并置于 `android-all.jar` 之前）：

```bash
JAVA=/workspace/.v18-tools/jdk/bin/java \
LIBS=/workspace/.v18-tools/libs \
OUT=/workspace/v20.1-continuity/tmp/kotlin-v201/out \
bash dsh-go/tooling/bunny-reliability/v20.1-continuity/kotlin/run-tests.sh
```

| ID | 用例 | 结果 |
| --- | --- | --- |
| V20.1-K01 | ordinary: first switch lock, single flight, no replay | PASS |
| V20.1-K02 | ordinary: second switch while first execution in flight | PASS |
| V20.1-K03 | ordinary: consecutive A-B-C-A rotates identity and rejects stale snapshots | PASS |
| V20.1-K04 | ordinary: wrong package, malformed, same-package and busy reject without side effects | PASS |
| V20.1-K05 | ordinary: launch exception yields unknown and never replays | PASS |
| V20.1-K06 | ordinary: timeout returns unknown once, late receipt never replays | PASS |
| V20.1-K07 | ordinary: pause during switch returns unknown; resume needs fresh observation | PASS |
| V20.1-K08 | ordinary: busy fence handoff unknown, pauses and rejects late grant | PASS |
| V20.1-K09 | policy/navigation/draft invariants | PASS |
| V20.1-K10 | duplex controls: terminal phase preserved by state, CLOSED overwrite characterized | PASS |
| V20.1-K11 | duplex listener: V20.1 phase mapping, minimal revoke, stale tool result | PASS |
| V20.1-K12 | duplex action in-flight pause converges; late completion cannot unlock next action | PASS |
| V20.1-K13 | sensitive page stops duplex, minimal revoke and late receipts isolated | PASS |
| V20.1-K14 | omni engine: frame proof/stamp/commit, capture switch stops, mute audio isolation | PASS |
| V20.1-K15 | high-frequency duplicate events stay inert | PASS |

`evidence/new-kotlin.log`：`V20.1 Kotlin tests: 15 passed, 0 failed`（exit 0）。

## 5. 需求场景覆盖矩阵

| 场景/要求 | Node（真实控制器/bridge + 合成 host） | Dart（真实控制器 + 假通道） | Kotlin（真实 JVM 产品层 + 替身） |
| --- | --- | --- | --- |
| 首次执行锁 / check-commit 单次 | V20.1-01 首切 admitted 一次，第二次/重放拒绝；commit 不触发新计划；V20.1-02 未 check 直接 commit 拒绝并清 offer | D1 `nativeEvent submit` 校验 id/accepted/order；重复 commandId 拒绝且零 RPC | K01 首切单次 launch、重放 stale；K02 在途第二切 stale；K06 超时一次回复 |
| 连续切换 A→B→C→A | V20.1-03 退休旧 id、返回新 targetId、需重新观察、不重放步骤 | D2 被取代 proof 丢弃，仅最新 serial sync；D4 目标变化拒绝旧审批 | K03 A-B-C-A 每次新 id，旧快照拒绝，3 次 launch；K09 同包换窗保 id/返回换新 id |
| 拒绝 / 同名包错误 / 非法包 / 能力关闭 | V20.1-04 拒绝/同包/非法包/导航关闭无副作用；V20.1-05 protocol 2 in-band rejection 留 session 不重放 | D1 typed refusal 渲染 issue 且关闭 0、后续新 commandId 可用 | K04 错包/畸形/同包/无权限/非法时长/忙全 stale 无 launch；K05 launch 异常 unknown 不重放 |
| 超时 / 回执迟到 / 未确认 arrival | V20.1-06 超时 unknown 一次、迟到 commit 不重放、未确认 arrival 锁 unknown | D3 invalidateOnly 不绑定空包；D6 非预期传输错误只关一次且迟到 inert | K06 超时一次 unknown，迟到 foreground 不二次回复；K07 暂停切换 unknown，恢复需新观察 |
| 切换中暂停 / 未知结果 | V20.1-07 尝试步骤中暂停收敛为 paused 但保留 unknown；V20.1-08 pending 暂停清 offer、unknown 接管、resume 需重新观察 | D5 resume 无 proof 留窗渲染 `target_required`，补齐后恢复 foreground+resume | K07/K08 忙 fence handoff unknown 并暂停、迟到 grant 拒绝；K10/K11 相位与终态映射 |
| 动作在途暂停后必收敛，未知不自动重放 | V20.1-12 未知 gesture 锁 confirmation，本地新观察确认才清除、不重放 | D5 无 proof 不提交 resume；D6 不重试 | **K12** gesture 在途暂停：暂停返回 unknown、回执前无回复、迟到 unknown 回执只收敛一次 `failed`+安全点 ack+“结果未知”提示、action 清除、fence 释放；重复回执与旧超时 runnable 不能解锁下一动作；恢复后新 gesture 仅派发一次 |
| 敏感页面停止音视频与迟到隔离 | V20.1-10 restricted receipt 终止 attempt（即使 RPC 过期）、新 attempt 独立 key、敏感 `screen.protected/blocked` 在载荷处理前关闭、`calls.stream=0` | `bunny_duplex_agent.dart:82-93` 收到 `protected/blocked` 即 `_end(revoked:true)` 丢弃载荷（静态 + 旧/new bridge 测试语义） | **K13** `restricted(PROTECTED)`：`RESTRICTED` 相位、lease cancel 一次、最小 `screen={protected,blocked}` 无标签/像素、`allowed=[]`、`session.closed/revoked`、`end`；在途动作失败关闭一次；迟到回执/state/tool/subtitle/spokenEnd 全 inert；audio sink mute；blocked 分类与普通 revalidate 不撤销；**K14** OmniEngine mute/stop/media close |
| 断流重连 / 旧 scope 隔离 | V20.1-11 `network_lost` 重连保留 runId、新 session、先 observe、旧 session scope 拒绝；V20.1-12 confirmation 闩锁 | D6 轮询/传输异常只关一次；旧 agent 测试 1 项 PASS | K11 `disconnected/timeout/context_exhausted`→RECOVERING + `session.closed`；`scope_lost/capture_denied/input_revoked/screen_off`→RESTRICTED；stale tool → `Screen changed. Observe again.` |
| 截图遇切换是否终止连接 | —（Node 不执行 Android 截图） | — | **K14** capture scoped stamp=false：不发送、`scope_lost`、socket cancel 1、media closed；capture=null→`capture_denied`；proof 异常→`capture_failed`；**K11** 上述终态映射 RESTRICTED；结合 `DuplexLink.routedWindow` 静态绑定（见 6.4） |
| 首次/连续切换不丢有效任务 | V20.1-01/03/11/13 runId、goal、previousApp、已完成任务保留 | D4/D5 拒绝后 session 存活 | K01–K08 身份/任务上下文保留（`SkydivePolicy`/`SkyFence` 真实产品类） |
| 返回需重新观察、不用旧帧 | V20.1-01/03/08 返回必须新 targetId + mustObserve | D2/D5 需新鲜 target/foreground sync | K03 返回新 UUID、K07 需新 render、K14 旧/失效帧不发送 |
| 高频窗口/重复校验耗时 | V20.1-14 宿主计时；V20.1-15 普通空闲零定时器 | — | K15 100000 重复 switch/foreground/render + 1000 次锁重复快速完成；旧 Perf.kt |
| 空闲功耗路径 | V20.1-15 定时器插桩：普通空闲 0 timer/0 interval，bridge 仅 1 个 45s unref watchdog + 单次 30s RPC timeout，close 清除 | — | K15 无周期 timer；静态检索见 6.6；真实功耗未测 |

## 6. 关键链路证据（实测 / 替身 / 静态分层）

### 6.1 普通模式执行锁与 check/commit

- **Node 实测（真实 `bunny-skydive.mjs` + 独立 host）**：`bunny-skydive.mjs:388-408` 的 `check` 对同一 offer 仅允许一次 admitted，且不启动设备 session；`bunny-skydive.mjs:235-283` 的 `commit` 校验 destination 已 checked、status、arrival 目标/页面/未 retired，成功后退休源 targetId 并要求 mustObserve（`commit` 本身不产生新计划）。V20.1-01/02 动态验证。
- **Dart 实测（真实 `BunnySkydiveController`，假 call/native）**：`bunny_skydive.dart:188-230` `_submit` 用 `_arrival` 串行 admission、`_target()` 后可选 `foreground beforeInput` 同步并要求 fresh proof 一致；`bunny_skydive.dart:232-305` `_commit` 以 `_commands` 去重（234）、校验 targetId（240）、先 `check`（247）再 `skySwitch`（259-262）并提交匹配 status（264-269）。D1 验证 accepted 必须匹配 commandId/order，重复 id 拒绝、错 order 拒绝；D1/D4 验证 protocol 2 typed refusal 留窗并渲染 issue。
- **Kotlin 实测（真实 `DuplexLink/SkyFence/SkydivePolicy/SkyNavigation`）**：`DuplexLink.kt:100-112` 普通入口校验 channel/active 与 `ordinary`；`ordinary` 校验 policy/session/matches/ready/samePage/safe、remainingMs 1..30000、dest≠target、offer destination、permits、host busy，再 `handoff` + `activate` + `navigate`；`navigate` 以定时器和 scoped 校验实现超时 unknown 与迟到忽略；`DuplexLink.kt:114-140`。K01–K08 逐项动态验证。

### 6.2 连续切换、返回新身份、有效任务保留

- `SkydivePolicy.kt:21-31`：同 app 换窗保留 Page.id；离开再返回因 prior app 不同生成新 UUID；旧 Page `retire()` 使其入队失效。K03 验证 A-B-C-A 新 id、旧快照拒绝；K09 验证同包换窗保 id/跨 app 换新 id。
- Node V20.1-03 验证返回旧应用必须新 `targetId`，旧 id `foreground` 得到 in-band `target_required`，计划中 goal/previousApp 保留且步骤不重放（`sessions=3, steps=1`）。
- Dart D2 验证 `foregroundChanged` ready=false 仅作提示不发 RPC；被后续事件取代的 proof 仍复核，但只有最新 serial 发 `foreground`；目标变化旧审批在 D4 被拒绝并清 approval。

### 6.3 超时、迟到、切换中暂停、未知结果

- Node V20.1-06：超时/迟到 commit/未确认 arrival 锁 `unknown`，不自动重放；V20.1-07：步骤尝试中暂停收敛 paused 但保留 unknown；V20.1-08：pending 切换暂停清 offer，unknown 接管，resume 必须重新观察；V20.1-05：protocol 2 rejection 为 in-band、session 保持打开。
- Kotlin K06 验证 navigate 超时只回复一次 unknown，迟到 foreground 不产生第二回复；K07 暂停切换 unknown、resume 需新 render/观察；K08 忙 fence `handoff` unknown 并暂停、迟到 `activate` 拒绝。对应产品：`SkyState.kt:208-270`（invalidatePage/pause/resume/handoff）、`DuplexLink.kt:114-140` 与 `navigate` 完成幂等。
- Dart D5 验证无 proof resume 不发 RPC、留窗渲染 issue；D6 验证非预期 transport 错误只 close 一次、input 不重试、迟到事件 inert。

### 6.4 截图遇切换是否终止连接（核实：终止）

- **产品动态实测（K14，真实 `OmniEngine` + 假 socket/media）**：
  - 旧无 stamp `Frame` 的 `validate` 对 legacy provider 调 `current()` 两次（`Duplex.kt:80`）；若第二次抛异常，`OmniEngine.append` catch→`stop("capture_failed")`，不发送、media close（K14 第 1 段，`proofCalls=2`）。
  - scoped frame 的 stamp 在 `send`→`Frame.claim()` 时返回 false：`OmniEngine.send`（`OmniEngine.kt:93-109`）stop `scope_lost`、无发送、socket cancel（K14 第 2 段）。
  - commit predicate 拒绝入队：不发送、`scope_lost`；接受时只入队一次并计数 unit（K14 第 3 段）。
  - capture 路径：media 返回的 scoped frame stamp=false → `scope_lost`、socket cancel、media close、无发送；capture=null → `capture_denied`（K14 第 4/5 段）。
- **产品静态路径**：`DuplexLink.kt:328-345` `routedWindow.capture` 将 frame 绑定 `SkydiveBridge.page() === page`、generation、service 与 `owner.page == revision`；页面/窗口切换使旧 proof 失效；`OmniEngine.append`（`OmniEngine.kt:292-335`）在锁内再次 `send(packet, frame)`，`send` 调 `frame.claim()` 与 `frame.commit`，失败即终止；`OmniEngine.stop`（`OmniEngine.kt:351-372`）置 CLOSED、cancel socket、schedule close、close media。真实 `BunnyPhoneService.duplexWindow` 未在宿主机执行，仅静态追踪。
- **V20.1 相位差异**：K11 验证 `scope_lost/capture_denied/input_revoked/screen_off` 被 listener 映射为 **`RESTRICTED`**（旧 Kotlin 断言期望 `ERROR` 因此保留失败）；`disconnected/timeout/context_exhausted` 走 `RECOVERING`。所以“截图遇切换会终止连接”仍成立（连接停止/媒体关闭/不发送），但终态分类改为受限而非通用错误。

### 6.5 敏感页面停止音视频与迟到回执隔离

- **K13 动态实测（真实 `DuplexLink`/`DuplexState`/`SkydivePolicy` + 独立 service/port 替身）**：
  - `Session.restricted(PROTECTED)` → 触发 `revoke`：发出唯一 `event`，`screen` 仅含 `protected:true, blocked:false`（无 app/标签/像素），`allowed:[]`，`event:{type:session.closed, reason:revoked}`，随后 `end`；`RESTRICTED` 相位；`Ticket.cancel` 计数 1（幂等，第二次 restricted 不再取消/发 payload）。
  - 在途手势动作立刻失败关闭一次（`failed:true`）；之后迟到 service 回执、迟到 listener state/tool/subtitle/spokenEnd 全部不产生新 channel calls/connection.result/phase/额外 answer（`answers.size=1`）。
  - 音频输出路径：`connection.muteCalls.contains(true)`（本会话 text-only 启动，suspend/mute 生效）。
  - `blocked` 分类：`pageChanged(false)` 在不在 scope 的 blocked app 上仍走 `revoked` → `RESTRICTED`，`screen.blocked=true`；普通可用页面 `pageChanged(false)` 只重校验，不撤销、不 cancel。
- **停止音视频的真实实现链（静态）**：`DuplexLink.revoke`（`DuplexLink.kt:195-208`）→ `fail(RESTRICTED)` → `req.phase` + `DuplexLink.close`（`DuplexLink.kt:270-285`）→ `lease.cancel()`；真实 `DuplexService.Ticket.cancel`（`duplex/engine/DuplexService.kt:61-67`）对已附加引擎调用 `engine.stop("revoked")` 并 `release()`（停止前台/服务）；`OmniEngine.stop`（`OmniEngine.kt:351-372`）`runCatching { media.close() }`；`NativeMedia.close`（`duplex/engine/NativeMedia.kt:129-142`）停止并释放 `AudioRecord`、`playback.close()`、`abandonAudioFocusRequest`、注销熄屏接收器。
- **边界**：Android `DuplexService`/`NativeMedia` 真实音频设备调用未在宿主机执行；宿主机实测覆盖到 `DuplexLink` 触发 `lease.cancel`/`end` 与 `OmniEngine` 的 stop/mute/media.close（K14 也验证 media.close 计数）。`FakeConnection.muteCalls` 是替身记录，不等同真实扬声器/麦克风。

### 6.6 动作在途暂停收敛与迟到隔离（K12）

- K12 使用真实 `DuplexLink` 的 `approve/grant/gesture` 全链路：手势在途时 `session.pause()` 返回 `unknown`（fence busy），此时不提前回复、不报告“已到安全点”。
- `port.pauseActions(true)` 后，迟到 service 回执 `{unknown:true}` 使动作仅结算一次：`failed:true`、安全点 ack 置 `window.paused(true)`、提示“动作结果未知，请核验”、`action=null`、fence 释放；重复/更晚 `{ok:true}` 回执不新增回复/提示；手势服务调用数仍为 1（无自动重放）。
- 恢复 `session.resume()` 后发起第二个手势：旧动作的超时 Runnable 与旧回执不能释放新 fence（`fence.executing()` 保持 true、新 gesture 仍 pending、服务调用数 2）；第二手势自己的 receipt 返回 `{ok:true}` 后才释放 fence。对应产品 `DuplexAction`（`DuplexState.kt:293-310`）与 `DuplexLink.kt:565-606`。

### 6.7 高频窗口事件、重复校验耗时与空闲功耗路径

- **新 Node V20.1-14（宿主机实测，非 ART）**：真实 `bunny-skydive.mjs` 经 `skydiveWorld` 测 5000 次同状态 `foreground`（含异步调用开销）：`totalMs=58.4, msPerOp=0.012`；1000 次同目标翻页（pageId 变化但 targetId 保留）：`totalMs=6.6, msPerOp=0.007`；2000 次对 live offer 的错误 commandId `check`：`totalMs=17.4, msPerOp=0.009`，且不改写真实 offer；均未触发计划/设备 session（`requests/sessions/steps` 不增）。
- **新 Node V20.1-15（定时器插桩）**：50 轮空闲 `watch`+`foreground` 下 `setTimeout` 计数 0、`setInterval` 计数 0；`duplexBridge` 启动仅创建 1 个 45000ms watchdog（`hasRef()==false`，unref）与 1 个单次 30000ms RPC 超时；`bridge.close()` 清除 watchdog；无轮询 interval。输出：`ordinaryIdleTimers=0 bridgeWatchdogMs=45000 watchdogUnref=true intervals=0`。
- **Kotlin K15**：100000 次重复 `SkydivePolicy.switch` 同参数均 no-op；100000 次 stale `SkyPresentation.foreground` 返回 false（只推进 watermark）；100000 次相同 `SkyFence.render` 幂等；1000 次重复 `fence.begin()` 仅首次成功、end 后可重入。无计时输出，仅行为次数验证。
- **旧 Perf.kt 相对成本**见 3.4（`SkyPresentation.foreground ~5.1 ns/op`、同包换窗 ~329 ns、跨应用切换 ~4.3 µs、`SkyFence.render ~42.7 ns`、`PhoneSafety.allowed ~20.2 µs`/`protected ~9.1 µs`）。
- **边界**：这些是 Node/JVM 宿主微基准与定时器插桩，**不是 Android ART 性能、Binder/无障碍事件频率或设备功耗**。真实窗口事件频率、Systrace/Perfetto、唤醒锁与耗电未测；`PhoneSafety` 的 PackageManager/loadLabel 调用无法在宿主机测量。空闲路径静态观察：普通模式不存在周期轮询；全双工会话期间才存在 `OmniEngine` 20ms 音频编码、1s stall 检查（3s 阈值）、10s WebSocket ping、20s ready 超时等（`OmniEngine.kt:20-22,132-134,76`），stop 时关闭 timer/encoder/socket/media（`OmniEngine.kt:351-372`）。

## 7. 候选缺陷与观察

### V201-DEF-01（Low / P3，候选缺陷；静态 + characterization）DuplexPanel 关闭终态时把具体终态覆盖为 CLOSED

- **路径/行号**：
  - `dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/DuplexPanel.kt:216-226` `onPhase`：219 行 `live.state(phase)` 记录具体终态并停 port；221 行保存 `failure = title(phase)`；222 行调用 `close()`。
  - `DuplexPanel.kt:259-265` `close()`：260 行 `controls?.close()`。
  - `DuplexState.kt:190-196` `DuplexControls.state`：terminal 时先 `close()`，随后 194 行 `phase = next` 正确写入终态。
  - `DuplexState.kt:216-223` `DuplexControls.close`：221 行无条件 `phase = DuplexPhase.CLOSED`，覆盖 194 行记录的 `RESTRICTED/NETWORK/KEY/BALANCE/MODEL/CAPTURE/MIC/ERROR`。
- **复现**：
  - 可执行 characterization：`V20.1-K10`（`dsh-go/tooling/bunny-reliability/v20.1-continuity/kotlin/V201Tests.kt:717-743`）对真实 `DuplexControls` 执行 `state(NETWORK)` 后 `phase==NETWORK`、`running==false`，再执行 `close()`（面板路径等价调用）后断言 `phase==CLOSED`。K10 通过，证明覆盖行为存在。
  - Android `DuplexPanel` 本身未在宿主机 JVM 运行（依赖 Android View/资源），面板调用路径为上述静态行号追踪。
- **严重度与影响**：**Low（P3）**。面板已在 `DuplexPanel.kt:221/144` 用 `failure` 保留失败标题供用户提示（“Invalid API Key”等 + “请结束并重新打开悬浮窗”），因此用户可见错误文案不丢失，也不影响关闭/停 port/暂停的安全行为；影响限于 `DuplexControls.phase`/未来诊断或外部观察者读到统一 `CLOSED`，丢失具体终态分类。非安全缺陷。
- **建议**：`close()` 保留已有 terminal `phase`（或 `close(terminal: DuplexPhase? = null)` 由面板传入 `phase` / 增加 `preserveTerminal`），只在用户主动结束或无终态时写 `CLOSED`；并增加面板层测试。

### V201-OBS-01（Info / P3，静态观察）Dart `_commands` 仅随 `close()` 清空，无容量上限

- **路径/行号**：`dsh-go/app/lib/bunny/bunny_skydive.dart:51` 声明 `final _commands = <String>{};`；`234` 行 `_commit` 与 `376` 行 `submit` 加入；仅 `454` 行 `close()` 清空。对比 `SkyState.kt:260` 的 `SkyFence.commands` 有 2048 上限、Node 也有确认集合界限。
- **说明**：长寿命会话中大量批准/提交命令 id 会使 Set 增长；单次会话常规命令数量有限，未做内存测量，不构成本轮已测缺陷，仅列低优先级观察。建议加 2048/4096 上限或在 approval 完成/退休后按需清理。
- **严重度**：Info/P3，静态分析，未测（无长会话内存数据）。

### 7.3 非缺陷的预期旧断言差异（保留旧失败，不掩盖）

1. 旧 Dart 141/142 行：旧期望 stale approval 后关闭 native+call 各 1；V20.1 typed refusal 留窗，实际 0；D4 验证新契约。
2. 旧 Dart 209 行：旧期望无 proof resume 关闭 native 1；V20.1 留窗并渲染 `target_required`，实际 0；D5 验证恢复路径。
3. 旧 Kotlin `scope_lost → ERROR`：V20.1 改为 `RESTRICTED`；K11 验证。
4. 旧 Kotlin legacy `Frame` `proofCalls=1`：V20.1 `Frame.validate` 对无 stamp 再调一次 `current()`，实际 2；K14 验证新行为。

## 8. 证据分层、替身边界与未测清单

### 8.1 实测 / 替身 / 静态 / 未测

- **宿主机实测（真实产品模块 + 合成输入/替身 I/O）**：
  - Node：真实 `bunny-skydive.mjs`、`bunny-duplex.mjs`、`bunny-duplex-bridge.mjs`、`bunny-duplex-tools.mjs` + `v201-fixtures.mjs` 合成 host/假模型流；不含真实网络或 WSS。
  - Dart：`flutter test` 执行真实 `BunnySkydiveController`/`BunnyDuplex`，注入假 `call/native/settings/navigation`；无平台通道/Widget。
  - Kotlin：真实 `SkyState.kt`（`SkyFence/SkyInput/SkyCaptions/SkyDraft`）、`SkydivePolicy.kt`、`SkyPresentation.kt`、`SkyNavigation.kt`、`DuplexLink.kt`、`DuplexRuntime.kt`、`DuplexState.kt`、`PhoneSafety.kt`、`NativePhonePolicy.kt`、`duplex/engine/{Duplex,OmniEngine,AudioUnits,NativeMedia,Playback}.kt` 与新增 `V201Tests.kt` 编译运行；独立 `AndroidOs.kt`（确定性主队列/假时钟）与 `AndroidView.kt`（最小 WindowManager/Display）放在独立 `clock.jar` 并优先于 `android-all.jar`。
- **替身（非真实 Android 类）**：Kotlin 的 `SkydiveBridge.Session` 镜像、`FakePhoneService`/`FakeRoot`、`BunnyPhoneHost`、`PhoneScope`、`FakeSkyWindow`、`DuplexService/Ticket`、`FakeConnection`、`FakeSocket`、`EngineMedia`、`EngineEvents`、`TestPolicy` 均为独立夹具；Android `DuplexPanel`/`SkyWindow`/`BunnyPhoneService`/`NativeMedia` 真机实现未整体编译执行。Node 的 model/host 为合成；Dart 的通道/设置/导航为假函数。
- **静态追踪**：真实 `DuplexPanel` 终态覆盖路径（V201-DEF-01）、`DuplexService.Ticket.cancel`→`OmniEngine.stop`→`NativeMedia.close` 停止音视频链、`DuplexLink.routedWindow` 的 page/token 绑定、`bunny_duplex_agent.forward` 的敏感 screen 丢弃、Dart `_commands` 增长、空闲 timer 静态审查。
- **未测**：
  - Android 真机/模拟器/ART：AccessibilityService 真实事件频率与时序、`PhoneScreenshot`、真实 WindowManager/PackageManager、锁屏/切窗、`PhoneStop` 真实触发、真实屏幕截图遇切换时序。
  - 真实音频设备：`AudioRecord`/`Playback`/扬声器/麦克风、`AudioFocus`、真实静音/停播效果。
  - 真实 MiniMax/Omni 服务与 WebSocket：真实鉴权、断网/重连时序、服务器 `session.closed` 语义、真实 token/计费。
  - 真实功耗/性能：设备窗口事件频率、Systrace/Perfetto、唤醒锁、电池/CPU/网络占用；宿主微基准不能外推为功耗结论。
  - UI：`DuplexPanel` 真实渲染与交互、Dart Widget 布局；本报告不包含截图/真机 UI 验收。

## 9. 交付物与提交范围

- 报告与证据：`docs/research/v20.1-continuity/README.md`、`docs/research/v20.1-continuity/evidence/`
  - `environment.txt`、`collected-at.txt`
  - 旧 QA：`old-node.log`、`old-dart.log`、`old-kotlin-direct-compile.log`、`old-kotlin-adapted-tests.log`、`old-kotlin-red.log`、`old-kotlin-perf.log`、`old-qa-sha256.txt`
  - 新 QA：`new-node.log`、`new-dart.log`、`new-kotlin.log`
- 独立测试与运行说明：`dsh-go/tooling/bunny-reliability/v20.1-continuity/`
  - `README.md`
  - `node/{v201-fixtures.mjs,t01-skydive-v201.test.mjs,t02-duplex-bridge-v201.test.mjs,t03-cost-idle-v201.test.mjs}`
  - `dart/v201_continuity_test.dart`
  - `kotlin/{V201Tests.kt,run-tests.sh,fixtures/{AndroidOs.kt,AndroidView.kt,Bot.kt,Engine.kt,EngineFakes.kt,Flutter.kt,Vault.kt}}`
- 仅提交上述两个目录；未修改产品源码、原测试、依赖锁、CI、签名；未提交临时 `node_modules` 符号链接、`.dart_tool`、旧测试导出副本或 `/workspace/v20.1-continuity/tmp` 产物。

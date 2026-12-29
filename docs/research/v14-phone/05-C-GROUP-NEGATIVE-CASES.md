# 05 · C 组修复必须通过的负面用例

> 说明：当前远端 V14 只有 `fix/v14-activity`、`fix/v14-guest`、`fix/v14-settings` 三个分支，尚未出现名为“C 组”或 V14 集成分支的 ref。本文把 **Phone Use 关闭后空闲开销修复组（主控编号若为 C 组）** 的验收负例固定下来；如果主控的 C 组是其他范围，仍以本组用例作为该修复的合并门禁。
>
> 所有 must-fix 在 V13 基线（`20d96ca`）**预期为红**，在修复后必须全部转绿；guard 在基线与修复后都必须为绿。
> **红测不计为通过**：`run.mjs --expect baseline` 用退出码 0 仅表示“基线红绿签名符合预期”，不表示修复通过；V14 复测必须用 `--expect fixed`。

## 运行方式

```bash
# 基线（当前 worktree）：期望 must-fix 0/10 PASS、guards 13/13 PASS（EXPECTED_RED_GREEN）
node dsh-go/tooling/bunny-reliability/v14-phone/run.mjs --product <product-root> --expect baseline

# 修复后（V14 集成 SHA）：期望 must-fix 10/10 PASS、guards 13/13 PASS（ALL_GREEN）
node dsh-go/tooling/bunny-reliability/v14-phone/run.mjs --product <product-root> --expect fixed --label v14-integrated
```

每条失败/通过都带 `observed` 计数与 `evidence`（`file:line`）；完整机读结果在 `evidence/negatives.json`。

## A. Must-fix 负面用例（V13 基线 10 条全红，修复后必须 10 条全绿）

| ID | 要求（修复后必须满足） | 1 小时基线实测（虚拟时钟模型） | 判定依据（源码） |
|---|---|---|---|
| NEG-C01 | **Preview 默认关闭、无旧监听（sink=0）：tick=0、ticker 线程残留=0、status()=0、init keep=0** | ticks=1800、status=0、initKeep=1、created=1、residue=1 → FAIL | `MainActivity.kt:50`、`PhonePlugin.kt:41`、`PhoneControl.kt:149,151` |
| NEG-C02 | **旧 DSH 关闭（`dsh_phone.enabled=false`）、无监听：tick=0、线程残留=0、status=0、init keep=0** | ticks=1800、initKeep=1、created=1、residue=1 → FAIL | `PhonePlugin.kt:41`、`PhoneControl.kt:141-152` |
| NEG-C03 | **Preview 关闭 + 存在旧 `dsh/phone/events` 监听（sink=1）：status()=0、Settings.Secure=0、Settings.Global=0、pingBinder=0、InstallSourceInfo=0、ticks=0** | ticks=1800、status=1800、Secure=1800、Global=3600、ping=7200、InstallSource=3600 → FAIL | `PhoneControl.kt:523-534,436-452`、`BackgroundControl.kt:75`、`NotificationGate.kt:39` |
| NEG-C04 | **旧 DSH 关闭 + 常驻监听（sink=1）：同 NEG-C03 全部为 0** | ticks=1800、status=1800、Secure=1800、Global=3600、ping=7200、InstallSource=3600 → FAIL | 同上；旧监听见 `home_shell.dart:291`、`phone_stop_watcher.dart:19-21`、`phone_state.dart:391-416` |
| NEG-C05 | **开启 → `setEnabled(false)` 的 300 s 窗口：tick 必须停止（ticksWhileOff=0），再开启后恢复** | 关窗 300–600 s：ticksWhileOff=150、statusComputesWhileOff=150、总 ticks=1800 → FAIL | `PhoneControl.kt:159-166,149` |
| NEG-C06 | **Preview 关闭：100 s 加观察者、200 s 移除，只允许一次初始推送（status()≤1），ticks=0** | status=51（初始 1 + 窗口内 50 次周期重算）、ticks=1800 → FAIL | `PhoneControl.kt:508-511,523-534` |
| NEG-C07 | **旧 DSH 关闭：观察者增删同上（status()≤1），ticks=0** | status=51、ticks=1800 → FAIL | 同上 |
| NEG-C08 | **Preview 关闭：进程重启一次后仍不得创建 `dsh-phone-status` 线程** | tickerThreadsCreated=2、ticks=1800、residue=1 → FAIL | `PhoneControl.kt:48,149`、`MainActivity.kt:50` |
| NEG-C09 | **Preview 关闭：`onEngineStopped/onEngineReady` 后不得重建或唤醒 ticker** | ticks=1800、created=1、residue=1 → FAIL | `PhoneControl.kt:254-257,277-283` |
| NEG-C10 | **Preview 关闭：`PhoneControl` 构造时的一次性 `ticker.execute(::keep)` 也不得执行** | initKeepRuns=1、prefsReads=1800、a11yChecks=1800 → FAIL | `PhoneControl.kt:151`、`A11yKeeper.kt:41-48` |

## B. Guard 用例（V13 基线 13 条全绿，修复后必须保持全绿，防止“掩盖式修复”）

| ID | 要求（基线已满足、修复后不得回退） | 基线实测 | 判定依据（源码） |
|---|---|---|---|
| NEG-G01 | 不得靠延长间隔掩盖：2 s tick、5 s engine-ready、3 min 空闲、30 s 停止保持、30 s 提示 deadline、250 ms 提示轮询、5–120 s 确认 clamp、60.1 s Bunny 到期、keeper 10 s/60 s/5 s/10 min/1 s 常数全部不变且可从源码解析 | 14 个常量全部匹配且值等于基线 → PASS | `PhoneControl.kt:149`、`PhoneTasks.kt:18-19`、`PhonePrompts.kt:45,111`、`NotificationGate.kt:67`、`BunnyPhoneHost.kt:82`、`A11yKeeper.kt:28,172-181` |
| NEG-G02 | 不得新增电量档位/唤醒类 API（`setExactAndAllowWhileIdle`/`isPowerSaveMode`/`ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`/`JobScheduler`/`JobService`/`WorkManager`/`AlarmManager`）或 Bunny Host 周期定时器 | powerApiHits=[]、bunnyHostHasPeriodicTimer=false → PASS | 扫描 phone/ 与 bot/ 相关 13 个源文件 |
| NEG-G03 | A11yKeeper 仍只在 `on && !connected && granted` 时读/写 Settings.Secure；写操作只在分支内 | keeperReadGuarded=true、keeperWriteOnlyGuarded=true → PASS | `A11yKeeper.kt:45-58,68-73` |
| NEG-G04 | 通知确认与提示计时保持独立且有效（30 s 到期、250 ms 轮询、5–120 s 超时 clamp） | 三项均为 true → PASS | `PhonePrompts.kt:45,111`、`NotificationGate.kt:67` |
| NEG-G05 | 旧 DSH 手机操控保留：`dsh/phone`+`dsh/phone/events` 注册、onListen/onCancel/onDetached 增删 sink、`setEnabled(false)` 停任务+停桥+emitStatus | 五项均 true → PASS | `PhonePlugin.kt:45-57,245-255`、`PhoneControl.kt:159-166` |
| NEG-G06 | 观察者 `addSink` 仍收到一次当前状态快照（不能因挂起 ticker 让旧 UI 无初始状态） | addSinkInitialPush=true → PASS | `PhoneControl.kt:508-511` |
| NEG-G07 | Bunny Phone Use 完整性：`phone-use.json 1.3.0 == BUNDLED_VERSION`、安装/开启校验、仅 PREVIEW 包可设置、BunnyPhoneService enabled=false + BIND_ACCESSIBILITY_SERVICE | 全部 true → PASS | `BunnyPhoneHost.kt:16-17,88-89,105-126`、`bunny/AndroidManifest.xml:30-37` |
| NEG-G08 | ARM64 Preview 构建/入口接线：BUNNY_PREVIEW→BunnyHome、debug 源集重写 assets/manifest、PhonePlugin 注册行仍存在 | buildWiring=true、mainEntryPreview=true、addLine=50 → PASS | `main.dart:38`、`build.gradle.kts:110-113`、`MainActivity.kt:50` |
| NEG-G09 | 不得借修复恢复权限或启用旧无障碍：主清单 `WRITE_SECURE_SETTINGS` 仍 be removed、旧 `PhoneA11yService` 仍无声明、`BunnyPhoneService` 仍 enabled=false | 三项均 true → PASS | `main/AndroidManifest.xml:14`、`bunny/AndroidManifest.xml:30-37`、`release.py:99-100` |
| NEG-G10 | 再开启后 tick 必须恢复（不能“关闭后永不启动”）：disable→enable 场景 on 窗口 ticksWhileOn ≥ 1650 | ticksWhileOn=1650 → PASS | `PhoneControl.kt:159-166` |
| NEG-G11 | 开启时任务空闲到期/停止仍生效：task_end_stop 场景 taskStart=1、idleTaskExpires=1、taskStop=1、ticks>0 | 1/1/1/1800 → PASS | `PhoneControl.kt:536-544`、`PhoneTasks.kt:18-19` |
| NEG-G12 | 旧 DSH 开启且有监听时仍检查 tick 并计算状态（不能把开启路径冻掉）：ticks≥1 且 statusComputes≥1 | ticks=1800、status=1800 → PASS | `PhoneControl.kt:149,536-544,523-534` |
| NEG-G13 | 关闭时 A11yKeeper 不读/写无障碍设置、不触发回绑（preview_off_sink_sdk35 与 old_off_sink） | Secure 读=0、写=0、rebinds=0 → PASS | `A11yKeeper.kt:45-59` |

## C. 判定与自洽性

- 基线签名：`negatives.json.summary.baselineSignature = EXPECTED_RED_GREEN`（must-fix 0/10 通过、guards 13/13 通过）。
- 修复签名：`summary.fixedSignature` 必须为 `ALL_GREEN`（must-fix 10/10、guards 13/13）。
- 自洽性：`tests/self.test.mjs` 中“negatives fixed-simulation”把事实切到“Preview 入口门控 + 旧路径 ticker 挂起/重启”的合成修复态，验证 23 条可同时为 PASS（ALL_GREEN），且任意一个 guard 若被“延长间隔/删通道/恢复权限”破坏都会变红。工具自测本身 11/11 通过（见 06）。
- 注意事项：静态扫描的守卫识别是**启发式**（`markerGuard` + 片段提取，不是 Kotlin 编译器）。若 V14 用不同命名或重构改变调用形态，扫描可能保守地报某些 guard/常量无法解析（变红），需要人工核对源码后再判定；不得用修改断言或跳过用例的方式“变绿”。

## D. 最小复现

- 单条检查：`node dsh-go/tooling/bunny-reliability/v14-phone/run.mjs --product <root> --expect baseline | grep NEG-C01`。
- 直接查看事实：`node -e "import('./dsh-go/tooling/bunny-reliability/v14-phone/lib/static-scan.mjs').then(m=>console.log(JSON.stringify(m.scanProduct('.').behavior,null,1)))"`（产品根目录执行）。
- 模型数值：`docs/research/v14-phone/evidence/tick-model.json` 的 `scenarios.preview_off_no_sink.horizons.3600s` 等。
- 每条负例的 `observed` 与 `evidence`（`file:line`）见 `evidence/negatives.json`。

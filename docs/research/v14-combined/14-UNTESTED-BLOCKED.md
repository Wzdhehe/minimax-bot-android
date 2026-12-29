# 14 · 未测与阻塞项（不得计为通过）

## 1. 阻塞的平台（缺少工具链/设备）

| 平台/能力 | 状态 | 缺少项 | 未执行内容 |
| --- | --- | --- | --- |
| Flutter / Dart | **阻塞** | Flutter SDK / Dart SDK | `bunny_activity_test.dart`、`bunny_v14_refresh_test.dart`、`bunny_v14_settings_test.dart`、`bunny_v14_navigation_test.dart`、`bunny_ubuntu_test.dart`、`dart analyze`、Dart analyze 既有提示、Flutter widget/UI 测试、V13 render 10 场景 + 21 项回归 + 千技能 UI 探针 |
| Android 构建 | **阻塞** | Android SDK/NDK、Gradle、adb、签名环境 | V14 ARM64 Bunny Preview APK、Kotlin 全量编译、16 KiB 对齐、Preview Debug 契约、包名/签名核验、发布 APK（按边界不得发布） |
| Android 运行时/真机 | **阻塞** | 真实设备/模拟器/adb | WebView/浏览器接管与设置覆盖交还、系统通知渠道/锁屏/Doze/电池优化、AlarmManager/WorkManager 真实唤醒、无障碍/Binder/Shizuku、真实刷新率/FPS/触控延迟/耗电/温升、真实网络断开与恢复、进程被杀重启、账号切换 UI、首次启动/首帧 |
| Ubuntu Guest 完整链 | **未测/阻塞** | 完整 QEMU 运行环境与时间边界夹具执行 | V14 契约 D0–D11 全项、D0 默认口径待主控确认；Java `Grants`（30/45/60/120s 边界）、`Deadlines`、`CacheTest`；真实 Linux QEMU `live.mjs`；Flutter `bunny_ubuntu_test.dart`；`catalog.mjs` 工具目录计数 27/34/23/34 |
| Android 通知真实行为 | **部分未测/阻塞** | 真实设备/通知系统 | 仅 JVM 夹具 A01–A19（18 pass + A15 红）；真实 `NotificationManager` 渠道、锁屏展示、系统去重、强杀窗口、真实账号隔离与 Doze 未测 |
| MCode 8 真机/插件运行 | **部分未测/阻塞** | Android 运行时与真实插件市场（禁止真实账号） | 只在主机 Node 24 跑插件生成物；实际 APK 内 memfs 行为、WebView/插件 UI、真实内存上限未测；插件模式每次 open 的额外 ~24 KB 未单独 witness |
| 主机功耗/帧率换算 | **不适用（禁止）** | — | 主机 CPU、帧回调、定时器次数、JVM/Node 微基准均不得当作手机耗电、系统唤醒或真机 FPS；本报告未做此类换算 |

## 2. 明确未计为通过的项

- `t02-approval-retention.mjs` 的 4 个失败（`retention_api_missing`，预期红，DEF-V14SOAK-001）。
- 通知 Android A15（`expected=1 actual=2`，DEF-V14-01）。
- 原版 transport 静态审计失败（旧字面量）与旧 busy 复现（假阳性）；不改写为通过，适配探针 5/5 另计。
- 原版 display V14 repro-03/05 失败（旧源码形态假设）；适配副本 5/5 另计，原版结果保留。
- 原版 Phone V14 的 4 条 guard 误报（旧源码形态）；must-fix 10/10 与实际适配结果分开记录。
- V13 的 92 分钟 soak 数据（仅属于 V13）；V14 长稳结果见 11（本轮真实墙钟运行）。
- 任何跳过的 QA 场景、非 5 次采样/非预热项、以及仅静态阅读未执行的项目；本报告未把静态推断写作通过（除明确标注“源码事实/模型”的条目）。

## 3. 仍需主控确认/输入

1. Ubuntu Guest 默认开关口径：V14 实现为默认允许 + opt-out，与 V13 QA 预置 D0 默认禁用不一致（OBS-V14C-01）。需书面确认或改实现。
2. 发布门槛：DEF-V14T-01（P1）与 DEF-V14-01（P2）、DEF-V14C-001（P2）、DEF-V14SOAK-001（P3）是否允许带入真机验收但不得带入发布；若要求 P1=0，则当前候选不满足发布条件。
3. Flutter/Android/Guest QEMU 工具链与真机排期；本组无法在本沙箱补测。

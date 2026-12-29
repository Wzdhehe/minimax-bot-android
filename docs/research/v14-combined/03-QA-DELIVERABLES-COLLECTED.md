# 03 · QA 交付物收集与缺失清单

本轮从 `/workspace/v14/src` 的远端分支读取并抽取 8 个 V14 QA 分支工具与 `qa/v12-combined-final`；所有分支都能读取，但**全部是 V13 基线（`20d96ca6`）首轮交付物**，没有一份包含 V14 集成 SHA 的复验结论。因此本报告只把它们的 V13 结论作为对照/工具来源，V14 结论均以本组实际运行为准。

| 分支 | 远端 tip | 交付基线 | 该分支自身结论（摘要） | 本轮对 V14 的处理 |
| --- | --- | --- | --- | --- |
| `qa/v14-display` | `e2a46811adcb` | V13 | V13 高刷缺陷 4 项 P1（仅 inactive 恢复锁死、光标 500ms、思考动画、max→auto 残留）+ 测试接缝 P2；behavior 12/12、repro 0/5 | 保留原版于 `tests/upstream-display`；适配副本 `tests/display-adapted` 在 V14 得 12/12 + 5/5，原版 V14 得 12/12 + 3/5（旧形态假设，见 05/13） |
| `qa/v14-phone` | `b9b5608cc21b` | V13 | V13 Preview 仍无条件构造 PhoneControl/2s ticker（DEF-V14P-01/02/03，P2/P3；must-fix 0/10、guards 13/13、EXPECTED_RED_GREEN） | 保留原版于 `tests/upstream-phone`；适配副本在 V14 ALL_GREEN；原版 V14 因 NEG-G01/G10/G11/G12 旧形态误报 exit 2（见 09/13） |
| `qa/v14-transport` | `6370481fa144` | V13 | 3 个缺陷：DEF-V14T-01 P1 逐 token 全量放大、DEF-V14T-02 P2 sweep busy 吃小时槽、DEF-V14T-03 P2 通知全任务扫描；FD 64 并发通过、65 边界 reset；静态 15/15、既有 77/77 | V14 上运行原工具（9 节 ok、静态 14/15 过期检查、旧复现：T-01 exit 1 仍红、T-02 旧夹具假阳性、T-03 exit 0 已修复）；新增适配 `transport-adaptation-probe.mjs` 证实 T-02 修复（V13 2/5 → V14 5/5）；T-01 仍未修复（见 07） |
| `qa/v14-notify` | `fd2ce1adf02d` | V13 | Node 6/6、Android 18 pass + A15 红（DEF-V14-01 P2 apply 落盘前 kill 重复投递）、Kotlin 24/24；V13 通知全任务扫描 | V14 上整体复跑（Node 6/6、Android 18 pass + A15 仍红、Kotlin 24/24）；新增 `notify-wake-probe.mjs` 证实批量状态查询 256→1 次/轮（见 06） |
| `qa/v14-guest` | `54e42fbef1c1` | V13（附 V14 禁用契约预置 D0–D11） | V13 Guest 基线可测项全过（Broker 边界/并发/性能、HostHarness、Node 9/9 等）；预置 V14 禁用契约要求首装默认禁用 | V14 上跑目标仓库自带 Node 27/27、Gate run.sh exit 0 + restart、probes；**未**重跑该 QA 分支的完整 Java 时间边界/QEMU 套件（见 08/14）；默认 opt-out 与预置 D0 不一致（OBS-V14C-01） |
| `qa/v14-build` | `8a71584b0e0c` | V13 | 主机可复跑面通过（Python 12/13 +1 skip、Node 606/606、插件、V12 重复 5 次）；Preview 是 Debug 契约；无 APK；Flutter/Kotlin/Android/真机缺失 | 本轮无 Android SDK/Gradle/Flutter，未构建 APK，只按产品 `build.mjs` 在独立目录构建 V14 插件模块并记录 SHA256（见 01/10）；build QA 的未测项继续未测 |
| `qa/v14-render` | `a50b99860338` | V13 | V13 10 场景 + 既有 21 项 + 千技能市场探针通过；V13 插件生成物 SHA `d4a8ea02…` | 本轮无 Flutter/Dart，未复跑 render 场景；V14 插件改为独立重建（SHA `0ac4b51e…`/其余见 01），render 未测（见 14） |
| `qa/v14-soak` | `8233f3d71e38` | V13 | 92 分钟三臂真实墙钟（5521s 级）0 错误；t01 2/2、t02 0/4（`retention_api_missing` 预期红）、t03 4/4；V13 external 不增长；定位 V12 external 增长来自重开 store（DEF-V14SOAK-002） | 只用其工具（以 `--root` 指向 V14 目标）重跑 V14 三臂 92 分钟；**V13 的 92 分钟数据仅属于 V13，不当作 V14 结果**（见 11）；MCode 8 的 t01/t02/t03 也在 V14 重跑（见 10） |
| `qa/v12-combined-final` | `e0d2a038d575` | V12 | 历史联合候选；自带 9 文件 25 用例与 13 回归套件 | V14 上复跑 25/25、172/172，语义分析见 12 |

## 缺失 / 尚未提供的交付物（单列）

1. 没有任何 QA 分支的 **V14 集成 SHA 复验结果**（全部自述“V14 集成 SHA 未收到”）；本份报告是首个 V14 联合复验结论。
2. **Flutter/Dart 运行物**：`bunny_v14_refresh_test.dart`、`bunny_activity_test.dart`、`bunny_v14_settings_test.dart`、`bunny_v14_navigation_test.dart`、`bunny_ubuntu_test.dart`、render 10 场景与 Flutter 设置/插件回归均未在本沙箱执行（无 Flutter/Dart SDK）。
3. **Android 构建物**：没有 V14 ARM64 Bunny Preview APK、Gradle/Kotlin 全量编译、WebView/通知渠道/无障碍/锁屏/Doze/真实刷新率/耗电/系统唤醒证据（无 Android SDK/Gradle/adb/真机）。
4. **Guest 完整契约证据**：V14 的 D0–D11 契约表、Java Grants/Deadlines/CacheTest、真实 Linux QEMU 集成、Flutter `bunny_ubuntu_test.dart` 未在本轮执行；仅有 Node 27/27、Gate（无 QEMU）与 probes。
5. **V14 真机 / 真实网络**：无任何真机、锁屏、系统闹钟、真实账号/模型或多设备结果。
6. 通知 QA 的 V13 A15 已知红测在本轮 V14 上仍红（DEF-V14-01 未修复），不计入通过项。

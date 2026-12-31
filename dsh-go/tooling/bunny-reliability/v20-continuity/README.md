# v20-continuity 独立验收测试

本目录是 V20 普通模式与全双工连续性的独立验收工具，不修改产品代码。
固定基线：`Wzdhehe/minimax-bot-android` 提交 `4b134ef767213cacb4653da50a7cc73b0f93538f`（`fix/v20-combined`）。
报告与证据：`docs/research/v20-continuity/`。

## 内容

- `node/`：驱动真实 `bunny-skydive.mjs` / `bunny-duplex.mjs` 的合成 host 测试。
  - `t01-skydive-continuity.test.mjs`：6 项（首切锁、连续 foreground、步骤中切换、拒绝/同包/非法包、超时/迟到、暂停/未知暂停）。
  - `t02-duplex-continuity.test.mjs`：5 项（switch_app 独占、拒绝/stale/unknown、TTL/慢审批/失败控制、切换中暂停/未知锁、断流重连）。
  - 运行：`node\run-tests.ps1`（或从 `dsh-go\tooling\android-node-probe` 运行 `node --test --test-force-exit --test-timeout=15000 ..\bunny-reliability\v20-continuity\node\t01-skydive-continuity.test.mjs ..\bunny-reliability\v20-continuity\node\t02-duplex-continuity.test.mjs`）。
- `kotlin/`：宿主机 JVM 测试，真实编译 `DuplexLink.kt`、`SkyState.kt`（SkyFence）、`SkydivePolicy.kt`、`SkyPresentation.kt`、`SkyNavigation.kt`、`DuplexRuntime.kt`、`DuplexState.kt`、`OmniEngine.kt`、`Duplex.kt`、`AudioUnits.kt`、`NativeMedia.kt`（其 WindowGrant）、`Playback.kt`、`PhoneSafety.kt`；其余 Android/Flutter/服务/Session/策略由 `fixtures/` 独立替身提供。
  - `Tests.kt`：21 项绿色回放/行为测试（普通切换、暂停、超时、未知、策略身份、OmniPort listener 终态、routedWindow 有效性、OmniEngine 采样/捕获/断开）。
  - `Red.kt`：窄竞态红测（`OmniEngine.append` 第 275 行 proof 检查后、第 288 行发送前发生切换时旧帧仍被入队）；在 4b134ef 上预期 exit 1。
  - `Perf.kt`：纯 Kotlin 验证/切换辅助函数的 JVM 微基准（非 ART、非功耗）。
  - 运行：设置 `JAVA_HOME`（JDK 17）后执行 `kotlin\run-tests.ps1 -Mode tests|red|perf|all`；工具链路径可用参数覆盖，默认从 D 盘位置或 PATH 解析。
  - `run-baseline-navigation.ps1`：原 `test-bunny-navigation-jvm.sh` 的 Windows 等价基线重跑。
- `dart/`：在 `dsh-go\app` 下用 `flutter test --no-pub` 运行真实 `BunnySkydiveController` / `BunnyDuplex` 控制器测试（4 项：foregroundChanged 同步/过滤、瞬时失败保留会话与旧审批失效、resume 新鲜观察、duplex agent 断流仅关闭一次不重复回答）。
  - 运行：`dart\run-tests.ps1` 或直接 `flutter test --no-pub -r expanded ..\tooling\bunny-reliability\v20-continuity\dart\v20_continuity_test.dart`。

## 约束

- 仅合成数据与本地模拟；不连手机、不用真实账号/私人内容/付费服务。
- 宿主机测试结果不代表 Android 真机/ART 行为或真实功耗。
- 详见 `docs/research/v20-continuity/README.md` 的证据分层、缺陷与未测清单。

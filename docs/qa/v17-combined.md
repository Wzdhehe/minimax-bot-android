# Bunny Android V17 联合交接

从 cc5a6d9b 依次合入 aaeefd57、3a65fd29、ba39a381。C 从增量 bundle 导入并核对 ZIP 清单与 tree。研究分支只读，01 为 2f6def33，03 为 f6c44a60，均基于 V16。未取得 qa/v17-motion，设置与快滑按 B 组夹具复测。

## 主控补充修复

01 的 v17-s2-11 涉及 Android 多账号共用主聊和任务页的审批账本。在 bcb72889 的独立组件测试中，A → B → A 收到相同请求 ID 时只对 A 派发一次。现在用宿主提供的 historyScope 与请求 ID 组合，自动派发去重、正在授权、待回执和已关闭同步隔离。异步完成沿用开始时的键，旧请求失败且账号已切换时不向新账号查回执。使用原宿主授权规则。缺少 historyScope 的旧协议不能提供同等的账号区分。

Android 只有一个活动主账号，主聊负责绑定，任务页共享。需真机复核切换账号和原生授权的交错。没有更改手动接管时 terminal release 的既有清理规则，也没有删除审批历史。确认任务结束后保留用户页面需要独立设计终止时撤权、用户关闭及其他会话排队。参考 BrowserLeaseTest.terminalCleanupDuringTakeoverIsIdempotent。

## 复测入口

在 dsh-go/app，配置仓库真实字体和锁定依赖，用 Bash 执行以下两组。通知测试在仓库根配置 Kotlin/JUnit/JSON/OkHttp/Okio 的 CP 后执行 bash dsh-go/tooling/bunny-reliability/v17-wake/run.sh。

```bash
flutter test --no-pub --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true -j 2 test/bots/bunny_{v17_owner,permission_panel,foreground,browser,v16_combined,v16_ui,v14_settings}_test.dart
flutter test --no-pub --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true -j 2 test/bots/bunny_{v17_receipt,v17_http,v17_reads,v16_task,v16_main,v16_cost,v17_feel}_test.dart
```

首次运行指定了不存在的 bunny_approval*，已更正为 bunny_permission_panel。上述命令为修复后的完整定向复测。具体比较口径见 v17-reads、v17-feel、v17-wake。宿主 HTTP、Widget 与 JVM 夹具不能证明 Android 帧率或功耗改善。未构建 APK、连接手机或调用真实账号。

本次联合宿主复测两组 Flutter 61/61、48/48，Kotlin/JVM 26/26。Dart 定向分析 0 错误、0 警告、17 条提示。

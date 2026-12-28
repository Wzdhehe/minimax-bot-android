<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Bunny V8 联合验收在 V10 上的复核

被测版本为 fix/v10-combined 的 42fed1c6，包含 V8 的 19b0732b。MCode 的 bunny-v8-combined.zip 共 21 个文件，完整性检查通过。仅据附件复跑，未独立验证 MCode 提交 0307f5ae 的 Git 对象。原始记录保留 25 通过、6 受阻、3 未执行，本次补测单列。

| 层级 | 实测 | 覆盖范围 |
|---|---|---|
| V8 Node | 21/21 | 搜索授权 11，浏览器隔离 6，流队列与上下文 4 |
| 本地 Chromium | 3/3 | 重定向、受保护页面交还、无声视频 |
| G4-H1 | 1/1 | 扫描以上 4 份 JSON，未发现将宿主结果折算为手机性能的字段 |
| JVM 和配套 Node | 158/158 和 64/64 | 含浏览器票据、账号切换、释放和代理层测试 |
| Flutter 默认配置 | 63/63 | 浏览器控件、设置、帧统计、诊断、滚动和生命周期 |
| Flutter Preview | 30/30 | 新增只读往返，覆盖搜索与浏览器入口，另测搜索配置、后台提示和空闲渲染 |

新增用例在模拟平台通道上连续三轮从主聊进入设置，分别打开搜索和浏览器，再退回主聊。每个页面每轮只读取一次配置，tasks、state、mmxState、ubuntu 均为零。既有供应商测试写入后 state 和 MMX 各刷新一次。缩略图往返命中 5/5，十次前后台切换后采样计时器在销毁时释放。三文件静态分析无错误或警告，有 3 条 Flutter Material 导入弃用提示。

## 范围限制

- G2-K1、G2-F1 取得 JVM 与控件测试证据。G2-A1 只验证合成账号切换和测试回调下的旧票据失效，仍需在 Android 验证实际页面、截图、引用和迟到回调。
- G4-01 至 G4-03 有上述分项证据。未穷举横竖屏、缩放、语言、折叠缓存组合和全部原生生命周期，原脚本的固定受阻标记不作为动态测试。
- Android WebView 接管交还、视频后台暂停和释放、小米 14 快速滑动与功耗待实测。没有构建 APK 或使用付费模型。宿主结果不推断手机帧率或省电比例。

## 复跑

在临时工作树解压 MCode 原包并准备项目依赖。Chromium 脚本会写入临时工作树内的报告目录，应先备份原始证据。JVM 脚本使用项目指定的 Kotlin、Android 与 Flutter 依赖。

```bash
v=dsh-go/tooling/bunny-reliability/v8
export V8_RESULT_DIR=$(mktemp -d)
for f in g1-search g2-browser-node g3-stream-context; do node "$v/tests/$f.mjs"; done
python3 "$v/browser/g2-browser-chromium.py"
cp docs/research/bunny-v8-combined/results/g2-browser-chromium.json "$V8_RESULT_DIR/"
node "$v/tests/g4-settings-perf-status.mjs"
python3 dsh-go/tooling/android-node-probe/test-bunny-browser-jvm.py
cd dsh-go/app
flutter test --no-pub --concurrency=2 test/bots/bunny_{browser,v8_performance,frame_window,telemetry,diagnostics,settings,home,scrolling}_test.dart
flutter test --no-pub --dart-define=BUNNY_PREVIEW=true test/bots/bunny_{v10_acceptance,v8_wiring,search_settings,background,v9_render_idle,v9_idle}_test.dart
dart analyze test/bots/bunny_{browser,v10_acceptance}_test.dart lib/bunny/bunny_browser.dart
```

<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Bunny V4 A · 空闲工作与可见性

## 证据范围

小米 14，HyperOS Android 17 SDK 37，Preview 1.0.9 (12262100)，用户包对应 678a2f631fc3。到起点 e0703ca 仅文档与包大小归类变化。复测纳入 74207c9 的诊断和 02ed295 的审批修复。构建链只读。

* 下载 478.4 MB 是 APK 文件。见 tooling/bunny-arm64/release.sh、app/android/app/build.gradle.kts 和 [ARM64 复验](ARM64-SINGLE-APK.md)。arm64Debug 的 Flutter 是调试模式，JIT、断言与调试服务会影响时延，不能推算 release 帧率。原复验无相同字节的原生库副本，四库命中调试节字符串。rootfs 内的 Python 和库不能按展开大小重复计入 APK。其余资源重复率 UNKNOWN。
* 安装 831 MB 包含系统计量的安装和数据成本。arm64 的 useLegacyPackaging=false，清单 extractNativeLibs=false，不能把差额直接算成复制了一份 .so。ART、缓存、实际解包各项 UNKNOWN。
* RSS 472 MiB 是主进程单点，包含共享映射，不能和各进程 RSS 相加判为泄漏。耗电 6.8% 缺分母和时段，无法推出耗电率或归因。调试模式、合成、CPU 与热降频均需设备对照。

## 所有权和开销

参考 MiniMax-AI/minimax-code@83d6ef829e74471eef2ab0adfac9fad361c71967 的 packages/tui/src/tui/controller/runtime/event-stream-reconciliation.ts，先订阅再对账，单读串行消费，退出关闭迭代器。移动端只提供本机认证请求及 FD 通道，采用单次定时、可见时补读、游标与可见性代次，未引入新事件协议。

| 所有者 | 前台活跃 | 前台空闲 | 不透明路由覆盖 | 后台 | 恢复 | 销毁 |
|---|---|---|---|---|---|---|
| bunny_home.dart · progress / state | 350→525→700 ms，变化重置 | 无活动轮无定时 | 停 | 停 | 前台 state，揭盖有活动立即 progress | 取消，忽略旧代 |
| 同页 task/inbox | 4 s | 明确 inactive 且无待办、报告变化或对话，4/8/16/16/16 后 30 s | 停，透明弹层仍检查路由 | 停 | 前台与 state 并行，普通揭盖恢复 4 s | 取消，慢读最多合并一次补查 |
| bunny_task_detail.dart · task | afterSeq，650 ms 或思考 280 ms 至 1 s，排队、待批等 3 s | 终态停，复核中继续 | 停 | 停 | 立即续读，旧尾包不推进游标 | 取消，检查 mounted |
| bunny_task_sidebar.dart · tasks、主聊 spaces | 打开、搜索模式切换或操作触发 | 无周期 | 无周期 | 无周期 | 按操作 | 侧栏代次失效 |
| bunny_motion.dart 思考点、bunny_schedules.dart 列表 | 1320 ms、12 s | 仅挂载时 | 停 | 停 | 重新启用，列表读不重放修改 | 注销观察和定时器 |

本地文件已授权的轮次例外，350 ms 终态检查保留到授权释放。通知点击订阅随主聊销毁取消。详情首读必要时补最近 50 条，之后读增量。主聊 state 读最近历史，变更时合并已有分页；任务页返回去掉第二次显式 inbox。progress、task/inbox 和列表查询不等于 SQLite 写入。bunny-preview.mjs 的 taskInbox 会 flushPending、调用受时限的 sweep、查待办与报告；bunny-task-scheduler.mjs 用 SELECT 1 LIMIT 1 判断活动，过期待办、报告落库和已读标记仍按原逻辑处理。没有测 SQLite 实际写字节。

思考点原有 RepaintBoundary 保留。侧栏运行点 FadeTransition 的 ticker 随 TickerMode 静默，减少动画时释放。bunny_theme.dart 两处 BackdropFilter 没有自建刷新时钟，滚动合成代价 UNKNOWN，未删模糊或改变视觉。没有添加性能采样器。

## 模拟时钟

Flutter widget、本地合成响应。按挂载后稳定窗口计数，单次事件另列，延迟是模拟时钟上界，非 Android 到屏延迟。未列出的聊天轮询在空闲和覆盖窗口均为 0。

| 场景 | 基线 | 修改后 |
|---|---|---|
| 空闲 600 s | inbox 38 次，3.8/min | 23 次，2.3/min，减少 39.5%，首分钟仍 5 次 |
| 遮挡 60 s | progress 88、task 62/min | 均 0，详情揭盖 1 ms 内发起首读 |
| 后台 30 s ×10 | state 和 inbox 各 10 | 各 10，即各 2/min，恢复第一次 pump 发起 |
| 打开销毁 30 次，间隔 2 s | task 30/min | 30/min，销毁后额外读 0 |
| 1/2/4 个运行详情，60 s | 单个被遮挡仍读 | 只读可见页 62/min，隐藏页 0，峰值 1，切页 1 ms 内补查 |
| 1/2/4 个活动任务的主聊 | 原活动间隔 4 s | inbox 均 15/min，下一次采样显示审批按钮，≤4 s，state 0 |
| 慢尾读跨恢复 | 首读加尾读 2，无即时补读 | 共 3，峰值 1，释放后 ≤1 ms 补读；阻塞时销毁后续读 0 |
| 慢 inbox 跨恢复 | 首版回调覆盖补查 | 同接口峰值 1，释放后 ≤1 ms 新审批可见，旧卡不出现 |
| 稳态运行 | 原节奏 | 原 wiring 测试 progress 88/min、task 64/min，后台 0，静止详情重建 0 |

62 与 64 来自不同测试数据和时钟步长，不能互相比作优化。峰值针对同一轮询通道，state 与 inbox 可并行。单次恢复无固定每分钟频率。销毁后已发出的 Future 可能返回，测的是无新增请求和无 UI 异常。空闲时从外部新增任务到主聊自动发现最多可能等 30 s 加请求时延，原生通知独立运行，活动与未知旧协议均保留 4 s。

## 五分钟内的界面复验

固定亮度、相同网络与电源条件，在两个版本分别做同一流程。0–1 分钟停留空主聊，1–2 分钟用测试数据观察运行中任务与待批提示，2–3 分钟进入任务详情、滚动和返回，3–4 分钟切后台再回到前台，检查审批、通知和末条消息，最后 40 秒在设置导出脱敏诊断，重启前完成。只使用已有测试任务，不批准敏感操作。对照 requests、frameStages、uiProcessSamples、runtimeTrace.samples，查 UI/raster 超帧、CPU 增量和 RSS 趋势。帧率、耗电、温度、系统杀进程、实际 QEMU 启动和审批通知到屏延迟均 UNKNOWN。电量需另做等时长长测。

## 宿主、通知和 Ubuntu

对照同一官方 SHA 的 packages/local-runtime-v2/src/infra/scheduler/index.ts（restoreTimer、createTimer、stop），仅需执行的计划持有时钟，定时器 unref，停止时释放。移动端保留 SQLite、Android 唤醒和合并时钟，不为每个任务增加原生闹钟。

* bunny-wake-runtime.mjs 按种类记最早到期时间，单 timer、同类互斥，clock 不被模型占用阻塞，close 清空并等待在途操作。原 bunny-preview.mjs 在 2.5 s 后无条件每 10 s 重排，空计划 600 s 理论 60 次。改为 bunny-schedules.mjs 在启动查一次，只有可执行计划才按原 10 s 续排。用 tick 已读快照，外部调用前重排，末个任务退出最多一次收尾检查。新建、启用、编辑、回访改期后唤醒。模拟 600 s 无计划启动检查 1 次，继续空闲 0/min。显式唤醒、网络恢复、系统通知查询另计。
* BunnyNotifications.kt 首次 1 s，随后固定延迟 5 s。通知仍查待办和 wakeState，BunnyBackground.sync 负责系统计划。没有关闭原生提醒或降低频率。该路径仍会查询 SQLite，不能把上述数字解读为整个进程的唤醒次数。
* bunny-preview.mjs 只在任务路径连接 ubuntuSessions，终态释放。bunny-ubuntu-runtime.mjs 的 status 不启动 Guest。TaskBroker.java 在 run 路径按需 factory.open，运行中不参与空闲释放，120 s 空闲回收，有压力时检查 30 s 和传输/审批条件。Linux Preview 在原生桥入口先记异常调用再拒绝，三轮普通聊天、progress 和 inbox 的 Ubuntu 请求及模拟 QEMU 启动数均 0。没有实际启动 Android Worker 或测量设备进程。

## 回归命令

从仓库根执行。Flutter 3.47.9 离线解析，test_api 0.7.12 与仓库锁文件有差异，未提交本机锁文件和生成代码。Node v24.22.3 使用已有依赖和 Linux SQLite 探针。以下均为宿主测试，Flutter 96、Node 164、Linux Preview 两个脚本通过，各组失败 0、跳过 0。

```bash
export PATH=/workspace/flutter/bin:$PATH DSH_TEST_FONT_DIR=/workspace/fonts FLUTTER_SUPPRESS_ANALYTICS=true
(cd dsh-go/app; HOME=/workspace/fhome flutter test --no-pub --reporter expanded --concurrency=1 test/bots/bunny_performance_test.dart test/bots/bunny_poll_wiring_test.dart test/bots/bunny_poll_policy_test.dart test/bots/bunny_{tasks,schedules,notifications,motion,diagnostics}_test.dart test/bots/bunny_home_test.dart)
h=dsh-go/runtime/minimax-bot-host
m=dsh-go/tooling/android-node-probe
node --test --test-concurrency=2 $h/bunny-{background*,sched*,task*,workbench*}.test.mjs $m/test-bunny-{chief-runtime,continuity,permission-decisions}.mjs dsh-go/runtime/bunny-ubuntu/test/broker/*.test.mjs
cd $m; node test-bunny-store.mjs --preview /workspace/runtimeA3 /workspace/pin16 && for x in performance background; do python test-bunny-$x-preview.py /workspace/runtimeA3 /workspace/sqlite16/libmbot_sqlite_probe.so /workspace/repo/dsh-go/tooling/android-node-probe/build/sqlite-probe/wrapper.cjs || exit; done
```

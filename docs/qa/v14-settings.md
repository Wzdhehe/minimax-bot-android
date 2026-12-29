# V14 CodexB-settings 设置导航验收

## 迁移清单

基线 fix/v13-combined @ 20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff。开工时核对远端一致，fix/v14-settings 本地、远端均不存在。ARM64 Preview 走 lib/main.dart:38 的 BUNNY_PREVIEW → BunnyHome → _preferences (bunny_home.dart:1667) → BunnySlideRoute → bunny_preferences.dart。旧 DSH 设置未参与。下表短键均以 bunny.models. 为前缀，其他另注。

|旧分区和入口|新分区和路径|保留键|
|---|---|---|
|账号 · MiniMax 账号|顶部 MiniMax 账号|account|
|模型与服务 · 模型管理|模型与服务 → 模型管理|models|
|管理供应商|模型与服务 → 自定义供应商|providers|
|多媒体服务|模型与服务 → 多媒体服务|mmx|
|聊天偏好 · 语音输入|通用 → 语音输入|asr|
|交互式可视化|Bunny → 聊天偏好 → 交互式可视化|bunny.preferences.widgets|
|发送方式|Bunny → 聊天偏好 → 排队或立即发送|原 SegmentedButton|
|通知|系统与性能 → 后台与通知|notifications|
|主题|通用 → 外观|theme|
|智能体 · 自动归档|Bunny → 任务与执行 → 自动归档|archive|
|任务与执行|Bunny → 任务与执行，保留原执行参数|execution|
|记忆与工作账本|Bunny → 记忆与工作账本|notes|
|权限管理|Bunny → 权限与安全|permission|
|工具与能力|工具与扩展 → 更多工具|tools|
|Skydive / PTC|Bunny → 任务与执行 → 两个独立开关|bunny.preferences.skydive / ptc|
|设备与环境 · 插件|工具与扩展 → 插件与技能|pluginMarket|
|手机操控|工具与扩展 → 手机操控|phone|
|联网搜索|工具与扩展 → 联网搜索|searchBackend|
|内置浏览器|工具与扩展 → 内置浏览器|browser|
|Ubuntu|系统与性能 → 执行环境，直达 UbuntuPage|ubuntu|
|存储与数据 · 历史|系统与性能 → 存储管理 → 历史|history|
|回收站保留天数|系统与性能 → 存储管理 → 回收站|retention|
|清理缓存|系统与性能 → 存储管理 → 清理缓存|cache|
|诊断 · 性能采样|支持 → 诊断与反馈 → 性能采样|PerformanceTile|
|导出诊断日志|支持 → 诊断与反馈 → 导出诊断日志|diagnostics|
|关于 · 开源许可和版本|支持 → 关于 Bunny → 原许可页|licenses|

## 复现和改动

产品与测试提交 c51b32b2569c73da689d5ef671c4436a4ab601b8。根设置由 bunny_home.dart:1667 统一进入，沿用滑动路由、主题、卡片、原弹层和各目标页。账号名只取 Profiles.kt:129 的 authenticated 和 activeName，未登录、缺名或通道异常显示 MiniMax 账号。返回账号页上一级重新读取本地 status，不请求识别昵称。账号子页仍负责授权和取消。模型、MMX、语音和权限继续使用原处理器。仅 Android Preview 出现的四项仍按平台和编译条件显示。没有新增授权入口。

基线 bunny_preferences.dart:21–25、31–33、60–62、91–105。打开设置直接返回，不访问任何子页。预期隐藏数据零读取，实际每次请求 spaces.skydive、spaces.ptc、files.retention 各一次，还读取本地发送方式与归档天数，Android 额外请求版本。V14 在 initState 按路由分配读取，聊天读发送方式，任务读归档和两个开关，存储读保留天数，版本在点击关于时取。首屏仅账号行监听状态。任务页复用原执行页列表，偏好区在滚出时保留，PTC 和 Skydive 各自失败、各自重试。退出后忽略迟到响应，不新增轮询。原设置列表留在导航栈，返回不跳顶。

## 原测试迁移理由

- bunny_home_test 改为断言新供应商名称，滚到通用检查语音，进入任务页验证开关相互独立及 14 天归档，返回后进聊天偏好验证发送方式落盘。
- widgets/visual_test 多进出一级聊天偏好，保留关闭、持久化与退化显示断言。
- bunny_diagnostics_test 和 bunny_telemetry_test 先打开诊断与反馈，再验证原有导出和采样。未改 V8、V13、插件及账户断言。

## 离线验证

Linux x86_64，Flutter 3.47.9，Dart 3.13.7。磁盘空间不足时使用同基线稀疏工作树和内存盘测试副本，使用已有离线 package_config，核对 pubspec.lock 相同。工作目录 dsh-go/app。基线对比仅加入相同 navigation 夹具。合成账号、FakeBunnyClient、模拟通道，不连接手机或真实服务。

```bash
runSettingsTests() {
  flutter --no-version-check test --no-pub -r expanded --concurrency=2 --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true "$@"
}
runSettingsTests test/bots/bunny_v14_navigation_test.dart
runSettingsTests test/bots/bunny_{v13_profile,v8_wiring,v8_performance,settings,home,diagnostics,telemetry,execution,permission_panel,search_settings}_test.dart test/bots/widgets/visual_test.dart test/plugin_compat test/bots/bunny_v14_settings_test.dart
flutter --no-version-check test --no-pub -r expanded test/bots/bunny_v8_wiring_test.dart
dart analyze lib/bunny/{bunny_execution,bunny_preferences}.dart test/bots/bunny_v14*dart
```

- Preview 组合 171 项通过，命令墙钟 93.642 s，包括 V13 profile、V8 接线/性能、模型设置、执行、诊断、权限、搜索、图表、插件市场两入口、设备码取消与账号隔离等。V8 visits 记录 tasks/state/ubuntu/mmx 均为 0。额外关闭 Preview 定义的 V8 搜索隐藏分支 1 项通过，墙钟 37.578 s。非 Preview 测试不代表 Android 功能验证。
- 开发中组合运行时最后调整了账号返回的 mounted guard 写法并补了侧栏测试。最终文件独立跑 bunny_v14_settings_test.dart 6 项通过，墙钟 21.494 s，与组合有重叠，不累加。320×620、1.6 倍字、深色测试验证滚动位置、延迟返回、重新进入和零 Guest 调用。另测浅色英文、PTC 单独重试、权限选项与摘要、侧栏和顶部一致、取消授权后模拟 5 s 无后续请求。组合用例各自推进虚拟时钟，未汇总模拟时间。两份产品和两份新增测试定向分析无问题。
- 失败记录：早期工作盘空间不足，换内存盘。首轮组合 155 通过、10 失败，均因副本缺 tooling/bunny-widgets/examples.json，从基线补齐后重跑。新增账号用例一度发现取消后返回新名称不显示，原 setState 回调返回 Future，改成同步赋值并检查 mounted。初次分析信息项已清理。这些失败运行未计为通过。

## 同机导航对比

390×800，DPR 1，运行一次应用，预热两次打开和返回，再测五组，每组 30 个完整进出。每组模拟 27 秒，不包含预热。取 debugOnRebuildDirtyWidget 全树回调次数，包括首次构建、路由和背景页。宿主口径为 FakeBunnyClient 命令及 bunnyAccount 通道；不计本地偏好、Android 版本通道、日志和平台内部调用。计时为 Stopwatch 墙钟，包含 pumpAndSettle，受主机调度和 JIT 影响。

最终串行复测使用同一份夹具，先恢复基线两个产品文件，随后恢复被测提交。两次命令分别通过，含启动的墙钟为 20.662 s 和 17.366 s。

|每 30 次导航|固定基线|V14|
|---|---:|---:|
|隐藏读 Skydive / PTC / retention|30 / 30 / 30|0 / 0 / 0|
|本地账号 status|0|30|
|上述宿主调用中位及范围|90 [90,90]|30 [30,30]|
|构建回调中位及范围|56100 [56100,56100]|33660 [33660,33660]|
|五次墙钟 ms|3472, 2427, 2269, 1982, 1945|2427, 1847, 1651, 1512, 1355|
|中位及范围 ms|2269 [1945,3472]|1651 [1355,2427]|

构建回调下降 40%，统计的宿主调用减少三分之二。各组耗时随预热继续下降且范围重叠，不能据此断言手机加速幅度或换算为电量、系统唤醒、FPS。没有构建 APK、运行生产 CI 或接入真实账号。Android ARM64 待主控验证原生版本、系统通知设置返回、真实账号切换和大字布局，确认仅打开设置不启动 Guest，执行环境直达 A 组 UbuntuPage。无需新接线，合入时保留现有构造器和平台门控。

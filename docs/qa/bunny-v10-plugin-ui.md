# Bunny V10 A · 插件界面与使用路径

共同基线为 `origin/fix/v9-combined` 的 `791224f554525fff338b983773f8dfc81bd44954`，独立分支 `fix/v10-plugin-ui`。仅 Android Preview。未重放 V8、V9 补丁。

## 入口与合并

- 侧栏 `bunny.drawer.plugins` → `BunnyHome._openPlugins` → `mobileMarket(MobileAdmin(_taskCall))` → `BunnyMarketPage`。实际四页依次是发现、MobileSkills、MobileMcpPage 和 plugin_compat 下的 BunnyPluginsPage。旧的 _Skills 是兼容回退，Android 走 MobileSkills。
- 基线设置「设备」→「手机操控」里的 BunnyPluginsPage(embedded: true) 定义在 bunny_phone.dart，只管理 Phone Use。其下的手机操控组件也不管理市场。保留原路由和所有开关。
- 主控合并 A 后，在仓库根执行下列命令一次。补丁只给 Android Preview 设置的设备组增加同级市场入口，经已有 open 和 home._taskCall 打开同一市场。沿用已有本地化与返回栈。若联合树已有同等入口，请保留一个并核对测试 key。未应用补丁的分支只有侧栏可进入市场。

```sh
git apply --check docs/qa/v10-plugin-ui-wiring.patch
git apply docs/qa/v10-plugin-ui-wiring.patch
cd dsh-go/app
flutter test --no-pub -r expanded --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true test/plugin_compat/v10_plugin_entry_test.dart test/bots/bunny_v8_wiring_test.dart
```

## 产品行为和边界

|页面|变化与证据|
|---|---|
|发现|保留搜索、标签、已加载页与滚动位置，离开时取消防抖并使旧请求失效。缓存可读，无缓存失败可点重试。安装前读取详情，明确未登录时禁用下载。更新保留变更确认，已安装可直达管理。|
|Skills|按需构建卡片，说明完整换行，窄屏把开关和删除移到下方。父插件停用时保持限制。点开技能才读正文，退出详情不重读整表。|
|连接器|分开显示停用、待配置、待 OAuth 授权与调用仍需审批。插件绑定同时比对 id、plugin、revision、url、transport。无效旧绑定不提供登录和刷新入口。保留清除和撤销。页面销毁后不继续查询来源，页面被覆盖时不在恢复事件中刷新。|
|已安装|去掉内嵌的第二个标题栏，独立页面仍有标题。显示来源、版本、启停、能力限制和各服务器的配置状态。无远程能力的混合插件可使用 Skills，不能点连接。管理操作中防重复提交，失败时清除过时控制项并允许刷新。|

四页采用 16 dp 列表边距、独立卡片间 8 dp。写入期间暂停切换，普通读取允许退出。回到发现时，变更后使用已保存的目录页和宿主 versions、list 重新核对，保留游标顺序，不自行比较版本。缓存缺失时显示待刷新，手动重试。未新增常驻轮询、外部服务、凭据或权限。未改市场存储、MCP 传输、账号、工具发布、权限或 CI。

## 验证与复跑

Linux Flutter 3.47.9，离线已有包配置，test_api 实际 0.7.12，锁文件 0.7.14。未改锁文件，需由主控用锁定环境再验。合成宿主、内存设置、模拟 MethodChannel、虚拟时钟。入口补丁在独立临时基线副本叠加 A 组源码与测试后应用。

```sh
cd dsh-go/app
flutter test --no-pub -r expanded --concurrency=2 test/plugin_compat test/bots/bunny_skill_market_test.dart test/bots/bunny_v9_render_idle_test.dart
dart analyze lib/bunny/plugin_compat/{market_page,plugins_page,market_compatibility,mobile_pages,mcp_page}.dart test/plugin_compat/v10*dart
```

- 通过：最终插件、搜索分页和 V9 静帧联合回归 68/68。V9 主聊和隐藏页各 600 次采样均为 0 帧请求。
- 通过：临时树应用补丁后，Android Preview 两个入口与 V8 搜索回归 3/3。五个界面文件和两个新增测试文件定向静态分析无问题。
- 中间失败：首次技能间距用例错误地选中了同一卡片里按钮的 Material。改为逐卡定位最外层 Material，与已有 V7 测量方法一致，断言仍为 8 dp。

基线插件及市场原有测试 45/45 通过。新增用例先在基线上复现滚动复位、隐藏页继续搜索、迟到详情弹窗、无显式重试、说明截断和确认框下持续动画。初次改动中曾将原有 8 dp 改为 10 dp，旧回归失败后恢复 8 dp。未降低原有断言。入口测试按系统返回事件验证回退。

|同一千条合成目录，滚到 1200 并往返 Skills 三次|V9 基线|V10 A|
|---|---:|---:|
|发现非缓存 page 调用总数|4|1|
|返回位置（逻辑像素）|0|1200|
|稳定后 600 × 100 ms 主动请求帧|0|0|
|静置期间新增非缓存 page 调用|0|0|

沿用 V9 scheduleFrame 去重计数口径。请求数专指模拟目录读取，排除本地缓存和技能列表。这里没有测 GPU、真实网络、能耗或物理帧率。新测试还覆盖离线失败恢复、登录状态变化、取消安装、更新确认和取消、启停卸载、MCP 绑定错配、双击、离开与销毁、亮暗色长中文。

## 未运行、阻塞与小米 14 纯界面验收

未运行真机、APK 构建、真实账号、网络下载、付费模型、原生 OAuth 或权限授权。没有验证其他组的存储、工具发布和撤销。真实在线操作依赖主控联合验收。宿主未提供远程健康探测或工具已发布凭证，已配置不代表服务可达。市场详情不含插件内每个 Skill 的实际启用状态，应在 Skills 核对。账号状态未知时保留原宿主校验，不猜测登录。正在执行的请求不做传输层取消，离开后丢弃失效回包。滚动位置按当前市场路由保留，关闭整个市场后不持久化。

1. 使用主控提供的 Preview 和合成数据，浅色、深色分别检查默认字号与最大字号。侧栏进插件，返回后从设置设备组进入，确认四个标签一致，手机操控仍可独立进入。
2. 在发现页搜索长中文，加载第二页并下滚。往返 Skills 三次，确认搜索和位置保留。快速输入后立即切换，确认没有迟到弹窗。断网检查缓存及重试。
3. 查看未登录详情、取消安装、取消升级、返回技能详情。确认没有重复标题、文字遮挡和意外授权。用预置混合能力、停用、待授权记录检查状态。不要连接真实服务或修改系统权限。
4. 离开页面后再前后台切换，确认无弹窗和反复刷新。真机滚动流畅度及后台功耗另测。

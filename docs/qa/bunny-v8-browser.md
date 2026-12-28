# Bunny V8 聊天内浏览器验收

基线 `feat/t-plugins@5b689a6d33822f68937e7d362a96e9d36371954e`。独立分支 `fix/v8-browser`。第一阶段 `c57086c77c2b3ed9633f5fd5d0ec246e9bdcc01a`。沿用已合入的 V7 搜索和投递接线。

## 复现与实现

V7 的 `BrowserPage.kt` 同时限制了 CSP（media-src none）、代理 MIME、请求头与返回状态。只允许静态资源，分段响应被当成普通响应，纯播放器也可能触发空白页判断。旧版本在本次 HTTPS 夹具中未达到 readyState 2，工具枚举测试也失败。V7 的 CSS 课程仅作为静态交互回归保留。

1. `dsh-go/tooling/android-node-probe/bunny-browser.mjs` 定义 play、pause，仅接受 inspect 返回的视频 ref。主聊与任务继续经过 bunny-actions 的工具目录、技能和高风险审批，走模型 FD 与 NativeModelBroker，到 Android 的 BunnyBrowser.command。浏览器禁用或权限变更仍由宿主复核。未改变意图识别、搜索兜底或系统提示词。
2. `dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/` 下的 BrowserLease、BunnyBrowser 绑定问题、目标、唯一授权、任务和租约。BrowserPage.fetch 与 BrowserMedia 只允许同站公开视频 MP4/WebM，保留 DNS、公网 HTTPS、每跳校验、下载拦截和取消。只转发规范化单段正向 Range，校验 206、Content-Range、内容编码、范围和实际字节数。拒绝多段、后缀段、Range 被忽略、范围越界及不匹配的响应。单段至多 2 MiB，总文件上限 16 MiB，子资源共用每文档 128 跳和 16 MiB 预算。未提供大文件流式代理。
3. `dsh-go/app/android/app/src/bunny/assets/bunny-browser.js` 仅识别可见且有原生控件的同源视频。执行前再次验证 DOM、来源和引用。链接只用于本页校验，不向模型返回媒体源。状态包含 currentTime、duration、paused、ended、readyState、error。play 是请求，后续检查才能确认播放。没有 seek、改进度或完课接口。用户手势策略保留，拒播时 user_gesture_required 交人点击。
4. `dsh-go/app/lib/bunny/bunny_browser.dart` 在审批、取消和交还间核对任务、页面实例和主机。原生再次检查开关、前台、实际 WebView 地址及最终提交地址。手动接管使旧票据、截图和引用失效，交还后先 inspect。敏感字段、验证码图及支付控件触发人工模式。手动控制沿用匿名网络隔离，不能把真实登录凭据或登录态交给模型。敏感页面检测有覆盖边界，未实现通用身份验证。
5. 切后台、移出最后一个页面槽、接管和销毁时请求暂停媒体。后台取消网络，沿用两分钟回收。关闭页面、停止加载、停止任务分别沿用独立入口。导航和渲染退出保留 V7 文档代次与旧回调隔离。新增 BrowserRetirement 在主线程清理之前作废排队请求和截图，重复退役不会由旧回调重新启用。进程重建不恢复旧 WebView 或票据。

## 兼容与限制

保持系统 WebView UA、宽视口和概览。页面脚本、iframe、表单、任意下载、文件访问、混合内容和 DOM storage 均未放开。JS 仅用于宿主受限命令，无新增原生桥。禁用第三方 Cookie，匿名代理不转发 Cookie 或授权头。允许同源媒体，未开放跨域 CDN、MSE、HLS、DRM、直播或付费播放。对脚本依赖页面、扫码与账号操作保留人工处理限制。

百度旧版可能取决于服务器针对 WebView 的响应和脚本依赖。B 站的脚本外壳与跨站媒体无法保证可用。政府网站应按域名解析、直连、证书、超时、HTTP、429、站点格式不支持、跳转受限、空壳及部分资源失败区分。旧标题配新正文的回归通过提交地址和文档代次检查防护。这些站点均未在线验收，无法归因为单一原因。

## 主控接线

[账号失效补丁](v8-browser-wiring.patch) 未直接修改共享账号模块。运行时销毁已调用 BunnyBrowser.retire，但 Profiles.switch 在两个有效账号间切换不保证触发目录变化或重启。补丁由 Profiles.invalidate 发出无参信号，在浏览器注册时绑定到 retire。只同步撤销票据并排队清理，不读取凭据。主控按本分支版本检查并单独合入，未合入时仍存在切号后旧页保留风险。临时树联测用两个合成有效账号验证旧票据失效和迟到清理，不触发网络。没有重复应用 V7 补丁。

## 分层复现

在仓库根目录执行。使用 Node 24 和仓库依赖，预先生成插件模块。Flutter 使用离线缓存 test_api 0.7.12，仓库锁定 0.7.14 未修改。JVM 复用 test-native-model-broker.sh 的 KOTLINC、MBOT_NATIVE_DEPS、MBOT_ANDROID_JAR（API 35），FLUTTER_EMBEDDING 指向当前 SDK 引擎对应的 embedding JAR。视频夹具需要 Python Playwright、Chromium、ffmpeg、OpenSSL 和 NSS certutil。

```bash
P=dsh-go/tooling/android-node-probe
node --test "$P"/test-bunny-{browser*,dispatch-browser,permission*,web-v7,tools}.mjs
python3 "$P/test-bunny-browser-dom.py"
python3 "$P/test-bunny-browser-video.py"
python3 "$P/test-bunny-browser-jvm.py"
python3 "$P/test-bunny-browser-jvm.py" --wiring
(cd dsh-go/app && dart analyze lib/bunny/bunny_browser.dart test/bots/bunny_browser_test.dart)
(cd dsh-go/app && flutter test --no-pub --concurrency=1 test/bots/bunny_browser_test.dart)
```

Linux Preview 使用 `node test-bunny-store.mjs --preview "$BUNDLE" "$SOURCE"` 生成本轮宿主产物。分别运行 test-bunny-main-browser-preview.py、test-bunny-dispatch-browser-preview.py，依次传入产物目录、本地 SQLite FD addon 和 wrapper。旧夹具仍以纯文本结束主聊，V7 的 send_to_user 投递契约使其超时。更新两份浏览器专属模拟响应，保留原有回执、审批、调用顺序和诊断脱敏断言。

| 项目 | 结果与证据范围 |
|---|---|
| Node 工具与审批 | 47 通过。三种权限模式均核对 play/pause 目标、撤权后零调用、禁用浏览器和关闭 |
| Flutter | 静态分析无问题，16 通过，覆盖审批、手动切页、任务变更、停止与关闭 |
| JVM | 本分支 153 通过，临时接线树 154 通过，两次配套 Node 各 64 通过。含 Range、预算、旧票据、重复开关、跨任务和账号切换模拟 |
| Chromium | 原有 DOM 16 组通过。独立 HTTPS 课程用自制 2 秒 VP8 WebM 和全静音音轨，临时 NSS 仅信任夹具证书。验证 Range、选章、播放、暂停、进度、自然结束、下一章、404、私密页、无手势拒播、实际指针点击、交还、暂停与关闭。核对 playing、timeupdate、pause、ended 事件和播放器属性 |
| Linux Preview | 主聊与派工两条通过，模型和浏览器传输为模拟 |

各层结果不能相加作为端到端成功次数。Chromium 加载产品 CSP 与命令资产，通过回环 HTTPS 直连夹具，未经过 Android 公网代理。生产不放行 localhost。JVM 验证范围策略及宿主编译，没有运行设备 WebView。未构建 APK，未使用真实账号或付费模型。小米 14 视频解码、Range 头传递、手势策略、能耗、进程重建和复杂站点兼容性均为 UNKNOWN。

## 小米 14 纯界面验收

1. 使用主控提供的测试版本，在已授权的公网 HTTPS 测试域名部署无凭据课程和短视频，使用同站链接、正确 MIME 和单段 Range。仅通过聊天要求 Bunny 打开课程并选第一章。确认无新增侧栏。
2. 依次使用默认、自动、完全权限。检查播放器目标和授权，默认拒绝一次后应无播放。禁用浏览器后再试，确认不会自行打开。
3. 同意播放。若出现手势提示，在卡片接管全屏、手点播放、观察进度并交还。确认重新检查后再暂停、播放、等自然结束并点下一章。禁止用真实学习账号或校验页面。
4. 用模拟密码框、验证码和支付控件检查人工接管，不填真实信息。换页、切任务、撤权后原审批和引用应无法执行。账号接线合入后另测两个测试身份切换。
5. 断网重试、快速前进后退、停止加载、切后台再恢复、关闭页面再开，确认地址与正文一致，关闭后无继续播放且任务未被停止。后台超过两分钟或系统回收后重进，旧页面不得复活。只记录分类和现象。

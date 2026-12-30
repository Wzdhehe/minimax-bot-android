# V16 · CodexC · 浏览器审批唤醒与输入局部更新

## 范围和来源

- 分支 `fix/v16-ui`。产品对照及核对时的 `origin/fix/v15-combined` 均为 `2335517184bbb50ae05b49c20772f4c023c64792`。产品被测提交 `41b83eda34a651865adf76dd7425a16063965f23`，tree `0e5af234201bdbc646b5b0dc10f1c0e817fca9ce`。后续仅交接文档。
- 单独 fetch `refs/heads/qa/v16-flutter`，核对 FETCH_HEAD 为 `c9efb254833c49c41717245ce1cc1530f6966666`。独立 detached 工作树只读对照 `docs/research/v16-flutter/{HANDOFF,01-CALLCHAIN,04-ATTRIBUTION,05-BACKGROUND-QUESTIONS}.md`、原始日志、计数及工具。无 QA 合并。
- Flutter 路径从 `dsh-go/app/lib/main.dart:38` 的 Preview 分支进入 BunnyHome。两个 define 均开。Android 侧 `bot/BunnyBrowser.kt:170–171,267–283` 暴露队首和轮次，occupied 不签发授权。Node `bunny-preview.mjs:2010–2015` 调用 `bunny-task-events.mjs:714–751` 投影有序请求。只读这些入口。以下 Dart 行号相对 `dsh-go/app/lib/bunny`。
- Linux x64，Flutter 3.47.7 abaf9c5237、Dart 3.13.5、Node 24.22.3、本地 Noto Sans CJK。仅合成数据、Flutter test binding、模拟宿主。没有 ARM64 真机、Android WebView、软键盘或能耗实测。

## 缺陷与验证

1. 旧 `bunny_home.dart:1509–1512` 在每次非空响应都 setState。基线新增测试中一次等价响应后队列 widget 已换实例。现 `bunny_inbox_view.dart:5–69` 显式投影任务来源、标题及回退、状态、版本、权限动作/风险/deviceVersion、两层截止、步骤/多选/选项及描述等。嵌套列表按值冻结、顺序敏感，不比较闭包或散列。每轮只保留本页最新投影。主聊 `bunny_home.dart:1546–1559,1577` 总替换操作数据，只有差异触发页面更新。本地移除同步投影。退避、arrival、报告签名、派发与失败重试仍走原路径。相同 ID 变更选项旧卡曾带着原自填答案，现两处卡片用不输出内容的语义 key 重建，等价项仍保留答案。
2. `bunny_permission_panel.dart:155–210,229–255` 复用最近有效截止的一次性 timer 和 resumed 时的墙钟复核。`bunny_task_controls.dart:66–103` 仍有单卡到期校验。背景折叠前后编辑器同层同槽。展开时绑定所选项，防止到期直接把下一项放在原操作位置。首次红测确实看到第二项自动呈现。回归先给 30s 截止，再缩至 600ms，真实等待至截止后 30ms，推进模拟时间 650ms，验证先收起、再次点开、再手动收起。无按秒刷新。
3. `bunny_browser.dart:30–46`、`bunny_home.dart:942,994–1009,1033,4119–4124`。旧 owner 连续为空时只有 queue 通知。模拟首次 occupied、同队首新 revision、队首换成本任务或队列清空。旧首个场景只尝试一次，现两次尝试、一份 permission 回执。只唤起原 _dispatchPending，前台、手动接管、当前请求、授权与原生独占校验仍由既有实现负责。版本化异主任务折叠不依赖卡片挂载，老宿主未带 version 时保留原控件派发。
4. `bunny_home.dart:435–443,3852,3894` 和 `bunny_main_steering.dart:83–102`。原控制器仍负责输入法、选择与编辑。仅文本变化触发溢出测量，发送与引导观察去空白后的空/非空变化。测试中组合区、选择、换行及粘贴形态的 editing value 均保留，编辑窗口宿主请求 0，浏览器卡 State 未替换。该证据不涉及真实平台视图挂载。
5. 专项文件 `dsh-go/app/test/bots/bunny_v16_ui_test.dart:35,74,90,131,169,203`。报告用实际 taskReport 的 reportKey、taskId、title、state、createdAtMs 五字段，验证相同请求但报告签名变化后出现导航卡且草稿仍在。11 次字段/顺序/移除变化逐次换页，紧随的 11 次等价响应均未换页。覆盖、后台、交还、迟到撤销、停止与长历史另由原套件验证。

## 同机差分

每项预热 1 轮后 5 轮，seed 20261230。单位为每轮总数，单值表示两侧一致或五次相同，箭头为前→后，波动列为中位数[最小–最大]。整页为 BunnyHome 构建，构建为所有被监听 widget，绘制为 debugOnProfilePaint 观察到的 paintChild 调用，帧为测试绑定的请求。读为模拟客户端调用。唤醒为 Dart 计时器回调。均不能换算手机 FPS、系统唤醒、GPU 工作或功耗。

|场景和模拟时长|读|整页|构建|绘制|帧请求|唤醒|优化后唤醒分类|
|---|---:|---:|---:|---:|---:|---:|---|
|idle_main_600s|23|0|0|0|0|23|polling23|
|main_browser_approval_60s|15|14→2|8077→1175|4336→822|59|136|cursor121 polling15|
|main_browser_approval_60s_unfocused|15|14→2|8077→1175|4336→822|15→3|16|cursor1 polling15|
|main_browser_approval_60s_covered|15|14→2|8053→1151|0|15→3|15|polling15|
|main_browser_approval_60s_background|0|0|0|0|0|121|cursor121|
|main_browser_approval_20s_dispose|5|4→2|2327→1175|1406→822|19|46[46–47]→46|cursor41 polling5|
|busy_main_typing_20|34|0|1640→1032|5838|40|130|other20 animation16 cursor60 polling34|
|busy_main_idle_nofocus_20s|34|0|80|128|21|50|animation16 polling34|
|busy_main_idle_focus_20s|34|0|85|364|20|92|animation16 other1 cursor41 polling34|
|keyboard_inset_20s|34|2|1049|966|22|92|animation16 other1 cursor41 polling34|
|history_paged_600_24|2|1|858|367|2|1|polling1|
|task_detail_running_60s|61|0|240|6988|61|107|animation46 polling61|

- QA 在模拟 8s 后注入两项，60s 里 15 次收件箱调用，有效加入一次，随后输入区高度同步一次，另 12 次等价非空快照触发整页构建 0 次。此路径回退整页刷新 0 次。两侧 59 次帧请求均为光标 57、高度 1、其它 1。覆盖时仍跟踪请求，未新增轮询。退后台 121 次光标回调仍在，未借取消焦点改数。销毁后稳定窗口 timer、唤醒、帧请求、读均为 0。
- 20 次忙碌编辑仍有 progress 29 次和 inbox 5 次，与同长无输入对照相同。最终保留输入-20、焦点、引导与停止。减少了按钮构建，绘制与帧请求没有下降。历史分页、任务详情为未改对照。
- PASS 双侧 QA 各 13 项，包括 12 场景各 5 个有效样本和 25 项背景提问检查，原断言未改。60 对样本逐轮核对 reads 与 extras 相同。两次测试输出的套件墙钟 54s / 53s，不含冷编译；产品侧含工具启动和编译总计 150.58s。BASELINE 精确替换为各自 SHA，appMatchesBaseline 均为 true，工作树均无额外项。
- PASS 静态分析 0 error、0 warning，审批面板保留 9 条 info（大括号及字符串插值）。FAIL 初始三条行为红测及过期误切卡片均已单列记录，不计为基线成功。
- PASS 被测提交下 13 个原有及新增测试文件合计 171 项，含本组 7 项。套件输出 231s，含启动墙钟 247.29s。覆盖空闲退避、覆盖/返回、接管交还、后台过期恢复、停止、万条混合消息滚动和离屏定位。V9 独立计数见包内 evidence/render.txt。静态浏览器 600 次 pump 的请求/构建/绘制均 0，万条历史 10 次跳动录得请求 11、构建 4950、绘制 1370。仅作回归记录，不声称改善滑动帧率。
- BLOCKED GitHub HTTPS 推送身份验证失败，未见远端同名分支。使用校验过的增量包交付。

## 复跑

在产品基线与产品提交各用干净独立工作树。QA 工具只复制到临时目录。设置 PUB_CACHE 指向本地缓存、DSH_TEST_FONT_DIR 指向 NotoSansCJK 的 Regular、Bold、Light 三个 ttc 文件所在目录。以下在产品根目录执行，QA 指向已核对的只读 QA 工作树，PACK 指向解压目录。

```bash
R=$(mktemp -d)
cp -R "$QA/dsh-go/tooling/bunny-reliability/v16-flutter" "$R/tool"
patch -d "$R/tool" -p1 < "$PACK/evidence/counters.diff"
sed -i "s/2335517184bbb50ae05b49c20772f4c023c64792/$(git rev-parse HEAD)/g" "$R/tool/run.mjs"
node "$R/tool/run.mjs" --root "$PWD" --out "$R/out" --flutter-bin "$(command -v flutter)" \
  --pub-cache "$PUB_CACHE" --font-dir "$DSH_TEST_FONT_DIR" --warmup 1 --repeats 5 --seed 20261230
cd dsh-go/app
flutter --no-version-check test --no-pub -r expanded --concurrency=1 \
  --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true \
  test/bots/bunny_{v16_ui,poll_wiring,v9_render_idle,foreground,permission_panel,browser,v15_work,execution,tasks,home_state,home,scrolling,chat_interactions}_test.dart
dart analyze lib/bunny/bunny_{browser,home,main_steering,permission_panel,inbox_view}.dart test/bots/bunny_v16_ui_test.dart
```

- BLOCKED 原始 `flutter --no-version-check pub get --offline --enforce-lockfile`。本机 SDK 固定 test_api 0.7.12，仓库锁 0.7.14。两端均用同一份已有的 .dart_tool 配置执行 --no-pub。逐项核对 package_graph 与锁文件，156 个依赖仅 test_api 版本不同。未写入锁文件。复现此环境需先准备相同的本地解析配置。若无现有配置，可在另外的临时 app 副本离线解析后仅拷回 .dart_tool/package_config.json、package_graph.json 和 version。匹配锁的 SDK 需另行复跑。
- 临时 counters.diff 仅增加上述解析回退及绘制/整页计数，不改测试断言。产物 evidence/{base,after}.json 含每轮分类和检查字段。未把 SDK、缓存、用户数据或 QA 分支提交带入产品。
- NOT_RUN 真机、真实 WebView、实际 IME/剪贴板、系统调度及电量。模拟客户端调用次数不覆盖 Android 原生通道的所有调用。独立 V14 reference 未跑，唯一产品对照为 V15 固定基线。

## 主控接线

合并保留 home 中 part、监听器注册与释放、请求快照及卡片 key，连同新增 bunny_inbox_view.dart。B 组继续负责归属与迟到校验，若替换任务请求列表需同步刷新投影，若扩展权限投影需增加对应字段。浏览器无需新协议。主控负责任务详情另行接线，保留已有自动派发、最近截止和恢复复查。建议在 ARM64 上对快速大幅滑动、真实浏览器焦点、键盘组合输入及退后台回前台做 profile trace。

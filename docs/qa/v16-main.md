# V16 B · 主聊历史合并与索引复用

- 固定基线 origin/fix/v15-combined @ 2335517184bbb50ae05b49c20772f4c023c64792。独立分支 fix/v16-main，产品与测试 SHA e9cd565282f626cadb2fc9e27408958654178af7。后续仅交接文档。
- 单独 fetch refs/heads/qa/v16-dsh，核实 FETCH_HEAD 8bb6e3e6cb8da41ef7081b431edef93f5b59c823。独立 detached 工作树读 docs/research/v16-dsh/{HANDOFF,CALL_CHAIN,SCENARIOS,SUMMARY}.md、raw 和工具。无合并。其 run.mjs 的 --root 指向本组工作树，seed 20261230，warmup 1，repeats 5，16 场景。工具是 JS 镜像加真实 store 投影，不执行 Flutter，也不接受产品 SHA 参数。下列产品对照直接从上述两个 Git 提交取代码。
- Android ARM64 Preview 路径见 dsh-go/tooling/bunny-arm64/README.md:77、app/lib/main.dart:38、app/lib/app.dart:43。BUNNY_PREVIEW 进入 BunnyHome。测试同时传 V10_WIRING=true，未发现 lib 内另一个由此开关选择的主聊。未改旧 DSH、权限、浏览器、输入框、依赖或构建。

## 行为证据

以下 Flutter 路径相对 dsh-go/app/lib/bunny，Preview 路径相对 dsh-go/tooling/android-node-probe。夹具使用模拟客户端驱动真实 BunnyHome，另有独立 Linux Preview 进程、SQLite、FD 和本地模拟响应。两者并非 Android 端到端。

1. 基线 bunny_home.dart:1155–1215 先合并尾窗，:1472 后从 inbox 获知会话变化。用相同 main、不同 owner、旧 m0 m1、新 m1 复现残留 m0。真实 Preview 反证了“换号必换会话”。bunny-preview.mjs:993 的 mainView.sessionId 与 runtime/minimax-bot-host/bunny-store-session.mjs:157–183 读设备本地主聊，A 轮换代次、换 B、回 A，正文 ID 及 session 均不变。Android accounts/AccountBroker.kt:57–60 给出 local 或 profile 身份及版本，Profiles.kt:38,52 的代次会轮换。未改共享历史策略，也没执行删除。
2. bunny-preview.mjs:1162–1190,2017–2036 在 state/history/inbox 加可选 mainSessionId、historyScope、historyEpoch，在 history 回显 before。开始和返回比对代次，作用域和代次均只发摘要，不可用于授权。active.historyEpoch 来自轮次初始归属，progress 不新增 Binder 查询。bunny_home.dart:1141–1212,1271,1565,1636–1651 分开处理会话、身份和代次。代次切换废弃旧请求与运行态，同身份保留输入。换身份或会话清本地草稿、选择、引用、未读、历史索引和引导重试。引用索引按会话和身份分键，不把未知归属的旧键复制给新账号。旧 state 被新 inbox 淘汰，迟到 inbox 不覆盖新 state。额外红测发现旧轮次尚未结束时引导按钮重新出现，现仅跟踪其结束，不投影旧引导、活动及实时草稿。
3. 基线 :588–605,1360–1378 定位请求 page3 收到回显 page2 曾直接推进到 page1。现 :569–612,1214–1235,1294,1526 检查回显、归属、ID 有效性和游标环，格式异常同游标再读一次，持续异常不提交错误页。允许过滤产生空页和不连续 ID，保留定位及桥接上限。真实 store 过滤角色、kind 及空文本，不能用数字差判断漏行。没有观察到 SQLite 自发乱序。旧宿主无回显时，合法游标配错误内容、同窗不可见漏行仍无法证明。桥接无交集仍只展示可验证的新连续窗口，最多 20 页、600 行，可向前加载，不把断开的两段直接拼接。
4. 基线 :1202–1254 每次重建列表及两次索引遍历。bunny_chat_rows.dart:6–80,350 和 bunny_home.dart:1342–1412 按 ID 验证连续后缀，递归比较 JSON，含附件、审批、引导和时间，Map 键序无关。无变化重用，追加只维护新行的分组、位置、审批分区和提交集合。仅进度计数变化且其余状态相同时跳过主聊重建。真实内容变化照常更新，显式刷新仍保留加载状态。bunny_timeline.dart:160 对更正和不规则窗口走回退。千行后追加 5 次再只返回第 1001、1003、1004 号行，旧合并丢一行，实测 1004，现 1005 且 1003 更正生效。空过滤窗不当作清空命令。旧 mergeBunnyLatest 留给差分，无双跑。
5. 基线 :1416 每次进度递增附带 inbox。现 :1583 保留 state 以发现正文、附件和终态，复用现有独立 inbox 定时与报告签名更新，终态、换轮、恢复和新归属仍刷新。未改变 C 的请求列表 setState 或展示策略。浏览器期间另一个任务的问题保持折叠见 bunny_v15_work_test.dart。未验证手机上其他应用焦点。

## 同机对照

Linux x86_64，Flutter 3.47.9、Dart 3.13.7、Node v24.22.3、Python 3.12.14。离线稀疏工作树在临时目录补齐未变源码和资源，覆盖固定基线到被测提交的差异。Flutter 本地 SDK 离线解析 test_api 0.7.12（锁中 0.7.14），仅临时副本变化。仓库锁未改。

bunny_v16_cost_test.dart 先加载 90 行，再每 355 ms 模拟增长 1 次，5 次共 1775 ms，返回 30 行。两种场景各预热一轮后五轮。下表为每轮中位，所有计数最小值和最大值均等于中位。统计三个接口的紧凑 JSON 响应 UTF-8 字节，不计 HTTP 头、请求体。两版本使用完全相同旧协议夹具。新宿主另有归属字段成本，例如 64 位十六进制 active.historyEpoch 每次约增加 82 B，不能据此宣称实际流量下降。

|工况|progress / state / inbox|字节|主聊 build|列表复用 / 替换|替换结果引用数|全量建索引 / 增量追加行|
|---|---|---:|---:|---:|---:|---:|
|V15 相同|5 / 5 / 5|12875|5|0 / 5|450|5 / 0|
|V16 相同|5 / 5 / 0|12500|0|5 / 0|0|0 / 0|
|V15 逐条追加|5 / 5 / 5|12875|5|0 / 5|465|5 / 0|
|V16 逐条追加|5 / 5 / 0|12500|5|5 / 0|0|0 / 5|

请求、字节、build、列表身份与替换引用数为实测。索引成本按命中分支和实测行数推导，不是分配采样。旧时间与分区索引分别扫描一次，共 900 / 930 行次。新路径每轮 150 次尾窗成员检查，比较重叠 150 / 145 行的语义，追加 0 / 5 行，两个场景快速路径均 5、回退均 0。千行夹具另有 5 次追加命中和 2 次回退（部分更正、空窗）。仍要解码状态和转换 150 个入站行，深比较依赖内容大小。冷启动、历史前插及更正可全量重建。未测手机 FPS、功耗和系统唤醒。

## 验收和复跑

- PASS。Flutter 17 个文件共 167 项，末次墙钟 121.981 s（含临时组装和编译）。测试含同 ID 嵌套更正、跨日、旧页后追加、无交集、筛空、游标重试、切号、迟到 state/inbox/locate、未读、引导撤回、审批、断线、浏览器和静置。V15 基线先用新增夹具复现四个失败，未计入通过数。旧协议 90 行整窗复现 30775 B / 15 请求，新路径 30400 B / 10 请求，和上表的 30 行窗分开。
- PASS。Linux Preview 7 个 probe 专项脚本及插件 owner 脚本，13 条 PASS 输出，末次合计墙钟 54.144 s。使用本地已有依赖与 FD 夹具。v16-main 真实读写 SQLite、启动新进程，验证共享历史、换号和运行中轮次的旧代次。Flutter 和 Node 分别测量。
- FAIL。原 test-bunny-preview.py:908,262 等待首轮普通文本响应，20 × 50 ms 后 terminal 仍为 null，期望 completed。V15 固定提交和本组代码均失败。另见 v15-orchestration.md 和 v15-permissions.md。未改等待和原断言。该入口后续阶段 NOT_RUN。
- NOT_RUN。全仓套件、Android ARM64 构建、真机、真实账号与付费模型。没有把测试计数换算成掉帧或节电。

Bash 复跑。基线对照在独立基线副本仅复制两个新增 Dart 测试，执行 cost 文件。下列 SRC 指向项目锁定的上游本地源码，LIB、WRAPPER 指向 Linux sqlite probe 的 libmbot_sqlite_probe.so 和 sqlite-probe/wrapper.cjs。按 V15 验收先准备依赖、字体及插件生成物。

```bash
(cd dsh-go/app && flutter test --no-pub --concurrency=3 -r expanded --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true test/bots/bunny_{v16_main,v16_cost,history,history_hub,home,home_state,timeline,chat_interactions,scrolling,poll_policy,poll_wiring,v15_work,v9_idle,v9_render_idle,performance,v8_performance,permission_panel}_test.dart)
node "$QA/dsh-go/tooling/bunny-reliability/v16-dsh/run.mjs" --root "$PWD" --seed 20261230 --warmup 1 --repeats 5 --out /tmp/v16-qa.json
cd dsh-go/tooling/android-node-probe
OUT=$(mktemp -d)
node test-bunny-store.mjs --preview "$OUT/runtime" "$SRC"
for s in v16-main permissions chat main-browser dispatch-browser chief workbench; do
  BUNNY_V11_COMPOSER=1 python3 -B "test-bunny-$s-preview.py" "$OUT/runtime" "$LIB" "$WRAPPER"
done
BUNNY_V11_COMPOSER=1 python3 -B ../bunny-plugins/test-owner-preview.py "$OUT/runtime" "$LIB" "$WRAPPER"
python3 -B test-bunny-preview.py "$OUT/runtime" "$LIB" "$WRAPPER"
```

## 主控交接

一起保留 Preview 的可选身份提示与 Flutter 侧接收逻辑，不用改路由。与 C 合并时保留 _refreshTaskInbox 的 ownerEpoch、_bindOwner 和报告签名迟到检查，列表渲染归 C。未新增定时器。进度增长不再额外拉 inbox，任务通知依赖原独立时钟，实际延迟受后台和退避影响。切号以首次观察到新作用域为界，旧宿主缺字段时只能用已知 session 与本地请求代次，不能保证识别同 session 切号。切号入口宜在切换成功后触发现有刷新。

窗口外更正、删除与合法游标下内容缺失仍无权威信号。建议后续由存储层提供绑定会话、身份、投影版本和过滤规则的单调 revision、区间凭证及显式 tombstone，版本不连续则按范围重读。现有 before 只证明请求对应关系。禁止把缺行作为删除，禁止用 progress 推断历史版本。仍需 ARM64 Profile 真机对照快滑、浏览器并行审批和切号时延。

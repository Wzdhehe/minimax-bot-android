# V12 A 插件存储与切号

基线 fix/v12-combined 165bf1b2aa9be35ca5f83339a570745ded50fc7a。参考 qa/v11-reference-recheck 9f781662490754c5c29386627f8b72450d0053c4 的 README、evidence 和双账号探针。

## 证据

Android 的 runtime/BotRuntimeExecution.kt 调用 RuntimeDatabaseFiles.open，isolation/RuntimeDatabaseFiles.kt 打开固定的 v2/sqlite/runtime-state.sqlite 和 bunny/data/bunny.sqlite，文件描述符传给隔离进程。bunny-preview.mjs 将 main.rawDb 交给 mobilePlugins。账号切换不切库。MCP 凭据的独立分区不会隔离这两个旧插件表。

Linux Node 24.22.3 将 QA 目录临时还原到原相对位置，运行 node probe-account-scope.mjs 的 12 个旧接口检查。A 安装并更新，B 读到 2.0.0、切换启用、回退到 1.0.0、卸载后 A 重开为空。反向亦然。无 isCurrent 的发布途中切号仍能提交。这里复现的是旧调用形态，结合启动路径证明风险，没有使用手机数据。三参数兼容入口仍保留 V1 语义，仅供旧独立调用，不能用于多账号宿主。

## 接线与边界

- Android Preview 的 AccountBroker 在 Profiles 锁下取与 MCP 一致的 profile-加本地档案 ID 或 local，以及 version() 代次。通过现有隔离 UID 校验的 BunnyLocalFileHost/Client 只读命令和 EmbeddedBotNode、node_probe.cpp 暴露无参数 bunnyPluginBinding。无令牌、邮箱、网络和轮询。桥缺失或格式异常时插件拒绝访问。
- Node 必须传第四参 {binding}。owner-store.mjs 以稳定 owner 的域分离摘要和插件 ID 为联合键。bunny_mobile_plugins_v12 与 bunny_local_previous_v12 同步分区。启用、禁用单项、回退目标、目录和执行回执同域，代次只参与失效。内置 code-review 的内容来自包，开关设备共享。用户本地、Git、单技能归当前档案，未登录归共用的 local 离线区。市场安装必须登录。公共市场目录元数据可复用。
- Android MobileAdmin 在首次使用前向 /plugins 发送 {op:"binding"}，后续携带 pluginSession，下载也在授权前核验。它仅用于拒绝迟到请求。禁止客户端指定 owner、generation 等。切号后关闭旧管理页重新进入。下载结束、排队、发布前后、数据库提交前复验，ABA 也失效。主聊和任务获取技能及工具时复验。相同运行时快照免重复发布。Composer 校验宿主目录 owner 和登录代次。发布回调交付 owner、generation 和 isCurrent，MCP 组应在异步注册完成前复验。未改 MCP 注册逻辑。
- SQLite 与 Android 账号锁之间没有分布式事务。最终检查与提交间仍有极短竞态，写入固定原分区。已发出的外部请求不能撤回。Android 实际路径关闭旧 MCP 缓存，注入式外部发布器需自行拒绝过期副作用。未证明第三方服务恰好一次执行。

## 升级和恢复

停运行时并按原有安全备份流程保留一致数据库与档案。一起更新 Android 桥、Dart 传输和 Node bundle。首次打开只新建 V12 表并继承校验通过的内置布尔开关。旧安装与备份原样保留，不转让给首个登录者。由原持有人核实来源后在正确档案重新导入或从市场重装。切回保留的档案可恢复该分区。退出若删除本地档案，再登录可能分配新 ID，旧分区继续封存，不能按显示名认领。

回退先停服务并另存当前一致副本，恢复成套旧组件。旧版只见旧表，不删除 V12 表，不在旧版进行多账号操作。再次升级使用匹配的档案与数据库，切勿覆盖新增数据。没有在用户库实施迁移。

## Linux 合成验证

命令以仓库根为起点。OFFICIAL、WEBUI 分别使用现有 pin 83d6ef82、78ff70e6，PIN 为准备好的上游目录，SO 和 W 为 SQLite 探针库及 wrapper.cjs。QA 探针从上述参考分支临时提取。

```bash
cd dsh-go/tooling
node bunny-reliability/v11-reference-recheck/probe-account-scope.mjs
node bunny-reliability/v11-reference-recheck/probe-composer-v11.mjs
cd bunny-plugins
OFFICIAL="$OFFICIAL" WEBUI="$WEBUI" node build.mjs
node --test mobile.test.mjs store-v10.test.mjs store-v11.test.mjs store-owner.test.mjs test.mjs
TEST_BUNDLE=1 node --test test.mjs
cd ../android-node-probe
export h=../../runtime/minimax-bot-host
node --test --test-concurrency=2 test-bunny-{workbench-v12,local-files,v11-composer,mcp-android,tool-runtime-v2,tool-runtime-wiring,search-v8,autonomy,attachments,authorized-files,model-media,phone,overwrite,run-code,timeline,v8-context,context,context-safety,context-usage,model-budget,continuity,coordinator,harness,subscription,web-v7,v7-delivery,permission,permission-decisions,dispatch-browser,tools,chief,chief-mobile,chief-runtime,chief-v2,preview-ask,browser,browser-v4,runtime-diagnostics}.mjs $h/bunny-{assignments,schedules,notes,workbench,brief-rank,context-*,task-reports,task-scheduler,task-events,text-executor,history}.test.mjs
node test-bunny-store.mjs --preview "$OUT" "$PIN"
for f in ../bunny-plugins/test-{owner,store}-preview.py test-bunny-{mcp-chain,workbench,chat}-preview.py; do
  BUNNY_V11_COMPOSER=1 python3 "$f" "$OUT" "$SO" "$W"
done
cd ../../app
dart analyze lib/bunny/plugin_compat/mobile_bridge.dart
```

- 插件 91/91，含新增 6 项。bundle 26/26 有重叠，不累加。V11 composer 探针 12/12。Linux Preview 5/5，覆盖真实 Node 路由和 SQLite，使用合成宿主。A/B 同 ID 不同版本、退出、重启、迟到下载、发布前和发布中切换、写入屏障、旧回执、回退、定向失效、同快照去重。所测场景未授权跨账号读取、写入、重复发布各 0。
- 工作台、composer、上下文等联合回归最终 604 通过，失败 0，阻塞 0。与其他套件并跑时曾 603 通过、1 失败，test-bunny-harness.mjs:849 的 PTC slow reads 返回 null，预期 ok。未改断言，原命令独立复跑全过。偶发原因未确认。
- Dart 单文件分析 0 问题。Kotlin/JVM 合成测试 1/1。下列命令记录本机缓存依赖位置。C++ 仅宿主语法检查。使用缓存 jni-1.3.0 的 Android 风格头临时副本修正其第 638 行参数名 ref 为 obj，未修改仓库头。未编译完整 BotRuntimeExecution、Android NDK 或真机 Binder，未做 Flutter 端到端、真实下载、真实凭据、付费模型或 APK 测试。

```bash
k=/workspace/kotl
K=dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app
java -cp "$k/*" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler -no-stdlib -no-reflect -jvm-target 17 -Xfriend-paths=$k/probe,$k/classes -cp "$k/probe:$k/classes:$k/api35.jar:$k/kotlin-stdlib.jar:$k/okhttp.jar:$k/okio-jvm.jar:$k/core.jar:$k/json.jar" -d /tmp/ownerK $K/isolation/BunnyLocalFile{Host,Client}.kt $K/runtime/EmbeddedBotNode.kt $K/accounts/{Profiles,AccountPanel,DeviceSession,AccountBroker}.kt $K/runtime/BotRuntimeStartupProgress.kt dsh-go/tooling/bunny-plugins/test-kotlin/PluginOwnerTest.kt
java -cp '/tmp/ownerK:/workspace/kotl/json.jar:/workspace/kotl/*:/workspace/kotl/probe:/workspace/kotl/classes' io.github.ccch1mneyyy.dsh_app.accounts.PluginOwnerTestKt
N=dsh-go/tooling/android-node-probe
g++ -std=c++20 -fsyntax-only -DMBOT_PRODUCT_NODE -I/tmp/ownjni -I/workspace/repo/$N/build/node-headers -Idsh-go/runtime/native-node $N/src/main/cpp/node_probe.cpp
```

### Windows 单列

本轮未跑 Windows。9f781662 的 Windows 原环境存在 INVALID_SKILL 路径兼容问题，临时兼容环境的 12 项是历史风险复现，不计入修复通过数。

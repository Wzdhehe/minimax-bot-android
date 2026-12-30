# Bunny V17 · Codex A · 慢读恢复与会话状态

## CHECKPOINT 1 · 基线与复现

独立 fix/v17-reads，固定 cc5a6d9b59a3cb5f691fda362499b67ffdd2d3af。本地 rev-parse、远端 fix/v16-combined 一致。开工时 ls-remote 未列出 qa/v17-sync，fetch refs/heads/qa/v17-sync 返回找不到引用。自行补回归，未合并 QA。Android ARM64 的 main.dart:38 按 BUNNY_PREVIEW 进入 BunnyHome，V10_WIRING 是兼容测试开关。对照 V16 main/task 交接，沿用 historyScope、historyEpoch、mainSessionId 与原可见性检查。

1. 基线 bunny_home.dart:202–212 等待头 60 秒，1678 外层 12 秒。真实 BunnyClient + 本地 TCP 夹具首响应延迟 15 秒，12 秒超时后 100 ms 人工第二次读取，连接峰值 2，第二读结束 12168 ms。初跑清理遍历 socket 集合时遇到并发修改，改为快照清理再跑。
2. 真实 BunnyHome + 合成客户端返回悬挂 Future，60 秒虚拟时间 4 个未完成 inbox。与连接试验独立。
3. 进度读取一次抛错，1637 附近直接 failed=true 并清 waiting 和活动 ID。测试预期未获终态前保留活动状态，基线失败。

## CHECKPOINT 2 · HTTP

修正夹具清理后红测 3 项，header peak=2、第二读结束 12153 ms，inbox peak=4，progress 直接 failed。先对真实客户端实施隔离。限定 GET state、progress、task/inbox 与 POST task、history。每个客户端独立的运行代和规范化参数键，读独占连接池租约，空闲上限 4。11 秒总期限纳入等待重连、建连、头、体，保留单段 10 秒上限。超时仅销毁本次读的 HttpClient；正常写入和上传仍走原池。I/O 失败或 401/403 后在下一次只读发现运行时，主动连接/关闭废弃在途读。未承诺取消已由 Node 接收的工作。

产品首轮本地 HTTP 专项 2/2，慢头峰值 1、两次请求合计 11195 ms（含 100 ms 间隔），停体时并行 send 只执行一次，换运行代旧请求失败。测试拆出 bunny_v17_http_test.dart。下一阶段接入 UI 回调、身份和终态保护。

## CHECKPOINT 3 · 页面调度

主聊只读按 scopeEpoch、运行代、主会话、活动轮次及参数隔离。主聊和详情页的 callback 可能只提供不可取消的 Future，12 秒后隔离其结果，直到源结算或再过 60 秒才允许探测。后者仅适用于不可取消的旧回调，可与宿主内仍悬挂的旧操作共存，不声称服务端已停止。真实客户端在此之前按 HTTP 期限主动回收。沿用 _inboxTrailing、_progressDue、_tailDue、_reloadDue 单个尾读及原时钟。归属更新和销毁清理本页读；写请求不进入读队列。报告核对不再占用 inbox 读取，成功载入且代次未变才提交报告签名。

中间复测 inbox 峰值降至 1，单次 progress 故障保留活动态。但另两项新测试复现详情尾读峰值 2，以及 progress、state 同时失效后仅等旧 progress 回来会漏掉终态。补齐 6 个 task 只读入口，恢复期间按原时钟以 state 核对，短暂失败保留 stop、steer、消息和草稿。末次专项 4 个 Widget 及 2 个 HTTP 通过，详情 30 秒含 10 次唤醒峰值 1，迟到不复活。V16 main 10 项通过，正常路径 progress/state/inbox=5/5/0。下一步补断线、授权释放与故障边界。

## 复现方式

环境 Linux x86_64，Flutter 3.47.9 stable、Dart 3.13.7，合成数据、本机回环服务，两个 define 都开启。磁盘空间有限，在独立临时文件系统使用 git archive 取 dsh-go/app、dsh-go/packages、packages/mbot_settings，覆盖本组待测文件并复用已装依赖、字体与 .dart_tool。未改锁。测试命令在 dsh-go/app 下执行。

```bash
flags=(--no-pub --concurrency=1 --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true -r expanded)
flutter --no-version-check test "${flags[@]}" test/bots/bunny_{v17_reads,v17_http}_test.dart
flutter --no-version-check test "${flags[@]}" test/bots/bunny_{v16_main,v16_combined,v16_task,v16_cost,v16_ui,performance,v15_work,local_files,tasks,home,home_state}_test.dart
dart analyze lib/bunny/bunny_{home,task_detail,v17_reads}.dart test/bots/bunny_{v17_http,v17_reads}_test.dart
```

基线红测可在独立基线副本只放入两个 V17 测试文件，运行上述第一个命令并附加 `--name 'real transport|inbox held|progress transport failure'`。HTTP 试验使用真实时间，首包 15 秒延迟由本地服务模拟。另两项是独立的虚拟时间 Widget 试验，不能推算手机功耗。正常读数在固定基线和修改版本都运行 bunny_v16_cost_test.dart 与 bunny_performance_test.dart。

## 最短设备复核（待主控）

用 ARM64 Preview 合成账号和受控本地测试服务。主聊发送合成文件引用，输入引导草稿，分别延迟进度头 15 秒、停在半段响应体并切换页面，恢复后检查消息、停止、引导、文件释放与发送次数。任务详情挂起旧尾读，连续切后台再回前台，结束任务再释放旧响应。换账号复用相同会话 ID，确认旧审批和草稿不回流。恢复网络或切换本机运行端口后不用重开应用。

## CHECKPOINT 4 · 故障边界与对照

- 第一阶段 c985cce04431844a67a741106454ae4618a2d97a，第二阶段 01431dc1fc8f2353e2bee890a78590de92c94c23。第二阶段上述两组命令当时共 PASS 156、FAIL 0，耗时 6:50，含当时的 6 个专项。独立基线 cost 和 performance 共 PASS 26、FAIL 0，耗时 1:24。基线和第二阶段对照如下，数字是模拟时钟下的请求数。重复套件不累加。
- 最后补测在第二阶段暴露一个问题。挂起跨页补读，主聊 state 已确认无活动轮次，此时文件 endTurn 仍为 0。bunny_home.dart:1366 将释放提前到核验后、历史补读前，补页失败保留手动游标。修后新测试历史仍悬挂时 endTurn 已为 1，销毁后仍为 1，send 只有 1 次。
- bunny_home.dart:165–218、bunny_v17_reads.dart:19–84 负责连接代次与传输，主聊 :755、:1253、:1589、:1714、:1741、:1807 负责隔离、核验与审批队列。bunny_task_detail.dart:217、:360、:803、:829 负责页面级键、销毁与重试。旧回调在 bunny_v17_reads.dart 的 BunnyReadGate 隔离。无新增原生接口。
- 最后一轮专项 PASS 12、FAIL 0（9 Widget、3 HTTP）。慢头本机墙钟 11311 ms 完成第二读，峰值 1。断线更换端口后下一读恢复用时 34 ms，启动 2 次，写 1 次，重复写 0。单次本地测量，不代表设备时延。60 秒 inbox 峰值 1，原回调完成后 5 秒内再读；永久挂起时 73 秒样本内已有替代读，旧响应无效。详情首读报超时后 3 秒重试，进入终态后 30 秒无多读。进度与 state 一起失败仍显示停止和引导，停止 1 次，恢复后 4 秒内确认终态，迟到 active 不复活。报告核验挂起，下一次 inbox 仍可显示审批。上述 Widget 时间均为模拟上界。

| 正常路径 | V16 | V17 第二阶段 |
|---|---|---|
| cost 两种模式各 6 轮，每轮 state/progress/inbox、字节 | 5/5/0，12500 | 5/5/0，12500 |
| 空闲 600 秒 inbox | 23 | 23 |
| 恢复 10 次 state/inbox | 10/10 | 10/10 |
| 覆盖 60 秒详情尾读 | 0 | 0 |
| 4 页尾读分布、单页峰值 | 62/0/0/0，1 | 62/0/0/0，1 |
| 1、2、4 活跃任务各自 inbox | 15、15、15 | 15、15、15 |

NOT_RUN 真机、系统耗电、实际帧率、服务端工作取消。只中止本机读传输，服务端可能已处理。没有取消接口的旧宿主若永久不结算，72 秒后新探测与旧工作可能共存。账号边界依赖宿主提供的 scope 与页面生命周期，未知账号变化不能由客户端推断。未改操作授权或 UI。交接前再次检查 qa/v17-sync 未列出，BLOCKED 对照该分支原始夹具，自建复现独立验证。

## CHECKPOINT 5 · 交接验证

b8e0ce12effe6f9d379ec9b5b82573876b420016 复测 PASS 65、FAIL 0，用时 3:43，含上述 12 项。performance 的 idle600、resume10、covered60、slow、open30、parallel 和 active 计数与基线逐行比较无差异。复用前面的 flags。

```bash
flutter --no-version-check test "${flags[@]}" test/bots/bunny_{v17_reads,v17_http,v16_main,v16_combined,local_files,v15_work,performance}_test.dart
```

分析三个产品文件和两个专项测试，6 个 info 均为公开方法暴露私有类型别名，其他文件无报告。4e8715a48b60cd504f84c5425f07192bee2899db 只公开 BunnyReadData 别名及格式化，未改运行逻辑。单文件 dart analyze lib/bunny/bunny_v17_reads.dart 无问题。

最后产品提交 4e8715a 复跑两个专项 PASS 12、FAIL 0，用时 0:40。慢头峰值 1，第二读结束 11169 ms，断线换端口下一读 36 ms，重复写 0。后续仅追加本记录。

# V15 CodexA · 主聊插话、调度与独立汇报

固定 Android 基线 f411d72ff246aa0153a8c7fa5c9ff3a6771451bf，独立工作树。只读对照 MiniMax-AI/minimax-code 83d6ef829e74471eef2ab0adfac9fad361c71967。官方路径以下默认在 packages/local-runtime-v2/src。

- application/session/bunny-steer-timing.ts:21–38,74–83 区分用户输入的接纳、等待与移交。packages/harness/src/agent-host/execution/user-steering-preemption.ts:19–20,59–83 只抢占模型请求，工具与机器消息不被打断，失败保留输入。
- service/assignment/initialize.ts:93–106 以终态、问答和子助手权限事件定位父任务。orchestration/assignment.service.ts:451–463 等待让位、回复后直接恢复。Android 等待已经在 finishRound 归还名额；Android 的任务并发可选 2、3 或不限，bunny-workbench.mjs:285 起模型流池另限 4。保留既有配置，在 3 槽下优先续跑，不突破配置。子助手没有独立审批通道，ask_user 仅主聊与任务可用，宿主必须以父会话的真实权限请求投影阻塞，不能靠模型声明解锁。
- service/assignment/orchestration/report.service.ts:105–119,848–866 以接收者分批，最少 2 秒，60 秒最多 3 批。移动端复用 bunny_chief_queue、deliveryJournal 及 wakeRuntime，按接收主会话计额，批内继续隔离项目、派工组与 cron。停止也独立汇报是本次产品要求，旧无 requestWake 的独立消费者维持原策略。

## 接线与使用

产品及测试 SHA 95d4711dec1172d80723d3b290ed72e0dca4a9ed。Android ARM64 的 app/android/app/build.gradle.kts:24–28 读取 BUNNY_PREVIEW，app/lib/main.dart:38 选 BunnyHome，bunny_home.dart:190–195、1980 发 send 并自动加 timezone。test-bunny-store.mjs:533 绑定 startPreview。Android EmbeddedBotNode.kt:142–147 提供模型 FD 取消及只读绑定，AccountBroker.kt:57–61 为本地或 Profile 不透明身份与登录代次。未改这些入口，也未改浏览器、审批决策或 Flutter 产品代码。下列 Node 文件除 scheduler、workbench 及 text-executor 外均在 dsh-go/tooling/android-node-probe。

主控仅在 GET /bunny/state 或 /bunny/progress 的 active.canSteer 为 true 时启用纯文本插话。保留原有普通发送、停止、Ask 与审批入口。新接口仍为 POST /bunny/send，示例字段值均为占位，实值取自主机。

```json
{"text":"用户补充","steer":{"sessionId":"active.sessionId","id":"active.id","requestId":"client-unique-uuid"}}
```

- 客户端每条生成稳定且唯一的 requestId，8–128 个 ASCII 字母、数字、冒号、下划线或连字符。同内容同 ID 重试返回 duplicate；不同内容复用、串会话或失效新请求返回 409 steering_changed。BunnyClient 自动携带的 timezone 可保留，不改变原轮时区。文件、授权、插件选择和派工参数不能混入。
- 接收回执含 accepted、id、sessionId、requestId、status=queued、preemptRequested。最后一个字段只表示发出了取消请求。应展示“已收到”，不可假定已经执行或重新提交为新轮。每批最多 16 条，总计不超过 16000 字符（含分隔）。80 ms 一次性合并窗口从安全边界拾取时开始，不轮询。
- 撤回使用同一路由，只传 steer 对象，在对象内加 withdraw:true，不传 text。仅 queued 可撤回。历史原用户消息的可选 steering 数组含 id、requestId、status、text，撤回后清除正文。consumed 表示本轮已拾取，transferring / transferred 表示收尾时合并移交新轮，后者只确认新轮受理。已消费或移交不能撤回。cancelled、interrupted 不能推断工具是否提交，需核对历史后由用户决定是否重发。
- 进程中断时未拾取或正在移交的输入标为 interrupted，不在冷启动自动执行。已消费输入通过 bunny-text-executor.mjs:179–181 原 restoreSteering 钩子复原，用户原文未被改写。旧宿主无 canSteer 时不要尝试新协议。无桥接能力、没有可确认账号或用户消息还未提交时，普通发送按旧协议处理。
- 共享接线提交 f7e34cc 和 95d4711，按分支顺序整体接入。bunny-preview.mjs:648–651,745–749,951–953,1030–1040,1114–1125,1683–1696,1749,1843–1869,1910–1965,2200–2214,2388–2391 分别接历史、报告归属、统一唤醒、活动能力、创建与通知、终态移交和输入。bunny-actions.mjs:1502,1704,1927–1944,2008–2037,2194 只给主聊模型调用传可抢占子信号。主轮取消优先，步骤之间先接收补充再考虑后续工具。不会重新调用整个 coordinate，保留已发布文本、工具结果和本轮派工去重。
- bunny-chief-delivery.mjs:31–55 按新派工创建时的账号和接收会话绑定，提交前校验登录代次。未绑定的历史任务仍在本机任务数据中，不自动归属、不自动向当前模型披露。当前实现不负责将原有整个设备聊天库迁移为账号分库。账号切换与回切须由宿主保证身份桥可用。
- bunny-chief-wake.mjs:31–75,95–139,181–200,275–329 复用原报告表和事务日志。滚动窗口按账号及接收主会话计数，项目和 cron 各自分批。prepared 可恢复，已进入执行且结果未知只给本地提示，不重复调用。新报告覆盖旧版本时拒收旧摘要。bunny-wake-runtime.mjs:24–58 在原 due 表停放 reports，结束、写入完成或恢复联网再唤起，不新增轮询。通知元数据与工作台可先更新。定时器、任务页主动追加的本地报告策略、自动唤醒开关及配额仍在原路径。

## 缺陷及可复现时间线

以下时间为手控夹具时间或事件顺序，所有请求均用合成数据。不同夹具的计数独立。

| 复现与定位 | 基线或修复前 | 期望及实测 |
|---|---|---|
| 主聊发布一段进度后让第二次生成挂起，送入新文本。V14 bunny-preview.mjs:2344–2345 | 409 busy | test-bunny-v15-preview.py 第一次发布，第二次丢弃草稿，第三次收到进度和补充后提交，3 次请求、进度仅 1 次，冷启动下一轮第 4 次仍包含补充；重复提交未触发请求 |
| 主聊派工进入可控栅栏，连发三条，再放行 | 原先无主聊插话 | test-bunny-main-steering.mjs 真实 coordinate 发起第 1 次模型请求，工具未完成时无抢占；第 2 次同时包含真实派工回执及三条补充。模拟派工副作用 1 次，生成期间忽略取消的旧结果另测为丢弃 |
| 主聊忙，模拟 0 ms B 完成，1000 ms C 失败 | V14 普通报告可进入下一条用户请求，忙时每 500 ms 重试 | test-bunny-chief.mjs:496 在 1999 ms 及 30000 ms 忙时模型调用均为 0，释放后 B/C 合并 1 次，重启后仍 1 次。没有模拟真实手机功耗 |
| 不同来源四批，前三批后重启 | V14 requestWake 未传动态延迟 | test-bunny-chief.mjs:467 请求至少 2000 ms，手动 drain 三次后第四次被拦，重启仍等待 60000 ms，推进 61000 ms 后仅调用第 4 次。手动 drain 刻意绕开计时器以检验持久限频 |
| 同一任务在旧摘要生成时写入新版，或切换账号 | 初次红测旧摘要被写回，停止事件没有排入 Preview | test-bunny-chief.mjs:487–595 旧摘要和跨账号摘要发布 0 次，停止独立处理。用户生成期间成功与失败发布均等待空闲 |
| A/B/C 占满，D/E 排队，C 等答后推进 500 ms 再回答 | D 已能启动；A 释放后 E 抢在 C 前面 | bunny-task-scheduler.mjs:792–796,1024–1032,1153–1185 先持久化再释放，次序 A/B/C/D/C，未重新派工，审批仅认领 1 次，明确非阻塞问答不停车，权限不能声明为非阻塞 |

官方 orchestration/status.service.ts:50–68 还区分运行中异步问答与真正等待。Android 现有轻量子助手工具目录见 bunny-actions.mjs:2799 起；没有新增子助手请求系统或授权渠道。嵌套测试在父级收到阻塞请求处注入，未验证不存在的独立子助手权限 UI。Android 浏览器不属于所引官方实现。

## 验收记录

Linux x86_64，Node v24.22.3、Python 3.12.14、内存 SQLite、已有宿主 FD VFS、固定运行时源及本地生成的插件模块。以干净产品树和离线依赖在临时目录组装，使用模拟模型 socket，未改生产 pin。下列墙钟含夹具组装，单次结果，非真机性能对比。

| 结果 | 范围 |
|---|---|
| PASS | 最终 Node 376/376，0 跳过、0 取消，墙钟 20.813 s |
| PASS | 双进程聊天脚本 1/1，含构建测试 bundle 4.135 s。初次误用 node --test 未传原生库参数，报 ENOENT，按专用命令纠正后通过 |
| PASS | 4/4 Linux Preview 专项，合计 62.818 s。包括新插话、聊天、派工和 Chief 的 live steering、Chief steering、手动定时复用、受控恢复、项目依赖。新增计数探针初次使用相对路径未写到宿主夹具目录，改用既有 /proc/self/cwd 夹具写法。客户端自动附加 timezone 的插话初次返回 409，兼容后通过 |
| FAIL | 旧 test-bunny-preview.py 全量脚本第 908 行。原始 f411d72f 与 V15 开发树均在第 1 阶段给出普通文本 Hello 后 terminal 仍为空。旧夹具未提供 send_to_user 收尾，未更改原有断言或放开草稿发布。后续阶段未计通过 |
| BLOCKED | 没有设备级模型取消、手机进程调度和真实账号切换证据，不能从宿主模拟推断 |
| NOT_RUN | APK、生产服务、付费模型、手机、Flutter 页面和浏览器权限改动均不在本组验收范围 |

从 dsh-go/tooling/android-node-probe 执行，准备仓库已有的 Node 离线依赖和生成插件文件。PIN 为正式运行时的本地只读源目录，LIB 和 WRAPPER 为 Linux SQLite 探针与配套 wrapper，OUT 为新的临时空目录。官方研究 SHA 不是运行时 pin。

```bash
h=../../runtime/minimax-bot-host
export BUNNY_V11_COMPOSER=1
node --test --test-concurrency=2 test-bunny-{main-steering,coordinator,chief,chief-mobile,chief-runtime,chief-v2,dispatch-browser,preview-ask,harness,permission,permission-decisions,workbench-v12,autonomy,timeline,v11-composer}.mjs "$h"/bunny-{assignments,task-reports,task-scheduler,task-events,text-executor,history,workbench,schedules}.test.mjs
node test-bunny-store.mjs --bundle-chat "$OUT/chat.cjs" "$PIN"
node test-bunny-chat.mjs "$LIB" "$WRAPPER" "$OUT/chat.cjs"
node test-bunny-store.mjs --preview "$OUT/preview" "$PIN"
for f in test-bunny-{v15,chat,dispatch-browser,chief}-preview.py; do
  python3 "$f" "$OUT/preview" "$LIB" "$WRAPPER" || exit 1
done
# 旧脚本失败单列，复现时在对应基线重新生成 Preview。
python3 test-bunny-preview.py "$OUT/preview" "$LIB" "$WRAPPER"
```

阶段顺序为 335071f9232f90ae79f198baad9e7733ee25ee85（调度与限频）、63a862268b5ced06b8806b8b5287b3a2d1b3bb81（插话模块）、f7e34cc918755e518eba188a5bc31d481df469e2（共享入口）、40f6fd1555e900d0b98801e09d0b4a9cd029cb50（账号与迟到事件、回归）、95d4711dec1172d80723d3b290ed72e0dca4a9ed（接收者接线）。其后仅文档。

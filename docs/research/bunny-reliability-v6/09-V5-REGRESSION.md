# 09 · V5/V6 专项回归（V5-A / V5-B / V5-C）

- 任务：T-MCode-Bunny-Reliability-V6
- 冻结基线：`3eb06818ad3389ccb59612d82917d8f9d478d97d`（feat/t-plugins），工作树 `/workspace/review/repo-v6`
- 日期：2026-12-27 UTC
- 证据等级说明：本沙箱无 Flutter/Dart/JDK/Kotlin/Gradle/adb，Kotlin/Dart/Java/APK 相关结论只能是 `STATIC_CONFIRMED` 或 `BLOCKED`；Node 侧移动运行时模块用 `node --test` + `node:sqlite` 真实执行，记为 `EXECUTED_MOBILE`。本文不把静态阅读写成已运行。

## 1. 本轮执行汇总

| 测试集 | 方式 | 结果 | 日志/证据 |
|---|---|---:|---|
| V6 Stage 5 回归 `tests/s5-v5-regression.test.mjs` | `node --test`，14 个用例（S5-01..S5-14） | 14/14 通过 | `/workspace/review/v6-runs/logs/` 输出；源码见 `dsh-go/tooling/bunny-reliability/v6/tests/s5-v5-regression.test.mjs` |
| 既有 host 单测（notes / brief-rank / task-events / schedules / subagents / task-reports / history / context-budget / task-scheduler / background-turns / child-sessions / workbench） | `node --test --test-concurrency=1` 逐文件 | 12 个文件 155/155 通过 | `logs/s5-existing-host.log` |
| 既有 Ubuntu 工具单测 `runtime/bunny-ubuntu/test/tools.test.mjs` | `node --test` | 6/6 通过 | `logs/s5-existing-probe-ubuntu.log` |
| 既有 probe 连续性/Chief/上下文单测（continuity、chief-v2、chief、context、context-safety、context-usage） | `node --test` 逐文件 | 6 个文件 94/94 通过（42/29/20/1/1/1） | `logs/s5-existing-probe-ubuntu.log` |
| Flutter / Kotlin / Java / APK / 真机 | 沙箱无工具链 | **BLOCKED** | 未执行，不以静态替代通过 |

复跑命令（cwd 为 `/workspace/review/repo-v6/dsh-go/tooling/bunny-reliability/v6`）：

```bash
V6_RUNS=/workspace/review/v6-runs node --test --test-reporter=spec --test-concurrency=1 tests/s5-v5-regression.test.mjs
```

`tests/s5-v5-regression.test.mjs` 覆盖点（全部使用真实产品模块 + 合成数据 + 临时内存库）：

| 用例 | 覆盖对象 | 关键断言 |
|---|---|---|
| S5-01 | `bunny-event-digest.mjs:digestEvents` | 纯摘录；用户原文只留“用户补充（查看原消息）”；密钥/敏感行过滤；145 字符截断；48 字符标题；每栏 ≤20 条；未授权 scope 不混入 |
| S5-02 | 报告摘录路径 | `task.ended` 去重键匹配 `bunny_task_reports`；最多 5 段摘录；交付物名去路径分隔符、最多 3 个 |
| S5-03 | `bunny-briefs.mjs:sectionsFor/tidySections/briefExcerpt` | 7 段 summary 校验、总长 15000、每段 4000、重复标题拒绝；重复 bullet 去重（保留最后一次出现）；摘录预算 3100 且保留生成后缀 |
| S5-04 | `createBriefs` 读/写/摘要合并 | 摘要刷新不重复；手写前缀保留生成后缀所有权；改写生成段后该栏冻结；非 scope 的无追踪简报可 tidy |
| S5-05 | `reset/window/firstAfterReset` | 分段边界、窗口过滤 LIMIT 10000 语义、首条消息归属 |
| S5-06 | `createBunnyNotes` 同意生命周期 | 默认关闭；关闭时 `save memory` 拒绝；`semantic/rankBriefs` 需先启用；关闭清除两项；V4 `captureVersion` 的 semantic 同意不继承 |
| S5-07 | notes 校验/上限/propose/commit/合并/删除墓碑 | 非法文本、32/160 上限、12 条上限（账本与记忆分 scope）、同 key 替换、propose 来源与字段约束、commit 动作/版本/allow 校验、旧批准重放 `version_conflict`、同文合并 `sourceIds`、删除记指纹且不进入上下文 |
| S5-08 | `context()` 注入 | 账本 JSON、`<` 转义为 `\\u003c`、`<bunny-memory>` 块 token 或字节上界、关闭后不注入、存储 12 条不被裁剪 |
| S5-09 | `createMaintenance` | 关闭时不采集；capture 排除 extras/敏感；sweep/review 生成候选；adopt 写入记忆且来源绑定；dismiss 不写；旧版本 `version_conflict`；toggle 清空 `bunny_memory_review`/`bunny_candidates` 并标记 scanned |
| S5-10 | `createChiefMeter` | `charge` 门控（wake/autoReview/rework）；rework 不计入 total；helperUsage 仅 explore/verifier 且计数字段有界；`observe` 按事件合并最大 usage 并记 `bunny_phase_tokens`；`compacted` 累加 |
| S5-11 | `needsReview` | 空任务/空事件/文件/≥100 事件/truncated/artifact/permission/failed/非只读工具均触发复核；模型 `reviewRisk=consequential` 只能追加，不能覆盖结构条件 |
| S5-12 | `reportFiles` | 仅 completed 报告、round 去重键、`artifact.delivered`、来源 `task:<session>` 且最多 10 条 |
| S5-13 | `dispatchReceipts` / `checkedWakeSummary` | 肯定句与否定/解释/引语区分；已知任务链接不算新派发；回执去重；失败/延后回执；唤醒摘要改写未证实声明 |
| S5-14 | `createBriefs` 修订号副作用 | 复现“过期 `write` 先触发 `read` 持久化追踪状态并使 revision +1”的残余幻影修订（见 §8 与 13-DEFECTS DEF-V6-001） |

## 2. V5-A 存储分类诊断（Kotlin/Dart 静态）

来源：`docs/qa/bunny-v5-storage.md`（基线 `ba558377e`）与本轮静态阅读冻结基线。

- 扫描范围与上限：`dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/diagnostics/BunnyStorage.kt`
  - `BunnyStorage.kt:72`：遍历上限 `limit = 12000` 条、协作截止 `budgetMs = 1200` ms。
  - `BunnyStorage.kt:135`：深度上限 24（`depth >= 24` 截断并置 `truncated`）。
  - `BunnyStorage.kt:42`：目录遍历使用 `O_NOFOLLOW | O_CLOEXEC` 打开，文件只做 lstat（与 QA 文档一致）。
  - `BunnyStorage.kt:130-131,143-145`：目录链接等进入 `skipped`、重复 inode 进入 `duplicates`，`complete = !truncated && errors == 0`；不完整不能当 0。
  - `BunnyStorage.kt:170,193,199`：并发导出只允许一个测量任务（`measuring.compareAndSet`，失败返回 `complete=false`）；`baseApkBytes` 单列不并入 `total`。
  - 不输出路径、文件名、摘要或内容；只额外读取 APK 内限长 `boot.json` 区分当前镜像（与 `docs/qa/bunny-v5-storage.md` 一致）。
- Flutter 等待：`dsh-go/app/lib/bunny/bunny_diagnostics.dart:489-494` 的 `_storage()` 调平台通道并设置 2 秒超时（`const Duration(seconds: 2)`），与 QA 文档“Flutter 等待上限 2 秒”一致；`bunny_diagnostics.dart:564` 将 `storage` 放进导出包；`:608` 导出提示明确说明不含聊天正文、附件或密钥。
- Android 系统计量：`DiagnosticsPlugin.kt:52` 的 `bunnyStorage` 分支在后台线程执行；`DiagnosticsPlugin.kt:23,95` 提供设备事实（内存、可用存储等），未见新增定时采样或启动扫描。
- 结论：**STATIC_CONFIRMED**（结构与上限符合 V5-A 文档）；设备实测占用（352 MB 数据构成、升级前后差值、真实节省）仍为 **UNKNOWN**，本轮无手机不重测。

## 3. V5-A Ubuntu 流式镜像与 Guest 按需启动/闲置释放

- Node 动态（**EXECUTED_MOBILE**）：
  - S4-13/14/15（`tests/s4-browser-ubuntu.test.mjs`）已真实执行 `bunny-ubuntu-runtime.mjs` 的启动失败、执行中断、临时盘不足路径：`connect/plan/execute/release`、`workspace_lost`/`denied`/`read_interrupted`、失败后状态清理与租约释放（100 次/场景）。
  - S1（`tests/s1-resource-lifecycle.test.mjs`）验证 `bunny-ubuntu-inputs.mjs` 的 staging 定时器 `unref` + 续期，`close`/丢弃后不再持有事件循环。
  - 本轮既有 `runtime/bunny-ubuntu/test/tools.test.mjs` 6/6 通过（`tools.mjs` 的 `ubuntuTools/normalize`）。
- 静态（**STATIC_CONFIRMED**）：Guest 资产按需在已授权 `Guest.boot` 取用，缓存命中保留完整摘要校验，缺失/损坏从签名 APK 的 `root.dat` 修复，临时文件 fsync 后原子发布（`WorkerClient.java/Cache.java`，引用 `docs/qa/bunny-v5-storage.md` 的改动说明；Java 编译与 CacheTest 80 项本轮因无 JDK **BLOCKED**，不重跑）。
- 远端 Java 单测（CacheTest 80 项、Grants、Unix 编译）为既有 QA 报告结果，非本轮执行。

## 4. V5-B APK 体积与 Zstd19

- 静态（**STATIC_CONFIRMED**）：`dsh-go/runtime/bunny-ubuntu/build_image.py:112` 使用 `['zstd', '-q', '-T1', '-19', '--long=21', '-c']`，即 root.dat 的 Zstd 级别 19；其余打包、签名、权限、pin 未在 V5-B 改动范围内（`docs/V5-APK-SIZE.md`）。
- 历史实物：`docs/V5-APK-SIZE.md` 记录 ARM64 Debug Preview `Bunny-Mobile-ARM64-Preview-678a2f631fc3.apk` 为 **478,404,645 B**，SHA-256 `fbe5f00f...af3fb5e`；内部 CPIO 缩小 10,141,116 B；优化后整包与开发基线整包均 **UNKNOWN**。
- 本轮无 Android 构建工具链、无受控生产输入、禁止触发远端构建 → 重新测量包体 **BLOCKED**，不得把估算写成实测。

## 5. V5-C 自然语言决策（A/B/C/D）回归

V5-C 文档（`docs/qa/bunny-v5-model-decisions.md`，提交 `d066606`/`8ab521d`/`00b9266` 均为基线祖先）将本地语义推断分为 A/B/C/D 四类。本轮动态验证结果：

| 类别 | 代表模块 | 本轮证据 |
|---|---|---|
| A 删除本地语义推断 | `bunny-preferences.mjs` `memoryStatement/sensitive`、`bunny-event-digest.mjs`、`bunny-chief-policy.mjs:needsReview` | S5-01/02（摘录不推断决定）、S5-11（风险只来自结构化事件与模型枚举）、S5-09（采集只来自显式开关+用户来源+模型选择）；`memoryStatement` 仅做大小/敏感/控制符/链接边界（S5-09 断言 6 位以上数字不进入） |
| B 协议/状态/显示 | `bunny-briefs.mjs`、`bunny-maintenance.mjs`、`sync` 队列 | S5-03/04/05/09：版本 CAS、手改锁、分段窗口、候选排序与去重 |
| C 安全/授权/隐私边界 | `bunny-notes.mjs`、`bunny-maintenance.mjs:capture`、`bunny-chief-policy.mjs:allowed/charge` | S5-06/07/08/10：同意迁移、敏感拒绝、墓碑、开关门控、成本门控 |
| D 执行声明核验 | `bunny-dispatch-receipts.mjs` | S5-13：肯定/否定/引语/已知链接/回执去重/唤醒摘要改写 |
| 辅助 | `bunny-chief-policy.mjs:reportFiles` | S5-12：来源、状态、round 去重与 10 条上限 |

未执行：真实第三方模型措辞理解、设备上的费用与后台杀进程（**UNKNOWN**，与 V5-C 文档边界一致）。

## 6. 重点风险逐项结论

| 风险 | 结论 | 证据 |
|---|---|---|
| 旧缓存错误复用 | 未发现新增：brief 摘要以“当前精确后缀”替换，手改后冻结；notes 以版本 CAS；maintenance 以 digest+版本+来源二次校验 | S5-04、S5-07、S5-09；`bunny-briefs.mjs:127-151`、`bunny-maintenance.mjs:95-120` |
| 消息变化未刷新 | 摘录刷新在内容不变时不增版；但首次写后普通刷新仍会因追踪状态补齐空栏而增版（DEF-V6-001） | S5-14；`bunny-briefs.mjs:129-151` |
| 权限状态未更新 | notes 版本同时使旧批准失效（`version_conflict`）；maintenance 切换开关清空待审候选 | S5-07、S5-09；`bunny-notes.mjs:148-160`、`bunny-maintenance.mjs:235-247` |
| 索引失效 | 提取投影按事件表确定性重算；brief 排名有 digest+revision 双校验，伪造/过期索引被忽略 | S5-01/04（本轮）；`bunny-brief-rank.test.mjs` 4/4（本轮复跑） |
| 任务列表错位 | 本 Stage 未涉及 Flutter 列表；Worker 时间线由 V6-A 文档覆盖（非本轮） | 10-V6-SCROLLING.md |
| 消息 ID 冲突 | 事件表 `(session_id, seq)` 主键与去重键；报告去重键在摘录中按 `task.ended:<state>:<round|id>` 匹配 | S5-01/S5-02；`bunny-task-events.mjs:194-203` |
| 异常清理遗漏 | active 控制器在 close/超时后 abort；toggle 清空候选；timers unref；本条在 S5-09 与既有 `bunny-brief-rank.test.mjs` 验证 | S5-09；`bunny-maintenance.mjs:133-157,174-186,258` |
| 隐藏页面耗资源 | 无 Flutter 运行环境，V6-A 文档确认 TickerMode 检查与动画暂停；设备侧 **UNKNOWN** | 10-V6-SCROLLING.md |
| 长跑性能退化 | 本条由 Stage 3 Soak 覆盖；Stage 5 模块在 Soak 中每 20–80 轮被调用 | `04-MEMORY-LEAK.md`、`06-SOAK.md` |

## 7. 本轮发现

### DEF-V6-001（P3，已确认，残余幻影修订）：`createBriefs` 在无内容变化时推进 revision，且被拒绝的过期写入也会先推进 revision

- 位置：`dsh-go/runtime/minimax-bot-host/bunny-briefs.mjs:103-111`（`store` 的 `rev=rev+1`）、`:129-134`（`read` 为全部 6 个分栏补齐追踪状态）、`:149-151`（`priorState !== JSON.stringify(state)` 触发 `store`）、`:163-165`（`write` 先调用 `read(id)` 刷新，再比较 `patch.revision`）、`:167-175`（`write` 仅为内容变化的分栏写追踪状态）。
- 触发：带 `scope` 的 `createBriefs`，先 `write` 一个分栏，然后调用普通 `read(id)`（refresh=true）；或对旧 revision 调用 `write`。
- 实际：`write` 返回 revision 1；随后 `read(id)` 返回 revision 2（内容不变，`bunny_mobile_briefs.rev` 实际 +1）；过期 `write`（revision 0）抛出 `version_conflict` 的同时已把存储 revision 从 1 推进到 2 且内容不变。
- 预期：无内容变化时 `read` 不应改 revision；被拒绝的 `write` 不应产生任何持久化副作用。
- 关联：V5-C 提交 `00b9266` 声称 “avoid phantom brief revisions”，修复了“空栏目写入”时 `state[key]={locked:false}` 缺字段导致的增版，但未覆盖“写入仅记录变化分栏、其余分栏仍缺追踪状态”的残余路径。
- 复现次数：`tests/s5-v5-regression.test.mjs` S5-14 每次运行 100% 复现（2 次显式断言：stale write + refresh）。
- 证据：`tests/s5-v5-regression.test.mjs` S5-14、`/workspace/review/v6-runs/logs/`（运行输出）、`bunny-briefs.mjs:103-111,129-151,163-175`。
- 修复建议：`read()` 仅在“后缀/锁定状态实际变化”时 `store`，或 `store` 在写入追踪状态时不推进 `rev`（将追踪表与内容版本解耦）；`write()` 先 `read(id,false)` 比较 revision，再执行 refresh；`write` 将 6 个分栏的追踪状态一次写全（或 `tracking()` 返回含全部 6 键的规范形态）。
- 负责人：Runtime/Project Brief 维护者。回归测试建议：扩展 S5-14 为“write→read 版本不变 / stale write 无副作用 / 跨两次 refresh 不增版”。

## 8. 未执行与阻塞

- Flutter 测试（notes/permission panel/tasks/browser/scrolling 19 文件 193 项）与 `dart analyze`：**BLOCKED**（无 Flutter/Dart SDK），不重写 Dart 算法。
- Kotlin JVM 编译与 `BunnyStorageTest`（1 项）、Java `CacheTest`（80 项）、整体 APK 构建与 Zstd19 包体复测：**BLOCKED**（无 JDK/javac/Kotlin/Gradle/Android SDK）。
- 真机占用、滚动帧率、功耗、后台杀进程、模型费用：**UNKNOWN**（无手机，且任务禁止连接手机）。
- 真实第三方模型：未调用（任务禁止付费模型/真实账号）。

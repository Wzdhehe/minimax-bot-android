# V16 联合提交独立复验报告

- 被测提交：`origin/fix/v16-combined @ cc5a6d9b59a3cb5f691fda362499b67ffdd2d3af`
- 对照基线：`origin/fix/v15-combined @ 2335517184bbb50ae05b49c20772f4c023c64792`
- 旧研究资料（只读引用，未修改）：`qa/v16-dsh @ 8bb6e3e6cb8da41ef7081b431edef93f5b59c823`，旧夹具与旧结果保留在原位
- 复验分支/工作树：`qa/v16-dsh-retest` / `/workspace/v16/dsh-retest`（从被测提交开始，仅新增 `docs/research/v16-dsh-retest/` 与 `dsh-go/tooling/bunny-reliability/v16-dsh-retest/`）
- 只读被测工作树：`/workspace/v16/dsh-retest-target`（detached `cc5a6d9b`，未改动）
- 数据与边界：只用合成数据；未触碰真实账号、付费模型、手机、APK、真实 WebView 或外部服务；宿主数据不能换算为手机帧率、功耗或系统唤醒。

## 一、结论摘要

| 验证面 | 结果 | 说明 |
|---|---|---|
| 真实 Dart（优先三文件） | PASS | `bunny_v16_main_test.dart`、`bunny_v16_combined_test.dart`、`bunny_v16_cost_test.dart` 共 **24/24**，退出码 0 |
| 真实 Dart（Bunny 17 文件扩展） | PASS | 按 QA 文档 17 个 Flutter 测试文件共 **167/167**，墙钟约 1 分 42 秒 |
| 真实 Dart（V15 基线 cost 对照） | PASS（对照数值符合文档） | 在独立临时副本切到 V15 源码重跑同一 `bunny_v16_cost_test.dart`：5 state / 5 progress / 5 inbox / 12,875 B，5 builds，0 reused，450 或 465 行重建；被测 V16：5 state / 5 progress / **0 inbox** / 12,500 B，0 或 5 builds，5 reused，0 行重建 |
| Linux Preview 专项 | PASS | `BUNNY_V11_COMPOSER=1 python3 -B test-bunny-v16-main-preview.py` 通过；7 个 probe 专项 + 插件 owner 脚本共 **13 条 PASS**，退出码均为 0 |
| Linux Preview 完整入口 | FAIL（既有已知） | `test-bunny-preview.py:908 / :262` 等待首轮普通文本响应超时，`terminal=None`；QA 文档自报 V15 与联合提交均失败，本次独立复现一致；后续阶段未运行 |
| JS 离线镜像 | PASS（镜像结果） | 24 个场景、固定 seed `20261230`、预热 1 次、重复 5 次，全部 `deterministic=true`；详见下文与 `SCENARIOS.md` |

> **证据边界**：JS 离线镜像是合成 Node 模型，**不是 Flutter/Dart 实测，也不是 Android 端到端**；Linux Preview 使用临时 Node 24 运行时、宿主 SQLite probe 与模拟模型/桥接，**不是真机、真实账号或真实模型**；真实 Dart 测试由 Flutter 测试框架在宿主机执行，验证 widget/状态逻辑，不产生设备帧率或功耗结论。

## 二、重点核验结果

### 1. 共享设备历史与不同账号的临时状态隔离

- **JS 镜像 `shared_device_owner_isolation`**（n=5，动作中位 0.625 ms，范围 0.615–0.965 ms）：同一设备主聊 `mainSessionId` 与共享正文保持不变，仅 `owner` / `historyScope` 变化为 B；客户端清空 A 的临时草稿（`draftOwnerClears=1`）、附件、选择、引用、未读、任务请求和旧消息前缀，随后只载入 B 的最新 30 行（`loadedBefore=91 → loadedAfter=30`）。动作期请求：state 1 / history 0 / inbox 1；`ownerResets=1`、`historyRequests=0`，未发生跨账号混合。
- **同实体仅代次轮换 `epoch_rotate_keeps_draft`**：范围相同只换 `historyEpoch` 时保留草稿与附件、清选择；旧代次迟到的 history 页被拒绝（`oldEpochPageRejected=true`、`historyRejected=1`），草稿未被误清。
- **切号相同 ID `account_switch_same_id`**：A、B 消息 ID 相同（`m0030..m0119`）时先清空旧消息/游标/草稿/选择/引用/未读/任务请求，再载入 B 最新 30 条；`loadedAfter=30`、`mixedAccountPrefixRows=0`、`crossAccountContamination=false`。对照旧 V15 原始结果（`qa/v16-dsh`）：V15 在该场景保留 90 条混合视图并消耗 2 次 inbox；V16 为 30 条、1 次 inbox（V15/V16 同 Node v22.19.0、同 seed、同重复次数）。
- **切号不同 ID `account_switch_distinct`**：V16 只 1 次 state + 1 次 inbox、0 次 history，载入 30 条；旧 V15 原始结果为 1 state + 3 history + 2 inbox、载入 120 条（旧路径靠 3 页 history 覆盖旧前缀）。V16 明确截断到新账号最新 30 条。
- **真实 Dart**：`bunny_v16_main_test.dart` 与整包 167 项包含切号、同 ID 嵌套更正、迟到 state/inbox/locate、未读、引导撤回等用例并通过；`bunny_v16_main_test.dart` 输出 `five increasing progress snapshots converge` 为 `v16 state=5 progress=5 inbox=0 bytes=30400 reused=true`。
- **Linux Preview**：`test-bunny-v16-main-preview.py` 通过，覆盖共享设备正文/会话不变、profile-A 轮换/换 B/回 A 的 `historyScope` 与 `historyEpoch`、history `before` 回显、运行中轮次旧代次被拒、进程重启后恢复。

### 2. 迟到回执与迟到状态

- **JS 镜像 `late_inbox_cannot_roll_owner`**（n=5）：旧账号 inbox 被闸门延迟到新账号 state 已生效后才返回，迟到 inbox 被丢弃（`lateInboxDiscarded=true`、`ownerRolledBack=false`），新账号草稿 `B draft` 保留，消息全部来自 B。
- **JS 镜像 `late_state_after_new_inbox_owner`**（n=5）：旧账号 state 被延迟，期间 inbox 发现新账号并触发新 state；旧 state 迟到后被 generation 丢弃（`staleStateDiscarded=true`、`loadDiscarded=1`），不能覆盖 B 的消息和草稿。动作期 2 次 state + 1 次 inbox，共 37,256 B。
- **JS 镜像 `late_steer_receipt_after_owner_switch`**（n=5）：旧账号引导回执迟到后被标记 stale（`staleReceiptRejected=true`），不清空新账号草稿（`draftClearedByLateReceipt=false`），不触发旧回执重载。
- **真实 Dart**：17 文件套件包含迟到 state/inbox/locate 与引导回执相关用例，全部通过；V16 仍保留旧响应已发出后的网络读取与 JSON 解析（见风险节）。

### 3. 错页重试与拒绝

- **JS 镜像 `wrong_page_echo_retry`**（n=5）：旧页首次返回错误 `before` 回显，`_readPage` 用同一游标重试一次（`attempts=2`、`readRetries=1`），首次坏页未提交，第二次合法页合并后 `loadedAfter=60`、游标推进且单调；动作期 history 2 次、16,599 B。
- **JS 镜像 `wrong_page_persistent`**（n=5）：同游标连续两次拒绝（`attempts=2`、`historyRejected=1`），`loadOlder` 抛 `FormatException`，`loadedAfter=30`、`cursorUnchanged=true`，不提交坏页。
- **真实 Dart**：`bunny_v16_combined_test.dart` 与主聊测试包含错页回显、同游标重试、迟到与归属校验并通过（优先三文件 24/24 的一部分）；完整 167 项亦通过。

### 4. 进度增加时的 state 与 inbox 请求量

| 验证面 / 场景 | progress 次数 | state 次数 | inbox 次数 | 其他 |
|---|---:|---:|---:|---|
| JS 镜像 `progress_only`（V16） | 5 | 5 | **0** | 95,805 B；`buildsDuringAction=0`、`listIdentityReused=true`、`indexBuildsDuringAction=0`、`indexAppendsDuringAction=0`、`quietSkips=5` |
| JS 镜像 `progress_growth_incremental`（V16，新增） | 5 | 5 | **0** | 95,013 B；每次追加 1 行，`indexBuildsDuringAction=0`、`indexAppendsDuringAction=5`、`buildsDuringAction=5`、`loadedBefore=90 → loadedAfter=95` |
| 旧 V15 原始结果 `progress_only`（`qa/v16-dsh`） | 5 | 5 | **5** | 95,675 B；旧路径每次进度递增仍附带 task/inbox |
| 真实 Dart V16 cost（append=false） | 5 | 5 | **0** | 每轮 `bytes=12500 builds=0 reused=5 replacedRows=0`，6 轮一致 |
| 真实 Dart V16 cost（append=true） | 5 | 5 | **0** | 每轮 `bytes=12500 builds=5 reused=5 replacedRows=0`，6 轮一致 |
| 真实 Dart V15 基线 cost（临时副本对照） | 5 | 5 | **5** | 每轮 `bytes=12875 builds=5 reused=0 replacedRows=450/465`，各 6 轮一致 |

- 仅 activity/read 变化、`active.progress` 不增加时（`progress_activity_only`）：3 次 progress、0 次 state、0 次 inbox、437 B，保留轻量轮询。
- 进度增长路径每轮仍取完整 state（state 5 次），但不再附带 inbox；历史追加走增量索引（`indexAppends=5`），不触发整窗重建（`indexBuilds=0`）。
- 所有宿主字节数仅为合成夹具测量，不可换算为手机网络/电量或帧率。

## 三、退化与风险

1. **窗口外更正/删除仍无权威信号**：`old_modified_deleted` 中旧页修改保持陈旧（`staleModifiedRows=1`），旧页删除与最新窗口内删除合计保留 2 条幽灵行（`ghostDeletedRowsOld=1`、`ghostDeletedRowsLatest=1`、`latestDeletionRemoved=0`），客户端仍保留 90 条而已知 DB 为 1,198 条。V16 将“分页缺口/窗口缺行”按过滤或更正处理，降低误删风险（`falseDeletionsFromPaginationGap=0`），但不能让窗口外修改/删除及时可见；需存储层提供带身份/版本的单调 revision 与显式 tombstone 才能根治。
2. **旧页乱序/漏行不排序不补洞**：`out_of_order_pages` 仍接受 29 条并按返回顺序合并（`nonMonotonicOrder=true`、`orderRepaired=false`），漏掉的 1 条永不加载，游标越过缺口（`cursorAdvancedPastOmittedRow=true`）。合法回显与唯一 ID 校验只防错页/重复，不保证连续覆盖。
3. **迟到响应仍消耗解析成本**：`delayed_response` 中旧 state 与旧 history 仍完成网络读取/JSON 解析（4 次解析、62,542 B），之后被 generation 丢弃（各 1 次）；正确性成立，但移动网络下仍可能产生无效流量/CPU。JS 镜像按源码结构建模，绝对字节数与耗时不等同生产。
4. **600 行桥接上限语义未变**：`disconnect_600` 载入 600 / DB 1,820，移出视图 30 条，随后 `cap_recovery_proof` 可重新取回，证明不是删除；但已加载量、数据库总量与渲染可见行必须分开看，所有场景渲染可见行恒为 12（合成视口）。
5. **Linux Preview 完整入口既有失败**：`test-bunny-preview.py:908` 在 step 1 等待首轮普通文本响应，`:262` 断言 `terminal == 'completed'` 失败（`None`）；QA 文档自报 V15 固定提交与本组代码均失败。本次按原脚本原断言复跑一致，未修改等待或断言，失败后的所有后续阶段 NOT_RUN；不能据此声称完整入口通过。
6. **测试支架与生产差异**：Linux Preview 的 runtime 由临时 Node v24.22.2、临时 npm 依赖、官方源码快照构建；插件生成物使用仓库 `build.mjs` 同逻辑按官方固定 `83d6ef829e74471eef2ab0adfac9fad361c71967` 真实源构建（最初的最小 stub 因缺 `BUNNY_CODE_REVIEW` 导致插件技能失败，已弃用并重建真实产物）；宿主 SQLite probe 通过临时脚本副本生成并用于 FD/WAL 路径。临时副本中 `test-fd-vfs.py` 的 snapshot 附加自测被跳过，因为临时环境没有 verified assets 生成物；这不等于原厂全部自测通过。
7. **JS 镜像非生产字节级复刻**：完整 `bunny-preview.mjs` 的启动/插件依赖不在离线镜像内；镜像只有 `history()` 调用真实 `bunny-store-session.mjs`，其余路由与工具/模型元数据为合成建模，故不能从镜像字节数推导生产流量、帧率或功耗。

## 四、未覆盖

- 未构建 Android ARM64 APK，未运行 Android 模拟器/真机、真实 WebView、真实账号、付费模型或线上服务；没有手机帧率、jank、内存、功耗、系统唤醒数据。
- 未运行全仓库 Flutter/Node/Kotlin 全量测试；未运行 `flutter analyze`；真实 Dart 仅覆盖优先三文件与 Bunny 17 文件。
- 未独立重跑 V15 的全部 Flutter 测试；V15 仅做了 cost 文件对照与旧 JS 镜像原始结果对照。
- Linux Preview 完整 `test-bunny-preview.py` 因既有失败停在 step 1，后续阶段（包括重启与其他场景）NOT_RUN；其余 7 个 probe 专项与插件 owner 脚本通过。
- 未验证真实设备上的切号入口触发时序、后台通知实际延迟、ARM64 高刷与系统唤醒；宿主数据不可换算为这些指标。

## 五、是否建议真机

**建议做 ARM64 Profile 真机专项验证，但不要用本报告替代设备验收。** 优先验证：

1. 共享设备切号（同 `mainSessionId`、相同消息 ID）时草稿/附件/选择/引用/未读/任务请求的清理与旧前缀隔离；
2. 旧代次/迟到 state、inbox、引导回执在新账号生效后的丢弃与草稿保护；
3. 快速滑动与历史前插/错页回显时的列表身份复用、增量索引与内存/帧率；
4. 进度轮询不再附带 inbox 后的后台唤醒、网络请求量与通知延迟；
5. 浏览器并行审批、真实 WebView 与任务通知的实际链路。

## 六、复现命令

### 1. JS 离线镜像（正式结果）

```bash
cd /workspace/v16/dsh-retest
node dsh-go/tooling/bunny-reliability/v16-dsh-retest/run.mjs \
  --root /workspace/v16/dsh-retest-target \
  --seed 20261230 --warmup 1 --repeats 5 \
  --out docs/research/v16-dsh-retest/raw/v16-retest-results.json
```

- 本次正式运行 Node v22.19.0（与旧 V15 结果同版本）；`node:sqlite` ExperimentalWarning 属预期。
- 预期：24 场景、每场景 n=5、`deterministic=true`、退出码 0。

### 2. 真实 Dart（仓库外临时副本，不改工作树与锁文件）

```bash
T=/workspace/.mcode03-tmp/v16-dsh-retest-flutter
cd "$T/dsh-go/app"
export PUB_CACHE=/workspace/.tools/pub-cache
export DSH_TEST_FONT_DIR=/workspace/.tools/fonts
/workspace/.tools/flutter/bin/flutter --no-version-check test --no-pub \
  --concurrency=1 -r expanded \
  --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true \
  test/bots/bunny_{v16_main,v16_cost,history,history_hub,home,home_state,timeline,chat_interactions,scrolling,poll_policy,poll_wiring,v15_work,v9_idle,v9_render_idle,performance,v8_performance,permission_panel}_test.dart
```

- 优先三文件（24 项）命令：只列 `test/bots/bunny_v16_main_test.dart test/bots/bunny_v16_combined_test.dart test/bots/bunny_v16_cost_test.dart`。
- 本次结果：优先三文件 `+24: All tests passed!`；17 文件 `+167: All tests passed!`。
- V15 基线 cost 对照：在独立临时副本备份 V16 的 `dsh-go/app/lib/bunny`，复制 `/workspace/v16/flutter-v15-baseline/dsh-go/app/lib/bunny` 后只运行 `test/bots/bunny_v16_cost_test.dart`，运行后恢复临时副本；V15 worktree 自身保持干净。本次输出每轮 `states=5 progress=5 inbox=5 bytes=12875 builds=5 reused=0 replacedRows=450/465`，12 轮全部通过。

### 3. Linux Preview（临时环境）

本次临时目录 `/workspace/.mcode03-tmp/linux-preview`（不提交生成物）；关键步骤：

```bash
B=/workspace/.mcode03-tmp/linux-preview
N=$B/dsh-go/tooling/android-node-probe
export PATH="$B/node24/bin:$PATH"
# 1) Node v24.22.2、npm 依赖、better-sqlite3 归档校验、787f87af 源码快照已准备
# 2) 宿主 SQLite probe 与 wrapper 已生成（临时 test-fd-vfs.py 副本适配后）
# 3) 真实官方插件产物按仓库 build.mjs 逻辑由官方 83d6ef 源码构建
# 4) 生成 Preview runtime：
cd "$N"
node test-bunny-store.mjs --preview "$B/runtime" "$B/src"
# 5) V16 主聊专项：
BUNNY_V11_COMPOSER=1 python3 -B test-bunny-v16-main-preview.py \
  "$B/runtime" "$N/build/libmbot_sqlite_probe.so" "$N/build/sqlite-probe/wrapper.cjs"
# 6) 其余专项与插件 owner：
for s in v16-main permissions chat main-browser dispatch-browser chief workbench; do
  BUNNY_V11_COMPOSER=1 python3 -B "test-bunny-$s-preview.py" \
    "$B/runtime" "$N/build/libmbot_sqlite_probe.so" "$N/build/sqlite-probe/wrapper.cjs"
done
BUNNY_V11_COMPOSER=1 python3 -B ../bunny-plugins/test-owner-preview.py \
  "$B/runtime" "$N/build/libmbot_sqlite_probe.so" "$N/build/sqlite-probe/wrapper.cjs"
# 7) 完整入口（已知失败，预期非零退出）：
python3 -B test-bunny-preview.py \
  "$B/runtime" "$N/build/libmbot_sqlite_probe.so" "$N/build/sqlite-probe/wrapper.cjs"
```

- 本次结果：`test-bunny-v16-main-preview.py` 输出 `PASS: shared device timeline, scope and epoch, cursor echo, restart`；7 个 probe 专项 + owner 共 13 条 PASS；完整入口按预期在 `:908/:262` 失败，后续阶段 NOT_RUN。
- 临时环境的完整步骤、插件真实构建与支架差异记录在 `ADAPTATIONS.md`。临时生成物摘要：`runtime.mjs` 4,442,538 B（SHA-256 `68092cfa45a59036956280d1ca111c1298fc40a3f2efede35b6a14e9a4bd7f67`）、真实 `official.generated.mjs` 1,009,999 B、真实 `mobile.generated.mjs` 1,661,444 B、宿主 `libmbot_sqlite_probe.so` 2,471,736 B、`wrapper.cjs` 26,951 B。

## 七、证据路径

- 本报告：`docs/research/v16-dsh-retest/SUMMARY.md`
- 24 场景指标与 V15/V16 对照：`docs/research/v16-dsh-retest/SCENARIOS.md`
- 夹具适配与 Linux Preview 环境说明：`docs/research/v16-dsh-retest/ADAPTATIONS.md`
- 正式 JS 原始结果（n=5）：`docs/research/v16-dsh-retest/raw/v16-retest-results.json`
- 真实测试/Preview 输出摘录：`docs/research/v16-dsh-retest/raw/verification-log.md`
- 夹具与一键复现：`dsh-go/tooling/bunny-reliability/v16-dsh-retest/run.mjs`、`README.md`
- 旧 V15 原始结果与旧报告（只读，未修改）：`qa/v16-dsh @ 8bb6e3e6` 的 `docs/research/v16-dsh/` 与 `dsh-go/tooling/bunny-reliability/v16-dsh/`

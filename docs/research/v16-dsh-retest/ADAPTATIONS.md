# V16 复验适配与临时环境记录

本文件记录本次复验对旧工具/临时环境的全部适配，确保旧分支、只读被测工作树与产品代码均未被修改；行为断言未放宽。

## 1. JS 离线镜像适配（相对 `qa/v16-dsh @ 8bb6e3e6`）

- 旧夹具完整保留在 `qa/v16-dsh` 的 `dsh-go/tooling/bunny-reliability/v16-dsh/`，旧结果保留在 `docs/research/v16-dsh/raw/v16-results.json`，本次未修改。
- 新夹具位于 `dsh-go/tooling/bunny-reliability/v16-dsh-retest/`，复制旧夹具后在独立副本中按联合提交 `cc5a6d9b` 的协议适配：

### 服务端 `lib/server.mjs`

- 加入联合协议可选身份字段：`mainSessionId`、`historyScope`、`historyEpoch`；`state`、`history`、`progress`、`task/inbox` 返回相应身份/代次字段。
- `history` 支持并回显 `before` 游标；增加 history 归属/身份校验，拒绝旧 owner、旧 scope 或旧 epoch 的页面。
- `switchSession` / `switchOwner` 支持改变身份、仅轮换 epoch（同身份共享设备场景）与切换 owner；新增 `overrideNextHistoryPage` 复现错页回显。
- 增加迟到 state/inbox 响应的闸门，复现迟到响应在新 owner/新 state 生效后到达的顺序；保留旧工具的全部合成数据与 SQLite 投影方式。

### 客户端 `lib/client.mjs`

- 新增 `HistoryIndex` 及 `tailOverlap` / 增量 `append`，复现联合提交的尾窗深比较与增量索引；新增 `reconcileBunnyWindow`。
- 增加 `_bindOwner` 归属切换完整清理：消息、游标、草稿、附件、选择、引用、未读、任务请求；同身份仅代次轮换时保留草稿与附件、清选择。
- 增加 `_sameSnapshot`、`_visibleRun`、`_readPage` 同游标重试一次与重复失败拒绝、回显/归属/ID 校验、`_pastCursors` 防环。
- `progressOnly` 路径跳过 inbox；进度递增但历史不变时复用主聊列表与索引；历史追加时走增量索引并按需更新主聊。
- `locate` / `fetchOlder` 校验归属与代次/游标。

### 场景与断言

- 旧 16 个场景保留名称，但逐项改为联合提交行为断言（例如切号后清空旧前缀、同 ID 不混合、旧页缺行不误删、进度递增不附带 inbox 等），未放宽任何断言。
- 新增 8 个场景：`wrong_page_echo_retry`、`wrong_page_persistent`、`epoch_rotate_keeps_draft`、`shared_device_owner_isolation`、`late_inbox_cannot_roll_owner`、`late_state_after_new_inbox_owner`、`late_steer_receipt_after_owner_switch`、`progress_growth_incremental`。
- 正式运行固定 seed `20261230`、warmup 1、repeats 5，24 个场景全部 `deterministic.result/metrics/workload = true`。
- 为便于与只读旧 V15 原始结果对照，正式 JS 运行使用 Node v22.19.0（与旧结果一致）；Linux Preview 运行时使用 Node v24.22.2，两者分开报告。

## 2. 真实 Dart 测试环境适配

- 为不修改只读被测工作树与仓库锁文件，将 `dsh-go/app`、`dsh-go/packages`、`packages/mbot_settings` 与已有 `.dart_tool`/插件依赖复制到仓库外临时目录 `/workspace/.mcode03-tmp/v16-dsh-retest-flutter`，使用 `/workspace/.tools/flutter/bin/flutter --no-pub` 运行。
- 优先三文件 24 项通过；随后按 QA 文档列表运行 Bunny 17 文件 167 项通过。
- V15 基线 cost 对照只在临时副本中进行：先备份临时副本 `dsh-go/app/lib/bunny` 为 `bunny.v16bak`，复制只读 V15 worktree `/workspace/v16/flutter-v15-baseline/dsh-go/app/lib/bunny`（该 worktree 保持干净、未修改），只运行 `test/bots/bunny_v16_cost_test.dart`，运行结束后恢复 `bunny.v16bak` 并确认 V16 新增文件存在。临时副本与只读工作树均未提交或改动。
- V15 基线输出与 V16 输出：
  - V15：`COST append=false round=0..5 states=5 progress=5 inbox=5 bytes=12875 builds=5 reused=0 replacedRows=450`；`append=true` 为 `replacedRows=465`；12 项全部通过。
  - V16：`append=false round=0..5 states=5 progress=5 inbox=0 bytes=12500 builds=0 reused=5 replacedRows=0`；`append=true` 为 `builds=5`；12 项全部通过。

## 3. Linux Preview 临时环境与适配

全部位于 `/workspace/.mcode03-tmp/linux-preview`，未写入只读工作树，也未修改仓库锁文件/构建脚本。

### 3.1 运行时、依赖与源码

- Node v24.22.2（含头文件）解压到 `$B/node24` 与 `$N/build/node-headers`。
- `model-sdk-probe` 与 `mobile-runtime-bundle` 的锁定 npm 依赖安装：`esbuild 0.28.2`、`drizzle-orm 0.45.2`、`re2js 2.11.0`；`better-sqlite3 12.11.1` 官方归档 SHA-256 校验通过。
- 从只读官方快照 `MiniMax-AI/minimax-code @ 787f87af8420e55fb7f3c51e254db696e6eb3ab2` 解压到 `$B/src`，供 `test-bunny-store.mjs --preview` 的输入校验与构建使用。
- 宿主 SQLite probe：在临时副本中通过 `test-fd-vfs.py --node-probe` 的宿主 g++ 路径生成 `$N/build/libmbot_sqlite_probe.so` 与 `build/sqlite-probe/wrapper.cjs`。
- 临时副本的 `test-fd-vfs.py` 只做环境适配：复制 probe 库后提前返回，跳过依赖尚未生成的 `build/verified-assets/node-fd-probe.cjs` 的 snapshot 附加自测；仓库原脚本未修改。该跳过不能写成原厂全部自测通过。

### 3.2 插件生成物：从最小 stub 修正为真实官方构建

- 早期为启动 Preview 曾创建最小 `official.generated.mjs` stub 并用 esbuild 生成 `mobile.generated.mjs`；该产物缺少 `BUNNY_CODE_REVIEW` 定义，运行到插件技能接口时返回缺少 `items` 的错误（`test-bunny-preview.py` step 0 抛出 `KeyError: 'items'`）。
- 为使用真实插件行为，下载官方固定提交 `MiniMax-AI/minimax-code @ 83d6ef829e74471eef2ab0adfac9fad361c71967` 源码到 `$B/src83`，在临时目录复制仓库 `dsh-go/tooling/bunny-plugins/build.mjs` 的构建逻辑（去掉 git 检查，改用字面固定 pin `83d6ef...`；读取真实 `local-runtime/assets/skills/code-review/SKILL.md`；按原公式生成 `BUNNY_READER`；生成真实 notices），由 `$B/build-plugins-real.mjs` 生成：
  - `official.generated.mjs` 1,009,999 B（SHA-256 `2d426c920ce7302e6cd3c0cfe9b88aee19b188d67473678d599f37ebab38d2d2`）；
  - `mobile.generated.mjs` 1,661,444 B（SHA-256 `d4a8ea027940c6689159f0d2e035cf92375e706bfa3dfb8672efd5cd7b350edb`）；
  - `mobile-notices.generated.txt` 62 KB（真实许可清单）。
- 说明：官方 `83d6ef` 是仓库 `bunny-plugins/build.mjs` 与文档钉住的插件构建源；`787f87af` 是 Preview/store 测试输入校验钉住的官方参考源码；两者按原仓库设计分开使用。临时构建脚本不进入仓库，仓库 `build.mjs` 未改。
- 重建 real runtime 后，插件技能接口恢复正常，上述 `KeyError` 消失。

### 3.3 Preview 生成物摘要与运行结果

- 生成 Preview runtime：`node test-bunny-store.mjs --preview "$B/runtime" "$B/src"`，产物：
  - `runtime/runtime.mjs` 4,442,538 B，SHA-256 `68092cfa45a59036956280d1ca111c1298fc40a3f2efede35b6a14e9a4bd7f67`；
  - `libmbot_sqlite_probe.so` 2,471,736 B，SHA-256 `b6bb845579a8fab256d6ba31eb756ec5711f5f337c777a6e05d02a2f5b0cccab`；
  - `wrapper.cjs` 26,951 B，SHA-256 `9ca6d7352250280da62367ce5324b36871f2faef6f144dd33ab4dd9775b891ed`。
- `BUNNY_V11_COMPOSER=1 python3 -B test-bunny-v16-main-preview.py ...`：PASS（shared device timeline, scope and epoch, cursor echo, restart）。
- 其余 7 个 probe 专项 + 插件 owner 脚本：v16-main、permissions（2 条）、chat、main-browser、dispatch-browser、chief（5 条）、workbench、owner，共 13 条 PASS，退出码均为 0。
- 完整 `test-bunny-preview.py`：按原脚本原断言运行，在 `:908 / :262` 失败（等待首轮普通文本超时，`terminal=None`，期望 `completed`），与 QA 文档自报 V15/联合提交既有失败一致；失败后续阶段 NOT_RUN。

## 4. 未做的适配与边界

- 没有修改产品代码、依赖、锁文件、CI、签名、上游 pin、旧测试断言或只读被测工作树。
- 没有把临时 Preview 环境、生成物、stub、Node 缓存或日志提交进仓库；只有研究文档与独立夹具进入允许目录。
- 所有宿主测量保持为宿主/合成数据口径，不换算为手机帧率、功耗或系统唤醒；未构建 APK 或连接真实设备/账号/模型。

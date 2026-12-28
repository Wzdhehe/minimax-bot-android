# 测试与 66 分钟真实墙钟稳定性 soak

## 环境

- 主机：Linux x86_64（2 vCPU，5 GiB RAM 上限）
- Node：`v22.19.0`（仓库目标文档基线为 Node 24.22.3；`node:sqlite` 在本机输出 ExperimentalWarning，仅影响本地 SQLite 接口的实验标签，未用原生 sqlite3 CLI）
- Python：3.11.2（仅用于辅助生成/比较，不参与产品路径）
- 缺失：java / javac / kotlinc / dart / flutter / certutil / sqlite3 / adb / gradle / Android SDK / JVM；因此 Android/Flutter/Kotlin/WebView/原生 Guest 相关项均为 BLOCKED 或静态确认，不折算为通过。环境快照见 `dsh-go/tooling/bunny-reliability/v12-combined-final/evidence/environment.txt`。
- 未使用真实付费模型、真实账号、真实凭据、真实外网搜索/市场/Git 下载；所有测试为合成 ZIP、内存或临时 SQLite、假传输与本地进程。

## 独立测试（dsh-go/tooling/bunny-reliability/v12-combined-final）

汇总文件：`evidence/test-summary.json`；逐文件原始 TAP：`evidence/tap/*.tap`。

9 个文件由 `run-all.mjs` 以有界并行池执行（默认 `--concurrency=4`，每个文件独立 Node 进程、文件内 `--test-concurrency=1`；可用 `--concurrency=1` 串行复跑）；本次并行墙钟 **11,272 ms**。下表耗时为并行环境下单文件耗时（含同批竞争），不作为串行之和。

| 文件 | 用例 | 通过 | 耗时(ms) | 重点 |
| --- | --- | --- | --- | --- |
| t01-plugin-isolation.mjs | 5 | 5 | 5382 | identity 严格校验；A/B/local 切换、离线、重复登录、重启隔离；30 轮冷启动清 receipt；损坏行隔离/删除与坏回滚备份拒绝；V1 legacy 隔离与 builtin 设备级开关迁移 |
| t02-plugin-lifecycle-mcp.mjs | 3 | 3 | 2401 | 多技能 ZIP 单技能 epoch 隔离、更新/回退不复活 disabled、发布默认停用；Git 两步确认与 origin 绑定、恶意坐标/坏 ZIP/假市场拒绝；MCP 批准一次性、重复/旧 generation 拒绝、插件禁用撤权且无 tools/call |
| t03-chat-workbench-history.mjs | 3 | 3 | 11259 | 150 条历史全分页无重复/插入游标稳定/重启续读/search-read 有序/summary 边界；taskOrigins 崩溃窗口与触发器；taskRefs 形状与 scope/archived 拒绝；composer owner/session/model/ticket/技能集绑定与注入转义 |
| t04-permission-matrix-races.mjs | 3 | 3 | 1073 | 18 组 mode×工具矩阵；权限卡字段/摘要绑定/一次性认领/迟到/撤销/中断恢复/receipt 最小化；审批 FIFO 取消与过期跳过、ask 过期/skip、HTTP 错误闭集 |
| t05-web-search-boundary.mjs | 3 | 3 | 151 | 默认 schema 无 provider；SearXNG host/version 校验与确定性公共目标；consent 全等且未同意 0 发送；闭集错误码；web_fetch untrusted/truncated；browser 参数规范化/敏感 URL 拒绝/sticky latch/owner |
| t06-ubuntu-idle-residual.mjs | 2 | 2 | 397 | Ubuntu 三模式 highRisk、lease 绑定、denied release、stale/重连旧批准无法执行；Node 子进程 unref 定时器与诊断环上限、无 SECRET |
| t07-long-history-cold-start.mjs | 2 | 2 | 3748 | 200 条历史分段/重复 cursor/25 次 search+around/非法 id；12 轮插件冷启动 `114.2–144.5 ms`（4 并行 worker 下），每轮 5 次会话进入退出与单技能 off/on |
| t08-diagnostics-redaction.mjs | 2 | 2 | 129 | 错误码/别名/未知码闭集；模型 retry/finish、工具 unknown/超大/坏 JSON、turn/executor；环 96/24/32、序列递增、审批 32-bit HMAC、自由文本零保留 |
| t09-task-parallel-permissions.mjs | 2 | 2 | 200 | 2 任务并行审批隔离、错会话/错版本/重复/非法 decision 拒绝、反向 allow/deny 只恢复各自任务；取消 pending 请求后迟到批准关闭；迟到过期 0 claim；允许后执行失败记 failed 且不可重放 |
| **合计** | **25** | **25** | — | 0 失败 / 0 跳过 / 0 取消 |

说明：t09 的任务调度器夹具内核复用于既有 `bunny-task-scheduler.test.mjs` 的 `createWorld/permissionAsk`（在 `lib/scheduler-world.mjs` 头部注明来源），保持产品代码未改；测试断言为独立新增。

## 既有套件回归对照（只复跑，不改断言）

汇总文件：`evidence/regression-summary.json`；TAP：`evidence/regression/*.tap`。

| 套件 | 通过/总数 |
| --- | --- |
| bunny-task-scheduler.test.mjs | 45/45 |
| bunny-history.test.mjs | 12/12 |
| test-bunny-workbench-v12.mjs | 6/6 |
| test-bunny-permission-decisions.mjs | 1/1 |
| test-bunny-v11-composer.mjs | 22/22 |
| test-bunny-search-v8.mjs | 24/24 |
| test-bunny-web-v7.mjs | 3/3 |
| test-bunny-mcp-android.mjs | 12/12 |
| test-bunny-runtime-diagnostics.mjs | 4/4 |
| bunny-ubuntu/test/tools.test.mjs | 6/6 |
| bunny-plugins/store-owner.test.mjs | 6/6 |
| bunny-plugins/store-v10.test.mjs | 15/15 |
| bunny-plugins/store-v11.test.mjs | 13/13 |
| **合计** | **169/169** |

## 66 分钟真实墙钟稳定性 soak

- 命令：`node soak/soak.mjs --duration=3960 --tag=soak --out=evidence`（后台独立进程，PID 记录于 `evidence/soak.pid`，日志 `evidence/soak.log`）。
- 开始/结束（UTC）：`2026-12-28T15:44:23.031Z` → `2026-12-28T16:50:23.061Z`
- 实际墙钟：`3960.03 秒`（请求 3960 秒 / 66 分钟，实测 >60 分钟）；迭代 `35,736`（约 `9.02 次/秒`）；错误 `0`，errorList 空。
- 覆盖特性计数（`soak-summary.json` `features`）：plugin_owner_switch=1,430；plugin_store=35,736；permission_store=35,736；permission_matrix=35,736；web_tools=35,736；publication=7,148；diagnostics=11,912；fixture_cleanup=715；plugin_install=1；另 `publishCalls=14,296`、`pluginSwitches=1,430`。
- 内存/资源（`soak-analysis.json`）：
  - RSS：首 `87.5 MiB（91,770,880 B）`，末 `159.5 MiB（167,219,200 B）`，峰值 `159.5 MiB`；首四分位均值 `121.1 MiB（127,017,338 B）`，末四分位均值 `145.8 MiB（152,868,832 B）`（末/首四分位 +20.4%）
  - heapUsed：首 `17.9 MiB（18,780,184 B）`，末 `35.7 MiB（37,423,936 B）`，峰值 `44.5 MiB（46,654,984 B）`；首四分位均值 `25.7 MiB（26,906,169 B）`，末四分位均值 `33.5 MiB（35,158,208 B）`（末/首四分位 +30.7%）
  - external：首 `3.9 MiB（4,054,153 B）`，末/峰 `21.3 MiB（22,352,761 B）`；arrayBuffers 末值 18.0 MiB（18,908,130 B）
  - 最终 DB 大小 `73,728 B（72 KiB）`；最终行数 `{"permissions":37,"plugins":2}`（permissions 由夹具周期清理约束；plugins=2）
  - 采样数 `263`（覆盖 3,959.5 秒），采样间隔约 15 秒；分析见 `evidence/soak-analysis.json`
- 夹具边界：仅合成 ZIP + 临时 SQLite（位于 `evidence/.soak-*`，结束时删除）；每 50 轮删除已完成权限行（`715` 次），内存中采样数组上限 480 行；不访问网络、不调用真实模型、不创建真实账号；终止后 `tempDirRemoved: true`、`bounded: true`。因此不把测试自身清理行为或内存增长误归因为产品泄漏；同时在报告中保留未清理前权限表的 V4 遗留观察（见 03-DEFECTS.md）。

### 对 soak 结果的解释（需与真机区分）

- 主机 Node 进程在 66 分钟连续循环中 0 错误（35,736 轮）、无未预期异常堆积、行数有界（permissions=37、plugins=2）；heap 末四分位相对首四分位 +30.7%、RSS +20.4%，低于校验器 +200% 的有界门槛，但末值高于末四分位均值且 external/arrayBuffers 末值升至 21.3/18.0 MiB（首值 3.9/0.6 MiB），增长来源在本夹具中未进一步拆分；因此**不宣称零增长/零泄漏**，只确认未触发无界增长门槛。该结果**不等价于 Android 进程/WebView/Flutter 图像与原生内存行为**，真机长时静置时须复测。
- 为满足“测试夹具必须有界”，夹具每 50 轮主动清理 completed 权限行（715 次）；这不是产品行为，产品权限表保留策略见 03-DEFECTS.md 的 OBS-01。
- 夹具主动清理 completed 权限行以满足“测试夹具必须有界”的要求；产品对权限表的保留策略与此不同，见 03-DEFECTS.md 的 OBS-01。
- 本次 soak 未调用真实模型/网络，因此不能替代真实网络失败、系统后台冻结、低内存杀进程的真机稳定性测试。

## 复跑方法

```bash
cd /workspace/review/repo-v12
node dsh-go/tooling/bunny-reliability/v12-combined-final/run-all.mjs        # 默认 --concurrency=4（有界并行）
node dsh-go/tooling/bunny-reliability/v12-combined-final/run-all.mjs --concurrency=1  # 如需串行复跑
node dsh-go/tooling/bunny-reliability/v12-combined-final/run-regression.mjs
(
  cd dsh-go/tooling/bunny-reliability/v12-combined-final/soak && \
  setsid nohup node soak.mjs --duration=3960 --tag=soak --out=../evidence > ../evidence/soak.log 2>&1 &
)
node dsh-go/tooling/bunny-reliability/v12-combined-final/soak/analyze.mjs
node dsh-go/tooling/bunny-reliability/v12-combined-final/verify.mjs
```

前置：若要复跑依赖 `mobile.generated.mjs` 等生成物的插件/回归测试，需要已构建的插件缓存与临时符号链接（方法见 `dsh-go/tooling/bunny-reliability/v12-combined-final/README.md`；提交中不包含这些链接或生成物）。独立测试本身不依赖 Android/Flutter 工具链。

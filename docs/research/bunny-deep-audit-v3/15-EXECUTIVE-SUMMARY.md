# 15 — 执行摘要（Executive Summary）

- 任务：T-MCode-Bunny-Deep-Audit-V3
- 审计日期：2026-12-27
- 移动端仓库/分支：`Wzdhehe/minimax-bot-android` / `feat/t-plugins`
- 固定快照（详见 `CHECKPOINT.json`）：
  1. **官方 main**：`MiniMax-AI/minimax-code@83d6ef829e74471eef2ab0adfac9fad361c71967`（2026-12-18T09:00:05Z）
  2. **官方最新 release**：`v0.8.5`（published 2026-12-07；commit 因 GitHub API 限流未解析，标 UNKNOWN）
  3. **移动端产品 fork pin**：`mcode-webui/minimax-code@97818b2890b4acae1c6bd1200a226ff506680628`（2026-10-31；经 `upstream-runtime-pin.mjs` 钉住；无 Bunny 文件、无 assignment_create）
  4. **Preview 打包所钉官方快照**：`MiniMax-AI/minimax-code@787f87af8420e55fb7f3c51e254db696e6eb3ab2`（2026-12-12；9 处上下文核心目录/文件与官方 main 逐字节相同）
  5. **移动端自研宿主**：`dsh-go/runtime/minimax-bot-host/bunny-*.mjs` + `dsh-go/tooling/android-node-probe/bunny-*.mjs`
- 移动端基线：`bf0c346062fe278a0be7203ca86ef613ccc5e0c8`（2026-12-26T08:13:51Z）

本次审计只新增 `docs/research/bunny-deep-audit-v3/` 与 `dsh-go/tooling/bunny-reliability/v3/`，未修改任何产品源码、既有测试、CI、pin、权限策略、HANDOFF 或 Roadmap。

## 1. 一句话结论

官方 Bunny 的三大系统（Chief / Memory / Context）在移动端都有**可工作的自研实现**（Stage 4 的 18 个测试文件、33 个用例全部通过，覆盖报告唤醒、自动复核、追加/恢复、偏好冲突、删除一致性、账本、多次压缩、模型/强度切换、预算不足、工具边界、取消、进程终止、工具结果卸载、子任务隔离），但与官方 `83d6ef82…` 存在 **47 项有证据的差异**（26 DIFFERENT / 12 PARTIAL / 9 MISSING，全部为静态源码对照 `STATIC`）；两者不是同一套上下文/记忆协议，产品入口当前也没有直接使用官方 main 的 Bunny 栈（Preview 使用自研宿主并钉 `787f87af…`，产品 fork pin 无 Bunny）。最需要优先处理的是**模型切换时的上下文保护**、**出站消息归一化**、**压缩触发分层**、**交接头/保留内容完整性**以及**删除/遗忘/重置一致性**。

## 2. 分阶段核心发现

### Stage 1 — Chief（C01–C10，`01`–`04` 号文档）

- **运行来源**：官方 main 的 Bunny 是 `packages/local-runtime-v2` + `packages/harness` + `packages/agent-tools` 的桌面栈；移动端产品入口不使用官方 main 栈（Preview 钉 787f87af，fork pin 97818b28 无 Bunny）。移动端 Bunny 是自研 `bunny-*.mjs`（`04-CHIEF-GAP.md` C-G19）。
- **提示词与状态**：官方 630 行分段资产 + runtime-facts + 多分片状态块写入规范历史隐藏消息；移动端是 3 段短硬编码 + 片段拼接，状态简版 JSON 拼进系统提示词，无环境事实块（C-G01/C-G02/C-G03）。
- **工具面**：官方主对话 39 个桌面工具、按角色权威表裁剪；移动端另有一套虚拟文件/交付物/浏览器/手机/`run_code`/MCP 等扩展工具（MOBILE_ADAPTED，不判缺陷）（C-G09/C-G10）。
- **任务契约**：官方 `assignment_create` 必填 `title/content/user_words/done_when{text,check}` 并有独立 verdict 门（默认关）；移动端单 `prompt` 必填、默认可用 `review_of` 与自动复核/返工开关；`send_to_user` 缺 `quote_question`（C-G13/C-G16/C-G18）。
- **报告与唤醒**：官方报告含用户原话/完成标准/交付物与证据分组，7 类 wake reason 写隐藏行；移动端报告字段较少，唤醒走自研 summary 队列（C-G08/C-G12）。Stage 4 T01/T02 实测移动端该路径可正确去重、合并、降级。
- **并发**：官方 20 槽；移动端默认 2 槽（另有 child_limit 4），属移动资源适配但语义需登记（C-G11）。

### Stage 2 — Memory（M01–M10，`05`–`08` 号文档）

- **记忆写入**：官方 Bunny 有文件记忆服务（空闲 30 分钟 lint + `remember` 工具 + 每日整理）；移动端是单文档 notes 表 + 规则提取 + **每次写入都要用户审批**（M-G01/M-G02）。移动端永远不会出现未经批准的长期记忆（隐私优势）。
- **工作账本**：官方 working-state 服务有完整生命周期（kind/scope/status/closedAtMs/7 天关闭展示/expires/supersede/事件/免回合计数）；移动端只有压缩期 `bunny_context_notes`（5 种 kind、关闭即不注入、无 scope、无 TTL）加审批式 `work_ledger` 工具（M-G03/M-G04/X-G07）。
- **检索**：官方使用 SQLite FTS5 + BM25（30 天时间半衰期、每页 8 条、3000 token 预算）；移动端 `bunny-history.mjs` 为线性扫描 + 子串匹配（每页 48 行、最多扫 1536 行），长会话可能静默搜不到更早消息（M-G06）。
- **媒体记忆**：官方有媒体描述表并被搜索索引复用；移动端无描述表，只能经审批 `mmx` 在当轮产生识别文本（M-G07/X-G08）。
- **删除与遗忘**：官方有 `forgotten.md` 墓碑、按文本/按会话遗忘、重置作用域与保留期治理；移动端有文本指纹抑制（仅同文本）与 `invalidateHistory`，但无按文本遗忘 API、无保留期清理（M-G08）。T07 实测 `invalidateHistory` 本身清派生/child/checkpoint、保留 curated notes、延迟提交返回 conflict。
- **存储**：官方两库分离（主库 + `bunny.sqlite`）且有版本迁移；移动端自研表加在主库、模块内幂等 DDL 无版本表（M-G10）。
- **开关语义**：官方关闭记忆则整个记忆块为空；移动端关闭长期偏好后账本条目仍注入（M-G05）。

### Stage 3 — Context（X01–X08，`09`–`12` 号文档）

- **压缩形态**：官方在下一 Turn 开始时用交接头真实替换历史前缀（`compactionSummary` 角色），含状态/事项/检索/时间线索与保留文本；移动端不重写原始仓库，每轮把五段摘要 + active notes 作为一条 system 消息注入未覆盖轮次之前（X-G01/X-G02）。
- **预算公式**：官方分段预算用 `E=W−min(maxOut,W/4)`、`S=0.6E`、`B=min(0.2S,25k)`、份额 30/22/20/10/10/8、`hardLine=automaticTriggerAt`；移动端是 `safety=5%W`、`available=W−outputReserve−safety−fixed`、`trigger=0.75×available`、`retained=0.6×available`，只有两档阈值，无“硬线照发 + 后台重建”层（X-G03/X-G09）。
- **压缩协议**：官方 11 条规则 + 五段严格标题 + `<ledger_delta>` + `<media_descriptions>` + 八段 TASK 阶梯 checkpoint（可软回退/stale repair）；移动端五段（task 八段）+ 账本块、无媒体块、自有 kind（decision/artifact_ref）、无 scope/7 天关闭期（X-G05/X-G06/X-G07）。
- **恢复**：移动端在摘要/账本持久化与 checkpoint digest 自愈上**强于**官方（官方 pending 只在内存、交接头在消息仓库）；T15 用真实子进程 SIGKILL 验证了移动端无部分提交、重启复用、投影篡改自愈。官方则多了提交前 `segmentPrefixDigestOf`/`segmentId` 校验与 stale repair（X-G11）。
- **模型切换**：官方有 Turn 前缀冻结（model-changed/TTL/工具设置变化等刷新原因）、`model_switch` 后台触发、跨模型请求裁剪（65%→50%、保护最近 5 轮工具、prefix-bound 跳过）；移动端每步重建提示、无前缀冻结、无跨模型裁剪（X-G13/X-G14）。T10/T11 实测移动端窗口重算、输出收缩、锚点隔离本身正确。
- **出站归一化**：官方 `outbound-message-normalizer.ts` 处理 thinking 三档、媒体降级、孤立 toolResult、错误图、退化图；移动端未发现对应投影层（X-G15）。
- **动态输出**：官方每次调用按剩余预算与 thinking 预算扣减 `max_tokens`（anthropic）；移动端只在规划层预留 thinking，无 per-call 扣减与 1-token 应急回退（X-G16）。
- **工具结果与异常**：官方有 256 KiB 工具结果水印触发、紧急重建四级、失败分类；移动端只有 `omitOldestLargeToolOutput`（最旧、可重取、≥200 token）、`compactSteps` 成对压缩与同步硬顶循环（X-G17）。T17 实测卸载白名单/占位符/持久化副本不变与成对压缩正确。
- **压缩成本**：官方压缩模型可配置（off/cache_expired/always、共享前缀、TTL）；移动端一律用当前模型、正常压缩 effort none（X-G12）。

## 3. 差异统计（不输出完成百分比）

| 阶段 | 差异数 | DIFFERENT | PARTIAL | MISSING | 证据等级 |
|---|---|---|---|---|---|
| Chief | 19 | 11 | 6 | 2 | 全部 STATIC |
| Memory | 11 | 8 | 2 | 1 | 全部 STATIC |
| Context | 17 | 7 | 4 | 6 | 全部 STATIC |
| **合计** | **47** | **26** | **12** | **9** | **全部 STATIC** |

说明：证据等级统计针对差异报告本身。Stage 4 的 18 项行为测试另有 `EXECUTED_MOBILE` 证据（33/33 通过）；官方侧全部保持 STATIC/BLOCKED（原因见 §5）。

## 4. 第四阶段可执行行为验证

- 位置：`dsh-go/tooling/bunny-reliability/v3/tests/`（`_lib.mjs`、`_scheduler-world.mjs`、`t01`–`t18`）；详见 `13-BEHAVIOR-TESTS.md`。
- 结果：**18 个文件、33 个用例、33 pass / 0 fail**，串行运行，总耗时约 2.4 s。
- 覆盖：T01 任务完成汇报、T02 两报告汇总、T03 自动复核返工、T04 追加继续、T05 失败恢复、T06 偏好冲突、T07 删除一致性、T08 账本增量、T09 多次压缩事实保留、T10 窗口切换、T11 思考强度、T12 预算不足、T13 工具边界、T14 压缩取消、T15 压缩进程终止（真实子进程 SIGKILL）、T16 工具目录预算、T17 大工具结果卸载、T18 子任务上下文隔离。
- 方法约束：全部调用移动端真实产品模块与真实 SQLite；模型/任务/消息均为本地替身与合成数据；没有重新实现官方算法冒充官方证据；官方 TypeScript 因缺 workspace `node_modules`/构建无法运行，保留静态证据并明确 BLOCKED。

## 5. 官方侧未执行的原因与残留 UNKNOWN

- 官方是 TypeScript workspace（包名 `@mavis/*`），需要 `pnpm` 安装与 TS 构建；沙箱无其 `node_modules`/构建产物，且任务禁止安装 Android/Flutter SDK、禁止调用真实收费模型、禁止重实现官方算法当官方证据。因此官方运行时行为不由本审计执行。
- 官方 `v0.8.5` 的 commit 未解析（GitHub API 限流）。
- 移动端 `dsh-go/tooling/mobile-runtime-bundle/node_modules` 缺 `re2js`：`bunny-actions.mjs`、`bunny-preview.mjs`、`bunny-file-tools.mjs`、`bunny-permissions.mjs` 不能直接导入，相关结论保持 STATIC/UNKNOWN。
- 未核验项（保持 UNKNOWN）：官方 `compact-context.ts` 内部分支、`conversation-search/precheck.ts`、计费归集与 UI 压缩提示（`12-CONTEXT-GAP.md` 附表 B）；官方 `space-tidy.service.ts` 内部（08 号文档 M-G09）；移动端所有历史删除入口是否都调用了 `invalidateHistory`；真实 Android 设备通知/UI/文件权限边界、真实模型输出质量与真实计费。

## 6. 最优先的 5 件事（详见 `14-DEVELOPMENT-BACKLOG.md`）

1. **BL-P0-01 模型切换保护**：Turn 前缀冻结 + 跨模型请求裁剪（65%/50%、保护最近 5 轮工具）+ `model_switch` 后台触发（X-G13/X-G14）。
2. **BL-P0-02 出站归一化**：thinking 三档、媒体降级、孤立 toolResult 清理（X-G15）。
3. **BL-P0-03 压缩触发分层**：软线/水印/硬线/Turn 开始提交（X-G03/X-G09/X-G17）。
4. **BL-P0-04 交接头与保留内容**：状态/事项/检索/时间线索、旧原话与最近用户输入、媒体描述块（X-G01/X-G02/X-G05/X-G06/X-G08）。
5. **BL-P0-05 删除/遗忘/重置一致性**：统一失效钩子、按文本遗忘、重置保留未回复用户消息（M-G08/X-G10）。

其他重点：保留移动端 checkpoint 自愈、curated notes 隐私审批、子任务隔离等已正确实现；不要为了对齐把 Memory V2 整包搬入主库，也不要把移动端扩展工具判为缺陷（详见 14 号文档 §1.3/§5）。

## 7. 交付索引

- 研究文档：`01`–`04`（Chief）、`05`–`08`（Memory）、`09`–`12`（Context）、`13`（行为测试）、`14`（开发任务清单）、`15`（本文件）、`16`（架构图）。
- JSON 契约：`chief-tools.json`、`chief-contracts.json`、`memory-schema.json`、`memory-contracts.json`、`context-budget.json`、`compaction-contracts.json`、`CHECKPOINT.json`。
- 测试与工具：`dsh-go/tooling/bunny-reliability/v3/tests/`、`dsh-go/tooling/bunny-reliability/v3/tools/`。
- 入口文档：`README.md`、`TESTS.md`、`SHA256SUMS`、Git 增量补丁、完整 ZIP。
- 阶段包：`/workspace/qa-runs/deliverables/v3/stage-1-chief.zip`、`stage-2-memory.zip`、`stage-3-context.zip`、`stage-4-tests.zip`。

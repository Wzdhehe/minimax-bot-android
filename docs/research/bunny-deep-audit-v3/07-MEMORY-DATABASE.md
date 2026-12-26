# 07 · 记忆数据库结构（M09）

> 基线：官方 `MiniMax-AI/minimax-code@83d6ef829e74471eef2ab0adfac9fad361c71967`；移动端 `Wzdhehe/minimax-bot-android@bf0c346062fe278a0be7203ca86ef613ccc5e0c8`。
> 所有 DDL 均来自源码（官方 TypeScript 迁移与 Drizzle schema；移动端 JS 内嵌 `CREATE TABLE`），证据等级 `STATIC`。
> 配套机读文件：`memory-schema.json`（表/列/主键/索引/迁移版本）。

## 1. 官方数据库拓扑

官方使用**两个 SQLite 文件**（`packages/local-runtime-v2/src/infra/db/bunny-store-open.ts`）：

| 文件 | 路径 | 迁移历史表 | 内容 |
|---|---|---|---|
| 主运行时库 | `<dataDir>/v2/sqlite/runtime-state.sqlite`（移动端 `runtime-sqlite-binding.mjs:32` 同样钉死此路径） | `local_runtime_v2_schema_migrations`（`migrate.ts:82`） | 会话/消息、搜索索引（m0055）、Memory V2 四张表（m0037–0040） |
| Bunny 独立库 | `<dataDir>/bunny/data/bunny.sqlite`（`bunny-store-open.ts:74,79`） | `bunny_schema_migrations`（`bunny-store-migrations.ts` 首行；`bunny-store-open.ts:191,274`） | 空间、任务、工作账本、投递基线、媒体描述、投递/已读/表情等（v1–v20） |

- 打开策略：首次用到才打开；打开失败或“file is not a database”视为损坏，把原文件改名 `bunny.sqlite.corrupt-<ms>` 后建空库（`bunny-store-open.ts:215,317`）。
- 迁移机制（`migrate.ts`）：纯手写 SQL 的 version 单调序列，历史表 `(version, applied_at_ms)`；`runMigrationsSafe` 对单个失败迁移在同一启动内重试一次（`migrate.ts:109-138`）。
- Memory V2 迁移：`infra/db/migrations/memory/migration-0037..0040`。**注意 0038 是破坏性重建**：若旧的 0037 三张表（`..._items`、`..._session_captures`、`..._forget_markers`）有数据则抛 `Memory V2 legacy data requires explicit Reset before storage rebuild`，否则 DROP 掉旧 0037 全部 4 表并重建为 scopes/session_states/capture_attempts/baseline_files。因此 0037 的旧结构已不在现行 schema 中（`schema-consistency.ts:171-174` 仍把它列为允许存在的遗留表名）。

## 2. 官方表清单

### 2.1 Bunny 独立库（`bunny_schema_migrations`，v1–v20）

| 迁移 | 名称 | 表 / 变更 | 与记忆关系 |
|---|---|---|---|
| v1 | create_bunny_store | `local_runtime_task_spaces`、`local_runtime_task_space_sessions`、`local_runtime_bunny_memory_cursors`、`bunny_settings` | 空间 + 记忆游标 + 设置 |
| v2 | create_assignment_tasks | `local_runtime_assignment_tasks`、`local_runtime_assignment_task_events` | 任务（记忆源的“历史任务”） |
| v3 | create_working_state | `local_runtime_working_state_entries`、`local_runtime_working_state_events` | **工作账本** |
| v4 | create_delivery_baseline | `local_runtime_bunny_delivery_baseline` | 投递基线（含账本/空间增量去重） |
| v5 | converge_rewritten_columns | ALTER：assignment `user_words`；spaces `status` | — |
| v6 | add_working_state_close_note | ALTER entries `close_note` | 关闭说明 |
| v7 | create_artifact_library | `local_runtime_artifact_library` | 空间导入资料 |
| v8 | create_bunny_media_descriptions | `local_runtime_bunny_media_descriptions` | **媒体描述** |
| v9/v10 | telemetry outbox 增删 | 无残留 | — |
| v11 | create_bunny_task_telemetry | `local_runtime_bunny_task_telemetry` | 任务埋点 |
| v12 | index_review_finished_turn | 索引 `idx_assignment_task_events_review_turn` | — |
| v13 | retire_default_space | 更新 `id='default'` 空间名/归属 | — |
| v14 | add_assignment_origin_channel | ALTER assignment `origin_channel_json` | — |
| v15 | create_bunny_schedule_origins | `local_runtime_bunny_schedule_origins` | — |
| v16 | add_pending_start_attachments | ALTER assignment `pending_start_attachments_json` | — |
| v17 | create_bunny_message_reactions | `local_runtime_bunny_message_reactions` | 表情（Bunny 暂不读） |
| v18 | create_bunny_read_states | `local_runtime_bunny_read_states` | 已读 |
| v19 | create_write_review_blocklist | `local_runtime_working_state_blocklist` | 已被 v20 取代 |
| v20 | hide_refused_working_state_entries | DROP blocklist；ALTER entries `review_hidden_at_ms` | 迟到审核拒绝隐藏 |

**记忆相关表字段**

`local_runtime_task_spaces`（v1；schema/bunny-store.ts:18）：
`id TEXT PK, name TEXT NOT NULL, color TEXT NOT NULL, objective TEXT NOT NULL DEFAULT '', context_json TEXT NOT NULL DEFAULT '[]', projects_json TEXT NOT NULL DEFAULT '[]', created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL` + v5 `status TEXT NOT NULL DEFAULT 'active'`。
- JSON 列：`context_json`（空间上下文/简报条目数组）、`projects_json`（项目列表 JSON 数组）。

`local_runtime_task_space_sessions`（v1；schema:33）：`session_id TEXT PK, space_id TEXT REFERENCES local_runtime_task_spaces(id) ON DELETE CASCADE, created_at_ms INTEGER`；索引 `idx_task_space_sessions_space(space_id)`。

`local_runtime_bunny_memory_cursors`（v1；schema:41）：`session_id TEXT PK, through_row_id INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL`。

`bunny_settings`（v1；schema:48）：`key TEXT PK, value_json TEXT NOT NULL`（Bunny 记忆是否开启等设置存这里，`bunny-config.ts:482-491` 读取 `bunny.memory.enabled`）。

`local_runtime_working_state_entries`（v3/v6/v20；schema:204）：
`id TEXT PK, kind, scope, text, replaces, expires_at_ms, supersedes, status, close_reason, source_session_id, source_message_id, source_at_ms, author, inferred INTEGER DEFAULT 0, updated_by, handoff_at_ms, created_at_ms, updated_at_ms, closed_at_ms, close_note, review_hidden_at_ms`；
CHECK 约束 6 条（kind 4 值、scope global 或 `space:_%` 且仅 context_gap、status 3 值、close_reason 4 值、author 3 值、updated_by 4 值）；索引 `idx_working_state_entries_status_updated(status, updated_at_ms)`、`idx_working_state_entries_source(source_message_id, kind)`。

`local_runtime_working_state_events`（v3；schema:266）：
`seq INTEGER PK AUTOINCREMENT, entry_id, action, actor, operation_id, created_at_ms`；CHECK action ∈ add|supersede|close|expire|confirm、actor ∈ front|compactor|user|system；唯一部分索引 `idx_working_state_events_operation(operation_id) WHERE operation_id IS NOT NULL`；索引 `(entry_id, seq)`。

`local_runtime_bunny_delivery_baseline`（v4；schema:300）：`PRIMARY KEY(session_id, entry_key), delivered_state TEXT NOT NULL, updated_at_ms INTEGER NOT NULL`。

`local_runtime_artifact_library`（v7；schema:315）：`id TEXT PK, asset_key, name, path, category, workspace_dir, space_id (nullable), imported_at_ms, updated_at_ms`；索引 `idx_artifact_library_space(space_id)`。外键未在 DDL 声明（逻辑关联 spaces.id）。

`local_runtime_bunny_media_descriptions`（v8；schema:336）：
`session_id TEXT NOT NULL, message_id TEXT NOT NULL, asset_id TEXT NOT NULL, description TEXT NOT NULL, seen INTEGER NOT NULL CHECK(seen IN (0,1)), compaction_id TEXT NOT NULL, created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL, PRIMARY KEY(session_id, message_id, asset_id)`。

`local_runtime_bunny_task_telemetry`（v11；schema:352）：`event_id TEXT PK, event, session_id, seq, occurred_at_ms, params_json`。
`local_runtime_bunny_schedule_origins`（v15；schema:365）：`cron_id TEXT PK, origin_channel_json TEXT NOT NULL, recorded_at_ms INTEGER NOT NULL`。
`local_runtime_bunny_message_reactions`（v17；schema:385）：`PRIMARY KEY(session_id, message_id, part_id), emoji, updated_at_ms`。
`local_runtime_bunny_read_states`（v18；schema:402）：`PRIMARY KEY(user_id, session_id), state_json, revision, updated_at_ms, observed_through_ms INTEGER DEFAULT 0`。

其它 v2 任务表：`local_runtime_assignment_tasks`（schema:64；56+ 列，含 `done_when_json`、`origin_channel_json`、`pending_start_attachments_json` 三个 JSON/可空列）与 `local_runtime_assignment_task_events`（schema:169：`seq PK, task_id REFERENCES tasks(task_id) ON DELETE CASCADE, type, payload_json, dedupe_key, created_at_ms`；唯一部分索引 `idx_assignment_task_events_dedupe(dedupe_key)`；v12 索引 reviewTurnId；CHECK payload 为 JSON object）。

### 2.2 主库：Memory V2（迁移 0037–0040）

| 表 | 迁移 | 主键 | 外键 | 关键列 / 约束 / 索引 |
|---|---|---|---|---|
| `local_runtime_v2_memory_scopes` | 0038（0039 加治理列） | `scope_key`（恒 `'global'`） | — | `reset_epoch INT DEFAULT 0`、`reset_at_ms INT DEFAULT 0`、`consolidated_digest`（NULL=无可读记忆）、`last_consolidated_at_ms`、`created_at_ms`、`updated_at_ms`、`governance_revision INT DEFAULT 0`、`consolidated_governance_revision INT DEFAULT 0`；CHECK `reset_epoch>=0`、`reset_at_ms>=0` |
| `local_runtime_v2_memory_session_states` | 0038 | `(scope_key, session_id)` | `scope_key → scopes ON DELETE CASCADE` | `session_created_at_ms`、`source_revision`、`source_digest`、`capture_contract_id`、`output_digest`、`content`（NULL=合法空或排除）、`forget_rules`、`agent_name`、`project_name`、`workspace_dir`、`captured_at_ms`、`last_used_at_ms`（CHECK NULL 或 ≥0）、`exclusion_reason`、`created_at_ms`、`updated_at_ms`；索引 `idx_local_runtime_v2_memory_session_states_selection(scope_key, exclusion_reason, last_used_at_ms DESC, captured_at_ms DESC, session_id ASC)` |
| `local_runtime_v2_memory_capture_attempts` | 0038 | `(scope_key, session_id)` | `scope_key → scopes CASCADE` | `source_revision`、`attempts INT CHECK >=1`、`last_reason`、`retry_at_ms`、`updated_at_ms` |
| `local_runtime_v2_memory_baseline_files` | 0038 | `(scope_key, file_name)` | `scope_key → scopes CASCADE` | `file_name`（`MEMORY.md`/`memory_summary.md`/`sessions/<id>.md`）、`content`、`updated_at_ms` |
| `local_runtime_v2_memory_execution_tasks` | 0040 | `task_id` | — | `stage`、`operation`、`source_ref`、`source_revision`、`preview_id`、`started_at_ms`、`finished_at_ms`、`status`、`reason`；索引 `idx_memory_execution_tasks_started(started_at_ms, task_id)`、`idx_memory_execution_tasks_source(stage, source_ref, started_at_ms)` |
| `local_runtime_v2_memory_execution_calls` | 0040 | `call_id` | `task_id → execution_tasks(task_id)` | `ordinal`、`source_ref`、`model`、`reasoning_effort`、`started_at_ms`、`finished_at_ms`、`stop_reason`、`input_tokens`、`output_tokens`、`cache_read_tokens`、`cache_write_tokens`、`total_tokens`；唯一索引 `idx_memory_execution_calls_ordinal(task_id, ordinal)` |

（0037 旧表：`local_runtime_v2_memory_spaces`、`..._session_captures`、`..._items`（kind 仅 preference/fact/decision/procedure/correction）、`..._forget_markers`；0038 在所有表为空时 DROP 重建，有数据则报错要求显式 Reset。）

### 2.3 主库：消息搜索（迁移 0055）

`local-runtime-v2/src/infra/db/migrations/session/migration-0055-create-message-search-index.ts` + `schema/message-search.ts`：

| 表 | 列 | 索引/约束 |
|---|---|---|
| `local_runtime_message_search_docs` | `id INTEGER PK AUTOINCREMENT`、`session_id`、`message_id`、`part`（`text`/`task:<id>`/`asset:<id>`）、`message_row_id`、`role`、`created_at_ms`、`task_id`、`space_id`、`asset_id`、`body`、`word_offsets`（JSON `[start,end,…]` UTF-16 偏移）、`tokenizer_version`、`content_hash`、`indexed_at_ms` | 唯一 `(session_id,message_id,part)`；索引 `(session_id,message_row_id)` |
| `local_runtime_message_search_fts` | FTS5 虚表：`words`（词级 token）、`chars`（单 CJK 字符 + 整块）；rowid = docs.id | — |
| `local_runtime_message_search_state` | `session_id PK`、`tokenizer_version`、`backfilled_through_row_id`、`completed_at_ms`、`updated_at_ms` | — |

## 3. 官方 ER 图（erDiagram）

```mermaid
erDiagram
    local_runtime_task_spaces ||--o{ local_runtime_task_space_sessions : "space_id (CASCADE)"
    local_runtime_task_spaces ||--o{ local_runtime_artifact_library : "space_id (logical)"
    local_runtime_task_spaces ||--o{ local_runtime_working_state_entries : "scope = space:<id> (logical, context_gap)"
    local_runtime_task_spaces ||--o{ local_runtime_message_search_docs : "space_id (logical)"
    local_runtime_working_state_entries ||--o{ local_runtime_working_state_events : "entry_id (seq)"
    local_runtime_bunny_delivery_baseline }o--|| local_runtime_working_state_entries : "entry_key = entry id / 'baseline'"
    local_runtime_bunny_memory_cursors }o--|| local_runtime_sessions : "session_id"
    local_runtime_bunny_media_descriptions }o--|| local_runtime_sessions : "session_id"
    local_runtime_message_search_docs ||--|| local_runtime_message_search_fts : "rowid = id"
    local_runtime_message_search_state }o--|| local_runtime_sessions : "session_id"
    local_runtime_v2_memory_scopes ||--o{ local_runtime_v2_memory_session_states : "scope_key (CASCADE)"
    local_runtime_v2_memory_scopes ||--o{ local_runtime_v2_memory_capture_attempts : "scope_key (CASCADE)"
    local_runtime_v2_memory_scopes ||--o{ local_runtime_v2_memory_baseline_files : "scope_key (CASCADE)"
    local_runtime_v2_memory_execution_tasks ||--o{ local_runtime_v2_memory_execution_calls : "task_id"
    local_runtime_assignment_tasks ||--o{ local_runtime_assignment_task_events : "task_id (CASCADE)"
    local_runtime_task_spaces {
        TEXT id PK
        TEXT name
        TEXT color
        TEXT objective
        TEXT context_json "JSON array"
        TEXT projects_json "JSON array"
        TEXT status "v5"
    }
    local_runtime_working_state_entries {
        TEXT id PK
        TEXT kind "correction|constraint|open_question|context_gap"
        TEXT scope "global|space:<id>"
        TEXT status "active|superseded|done"
        TEXT close_reason "done|answered|withdrawn|expired"
        INTEGER inferred
        INTEGER review_hidden_at_ms
    }
    local_runtime_v2_memory_scopes {
        TEXT scope_key PK "global"
        INTEGER reset_epoch
        INTEGER reset_at_ms
        TEXT consolidated_digest
        INTEGER governance_revision
    }
    local_runtime_v2_memory_session_states {
        TEXT scope_key PK
        TEXT session_id PK
        TEXT source_revision
        TEXT output_digest
        TEXT content
        TEXT forget_rules
        TEXT exclusion_reason
    }
    local_runtime_message_search_docs {
        INTEGER id PK
        TEXT session_id
        TEXT message_id
        TEXT part
        TEXT body
        TEXT word_offsets
    }
    local_runtime_bunny_media_descriptions {
        TEXT session_id PK
        TEXT message_id PK
        TEXT asset_id PK
        TEXT description
        INTEGER seen
        TEXT compaction_id
    }
```

## 4. 移动端数据库结构

移动端同时存在两个库：① 被 bundle 的官方 787f87a store 打开 `<dataDir>/bunny/data/bunny.sqlite` 并跑官方 v1–v20 迁移（表结构与 §2.1 一致；`test-bunny-store.mjs` 的 inputs 清单含 `bunny-store-open.ts`/`bunny-store-migrations.ts`/`schema/bunny-store.ts`，且 `test-bunny-store.mjs:377` 断言 `bunny/memory` 目录存在）；② **自研 bunny 表全部建在主运行时库**（`<dataDir>/v2/sqlite/runtime-state.sqlite`，同库内已有上游的 `local_runtime_message_rows`、`preview_messages` 等）；同时 runtime 绑定层也承认 `<dataDir>/bunny/data/bunny.sqlite`（`runtime-sqlite-binding.mjs:32,38`），但移动端自研 bunny 模块使用的 `db` 是主私库（`bunny-notes.mjs:3-4` 注释 “one bounded document in the existing private main DB”）。移动端**没有迁移版本表**：每个模块用 `CREATE TABLE IF NOT EXISTS` 幂等建表，个别模块用 `ALTER TABLE ... ADD COLUMN` 哨兵补列（`bunny-workbench.mjs:13-22`）或重建表（`bunny-schedules.mjs:99` 把旧 `bunny_cron_runs` 改名后重建）。

### 4.1 记忆与上下文类（本次审计重点）

| 表 | 建表位置 | 定义摘要 | 用途 |
|---|---|---|---|
| `bunny_mobile_notes` | `bunny-notes.mjs:38-40` | `singleton INTEGER PK CHECK(singleton=1), version INTEGER NOT NULL, data TEXT NOT NULL`；行内容 JSON `{enabled, items:[{kind,key,text,updatedAt,sourceId,sourceIds}], forgotten:[sha256...], semantic?, rankBriefs?}` | 长期记忆 + 工作约束/纠正/问题（用户批准） |
| `bunny_upkeep` | `bunny-maintenance.mjs:9-10` | `singleton INTEGER PK, cursor INTEGER, last INTEGER` | 扫描游标/日维护时间 |
| `bunny_candidates` | `bunny-maintenance.mjs:8` | `id TEXT PK, digest TEXT` | 待审批候选（≤12） |
| `bunny_memory_review` | `bunny-maintenance.mjs:15-16` | `id TEXT PK, digest TEXT NOT NULL, version INTEGER NOT NULL, merge_json TEXT` | 语义分类待定/结果 |
| `bunny_user_followups` | `bunny-maintenance.mjs:13-14` | `input_id INTEGER PK, session_id, digest, scanned INTEGER DEFAULT 0` | 任务追加输入的捕获溯源 |
| `bunny_mobile_briefs` | `bunny-briefs.mjs:93-94` | `space TEXT PK, rev INTEGER, body TEXT(JSON sections), updated INTEGER` | 空间简报（context.md 投影） |
| `bunny_mobile_segments` | `bunny-briefs.mjs:95-96` | `session, space, boundary, PRIMARY KEY(session, space)` | 会话在空间的分段边界 |
| `bunny_brief_auto` | `bunny-briefs.mjs:101` | `space TEXT PK, rev INTEGER, data TEXT(JSON tracking)` | 自动生成后缀的归属追踪 |
| `bunny_brief_priorities` | `bunny-brief-rank.mjs:25-26` | `space TEXT PK, rev, digest, indexes TEXT(JSON), claimed INTEGER` | 简报行优先级选择 |
| `bunny_context_summaries` | `bunny-context-store.mjs:60-72` | `session_id TEXT PK, version INT, cutoff_msg_id, cutoff_turn_id, covered_turns_json, summary_text, source_fingerprint, summary_model, summary_budget_tokens, created_at_ms, updated_at_ms` | 压缩摘要 |
| `bunny_context_notes` | `bunny-context-store.mjs:73-85` | `id TEXT PK, session_id, kind, text, status, source_msg_ids_json, created_at_ms, updated_at_ms, closed_at_ms, close_reason, close_note`；索引 `(session_id,status,created_at_ms)` | 压缩写入的结转笔记/账本 |
| `bunny_context_generations` | `bunny-context-store.mjs:90` | `session_id TEXT PK, generation INTEGER` | 历史删除代次 |
| `bunny_context_checkpoints` | `bunny-context-store.mjs:93-94` | `session_id TEXT PK, generation, version, digest, payload` | 单份冗余恢复副本 |
| `bunny_history_rules` | `bunny-history-directory.mjs:19-20` | `id INTEGER PK, archive INTEGER, expiry INTEGER, changed INTEGER` | 归档/过期策略（默认 7/0） |
| `bunny_history_names` | `bunny-history-directory.mjs:21` | `session TEXT PK, title TEXT NOT NULL` | 会话重命名 |
| `preview_messages` | `bunny-preview.mjs:521` | 上游消息展示元数据（`id, meta`） | 卡片/审批/报告元数据 |
| `preview_attachments` | `bunny-attachments.mjs:161` | `id, name, mime, size, created_at` + 字节存储 | 附件字节 |
| `preview_permission_requests` | `bunny-permissions.mjs:53` | `message_id, action, params_json, decision, status, outcome, result_json, source_json, completed_at` | 审批 + mmx 收据（媒体回忆来源） |
| `local_runtime_message_rows` | 上游 runtime（移动端 `bunny-probe-parts.mjs:14` 建唯一索引 `message_identity`） | `id, msg_id, session_id, role, data_json, created_at_ms` 等 | 消息本体（历史搜索线性扫描对象） |

### 4.2 任务 / Chief / 工作台类（与记忆有交叉引用）

| 表 | 建表位置 | 用途 |
|---|---|---|
| `bunny_task_events`（含 seq）、`bunny_report_replies`、`bunny_task_input_extras`、`bunny_task_order`、`bunny_task_steering`、`bunny_task_receipts` | `bunny-task-events.mjs:189`（EVENTS_DDL）、`bunny-task-reports.mjs:512`、`bunny-task-scheduler.mjs:148/152/430`、`bunny-harness.mjs:37` | 任务事件流/报告回复/输入/排序（brief 与 event-digest 的数据源）。`bunny_task_reports` 表本身由上游/其它路径创建（模块只声明表名常量 `TASK_REPORT_TABLE`，建表位置 UNKNOWN） |
| `bunny_workbench` + 补列 | `bunny-workbench.mjs:7,13-22` | 工作台设置（slots/child_limit/auto_review/auto_rework/auto_wake/risk_only） |
| `bunny_reviews`、`bunny_verdict_receipts`、`bunny_review_runs` | `bunny-workbench.mjs:118,121,129` | 复核 |
| `bunny_skydive`、`bunny_ptc` | `bunny-workbench.mjs:83,93` | 偏好/工具目录 |
| `bunny_chief_fault/plan/edges/actions/focus` | `bunny-chief-autonomy.mjs:62-66` | Chief 自主计划 |
| `bunny_chief_queue`、`bunny_task_reports` 索引 | `bunny-chief-wake.mjs:10-14` | 唤醒队列 |
| `bunny_chief_delivery`、`bunny_chief_followup`、`bunny_chief_progress`、`bunny_chief_groups`、`bunny_chief_links`、`bunny_chief_inbox`、`bunny_peer_wake` | `bunny-chief-delivery.mjs:5`、`bunny-chief-evidence.mjs:107,112,147`、`bunny-chief-links.mjs:16,19,22` | 投递/证据/跨会话链接 |
| `bunny_children`、`bunny_child_context`、`bunny_child_rounds` | `bunny-subagents.mjs:9`、`bunny-child-sessions.mjs:16`、`bunny-child-journal.mjs:5` | 子代理；`invalidateHistory` 会删 child 表 |
| `bunny_chief_usage`、`bunny_helper_usage`、`bunny_phase_tokens`、`bunny_compaction_counts`、`bunny_progress_v`、`bunny_usage_v`、`bunny_context_cost_v` | `bunny-chief-policy.mjs:8,16,26,28`、`bunny-harness-v2.mjs:15,19,26` | 额度/计数（Stage 3 X07 使用） |
| `bunny_mobile_schedules`、`bunny_mobile_origins`、`bunny_schedule_receipts`、`bunny_cron_runs`、`bunny_cron_reports` | `bunny-schedules.mjs:75-108` | 定时/自提醒 |
| `preview_folders`、`preview_files`、`preview_trash*`、`preview_trash_policy` | `bunny-files.mjs:89-95,470-610` | 文件库/回收站/清理策略 |
| `bunny_notice_queue`、`bunny_mcp_audit`、`bunny_mcp_services_v`、`bunny_plan_v`、`bunny_check_seen`、`bunny_effect_v`、`bunny_commit_v`、`ubuntu_binary` | 各自模块 | 其它 |

### 4.3 移动端 ER 图（记忆相关子集）

```mermaid
erDiagram
    bunny_mobile_notes ||--o{ bunny_candidates : "adopt → remember（经审批）"
    bunny_memory_review ||--o{ bunny_candidates : "merge_json 生成候选"
    bunny_user_followups }o--|| bunny_mobile_notes : "capture 依赖 enabled"
    bunny_context_summaries ||--o{ bunny_context_notes : "commitCompaction 同事务"
    bunny_context_generations ||--|| bunny_context_summaries : "generation 门禁"
    bunny_context_checkpoints ||--|| bunny_context_summaries : "冗余副本 digest"
    bunny_mobile_briefs ||--o{ bunny_mobile_segments : "space"
    bunny_mobile_briefs ||--o| bunny_brief_auto : "rev 追踪"
    bunny_mobile_briefs ||--o| bunny_brief_priorities : "rev + digest"
    bunny_task_events }o--|| preview_messages : "message_id（逻辑）"
    preview_permission_requests }o--|| preview_messages : "message_id"
    bunny_mobile_notes {
        INTEGER singleton PK
        INTEGER version
        TEXT data "JSON"
    }
    bunny_context_summaries {
        TEXT session_id PK
        INTEGER version
        TEXT cutoff_msg_id
        TEXT covered_turns_json "JSON array"
        TEXT summary_text
        TEXT source_fingerprint
    }
    bunny_context_notes {
        TEXT id PK
        TEXT session_id
        TEXT kind "constraint|correction|open_question|decision|artifact_ref"
        TEXT status "active|closed"
        TEXT close_reason "done|answered|withdrawn"
        TEXT source_msg_ids_json "JSON array"
    }
    bunny_context_checkpoints {
        TEXT session_id PK
        INTEGER generation
        INTEGER version
        TEXT digest
        TEXT payload "JSON snapshot"
    }
    bunny_mobile_briefs {
        TEXT space PK
        INTEGER rev
        TEXT body "JSON sections"
        INTEGER updated
    }
```

## 5. 数据库结构层面的关键差异

| 项 | 官方 | 移动端 | 说明 |
|---|---|---|---|
| DB 文件 | 主库 + 独立 `bunny/data/bunny.sqlite` | 自研 bunny 表全部在主库 `runtime-state.sqlite` | 移动端迁移/备份粒度与官方不同 |
| 迁移方式 | 版本化迁移 + 历史表（bunny v1–v20；主库 m0037–0040、m0055） | 模块加载时 `CREATE TABLE IF NOT EXISTS` + 哨兵 ALTER | 无版本表；改列需手写探测 |
| 记忆主存 | 文件（memory.md/MEMORY.md/memory_summary.md/sessions/*.md）+ 表（游标/states/baselines） | JSON 单行表 `bunny_mobile_notes` + 多张结构化表 | 官方可分文件审计/人工编辑；移动端单行 JSON 需整表 CAS |
| 长期记忆表 | `local_runtime_bunny_memory_cursors`（仅游标）+ Memory V2 4 表 | `bunny_mobile_notes`（内容+遗忘指纹+开关同表） | — |
| 工作账本 | `local_runtime_working_state_entries/_events` + 投递基线 | `bunny_context_notes`（无事件表、无基线表） | 见 06 |
| 消息搜索 | 3 表（docs + FTS5 + state）+ 迁移 0055 | 无表；线性扫 `local_runtime_message_rows` | 见 05 §7.4 |
| 媒体描述 | `local_runtime_bunny_media_descriptions` | 无；`preview_permission_requests` 收据替代 | 见 05 §6 |
| 空间上下文 | `local_runtime_task_spaces.context_json` + `space-tidy`（文件 context.md） | `bunny_mobile_briefs.body`（JSON 7 段）+ `bunny_brief_auto` + `bunny_brief_priorities` | — |
| 摘要/压缩存储 | 官方压缩存于会话历史/记忆文件（Stage 3 详查） | `bunny_context_summaries` + `bunny_context_checkpoints` | 移动端有冗余 checkpoint + digest 自恢复；官方主要在文件层与基线行 |

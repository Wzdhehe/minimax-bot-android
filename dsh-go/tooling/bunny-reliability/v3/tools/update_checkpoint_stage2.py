#!/usr/bin/env python3
"""Update CHECKPOINT.json after stage-2-memory (idempotent)."""
import json, pathlib

ROOT = pathlib.Path(__file__).resolve().parents[5]
CK = ROOT / 'docs/research/bunny-deep-audit-v3/CHECKPOINT.json'
data = json.loads(CK.read_text(encoding='utf-8'))

data['currentStage'] = 'stage-3-context'
done = list(data.get('completedIds', []))
for i in [f'M{n:02d}' for n in range(1, 11)]:
    if i not in done:
        done.append(i)
data['completedIds'] = done
pending = [p for p in data.get('pendingIds', []) if p not in done]
for i in [f'X{n:02d}' for n in range(1, 9)]:
    if i not in pending and i not in done:
        pending.append(i)
data['pendingIds'] = pending

ga = data.setdefault('discoveredGaps', {})
ga['stage2'] = [
    {'id': 'M-G01', 'title': 'Bunny 长期记忆抽取与写入模型（后台 capture/lint vs 审批制 notes）', 'status': 'DIFFERENT', 'evidence': 'STATIC'},
    {'id': 'M-G02', 'title': 'Memory V2 子系统（scoped session docs + consolidation + governance）', 'status': 'MISSING', 'evidence': 'STATIC'},
    {'id': 'M-G03', 'title': '工作账本服务（working_state 4 kind / 状态机 / 事件 / delta / TTL / 审核）', 'status': 'DIFFERENT', 'evidence': 'STATIC'},
    {'id': 'M-G04', 'title': 'work_ledger 工具契约（审批、160 字、12 条、无 list/close）', 'status': 'DIFFERENT', 'evidence': 'STATIC'},
    {'id': 'M-G05', 'title': '记忆注入格式、5000 token 预算与开关语义', 'status': 'DIFFERENT', 'evidence': 'STATIC'},
    {'id': 'M-G06', 'title': '历史聊天搜索（官方 FTS5+BM25+30 天半衰期 vs 移动端线性子串扫描）', 'status': 'DIFFERENT', 'evidence': 'STATIC'},
    {'id': 'M-G07', 'title': '媒体记忆（官方描述表+搜索并入 vs 移动端权限收据查询）', 'status': 'DIFFERENT', 'evidence': 'STATIC'},
    {'id': 'M-G08', 'title': '删除、遗忘与保留期治理（forgetContent/forgetSession/resetScope/applyRetention）', 'status': 'PARTIAL', 'evidence': 'STATIC'},
    {'id': 'M-G09', 'title': 'Space/项目简报（官方 context.md + space-tidy vs 移动端 SQLite 7 段 brief）', 'status': 'DIFFERENT', 'evidence': 'STATIC'},
    {'id': 'M-G10', 'title': '记忆存储与迁移模型（文件 + 两库 vs 自研表单行 JSON 在主库）', 'status': 'DIFFERENT', 'evidence': 'STATIC'},
    {'id': 'M-G11', 'title': '移动端打包的官方 787f87a 模块范围与版本（缺 working-state/memory/memory-system 服务）', 'status': 'PARTIAL', 'evidence': 'STATIC'}
]

vs = data.setdefault('verifiedSources', [])
def add(path, note):
    if not any(v.get('path') == path for v in vs):
        vs.append({'path': path, 'note': note})

for p, n in [
    ('packages/local-runtime-v2/src/service/bunny/memory/memory.service.ts', 'BunnyMemoryService:49 renderBunnyMemory:65 capture:73 lint:82 editWorkDir:195 publish:259 pruneDaily:336; backoff 46-47,124-127'),
    ('packages/local-runtime-v2/src/service/bunny/memory/triggers.ts', 'HANDLER:6 IDLE_MS:7 MIN_DELAY_MS:9 schedule:60 handler:74-90 events:113-115 runNow:151 afterLint:27,90'),
    ('packages/local-runtime-v2/src/service/bunny/memory/format.ts', 'MAX_MEMORY_TOKENS:23 fitMemory:63 parseMemory:82 serializeMemory:147 appendArchive:173 parseForgotten:236'),
    ('packages/local-runtime-v2/src/service/bunny/memory/remember.tool.ts', 'createBunnyRememberTool:7; schema additionalProperties:false'),
    ('packages/local-runtime-v2/src/service/bunny/memory/workdir-tools.ts', 'createBunnyMemoryWorkdirTools:18; normalizeDailyBasis:56; read_message:63; conversation_search:108; conversation_read:137'),
    ('packages/local-runtime-v2/src/service/memory-system/config.ts', 'resolveMemoryV2Config:7 resolveMemorySystemConfig:22'),
    ('packages/config/src/memory-config.ts', 'MEMORY_V2_DEFAULTS:112-137'),
    ('packages/config/src/config.ts', 'memory defaults:1822-1829 (enabled:false; v2 MEMORY_V2_DEFAULTS); parse:2204'),
    ('packages/local-runtime-v2/src/service/memory-system/contracts.ts', 'GLOBAL_SCOPE_KEY:120; MemorySummaryResult:455-476; MemoryReadResult:492; MemoryListResult:510'),
    ('packages/local-runtime-v2/src/service/memory-system/contracts/storage-contracts.ts', 'MEMORY_SUMMARY_FILE=memory_summary.md; MemoryScopeRow; SessionStateRow; CaptureAttemptRow; BaselineFile'),
    ('packages/local-runtime-v2/src/service/memory-system/policies/access-policy.ts', 'resolve -> GLOBAL_SCOPE_KEY; evaluate canGenerate/canRecall/canManage; eligible rule'),
    ('packages/local-runtime-v2/src/service/memory-system/orchestration/recall-service.ts', 'loadSummaryForNewTurn:70; search:153; read:171; getScopeStatus:94; canRecall:134; recordUsage:326'),
    ('packages/local-runtime-v2/src/service/memory-system/orchestration/governance-service.ts', 'USER_FORGOTTEN_REASON:39; forgetContent:335; forgetSession:416; resetScope:496; resetScopeByKey:519; excludeSession:559; onSessionDeleted:603; applyRetention:635'),
    ('packages/local-runtime-v2/src/service/memory-system/orchestration/capture-service.ts', 'inspect:181 capture:193'),
    ('packages/local-runtime-v2/src/service/memory-system/orchestration/consolidation-service.ts', 'MIN_CONSOLIDATION_CONTEXT_WINDOW:58 CONSOLIDATION_RUN_TIMEOUT_MS:71 inspect:95 rebuild:141'),
    ('packages/local-runtime-v2/src/service/memory-system/orchestration/reconciler.ts', 'class:83 kick:111 inspectCaptures:447 isBackedOff:670; backoff 867,869'),
    ('packages/local-runtime-v2/src/service/memory-system/orchestration/session-doc.ts', 'SESSION_DOC_SECTIONS:10 renderSessionMirror:58 renderRulesMirror:78 computeOutputDigest:98'),
    ('packages/local-runtime-v2/src/service/memory-system/orchestration/memory-files.ts', 'MAX_OUTPUT_TOKENS:14 MAX_READ_LINES:15 MAX_MATCHES:16 isMemoryPath:26 noteFilePath:35 editSummaryAndBaseline:61 readFileWindow:130 searchFiles:159'),
    ('packages/local-runtime-v2/src/service/working-state/contracts.ts', 'tool name:6 kinds:7-12 statuses:14 close reasons:16 authors:19-21 CLOSED_ENTRY_INJECTION_MS:24 GLOBAL_CONSTRAINT_EXCERPT_TOKENS:26 FULL_BLOCK_LEDGER_TOKENS:31 delta drop:127-135'),
    ('packages/local-runtime-v2/src/service/working-state/entries.ts', 'MAX_TEXT:26 workingStateScope:48 requireKnownSpace:61 replacesText:90 expiry:98 readWorkingStateRevision:169 clearWorkingStateLedger:220'),
    ('packages/local-runtime-v2/src/service/working-state/render.ts', 'isInjectedWorkingStateEntry:43 renderWorkingStateHeader:74 workingStateDeliveryKey:97 renderWorkingStateDelta:123 renderGlobalConstraintExcerpt:195'),
    ('packages/local-runtime-v2/src/service/working-state/working-state.service.ts', 'MAX_TIMER_MS:72 COMPACTOR_REVIEW_DEADLINE_MS:82 class:89 add:137 update:166 close:216 confirm:243 sweepExpired:263 renderDelta:312 applyCompactorDelta:327 reviewBeforeWrite:429 reviewCompactorDelta:458'),
    ('packages/local-runtime-v2/src/service/working-state/compactor-delta.ts', 'compactorStoredTexts:100 appliedCompactorOperations:137 applyWorkingStateDelta:284; drop reasons invalid/source-out-of-range/duplicate/target-not-active/content-review'),
    ('packages/local-runtime-v2/src/service/working-state/working-state.tool.ts', 'WORKING_STATE_TOOL_DESCRIPTION:16 createWorkingStateTool:137'),
    ('packages/local-runtime-v2/src/infra/db/bunny-store-migrations.ts', 'BUNNY_STORE_MIGRATIONS v1-v20; bunny_schema_migrations; working state v3/v6/v20; media v8; spaces v1/v5/v13; baseline v4'),
    ('packages/local-runtime-v2/src/infra/db/bunny-store-open.ts', 'bunny store path bunny/data/bunny.sqlite:74,79; historyTable:191,274; corrupt rename:215,317'),
    ('packages/local-runtime-v2/src/infra/db/migrations/memory/migration-0037-create-memory-v2.ts', 'legacy memory v2 tables (dropped by 0038 if empty, else throws)'),
    ('packages/local-runtime-v2/src/infra/db/migrations/memory/migration-0038-rebuild-memory-v2.ts', 'creates scopes/session_states/capture_attempts/baseline_files'),
    ('packages/local-runtime-v2/src/infra/db/migrations/memory/migration-0039-memory-governance-revision.ts', 'governance revision columns'),
    ('packages/local-runtime-v2/src/infra/db/migrations/memory/migration-0040-memory-executions.ts', 'execution tasks/calls'),
    ('packages/local-runtime-v2/src/infra/db/schema/memory-v2.ts', 'drizzle schemas for 4 memory tables'),
    ('packages/local-runtime-v2/src/infra/db/schema/memory-executions.ts', 'drizzle schemas execution tasks/calls'),
    ('packages/local-runtime-v2/src/infra/db/schema/message-search.ts', 'docs/state/fts columns'),
    ('packages/local-runtime-v2/src/infra/db/migrations/session/migration-0055-create-message-search-index.ts', 'docs:12 fts:33 state:38'),
    ('packages/local-runtime-v2/src/service/session-system/messages/search-index/search.ts', 'SEARCH_PAGE_SIZE:71 SNIPPET:72 BUDGET:73 HALF_LIFE:74 MAX_MONTHS:75 rankScore:111-112 snippet:244 budget:312'),
    ('packages/local-runtime-v2/src/service/session-system/messages/search-index/tokenizer.ts', 'createSearchTokenizer:53 default:70'),
    ('packages/local-runtime-v2/src/service/session-system/messages/search-index/query.ts', 'toMatchExpression:49 hasAndOperator:63 queryTokens:68 tokenMatcher:79'),
    ('dsh-go/runtime/minimax-bot-host/bunny-notes.mjs', 'kinds:4 titles:5 scope:6 noteTools:9 table:38 wasForgotten:52 change:55 propose:116 commit:141 render:149 maxTokens:153 context:161'),
    ('dsh-go/runtime/minimax-bot-host/bunny-preferences.mjs', 'sensitive:3 eligible:4 memoryStatement:16 preference:22 meaning:31 topics:40 topic:52 normalized:62 matches:67'),
    ('dsh-go/runtime/minimax-bot-host/bunny-maintenance.mjs', 'idle:4 create:7 extract:22 capture:45 stage:59 review:77 candidates:128 touch:173 sweep:186 handle:204'),
    ('dsh-go/runtime/minimax-bot-host/bunny-briefs.mjs', 'headings:5 sectionsFor:11 briefExcerpt:55 createBriefs:92 read:118 write:163 reset:186 window:193 excerpt:223'),
    ('dsh-go/runtime/minimax-bot-host/bunny-brief-rank.mjs', 'candidates:5 createBriefRank:23 rank:28 project:60'),
    ('dsh-go/runtime/minimax-bot-host/bunny-event-digest.mjs', 'digestEvents:8 bins:9 summarize:43'),
    ('dsh-go/runtime/minimax-bot-host/bunny-context-store.mjs', 'NOTE_KINDS:7 createContextStore:55 tables:60-94 invalidateHistory:108 getSummary:240 listNotes:250 commitCompaction:269'),
    ('dsh-go/runtime/minimax-bot-host/bunny-history.mjs', 'historyTools:12 terms:31 dateLimit:40 createBunnyHistory:65 sources:112 search:169 read:210 invoke:221'),
    ('dsh-go/runtime/minimax-bot-host/bunny-history-directory.mjs', 'shortTitle:7 historyDirectory:18 policy:25 describe:41'),
    ('dsh-go/runtime/minimax-bot-host/bunny-store-session.mjs', 'createBunnyStoreSession:18 listSpaces:260 createBunnyRootAccess:279'),
    ('dsh-go/tooling/android-node-probe/test-bunny-store.mjs', 'official 787f87a inputs 22-156; memory/disk-layout.ts:116; space-context.ts:143; bunny/memory dir assert:377; fallback map:154-156'),
    ('dsh-go/tooling/android-node-probe/bunny-mm×.mjs', 'placeholder'),
    ('dsh-go/tooling/android-node-probe/bunny-mmx.mjs', 'mmxTool:8 mmxValue:24 runMmx:33'),
    ('dsh-go/tooling/android-node-probe/bunny-chief-knowledge.mjs', 'mediaLookup:7'),
    ('dsh-go/runtime/minimax-bot-host/runtime-sqlite-binding.mjs', 'main db v2/sqlite/runtime-state.sqlite:32; bunny db bunny/data/bunny.sqlite:38'),
]:
    if p.endswith('bunny-mm×.mjs'):
        continue
    add(p, n)

data['stage2Deliverables'] = [
    'docs/research/bunny-deep-audit-v3/05-MEMORY-ARCHITECTURE.md',
    'docs/research/bunny-deep-audit-v3/06-WORK-LEDGER.md',
    'docs/research/bunny-deep-audit-v3/07-MEMORY-DATABASE.md',
    'docs/research/bunny-deep-audit-v3/08-MEMORY-GAP.md',
    'docs/research/bunny-deep-audit-v3/memory-schema.json',
    'docs/research/bunny-deep-audit-v3/memory-contracts.json'
]
sa = data.setdefault('stageArtifacts', {})
sa['stage-2-memory'] = '/workspace/qa-runs/deliverables/v3/stage-2-memory.zip'
data['testResults'] = data.get('testResults', [])
data['nextStep'] = 'Stage 3 Context (X01-X08, X05 model switch highest priority): read official context/compaction/model-switch sources, compare with mobile bunny-context-budget/compaction/store, write 09-12 docs + context-budget.json + compaction-contracts.json, update CHECKPOINT, zip stage-3-context.'
CK.write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
print('CHECKPOINT updated:', data['currentStage'], len(data['completedIds']), 'completed;', len(data['pendingIds']), 'pending')

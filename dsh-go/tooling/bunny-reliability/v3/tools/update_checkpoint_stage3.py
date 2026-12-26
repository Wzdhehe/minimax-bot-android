#!/usr/bin/env python3
"""Update CHECKPOINT.json after stage-3-context (idempotent)."""
import json, pathlib

ROOT = pathlib.Path(__file__).resolve().parents[5]
CK = ROOT / 'docs/research/bunny-deep-audit-v3/CHECKPOINT.json'
data = json.loads(CK.read_text(encoding='utf-8'))

data['currentStage'] = 'stage-4-tests'
done = list(data.get('completedIds', []))
for i in [f'X{n:02d}' for n in range(1, 9)]:
    if i not in done:
        done.append(i)
data['completedIds'] = done
pending = [p for p in data.get('pendingIds', []) if p not in done]
for i in [f'T{n:02d}' for n in range(1, 19)]:
    if i not in pending and i not in done:
        pending.append(i)
data['pendingIds'] = sorted(pending, key=lambda s: (s[0], s[1:]))

ga = data.setdefault('discoveredGaps', {})
ga['stage3'] = [
    {'id': 'X-G01', 'title': '压缩后历史形态：官方真实替换前缀 vs 移动端摘要 system 注入（原历史不重写）', 'status': 'DIFFERENT', 'evidence': 'STATIC'},
    {'id': 'X-G02', 'title': '交接头结构与保留文本（状态/事项/检索/时间节、最后回复降级、旧用户原话保留）', 'status': 'MISSING', 'evidence': 'STATIC'},
    {'id': 'X-G03', 'title': 'Token 预算模型与阈值（官方两套 vs 移动端 0.75/0.6 单一套）', 'status': 'DIFFERENT', 'evidence': 'STATIC'},
    {'id': 'X-G04', 'title': 'Token 估算与 usage 锚点（官方 BPE+视觉计价；移动端字节上界+固定 4800）', 'status': 'DIFFERENT', 'evidence': 'STATIC'},
    {'id': 'X-G05', 'title': '压缩协议文本与严格解析（五段+ledger_delta+media_descriptions；scope/replaces/context_gap）', 'status': 'DIFFERENT', 'evidence': 'STATIC'},
    {'id': 'X-G06', 'title': '八段 TASK 协议与默认阶梯 checkpoint 能力（无软回退/最近用户输入/快照提示/stale repair）', 'status': 'PARTIAL', 'evidence': 'STATIC'},
    {'id': 'X-G07', 'title': '工作账本条目模型（scope/7 天关闭期/复核拒绝/supersedes）', 'status': 'PARTIAL', 'evidence': 'STATIC'},
    {'id': 'X-G08', 'title': '媒体描述表 bunnyMediaDescriptions 与复用', 'status': 'MISSING', 'evidence': 'STATIC'},
    {'id': 'X-G09', 'title': '压缩触发与调度（软线/硬线/256KiB 水印/model_switch、Turn 开始提交点、前台等待、退避）', 'status': 'PARTIAL', 'evidence': 'STATIC'},
    {'id': 'X-G10', 'title': '手动压缩与上下文重置（官方交接头+重置记录 vs 移动端 fresh 清空）', 'status': 'DIFFERENT', 'evidence': 'STATIC'},
    {'id': 'X-G11', 'title': '上下文恢复与持久化（内存 pending+快照修复 vs checkpoint 自恢复）', 'status': 'DIFFERENT', 'evidence': 'STATIC'},
    {'id': 'X-G12', 'title': '压缩模型选择与成本控制（off/cache_expired/always、shared_prefix、effort low）', 'status': 'MISSING', 'evidence': 'STATIC'},
    {'id': 'X-G13', 'title': '模型切换前置前缀冻结（model-changed）与 model_switch 触发', 'status': 'MISSING', 'evidence': 'STATIC'},
    {'id': 'X-G14', 'title': '跨模型请求裁剪（65%/50%、保护最近 5 轮工具、prefix-bound 跳过）', 'status': 'MISSING', 'evidence': 'STATIC'},
    {'id': 'X-G15', 'title': '出站消息归一化（thinking 三档、媒体降级、孤立 toolResult）', 'status': 'MISSING', 'evidence': 'STATIC'},
    {'id': 'X-G16', 'title': '单次调用动态输出上限与 anthropic thinking budget 扣减', 'status': 'DIFFERENT', 'evidence': 'STATIC'},
    {'id': 'X-G17', 'title': '长工具结果、工具对配对与紧急重建四级', 'status': 'PARTIAL', 'evidence': 'STATIC'},
]

vs = data.setdefault('verifiedSources', [])
def add(path, note):
    if not any(v.get('path') == path for v in vs):
        vs.append({'path': path, 'note': note})

for p, n in [
    ('packages/shared/src/segment-context-budget.ts', 'ratios 7-15 resolveSegmentContextBudget:28 isWeakCoordinatorModel:58'),
    ('packages/agent-modules/context-manager/src/provider-budget.ts', 'resolveDynamicMaxTokens:7 resolveCompactionTokenBudget:19 shares:97 resolveSegmentCompactionBudget:136'),
    ('packages/agent-modules/context-manager/src/settings.ts', 'DEFAULT_CONTEXT_MANAGER_SETTINGS:3 computeCompactionTriggerAt:18'),
    ('packages/agent-modules/context-manager/src/token-estimator.ts', 'overhead 91-106 BpeTokenEstimator:302 createDefaultTokenEstimator:516'),
    ('packages/agent-modules/context-manager/src/visual-token-pricing.ts', 'constants 41-88; count/estimate functions 118-241'),
    ('packages/agent-modules/context-manager/src/replay-token-counting.ts', 'countProjectedReplayMessages:15 countAssistantReplay:29'),
    ('packages/agent-modules/context-manager/src/count-tokens-body.ts', 'constants 25-31 build:147 cjk fallback:192-207'),
    ('packages/agent-modules/context-manager/src/request-media.ts', 'constants 31-37 budget:50 select:79 bound:106 rejection:126'),
    ('packages/harness/src/compaction/execution/checkpoint-prompt.ts', 'CHECKPOINT_CONTROL:6 checkpointMaxOutputTokens:74'),
    ('packages/harness/src/compaction/execution/checkpoint-shared-prefix.ts', 'resolveCheckpointSharedPrefix:29 sharedPrefixToolCallFallback:78'),
    ('packages/harness/src/compaction/execution/request-projection/cross-model-request-trim.ts', 'percent 24-26 projectCrossModelRequestTrim:51 trimPass:112 partition:152 window:207'),
    ('packages/harness/src/compaction/execution/request-projection/request-projection.ts', 'createMainRequestProjection:41'),
    ('packages/harness/src/compaction/execution/request-projection/request-media-projection.ts', 'projectRequestMedia:22'),
    ('packages/harness/src/compaction/execution/local-context-footprint.ts', 'PAIRED_FOOTPRINT_SOURCE:36 createLocalContextFootprintMeasurer:65'),
    ('packages/harness/src/compaction/execution/usage-anchor.ts', 'ContextUsageAnchorKey:5 MAX_TRACKED_SESSIONS:59 bind:68 record:136 resolve:165 COMPARABLE_USAGE_KEYS:346'),
    ('packages/harness/src/compaction/algorithm/checkpoint-protocol.ts', 'CHECKPOINT_SYSTEM_PROMPT 8 headings; parseCheckpointHeadings:41'),
    ('packages/harness/src/compaction/algorithm/checkpoint-format.ts', 'validateCheckpointGeneration:69 hasExactCheckpointSections:102 buildCheckpointMessage:115 collectRecentUserQueries:170'),
    ('packages/harness/src/compaction/algorithm/compact-context.ts', 'compactContext:120 (internals NOT read -> UNKNOWN)'),
    ('packages/harness/src/agent-host/execution/turn-state-layer/prefix-freeze.ts', 'TTLs 9-12 resolvePromptCacheTtlMs:23 FrozenTurnPrefixes:109 apply:135 sharedRefreshReason:216 freezeTools:242'),
    ('packages/harness/src/agent-host/execution/turn-state-layer/turn-state.ts', 'resolveTurnPrefix:42 prepareTurnStateLayer:69 modelKey:93 readState:142 lastModelRequestFacts:193'),
    ('packages/harness/src/agent-host/execution/turn-state-layer/turn-layers.ts', 'TurnStateLayers:9 splitTurnStateLayers:24 splitMemory:45 isHandoffHeader:64'),
    ('packages/harness/src/agent-host/compaction/model/compaction-model-selection.ts', 'selectCompactionModel:64 cacheState:121 reasons'),
    ('packages/agent-core/src/pi-turn-runner/outbound-message-normalizer.ts', 'SIBLING:24 projectAgentMessagesForModel:55 normalizeOutbound:215 normalizeAssistantMessage:242 removeOrphanToolResults:188'),
    ('packages/agent-core/src/pi-turn-runner/thinking-prefix-binding.ts', 'hasThinkingPrefixBinding:32'),
    ('packages/config/src/compaction-config.ts', 'CompactionModelMode:3? modes/request shape; defaults:26 parse:42'),
    ('packages/config/src/config.ts', 'compaction defaults:1880; defaultModelMode:2256'),
    ('packages/local-runtime-v2/src/service/turn-system/compaction/segment/coordinator/coordinator.ts', 'SegmentCompactionCoordinator:39 beginTurn:134 recoverRequest:179 endTurn:211 compactManual:244'),
    ('packages/local-runtime-v2/src/service/turn-system/compaction/segment/coordinator/core.ts', 'retry delays:41 profile:138 budget:252 footprint:287'),
    ('packages/local-runtime-v2/src/service/turn-system/compaction/segment/coordinator/background.ts', 'IDLE_TRACE_MS:23 afterTurn:64 backgroundTrigger:94 startBackground:110 discardPending:224'),
    ('packages/local-runtime-v2/src/service/turn-system/compaction/segment/coordinator/request-decision.ts', 'wait 34-36 beforeLlm:73 overHardLine:120 overInputLimit:157 commitReadyInTurn:390'),
    ('packages/local-runtime-v2/src/service/turn-system/compaction/segment/coordinator/commit.ts', 'commitReadyAtTurnStart:69 prepareCommit:138 afterSegmentCommitted:291 startSegment:327 storeMedia:364'),
    ('packages/local-runtime-v2/src/service/turn-system/compaction/segment/coordinator/manual.ts', 'compactManual:21'),
    ('packages/local-runtime-v2/src/service/turn-system/compaction/segment/coordinator/reset.ts', 'reset:89 composeHeader:178 unreplied preview:32 reference route:37'),
    ('packages/local-runtime-v2/src/service/turn-system/compaction/segment/algorithm/contracts.ts', 'SegmentRecord:5 user kinds:16 assets:19 facts:30 ledger kinds:46 entry view:100 header material:134'),
    ('packages/local-runtime-v2/src/service/turn-system/compaction/segment/algorithm/output-parser.ts', 'parseSegmentCheckpoint:41 parseSections:54 parseBlocks:83 closeTrailingEmptyMediaBlock:98 parseLedgerAdd:170 parseMediaLine:196 isValidScope:215'),
    ('packages/local-runtime-v2/src/service/turn-system/compaction/segment/algorithm/retention.ts', 'planRetention:71 turnItems:117 reduceLastTurn:151 planOlderUserWords:266 olderUserItem:293 noteMessage:346'),
    ('packages/local-runtime-v2/src/service/turn-system/compaction/segment/algorithm/handoff-header.ts', 'renderHandoffHeader:67 buildHeaderMessage:156 MAX_DETAILED_SPACES:27 LAST_SECTION_RESERVE:29 fitSummary:247'),
    ('packages/local-runtime-v2/src/service/turn-system/compaction/segment/algorithm/segment-rebuild.ts', 'resolveCheckpointReferences:56 resolveSummaryReferences:111 buildSegmentPrefix:167 composeSegmentReplacement:217 checkSegmentSize:236 digest:251'),
    ('packages/local-runtime-v2/src/service/turn-system/compaction/segment/algorithm/transcript.ts', 'classifyUserRecord:90 reduceTaskReport:143 buildMessageIndex:254 buildIsolatedTranscript:293'),
    ('packages/local-runtime-v2/src/service/turn-system/compaction/segment/rebuild-pipeline.ts', 'generateRebuild:88 gatherHeaderMaterial:224 spareShare:280 buildCommitCandidate:308 writeExternalState:392 lowCacheDifference:466'),
    ('packages/local-runtime-v2/src/service/turn-system/compaction/segment/checkpoint-request.ts', 'timeout:29 effort:37 requestSegmentCheckpoint:104 buildSharedContext:123 buildIsolatedContext:141 lowerEffort:248'),
    ('packages/local-runtime-v2/src/service/turn-system/compaction/segment/segment-checks.ts', 'watermark:9 exceedsToolResultWatermark:12 sizeVerdict:61 overSoftLineOnlyByTail:78 prefixConflict:92'),
    ('packages/local-runtime-v2/src/service/turn-system/compaction/segment/emergency/content.ts', 'applyRebuildLevel:82 moveTurnContentOut:109 levelCounter:151 replaceMediaOf:171'),
    ('packages/local-runtime-v2/src/service/turn-system/compaction/segment/emergency/session.ts', 'EmergencyRebuilds:35 begin:62 recover:152 finish:179 resetCommitting:245'),
    ('packages/local-runtime-v2/src/service/turn-system/compaction/segment/emergency/handoff.ts', 'MAX_INCIDENTS:18 INCIDENT_SECTION_TOKENS:19 readCarriedHandoff:35 renderIncident:145'),
    ('packages/local-runtime-v2/src/service/turn-system/compaction/segment/runtime/emergency/turn-failure-classification.ts', 'classifyTurnFailure:67 statuses:95 categories:128 RESEND_FIRST:165 levelOf:173'),
    ('packages/local-runtime-v2/src/service/turn-system/compaction/segment/runtime/emergency/emergency-state.repository.ts', 'STATE_FILE:12 RECORDS_FILE:13 SNAPSHOTS_DIRECTORY:14 SNAPSHOT_FILE:15 createEmergencyFileStore:24'),
    ('packages/local-runtime-v2/src/service/turn-system/compaction/segment/runtime/emergency/context-reset.ts', 'RECORDS_FILE:20 SEPARATOR:24 contextResetSessions:34 productionContextResetPort:49'),
    ('packages/local-runtime-v2/src/service/coordinator-text/segment-compaction.ts', 'blocks:19-26 SEGMENT_PROTOCOL:32 buildSegmentControlText:134 buildSegmentSharedPrefixControlText:165 handoffHeaderText:250 title constants:226-235'),
    ('packages/local-runtime-v2/src/service/coordinator-text/contracts.ts', 'tags:18-31 SEGMENT_SUMMARY_HEADINGS:111'),
    ('packages/local-runtime-v2/src/service/coordinator-text/initialize.ts', 'bunnyHandoffBlock:41'),
    ('packages/local-runtime-v2/src/service/coordinator-text/state-block.ts', 'state block rendering'),
    ('packages/local-runtime-v2/src/service/model-system/resolution/dynamic-max-tokens.ts', 'constants:11-19 estimatePiContextTokens:55 resolveProviderInputLimit:76 resolveCallBudget:114 thinkingBudgetTokens:150'),
    ('packages/local-runtime-v2/src/service/turn-system/agent-host/preparation/compaction-model/compaction-model-source.ts', 'createCompactionModelSource:30 configuredCompactionLevel:108'),
    ('packages/local-runtime-v2/src/service/turn-system/agent-host/preparation/compaction-model/compaction-model-transport.ts', 'compactionStreamFn:18 scope compaction metric compact'),
    ('packages/local-runtime-v2/src/service/turn-system/agent-host/preparation/compaction-model/host-compaction-model-wiring.ts', 'checkpointSharedPrefixEnabled:38'),
    ('packages/local-runtime-v2/src/service/session-system/messages/stale-compaction-repair.ts', 'StaleCompactionMessageRepair:25'),
    ('packages/local-runtime-v2/src/service/session-system/messages/compaction-context-usage.ts', 'readPostCompactionContextUsage:18 LOCAL_ESTIMATE'),
    ('packages/local-runtime-v2/src/service/bunny/conversation-search/media-descriptions.ts', 'repository:30 upsert:55 list:40 describedAssets:92 storedMediaDescriptions:101 reset:134'),
    ('packages/local-runtime-v2/src/service/bunny/conversation-search/conversation-search.service.ts', 'isMainSession:78 search:86 requireMain:187 scope error'),
    ('packages/local-runtime-v2/src/service/bunny/space-tidy.service.ts', 'BunnySpaceTidyService:85 backoff:59-60 MIN_PASS_INTERVAL_MS:62 SPACES_PER_RUN:64 SUMMARY_FILE:66 run:114'),
    ('packages/local-runtime-v2/src/service/turn-system/compaction/segment/composition.ts', 'createSegmentCompactionCoordinator:92'),
    ('packages/local-runtime-v2/src/service/turn-system/compaction/segment/ports.ts', 'ports:24-107 LEDGER_REVIEW_REFUSED:69 EmergencyRebuildLevel:170'),
    ('packages/local-runtime-v2/src/service/turn-system/compaction/segment/trace.ts', 'SegmentCompactionTrigger:15 SegmentRebuildReason:29 resolveSegmentContextSwitch:214'),
    ('dsh-go/runtime/minimax-bot-host/bunny-context-budget.mjs', 'constants:12-24 stringTokens:48 estimateMessageTokens:87 omitOldestLargeToolOutput:107 resolveOutputLimit:183 computeContextBudget:217 resolveRequestOutputLimit:249 anchorKey:354 usageAnchor:371 trimOldestTurn:455'),
    ('dsh-go/runtime/minimax-bot-host/bunny-context-compaction.mjs', 'headings/protocol:12-160 parseSections:162 parseLedgerBlock:202 parseCompactionOutput:254 buildContextBlock:317 summaryModelBudget:381 planSegmentCompaction:397 compactor:530 prepareTurn:698'),
    ('dsh-go/runtime/minimax-bot-host/bunny-context-store.mjs', 'NOTE_KINDS:7 tables:60-95 invalidateHistory:108 recover:208 getSummary:240 commitCompaction:269'),
    ('dsh-go/runtime/minimax-bot-host/bunny-text-executor.mjs', 'extractTurns:21 delta:82 run:139 prepareTurn:192 native fallback:227 abort:338'),
    ('dsh-go/runtime/minimax-bot-host/native-model-runtime.mjs', 'resolveModelKeyFor:13-22'),
    ('dsh-go/runtime/minimax-bot-host/runtime-host-session.mjs', 'setSessionModel:137-152 (running turn keeps model)'),
    ('dsh-go/runtime/minimax-bot-host/agent-port.mjs', 'turn model not re-resolved:24-28'),
    ('dsh-go/tooling/android-node-probe/bunny-actions.mjs', 'MAX_TOOL_STEPS:277 MODEL_REQUEST_MAX_BYTES:269 payload:585 planRequest:725 coordinateTurn:1136 compactTurn:1151 system prompt:1394-1432'),
    ('dsh-go/tooling/android-node-probe/bunny-harness.mjs', 'executionWindow:221 compactSteps:276'),
    ('dsh-go/tooling/android-node-probe/bunny-preview.mjs', 'contextStore:462 requestSummary:470-500 createContextCompactor:496 estimateBudget:500-510 executor:531 invalidate:779 fresh:1745-1758'),
    ('dsh-go/tooling/android-node-probe/bunny-chief-policy.mjs', 'bunny_compaction_counts:28 compacted:53'),
]:
    add(p, n)

data['stage3Deliverables'] = [
    'docs/research/bunny-deep-audit-v3/09-CONTEXT-ASSEMBLY.md',
    'docs/research/bunny-deep-audit-v3/10-COMPACTION-ALGORITHM.md',
    'docs/research/bunny-deep-audit-v3/11-MODEL-SWITCH.md',
    'docs/research/bunny-deep-audit-v3/12-CONTEXT-GAP.md',
    'docs/research/bunny-deep-audit-v3/context-budget.json',
    'docs/research/bunny-deep-audit-v3/compaction-contracts.json'
]
sa = data.setdefault('stageArtifacts', {})
sa['stage-3-context'] = '/workspace/qa-runs/deliverables/v3/stage-3-context.zip'
data['testResults'] = data.get('testResults', [])
data['nextStep'] = 'Stage 4 behavior tests T01-T18: run real mobile modules with node:sqlite/temp DB and local fake model; document official BLOCKED reasons; write tests under dsh-go/tooling/bunny-reliability/v3/ and 13-BEHAVIOR-TESTS.md.'
CK.write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
print('CHECKPOINT updated:', data['currentStage'], len(data['completedIds']), 'completed;', len(data['pendingIds']), 'pending')

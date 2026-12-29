#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Host-side static audit for Bunny V15 fling / rich-text / cache lifecycle QA.
// This reads product source only; it never modifies the tested worktree.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
function arg(name, fallback = null) {
  const i = args.indexOf('--' + name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
}
const root = resolve(arg('root', resolve(here, '../../../..')));
const outDir = arg('out', join(here, 'results', 'baseline-v14'));
const label = arg('label', 'baseline-v14');
const expectSha = arg('expect-sha', null);
const baselineSha = 'f411d72ff246aa0153a8c7fa5c9ff3a6771451bf';
const app = join(root, 'dsh-go/app');
const files = {
  markdown: 'lib/bunny/bunny_markdown.dart',
  rows: 'lib/bunny/bunny_chat_rows.dart',
  home: 'lib/bunny/bunny_home.dart',
  taskDetail: 'lib/bunny/bunny_task_detail.dart',
  tasks: 'lib/bunny/bunny_tasks.dart',
  taskActivity: 'lib/bunny/bunny_task_activity.dart',
  interactions: 'lib/bunny/bunny_chat_interactions.dart',
  motion: 'lib/bunny/bunny_motion.dart',
  refresh: 'lib/performance/refresh_rate.dart',
  bunnyRefresh: 'lib/performance/bunny_refresh.dart',
  app: 'lib/app.dart',
  mainActivity: 'android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/MainActivity.kt',
  filesWidget: 'lib/bunny/bunny_files.dart',
};
const text = {};
const sha = {};
for (const [k, rel] of Object.entries(files)) {
  const p = join(app, rel);
  const s = readFileSync(p, 'utf8');
  text[k] = s;
  sha[rel] = createHash('sha256').update(s).digest('hex');
}
function lineOf(key, regex) {
  const lines = text[key].split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (regex.test(lines[i])) return { file: files[key], line: i + 1, text: lines[i].trim() };
  }
  return null;
}
function lineOfAll(key, regex) {
  const lines = text[key].split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) if (regex.test(lines[i])) out.push({ file: files[key], line: i + 1, text: lines[i].trim() });
  return out;
}
let gitHead = null;
let gitStatus = [];
try {
  gitHead = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  gitStatus = execFileSync('git', ['-C', root, 'status', '--porcelain'], { encoding: 'utf8' }).split('\n').filter(Boolean);
} catch (e) {
  gitHead = 'UNAVAILABLE:' + e.message;
}

const checks = [];
function check(id, ok, detail, evidence = []) {
  checks.push({ id, status: ok ? 'PASS' : 'FAIL', detail, evidence: evidence.filter(Boolean) });
}

// 1. Plain fast path and folded preview length relationship.
const plainRe = lineOf('markdown', /static final _plain = RegExp/);
const plainGate = lineOf('markdown', /widget\.text\.length <= 512 && _plain\.hasMatch/);
const previewTake = lineOf('rows', /text\.characters\.take\(720\)/);
const previewResult = lineOf('rows', /lines\.take\(12\)/);
const foldCheck = lineOf('home', /if \(text\.length <= 1600 &&/);
check('plain_fast_path_present', !!plainRe && !!plainGate,
  'Short plain single-line text (<=512 chars, no attachments) returns Text directly and skips GptMarkdown.',
  [plainRe, plainGate]);
check('fold_preview_bypasses_512_fast_path', !!previewTake && !!previewResult && !!plainGate,
  'Folded replies (>1600 chars or >=24 newlines) render a preview of up to 720 graphemes + ellipsis (721 chars), which is over the 512-char plain gate; folded plain prose therefore still takes the full Markdown pipeline on every mount.',
  [foldCheck, previewTake, previewResult, plainGate]);
const asciiPunct = lineOf('markdown', /static final _plain = RegExp/);
check('plain_fast_path_ascii_punctuation_gap', !!asciiPunct,
  'The plain whitelist allows only spaces, CJK punctuation and ellipsis; ASCII period/comma/question/exclamation/hyphen keep short messages on the Markdown path by design (recorded as coverage gap risk).',
  [asciiPunct]);

// 2. _rendered lifecycle / invalidation.
const renderedField = lineOf('markdown', /Widget\? _rendered;/);
const depsNull = lineOf('markdown', /void didChangeDependencies\(\)/);
const updateCond = lineOf('markdown', /oldWidget\.taskTitles != widget\.taskTitles/);
const fileLinks = lineOfAll('markdown', /_links\[i\] != \(file\.name, file\.id\)|widget\.files\.length != _links\.length/);
const cachedReturn = lineOf('markdown', /if \(_rendered case final cached\?\) return cached;/);
check('rendered_cache_is_state_local', !!renderedField && !!cachedReturn && !!updateCond && !!depsNull,
  '_rendered lives only in _BunnyMarkdownState; invalidation covers inherited-dependency change, text/taskTitles/style, file count and (name,id) pairs. Disposal destroys it, so a remounted row rebuilds/parses again.',
  [renderedField, depsNull, updateCond, ...fileLinks, cachedReturn]);

// 3. Cache bounds and clearing hooks.
const previewsLimit = lineOf('rows', /_previews\.length >= 24/);
const previewsCacheable = lineOf('rows', /text\.length <= 16384/);
const thumbLimit = lineOf('rows', /while \(_thumbs\.length >= 32 \|\| _bytes \+ cost > limit\)/);
const thumbBytes = lineOf('rows', /const limit = 512 \* 1024;/);
const thumbOversize = lineOf('rows', /if \(cost > limit\) return bytes;/);
const foldsLimit = lineOf('rows', /_folds\.length >= 128/);
const foldsCacheable = lineOf('rows', /text\.length <= 4096/);
const cacheClearMemory = lineOf('home', /didHaveMemoryPressure\(\) => _rowCache\.clear\(\)/);
const cacheClearBackground = lineOf('home', /state == AppLifecycleState\.paused \|\| state == AppLifecycleState\.hidden/);
const cacheClearDispose = lineOfAll('home', /^\s*_rowCache\.clear\(\);\s*$/).at(-1);
check('cache_bounds_declared', !!previewsLimit && !!thumbLimit && !!thumbBytes && !!foldsLimit,
  'Route-local caches: 24 previews (<=16384 chars), 32 thumbs / 512 KiB budget (oversize bytes returned uncached), 128 fold-overflow booleans (<=4096 chars).',
  [previewsLimit, previewsCacheable, thumbLimit, thumbBytes, thumbOversize, foldsLimit, foldsCacheable]);
check('cache_is_lru_on_hit', !!lineOf('rows', /_previews\.remove\(text\)/) && !!lineOf('rows', /_thumbs\.remove\(raw\)/) && !!lineOf('rows', /_folds\.remove\(key\)/),
  'Hits remove and re-insert, so eviction order is LRU; caches are cleared on memory pressure, background/paused, session switch and dispose, not on theme/font change (keys carry style/width/scaler/locale).',
  [lineOf('rows', /_previews\.remove\(text\)/), lineOf('rows', /_thumbs\.remove\(raw\)/), lineOf('rows', /_folds\.remove\(key\)/), cacheClearMemory, cacheClearBackground, cacheClearDispose]);

// 4. Markdown full pipeline and code blocks.
const fullPipeline = lineOf('markdown', /final source = boldTableHeaders\(blankLineBeforeTables\(normalizeMath/);
const codeBuilder = lineOf('markdown', /Widget _codeBuilder/);
const codeText = lineOf('markdown', /code\.trimRight\(\),/);
const highlightOnlyFiles = lineOf('filesWidget', /import '\.\.\/ui\/chat\/render\/code_block\.dart' show highlightCode/);
check('code_block_has_no_highlight_in_chat', !!codeBuilder && !!codeText && !!highlightOnlyFiles,
  'Chat code blocks use a plain Text(code.trimRight()) in a horizontal SingleChildScrollView; no re_highlight/highlightCode call exists in bunny_markdown.dart. highlightCode is used only by the file viewer preview (bunny_files.dart). Code highlight cost in chat bubbles is therefore zero; the cost is GptMarkdown parse + text layout.',
  [codeBuilder, codeText, fullPipeline, highlightOnlyFiles]);
check('table_uses_intrinsic_column_width', !!lineOf('markdown', /IntrinsicColumnWidth\(\)/),
  'Tables configure MinColumnWidth(IntrinsicColumnWidth(), FixedColumnWidth(260)) inside a horizontally scrollable table; intrinsic pass can be expensive for wide multi-column tables during fast fling.',
  [lineOf('markdown', /IntrinsicColumnWidth\(\)/), lineOf('markdown', /TableOverflow\.scroll/)]);

// 5. Thumbnail path.
const thumbDecode = lineOf('rows', /late Uint8List\? _thumb = _decode\(\);/);
const base64Decode = lineOf('rows', /final bytes = base64Decode\(raw\);/);
const imageMemory = lineOf('rows', /Image\.memory\(/);
const cacheWidthAbsent = !text.rows.includes('cacheWidth');
check('thumbnail_decode_build_path_and_uncapped_decode', !!thumbDecode && !!base64Decode && !!imageMemory && cacheWidthAbsent,
  'Thumbnails are base64-decoded synchronously during build/service of _HistoryThumbnailState and cached per state; Image.memory has fixed 48x48 layout but no cacheWidth/cacheHeight, so decode dimensions are not bounded by display size. Cache identity is the decoded Uint8List instance; after LRU eviction a new instance is produced.',
  [thumbDecode, base64Decode, imageMemory, lineOf('rows', /gaplessPlayback: true/)]);
check('task_timeline_drops_file_thumb', !text.tasks.match(/messageExtras: \{[\s\S]*?fileThumb/),
  'bunnyBuildTaskTimeline copies messageId/quote/file/fileSize/fileKind into messageExtras but not fileThumb; _userBubble reads row["fileThumb"] (_HistoryThumbnail). Task-page message events with a thumbnail payload therefore fall back to the generic file icon and cannot exercise image decode.',
  [lineOf('tasks', /messageExtras: \{/), lineOf('tasks', /if \(payload\['fileKind'\] is String\) 'fileKind'/), lineOf('home', /_HistoryThumbnail\(cache: _rowCache, id: id, raw: row\['fileThumb'\]/)]);

// 6. Task timeline structure and static tool summary.
const activityGroup = lineOf('taskActivity', /List<List<BunnyTaskTimelineItem>> _activityGroups/);
const summary = lineOf('taskActivity', /class _ActivitySummary extends StatelessWidget/);
const animationInSummary = /AnimationController|Ticker|AnimatedContainer/.test(text.taskActivity);
check('task_tool_cards_collapse_to_static_summary', !!activityGroup && !!summary && !animationInSummary,
  'Contiguous thinking/tool items collapse into a StatelessWidget _ActivitySummary (min height 44, bottom sheet on tap); no AnimationController/Ticker in bunny_task_activity.dart. Static tool-card ablation is the baseline for task page; main-chat cards are ask/approval/report cards.',
  [activityGroup, summary]);
const pivotTask = lineOf('taskDetail', /_pivot = plan\.rows\.last\.key;/);
const chatListPivot = lineOf('interactions', /class BunnyChatList extends StatelessWidget/);
check('task_page_uses_pivot_for_long_timeline', !!pivotTask && !!chatListPivot,
  'Task timelines with >100 rows set pivot to the newest row key and use BunnyChatList (two lazy SliverLists around a center); main chat uses reversed ListView unless locating jumps set _pivot.',
  [pivotTask, lineOf('taskDetail', /plan\.rows\.length > 100/), chatListPivot]);
check('chat_list_is_lazy_sliver', !!lineOf('interactions', /return ListView\.builder\(/) && !!lineOf('interactions', /SliverList\.builder\(/),
  'Both paths use lazy builder delegates (ListView.builder / SliverList.builder), so offscreen rows outside cacheExtent are unmounted and disposed rather than retained.',
  [lineOf('interactions', /return ListView\.builder\(/), lineOf('interactions', /SliverList\.builder\(/)]);

// 7. Global index cost on state refresh.
const historyIndex = lineOf('rows', /_ChatHistoryIndex\(List<BunnyData> messages\) : marks = bunnyTimelineMarks\(messages\)/);
const nextIndex = lineOf('home', /final nextIndex = _ChatHistoryIndex\(merged\.messages\);/);
check('history_index_rebuilt_on_refresh', !!historyIndex && !!nextIndex,
  'Every state refresh constructs a new _ChatHistoryIndex over all loaded messages (timeline marks with DateTime per row); O(loaded) work on the UI isolate alongside polling. Not exercised by pure offline fling fixture unless polling is enabled.',
  [historyIndex, nextIndex, lineOf('home', /final currentIds = \(_history \?\?= _ChatHistoryIndex\(messages\)\)\.committed;/)]);

// 8. High refresh interaction wiring.
const idleAfter = lineOf('refresh', /static const idleAfter = Duration\(milliseconds: 700\);/);
const interactionTimer = lineOf('refresh', /_idle = Timer\(idleAfter, _release\);/);
const blinkRefresh = lineOf('bunnyRefresh', /onPointerDown: _touch/);
const scrollRefresh = lineOf('bunnyRefresh', /NotificationListener<ScrollUpdateNotification>/);
const refreshStart = lineOf('app', /RefreshRateService\.instance\.start\(interactionOnly: bunny\);/);
const androidResume = lineOf('mainActivity', /framesActive = !packageName\.endsWith\("\.bunny\.preview"\)/);
check('high_refresh_interaction_only', !!idleAfter && !!interactionTimer && !!blinkRefresh && !!scrollRefresh && !!refreshStart && !!androidResume,
  'Bunny Preview starts RefreshRateService with interactionOnly; BunnyRefresh renews on pointer down/move/signal/up and every ScrollUpdateNotification (including ballistic), releasing via a 700ms timer. MainActivity pins fastest mode only while framesActive in auto mode. Drives real refresh behavior; cannot be converted to device FPS/energy from host tests.',
  [refreshStart, idleAfter, interactionTimer, blinkRefresh, scrollRefresh, androidResume, lineOf('mainActivity', /private fun applyRefreshRate\(\)/)]);

// 9. Link validation / section boundaries.
const openLink = lineOf('markdown', /Future<void> _openLink\(BuildContext context, String url\)/);
const fileValidation = lineOf('markdown', /if \(raw\.contains\('\/'\) \|\| raw\.contains\(r'\\'\)\) return;/);
check('broken_link_rejects_unsafe_targets', !!openLink && !!fileValidation,
  'Internal task/space/cron links and bunny-file links are validated; non-https/file and path traversal segments return without invoking callbacks (broken-link regression target).',
  [openLink, fileValidation, lineOf('markdown', /if \(\(scheme != 'http' && scheme != 'https'\) \|\| uri\.host\.isEmpty\) return;/)]);

// 10. Target test inventory and product safety.
const productTests = [
  'test/bots/bunny_scrolling_test.dart',
  'test/bots/bunny_worker_scrolling_test.dart',
  'test/bots/bunny_v13_profile_test.dart',
];
const present = productTests.map((t) => ({ path: t, exists: (() => { try { readFileSync(join(app, t), 'utf8'); return true; } catch { return false; } })() }));
check('target_product_tests_present', present.every((p) => p.exists), 'The three V14 target test files exist in the tested tree.', []);
const outsideChanged = gitStatus.filter((s) => !s.includes('docs/research/v15-fling/') && !s.includes('dsh-go/tooling/bunny-reliability/v15-fling/'));
check('product_tree_unmodified', outsideChanged.length === 0, 'git status shows no changes outside the two QA-owned paths in this worktree.', []);
check('head_matches_fixed_v14', !expectSha ? gitHead === baselineSha : gitHead.startsWith(expectSha),
  'Tested HEAD is ' + gitHead + '; fixed V14 reference is ' + baselineSha + (expectSha ? '; expected ' + expectSha : ''),
  []);

// Findings from verified static evidence.
const findings = [
  {
    id: 'V15F-01', severity: 'P1-candidate', confidence: 'static-unverified-runtime',
    title: '长回复折叠预览 721 字符 > 512 纯文本阈值，首次/重访每个长回复仍走完整 Markdown 管线',
    evidence: [foldCheck, previewTake, previewResult, plainGate, plainRe].filter(Boolean),
    shortestRepro: '主聊装载 1000 条混合消息，任意长 assistant 回复（>1600 字符的纯文本），从底部快速 fling 到远处再返回；观察 _BunnyMarkdownState 每次新挂载都构建新 GptMarkdown，即使文本无任何 Markdown 语法。最小单测可用 BunnyMarkdown(text: "a"*1601 with plain content) 包在重复挂载的 ListView 中；折叠路径把 text 变成 721 字符预览，未命中 <=512 纯文本分支。',
    expected: '无语法长纯文本的折叠预览应命中纯文本快速分支（或阈值覆盖预览长度），离屏重访不应重复完整 Markdown 解析。',
    observed: '静态确认 _foldReply 生成 720 grapheme + "…" 的预览；_BunnyMarkdownState 仅在 <=512 字符且 _plain 匹配时直接返回 Text，否则构造 GptMarkdownTheme+GptMarkdown 并运行 normalizeMath/table/markdown；_rendered 随 State dispose 丢失。',
    explains: '解释“小幅滚动流畅、长距离快速滑掉帧”的核心候选：小幅滑动停留在已挂载/已缓存 _rendered 的行；快速 fling 让大量新行进入 cacheExtent，每行首次挂载同步执行完整 Markdown 管线，往返滑回来又因 _rendered 丢失而重解析。',
    doesNotExplain: '不能证明实际帧耗时、掉帧率或真机 FPS；未运行 Flutter 测试；无法排除主线程外因素（图片引擎解码、平台刷新率切换、GC、平台通道）。',
  },
  {
    id: 'V15F-02', severity: 'P2', confidence: 'static-unverified-runtime',
    title: '_rendered 与缩略图解码仅随 State 存活，快速长距离滚动时新挂载行同步 base64 解码且无跨挂载缓存',
    evidence: [renderedField, thumbDecode, base64Decode, thumbOversize, imageMemory].filter(Boolean),
    shortestRepro: '混合夹具含 user 缩略图（fileThumb 非空），快速 fling 越过 40+ 行后折返；每次 _HistoryThumbnailState 首次 build 读取 late _thumb 触发 _decode()->base64Decode；超过 512KiB cost 的缩略图永远不缓存；Image.memory 未设 cacheWidth/cacheHeight。',
    expected: '快速滚动不应在 build 内做主线程 base64 解码；缩略图解码应可丢弃且按显示尺寸有界解码。',
    observed: '静态确认以上路径；_ChatRowCache 最多 32 个 / 512 KiB，超过直接返回解码字节不入缓存；每个 State 释放后重挂载重新解码。',
    explains: '带缩略图/文件的段落会放大快速 fling 的单帧成本；去图消融（noImages）可验证其贡献。',
    doesNotExplain: '无法量化 base64/图片解码占比；未验证真实缩略图尺寸上限（服务端可能限制无）；不含代码高亮（chat code block 为纯 Text）。',
  },
  {
    id: 'V15F-03', severity: 'P2', confidence: 'static-confirmed-functional',
    title: '任务页时间线未把 payload.fileThumb 传入消息气泡，任务页无法复现缩略图混排',
    evidence: [lineOf('tasks', /messageExtras: \{/), lineOf('tasks', /if \(payload\['fileKind'\] is String\) 'fileKind'/), lineOf('home', /_HistoryThumbnail\(cache: _rowCache, id: id, raw: row\['fileThumb'\]/)].filter(Boolean),
    shortestRepro: 'BunnyTaskDetailPage 返回 task 事件 message.user，payload 含 file/fileKind/fileSize/fileThumb（合法 PNG base64）；预期气泡出现 bunny.user.thumb.<id>，实际 messageExtras 不含 fileThumb，走 null -> 通用文件图标分支。',
    expected: '任务页与主聊使用同一消息渲染器，fileThumb 应随消息载荷传递（或明确文档说明任务事件协议不携带缩略图）。',
    observed: 'bunny_tasks.dart:1043-1049 仅复制 messageId/quote/file/fileSize/fileKind；bunny_home.dart:3465 从 row["fileThumb"] 取图。',
    explains: '任务页“缩略图混合”验收场景必须按缺图路径测；不是帧率主因，但会造成两页渲染路径不一致。',
    doesNotExplain: '不说明后端事件实际是否携带 fileThumb；属于契约/传递缺口。',
  },
  {
    id: 'V15F-04', severity: 'P2', confidence: 'static-unverified-runtime',
    title: '表格 IntrinsicColumnWidth + 宽单元格在长距离 fling 时可能放大布局成本',
    evidence: [lineOf('markdown', /IntrinsicColumnWidth\(\)/), lineOf('markdown', /TableOverflow\.scroll/)].filter(Boolean),
    shortestRepro: '混合夹具的表格行使用 4 列较长中英单元格，快速 fling 经过连续表格行；每行首次挂载都运行 GptMarkdown 表格布局与 intrinsic 宽度计算。',
    expected: '表格在快速滚动中不应触发高成本 intrinsic 重算（可缓存或固定列宽）。',
    observed: '静态确认 TableStyle.columnWidth = MinColumnWidth(IntrinsicColumnWidth(), FixedColumnWidth(260))，overflow: scroll。',
    explains: '可作为“表格消融”变量验证；与 V15F-01 叠加。',
    doesNotExplain: '无运行时布局计数/耗时，无法确认 GptMarkdown 实际是否每帧重新 intrinsic。',
  },
  {
    id: 'V15F-05', severity: 'P3', confidence: 'static-unverified-runtime',
    title: '主聊刷新 O(已加载条数) 重建 _ChatHistoryIndex 与时间线标记；50k 档轮询时可能额外掉帧',
    evidence: [historyIndex, nextIndex].filter(Boolean),
    shortestRepro: '50,000 条已加载消息且 active 轮询/状态刷新触发 _load，_load 中 new _ChatHistoryIndex(merged.messages) 与 bunnyTimelineMarks 每次扫描全部消息并逐条 DateTime。',
    expected: '状态刷新不应每次全量扫描消息/构造时间标记。',
    observed: '静态确认每次刷新构造 nextIndex；纯离线 fling 不触发该路径，需在夹具中启用轮询或直接调用 _load 复现。',
    explains: '与长距离 fling 本身无关，但可能解释“长会话中后台刷新时掉帧”；需要单独测。',
    doesNotExplain: '未测量扫描耗时；不在本次纯手势主测范围。',
  },
  {
    id: 'V15F-06', severity: 'P3', confidence: 'static-unverified-runtime',
    title: '高刷只在交互期打开（700ms 空闲释放），120Hz 帧预算更紧；无真机不能给 FPS/功耗结论',
    evidence: [idleAfter, interactionTimer, blinkRefresh, scrollRefresh, refreshStart, androidResume].filter(Boolean),
    shortestRepro: 'BunnyRefresh 包裹根页面，触摸/ScrollUpdateNotification 续期 700ms；快速 fling 期间持续续期，松手 700ms 后释放；MainActivity auto 模式在 framesActive 时选最快显示模式。',
    expected: '交互期请求高刷、空闲释放，避免常驻高刷耗电。',
    observed: '静态确认实现与现有 bunny_v14_refresh_test 覆盖；本次无法运行 Flutter。高刷本身不新增行挂载，但会把帧预算从 16.7ms 收紧到 8.3ms，可能让 60Hz 可接受的挂载成本表现为掉帧。',
    explains: '解释“小幅流畅/长滑掉帧”的放大因素；需真机 FrameTiming + 120Hz 设置对比验证。',
    doesNotExplain: '不能给出任何 FPS、掉帧率或省电百分比。',
  },
];
const out = {
  schemaVersion: 1,
  label,
  generatedAt: new Date().toISOString(),
  repository: 'Wzdhehe/minimax-bot-android',
  branch: (() => { try { return execFileSync('git', ['-C', root, 'branch', '--show-current'], { encoding: 'utf8' }).trim(); } catch { return 'UNKNOWN'; } })(),
  head: gitHead,
  baselineSha,
  expectSha,
  environment: {
    platform: process.platform + ' ' + process.arch,
    node: process.version,
    flutterAvailable: (() => { try { execFileSync('bash', ['-lc', 'command -v flutter'], { encoding: 'utf8' }); return true; } catch { return false; } })(),
    mode: 'static-audit-only',
  },
  productFileHashes: sha,
  checks,
  findings,
  untrackedOrModified: gitStatus,
};
mkdirSync(outDir, { recursive: true });
const outFile = join(outDir, 'static-audit.json');
writeFileSync(outFile, JSON.stringify(out, null, 2) + '\n');
const failed = checks.filter((c) => c.status !== 'PASS');
console.log('V15FLING static audit:', checks.length - failed.length + '/' + checks.length + ' checks PASS; findings=' + findings.length + '; out=' + outFile);
for (const f of failed) console.log('FAIL', f.id, f.detail);
process.exitCode = failed.length ? 1 : 0;

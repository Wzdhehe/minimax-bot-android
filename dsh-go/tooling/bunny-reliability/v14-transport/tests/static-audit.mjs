// SPDX-License-Identifier: AGPL-3.0-only
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {findLine, lines} from '../lib/source.mjs';

const FILES = {
  home: 'dsh-go/app/lib/bunny/bunny_home.dart',
  detail: 'dsh-go/app/lib/bunny/bunny_task_detail.dart',
  foreground: 'dsh-go/app/lib/bunny/bunny_foreground.dart',
  policy: 'dsh-go/app/lib/bunny/bunny_poll_policy.dart',
  preview: 'dsh-go/tooling/android-node-probe/bunny-preview.mjs',
  history: 'dsh-go/runtime/minimax-bot-host/bunny-history.mjs',
  taskQuery: 'dsh-go/runtime/minimax-bot-host/bunny-task-events.mjs',
  scheduler: 'dsh-go/runtime/minimax-bot-host/bunny-task-scheduler.mjs',
  transport: 'dsh-go/runtime/minimax-bot-host/bot-fd-transport.mjs',
  ingress: 'dsh-go/runtime/minimax-bot-host/bot-fd-ingress.mjs',
  notices: 'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/runtime/BunnyNotifications.kt',
  polling: 'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/runtime/BunnyPolling.kt',
  main: 'dsh-go/app/lib/main.dart',
  gradle: 'dsh-go/app/android/app/build.gradle.kts',
};

export async function run({root}) {
  const anchors = {};
  const checks = [];
  const anchor = (key, file, needle) => {
    const line = findLine(root, FILES[file], needle);
    anchors[key] = {file: FILES[file], line, needle};
    return line;
  };
  const check = (name, condition, detail = null) => checks.push({name, passed: Boolean(condition), ...(detail ? {detail} : {})});
  const text = key => readFileSync(join(root, FILES[key]), 'utf8');

  anchor('entry.bunnyPreview', 'main', "bool.fromEnvironment('BUNNY_PREVIEW') ? BunnyHome() : BotEntry()");
  anchor('entry.previewApplicationId', 'gradle', 'io.github.ccch1mneyyy.dsh_app.bunny.preview');
  anchor('client.httpBase', 'home', "RegExp(r'^http://127\\.0\\.0\\.1:[0-9]{1,5}$')");
  anchor('client.diagnosticsSuppressOk', 'home', "if (code != 'ok' || !const {'progress','task/inbox','state'}.contains(action))");
  anchor('home.poll.delay', 'home', "final delay = _covered && !_localTurnAuthorized ? const Duration(seconds: 3) : _localTurnAuthorized ? const Duration(milliseconds: 350) : _progressPace.delay(350, 700);");
  anchor('home.poll.progressCall', 'home', "final progress = await client.call('progress').timeout(const Duration(seconds: 12));");
  anchor('home.poll.progressChangedLoad', 'home', "if (active is Map && active['progress'] is int && active['progress'] > _progressCount) {");
  anchor('home.poll.loadCall', 'home', 'await _load(reconnect: false);');
  anchor('home.load.defaultRefreshInbox', 'home', 'Future<void> _load({bool reconnect = true, bool refreshInbox = true}) async {');
  anchor('home.load.refreshInboxImmediate', 'home', 'if (refreshInbox) {');
  anchor('home.inbox.refresh', 'home', "_taskInboxTimer = Timer(immediate ? Duration.zero : Duration(seconds: _taskInboxSeconds), () {");
  anchor('home.inbox.call', 'home', "final response = await client.call('task/inbox').timeout(const Duration(seconds: 12));");
  anchor('home.inbox.idle', 'home', "final idle = response['active'] == false && inbox.requests.isEmpty && !changed && !busy && !sending;");
  anchor('home.inbox.confirmedIdle', 'home', '_confirmedIdle = idle && baseline != null && !waiting ? _confirmedIdle + 1 : 0;');
  anchor('home.inbox.backoff', 'home', '_taskInboxSeconds = _confirmedIdle >= 5 ? 30');
  anchor('home.inbox.catchKeepsCards', 'home', '// Keep the last pending cards; the next poll or action retries.');
  anchor('home.lifecycle.pause', 'home', 'if (state == AppLifecycleState.paused || state == AppLifecycleState.hidden) {');
  anchor('home.lifecycle.localGrantPoll', 'home', 'if (!_localTurnAuthorized) pollTimer?.cancel();');
  anchor('home.trackInbox', 'foreground', 'bool get _trackInbox => !_backgrounded && (_inboxVisible || _autoMode || _workersActive);');
  anchor('home.covered.poll', 'home', 'if (waiting && !busy && !sending && !failed) _poll(generation, _activeId, immediate: true);');
  anchor('home.foreground.dispatch', 'foreground', 'void _dispatchPending() {');
  anchor('home.foreground.validMode', 'foreground', 'permission == mode &&');
  anchor('detail.poll.schedule', 'detail', "final delay = task.state == 'running'");
  anchor('detail.poll.call', 'detail', "final response = await widget.call('task', {'sessionId': widget.sessionId, 'afterSeq': _cursor}).timeout(const Duration(seconds: 12));");
  anchor('detail.poll.noChange', 'detail', 'if (!changed) {');
  anchor('detail.poll.catch', 'detail', '// Keep the last good replay; the next one-shot poll retries while active.');
  anchor('detail.covered', 'detail', 'final covered = !TickerMode.valuesOf(context).enabled;');
  anchor('policy.quiet', 'policy', 'milliseconds: _quiet >= 8');
  anchor('preview.progress', 'preview', "if (req.method === 'GET' && req.url === '/bunny/progress') {");
  anchor('preview.inbox', 'preview', "if (req.method === 'GET' && req.url === '/bunny/task/inbox') return reply(200, await taskInbox());");
  anchor('preview.task', 'preview', "if (path === '/task') {");
  anchor('preview.notifications', 'preview', "if (path === '/notifications') {");
  anchor('preview.inbox.sweep', 'preview', 'await recall.sweep().catch(()=>{});');
  anchor('preview.inbox.pending', 'preview', 'const requests = await taskQuery.listPendingRequests();');
  anchor('preview.notifications.wakeWork', 'preview', 'await tasks.hasWakeWork()');
  anchor('preview.notifications.fullEvents', 'preview', 'events:[...notices.values()]');
  anchor('preview.noticesCap', 'preview', 'if (notices.size > 256) retireNotice(notices.keys().next().value);');
  anchor('preview.noticesTtl', 'preview', "noticeDb.prepare('DELETE FROM bunny_notice_queue WHERE created<?').run(now()-86400000);");
  anchor('history.sweep', 'history', 'async function sweep(){');
  anchor('history.gate', 'history', 'nextSweep=now()+3600000;');
  anchor('history.expiry', 'history', 'if(!directory.get().expiry)return;');
  anchor('history.ruleRecheck', 'history', 'if(!rule.expiry||busy())return;');
  anchor('history.batchCap', 'history', 'if(++cleared>=8)break;');
  anchor('history.policyReset', 'history', "if(body.op==='historyPolicy'){nextSweep=0;");
  anchor('taskQuery.pending', 'taskQuery', 'async function listPendingRequests() {');
  anchor('taskQuery.waiting', 'taskQuery', '? await tasks.listWaitingTasks() : await tasks.listTasks();');
  anchor('taskQuery.getTaskLoop', 'taskQuery', 'view = await tasks.getTask(summary.sessionId);');
  anchor('taskQuery.latestSeq', 'taskQuery', 'latest = events.latestSeq(summary.sessionId);');
  anchor('scheduler.waitingSql', 'scheduler', "WHERE state IN ('waiting_answer', 'waiting_approval')");
  anchor('scheduler.hasWakeWork', 'scheduler', 'async function hasWakeWork() {');
  anchor('scheduler.hasWakeWorkList', 'scheduler', 'tasks.listTasks({ callerSessionId: mainSessionId })');
  anchor('scheduler.wakeState', 'scheduler', 'const state = store.wakeState(view.sessionId) ?? ensureRuntime(view, timestamp).state;');
  anchor('transport.max', 'transport', 'const MAX_CONNECTIONS = 64;');
  anchor('transport.busy', 'transport', "if (sockets.size >= MAX_CONNECTIONS) throw failure('bot_transport_busy');");
  anchor('ingress.acceptFailure', 'ingress', "try { transport.accept(result.fd); } catch { throw unavailable(); }");
  anchor('notices.pollPath', 'notices', 'url(live.getValue("baseUrl") + "/bunny/notifications")');
  anchor('notices.callTimeout', 'notices', 'callTimeout(5, TimeUnit.SECONDS)');
  anchor('notices.onlineWake', 'notices', 'put("online",BunnyBackground.online(app)).put("wake",wake)');
  anchor('polling.cadence.start', 'polling', 'started=true; schedule(1000L)');
  anchor('polling.cadence.active', 'polling', 'changed || pending || plan.active || delay<5000L -> 5000L');
  anchor('polling.cadence.idle', 'polling', 'else -> minOf(30000L,delay*2)');
  anchor('polling.urgent', 'polling', 'urgent -> 2000L');
  anchor('polling.oneInflight', 'polling', 'One in-flight read plus at most one queued refresh.');

  const sweepCallers = [...text('preview').matchAll(/recall\.sweep\(\)/g)].length;
  check('entry.preview_does_not_use_legacy_dsh', text('main').includes("bool.fromEnvironment('BUNNY_PREVIEW') ? BunnyHome() : BotEntry()") && text('gradle').includes('if (bunnyPreview) "build/bunny-preview"'));
  check('poll_thresholds_present', text('home').includes('Duration(milliseconds: 350)') && text('home').includes('_progressPace.delay(350, 700)') && text('policy').includes('_quiet >= 8'));
  check('progress_change_reloads_state', findLine(root, FILES.home, "active['progress'] > _progressCount") > 0 && findLine(root, FILES.home, 'await _load(reconnect: false);') > 0);
  check('reload_refreshes_inbox_by_default', text('home').includes('Future<void> _load({bool reconnect = true, bool refreshInbox = true}) async {') && text('home').includes('unawaited(_refreshTaskInbox());'));
  check('inbox_backoff_blocked_while_waiting', text('home').includes("_confirmedIdle = idle && baseline != null && !waiting ? _confirmedIdle + 1 : 0;"));
  check('inbox_calls_sweep_single_caller', sweepCallers === 1 && findLine(root, FILES.preview, 'await recall.sweep().catch(()=>{});') > 0);
  check('sweep_gate_exactly_one_hour', text('history').includes('nextSweep=now()+3600000;'));
  check('sweep_slot_consumed_before_recheck', text('history').indexOf('nextSweep=now()+3600000;') < text('history').indexOf('if(!rule.expiry||busy())return;'));
  check('notifications_full_events_no_revision', text('preview').includes('events:[...notices.values()]') && !text('preview').includes('unchanged:true') && !text('preview').includes('knownRevision'));
  check('notifications_has_wake_work_scan', text('preview').includes('await tasks.hasWakeWork()') && text('scheduler').includes('async function hasWakeWork()'));
  check('fd_max_64_and_ingress_stops_on_accept_error', text('transport').includes('const MAX_CONNECTIONS = 64;') && text('ingress').includes("try { transport.accept(result.fd); } catch { throw unavailable(); }"));
  check('native_notice_poll_short_and_capped', text('polling').includes('else -> minOf(30000L,delay*2)') && text('polling').includes('changed || pending || plan.active || delay<5000L -> 5000L'));
  check('local_grant_keeps_background_poll', text('home').includes('if (!_localTurnAuthorized) pollTimer?.cancel();'));
  check('task_detail_covered_stops_poll', text('detail').includes('if (!mounted || _hidden || _covered || task == null') || text('detail').includes('if (!mounted || _hidden || _covered || _loading) return;'));
  check('success_poll_metrics_not_logged_as_events', text('home').includes("!const {'progress','task/inbox','state'}.contains(action)"));

  const failed = checks.filter(c => !c.passed);
  return {anchors, checks, passed: checks.length - failed.length, total: checks.length, failed: failed.map(c => c.name),
    sourceLines: Object.fromEntries(Object.entries({home: [[1368,1431],[1434,1511],[1114,1145],[1304,1311],[717,748],[931,963],[102,130]],
      detail: [[783,855],[234,268]], policy: [[5,23]], preview: [[1941,1946],[2144,2170],[2408,2418]], history: [[425,445]], scheduler: [[1215,1228],[714,755]], transport: [[8,59]], notices: [[80,151]], polling: [[10,25],[50,112]]})
      .map(([k, ranges]) => [k, ranges.map(([a,b]) => ({file: FILES[k], range: [a,b], lines: lines(root, FILES[k], a, b)}))]))};
}

// SPDX-License-Identifier: AGPL-3.0-only
// Minimal repeatable widget test for V16 background questions while the main
// chat owns the browser: folded first, one manual expand, no duplicate cards,
// no focus steal, draft and stop entry kept. Synthetic data only.

import 'dart:convert';

import 'package:dsh_app/bunny/bunny_browser.dart';
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/bunny_permission_panel.dart';
import 'package:dsh_app/bunny/bunny_settings.dart';
import 'package:dsh_app/bunny/bunny_theme.dart';
import 'package:dsh_app/l10n/l10n.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

Map<String, dynamic> _task(String id, String title, String state) => {
      'sessionId': id,
      'title': title,
      'state': state,
      'createdAtMs': 1700000000000,
      'updatedAtMs': 1700000001000,
      'latestSeq': 1,
      'space': {'id': 'space-1', 'name': '默认空间'},
      'model': {'providerId': 'p', 'modelId': 'Worker'},
    };

Map<String, dynamic> _permissionEntry(String requestId) {
  final now = DateTime.now().millisecondsSinceEpoch;
  final expires = now + 120000;
  const question = 'Bunny 请求覆盖文件「v1/report.md」，是否允许？';
  return {
    'task': _task('task-b', 'B权限任务', 'waiting_approval'),
    'request': {
      'requestId': requestId,
      'kind': 'permission',
      'status': 'pending',
      'question': question,
      'version': 1,
      'steps': [
        {
          'question': question,
          'options': [
            {'label': 'allow', 'description': '仅本次允许'},
            {'label': 'deny', 'description': '不执行此操作'},
          ],
        },
      ],
      'permission': {
        'action': 'overwrite_deliverable',
        'risk': 'high',
        'expiresAt': expires,
        'schemaVersion': 1,
        'requestId': requestId,
        'digest': 'digest-fixture-$requestId',
      },
      'expiresAtMs': expires,
      'createdAtMs': now,
    },
  };
}

Map<String, dynamic> _askEntry(String requestId) {
  final now = DateTime.now().millisecondsSinceEpoch;
  const question = 'D任务确认范围？';
  return {
    'task': _task('task-d', 'D提问任务', 'waiting_answer'),
    'request': {
      'requestId': requestId,
      'kind': 'ask',
      'status': 'pending',
      'question': question,
      'steps': [
        {
          'question': question,
          'multiple': false,
          'options': [
            {'label': '方案 A'},
            {'label': '方案 B'},
          ],
        },
      ],
      'createdAtMs': now,
      'expiresAtMs': now + 120000,
    },
  };
}

Map<String, dynamic> _inbox(List<Map<String, dynamic>> requests) => {
      'mainSessionId': 'main',
      'active': true,
      'requests': requests,
      'reports': {'total': 0, 'latestAtMs': 0},
    };

class _WidgetClient extends BunnyClient {
  _WidgetClient() {
    state = {
      'preview': true,
      'models': [
        {
          'providerId': 'p',
          'modelId': 'MiniMax-M3',
          'name': 'Local',
          'efforts': ['max', 'low'],
          'contextWindow': 512000,
          'apiFormat': 'anthropic-messages',
          'inputs': ['text'],
        },
        {
          'providerId': 'p',
          'modelId': 'Worker',
          'name': 'Local',
          'efforts': <String>[],
          'contextWindow': 512000,
          'apiFormat': 'anthropic-messages',
          'inputs': ['text'],
        },
      ],
      'assistant': {'providerId': 'p', 'modelId': 'MiniMax-M3'},
      'task': null,
      'permission': 'default',
      'messages': [
        {'id': 'm1', 'role': 'user', 'text': '历史消息 1', 'read': true},
        {'id': 'm2', 'role': 'assistant', 'text': '历史消息 2', 'read': true},
      ],
      'tasks': <Map<String, dynamic>>[],
      'inbox': _inbox([]),
      'nextCursor': null,
      'active': {'id': 'running', 'sessionId': 'main', 'read': true, 'progress': 0, 'canSteer': true},
      'terminal': null,
    };
  }

  late Map<String, dynamic> state;
  final calls = <String>[];
  final stopBodies = <Map<String, dynamic>>[];

  @override
  Future<void> connect() async {}

  @override
  void close() {}

  @override
  Future<BunnyData> call(String action, [BunnyData? body]) async {
    calls.add(action);
    switch (action) {
      case 'state':
        return jsonDecode(jsonEncode(state)) as Map<String, dynamic>;
      case 'progress':
        return {'active': state['active']};
      case 'task/inbox':
        return jsonDecode(jsonEncode(state['inbox'])) as Map<String, dynamic>;
      case 'stop':
        stopBodies.add(body == null ? <String, dynamic>{} : Map<String, dynamic>.from(body));
        return {};
      case 'composerCatalog':
        return {'items': <Map<String, dynamic>>[]};
      case 'tasks':
        return {'tasks': <Map<String, dynamic>>[], 'hasMore': false, 'total': 0};
      default:
        return <String, dynamic>{};
    }
  }
}

Widget _app(Widget home) => MaterialApp(
      locale: AppLocale.zhCN,
      localizationsDelegates: L10n.localizationsDelegates,
      supportedLocales: L10n.supportedLocales,
      theme: bunnyTheme(ThemeData(brightness: Brightness.light)),
      home: home,
    );

Future<BunnySettings> _settings() async {
  SharedPreferences.setMockInitialValues({});
  final prefs = await SharedPreferences.getInstance();
  return BunnySettings(prefs: () async => prefs);
}

bool _draftHasFocus(WidgetTester tester) {
  final f = find.byKey(const Key('bunny.draft'));
  if (f.evaluate().isEmpty) return false;
  return tester.widget<TextField>(f).focusNode?.hasFocus ?? false;
}

String _draftText(WidgetTester tester) => tester.widget<TextField>(find.byKey(const Key('bunny.draft'))).controller?.text ?? '';

// "No focus steal" means the app must not move focus onto the approval card
// (incoming request, expand, switch item or polling). User taps may still
// unmount the composer: the expanded queue card replaces the composer slot by
// design (bunny_permission_panel.dart:222-295), so the draft text is checked
// after minimizing instead.
bool _focusInsideApprovalQueue() {
  final context = FocusManager.instance.primaryFocus?.context;
  if (context == null) return false;
  return context.findAncestorWidgetOfExactType<BunnyApprovalQueue>() != null;
}

void _check(String check, List<String> notes, bool ok, [String? detail]) {
  if (!ok) {
    debugPrint('V16FLUTTER|WIDGET|name=background_questions_collapse_expand|status=FAIL|check=$check|notes=${notes.join(',')}|detail=${detail ?? ''}');
    fail('$check failed${detail == null ? '' : ': $detail'}');
  }
  notes.add(check);
}

void main() {
  testWidgets('V16 background questions fold first, one manual expand, no duplicate, no focus steal, draft+stop kept', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 800);
    addTearDown(tester.view.reset);
    final messenger = tester.binding.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(BunnyBrowser.channel, (call) async {
      if (call.method == 'browserSettings') {
        return <String, dynamic>{'enabled': true, 'publicAuto': false, 'vision': false};
      }
      if (call.method.startsWith('browser')) return true;
      return null;
    });
    addTearDown(() => messenger.setMockMethodCallHandler(BunnyBrowser.channel, null));

    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final client = _WidgetClient();
    BunnyBrowser.state.value = {
      'revision': 1,
      'task': BunnyBrowser.mainOwner,
      'instance': 3,
      'host': 'fixture.example',
      'committedUrl': 'https://fixture.example/',
      'phase': 'ready',
      'manual': false,
      'interactive': false,
      'step': 'inspect',
      'canCollapse': true,
    };
    addTearDown(() => BunnyBrowser.state.value = null);
    client.state['inbox'] = _inbox([_permissionEntry('pq'), _askEntry('dq')]);

    await tester.pumpWidget(_app(BunnyHome(client: client, settings: await _settings())));
    await tester.pump();
    await tester.pump();
    await tester.pump();

    final notes = <String>[];
    _check('browser_card_live', notes, find.byType(BunnyBrowserCard).evaluate().isNotEmpty);
    _check('folded_restore_visible', notes, find.byKey(const Key('bunny.approvals.restore')).evaluate().isNotEmpty);
    _check('folded_request_hidden', notes,
        find.byKey(const Key('bunny.task.request.pq')).evaluate().isEmpty && find.byKey(const Key('bunny.task.request.dq')).evaluate().isEmpty,
        'request cards must not show before manual expand');

    await tester.enterText(find.byKey(const Key('bunny.draft')), '草稿保留');
    await tester.pump();
    _check('draft_focused', notes, _draftHasFocus(tester), 'draft focus lost after inbox arrival');
    _check('draft_text_kept', notes, _draftText(tester) == '草稿保留');
    _check('stop_entry_visible_folded', notes, find.byKey(const Key('bunny.stop')).evaluate().isNotEmpty);

    // One manual expand. No second expand/retap is performed.
    await tester.tap(find.byKey(const Key('bunny.approvals.restore')));
    await tester.pump();
    await tester.pump();
    _check('expanded_once_permission_one_card', notes, find.byKey(const Key('bunny.task.request.pq')).evaluate().length == 1,
        'permission request card count=${find.byKey(const Key('bunny.task.request.pq')).evaluate().length}');
    _check('no_duplicate_inbox_bubble', notes, find.byKey(const Key('bunny.task.inbox.bubble.pq')).evaluate().isEmpty);
    _check('expanded_queue_title_count_two', notes, find.textContaining('任务待处理 · 2').evaluate().length == 1);
    _check('no_focus_steal_after_expand', notes, !_focusInsideApprovalQueue(), 'focus moved onto the approval card');
    _check('composer_slot_replaced_while_expanded', notes, find.byKey(const Key('bunny.draft')).evaluate().isEmpty,
        'documented behavior: expanded queue card takes the composer slot');

    // Switch to the queued ask (second item) and verify it appears once.
    final next = find.byIcon(Icons.skip_next);
    _check('next_item_control_present', notes, next.evaluate().length == 1);
    await tester.tap(next);
    await tester.pump();
    await tester.pump();
    _check('ask_visible_once', notes, find.byKey(const Key('bunny.task.request.dq')).evaluate().length == 1);
    _check('permission_hidden_when_ask_selected', notes, find.byKey(const Key('bunny.task.request.pq')).evaluate().isEmpty);
    _check('ask_option_once', notes, find.text('方案 A').evaluate().length == 1);
    _check('no_focus_steal_after_next', notes, !_focusInsideApprovalQueue());

    // Repeated inbox polls must not duplicate cards, change the selected item,
    // steal focus, or drop the draft/stop entry.
    for (var i = 0; i < 3; i++) {
      await tester.pump(const Duration(seconds: 4));
    }
    _check('repeated_inbox_no_duplicate_card', notes,
        find.byKey(const Key('bunny.task.request.dq')).evaluate().length == 1 && find.byKey(const Key('bunny.task.request.pq')).evaluate().isEmpty,
        'selected ask duplicated or reset after polling');
    _check('repeated_inbox_no_focus_steal', notes, !_focusInsideApprovalQueue());

    // Minimize returns to the folded entry without touching draft/stop.
    await tester.tap(find.byKey(const Key('bunny.approvals.minimize')));
    await tester.pump();
    await tester.pump();
    _check('minimized_restore_visible', notes, find.byKey(const Key('bunny.approvals.restore')).evaluate().length == 1);
    _check('minimized_cards_hidden', notes, find.byKey(const Key('bunny.task.request.dq')).evaluate().isEmpty);
    _check('minimized_no_focus_steal', notes, !_focusInsideApprovalQueue());
    _check('draft_retained_across_expand_minimize', notes, _draftText(tester) == '草稿保留');
    _check('stop_entry_restored_after_minimize', notes, find.byKey(const Key('bunny.stop')).evaluate().length == 1);
    await tester.tap(find.byKey(const Key('bunny.draft')));
    await tester.pump();
    _check('draft_refocusable_after_minimize', notes, _draftHasFocus(tester));

    // Stop entry still works and targets the active turn once.
    await tester.tap(find.byKey(const Key('bunny.stop')));
    await tester.pump();
    await tester.pump();
    _check('stop_called_once_for_active_turn', notes,
        client.stopBodies.length == 1 && client.stopBodies.single['id'] == 'running',
        'stop calls=${client.stopBodies}');

    debugPrint('V16FLUTTER|WIDGET|name=background_questions_collapse_expand|status=PASS|checks=${notes.length}|focusRetained=true|duplicateCards=0|draftRetained=true|stopRetained=true|expandedComposerReplaced=true');
    await tester.pumpWidget(const SizedBox());
    await tester.pump();
  });
}

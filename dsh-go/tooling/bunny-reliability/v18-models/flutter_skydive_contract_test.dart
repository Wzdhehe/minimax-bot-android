// SPDX-License-Identifier: AGPL-3.0-only
// V18 models & execution handoff: real BunnySkydiveController / model sheet / browser helpers.
import 'dart:async';

import 'package:dsh_app/bunny/bunny_skydive.dart';
import 'package:dsh_app/bunny/bunny_skydive_model.dart';
import 'package:dsh_app/bunny/bunny_model_sheet.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

const _models = <Map<String, dynamic>>[
  {
    'providerId': 'bunny-subscription',
    'modelId': 'DeepSeek-Flash',
    'label': 'DeepSeek V4.1 Flash 1214',
    'efforts': ['none'],
  },
  {
    'providerId': 'custom-fixture',
    'modelId': 'custom-model',
    'label': 'Custom Fixture / custom-model',
    'efforts': ['none', 'high'],
  },
];

class FakeSky {
  int seq = 4;
  int revision = 2;
  int opens = 0;
  String session = 's1';
  String run = 'r1';
  String phase = 'ready';
  String? activity;
  String? issue;
  bool pending = false;
  Map<String, dynamic>? approval;
  Map<String, dynamic>? caption;
  List<Map<String, dynamic>> models = _models.map((m) => Map<String, dynamic>.from(m)).toList();
  Map<String, dynamic>? selection = {
    'providerId': 'bunny-subscription',
    'modelId': 'DeepSeek-Flash',
    'effort': 'none',
  };
  Map<String, dynamic> target = {
    'ready': true,
    'app': 'com.demo',
    'targetId': 't1',
    'pageId': 'p1',
  };
  String handoffStatus = 'stopped';
  bool phoneApproveResult = true;
  final calls = <Map<String, dynamic>>[];
  final nativeLog = <(String, Map<String, dynamic>)>[];
  final settingsLog = <(String, Map<String, dynamic>)>[];
  final renders = <Map<String, dynamic>>[];
  Future<Map<String, dynamic>?> Function(String op, Map<String, dynamic> body)? handler;
  Future<Object?> Function(String method, Map<String, dynamic> data)? nativeHandler;

  Map<String, dynamic> view({int? seqOverride, Map<String, dynamic>? extra}) => {
    'sessionId': session,
    'runId': run,
    'revision': revision,
    'seq': seqOverride ?? seq,
    'phase': phase,
    'activity': activity,
    'caption': caption,
    'approval': approval,
    'issue': issue,
    'completed': 0,
    'unknown': null,
    'pending': pending,
    'binding': 'b',
    'models': models,
    'selection': selection,
    ...?extra,
  };

  Map<String, dynamic> snapshot() {
    seq++;
    return view(seqOverride: seq);
  }

  Future<Map<String, dynamic>> call(String method, [Map<String, dynamic>? body]) async {
    expect(method, 'skydive');
    final b = Map<String, dynamic>.from(body ?? const {});
    calls.add(b);
    final op = b['op'] as String;
    final custom = await handler?.call(op, b);
    if (custom != null) return custom;
    switch (op) {
      case 'open':
        opens++;
        return snapshot();
      case 'catalog':
        return {'binding': 'b', 'models': models, 'selection': selection};
      case 'close':
        return {'closed': true};
      case 'check':
        return {...view(seqOverride: seq), 'admitted': true, 'commandId': b['commandId']};
      case 'select':
        selection = Map<String, dynamic>.from(b['selection'] as Map);
        revision++;
        return snapshot();
      case 'pause':
      case 'cancel':
        revision++;
        return snapshot();
      case 'deny':
        approval = null;
        return snapshot();
      case 'input':
      case 'watch':
      case 'reobserve':
        return snapshot();
      default:
        return snapshot();
    }
  }

  Future<Object?> native(String method, Map<String, dynamic> data) async {
    nativeLog.add((method, Map<String, dynamic>.from(data)));
    final custom = await nativeHandler?.call(method, data);
    if (custom != null) return custom;
    switch (method) {
      case 'target':
        return {
          ...target,
          'sessionId': session,
          'runId': run,
          'revision': revision,
        };
      case 'handoff':
      case 'halt':
        return {'commandId': data['commandId'], 'status': handoffStatus};
      case 'render':
        renders.add(Map<String, dynamic>.from(data));
        return null;
      default:
        return null;
    }
  }

  Future<Object?> settings(String method, Map<String, dynamic> data) async {
    settingsLog.add((method, Map<String, dynamic>.from(data)));
    if (method == 'phoneApprove') return phoneApproveResult;
    return null;
  }

  Map<String, dynamic> scope() => {'sessionId': session, 'runId': run, 'revision': revision};

  BunnySkydiveController controller() =>
      BunnySkydiveController(call: call, native: native, settings: settings);
}

Map<String, dynamic> offer({
  String commandId = 'c1',
  String op = 'phone_flow',
  bool read = false,
  String nextRunId = 'r2',
  String pageId = 'p1',
  String targetId = 't1',
}) => {
  'commandId': commandId,
  'targetId': targetId,
  'op': op,
  'read': read,
  'nextRunId': nextRunId,
  'pageId': pageId,
  'requestId': 'perm_sky-fixture1234',
  'question': 'Phone Use · com.demo · apply',
};

Future<void> pumpMesh() => Future<void>.delayed(Duration.zero);

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('MODEL-01 display name only aliases subscription DeepSeek-Flash; others keep model id', () {
    expect(bunnyModelName({'providerId': 'bunny-subscription', 'modelId': 'DeepSeek-Flash'}),
        'DeepSeek V4.1 Flash 1214');
    expect(bunnyModelName({'providerId': 'custom-fixture', 'modelId': 'DeepSeek-Flash'}),
        'DeepSeek-Flash');
    expect(bunnyModelName({'providerId': 'bunny-subscription', 'modelId': 'MiniMax-M4'}),
        'MiniMax-M4');
  });

  testWidgets('MODEL-02 model sheet shows exact label and sends provider/model/effort=none without opening overlay', (t) async {
    final f = FakeSky();
    Map<String, dynamic>? configured;
    f.handler = (op, body) async {
      if (op == 'configure') {
        configured = Map<String, dynamic>.from(body);
        return {...f.snapshot(), 'selection': body['selection']};
      }
      return null;
    };
    final ctrl = f.controller();
    addTearDown(() async { await ctrl.close(); ctrl.dispose(); });
    await t.pumpWidget(
      MaterialApp(
        home: Builder(
          builder: (context) => Scaffold(
            body: TextButton(
              onPressed: () => showBunnySkydiveModel(context, ctrl),
              child: const Text('choose'),
            ),
          ),
        ),
      ),
    );
    await t.tap(find.text('choose'));
    await t.pumpAndSettle();
    expect(find.text('DeepSeek V4.1 Flash 1214'), findsOneWidget);
    expect(find.text('Custom Fixture / custom-model'), findsOneWidget);
    expect(find.text('Disable thinking'), findsOneWidget);
    await t.tap(find.text('Disable thinking'));
    await t.pumpAndSettle();
    expect(configured, isNotNull);
    expect(configured!['op'], 'configure');
    expect(configured!['binding'], 'b');
    expect(configured!['selection'], {
      'providerId': 'bunny-subscription',
      'modelId': 'DeepSeek-Flash',
      'effort': 'none',
    });
    expect(f.calls.where((c) => c['op'] == 'open'), isEmpty);
    expect(f.nativeLog.where((entry) => entry.$1 == 'open'), isEmpty);
    expect(f.settingsLog, isEmpty);
  });

  test('STATE-01 out-of-order snapshots and event field mismatches are rejected without rendering', () async {
    final f = FakeSky();
    final ctrl = f.controller();
    addTearDown(() async { await ctrl.close(); ctrl.dispose(); });
    await ctrl.open();
    expect(f.renders.length, 1);
    expect(f.renders.single['seq'], 5);
    final bads = [
      {...f.view(seqOverride: 99), 'sessionId': 'other'},
      {...f.view(seqOverride: 4)},
      {...f.view(seqOverride: 99), 'revision': 1},
      {...f.view(seqOverride: 99), 'runId': 'rX'},
    ];
    int next = 0;
    f.handler = (op, body) async => op == 'select' ? bads[next++] : null;
    for (int i = 0; i < bads.length; i++) {
      final ok = await ctrl.event({
        ...f.scope(),
        'type': 'select',
        'selection': {'providerId': 'custom-fixture', 'modelId': 'custom-model'},
      });
      expect(ok, true, reason: 'event handler applies but ignores invalid snapshot $i');
      expect(f.renders.length, 1, reason: 'snapshot $i must not render');
      expect(f.renders.single['seq'], 5);
      expect(f.renders.single['revision'], 2);
      expect(f.renders.single['runId'], 'r1');
    }
    // Valid seq/rev snapshot is applied.
    f.handler = (op, body) async => op == 'select'
        ? {...f.view(seqOverride: 6), 'revision': 3}
        : null;
    await ctrl.event({
      ...f.scope(),
      'type': 'select',
      'selection': {'providerId': 'custom-fixture', 'modelId': 'custom-model'},
    });
    expect(f.renders.length, 2);
    expect(f.renders.last['seq'], 6);
    expect(f.renders.last['revision'], 3);
    // Same revision with a different run is rejected.
    f.handler = (op, body) async => op == 'select'
        ? {...f.view(seqOverride: 7), 'revision': 3, 'runId': 'r2'}
        : null;
    await ctrl.event({
      'sessionId': 's1',
      'runId': 'r1',
      'revision': 3,
      'type': 'select',
      'selection': {'providerId': 'custom-fixture', 'modelId': 'custom-model'},
    });
    expect(f.renders.length, 2);
    // Higher revision with new run is accepted after takeover.
    f.handler = (op, body) async => op == 'select'
        ? {...f.view(seqOverride: 8), 'revision': 4, 'runId': 'r2'}
        : null;
    await ctrl.event({
      'sessionId': 's1',
      'runId': 'r1',
      'revision': 3,
      'type': 'select',
      'selection': {'providerId': 'custom-fixture', 'modelId': 'custom-model'},
    });
    expect(f.renders.length, 3);
    expect(f.renders.last['revision'], 4);
    expect(f.renders.last['runId'], 'r2');
    // Wrong session/run/revision on an event are rejected before any RPC.
    final before = f.calls.length;
    expect(await ctrl.event({'sessionId': 'other', 'runId': 'r2', 'revision': 4,
      'type': 'submit', 'text': 'x', 'commandId': 'sub1'}), false);
    expect(await ctrl.event({'sessionId': 's1', 'runId': 'r1', 'revision': 4,
      'type': 'submit', 'text': 'x', 'commandId': 'sub2'}), false);
    expect(await ctrl.event({'sessionId': 's1', 'runId': 'r2', 'revision': 3,
      'type': 'submit', 'text': 'x', 'commandId': 'sub3'}), false);
    expect(f.calls.length, before);
    expect(f.nativeLog.where((e) => e.$1 == 'target'), isEmpty);
  });

  test('STATE-02 pending watch ignores out-of-order snapshots then applies the newest valid one', () async {
    final f = FakeSky();
    final ctrl = f.controller();
    addTearDown(() async { await ctrl.close(); ctrl.dispose(); });
    await ctrl.open();
    int watches = 0;
    f.handler = (op, body) async {
      if (op == 'input') {
        f.pending = true;
        f.phase = 'running';
        return {...f.view(seqOverride: 6), 'pending': true, 'phase': 'running'};
      }
      if (op == 'watch') {
        watches++;
        if (watches == 1) {
          return {...f.view(seqOverride: 7), 'sessionId': 'other'};
        }
        return {...f.view(seqOverride: 7), 'pending': false, 'phase': 'completed'};
      }
      return null;
    };
    final ok = await ctrl.event({
      ...f.scope(),
      'type': 'submit',
      'text': 'queued transcript',
      'commandId': 'sub1',
    });
    expect(ok, true);
    final started = DateTime.now();
    while ((watches < 2 || f.renders.last['phase'] != 'completed') &&
        DateTime.now().difference(started).inMilliseconds < 500) {
      await pumpMesh();
      await Future<void>.delayed(const Duration(milliseconds: 5));
    }
    expect(watches, 2);
    expect(f.renders.last['phase'], 'completed');
    expect(f.renders.last['seq'], 7);
    expect(f.nativeLog.where((e) => e.$1 == 'close'), isEmpty);
  });

  test('APPROVAL-01 duplicate approve executes once; old callbacks rejected after new run', () async {
    final f = FakeSky();
    f.approval = offer();
    final ctrl = f.controller();
    addTearDown(() async { await ctrl.close(); ctrl.dispose(); });
    await ctrl.open();
    Map<String, dynamic>? commitBody;
    f.handler = (op, body) async {
      if (op == 'check') {
        return {...f.view(seqOverride: f.seq), 'admitted': true, 'commandId': body['commandId']};
      }
      if (op == 'commit') {
        commitBody = Map<String, dynamic>.from(body);
        f.run = 'r2';
        f.revision = 3;
        f.approval = null;
        f.phase = 'running';
        f.pending = false;
        return f.snapshot();
      }
      return null;
    };
    final responses = await Future.wait([
      ctrl.event({...f.scope(), 'type': 'approve', 'commandId': 'c1'}),
      ctrl.event({...f.scope(), 'type': 'approve', 'commandId': 'c1'}),
    ]);
    expect(responses.where((x) => x == true).length, greaterThanOrEqualTo(1));
    expect(f.nativeLog.where((e) => e.$1 == 'handoff').length, 1);
    expect(f.settingsLog.where((e) => e.$1 == 'phoneApprove').length, 1);
    // A running commit consumes the one-use grant; only non-running results revoke it.
    expect(f.settingsLog.where((e) => e.$1 == 'phoneRevoke'), isEmpty);
    expect(f.calls.where((c) => c['op'] == 'commit').length, 1);
    expect(commitBody, isNotNull);
    expect(commitBody!['status'], 'stopped');
    expect(commitBody!['commandId'], 'c1');
    expect(commitBody!['pageId'], 'p1');
    expect(commitBody!['targetId'], 't1');
    final grant = f.settingsLog.firstWhere((e) => e.$1 == 'phoneApprove').$2;
    expect(grant['overlaySession'], 's1');
    expect(grant['commandId'], 'c1');
    expect(grant['runId'], 'r1');
    expect(grant['revision'], 2);
    expect(grant['id'], 'perm_sky-fixture1234');
    expect(grant['question'], 'Phone Use · com.demo · apply');
    expect(grant['app'], 'com.demo');
    expect(grant['targetId'], 't1');
    expect(grant['pageId'], 'p1');
    expect(f.renders.last['runId'], 'r2');
    expect(f.renders.last['revision'], 3);
    expect(f.renders.last['approval'], null);
    // Late event from the old run/revision cannot trigger any commit or transcript.
    final callsBefore = f.calls.length;
    expect(await ctrl.event({...f.scope()..['runId'] = 'r1'..['revision'] = 2,
      'type': 'approve', 'commandId': 'c1'}), false);
    expect(await ctrl.event({'sessionId': 's1', 'runId': 'r1', 'revision': 2,
      'type': 'transcript', 'pressId': 'p-old', 'text': 'late'}), false);
    expect(f.calls.length, callsBefore);
  });

  test('APPROVAL-02 read approval skips handoff; unknown handoff skips native grant but commits unknown', () async {
    {
      final f = FakeSky();
      f.approval = offer(read: true, nextRunId: 'r1');
      final ctrl = f.controller();
      addTearDown(() async { await ctrl.close(); ctrl.dispose(); });
      await ctrl.open();
      Map<String, dynamic>? commitBody;
      f.handler = (op, body) async {
        if (op == 'check') {
          return {...f.view(seqOverride: f.seq), 'admitted': true, 'commandId': body['commandId']};
        }
        if (op == 'commit') {
          commitBody = Map<String, dynamic>.from(body);
          f.approval = null;
          f.revision = 3;
          f.phase = 'completed';
          return f.snapshot();
        }
        return null;
      };
      expect(await ctrl.event({...f.scope(), 'type': 'approve', 'commandId': 'c1'}), true);
      expect(f.nativeLog.where((e) => e.$1 == 'handoff').length, 0);
      expect(f.settingsLog.where((e) => e.$1 == 'phoneApprove').length, 1);
      expect(commitBody?['status'], 'stopped');
      expect(f.renders.last['revision'], 3);
    }
    {
      final f = FakeSky();
      f.handoffStatus = 'unknown';
      f.approval = offer();
      final ctrl = f.controller();
      addTearDown(() async { await ctrl.close(); ctrl.dispose(); });
      await ctrl.open();
      Map<String, dynamic>? commitBody;
      f.handler = (op, body) async {
        if (op == 'check') {
          return {...f.view(seqOverride: f.seq), 'admitted': true, 'commandId': body['commandId']};
        }
        if (op == 'commit') {
          commitBody = Map<String, dynamic>.from(body);
          f.approval = null;
          f.revision = 3;
          f.phase = 'takeover';
          return f.snapshot();
        }
        return null;
      };
      expect(await ctrl.event({...f.scope(), 'type': 'approve', 'commandId': 'c1'}), true);
      expect(f.settingsLog.where((e) => e.$1 == 'phoneApprove').length, 0);
      expect(f.settingsLog.where((e) => e.$1 == 'phoneRevoke').length, 0);
      expect(commitBody?['status'], 'unknown');
      expect(f.renders.last['phase'], 'takeover');
      expect(f.nativeLog.where((e) => e.$1 == 'close'), isEmpty);
    }
    {
      final f = FakeSky();
      f.approval = offer();
      final ctrl = f.controller();
      addTearDown(() async { await ctrl.close(); ctrl.dispose(); });
      await ctrl.open();
      f.handler = (op, body) async {
        if (op == 'check') {
          return {...f.view(seqOverride: f.seq), 'admitted': true, 'commandId': body['commandId']};
        }
        if (op == 'commit') {
          f.approval = null;
          f.revision = 3;
          f.phase = 'paused';
          return f.snapshot();
        }
        return null;
      };
      expect(await ctrl.event({...f.scope(), 'type': 'approve', 'commandId': 'c1'}), true);
      expect(f.settingsLog.where((e) => e.$1 == 'phoneApprove').length, 1);
      final revoke = f.settingsLog.where((e) => e.$1 == 'phoneRevoke').toList();
      expect(revoke.length, 1);
      expect(revoke.single.$2['commandId'], 'c1');
      expect(revoke.single.$2['id'], 'perm_sky-fixture1234');
      expect(f.renders.last['phase'], 'paused');
    }
  });

  test('APPROVAL-03 target/page/command mismatch fails closed or reobserves; failed grant reopens cleanly', () async {
    // TargetId changed after offer -> close, no handoff/commit.
    {
      final f = FakeSky();
      f.approval = offer();
      f.nativeHandler = (method, data) async => method == 'target'
          ? {...f.target, 'sessionId': 's1', 'runId': 'r1', 'revision': 2, 'targetId': 'other'}
          : null;
      final ctrl = f.controller();
      addTearDown(() async { await ctrl.close(); ctrl.dispose(); });
      await ctrl.open();
      expect(await ctrl.event({...f.scope(), 'type': 'approve', 'commandId': 'c1'}), false);
      expect(f.nativeLog.where((e) => e.$1 == 'handoff'), isEmpty);
      expect(f.settingsLog.where((e) => e.$1 == 'phoneApprove'), isEmpty);
      expect(f.calls.where((c) => c['op'] == 'commit'), isEmpty);
      expect(f.nativeLog.where((e) => e.$1 == 'close').length, 1);
      expect(f.calls.where((c) => c['op'] == 'close').length, 1);
    }
    // Target scope mismatch (session/run/revision) fails closed.
    for (final patch in [
      {'sessionId': 'other'},
      {'runId': 'other'},
      {'revision': 9},
      {'ready': false},
      {'pageId': 7},
    ]) {
      final f = FakeSky();
      f.approval = offer();
      f.nativeHandler = (method, data) async => method == 'target'
          ? {...f.target, 'sessionId': 's1', 'runId': 'r1', 'revision': 2, ...patch}
          : null;
      final ctrl = f.controller();
      addTearDown(() async { await ctrl.close(); ctrl.dispose(); });
      await ctrl.open();
      expect(await ctrl.event({...f.scope(), 'type': 'approve', 'commandId': 'c1'}), false,
          reason: patch.toString());
      expect(f.nativeLog.where((e) => e.$1 == 'handoff'), isEmpty, reason: patch.toString());
      expect(f.settingsLog.where((e) => e.$1 == 'phoneApprove'), isEmpty, reason: patch.toString());
      expect(f.calls.where((c) => c['op'] == 'commit'), isEmpty, reason: patch.toString());
      expect(f.calls.where((c) => c['op'] == 'close').length, 1, reason: patch.toString());
    }
    // Page changed -> reobserve without execution or grant.
    {
      final f = FakeSky();
      f.approval = offer();
      Map<String, dynamic>? reobserve;
      f.nativeHandler = (method, data) async => method == 'target'
          ? {...f.target, 'sessionId': 's1', 'runId': 'r1', 'revision': 2, 'pageId': 'p2'}
          : null;
      f.handler = (op, body) async {
        if (op == 'reobserve') {
          reobserve = Map<String, dynamic>.from(body);
          f.approval = offer(commandId: 'c2', read: true, pageId: 'p2', nextRunId: 'r1');
          return f.snapshot();
        }
        return null;
      };
      final ctrl = f.controller();
      addTearDown(() async { await ctrl.close(); ctrl.dispose(); });
      await ctrl.open();
      expect(await ctrl.event({...f.scope(), 'type': 'approve', 'commandId': 'c1'}), true);
      expect(reobserve, isNotNull);
      expect(reobserve!['commandId'], 'c1');
      expect(reobserve!['targetId'], 't1');
      expect(reobserve!['pageId'], 'p2');
      expect(f.nativeLog.where((e) => e.$1 == 'handoff'), isEmpty);
      expect(f.settingsLog.where((e) => e.$1 == 'phoneApprove'), isEmpty);
      expect(f.calls.where((c) => c['op'] == 'commit'), isEmpty);
      expect(f.renders.last['approval']['commandId'], 'c2');
    }
    // Wrong command deny/approve ignored; matching deny clears without native calls.
    {
      final f = FakeSky();
      f.approval = offer();
      final ctrl = f.controller();
      addTearDown(() async { await ctrl.close(); ctrl.dispose(); });
      await ctrl.open();
      expect(await ctrl.event({...f.scope(), 'type': 'approve', 'commandId': 'other'}), false);
      expect(await ctrl.event({...f.scope(), 'type': 'deny', 'commandId': 'other'}), false);
      expect(f.nativeLog.where((e) => e.$1 == 'handoff'), isEmpty);
      expect(f.calls.where((c) => c['op'] == 'deny'), isEmpty);
      expect(await ctrl.event({...f.scope(), 'type': 'deny', 'commandId': 'c1'}), true);
      expect(f.calls.where((c) => c['op'] == 'deny').length, 1);
      expect(f.nativeLog.where((e) => e.$1 == 'handoff'), isEmpty);
      expect(f.settingsLog, isEmpty);
      expect(f.renders.last['approval'], null);
    }
    // phoneApprove=false closes and can reopen without deadlock.
    {
      final f = FakeSky();
      f.approval = offer();
      f.phoneApproveResult = false;
      final ctrl = f.controller();
      addTearDown(() async { await ctrl.close(); ctrl.dispose(); });
      await ctrl.open();
      expect(await ctrl.event({...f.scope(), 'type': 'approve', 'commandId': 'c1'}), false);
      expect(f.calls.where((c) => c['op'] == 'commit'), isEmpty);
      expect(f.settingsLog.where((e) => e.$1 == 'phoneRevoke'), isEmpty);
      expect(f.nativeLog.where((e) => e.$1 == 'close').length, 1);
      f.session = 's2';
      f.run = '';
      f.revision = 1;
      f.phase = 'ready';
      f.approval = null;
      f.pending = false;
      await ctrl.open();
      expect(f.opens, 2);
      expect(f.renders.last['sessionId'], 's2');
    }
  });

  test('VOICE-01 recording/ASR during old action keeps old run; cancel and new run invalidate old callbacks', () async {
    final f = FakeSky();
    final ctrl = f.controller();
    addTearDown(() async { await ctrl.close(); ctrl.dispose(); });
    await ctrl.open();
    f.handler = (op, body) async {
      if (op == 'input') {
        // Old action continues: same run/revision, phase remains running.
        f.phase = 'running';
        f.pending = false;
        return f.snapshot();
      }
      return null;
    };
    Future<bool> voice(String type, {String press = 'p1', String text = ''}) => ctrl.event({
      ...f.scope(),
      'type': type,
      'pressId': press,
      'targetId': 't1',
      'text': text,
    });
    expect(await voice('pressStarted'), true);
    expect(await voice('recordingStarted'), true);
    expect(await voice('pressReleased'), true);
    expect(await voice('recognizing'), true);
    expect(await voice('transcript', text: 'synthetic transcript one'), true);
    final inputs = f.calls.where((c) => c['op'] == 'input').toList();
    expect(inputs.length, 1);
    expect(inputs.single['text'], 'synthetic transcript one');
    expect(inputs.single['runId'], 'r1');
    expect(inputs.single['revision'], 2);
    expect(inputs.single['order'], 1);
    expect(inputs.single['app'], 'com.demo');
    expect(inputs.single['targetId'], 't1');
    expect(inputs.single['pageId'], 'p1');
    expect(f.nativeLog.where((e) => e.$1 == 'target').length, 1);
    // No pause/cancel/handoff was triggered by normal interruption.
    expect(f.nativeLog.where((e) => e.$1 == 'handoff' || e.$1 == 'halt'), isEmpty);
    expect(f.calls.where((c) => c['op'] == 'pause' || c['op'] == 'cancel'), isEmpty);
    expect(f.renders.last['phase'], 'running');
    // Explicit cancel while recording clears local press; late transcript is rejected; new press works.
    expect(await voice('pressStarted', press: 'p2'), true);
    expect(await voice('recordingStarted', press: 'p2'), true);
    expect(await voice('voiceCancelled', press: 'p2'), true);
    expect(await voice('transcript', press: 'p2', text: 'late' ), false);
    expect(f.calls.where((c) => c['op'] == 'input').length, 1);
    expect(await voice('pressStarted', press: 'p3'), true);
    expect(await voice('recordingStarted', press: 'p3'), true);
    expect(await voice('pressReleased', press: 'p3'), true);
    expect(await voice('transcript', press: 'p3', text: 'second transcript'), true);
    expect(f.calls.where((c) => c['op'] == 'input').length, 2);
    // New run takeover clears old presses and rejects late old-run voice callbacks.
    expect(await voice('pressStarted', press: 'p4'), true);
    expect(await voice('recordingStarted', press: 'p4'), true);
    expect(await voice('pressReleased', press: 'p4'), true);
    f.handler = (op, body) async {
      if (op == 'select') {
        f.run = 'r2';
        f.revision = 3;
        f.phase = 'running';
        f.pending = false;
        return f.snapshot();
      }
      if (op == 'input') {
        f.phase = 'running';
        f.pending = false;
        return f.snapshot();
      }
      return null;
    };
    await ctrl.event({
      ...f.scope(),
      'type': 'select',
      'selection': {'providerId': 'custom-fixture', 'modelId': 'custom-model'},
    });
    const oldScope = {'sessionId': 's1', 'runId': 'r1', 'revision': 2};
    expect(await ctrl.event({...oldScope, 'type': 'transcript', 'pressId': 'p4', 'text': 'stale'}), false);
    expect(f.calls.where((c) => c['op'] == 'input').length, 2);
    expect(await ctrl.event({
      'sessionId': 's1', 'runId': 'r2', 'revision': 3,
      'type': 'pressStarted', 'pressId': 'p5', 'targetId': 't1',
    }), true);
    expect(await ctrl.event({
      'sessionId': 's1', 'runId': 'r2', 'revision': 3,
      'type': 'recordingStarted', 'pressId': 'p5', 'targetId': 't1',
    }), true);
    expect(await ctrl.event({
      'sessionId': 's1', 'runId': 'r2', 'revision': 3,
      'type': 'pressReleased', 'pressId': 'p5', 'targetId': 't1',
    }), true);
    expect(await ctrl.event({
      'sessionId': 's1', 'runId': 'r2', 'revision': 3,
      'type': 'transcript', 'pressId': 'p5', 'text': 'new run transcript',
    }), true);
    final updatedInputs = f.calls.where((c) => c['op'] == 'input').toList();
    expect(updatedInputs.length, 3);
    expect(updatedInputs.last['runId'], 'r2');
    expect(updatedInputs.last['revision'], 3);
    expect(updatedInputs.last['text'], 'new run transcript');
    // Emergency cancel (new server snapshot ends run) clears presses and allows a fresh press.
    f.handler = (op, body) async {
      if (op == 'cancel') {
        f.run = '';
        f.revision = 4;
        f.phase = 'ended';
        f.approval = null;
        f.pending = false;
        return f.snapshot();
      }
      if (op == 'input') {
        f.phase = 'ended';
        return f.snapshot();
      }
      return null;
    };
    await ctrl.event({
      'sessionId': 's1', 'runId': 'r2', 'revision': 3,
      'type': 'pressStarted', 'pressId': 'p6', 'targetId': 't1',
    });
    await ctrl.event({
      'sessionId': 's1', 'runId': 'r2', 'revision': 3,
      'type': 'recordingStarted', 'pressId': 'p6', 'targetId': 't1',
    });
    expect(await ctrl.event({
      'sessionId': 's1', 'runId': 'r2', 'revision': 3,
      'type': 'cancel', 'status': 'stopped',
    }), true);
    expect(f.calls.last['op'], 'cancel');
    expect(f.calls.last['status'], 'stopped');
    expect(f.renders.last['phase'], 'ended');
    expect(await ctrl.event({
      'sessionId': 's1', 'runId': 'r2', 'revision': 3,
      'type': 'transcript', 'pressId': 'p6', 'text': 'after cancel',
    }), false);
    expect(await ctrl.event({
      'sessionId': 's1', 'runId': '', 'revision': 4,
      'type': 'pressStarted', 'pressId': 'p7', 'targetId': 't1',
    }), true);
    expect(await ctrl.event({
      'sessionId': 's1', 'runId': '', 'revision': 4,
      'type': 'recordingStarted', 'pressId': 'p7', 'targetId': 't1',
    }), true);
    expect(await ctrl.event({
      'sessionId': 's1', 'runId': '', 'revision': 4,
      'type': 'pressReleased', 'pressId': 'p7', 'targetId': 't1',
    }), true);
    expect(await ctrl.event({
      'sessionId': 's1', 'runId': '', 'revision': 4,
      'type': 'transcript', 'pressId': 'p7', 'text': 'after cancel fresh',
    }), true);
    expect(f.calls.where((c) => c['op'] == 'input').last['text'], 'after cancel fresh');
  });
}

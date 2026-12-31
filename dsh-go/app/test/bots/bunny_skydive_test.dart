// SPDX-License-Identifier: AGPL-3.0-only

import 'package:dsh_app/bunny/bunny_skydive.dart';
import 'package:dsh_app/bunny/bunny_skydive_model.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

class Harness {
  int opens = 0, seq = 0;
  String session = '';
  final calls = <SkyData>[], renders = <SkyData>[], nativeCalls = <String>[];
  String status = 'stopped';
  bool ready = true;
  SkyData? approval;
  SkyData get scope => {'sessionId': session, 'revision': 1, 'runId': 'running'};
  SkyData get config => {
    'binding': 'scope',
    'models': [
      {
        'providerId': 'p',
        'modelId': 'm',
        'label': 'Fixture',
        'efforts': ['none', 'high'],
      },
    ],
    'selection': {'providerId': 'p', 'modelId': 'm'},
  };
  Future<SkyData> call(String method, [SkyData? body]) async {
    expect(method, 'skydive');
    calls.add(body!);
    if (body['op'] == 'open') session = 'window-${++opens}';
    if (body['op'] == 'check') return {'admitted': true, 'commandId': body['commandId']};
    if (body['op'] == 'close') return {'closed': true};
    return {
      ...scope,
      ...config,
      'seq': ++seq,
      'phase': 'running',
      'approval': approval,
      'caption': {'replyId': 'a', 'seq': seq, 'text': 'answer', 'final': true, 'waitingForUser': false},
    };
  }

  Future<Object?> native(String method, SkyData data) async {
    nativeCalls.add(method);
    if (method == 'render') renders.add(data);
    if (method == 'target') {
      return {...scope, 'app': 'test.fixture', 'targetId': 'chosen', 'pageId': 'page', 'ready': ready};
    }
    if (method == 'phoneApprove' || method == 'handoff') {
      expect(data['targetId'], 'chosen');
      expect(data['pageId'], 'page');
    }
    if (method == 'handoff') return {'commandId': data['commandId'], 'status': status};
    if (method == 'phoneApprove') {
      expect(data['overlaySession'], session);
      expect(data['runId'], scope['runId']);
      expect(data['revision'], scope['revision']);
      expect(data['commandId'], 'grant');
      return true;
    }
    return null;
  }

  late final controller = BunnySkydiveController(call: call, native: native, settings: native);
  Future<bool> send(String type, [String press = '1', String text = 'fixture']) => controller.event({
    ...scope,
    'type': type,
    'pressId': press,
    'text': text,
    'targetId': 'chosen',
    'commandId': press,
  });
  List<SkyData> get inputs => calls.where((c) => c['op'] == 'input').toList();
}

void main() {
  testWidgets('simulated 15 seconds and silence gap: no input before release, one terminal dispatch, no edit', (
    t,
  ) async {
    final h = Harness();
    await h.controller.open();
    await h.send('pressStarted');
    await h.send('recordingStarted');
    await t.pump(const Duration(seconds: 15));
    expect(await h.send('transcript'), false);
    expect(h.inputs, isEmpty);
    await h.send('pressReleased');
    await h.send('recognizing');
    expect(h.inputs, isEmpty);
    await h.send('transcript');
    await h.send('transcript');
    expect(h.inputs.length, 1);
    expect(h.renders.last['draft'], null);
    expect(h.renders.last['caption']['text'], 'answer');
    expect(h.nativeCalls, isNot(contains('handoff')));
    expect(h.calls.any((x) => x['op'] == 'pause'), false);
    h.controller.dispose();
  });
  test('cancel, empty, error, reverse callbacks, owner rotation and one hundred openings', () async {
    final h = Harness();
    for (int i = 0; i < 100; i++) {
      await h.controller.open();
      await h.controller.open();
      final old = h.scope;
      await h.send('pressStarted');
      await h.send('voiceCancelled');
      await h.send('transcript');
      await h.send('pressStarted', 'b');
      await h.send('recordingStarted', 'b');
      await h.send('pressReleased', 'b');
      await h.send('voiceError', 'b');
      await h.send('pressStarted', 'c');
      await h.send('recordingStarted', 'c');
      await h.send('pressReleased', 'c');
      await h.send('transcript', 'c', ' ');
      await h.send('locked');
      expect(await h.controller.event({...old, 'type': 'transcript', 'text': 'late', 'pressId': '1'}), false);
    }
    expect(h.opens, 100);
    expect(h.inputs, isEmpty);
    await h.controller.open();
    for (final id in ['1', '2']) {
      await h.send('pressStarted', id);
      await h.send('recordingStarted', id);
      await h.send('pressReleased', id);
    }
    await h.send('transcript', '2', 'second');
    expect(h.inputs, isEmpty);
    await h.send('transcript', '1', 'first');
    expect(h.inputs.map((x) => x['text']), ['first', 'second']);
    await h.send('submit', 'cmd');
    await h.send('submit', 'cmd');
    expect(h.inputs.length, 3);
    h.controller.dispose();
  });
  test('release before recordingStarted discards all delayed voice events', () async {
    final h = Harness();
    await h.controller.open();
    await h.send('pressStarted');
    await h.send('pressReleased');
    expect(await h.send('recordingStarted'), false);
    expect(await h.send('transcript'), false);
    expect(h.inputs, isEmpty);
    h.controller.dispose();
  });
  for (final status in ['unknown', 'stale', 'stopped']) {
    test('one validated handoff $status gates native grant', () async {
      final h = Harness()..status = status;
      await h.controller.open();
      h.approval = {
        'commandId': 'grant',
        'targetId': 'chosen',
        'op': 'phone_flow',
        'read': false,
        'nextRunId': 'n',
        'pageId': 'page',
        'requestId': 'perm_fixture1',
        'question': 'fixture',
      };
      await h.send('submit', 'edit');
      await Future.wait([h.send('approve', 'grant'), h.send('approve', 'grant')]);
      expect(h.nativeCalls.where((x) => x == 'handoff').length, 1);
      expect(h.nativeCalls.where((x) => x == 'phoneApprove').length, status == 'stopped' ? 1 : 0);
      expect(h.calls.where((x) => x['op'] == 'commit').single['status'], status);
      h.controller.dispose();
    });
  }
  test('unconfirmed foreground and revoked session cannot submit', () async {
    final h = Harness()..ready = false;
    await h.controller.open();
    await h.send('submit');
    expect(h.inputs, isEmpty);
    await h.controller.open();
    await h.send('revoked');
    await h.send('submit');
    expect(h.inputs, isEmpty);
    h.controller.dispose();
  });
  testWidgets('settings choose disabled effort without opening overlay', (t) async {
    final h = Harness();
    await t.pumpWidget(
      MaterialApp(
        home: Builder(
          builder: (context) => Scaffold(
            body: TextButton(
              onPressed: () => showBunnySkydiveModel(context, h.controller),
              child: const Text('choose'),
            ),
          ),
        ),
      ),
    );
    await t.tap(find.text('choose'));
    await t.pumpAndSettle();
    await t.tap(find.text('Disable thinking'));
    await t.pumpAndSettle();
    expect(h.calls.last['selection']['effort'], 'none');
    expect(h.opens, 0);
    h.controller.dispose();
  });
}

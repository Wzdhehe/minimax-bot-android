// SPDX-License-Identifier: AGPL-3.0-only
// Independent V20.1 Flutter controller checks using the real product
// controller (bunny_skydive.dart) and synthetic protocol-2 native/Node ports.
import 'package:dsh_app/bunny/bunny_skydive.dart';
import 'package:flutter_test/flutter_test.dart';
import 'v201_fixture.dart';

BunnySkydiveController build(FakeNodeV201 node, FakeNativeV201 native) =>
    BunnySkydiveController(
      call: node.call,
      native: native.call,
      settings: native.call,
      navigation: native.navigation,
    );

void main() {
  test('V20.1 D2: app switch while editing sends foreground(beforeInput) then input and keeps draft/session', () async {
    final native = FakeNativeV201();
    final node = FakeNodeV201();
    final c = build(node, native);
    await c.open();
    expect(native.renders, isNotEmpty);

    // Editing suppresses native target proof: foregroundChanged can only invalidate.
    native.ready = false;
    final switched = await c.event({
      ...node.scope(),
      'type': 'foregroundChanged',
      'ready': true,
      'targetId': 'qa:2',
    });
    expect(switched, isFalse);
    final invalidation = node.calls.lastWhere((b) => b['op'] == 'foreground');
    expect(invalidation['protocol'], 2);
    expect(invalidation['invalidateOnly'], isTrue);
    expect(node.closed, isFalse);
    expect(native.closes, 0);

    // The editor closes, proof reports app B, and Send must settle target B first.
    native.ready = true;
    native.app = kAppB;
    native.targetId = 'qa:2';
    native.pageId = 'page-2';
    final sent = await c.nativeEvent({
      ...node.scope(),
      'type': 'submit',
      'text': 'synthetic draft held across app switch',
      'targetId': 'qa:2',
      'commandId': 'cmd-input-switch',
    });
    expect(sent, {'commandId': 'cmd-input-switch', 'accepted': true});
    final scopeOps = node.calls.where((b) => b.containsKey('protocol')).toList();
    expect(scopeOps.every((b) => b['protocol'] == 2), isTrue);
    final beforeInput = node.calls.lastIndexWhere(
      (b) => b['op'] == 'foreground' && b['beforeInput'] == true,
    );
    final input = node.calls.lastIndexWhere((b) => b['op'] == 'input');
    expect(beforeInput, greaterThanOrEqualTo(0));
    expect(input, greaterThan(beforeInput));
    expect(node.calls[input]['targetId'], 'qa:2');
    expect(node.calls[input]['app'], kAppB);
    expect(node.calls[input]['commandId'], 'cmd-input-switch');
    expect(native.closes, 0);
    expect(node.closed, isFalse);
    final last = native.renders.last;
    expect(last['draft'], isNull, reason: 'native owns and keeps the draft until ack');
    expect((last['models'] as List).length, 2);
    expect(last['approval'], isNull);

    // Duplicate command id is ignored and must not submit twice.
    final duplicate = await c.nativeEvent({
      ...node.scope(),
      'type': 'submit',
      'text': 'duplicate',
      'targetId': 'qa:2',
      'commandId': 'cmd-input-switch',
    });
    expect(duplicate, {'commandId': 'cmd-input-switch', 'accepted': false});
    expect(node.ops.where((o) => o == 'input').length, 1);

    // Missing targetId is refused before calling Node.
    final missing = await c.nativeEvent({
      ...node.scope(),
      'type': 'submit',
      'text': 'no target',
      'commandId': 'cmd-no-target',
    });
    expect(missing, {'commandId': 'cmd-no-target', 'accepted': false});
    expect(node.ops.where((o) => o == 'input').length, 1);
  });

  test('V20.1 D3: pause in-flight uncertain then rejected resume keeps session, models and issue', () async {
    final native = FakeNativeV201();
    final node = FakeNodeV201();
    final c = build(node, native);
    await c.open();
    expect((native.renders.last['models'] as List).length, 2);

    node.pauseSetsUncertain = true;
    final paused = await c.event({
      ...node.scope(),
      'type': 'pause',
      'status': 'stopped',
    });
    expect(paused, isTrue);
    expect(native.renders.last['taskState'], 'unknown');
    expect(native.renders.last['issue'], 'phone_outcome_unknown');
    expect(native.renders.last['unknown'], 1);

    // Node rejects resume with in-band phone_outcome_unknown (protocol 2).
    node.rejectResume = true;
    final resumed = await c.nativeEvent({
      ...node.scope(),
      'type': 'resume',
    });
    expect(resumed, isFalse);
    expect(native.closes, 0, reason: 'rejected resume must not close the overlay');
    expect(node.closed, isFalse);
    final afterResume = native.renders.last;
    expect(afterResume['issue'], 'phone_outcome_unknown');
    expect(afterResume['taskState'], 'unknown');
    expect((afterResume['models'] as List).length, 2);
    expect((afterResume['selection'] as Map)['modelId'], 'qa-model');

    // Model list and session remain usable after the rejected resume.
    await c.event({
      ...node.scope(),
      'type': 'select',
      'selection': {'providerId': 'qa-synthetic', 'modelId': 'qa-model-2'},
    });
    final afterSelect = native.renders.last;
    expect((afterSelect['models'] as List).length, 2);
    expect((afterSelect['selection'] as Map)['modelId'], 'qa-model-2');
    expect(afterSelect['issue'], isNull);
    expect(native.closes, 0);
  });

  test('V20.1 protocol2: target mismatch stays in-band, keeps session and renders issue', () async {
    final native = FakeNativeV201();
    final node = FakeNodeV201();
    final c = build(node, native);
    await c.open();

    node.rejectNextInput = 'target_required';
    final result = await c.nativeEvent({
      ...node.scope(),
      'type': 'submit',
      'text': 'mismatch',
      'targetId': 'qa:1',
      'commandId': 'cmd-mismatch',
    });
    expect(result, {'commandId': 'cmd-mismatch', 'accepted': false});
    expect(node.closed, isFalse, reason: 'protocol 2 must not close on target mismatch');
    expect(native.closes, 0);
    expect(native.renders.last['issue'], 'target_required');

    // Session survived; another command still works.
    await c.event({
      ...node.scope(),
      'type': 'select',
      'selection': {'providerId': 'qa-synthetic', 'modelId': 'qa-model-2'},
    });
    expect((native.renders.last['selection'] as Map)['modelId'], 'qa-model-2');
    expect(native.closes, 0);
  });

  test('V20.1 D1: completed idle task does not revive on allowed app switch or resume', () async {
    final native = FakeNativeV201();
    final node = FakeNodeV201()..completed = 1;
    final c = build(node, native);
    await c.open();

    native.app = kAppB;
    native.targetId = 'qa:2';
    native.pageId = 'page-2';
    final handled = await c.event({
      ...node.scope(),
      'type': 'foregroundChanged',
      'ready': true,
      'targetId': 'qa:2',
    });
    expect(handled, isTrue);
    expect(node.app, kAppB);
    expect(node.ops.where((o) => o == 'input').isEmpty, isTrue);
    expect(native.renders.last['approval'], isNull);

    await c.event({
      ...node.scope(),
      'type': 'pause',
      'status': 'stopped',
    });
    final resumed = await c.nativeEvent({
      ...node.scope(),
      'type': 'resume',
    });
    expect(resumed, isTrue);
    expect(node.phase, 'ready');
    expect(node.taskState, 'idle');
    expect(node.ops.where((o) => o == 'input').isEmpty, isTrue);
    expect(
      native.renders.every((r) => r['approval'] == null),
      isTrue,
      reason: 'no stale observation approval may be rendered',
    );
    expect(native.closes, 0);
    expect(node.closed, isFalse);
  });

  test('V20.1 receipts: mismatched commandId/order never accepts or replays', () async {
    final native = FakeNativeV201();
    final node = FakeNodeV201();
    final c = build(node, native);
    await c.open();

    node.submitWrongCommand = true;
    final badSubmit = await c.nativeEvent({
      ...node.scope(),
      'type': 'submit',
      'text': 'wrong command receipt',
      'targetId': 'qa:1',
      'commandId': 'cmd-receipt-1',
    });
    expect(badSubmit, {'commandId': 'cmd-receipt-1', 'accepted': false});
    expect(node.ops.where((o) => o == 'input').length, 1);

    // A subsequent fresh command is still accepted once with its own id.
    node.submitWrongCommand = false;
    final good = await c.nativeEvent({
      ...node.scope(),
      'type': 'submit',
      'text': 'accepted after late receipt',
      'targetId': 'qa:1',
      'commandId': 'cmd-receipt-2',
    });
    expect(good, {'commandId': 'cmd-receipt-2', 'accepted': true});
    expect(node.ops.where((o) => o == 'input').length, 2);

    final native2 = FakeNativeV201();
    final node2 = FakeNodeV201()..resumeWrongOrder = true;
    final c2 = build(node2, native2);
    await c2.open();
    await c2.event({
      ...node2.scope(),
      'type': 'pause',
      'status': 'stopped',
    });
    final lateResume = await c2.nativeEvent({
      ...node2.scope(),
      'type': 'resume',
    });
    expect(lateResume, isFalse, reason: 'resume order mismatch must not accept');
    expect(native2.closes, 0);
    expect(node2.closed, isFalse);
  });
}

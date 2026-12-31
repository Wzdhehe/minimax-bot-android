// SPDX-License-Identifier: AGPL-3.0-only
// Control: controller keeps the model list/selection/label across snapshots that
// omit models (pause/foreground/resume), never writes a draft, and picks up a
// model change made while paused/restricted.
import 'package:flutter_test/flutter_test.dart';
import 'package:dsh_app/bunny/bunny_skydive.dart';
import 'v20_fixture.dart';

void main() {
  test('CONTROL: restore keeps models and leaves draft native-owned', () async {
    final native = FakeNative();
    final node = FakeNode();
    final c = BunnySkydiveController(
      call: node.call,
      native: native.call,
      settings: native.call,
      navigation: native.navigation,
    );
    await c.open();
    expect(native.renders, isNotEmpty);
    expect((native.renders.last['models'] as List).length, 1);
    expect(native.renders.last['modelLabel'], 'QA Synthetic Model');
    expect(native.renders.last['draft'], isNull);

    final paused = await c.event({
      ...node.scope(),
      'type': 'pause',
      'status': 'stopped',
    });
    expect(paused, isTrue);
    // Snapshot from pause/foreground/resume has no models/selection fields.
    final resumed = await c.event({
      ...node.scope(),
      'type': 'resume',
    });
    expect(resumed, isTrue);
    final restored = native.renders.last;
    expect((restored['models'] as List).length, 1,
      reason: 'model list must survive snapshots without models');
    expect(restored['selection'], {'providerId': 'qa-synthetic', 'modelId': 'qa-model'});
    expect(restored['modelLabel'], 'QA Synthetic Model');
    expect(restored['draft'], isNull, reason: 'native owns draft; controller must not reset it');
    expect(native.closes, 0);

    // Change selection while paused/restricted: configure returns catalog+snapshot.
    final selected = {'providerId': 'qa-synthetic', 'modelId': 'qa-model', 'effort': 'none'};
    await c.configure(kBinding, selected);
    expect(native.renders.last['selection'], selected);
    // Controller sends the base model label; native SkyWindow.render joins the
    // effort from selection ("modelLabel effort").
    expect(native.renders.last['modelLabel'], 'QA Synthetic Model');
    expect(native.renders.last['draft'], isNull);
  });

  test('CONTROL: unlocked app switch updates Node target through foreground op', () async {
    final native = FakeNative()..ready = true;
    final node = FakeNode()..rejectInputOnTargetMismatch = true;
    final c = BunnySkydiveController(
      call: node.call,
      native: native.call,
      settings: native.call,
      navigation: native.navigation,
    );
    await c.open();
    native.app = kAppB;
    native.targetId = 'qa:2';
    native.pageId = 'page-2';
    final switched = await c.event({
      ...node.scope(),
      'type': 'foregroundChanged',
      'ready': true,
      'targetId': 'qa:2',
    });
    expect(switched, isTrue);
    expect(node.targetId, 'qa:2');
    expect(node.app, kAppB);
    expect(node.pageId, 'page-2');
    final submitted = await c.event({
      ...node.scope(),
      'type': 'submit',
      'text': 'synthetic unlocked draft',
      'targetId': 'qa:2',
      'commandId': 'cmd-control-switch',
    });
    expect(submitted, isTrue);
    expect(node.closed, isFalse);
    expect(native.closes, 0);
  });
}

// SPDX-License-Identifier: AGPL-3.0-only
// RED: Android enables "继续" after a confirmed pause safe point, but Node may
// still reject resume because receipt.attempted is set. Controller catch then
// closes the whole overlay instead of preserving draft/model list with feedback.
import 'package:flutter_test/flutter_test.dart';
import 'package:dsh_app/bunny/bunny_skydive.dart';
import 'v20_fixture.dart';

void main() {
  test('RED: rejected resume closes the overlay and drops draft/model state', () async {
    final native = FakeNative();
    final node = FakeNode()..rejectResume = true;
    final c = BunnySkydiveController(
      call: node.call,
      native: native.call,
      settings: native.call,
      navigation: native.navigation,
    );
    await c.open();
    final paused = await c.event({
      ...node.scope(),
      'type': 'pause',
      'status': 'stopped',
    });
    expect(paused, isTrue);
    expect(node.phase, 'paused');

    // Native owner.resume() emits resume after showing "动作已暂停"/继续.
    final resumed = await c.event({
      ...node.scope(),
      'type': 'resume',
    });
    final facts = {
      'pauseReturn': paused,
      'resumeReturn': resumed,
      'nativeCloseCalls': native.closes,
      'nativeMethods': native.methods,
      'rendersAfterOpen': native.renders.length,
      'nodeClosed': node.closed,
      'nodeCalls': node.calls.map((e) => e['op']).toList(),
    };
    // Desired contract: a rejected resume must keep the session available (and
    // let native show a message) instead of silently closing and losing state.
    expect(
      native.closes == 0 && !node.closed,
      isTrue,
      reason: 'rejected resume closed the session: ' + facts.toString(),
    );
  });
}

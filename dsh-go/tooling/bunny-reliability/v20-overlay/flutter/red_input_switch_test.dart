// SPDX-License-Identifier: AGPL-3.0-only
// RED: switching to another allowed app while the overlay text editor is focused
// leaves Node on the old target; pressing Send then fails and closes the overlay.
import 'package:flutter_test/flutter_test.dart';
import 'package:dsh_app/bunny/bunny_skydive.dart';
import 'v20_fixture.dart';

void main() {
  test('RED: submit after switching app while editing loses the session and draft', () async {
    final native = FakeNative();
    final node = FakeNode()..rejectInputOnTargetMismatch = true;
    final c = BunnySkydiveController(
      call: node.call,
      native: native.call,
      settings: native.call,
      navigation: native.navigation,
    );
    await c.open();
    expect(native.renders, isNotEmpty);
    // Production Node records its target identity from the first input/resume.
    // Establish target A first so the mismatch below reflects an active session.
    final first = await c.event({
      ...node.scope(),
      'type': 'submit',
      'text': 'synthetic first message',
      'targetId': 'qa:1',
      'commandId': 'cmd-first',
    });
    expect(first, isTrue);

    // User taps the draft field: native target proof reports ready=false because
    // SkydiveBridge.Session.proof/ready require !window.editing.
    native.ready = false;

    // Switch to allowed app B while still editing. Android sends foregroundChanged
    // with ready=true (active), targetId=B.
    final switched = await c.event({
      ...node.scope(),
      'type': 'foregroundChanged',
      'ready': true,
      'targetId': 'qa:2',
    });
    final foregroundBeforeSubmit = node.calls
        .where((call) => call['op'] == 'foreground')
        .map((call) => call['targetId'])
        .toList();

    // User returns to overlay and taps Send. Native submit() first calls focus(false),
    // so proof now returns B and emits submit with targetId=B.
    native.ready = true;
    native.app = kAppB;
    native.targetId = 'qa:2';
    native.pageId = 'page-2';
    final sent = await c.event({
      ...node.scope(),
      'type': 'submit',
      'text': 'synthetic draft held across app switch',
      'targetId': 'qa:2',
      'commandId': 'cmd-input-switch',
    });
    final inputTargets = node.calls
        .where((call) => call['op'] == 'input')
        .map((call) => call['targetId'])
        .toList();
    final facts = {
      'foregroundChangedReturn': switched,
      'foregroundOpsBeforeSubmit': foregroundBeforeSubmit,
      'submitReturn': sent,
      'inputTargets': inputTargets,
      'nativeCloseCalls': native.closes,
      'nodeClosed': node.closed,
    };
    // Desired contract: before submitting to a new target, the controller must
    // send foreground (or otherwise keep the session on B) without closing.
    expect(
      foregroundBeforeSubmit.contains('qa:2') && native.closes == 0 && !node.closed,
      isTrue,
      reason: 'session closed instead of foreground+input on B: ' + facts.toString(),
    );
  });
}

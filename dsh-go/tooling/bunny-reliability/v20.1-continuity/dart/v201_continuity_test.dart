// SPDX-License-Identifier: AGPL-3.0-only
// Independent V20.1 Dart controller acceptance: submit acknowledgement,
// foregroundChanged serialization, IME invalidateOnly, and the intended
// non-closing refusal behaviour behind the old 141/209 failures.
import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:dsh_app/bunny/bunny_skydive.dart';

const scope = {'sessionId': 'overlay', 'runId': 'task', 'revision': 1};

Map<String, dynamic> targetMap({
  String targetId = 'main',
  String pageId = 'p1',
  String app = 'one.app',
  bool ready = true,
}) => {
  ...scope,
  'ready': ready,
  'targetId': targetId,
  'pageId': pageId,
  'app': app,
  'foreground': app,
};

class SkyEnv {
  SkyEnv({this.ops, this.targetProvider, this.navigationCap = true}) {
    ctrl = BunnySkydiveController(
      call: (path, [body]) async {
        final entry = {...?body, 'path': path};
        calls.add(entry);
        final op = body?['op'];
        if (op == 'open') return {...scope, 'seq': seq};
        if (op == 'foreground') return {...scope, 'seq': ++seq};
        final handler = ops;
        if (op != null && handler != null) return handler(op, body!);
        return {...scope, 'seq': ++seq};
      },
      native: (method, args) async {
        natives.add([method, args]);
        if (method == 'target') {
          final provider = targetProvider;
          return provider == null ? targetMap() : await provider();
        }
        if (method == 'render') renders.add(Map<String, dynamic>.from(args));
        return null;
      },
      settings: (method, args) async {
        settings.add(method);
        return true;
      },
      navigation: (method, args) async {
        nav.add([method, args]);
        if (method == 'skyCapabilities') return {'navigation': navigationCap};
        if (method == 'skySwitch') {
          return {'commandId': args['commandId'], 'status': 'stopped'};
        }
        throw StateError('unexpected navigation ' + method);
      },
    );
  }

  final Future<Map<String, dynamic>> Function(String, Map<String, dynamic>)? ops;
  Future<dynamic> Function()? targetProvider;
  final bool navigationCap;
  int seq = 0;
  late final BunnySkydiveController ctrl;
  final calls = <Map<String, dynamic>>[];
  final natives = <List<Object?>>[];
  final nav = <List<Object?>>[];
  final settings = <String>[];
  final renders = <Map<String, dynamic>>[];

  List<Map<String, dynamic>> opsOf(String op) =>
      calls.where((x) => x['op'] == op).toList();
  int nativeCount(String method) =>
      natives.where((x) => x[0] == method).length;

  Future<Map<String, dynamic>> acceptedInput(String op, Map<String, dynamic> b) async {
    return {
      ...scope,
      'seq': ++seq,
      'accepted': true,
      'commandId': b['commandId'],
      'order': b['order'],
    };
  }
}

void main() {
  test('V20.1-D1 nativeEvent submit ids, accepted match, duplicate and refusal stay open', () async {
    late SkyEnv env;
    env = SkyEnv(ops: (op, b) async {
      if (op == 'input') {
        final cmd = b['commandId'];
        if (cmd == 'cmd-wrong-order') {
          return {
            ...scope, 'seq': ++env.seq, 'accepted': true,
            'commandId': cmd, 'order': 999,
          };
        }
        if (cmd == 'cmd-reject') {
          // Protocol 2 refusal echoes the current state sequence.
          return {...scope, 'seq': env.seq, 'accepted': false, 'rejection': 'expired'};
        }
        return env.acceptedInput(op, b);
      }
      return {...scope, 'seq': ++env.seq};
    });
    await env.ctrl.open();
    env.calls.clear();
    env.natives.clear();
    env.renders.clear();

    // Missing commandId/targetId (and empty commandId) refused with no RPC.
    for (final payload in [
      {'type': 'submit', 'text': 'goal'},
      {...scope, 'type': 'submit', 'text': 'goal', 'commandId': '', 'targetId': 'main'},
      {...scope, 'type': 'submit', 'text': 'goal', 'commandId': 'x'},
    ]) {
      final res = await env.ctrl.nativeEvent(payload) as Map<String, dynamic>;
      expect(res['accepted'], isFalse);
      expect(res['commandId'], payload['commandId']);
    }
    expect(env.calls, isEmpty);
    expect(env.natives, isEmpty);

    final ok = await env.ctrl.nativeEvent({
      ...scope, 'type': 'submit', 'text': 'goal', 'commandId': 'cmd-1', 'targetId': 'main',
    });
    expect(ok, {'commandId': 'cmd-1', 'accepted': true});
    final fg = env.opsOf('foreground');
    expect(fg.length, 1);
    expect(fg.single['beforeInput'], isTrue);
    expect(fg.single['targetId'], 'main');
    final inputs = env.opsOf('input');
    expect(inputs.length, 1);
    expect(inputs.single['commandId'], 'cmd-1');
    expect(inputs.single['order'], 1);
    expect(inputs.single['text'], 'goal');
    expect(inputs.single['targetId'], 'main');
    expect(inputs.single['pageId'], 'p1');
    expect(inputs.single['app'], 'one.app');
    expect(inputs.single['navigation'], isTrue);
    expect(env.nativeCount('target'), 2, reason: 'proof + fresh comparison proof');
    expect(env.nav.where((x) => x[0] == 'skyCapabilities').length, 2);

    // Duplicate commandId refused without touching server/native proof.
    env.calls.clear();
    env.natives.clear();
    final dup = await env.ctrl.nativeEvent({
      ...scope, 'type': 'submit', 'text': 'again', 'commandId': 'cmd-1', 'targetId': 'main',
    });
    expect(dup, {'commandId': 'cmd-1', 'accepted': false});
    expect(env.calls, isEmpty);
    expect(env.natives, isEmpty);

    // Wrong echoed order is not accepted.
    final wrong = await env.ctrl.nativeEvent({
      ...scope, 'type': 'submit', 'text': 'x', 'commandId': 'cmd-wrong-order', 'targetId': 'main',
    });
    expect(wrong, {'commandId': 'cmd-wrong-order', 'accepted': false});
    expect(env.opsOf('input').length, 1);

    // Typed refusal keeps session open, renders issue, and a new id still works.
    final rejectedRes = await env.ctrl.nativeEvent({
      ...scope, 'type': 'submit', 'text': 'x', 'commandId': 'cmd-reject', 'targetId': 'main',
    });
    expect(rejectedRes, {'commandId': 'cmd-reject', 'accepted': false});
    expect(env.renders.last['issue'], 'expired');
    expect(env.nativeCount('close'), 0);
    expect(env.opsOf('close'), isEmpty);
    final next = await env.ctrl.nativeEvent({
      ...scope, 'type': 'submit', 'text': 'next', 'commandId': 'cmd-next', 'targetId': 'main',
    });
    expect(next, {'commandId': 'cmd-next', 'accepted': true});
  });

  test('V20.1-D2 foregroundChanged: not-ready ignored; superseded proof dropped; only latest syncs', () async {
    final gate = Completer<Map<String, dynamic>>();
    var targetCalls = 0;
    late SkyEnv env;
    env = SkyEnv(
      targetProvider: () async {
        targetCalls++;
        if (targetCalls == 1) return gate.future;
        return targetMap(targetId: 'main', pageId: 'p1', app: 'one.app');
      },
      ops: (op, b) async => {...scope, 'seq': ++env.seq},
    );
    await env.ctrl.open();
    env.calls.clear();
    env.natives.clear();
    env.nav.clear();

    // ready=false is a hint: no target proof or foreground RPC.
    expect(await env.ctrl.event({
      ...scope, 'type': 'foregroundChanged', 'targetId': 'main', 'ready': false,
    }), isTrue);
    expect(env.natives, isEmpty);
    expect(env.calls, isEmpty);

    final first = env.ctrl.event({
      ...scope, 'type': 'foregroundChanged', 'targetId': 'main', 'ready': true,
    });
    await Future<void>.delayed(const Duration(milliseconds: 1));
    expect(targetCalls, 1);
    final second = env.ctrl.event({
      ...scope, 'type': 'foregroundChanged', 'targetId': 'main', 'ready': true,
    });
    await Future<void>.delayed(const Duration(milliseconds: 1));
    gate.complete(targetMap(targetId: 'main', pageId: 'p1', app: 'one.app'));
    final results = await Future.wait([first, second]);
    expect(results, [true, true]);
    expect(targetCalls, 2, reason: 'superseded event rechecks proof before syncing');
    final fg = env.opsOf('foreground');
    expect(fg.length, 1, reason: 'only latest serial sends foreground');
    expect(fg.single['targetId'], 'main');
    expect(fg.single['pageId'], 'p1');
    expect(fg.single['app'], 'one.app');
    expect(fg.single['navigation'], isTrue);
    expect(env.nativeCount('close'), 0);
    expect(env.opsOf('close'), isEmpty);
  });

  test('V20.1-D3 foregroundChanged IME proof failure sends invalidateOnly only, stays open and recovers', () async {
    var proof = targetMap(ready: false);
    late SkyEnv env;
    env = SkyEnv(
      targetProvider: () async => proof,
      ops: (op, b) async => {...scope, 'seq': ++env.seq, 'approval': null},
    );
    await env.ctrl.open();
    env.calls.clear();
    env.natives.clear();

    final invalid = await env.ctrl.event({
      ...scope, 'type': 'foregroundChanged', 'targetId': 'old', 'ready': true,
    });
    expect(invalid, isFalse, reason: 'invalidateOnly never confirms a page');
    final first = env.opsOf('foreground');
    expect(first.length, 1);
    expect(first.single['invalidateOnly'], isTrue);
    expect(first.single['app'], '');
    expect(first.single['pageId'], '');
    expect(first.single['targetId'], 'old');
    expect(first.single['navigation'], isTrue);
    expect(env.nativeCount('close'), 0);
    expect(env.opsOf('close'), isEmpty);

    proof = targetMap(targetId: 'fresh', pageId: 'p2', app: 'two.app');
    final valid = await env.ctrl.event({
      ...scope, 'type': 'foregroundChanged', 'targetId': 'fresh', 'ready': true,
    });
    expect(valid, isTrue);
    final all = env.opsOf('foreground');
    expect(all.length, 2);
    expect(all.last['invalidateOnly'], isNull);
    expect(all.last['targetId'], 'fresh');
    expect(all.last['app'], 'two.app');
    expect(all.last['pageId'], 'p2');
    expect(env.nativeCount('close'), 0);
  });

  test('V20.1-D4 stale approval target change keeps session open (old line 141 diff)', () async {
    late SkyEnv env;
    env = SkyEnv(
      targetProvider: () async => targetMap(targetId: 'old', pageId: 'p1', app: 'one.app'),
      ops: (op, b) async {
        if (op == 'input') {
          return {
            ...scope,
            'seq': ++env.seq,
            'approval': {
              ...scope,
              'targetId': 'old', 'pageId': 'p1', 'app': 'one.app',
              'op': 'phone_flow', 'commandId': 'c', 'destination': 'two.app', 'nextRunId': 'task',
            },
          };
        }
        return {...scope, 'seq': ++env.seq};
      },
    );
    await env.ctrl.open();
    expect(await env.ctrl.event({...scope, 'type': 'submit', 'text': 'goal'}), isTrue);
    env.calls.clear();
    env.natives.clear();
    env.settings.clear();
    env.nav.clear();
    env.renders.clear();

    // Page changed without a foregroundChanged applying the new proof.
    env.targetProvider = () async => targetMap(targetId: 'fresh', pageId: 'p2', app: 'two.app');
    final approved = await env.ctrl.event({...scope, 'type': 'approve', 'commandId': 'c'});
    expect(approved, isFalse);
    expect(env.nav.where((x) => x[0] == 'skySwitch'), isEmpty);
    expect(env.settings.where((m) => m == 'phoneApprove'), isEmpty);
    expect(env.nativeCount('close'), 0,
        reason: 'old QA line 141 expected 1 close; V20.1 keeps session for typed refusal');
    expect(env.opsOf('close'), isEmpty);
    expect(env.renders.last['issue'], 'target_changed');
    expect(env.renders.last['approval'], isNull);

    // Session is still alive: unrelated event on same scope succeeds.
    final alive = await env.ctrl.event({
      ...scope, 'type': 'select', 'selection': {'providerId': 'p', 'modelId': 'm'},
    });
    expect(alive, isTrue);
    expect(env.opsOf('select').length, 1);
  });

  test('V20.1-D5 resume without target proof keeps session open (old line 209 diff), then recovers', () async {
    var proof = targetMap(ready: false);
    late SkyEnv env;
    env = SkyEnv(
      targetProvider: () async => proof,
      ops: (op, b) async {
        if (op == 'resume') {
          return {...scope, 'seq': ++env.seq, 'accepted': true, 'order': b['order']};
        }
        return {...scope, 'seq': ++env.seq};
      },
    );
    await env.ctrl.open();
    env.calls.clear();
    env.natives.clear();
    env.renders.clear();

    final refused = await env.ctrl.event({...scope, 'type': 'resume'});
    expect(refused, isFalse);
    expect(env.opsOf('resume'), isEmpty, reason: 'no resume RPC without proof');
    expect(env.nativeCount('close'), 0,
        reason: 'old QA line 209 expected 1 close; V20.1 keeps native pause and renders issue');
    expect(env.opsOf('close'), isEmpty);
    expect(env.renders.last['issue'], 'target_required');

    proof = targetMap(targetId: 'ret', pageId: 'p9', app: 'one.app');
    final resumed = await env.ctrl.event({...scope, 'type': 'resume'});
    expect(resumed, isTrue);
    final fg = env.opsOf('foreground');
    expect(fg.length, 1);
    expect(fg.single['targetId'], 'ret');
    expect(fg.single['pageId'], 'p9');
    expect(fg.single['app'], 'one.app');
    expect(fg.single['navigation'], isTrue);
    final resumes = env.opsOf('resume');
    expect(resumes.length, 1);
    expect(resumes.single['targetId'], 'ret');
    expect(resumes.single['pageId'], 'p9');
    expect(resumes.single['app'], 'one.app');
    expect(resumes.single['navigation'], isTrue);
    expect(resumes.single['order'], 2);
    expect(env.nativeCount('close'), 0);
  });

  test('V20.1-D6 unexpected transport error still closes once without replay', () async {
    late SkyEnv env;
    env = SkyEnv(ops: (op, b) async {
      if (op == 'input') throw StateError('transport_lost');
      return {...scope, 'seq': ++env.seq};
    });
    await env.ctrl.open();
    env.calls.clear();
    env.natives.clear();
    final res = await env.ctrl.nativeEvent({
      ...scope, 'type': 'submit', 'text': 'x', 'commandId': 'cmd-x', 'targetId': 'main',
    });
    expect(res, {'commandId': 'cmd-x', 'accepted': false});
    expect(env.nativeCount('close'), 1);
    expect(env.opsOf('close').length, 1);
    expect(env.opsOf('input').length, 1, reason: 'no automatic retry');
    // Late duplicate after close is inert.
    final late = await env.ctrl.nativeEvent({
      ...scope, 'type': 'submit', 'text': 'x', 'commandId': 'cmd-y', 'targetId': 'main',
    }) as Map<String, dynamic>;
    expect(late['accepted'], isFalse);
    expect(env.opsOf('input').length, 1);
    expect(env.nativeCount('close'), 1);
  });
}

// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:dsh_app/bunny/bunny_duplex_agent.dart';
import 'package:dsh_app/bunny/bunny_skydive.dart';

const scope = {'sessionId': 'overlay', 'runId': 'task', 'revision': 1};

Map<String, dynamic> targetMap({
  String targetId = 'old',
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

void main() {
  test('foregroundChanged: not-ready ignored, stale targetId dropped, fresh proof synced', () async {
    final calls = <Map<String, dynamic>>[];
    final natives = <String>[];
    var seq = 0;
    var target = targetMap(targetId: 'fresh', pageId: 'p2', app: 'two.app');
    var navCap = true;
    final c = BunnySkydiveController(
      call: (path, [body]) async {
        calls.add({...?body, 'path': path});
        final op = body?['op'];
        if (op == 'open') return {...scope, 'seq': seq};
        if (op == 'foreground') return {...scope, 'seq': ++seq, 'phase': 'idle'};
        return {...scope, 'seq': ++seq};
      },
      native: (method, args) async {
        natives.add(method);
        if (method == 'target') return target;
        return null;
      },
      settings: (method, args) async => true,
      navigation: (method, args) async {
        if (method == 'skyCapabilities') return {'navigation': navCap};
        throw StateError('unexpected navigation call');
      },
    );
    await c.open();
    calls.clear();
    natives.clear();
    // ready=false is only a hint; native pause owns revocation.
    expect(await c.event({...scope, 'type': 'foregroundChanged', 'targetId': 'old', 'ready': false}), isTrue);
    expect(natives, isEmpty);
    expect(calls, isEmpty);
    // Newer target proof than the hint targetId: event ignored for foreground sync.
    target = targetMap(targetId: 'other', pageId: 'p3', app: 'three.app');
    expect(await c.event({...scope, 'type': 'foregroundChanged', 'targetId': 'fresh', 'ready': true}), isTrue);
    expect(natives, ['target']);
    expect(calls.where((x) => x['op'] == 'foreground'), isEmpty);
    // Matching proof requests fresh foreground sync with the target envelope.
    natives.clear();
    calls.clear();
    target = targetMap(targetId: 'fresh', pageId: 'p2', app: 'two.app');
    expect(await c.event({...scope, 'type': 'foregroundChanged', 'targetId': 'fresh', 'ready': true}), isTrue);
    expect(natives, ['target', 'render']);
    final foreground = calls.where((x) => x['op'] == 'foreground').toList();
    expect(foreground.length, 1);
    expect(foreground.single['targetId'], 'fresh');
    expect(foreground.single['pageId'], 'p2');
    expect(foreground.single['app'], 'two.app');
    expect(foreground.single['navigation'], isTrue);
    expect(foreground.single['sessionId'], 'overlay');
    await c.close();
  });

  test('foregroundChanged: transient target failure does not close; old approval cannot execute after change', () async {
    final calls = <Map<String, dynamic>>[];
    final natives = <String>[];
    final settings = <String>[];
    var seq = 0;
    var target = targetMap();
    var skySwitches = 0;
    final c = BunnySkydiveController(
      call: (path, [body]) async {
        calls.add({...?body, 'path': path});
        final op = body?['op'];
        if (op == 'open') return {...scope, 'seq': seq};
        if (op == 'input') {
          return {
            ...scope,
            'seq': ++seq,
            'approval': {
              ...scope,
              'targetId': 'old',
              'pageId': 'p1',
              'app': 'one.app',
              'op': 'phone_flow',
              'commandId': 'c',
              'destination': 'two.app',
              'nextRunId': 'task',
            },
          };
        }
        return {...scope, 'seq': ++seq};
      },
      native: (method, args) async {
        natives.add(method);
        if (method == 'target') return target;
        return null;
      },
      settings: (method, args) async {
        settings.add(method);
        return true;
      },
      navigation: (method, args) async {
        if (method == 'skyCapabilities') return {'navigation': true};
        if (method == 'skySwitch') {
          skySwitches++;
          return {'commandId': 'c', 'status': 'stopped'};
        }
        throw StateError('unexpected navigation');
      },
    );
    await c.open();
    expect(await c.event({...scope, 'type': 'submit', 'text': 'goal'}), isTrue);
    calls.clear();
    natives.clear();
    // Transient proof failure is dropped without closing the session.
    target = targetMap(ready: false);
    expect(await c.event({...scope, 'type': 'foregroundChanged', 'targetId': 'old', 'ready': true}), isFalse);
    expect(natives.where((m) => m == 'close'), isEmpty);
    expect(calls.where((x) => x['op'] == 'close'), isEmpty);
    // Page changed while notification was dropped: stale approval fails closed.
    target = targetMap(targetId: 'fresh', pageId: 'p2', app: 'two.app');
    final approved = await c.event({...scope, 'type': 'approve', 'commandId': 'c'});
    expect(approved, isFalse);
    expect(skySwitches, 0);
    expect(settings.where((m) => m == 'phoneApprove'), isEmpty);
    expect(natives.where((m) => m == 'close').length, 1);
    expect(calls.where((x) => x['op'] == 'close').length, 1);
  });

  test('resume requires fresh target proof and foreground sync before resume commit', () async {
    final calls = <Map<String, dynamic>>[];
    final order = <String>[];
    var seq = 0;
    final c = BunnySkydiveController(
      call: (path, [body]) async {
        calls.add({...?body, 'path': path});
        final op = body?['op'];
        if (op == 'open') return {...scope, 'seq': seq};
        if (op == 'foreground') return {...scope, 'seq': ++seq, 'phase': 'idle'};
        if (op == 'resume') return {...scope, 'seq': ++seq, 'phase': 'running'};
        return {...scope, 'seq': ++seq};
      },
      native: (method, args) async {
        order.add('native:' + method);
        if (method == 'target') return targetMap(targetId: 'ret', pageId: 'p9', app: 'one.app');
        return null;
      },
      settings: (method, args) async => true,
      navigation: (method, args) async {
        order.add('nav:' + method);
        if (method == 'skyCapabilities') return {'navigation': true};
        throw StateError('unexpected navigation');
      },
    );
    await c.open();
    order.clear();
    calls.clear();
    expect(await c.event({...scope, 'type': 'resume'}), isTrue);
    expect(order.take(2).toList(), ['native:target', 'nav:skyCapabilities']);
    expect(order.where((x) => x == 'native:render').length, 2);
    final ops = calls.map((x) => x['op']).toList();
    final foregroundAt = ops.indexOf('foreground');
    final resumeAt = ops.indexOf('resume');
    expect(foregroundAt, greaterThanOrEqualTo(0));
    expect(resumeAt, greaterThan(foregroundAt));
    final resume = calls.singleWhere((x) => x['op'] == 'resume');
    expect(resume['targetId'], 'ret');
    expect(resume['pageId'], 'p9');
    expect(resume['app'], 'one.app');
    expect(resume['navigation'], isTrue);
    await c.close();

    // Missing observation on resume closes and never requests resume.
    final calls2 = <Map<String, dynamic>>[];
    final natives2 = <String>[];
    final c2 = BunnySkydiveController(
      call: (path, [body]) async {
        calls2.add({...?body, 'path': path});
        if (body?['op'] == 'open') return {...scope, 'seq': 0};
        return {...scope, 'seq': 1};
      },
      native: (method, args) async {
        natives2.add(method);
        if (method == 'target') return targetMap(ready: false);
        return null;
      },
      settings: (method, args) async => true,
      navigation: (method, args) async => {'navigation': true},
    );
    await c2.open();
    calls2.clear();
    expect(await c2.event({...scope, 'type': 'resume'}), isFalse);
    expect(calls2.where((x) => x['op'] == 'resume'), isEmpty);
    expect(natives2.where((m) => m == 'close').length, 1);
  });

  test('duplex agent poll failure shuts down once without replaying or answering twice', () async {
    final calls = <Map<String, dynamic>>[];
    final natives = <String>[];
    final firstPoll = Completer<Map<String, dynamic>>();
    var polls = 0;
    final agent = BunnyDuplex(
      call: (path, [body]) async {
        calls.add({...?body, 'path': path});
        final op = body?['op'];
        if (op == 'start') return {'key': 'k'};
        if (op == 'poll') {
          polls++;
          if (polls == 1) {
            return {
              'id': 'req1',
              'method': 'observe',
              'payload': {'frame': {'targetId': 'old'}},
            };
          }
          if (polls == 2) return firstPoll.future;
        }
        return <String, dynamic>{};
      },
      native: (method, payload) async {
        natives.add(method);
        if (method == 'observe') throw StateError('transient native error');
        return {'failed': true};
      },
    );
    await agent.start();
    for (var i = 0; i < 20 && polls < 2; i++) {
      await Future<void>.delayed(const Duration(milliseconds: 5));
    }
    expect(polls, greaterThanOrEqualTo(2));
    firstPoll.completeError(StateError('network lost'));
    for (var i = 0; i < 20 && !calls.any((c) => c['op'] == 'close'); i++) {
      await Future<void>.delayed(const Duration(milliseconds: 5));
    }
    final answers = calls.where((c) => c['op'] == 'answer').toList();
    expect(answers.length, 1);
    expect(answers.single['id'], 'req1');
    expect(answers.single['failed'], isTrue);
    expect(natives.where((m) => m == 'emergencyStop').length, 1);
    expect(calls.where((c) => c['op'] == 'close').length, 1);
    // Late second failure does not add another close or answer.
    await Future<void>.delayed(const Duration(milliseconds: 20));
    expect(calls.where((c) => c['op'] == 'close').length, 1);
    expect(calls.where((c) => c['op'] == 'answer').length, 1);
  });
}

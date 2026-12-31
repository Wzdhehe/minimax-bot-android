// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:dsh_app/bunny/bunny_skydive.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('Node + Dart: finish, blocked return, voice, editing A-B-A and duplicate approval', () async {
    final node = await Process.start('node', ['../tooling/android-node-probe/skydive-state-fixture.mjs']);
    final pending = <int, Completer<SkyData>>{};
    var id = 0, calls = 0, steps = 0, grants = 0;
    node.stderr.transform(utf8.decoder).listen(print);
    node.stdout.transform(utf8.decoder).transform(const LineSplitter()).listen((line) {
      final r = jsonDecode(line);
      calls = r['calls'];
      steps = r['steps'];
      pending.remove(r['id'])!.complete(r['reply']);
    });
    addTearDown(() async {
      await node.stdin.close();
      expect(await node.exitCode, 0);
      expect(pending, isEmpty);
    });
    SkyData state = {};
    var ready = true, target = 'a1', app = 'test.one', closes = 0;
    final controller = BunnySkydiveController(
      call: (path, [body]) {
        final reply = pending[++id] = Completer<SkyData>();
        node.stdin.writeln(jsonEncode({'id': id, 'body': body}));
        return reply.future;
      },
      navigation: (op, data) async => {'navigation': true},
      settings: (op, data) async {
        expect(op, 'phoneApprove');
        grants++;
        return true;
      },
      native: (op, data) async {
        if (op == 'render') state = data;
        if (op == 'close') closes++;
        if (op == 'target') return {...data, 'ready': ready, 'app': app, 'pageId': 'page:$target', 'targetId': target};
        if (op == 'handoff') return {'commandId': data['commandId'], 'status': 'stopped'};
        return true;
      },
    );
    Future<Object> send(String type, [SkyData extra = const {}]) => controller.nativeEvent({
      for (final key in ['sessionId', 'runId', 'revision']) key: state[key],
      'type': type,
      'targetId': target,
      ...extra,
    });
    Future<void> waitFor(String task) async {
      for (var i = 0; i < 200 && state['taskState'] != task; i++) {
        await Future<void>.delayed(const Duration(milliseconds: 10));
      }
      expect(state['taskState'], task, reason: state.toString());
    }

    await controller.open();
    const first = {'text': 'one', 'commandId': 'first'};
    expect(await send('submit', first), {'commandId': 'first', 'accepted': true});
    expect(await send('submit', first), {'commandId': 'first', 'accepted': false});
    await waitFor('approval');
    final approve = {'commandId': state['approval']['commandId']};
    await Future.wait([send('approve', approve), send('approve', approve)]);
    await waitFor('completed');
    expect(grants, 1);
    expect(steps, 2);
    expect(calls, 2);
    ready = false;
    await send('pause', {'status': 'stopped'});
    await send('foregroundChanged', {'ready': false});
    target = 'a2';
    await send('foregroundChanged', {'ready': true});
    ready = true;
    expect(await send('resume'), true);
    expect(state['approval'], isNull);
    for (final type in ['pressStarted', 'recordingStarted', 'pressReleased', 'recognizing']) {
      expect(await send(type, {'pressId': 'hold'}), true);
    }
    ready = false;
    target = 'b3';
    app = 'test.two';
    await send('foregroundChanged', {'ready': true});
    expect(await send('transcript', {'pressId': 'hold', 'text': 'late'}), false);
    expect(await send('submit', {'commandId': 'lost', 'text': 'draft'}), {'commandId': 'lost', 'accepted': false});
    ready = true;
    expect(await send('submit', {'commandId': 'b', 'text': 'draft'}), {'commandId': 'b', 'accepted': true});
    expect(state['approval']['targetId'], 'b3');
    expect(state['approval']['read'], true);
    expect(state['completed'], 0);
    final old = state['approval']['commandId'];
    app = 'test.one';
    target = 'a4';
    await send('foregroundChanged', {'ready': true});
    expect(await send('approve', {'commandId': old}), false);
    expect([calls, steps, grants, closes], [2, 2, 1, 0]);
    await send('revoked');
    expect(closes, 1);
  });

  test('admission is scoped to command, page generation and session', () async {
    const scope = {'sessionId': 'session', 'revision': 1, 'runId': ''};
    var seq = 1, closes = 0, target = 'a';
    final started = Completer<void>(), delivery = Completer<void>();
    final controller = BunnySkydiveController(
      native: (op, data) async {
        if (op == 'close') closes++;
        if (op == 'target')
          return {...scope, 'targetId': target, 'app': 'test.$target', 'pageId': target, 'ready': true};
        return true;
      },
      navigation: (op, data) async => {'navigation': true},
      call: (path, [body]) async {
        final command = body?['commandId'];
        if (command == 'delayed') {
          started.complete();
          await delivery.future;
        }
        if (command == 'dead') return {'closed': true};
        if (command == 'expired') return {...scope, 'seq': seq, 'accepted': false, 'rejection': 'expired'};
        return {
          ...scope,
          'seq': ++seq,
          'accepted': true,
          'order': body?['order'],
          'commandId': command == 'wrong' ? 'previous' : command,
        };
      },
    );
    await controller.open();
    Future<Object> submit(String id) =>
        controller.nativeEvent({...scope, 'type': 'submit', 'commandId': id, 'targetId': target, 'text': 'draft'});
    for (final id in ['expired', 'wrong']) {
      expect(await submit(id), {'commandId': id, 'accepted': false});
    }
    final late = submit('delayed');
    await started.future;
    target = 'b';
    final changed = controller.event({...scope, 'type': 'foregroundChanged', 'targetId': target, 'ready': true});
    delivery.complete();
    expect(await late, {'commandId': 'delayed', 'accepted': false});
    await changed;
    expect(await submit('fresh'), {'commandId': 'fresh', 'accepted': true});
    expect(closes, 0);
    expect(await submit('dead'), {'commandId': 'dead', 'accepted': false});
    expect(closes, 1);
  });
}

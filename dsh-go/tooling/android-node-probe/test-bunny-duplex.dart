// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';

import '../../app/lib/bunny/bunny_duplex_agent.dart';

Future<void> main() async {
  final calls = <DuplexData>[];
  final poll = Completer<DuplexData>();
  final approval = Completer<DuplexData>();
  final busy = Completer<void>();
  var stopped = false, first = true;
  final bridge = BunnyDuplex(
    call: (path, [body]) async {
      assert(path == 'duplex');
      calls.add(body!);
      if (body['op'] == 'start') return {'key': 'fixture'};
      if (body['op'] == 'poll') {
        if (!first) return poll.future;
        first = false;
        return {'method': 'approve', 'payload': {}, 'id': 'one'};
      }
      return {};
    },
    native: (method, payload) async {
      if (method == 'approve') {
        busy.complete();
        return approval.future;
      }
      assert(method == 'emergencyStop');
      stopped = true;
      return {};
    },
  );
  await bridge.start();
  await busy.future;
  await bridge.forward('event', {
    'event': {'type': 'input.append', 'audio': 'raw'},
  });
  await bridge.forward('event', {
    'event': {
      'type': 'response.spoken.delta',
      'steps': [
        {'kind': 'audio', 'data': 'raw'},
        {'kind': 'text', 'text': 'reply'},
      ],
    },
  });
  assert(calls.where((e) => e['op'] == 'event').length == 1);
  assert(!calls.toString().contains('raw'));
  final closing = bridge.stop();
  assert(stopped);
  await closing;
  poll.complete({'closed': true});
  approval.complete({'value': true});
  await Future<void>.delayed(Duration.zero);
  assert(!calls.any((e) => e['op'] == 'answer'));
  for (final flag in ['protected', 'blocked']) {
    final pending = Completer<DuplexData>();
    final ops = <String>[];
    final agent = BunnyDuplex(
      call: (_, [body]) async {
        assert(!body.toString().contains('hidden'));
        ops.add(body!['op'] as String);
        if (body['op'] == 'start') return {'key': 'k'};
        if (body['op'] == 'poll') return pending.future;
        return {};
      },
      native: (method, _) async { ops.add(method); return {}; },
    );
    await agent.start();
    await agent.forward('event', {
      'screen': {flag: true},
      'event': {'type': 'session.closed', 'reason': 'revoked', 'text': 'hidden'},
    });
    await agent.stop();
    pending.complete({'id': 'late'});
    await Future<void>.delayed(Duration.zero);
    assert(ops.join(',') == 'start,poll,emergencyStop,revoked');
  }
  print('Dart duplex: media filter and emergency stop passed');
}

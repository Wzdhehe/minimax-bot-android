// SPDX-License-Identifier: AGPL-3.0-only
// Independent Dart host test for the V20.1 duplex agent boundary.
// Synthetic payloads only; no Flutter, device, model or network is used.
import 'dart:async';
import '../../../../app/lib/bunny/bunny_duplex_agent.dart';

Future<void> main() async {
  // A safe envelope passes only whitelisted event fields and strips media.
  final safeOps = <String>[];
  final safePayloads = <String>[];
  final safePending = Completer<DuplexData>();
  var safeFirst = true;
  final safe = BunnyDuplex(
    call: (path, [body]) async {
      assert(path == 'duplex');
      final encoded = body.toString();
      safePayloads.add(encoded);
      safeOps.add(body!['op'] as String);
      if (body['op'] == 'start') return {'key': 'synthetic-safe'};
      if (body['op'] == 'poll') {
        if (!safeFirst) return safePending.future;
        safeFirst = false;
        return {'closed': false};
      }
      return {};
    },
    native: (method, payload) async {
      safeOps.add(method);
      return {};
    },
  );
  await safe.start();
  final accepted = await safe.forward('event', {
    'sessionId': 'synthetic-session',
    'runId': 'synthetic-run',
    'screen': {'protected': false, 'blocked': false},
    'event': {
      'type': 'response.spoken.delta',
      'text': 'synthetic ignored text',
      'steps': [
        {'kind': 'audio', 'data': 'SYNTHETIC-SECRET-PAYLOAD'},
        {'kind': 'text', 'text': 'synthetic reply'},
      ],
    },
  });
  assert(!safeOps.contains('emergencyStop'));
  assert(safeOps.contains('event'));
  assert(!safePayloads.join('\n').contains('SYNTHETIC-SECRET-PAYLOAD'));
  assert(safePayloads.any((p) => p.contains('synthetic reply')));
  assert(!accepted.containsKey('closed'));
  await safe.stop();
  safePending.complete({'closed': true});
  await Future<void>.delayed(Duration.zero);

  for (final flag in ['protected', 'blocked']) {
    final ops = <String>[];
    final payloads = <String>[];
    final pending = Completer<DuplexData>();
    final agent = BunnyDuplex(
      call: (path, [body]) async {
        assert(path == 'duplex');
        payloads.add(body.toString());
        ops.add('call:' + (body!['op'] as String));
        if (body['op'] == 'start') return {'key': 'synthetic-$flag'};
        if (body['op'] == 'poll') return pending.future;
        return {};
      },
      native: (method, payload) async {
        payloads.add(payload.toString());
        ops.add('native:' + method);
        return {};
      },
    );
    await agent.start();
    final result = await agent.forward('event', {
      'sessionId': 'synthetic-session',
      'runId': 'synthetic-run',
      'screen': {flag: true},
      'event': {
        'type': 'session.closed',
        'reason': 'revoked',
        'text': 'SYNTHETIC-SECRET-PAYLOAD',
      },
      'text': 'SYNTHETIC-SECRET-PAYLOAD',
      'observation': 'SYNTHETIC-SECRET-PAYLOAD',
    });
    assert(result['closed'] == true);
    assert(ops.contains('native:emergencyStop'), 'emergencyStop must be immediate');
    assert(ops.contains('call:revoked'), 'Node attempt must be revoked');
    assert(!ops.any((op) => op == 'call:event'), 'restricted payload must not be forwarded');
    assert(!payloads.join('\n').contains('SYNTHETIC-SECRET-PAYLOAD'));
    // A late poll answer cannot be sent after the attempt key is cleared.
    pending.complete({'closed': false, 'method': 'send', 'id': 'late', 'payload': {}});
    await Future<void>.delayed(Duration.zero);
    assert(!ops.contains('call:answer'));
    final again = await agent.forward('progress', {
      'screen': {flag: true},
      'text': 'synthetic',
    });
    assert(again['closed'] == true);
    print('Dart duplex boundary $flag: passed');
  }
  print('Dart duplex boundary safe envelope: passed');
}

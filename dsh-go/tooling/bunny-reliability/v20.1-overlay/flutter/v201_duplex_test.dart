// SPDX-License-Identifier: AGPL-3.0-only
// Independent V20.1 duplex control checks against the real BunnyDuplex agent.
import 'dart:async';
import 'package:dsh_app/bunny/bunny_duplex_agent.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('V20.1 emergency stop: stop dispatches native emergencyStop and close with no replay', () async {
    final calls = <Map<String, dynamic>>[];
    final native = <String>[];
    final gate = Completer<Map<String, dynamic>>();
    const key = 'qa-duplex-key';
    Future<Map<String, dynamic>> call(String path, [Map<String, dynamic>? body]) async {
      final b = Map<String, dynamic>.from(body ?? {});
      calls.add(b);
      if (path != 'duplex') throw StateError('unexpected_path:' + path);
      switch (b['op']) {
        case 'start':
          return {'key': key};
        case 'poll':
          return gate.future;
        case 'close':
          return {'closed': true};
        default:
          return {'ok': true};
      }
    }
    final d = BunnyDuplex(
      call: call,
      native: (method, payload) async {
        native.add(method);
        return {'failed': true};
      },
    );
    await d.start(navigation: true);
    expect(calls.first, {'op': 'start', 'navigation': true});

    await d.stop();
    expect(native, ['emergencyStop']);
    expect(calls.any((b) => b['op'] == 'close' && b['key'] == key), isTrue);
    expect(
      await d.forward('event', {
        'event': {'type': 'response.spoken.delta'},
      }),
      {'closed': true},
      reason: 'stopped session must drop late model events',
    );
    final before = calls.length;
    await d.stop();
    expect(calls.length, before, reason: 'stop is idempotent');
    if (!gate.isCompleted) gate.complete({'closed': true});
    await Future<void>.delayed(Duration.zero);
  });

  test('V20.1 emergency stop: native failure still dispatches close', () async {
    final calls = <Map<String, dynamic>>[];
    final gate = Completer<Map<String, dynamic>>();
    Future<Map<String, dynamic>> call(String path, [Map<String, dynamic>? body]) async {
      final b = Map<String, dynamic>.from(body ?? {});
      calls.add(b);
      if (b['op'] == 'start') return {'key': 'qa-key'};
      if (b['op'] == 'poll') return gate.future;
      if (b['op'] == 'close') return {'closed': true};
      return {};
    }
    final d = BunnyDuplex(
      call: call,
      native: (method, payload) async {
        throw StateError('native_gone');
      },
    );
    await d.start();
    await expectLater(d.stop(), throwsA(anything));
    expect(calls.any((b) => b['op'] == 'close' && b['key'] == 'qa-key'), isTrue);
    if (!gate.isCompleted) gate.complete({'closed': true});
    await Future<void>.delayed(Duration.zero);
  });
}

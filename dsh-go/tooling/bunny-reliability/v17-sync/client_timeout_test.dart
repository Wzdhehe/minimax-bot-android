// SPDX-License-Identifier: AGPL-3.0-only
// Phase 1: real BunnyClient against a 127.0.0.1-only slow server.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import 'v17_support.dart';

const _token = 'abababababababababababababababababababababababababababababababab';

Future<void> _installRuntimeChannel(int port) async {
  final messenger = TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
  messenger.setMockMethodCallHandler(const MethodChannel('minimax/bot-runtime'), (call) async {
    switch (call.method) {
      case 'start':
        return null;
      case 'descriptor':
        return {'baseUrl': 'http://127.0.0.1:$port', 'token': _token};
      case 'status':
        return {'phase': 'ready'};
    }
    return null;
  });
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  HttpOverrides.global = null; // allow real loopback HTTP in this host test
  late SlowServerProcess server;
  late BunnyClient client;

  setUpAll(() async {
    server = SlowServerProcess(token: _token);
    await server.start();
    await _installRuntimeChannel(server.port);
    client = BunnyClient();
    await client.connect();
  });

  tearDownAll(() async {
    client.close();
    await server.stop();
  });

  test('fast baseline real client call n=5', () async {
    await server.configure(defaults: {
      'state': {'delayMs': 0},
    });
    final samples = <Map<String, Object?>>[];
    for (var i = 0; i < 5; i++) {
      final sw = Stopwatch()..start();
      final result = await client.call('state').timeout(const Duration(seconds: 12));
      sw.stop();
      expect(result['preview'], isTrue);
      final outerSw = Stopwatch()..start();
      final outer = await client.call('state').timeout(const Duration(seconds: 12));
      outerSw.stop();
      expect(outer['preview'], isTrue);
      samples.add({
        'round': i,
        'directMs': sw.elapsedMicroseconds / 1000,
        'outerMs': outerSw.elapsedMicroseconds / 1000,
      });
    }
    final stats = await server.stats();
    expect(stats['requests'], hasLength(10));
    expect(stats['peakInflight'], 1);
    v17Emit('client_fast_baseline', {
      'samples': samples,
      'serverPeakInflight': stats['peakInflight'],
      'serverTotal': 10,
      'allCompleted': (stats['requests'] as List).every((r) => (r as Map)['completed'] == true),
    });
  }, timeout: const Timeout(Duration(seconds: 60)));

  test('segmented body within 10s succeeds and mid-body disconnect does not retry', () async {
    await server.configure(rules: {
      'files': [
        {
          'delayMs': 0,
          'bodyChunks': [
            {'data': '{"ok":', 'delayMs': 300},
            {'data': 'true,', 'delayMs': 300},
            {'data': '\"action\":', 'delayMs': 300},
            {'data': '\"files\"}', 'delayMs': 300},
          ],
        },
      ],
      'task': [
        {'delayMs': 0, 'bodyDelayMs': 0, 'bodyChunks': ['{"task":', '{"id":"t1"}', ',"partial":', {'data': '', 'disconnect': true, 'delayMs': 50}]},
      ],
      'state': [{'delayMs': 0}],
    });
    final sw = Stopwatch()..start();
    final segmented = await client.call('files').timeout(const Duration(seconds: 12));
    sw.stop();
    expect(segmented['ok'], isTrue);
    expect(segmented['action'], 'files');

    final disconnectSw = Stopwatch()..start();
    Object? failed;
    try {
      await client.call('task').timeout(const Duration(seconds: 12));
    } catch (e) {
      failed = e;
    }
    disconnectSw.stop();
    expect(failed, isNotNull);
    await Future<void>.delayed(const Duration(milliseconds: 150));
    var stats = await server.stats();
    final taskRequests = (stats['requests'] as List).where((r) => (r as Map)['action'] == 'task').length;
    expect(taskRequests, 1, reason: 'no automatic retry after disconnect');
    final failedRecord = (stats['requests'] as List).where((r) => (r as Map)['action'] == 'task').single as Map;
    expect(failedRecord['aborted'], isTrue);

    final recovered = await client.call('state').timeout(const Duration(seconds: 12));
    expect(recovered['preview'], isTrue);
    stats = await server.stats();
    v17Emit('client_segmented_disconnect_recovery', {
      'segmentedMs': sw.elapsedMilliseconds,
      'disconnectMs': disconnectSw.elapsedMilliseconds,
      'disconnectError': '${failed.runtimeType}',
      'taskRequestCount': taskRequests,
      'taskAborted': failedRecord['aborted'],
      'recoveredState': recovered['preview'] == true,
      'peakInflight': stats['peakInflight'],
      'totalRequests': (stats['requests'] as List).length,
    });
  }, timeout: const Timeout(Duration(seconds: 60)));

  test('real 12s/60s/10s boundary matrix', () async {
    if (Platform.environment['BUNNY_V17_LONG'] != '1') {
      v17Emit('client_matrix_skipped', {'reason': 'set BUNNY_V17_LONG=1 for 60s/45s matrix'});
      return;
    }
    await server.configure(rules: {
      // Direct client calls without an outer timeout.
      'state': [{'delayMs': 0}],
      'progress': [{'delayMs': 11900}],
      'task/inbox': [{'delayMs': 12100}],
      'tasks': [{'delayMs': 17000}],
      'history': [{'delayMs': 45000}],
      'diagnostics': [{'delayMs': 61000}], // exceeds 60s response-header timeout
      'task': [{'delayMs': 0, 'bodyDelayMs': 11000}], // exceeds 10s body timeout
      'files': [{'delayMs': 0, 'bodyChunks': [
        {'data': '{"ok":', 'delayMs': 1200},
        {'data': 'true,', 'delayMs': 1200},
        {'data': '\"segmented\":', 'delayMs': 1200},
        {'data': 'true}', 'delayMs': 1200},
      ]}],
      // Outer 12s timeout calls.
      'widgets': [{'delayMs': 0}],
      'notes': [{'delayMs': 11900}],
      'spaces': [{'delayMs': 12100}],
      'schedules': [{'delayMs': 17000}],
      'review': [{'delayMs': 45000}],
      // Write routes: outer timeout must never trigger an automatic resend.
      'send': [{'delayMs': 12100}],
      'task/answer': [{'delayMs': 12100}],
      'task/permission': [{'delayMs': 12100}],
    });
    final base = _Wall.now();
    final results = <String, Map<String, Object?>>{};
    final futures = <Future<void>>[];

    void launchDirect(String action) {
      futures.add(() async {
        final start = _Wall.now() - base;
        final sw = Stopwatch()..start();
        Object? error;
        Object? value;
        try {
          value = await client.call(action);
        } catch (e) {
          error = e;
        }
        sw.stop();
        results['direct:$action'] = {
          'kind': 'direct',
          'action': action,
          'startMs': start,
          'elapsedMs': sw.elapsedMicroseconds / 1000,
          'completedAtMs': _Wall.now() - base,
          'error': error == null ? null : '${error.runtimeType}',
          'ok': error == null,
          if (error == null && value is Map<String, dynamic>) 'preview': value['preview'],
        };
      }());
    }

    void launchOuter(String action, {BunnyData? body, bool write = false}) {
      futures.add(() async {
        final start = _Wall.now() - base;
        final sw = Stopwatch()..start();
        Object? outerError;
        Object? value;
        final underlying = client.call(action, body);
        var underlyingDone = false;
        final underlyingWatch = Stopwatch()..start();
        Object? underlyingError;
        unawaited(underlying.then((_) {
          underlyingDone = true;
        }, onError: (_) {
          underlyingDone = true;
          underlyingError = 'error';
        }));
        try {
          value = await underlying.timeout(const Duration(seconds: 12));
        } catch (e) {
          outerError = e;
        }
        sw.stop();
        final timeoutAt = _Wall.now() - base;
        // Wait for the underlying call to settle to measure late completion.
        while (!underlyingDone && underlyingWatch.elapsed < const Duration(seconds: 80)) {
          await Future<void>.delayed(const Duration(milliseconds: 50));
        }
        results['outer:$action'] = {
          'kind': 'outer12s',
          'action': action,
          'writeRoute': write,
          'startMs': start,
          'elapsedMs': sw.elapsedMicroseconds / 1000,
          'timeoutAtMs': timeoutAt,
          'error': outerError == null ? null : '${outerError.runtimeType}',
          'ok': outerError == null,
          'underlyingDone': underlyingDone,
          'underlyingSettledAtMs': _Wall.now() - base,
          'underlyingAfterOuterMs': (_Wall.now() - base) - timeoutAt,
          'underlyingError': underlyingError,
          if (outerError == null && value is Map<String, dynamic>) 'preview': value['preview'],
        };
      }());
    }

    for (final action in ['state', 'progress', 'task/inbox', 'tasks', 'history', 'diagnostics', 'task', 'files']) {
      launchDirect(action);
    }
    launchOuter('widgets');
    launchOuter('notes');
    launchOuter('spaces');
    launchOuter('schedules');
    launchOuter('review');
    launchOuter('send', body: {'text': 'synthetic'}, write: true);
    launchOuter('task/answer', body: {'requestId': 'req-1', 'text': 'synthetic'}, write: true);
    launchOuter('task/permission', body: {'requestId': 'req-1', 'decision': 'allow'}, write: true);

    await Future.wait(futures);
    await Future<void>.delayed(const Duration(milliseconds: 1500));
    final stats = await server.stats();
    final requests = (stats['requests'] as List).cast<Map<String, dynamic>>();
    final countByAction = <String, int>{};
    for (final r in requests) {
      countByAction[r['action'] as String] = (countByAction[r['action'] as String] ?? 0) + 1;
    }
    for (final action in ['send', 'task/answer', 'task/permission']) {
      expect(countByAction[action], 1, reason: 'no auto resend for $action');
    }
    // Verify server-observed header/end timing for each request.
    final serverByAction = <String, Map<String, dynamic>>{};
    for (final r in requests) {
      serverByAction[r['action'] as String] = r;
    }
    final checks = <String, Map<String, Object?>>{};
    for (final entry in results.entries) {
      final action = entry.value['action'] as String;
      final srv = serverByAction[action];
      checks[entry.key] = {
        ...entry.value,
        'serverStartedAtMs': srv?['startedAt'],
        'serverHeaderAtMs': srv?['headerAt'],
        'serverBodyAtMs': srv?['bodyAt'],
        'serverEndedAtMs': srv?['endedAt'],
        'serverCompleted': srv?['completed'],
        'serverAborted': srv?['aborted'],
        'serverRequests': countByAction[action],
        'serverBytesSent': srv?['bytesSent'],
      };
    }
    v17Emit('client_timeout_matrix', {
      'wallBase': base,
      'entries': checks,
      'serverPeakInflight': stats['peakInflight'],
      'serverTotal': requests.length,
      'writeActionCounts': {
        'send': countByAction['send'],
        'task/answer': countByAction['task/answer'],
        'task/permission': countByAction['task/permission'],
      },
      'lateUiWrites': 0,
      'lateUiWritesNote': 'direct BunnyClient has no UI; late completion recorded above',
    });

    // Core assertions (boundary discrimination).
    expect((results['outer:widgets']!['ok']), isTrue);
    expect((results['outer:notes']!['ok']), isTrue);
    for (final action in ['spaces', 'schedules', 'review']) {
      expect(results['outer:$action']!['ok'], isFalse, reason: '$action should hit 12s outer timeout');
      expect(results['outer:$action']!['error'], 'TimeoutException');
      expect(results['outer:$action']!['underlyingDone'], isTrue);
    }
    expect(results['direct:history']!['ok'], isTrue, reason: '45s header succeeds under 60s client limit');
    expect(results['direct:diagnostics']!['ok'], isFalse);
    expect(results['direct:diagnostics']!['error'], 'TimeoutException');
    expect((results['direct:diagnostics']!['elapsedMs'] as num), closeTo(60000, 2500));
    expect(results['direct:task']!['ok'], isFalse, reason: '11s body exceeds 10s body limit');
    expect(results['direct:task']!['error'], 'TimeoutException');
    expect((results['direct:task']!['elapsedMs'] as num), closeTo(10000, 2500));
    expect(results['direct:files']!['ok'], isTrue);
  }, timeout: const Timeout(Duration(minutes: 4)));
}

class _Wall {
  static int now() => DateTime.now().millisecondsSinceEpoch;
}

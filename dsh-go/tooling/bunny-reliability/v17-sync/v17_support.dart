// SPDX-License-Identifier: AGPL-3.0-only
// Shared fixtures for V17 phase 1/2. Synthetic data only; no external network.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:dsh_app/bunny/bunny_home.dart';

import '../../../app/test/bots/bunny_test_support.dart';

void v17Emit(String type, Map<String, Object?> data) {
  stdout.writeln('V17_JSON ${jsonEncode({'type': type, ...data})}');
}

class SlowServerProcess {
  SlowServerProcess({this.token = 'abababababababababababababababababababababababababababababababab'});
  final String token;
  late Process _process;
  late int port;
  final _control = HttpClient()..findProxy = (_) => 'DIRECT';
  final _stderr = StringBuffer();

  static String resolveScript() {
    final env = Platform.environment['BUNNY_V17_SERVER'];
    if (env != null && env.isNotEmpty) return env;
    for (final candidate in [
      '../tooling/bunny-reliability/v17-sync/slow_server.mjs',
      'dsh-go/tooling/bunny-reliability/v17-sync/slow_server.mjs',
    ]) {
      if (File(candidate).existsSync()) return File(candidate).absolute.path;
    }
    throw StateError('slow_server.mjs not found; set BUNNY_V17_SERVER');
  }

  Future<void> start() async {
    _process = await Process.start(
      Platform.environment['BUNNY_V17_NODE'] ?? 'node',
      [resolveScript(), '--port', '0', '--token', token],
      workingDirectory: Directory.current.path,
    );
    _process.stderr.transform(utf8.decoder).listen(_stderr.write);
    final first = Completer<String>();
    _process.stdout.transform(utf8.decoder).transform(const LineSplitter()).listen((line) {
      if (!first.isCompleted && line.trim().startsWith('{')) first.complete(line);
    });
    _process.exitCode.then((code) {
      if (!first.isCompleted) first.completeError(StateError('server exited $code: $_stderr'));
    });
    final info = jsonDecode(await first.future.timeout(const Duration(seconds: 15))) as Map<String, dynamic>;
    port = info['port'] as int;
  }

  Future<Map<String, dynamic>> _call(String method, String path, [Object? body]) async {
    final request = await _control.openUrl(method, Uri.parse('http://127.0.0.1:$port$path'));
    request.followRedirects = false;
    if (body != null) {
      request.headers.contentType = ContentType.json;
      request.add(utf8.encode(jsonEncode(body)));
    }
    final response = await request.close();
    final text = await response.transform(utf8.decoder).join();
    return jsonDecode(text) as Map<String, dynamic>;
  }

  Future<void> configure({Map<String, Object?>? rules, Map<String, Object?>? defaults, bool reset = true}) async {
    await _call('POST', '/__config', {
      if (reset) 'reset': true,
      if (rules != null) 'rules': rules,
      if (defaults != null) 'defaults': defaults,
    });
  }

  Future<Map<String, dynamic>> stats() => _call('GET', '/__stats');

  Future<void> reset() async {
    await _call('POST', '/__reset');
  }

  Future<void> stop() async {
    _process.kill();
    await _process.exitCode.timeout(const Duration(seconds: 3), onTimeout: () => -1);
    _control.close(force: true);
  }
}

typedef V17CallRecord = ({String action, BunnyData? body, DateTime at, Completer<BunnyData>? deferred});

/// Real BunnyHome client seam: queued actions return test-controlled Futures.
class ControlledBunnyClient extends FakeBunnyClient {
  ControlledBunnyClient({required this.now});
  final DateTime Function() now;
  final Map<String, List<Completer<BunnyData>>> _queues = {};
  final List<V17CallRecord> started = [];
  final List<({String action, DateTime at, bool ok})> ended = [];
  bool failAll = false;

  Completer<BunnyData> defer(String action) {
    final c = Completer<BunnyData>();
    _queues.putIfAbsent(action, () => []).add(c);
    return c;
  }

  @override
  Future<BunnyData> call(String action, [BunnyData? body]) async {
    final at = now();
    final queue = _queues[action];
    if (failAll && !['state', 'progress', 'task/inbox'].contains(action)) {
      started.add((action: action, body: body, at: at, deferred: null));
      ended.add((action: action, at: at, ok: false));
      throw StateError('fail:$action');
    }
    if (queue != null && queue.isNotEmpty) {
      final c = queue.removeAt(0);
      started.add((action: action, body: body, at: at, deferred: c));
      try {
        final result = await c.future;
        ended.add((action: action, at: now(), ok: true));
        return result;
      } catch (_) {
        ended.add((action: action, at: now(), ok: false));
        rethrow;
      }
    }
    started.add((action: action, body: body, at: at, deferred: null));
    try {
      final result = await super.call(action, body);
      ended.add((action: action, at: now(), ok: true));
      return result;
    } catch (_) {
      ended.add((action: action, at: now(), ok: false));
      rethrow;
    }
  }
}

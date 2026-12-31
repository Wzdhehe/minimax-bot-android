// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';

typedef DuplexData = Map<String, dynamic>;
typedef DuplexCall = Future<DuplexData> Function(
  String path, [
  DuplexData? body,
]);
typedef DuplexNative = Future<DuplexData> Function(
  String method,
  DuplexData payload,
);

/// Create once for a user-started omni session. Native owns the authenticated
/// socket and device grants. Never forward raw media or model-provided scope.
class BunnyDuplex {
  BunnyDuplex({required this.call, required this.native});
  final DuplexCall call;
  final DuplexNative native;
  String? _key;
  bool _started = false, _closed = false;

  Future<void> start({bool navigation = false}) async {
    if (_started || _closed) throw StateError('expired');
    _started = true;
    final data = await call('duplex', {'op': 'start', 'navigation': navigation});
    final key = data['key'] as String;
    if (_closed) {
      await call('duplex', {'op': 'close', 'key': key});
      return;
    }
    _key = key;
    unawaited(_pump(key));
  }

  Future<void> _pump(String key) async {
    try {
      while (_key == key) {
        final item = await call('duplex', {'op': 'poll', 'key': key});
        if (_key != key || item['closed'] == true) break;
        // A pending approval must not block FC receipts, progress, or stop.
        if (item['id'] != null) unawaited(_serve(key, item));
      }
    } catch (_) {
      // A failed poll has unknown delivery status. Never replay it.
    } finally {
      if (_key == key) await _shutdown();
    }
  }

  Future<void> _serve(String key, DuplexData item) async {
    DuplexData answer;
    try {
      final payload = Map<String, dynamic>.from(item['payload'] as Map);
      answer = await native(item['method'] as String, payload);
    } catch (_) {
      answer = {'failed': true};
    }
    if (_key != key) return;
    try {
      await call('duplex', {
        ...answer,
        'op': 'answer',
        'key': key,
        'id': item['id'],
      });
    } catch (_) {
      if (_key == key) await _shutdown();
    }
  }

  Future<void> _shutdown() async {
    try {
      await stop();
    } catch (_) {
      // Local emergency stop already dispatched. The bridge may be gone.
    }
  }

  /// Supply the scope captured at event creation and a current native screen
  /// stamp for FC and local confirmation. Progress comes from scoped tasks.
  Future<DuplexData> forward(String op, DuplexData envelope) async {
    final key = _key;
    if (key == null || !const {'event', 'progress', 'confirm'}.contains(op)) {
      return {'closed': true};
    }
    final screen = envelope['screen'];
    if (screen is Map && (screen['protected'] == true || screen['blocked'] == true)) {
      // A revocation is not a model event. Drop the entire payload, including any
      // pending tool data. The native attempt and Node key isolate late events.
      await _end(revoked: true);
      return {'closed': true};
    }
    if (op == 'event') {
      final event = envelope['event'] as Map;
      if (!const {
        'response.tool_call.done',
        'response.spoken.delta',
        'response.unit.committed',
        'session.closed',
        'error',
      }.contains(event['type'])) {
        return {};
      }
      envelope = {
        ...envelope,
        'event': {
          for (final k in [
            'type',
            'call',
            'error',
            'tool_call_id',
            'reason',
            'code',
            'kv_cache_length',
            'usage',
          ])
            if (event.containsKey(k)) k: event[k],
          if (event['steps'] is List)
            'steps': [
              for (final step in event['steps'] as List)
                if (step is Map && step['kind'] == 'text')
                  {'kind': 'text', 'text': step['text']},
            ],
        },
      };
    }
    try {
      final result = await call('duplex', {
        for (final k in [
          'sessionId',
          'runId',
          'event',
          'text',
          'observation',
          'screen',
          'allowed',
        ])
          if (envelope.containsKey(k)) k: envelope[k],
        'op': op,
        'key': key,
      });
      if (result['closed'] == true && _key == key) await _shutdown();
      return result;
    } catch (_) {
      if (_key == key) await _shutdown();
      rethrow;
    }
  }

  /// Invoke Main immediately. No model or Node acknowledgement is needed.
  Future<void> stop() => _end(revoked: false);

  Future<void> _end({required bool revoked}) async {
    if (_closed) return;
    _closed = true;
    final key = _key;
    _key = null;
    await Future.wait([
      Future.sync(() => native('emergencyStop', {})),
      if (key != null) call('duplex', {'op': revoked ? 'revoked' : 'close', 'key': key}),
    ]);
  }
}

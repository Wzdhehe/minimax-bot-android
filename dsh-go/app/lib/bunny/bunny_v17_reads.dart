// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';
import 'dart:convert';
import 'dart:io';

typedef BunnyReadData = Map<String, dynamic>;

// These routes accept flat, scalar read arguments. Never put a credential,
// payload of a mutation, or a result in a process-wide cache.
String bunnyReadKey(String action, BunnyReadData? body) {
  if (body == null) return action;
  final fields = body.keys.toList()..sort();
  return jsonEncode([
    action,
    {for (final field in fields) field: body[field]},
  ]);
}

/// Each HTTP client is exclusively leased to one request until the body ends.
/// Healthy keep-alive connections can serve another read. A forced close never
/// reaches another read, an upload or a mutation.
class BunnyReadTransport {
  final _pool = <HttpClient>[];
  final _pending = <String, _Lease>{};
  int epoch = 0;

  Future<BunnyReadData> run(
    String action,
    BunnyReadData? body,
    Duration remaining,
    Future<BunnyReadData> Function(HttpClient) work,
  ) {
    if (remaining <= Duration.zero) return Future.error(TimeoutException("Bunny read"));
    final key = bunnyReadKey(action, body);
    final found = _pending[key];
    if (found != null) return found.result.future;
    final http = _pool.isEmpty
        ? (HttpClient()
            ..connectionTimeout = const Duration(seconds: 10)
            ..findProxy = (_) => 'DIRECT')
        : _pool.removeLast();
    final lease = _pending[key] = _Lease(http);
    lease.timer = Timer(remaining, () {
      _pending.remove(key);
      lease.abort(TimeoutException('Bunny read'));
    });
    Future.sync(() => work(http)).then(
      (data) {
        if (lease.result.isCompleted) return;
        lease.timer.cancel();
        _pending.remove(key);
        if (_pool.length < 4) {
          _pool.add(http);
        } else {
          http.close();
        }
        lease.result.complete(data);
      },
      onError: (Object e, StackTrace stack) {
        if (lease.result.isCompleted) return;
        _pending.remove(key);
        lease.abort(e, stack);
      },
    );
    return lease.result.future;
  }

  void reset() {
    epoch++;
    for (final lease in _pending.values) {
      lease.abort(const HttpException('Read superseded'));
    }
    _pending.clear();
    for (final http in _pool) {
      http.close(force: true);
    }
    _pool.clear();
  }
}

class _Lease {
  _Lease(this.http);
  final HttpClient http;
  late final Timer timer;
  final result = Completer<BunnyReadData>();
  void abort(Object error, [StackTrace? stack]) {
    timer.cancel();
    http.close(force: true);
    result.completeError(error, stack);
  }
}

class BunnyReadCooling implements Exception {
  const BunnyReadCooling();
}

/// A legacy callback exposes only a Future. Quarantine a timed-out result
/// until the original settles; never deliver it to a subsequent wake. After
/// one minute allow a fresh probe even if the host never completes.
class BunnyReadGate {
  final _pending = <Object, _Pending>{};

  Future<BunnyReadData> read(Object key, Future<BunnyReadData> Function() start) {
    final prior = _pending[key];
    if (prior != null) {
      if (prior.result.isCompleted) return Future.error(const BunnyReadCooling());
      return prior.result.future;
    }
    final pending = _pending[key] = _Pending();
    void remove() {
      pending.timer.cancel();
      if (identical(_pending[key], pending)) _pending.remove(key);
    }

    pending.timer = Timer(const Duration(seconds: 12), () {
      pending.timer = Timer(const Duration(minutes: 1), remove);
      pending.result.completeError(TimeoutException('Bunny host read'));
    });
    Future.sync(start).then(
      (data) {
        remove();
        if (!pending.result.isCompleted) pending.result.complete(data);
      },
      onError: (Object e, StackTrace stack) {
        remove();
        if (!pending.result.isCompleted) pending.result.completeError(e, stack);
      },
    );
    return pending.result.future;
  }

  void reset() {
    for (final p in _pending.values) {
      p.timer.cancel();
      if (!p.result.isCompleted) p.result.completeError(const HttpException('Stale read'));
    }
    _pending.clear();
  }
}

class _Pending {
  final result = Completer<BunnyReadData>();
  late Timer timer;
}

bool bunnyRetryableRead(Object? error) =>
    error is TimeoutException || error is IOException || error is BunnyReadCooling;

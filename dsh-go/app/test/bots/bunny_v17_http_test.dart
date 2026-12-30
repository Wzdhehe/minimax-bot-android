// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';

class _RealHttp extends HttpOverrides {}

void main() {
  final binding = TestWidgetsFlutterBinding.ensureInitialized();
  test('real transport aborts a 15s header wait before manual second read', () async {
    await HttpOverrides.runWithHttpOverrides(() async {
      final server = await ServerSocket.bind(InternetAddress.loopbackIPv4, 0);
      const channel = MethodChannel('minimax/bot-runtime');
      final messenger = binding.defaultBinaryMessenger;
      messenger.setMockMethodCallHandler(
        channel,
        (m) async =>
            m.method == 'descriptor' ? {'token': 'a' * 64, 'baseUrl': 'http://127.0.0.1:${server.port}'} : null,
      );
      final sockets = <Socket>{};
      int peak = 0, reads = 0;
      final timers = <Timer>[];
      server.listen((s) {
        var request = '';
        s.listen(
          (bytes) {
            request += ascii.decode(bytes);
            if (!request.contains('\r\n\r\n')) return;
            request = '';
            sockets.add(s);
            if (sockets.length > peak) peak = sockets.length;
            void respond() {
              if (!sockets.contains(s)) return;
              s.write('HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}');
              unawaited(s.close());
            }

            if (++reads == 1) {
              timers.add(Timer(const Duration(seconds: 15), respond));
            } else {
              respond();
            }
          },
          onDone: () {
            sockets.remove(s);
            s.destroy();
          },
          onError: (Object _) {
            sockets.remove(s);
            s.destroy();
          },
        );
      });
      final c = BunnyClient();
      try {
        await c.connect();
        final clock = Stopwatch()..start();
        await expectLater(c.call('task/inbox').timeout(const Duration(seconds: 12)), throwsA(isA<TimeoutException>()));
        await Future<void>.delayed(const Duration(milliseconds: 100));
        await c.call('task/inbox');
        debugPrint('header peak=$peak reads=$reads recoveryMs=${clock.elapsedMilliseconds}');
        expect(reads, 2);
        expect(peak, 1);
      } finally {
        c.close();
        for (final t in timers) {
          t.cancel();
        }
        for (final s in sockets.toList()) {
          s.destroy();
        }
        await server.close();
        messenger.setMockMethodCallHandler(channel, null);
      }
    }, _RealHttp());
  }, timeout: const Timeout(Duration(minutes: 1)));

  test('body stall expires without interrupting a write; keys and runtime are isolated', () async {
    await HttpOverrides.runWithHttpOverrides(() async {
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      const channel = MethodChannel('minimax/bot-runtime');
      final messenger = binding.defaultBinaryMessenger;
      messenger.setMockMethodCallHandler(
        channel,
        (m) async =>
            m.method == 'descriptor' ? {'token': 'a' * 64, 'baseUrl': 'http://127.0.0.1:${server.port}'} : null,
      );
      final write = Completer<void>(), body = Completer<void>(), late = Completer<void>(), started = Completer<void>();
      int writes = 0, tasks = 0, states = 0;
      server.listen((req) async {
        final text = await utf8.decoder.bind(req).join();
        final response = req.response;
        try {
          switch (req.uri.pathSegments.last) {
            case 'send':
              writes++;
              await write.future;
            case 'progress':
              response.write('{');
              await response.flush();
              await body.future;
              response.write('}');
              await response.close();
              return;
            case 'task':
              tasks++;
              response.write(text);
              await response.close();
              return;
            case 'state':
              if (++states == 1) {
                started.complete();
                await late.future;
              }
          }
          response.write('{}');
          await response.close();
        } on IOException {
          /* a timed out read disconnected */
        }
      });
      final c = BunnyClient();
      try {
        await c.connect();
        final w = c.call('send', {'text': 'sample'});
        final reads = await Future.wait([
          c.call('task', {'sessionId': 'A', 'afterSeq': 3}),
          c.call('task', {'afterSeq': 3, 'sessionId': 'A'}),
          c.call('task', {'sessionId': 'A', 'afterSeq': 4}),
          c.call('task', {'sessionId': 'B', 'afterSeq': 3}),
        ]);
        expect(tasks, 3);
        expect(reads.map((e) => e['sessionId']), ['A', 'A', 'A', 'B']);
        expect(reads[2]['afterSeq'], 4);
        final old = expectLater(c.call('state'), throwsA(isA<HttpException>()));
        await started.future;
        await c.connect();
        await c.call('state');
        late.complete();
        await old;
        await expectLater(c.call('progress'), throwsA(isA<TimeoutException>()));
        body.complete();
        write.complete();
        await w;
        expect(writes, 1);
        expect(states, 2);
      } finally {
        for (final signal in [write, body, late]) {
          if (!signal.isCompleted) signal.complete();
        }
        c.close();
        await server.close(force: true);
        messenger.setMockMethodCallHandler(channel, null);
      }
    }, _RealHttp());
  }, timeout: const Timeout(Duration(minutes: 1)));
  test('runtime changes port after disconnect, next read discovers it without replaying send', () async {
    await HttpOverrides.runWithHttpOverrides(() async {
      final first = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      final next = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      var port = first.port;
      int starts = 0, writes = 0, reads = 0;
      const channel = MethodChannel('minimax/bot-runtime');
      final messenger = binding.defaultBinaryMessenger;
      messenger.setMockMethodCallHandler(channel, (m) async {
        if (m.method == 'start') starts++;
        return m.method == 'descriptor' ? {'token': 'b' * 64, 'baseUrl': 'http://127.0.0.1:$port'} : null;
      });
      void serve(HttpServer server) {
        server.listen((req) async {
          await req.drain<void>();
          if (req.method == 'POST') {
            writes++;
          } else {
            reads++;
          }
          req.response.write('{"ok":true}');
          await req.response.close();
        });
      }

      serve(first);
      serve(next);
      final c = BunnyClient();
      try {
        await c.connect();
        await c.call('send', {'text': 'synthetic'});
        await first.close(force: true);
        port = next.port;
        await expectLater(c.call('progress'), throwsA(isA<IOException>()));
        final clock = Stopwatch()..start();
        expect((await c.call('state'))['ok'], true);
        debugPrint('rediscoveryMs=${clock.elapsedMilliseconds} starts=$starts writes=$writes reads=$reads');
        expect(starts, 2);
        expect(writes, 1);
        expect(reads, 1);
      } finally {
        c.close();
        await next.close(force: true);
        messenger.setMockMethodCallHandler(channel, null);
      }
    }, _RealHttp());
  });
}

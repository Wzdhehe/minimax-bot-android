// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';
import 'dart:convert';

import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';

BunnyData row(int i) => {'id': 'm$i', 'role': 'assistant', 'text': 'line $i', 'files': []};

class Client extends FakeBunnyClient {
  int bytes = 0;
  @override
  Future<BunnyData> call(String action, [BunnyData? body]) async {
    final r = await super.call(action, body);
    if (['progress', 'state', 'task/inbox'].contains(action)) bytes += utf8.encode(jsonEncode(r)).length;
    return r;
  }
}

Future<BunnyHomeState> open(WidgetTester t, Client c) async {
  await t.pumpWidget(bunnyApp(BunnyHome(client: c, settings: await memorySettings())));
  await t.pump();
  await t.pump();
  return t.state(find.byType(BunnyHome));
}

Future<void> refresh(WidgetTester t, BunnyHomeState home) async {
  home.didChangeAppLifecycleState(AppLifecycleState.paused);
  home.didChangeAppLifecycleState(AppLifecycleState.resumed);
  await t.pump();
  await t.pump();
}

void main() {
  testWidgets('scope change with reused session and IDs drops stale prefix only locally', (t) async {
    final c = Client();
    c.state.addAll({
      'mainSessionId': 'main',
      'historyScope': 'one',
      'messages': [row(0), row(1)],
      'nextCursor': 'old',
    });
    final h = await open(t, c);
    h.draft.text = 'keep';
    await refresh(t, h);
    expect(h.draft.text, 'keep');
    c.state.addAll({
      'historyScope': 'two',
      'messages': [row(1)],
      'nextCursor': 'new',
    });
    await refresh(t, h);
    expect(h.messages.map((m) => m['id']), ['m1']);
    expect(h.nextCursor, 'new');
    expect(h.draft.text, isEmpty);
  });
  testWidgets('same tail retains identity and changed nested data updates', (t) async {
    final c = Client();
    c.state['messages'] = List.generate(30, row);
    final h = await open(t, c);
    final before = h.messages;
    await refresh(t, h);
    expect(identical(h.messages, before), isTrue);
    c.state['messages'][2]['steering'] = [
      {'status': 'withdrawn'},
    ];
    await refresh(t, h);
    expect(h.messages[2]['steering'][0]['status'], 'withdrawn');
  });
  testWidgets('locate refuses mismatched cursor echo without splicing', (t) async {
    final c = Client();
    c.state.addAll({
      'messages': [row(3)],
      'nextCursor': 'page3',
    });
    c.handler = (name, body) async => name == 'history'
        ? {
            '__handled__': true,
            'before': 'page2',
            'messages': [row(1)],
            'nextCursor': 'page1',
          }
        : {};
    final h = await open(t, c);
    h.locateMessage('m1');
    for (int i = 0; i < 8; i++) {
      await t.pump(const Duration(milliseconds: 50));
    }
    expect(h.nextCursor, 'page3');
    expect(h.messages.length, 1);
  });
  testWidgets('five increasing progress snapshots converge', (t) async {
    final c = Client();
    c.state['messages'] = List.generate(90, row);
    c.state['active'] = {'id': 'r', 'read': true, 'progress': 0};
    final h = await open(t, c);
    final original = h.messages;
    c.calls.clear();
    c.bytes = 0;
    for (int i = 1; i <= 5; i++) {
      c.state['active']['progress'] = i;
      await t.pump(const Duration(milliseconds: 355));
      await t.pump();
    }
    int calls(String name) => c.calls.where((e) => e.$1 == name).length;
    print(
      'v16 state=${calls("state")} progress=${calls("progress")} inbox=${calls("task/inbox")} bytes=${c.bytes} reused=${identical(original, h.messages)}',
    );
    expect(calls('progress'), 5);
    expect(calls('task/inbox'), 0);
    c.state.addAll({
      'active': null,
      'terminal': 'completed',
      'messages': [...c.state['messages'], row(90)],
    });
    await t.pump(const Duration(milliseconds: 750));
    await t.pump();
    expect(h.waiting, isFalse);
    expect(h.messages.last['id'], 'm90');
  });
  testWidgets('partial correction keeps omitted rows and loaded cursor', (t) async {
    final c = Client();
    c.state.addAll({'messages': List.generate(1000, row), 'nextCursor': 'older'});
    final h = await open(t, c);
    final original = h.messages;
    for (var i = 0; i < 5; i++) {
      c.state['messages'] = List.generate(30, (j) => row(971 + i + j));
      await refresh(t, h);
      expect(h.messages, same(original));
      expect(h.messages.length, 1001 + i);
    }
    c.state['messages'] = [
      row(1001),
      {...row(1003), 'text': 'corrected'},
      row(1004),
    ];
    await refresh(t, h);
    expect(h.messages.length, 1005);
    expect(h.messages[1003]['text'], 'corrected');
    expect(h.nextCursor, 'older');
    c.state['messages'] = [];
    await refresh(t, h);
    expect(h.messages.length, 1005);
  });
  testWidgets('epoch rotates during locate, same profile keeps draft', (t) async {
    final c = Client();
    c.state.addAll({
      'mainSessionId': 'main',
      'historyScope': 'one',
      'historyEpoch': 'a',
      'messages': [row(3)],
      'nextCursor': 'p',
    });
    final page = Completer<BunnyData>();
    c.handler = (name, body) async => name == 'history' ? await page.future : {};
    final h = await open(t, c);
    h.draft.text = 'keep';
    h.locateMessage('m1');
    await t.pump();
    await t.pump();
    expect(c.calls.any((e) => e.$1 == 'history'), isTrue);
    c.state['historyEpoch'] = 'b';
    await refresh(t, h);
    page.complete({
      '__handled__': true,
      'messages': [row(1)],
      'historyEpoch': 'a',
    });
    await t.pump();
    await t.pump();
    expect(h.messages.length, 1);
    expect(h.draft.text, 'keep');
  });
  testWidgets('late inbox cannot roll owner back', (t) async {
    final c = Client();
    c.state.addAll({
      'mainSessionId': 'main',
      'historyScope': 'one',
      'messages': [row(1)],
    });
    final inbox = Completer<BunnyData>();
    c.handler = (name, body) async => name == 'task/inbox' ? await inbox.future : {};
    final h = await open(t, c);
    c.state.addAll({
      'historyScope': 'two',
      'messages': [row(2)],
    });
    await refresh(t, h);
    h.draft.text = 'two';
    c.handler = null;
    inbox.complete({'__handled__': true, 'historyScope': 'one', 'mainSessionId': 'main', 'requests': []});
    await t.pump();
    await t.pump();
    expect(h.messages.single['id'], 'm2');
    expect(h.draft.text, 'two');
  });
  testWidgets('new inbox owner invalidates suspended state even with reused IDs', (t) async {
    final c = Client();
    c.state.addAll({
      'mainSessionId': 'main',
      'historyScope': 'one',
      'messages': [row(1)],
    });
    final h = await open(t, c);
    final gate = Completer<BunnyData>();
    final stale = {...c.state, '__handled__': true};
    var reads = 0;
    c.handler = (name, body) async {
      if (name == 'state' && ++reads == 1) return gate.future;
      return {};
    };
    c.state['inbox']['historyScope'] = 'two';
    c.state.addAll({
      'historyScope': 'two',
      'messages': [
        {...row(1), 'text': 'new'},
      ],
    });
    await refresh(t, h);
    expect(reads, 2);
    expect(h.messages.single['text'], 'new');
    gate.complete(stale);
    await t.pump();
    await t.pump();
    expect(h.messages.single['text'], 'new');
    expect(h.ready, isTrue);
  });
  testWidgets('opaque cursor retry and filtered page then midnight append', (t) async {
    final c = Client();
    final midnight = DateTime(2026, 2, 5).millisecondsSinceEpoch;
    final last = {...row(8), 'createdAtMs': midnight - 1000};
    c.state.addAll({
      'messages': [last],
      'nextCursor': 'z',
    });
    final calls = <String>[];
    c.handler = (name, body) async {
      if (name != 'history') return {};
      final key = body!['before'] as String;
      calls.add(key);
      return {
        '__handled__': true,
        'before': key,
        'messages': key == 'z' ? [] : [row(2)],
        'nextCursor': calls.length == 1
            ? 'z'
            : key == 'z'
            ? 'b'
            : null,
      };
    };
    final h = await open(t, c);
    h.locateMessage('m2');
    for (var i = 0; i < 10; i++) {
      await t.pump(const Duration(milliseconds: 50));
    }
    expect(calls, ['z', 'z', 'b']);
    expect(h.messages.first['id'], 'm2');
    final before = h.messages;
    c.state['messages'] = [
      last,
      {...row(10), 'createdAtMs': midnight + 1000},
    ];
    await refresh(t, h);
    expect(h.messages, same(before));
    expect(h.messages.map((r) => r['id']), ['m2', 'm8', 'm10']);
    expect(h.nextCursor, isNull);
    expect(find.byKey(const Key('bunny.time.m10')), findsOneWidget);
  });
  testWidgets('a still draining turn cannot re-enable guidance for another profile', (t) async {
    final c = Client();
    c.state.addAll({
      'mainSessionId': 'main',
      'historyScope': 'one',
      'historyEpoch': 'a',
      'active': {'id': 'r', 'read': true, 'sessionId': 'main', 'canSteer': true, 'historyEpoch': 'a'},
    });
    final h = await open(t, c);
    h.draft.text = 'first';
    await t.pump();
    expect(find.byKey(const Key('bunny.steer')), findsOneWidget);
    c.state.addAll({'historyScope': 'two', 'historyEpoch': 'b'});
    await refresh(t, h);
    h.draft.text = 'second';
    await t.pump(const Duration(milliseconds: 355));
    await t.pump();
    expect(find.byKey(const Key('bunny.steer')), findsNothing);
    expect(h.draft.text, 'second');
    expect(h.waiting, isTrue);
  });
}

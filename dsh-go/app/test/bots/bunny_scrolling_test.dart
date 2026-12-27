// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:collection';
import 'dart:io';

import 'package:dsh_app/bunny/bunny_browser.dart';
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/bunny_markdown.dart';
import 'package:gpt_markdown/gpt_markdown.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';

typedef RowData = Map<String, dynamic>;

class _Measured extends ListBase<RowData> {
  _Measured(this.data);
  final List<RowData> data;
  int reads = 0;
  @override
  int get length => data.length;
  @override
  set length(int n) => data.length = n;
  @override
  RowData operator [](int i) {
    reads++;
    return data[i];
  }

  @override
  void operator []=(int i, RowData v) => data[i] = v;
}

RowData _message(int i) => {
  'id': 'sample-$i',
  'role': i % 3 == 0 ? 'user' : 'assistant',
  'createdAtMs': 1700000000000 + i * 30000,
  'text': switch (i % 12) {
    1 => '## Detail\n\n${'**long** sample ' * 80}',
    2 => '```dart\nvoid main() {}\n```',
    4 => '| A | B |\n|---|---|\n| 1 | 2 |',
    5 => r'> result $x^2$',
    _ => 'sample $i',
  },
  if (i % 12 == 3) ...{
    'file': 'sample.png',
    'fileKind': 'local',
    'fileThumb': 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  },
  if (i % 12 == 7)
    'ask': {
      'status': 'answered',
      'permission': {'requestId': 'p$i', 'decision': 'allow'},
    },
};

void registerChat(int n) {
  testWidgets('mixed chat $n', (t) async {
    final c = FakeBunnyClient();
    c.state['messages'] = List.generate(n, _message);
    final app = bunnyApp(BunnyHome(client: c, settings: await memorySettings()));
    final old = debugOnRebuildDirtyWidget;
    int homes = 0, bubbles = 0, markdown = 0;
    bool bubble(Widget w) =>
        w.key is ValueKey<String> && (w.key! as ValueKey<String>).value.startsWith('bunny.bubble.sample-');
    debugOnRebuildDirtyWidget = (e, b) {
      if (e.widget is BunnyHome) homes++;
      if (bubble(e.widget)) bubbles++;
      if (e.widget is GptMarkdown) markdown++;
      old?.call(e, b);
    };
    try {
      final rss = ProcessInfo.currentRss;
      final sw = Stopwatch()..start();
      await t.pumpWidget(app);
      await t.pumpAndSettle();
      final cold = sw.elapsedMilliseconds;
      final home = find.byType(BunnyHome);
      final dynamic state = t.state(home);
      final measured = _Measured(state.messages as List<RowData>);
      expect(measured.length, n);
      state.messages = measured;
      Future<void> rebuild() async {
        t.element(home).markNeedsBuild();
        await t.pump();
      }

      expect(markdown, greaterThan(0));
      await rebuild();
      measured.reads = 0;
      markdown = 0;
      for (int j = 0; j < 5; j++) {
        await rebuild();
      }
      final reads = measured.reads;
      final repeated = markdown;
      int mounted() => find.byWidgetPredicate(bubble, skipOffstage: false).evaluate().length;
      final start = mounted();
      homes = bubbles = markdown = 0;
      const center = Offset(400, 270);
      await t.dragFrom(center, const Offset(0, 70));
      for (final dy in [220.0, 220.0, -110.0]) {
        await t.flingFrom(center, Offset(0, dy), 4500);
        for (int j = 0; j < 12; j++) {
          await t.pump(const Duration(milliseconds: 16));
        }
      }
      final end = mounted();
      debugPrint(
        'CHAT pid=$pid n=$n coldMs=$cold reads5=$reads md5=$repeated dragHome=$homes bubbles=$bubbles md=$markdown mounted=$start/$end rssDeltaKiB=${(ProcessInfo.currentRss - rss) ~/ 1024}',
      );
      expect(start, inInclusiveRange(1, 40));
      expect(end, inInclusiveRange(1, 40));
      expect((state.scroll as ScrollController).offset, greaterThan(0));
      await t.tap(find.byKey(const Key('bunny.jumpBottom')));
      await t.pumpAndSettle();
      expect((state.scroll as ScrollController).offset, 0);
      expect(reads, 0);
      expect(repeated, 0);
      expect(homes, 0);
    } finally {
      debugOnRebuildDirtyWidget = old;
      await t.pumpWidget(const SizedBox());
    }
  });
}

void main() {
  for (final n in [100, 1000, 5000, 10000]) {
    registerChat(n);
  }
  testWidgets('stream updates the draft alone and respects a reader away from the tail', (t) async {
    final client = FakeBunnyClient();
    client.state['messages'] = List.generate(100, _message);
    Map<String, dynamic> active(String text) => {'id': 'run', 'read': true, 'progress': 0, 'widgetDraft': text};
    client.state['active'] = active('draft one');
    await t.pumpWidget(bunnyApp(BunnyHome(client: client, settings: await memorySettings())));
    await t.pump();
    await t.pump();
    expect(find.text('draft one'), findsOneWidget);
    final dynamic state = t.state(find.byType(BunnyHome));
    final scroll = state.scroll as ScrollController;
    final old = debugOnRebuildDirtyWidget;
    var builds = 0;
    debugOnRebuildDirtyWidget = (e, b) {
      if (e.widget is BunnyHome) builds++;
      old?.call(e, b);
    };
    try {
      Future<void> update(String text) async {
        client.state['active'] = active(text);
        await t.pump(const Duration(seconds: 1));
        await t.pump();
      }

      await update('draft two');
      expect(find.text('draft two'), findsOneWidget);
      expect(scroll.offset, 0);
      await t.flingFrom(const Offset(400, 270), const Offset(0, 220), 4500);
      client.state['active'] = active('draft during fling');
      for (var frame = 0; frame < 50; frame++) {
        await t.pump(const Duration(milliseconds: 16));
      }
      expect(scroll.offset, greaterThan(280));
      scroll.jumpTo(1100);
      await t.pump();
      final offset = scroll.offset;
      await update('draft three');
      expect(scroll.offset, offset);
      expect(builds, 0);
      scroll.jumpTo(0);
      await t.pump();
      expect(find.text('draft three'), findsOneWidget);
      await update('');
      expect(find.text('draft three'), findsNothing);
    } finally {
      debugOnRebuildDirtyWidget = old;
      await t.pumpWidget(const SizedBox());
    }
  });
  testWidgets('mounted markdown refreshes callbacks, content and style without retaining old owners', (t) async {
    final events = <String>[];
    Future<GptMarkdown> render(String owner, String text, double size) async {
      await t.pumpWidget(
        bunnyApp(
          BunnyMarkdown(
            text: text,
            style: TextStyle(fontSize: size),
            onOpenTask: (id) => events.add('$owner/$id'),
          ),
        ),
      );
      return t.widget<GptMarkdown>(find.byType(GptMarkdown));
    }

    final initial = await render('first', 'sample', 16);
    final reuse = await render('second', 'sample', 16);
    expect(identical(reuse, initial), isTrue);
    reuse.onLinkTap!('#bunny/task/sample', '');
    expect(events, ['second/sample']);
    final resized = await render('second', 'sample', 20);
    expect(resized.style!.fontSize, 20);
    expect((await render('second', 'new text', 20)).data, 'new text');
  });
  testWidgets('repeated sessions recycle cards and preserve browser ownership across scroll', (t) async {
    final settings = await memorySettings();
    addTearDown(() => BunnyBrowser.state.value = null);
    for (int j = 0; j < 3; j++) {
      final c = FakeBunnyClient();
      c.state['messages'] = [
        ...List.generate(100, _message),
        {
          'id': 'report$j',
          'role': 'assistant',
          'taskReport': {'taskId': 'job$j', 'state': 'completed', 'title': 'Job $j'},
        },
      ];
      await t.pumpWidget(bunnyApp(BunnyHome(client: c, settings: settings)));
      await t.pumpAndSettle();
      expect(find.byKey(Key('bunny.task.report.report:job$j')), findsOneWidget);
      BunnyBrowser.state.value = {'task': BunnyBrowser.mainOwner, 'manual': true, 'host': 'fixture.example'};
      await t.pump();
      expect(find.byType(BunnyBrowserCard), findsOneWidget);
      final dynamic state = t.state(find.byType(BunnyHome));
      final scroll = state.scroll as ScrollController;
      scroll.jumpTo(1600);
      await t.pump();
      expect(find.byType(BunnyBrowserCard), findsNothing);
      scroll.jumpTo(0);
      await t.pump();
      expect(find.byType(BunnyBrowserCard), findsOneWidget);
      expect(BunnyBrowser.state.value?['manual'], isTrue);
      await t.pumpWidget(const SizedBox());
      expect(state.mounted, false);
      BunnyBrowser.state.value = null;
    }
  });

  testWidgets('paging earlier rows retains the visible anchor and selection target', (t) async {
    final client = FakeBunnyClient();
    RowData simple(int i) => {'id': 'page$i', 'role': 'user', 'text': 'line $i'};
    client.state['messages'] = [for (int i = 20; i < 40; i++) simple(i)];
    client.state['nextCursor'] = 'older';
    client.older = List.generate(20, simple);
    await t.pumpWidget(bunnyApp(BunnyHome(client: client, settings: await memorySettings())));
    await t.pumpAndSettle();
    final dynamic state = t.state(find.byType(BunnyHome));
    final scroll = state.scroll as ScrollController;
    final target = find.byKey(const Key('bunny.bubble.page22'));
    scroll.jumpTo(scroll.position.maxScrollExtent);
    await t.pump();
    final before = t.getTopLeft(target);
    await t.pumpAndSettle();
    expect(client.calls.where((c) => c.$1 == 'history'), hasLength(1));
    expect(state.messages, hasLength(40));
    expect((t.getTopLeft(target) - before).distance, lessThan(1));
    await t.tap(target);
    await t.pump();
    expect(state.selectedId, 'page22');
    expect(find.byKey(const Key('bunny.copy.page22')), findsOneWidget);
    await t.longPress(target);
    await t.pumpAndSettle();
    expect(find.byKey(const Key('bunny.menu.reply.page22')), findsOneWidget);
  });

  testWidgets('catalog releases its page and only writable ask rows need copies', (t) async {
    final client = FakeBunnyClient();
    final message = RowData.unmodifiable(_message(0));
    final ask = RowData.unmodifiable(_message(7));
    final page = [message, ask];
    client.handler = (action, body) async =>
        action == 'state' ? {...client.state, '__handled__': true, 'messages': page} : {};
    await t.pumpWidget(bunnyApp(BunnyHome(client: client, settings: await memorySettings())));
    await t.pumpAndSettle();
    final dynamic state = t.state(find.byType(BunnyHome));
    expect(state.data, isNot(contains('messages')));
    expect(state.messages, hasLength(2));
    expect(identical(state.messages[0], message), isTrue);
    expect(identical(state.messages[1], ask), isFalse);
    expect(state.messages[1], ask);
    await t.pumpWidget(const SizedBox());
  });
}

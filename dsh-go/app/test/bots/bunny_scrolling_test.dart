// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:collection';
import 'dart:io';

import 'package:dsh_app/bunny/bunny_home.dart';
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

void main() {
  for (final n in [100, 1000, 5000, 10000]) {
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
        if (e.widget.runtimeType.toString() == 'GptMarkdown') markdown++;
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
          'CHAT n=$n coldMs=$cold reads5=$reads md5=$repeated dragHome=$homes bubbles=$bubbles md=$markdown mounted=$start/$end rssDeltaKiB=${(ProcessInfo.currentRss - rss) ~/ 1024}',
        );
        expect(start, inInclusiveRange(1, 40));
        expect(end, inInclusiveRange(1, 40));
        expect((state.scroll as ScrollController).offset, greaterThan(0));
        await t.tap(find.byKey(const Key('bunny.jumpBottom')));
        await t.pumpAndSettle();
        expect((state.scroll as ScrollController).offset, 0);
        expect(reads, 0);
        expect(homes, 0);
      } finally {
        debugOnRebuildDirtyWidget = old;
        await t.pumpWidget(const SizedBox());
      }
    });
  }
}

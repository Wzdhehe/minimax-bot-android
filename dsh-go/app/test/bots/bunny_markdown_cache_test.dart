// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_markdown.dart';
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:gpt_markdown/gpt_markdown.dart';

import 'bunny_test_support.dart';

void main() {
  test('bounded by both entry count and UTF16 units', () {
    final cache = BunnyMarkdownCache();
    for (int i = 0; i < 40; i++) {
      cache.warm('$i ${'x' * 600}');
    }
    expect(cache.length, BunnyMarkdownCache.maxEntries);
    for (int i = 0; i < 40; i++) {
      cache.warm('$i ${'x' * 4000}');
    }
    expect(cache.length, lessThan(10));
    expect(cache.units, inInclusiveRange(60000, BunnyMarkdownCache.maxUnits));
    cache.clear();
    expect(cache.length, 0);
    expect(cache.units, 0);
  });
  testWidgets('recycled paragraphs match original rendering and preserve every span', (t) async {
    final cache = BunnyMarkdownCache();
    final text = '${'**bold** 中文 ' * 50}\n\n${'second ' * 120}end';
    Future<(Size, List<String>)> render(BunnyMarkdownCache? store) async {
      await t.pumpWidget(const SizedBox());
      await t.pumpWidget(
        bunnyApp(
          Scaffold(
            body: SingleChildScrollView(
              child: BunnyMarkdown(text: text, cache: store),
            ),
          ),
        ),
      );
      final result = t.widgetList<RichText>(find.byType(RichText)).map((e) => e.text.toPlainText()).toList();
      return (t.getSize(find.byType(BunnyMarkdown)), result);
    }

    final old = await render(null);
    expect(old.$2.join(), endsWith('end'));
    final first = await render(cache);
    expect(find.byType(GptMarkdown), findsNothing);
    expect(first.$1, old.$1);
    expect(first.$2, old.$2);
    final second = await render(cache);
    expect(second.$2, old.$2);
    expect(cache.hits, 1);
    await t.pumpWidget(bunnyApp(BunnyMarkdown(text: '$text\n\n[link](https://example.org)', cache: cache)));
    expect(find.byType(GptMarkdown), findsOneWidget);
  });

  testWidgets('one adjacent warmup per large drag and pressure clears retained sources', (t) async {
    final c = FakeBunnyClient();
    c.state['messages'] = [
      for (var i = 0; i < 100; i++) {'id': 'r$i', 'role': 'assistant', 'text': '$i ${'**bold** room ' * 45}'},
    ];
    await t.pumpWidget(bunnyApp(BunnyHome(client: c, settings: await memorySettings())));
    await t.pumpAndSettle();
    final cache = t.widget<BunnyMarkdown>(find.byType(BunnyMarkdown).first).cache!;
    final before = cache.length;
    await t.dragFrom(const Offset(400, 140), const Offset(0, 60));
    await t.pumpAndSettle();
    expect(cache.length, inInclusiveRange(before, before + 1));
    final gesture = await t.startGesture(const Offset(400, 160));
    for (int i = 0; i < 6; i++) {
      await gesture.moveBy(const Offset(0, 140));
      await t.pump(const Duration(milliseconds: 100));
    }
    await t.pump(const Duration(milliseconds: 300));
    final during = cache.length;
    await gesture.up();
    await t.pumpAndSettle();
    expect(cache.length, during + 1);
    t.binding.handleMemoryPressure();
    expect(cache.length, 0);
    expect(cache.units, 0);
  });
}

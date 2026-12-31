// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';

import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:flutter/material.dart';
import 'package:dsh_app/bunny/bunny_markdown.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:gpt_markdown/gpt_markdown.dart';

import 'bunny_test_support.dart';
import 'bunny_permission_panel_test.dart' show row;

import 'package:dsh_app/bunny/bunny_permission_panel.dart';

class Meter {
  int simple = 0, builds = 0, paints = 0, parses = 0, archive = 0;
  Future<void> track(Future<void> Function() action) async {
    final b = debugOnRebuildDirtyWidget, p = debugOnProfilePaint;
    debugOnRebuildDirtyWidget = (e, old) {
      builds++;
      if (e.widget case GptMarkdown(:final data)) {
        parses++;
        if (data.startsWith('Status ') || data.startsWith('Build ') || data.startsWith('A short reply,')) simple++;
      }
      if (e.widget.key == const Key('bunny.models.archive')) archive++;
      b?.call(e, old);
    };
    debugOnProfilePaint = (r) {
      paints++;
      p?.call(r);
    };
    try {
      await action();
    } finally {
      debugOnProfilePaint = p;
      debugOnRebuildDirtyWidget = b;
    }
  }

  @override
  String toString() => 'build=$builds paint=$paints markdown=$parses simple=$simple archive=$archive';
}

void main() {
  for (final cold in [true, false]) {
    testWidgets('staggered settings reads cold=$cold', (t) async {
      t.view.devicePixelRatio = 1;
      t.view.physicalSize = const Size(390, 844);
      addTearDown(t.view.reset);
      final client = FakeBunnyClient();
      final pending = <String, Completer<BunnyData>>{};
      client.handler = (name, args) async {
        final op = args?['op'];
        if (name == 'spaces' && pending.containsKey(op)) return pending[op]!.future;
        if (name == 'spaces' && op == 'list') {
          return {'__handled__': true, 'revision': 1, 'slots': 2, 'childLimit': 2, 'autoReview': false};
        }
        return {};
      };
      const channel = MethodChannel('minimax/bot-settings');
      final messenger = t.binding.defaultBinaryMessenger;
      int status = 0;
      messenger.setMockMethodCallHandler(channel, (call) async {
        if (call.method == 'bunnyAccount') {
          status++;
          return {'authenticated': false};
        }
        return null;
      });
      addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
      await t.pumpWidget(
        bunnyApp(
          BunnyHome(client: client, settings: await memorySettings()),
          dark: !cold,
        ),
      );
      await t.pumpAndSettle();
      Future<void> enter() async {
        await t.tap(find.byKey(const Key('bunny.preferences')).last);
        await t.pumpAndSettle();
      }

      Future<void> back() async {
        await t.binding.handlePopRoute();
        await t.pumpAndSettle();
      }

      if (!cold) await enter();
      client.calls.clear();
      status = 0;
      final all = Meter(), late = Meter();
      final start = t.binding.clock.now();
      await all.track(() async {
        for (var i = 0; i < 20; i++) {
          if (cold) await enter();
          for (final op in ['ptc', 'skydive']) {
            pending[op] = Completer<BunnyData>();
          }
          final execution = find.byKey(const Key('bunny.models.execution'));
          await t.scrollUntilVisible(execution, -200, scrollable: find.descendant(of: find.byKey(const Key('bunny.preferences.sections')), matching: find.byType(Scrollable)).first);
          await t.pumpAndSettle();
          await t.tap(execution);
          await t.pump();
          await t.pump(const Duration(milliseconds: 64));
          expect(find.byType(BackButton), findsWidgets);
          await late.track(() async {
            for (final op in ['skydive', 'ptc']) {
              pending[op]!.complete({'__handled__': true, op: true});
              await t.pump(const Duration(milliseconds: 32));
              await t.pump();
            }
          });
          await t.pumpAndSettle();
          expect(t.widget<SwitchListTile>(find.byKey(const Key('bunny.preferences.ptc'))).value, isTrue);
          await back();
          if (const bool.fromEnvironment('BUNNY_PREVIEW')) {
            final skySettings = find.byKey(const Key('bunny.models.skydiveSettings'));
          await t.scrollUntilVisible(skySettings, 180, scrollable: find.descendant(of: find.byKey(const Key('bunny.preferences.sections')), matching: find.byType(Scrollable)).first);
          await t.pumpAndSettle();
          await t.tap(skySettings);
          await t.pumpAndSettle();
          expect(t.widget<SwitchListTile>(find.byKey(const Key('bunny.preferences.skydive'))).value, isTrue);
          await back();
          }
          if (cold) await back();
        }
      });
      final counts = <String, int>{};
      for (final e in client.calls) {
        final k = e.$2?['op']?.toString() ?? e.$1;
        counts[k] = (counts[k] ?? 0) + 1;
      }
      debugPrint(
        'FEEL cold=$cold $all late=[$late] calls=$counts status=$status ms=${t.binding.clock.now().difference(start).inMilliseconds}',
      );
      if (!cold) await back();
      expect(counts['skydive'], 20);
      expect(counts['ptc'], 20);
      await t.pumpWidget(const SizedBox());
      await t.pumpAndSettle();
      final n = client.calls.length;
      await t.pump(const Duration(seconds: 30));
      expect(client.calls.length, n);
      expect(t.binding.transientCallbackCount, 0);
      expect(late.archive, 0);
    });
  }
  testWidgets('mixed fast scroll maintains content and skips simple sentence parsing', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(390, 844);
    addTearDown(t.view.reset);
    final client = FakeBunnyClient();
    client.state['messages'] = List.generate(
      300,
      (i) => <String, dynamic>{
        'id': 'f$i',
        'role': i % 7 == 0 ? 'user' : 'assistant',
        'createdAtMs': 1700000000000 + i * 60000,
        'text': switch (i % 6) {
          0 => '**Result** $i',
          1 => '| A | B |\n|---|---|\n| $i | 2 |',
          2 => '查看第 $i 项，数据已经保存。',
          3 => 'Status $i: done, ready for review.',
          4 => 'Build $i completed. Any questions?',
          _ => 'A short reply, number $i!',
        },
      },
    );
    await t.pumpWidget(bunnyApp(BunnyHome(client: client, settings: await memorySettings())));
    await t.pumpAndSettle();
    final h = t.state<BunnyHomeState>(find.byType(BunnyHome));
    final m = Meter();
    client.calls.clear();
    var peak = 0.0, drift = 0.0;
    await m.track(() async {
      for (final dy in [260.0, 260.0, -260.0, -260.0]) {
        await t.flingFrom(const Offset(190, 380), Offset(0, dy), 4500);
        for (int i = 0; i < 15; i++) {
          await t.pump(const Duration(milliseconds: 16));
        }
        if (h.scroll.offset > peak) peak = h.scroll.offset;
      }
      await t.pumpAndSettle();
      final at = h.scroll.offset;
      await t.pump(const Duration(seconds: 1));
      drift = (at - h.scroll.offset).abs();
    });
    debugPrint('FEEL mixed $m calls=${client.calls.length} peak=$peak drift=$drift end=${h.scroll.offset}');
    expect(peak, greaterThan(500));
    expect(drift, 0);
    expect(m.parses, greaterThan(0));
    expect(m.simple, 0);
    expect(find.text('A short reply, number 299!'), findsOneWidget);
    await t.pumpWidget(const SizedBox());
    await t.pumpAndSettle();
    expect(t.binding.transientCallbackCount, 0);
  });

  testWidgets('links lists formulas and syntax retain their markdown renderer', (t) async {
    const cases = [
      '1. List',
      'a.b',
      'www.test.dev',
      'https://example.org',
      '[task](#bunny/task/a)',
      'A: **bold**',
      r'Cost $x$',
      'a\nb',
      '    code',
      'Status: <tag>',
    ];
    for (final value in cases) {
      await t.pumpWidget(
        MaterialApp(
          home: Scaffold(body: BunnyMarkdown(text: value)),
        ),
      );
      expect(find.byType(GptMarkdown), findsOneWidget, reason: value);
    }
  });
  for (final composing in [true, false]) {
    testWidgets('prepend and stacked approvals preserve edit, composing=$composing', (t) async {
      final c = FakeBunnyClient();
      BunnyData line(int i) => {'role': 'assistant', 'id': 'p$i', 'text': 'Page $i: done.'};
      c.state['messages'] = [for (var i = 20; i < 40; i++) line(i)];
      c.state['nextCursor'] = 'older';
      final gate = Completer<BunnyData>();
      c.handler = (a, b) async => a == 'history' ? gate.future : {};
      await t.pumpWidget(bunnyApp(BunnyHome(client: c, settings: await memorySettings())));
      await t.pumpAndSettle();
      final h = t.state<BunnyHomeState>(find.byType(BunnyHome));
      final draft = find.byKey(const Key('bunny.draft'));
      await t.showKeyboard(draft);
      final edit = TextEditingValue(
        text: 'abc 中文',
        selection: composing
            ? const TextSelection.collapsed(offset: 6)
            : const TextSelection(baseOffset: 1, extentOffset: 3),
        composing: composing ? const TextRange(start: 4, end: 6) : TextRange.empty,
      );
      t.testTextInput.updateEditingValue(edit);
      await t.pumpAndSettle();
      expect(h.draft.value, edit, reason: "IME fixture before scroll");
      c.calls.clear();
      final m = Meter();
      var shift = 0.0;
      await m.track(() async {
        h.scroll.jumpTo(h.scroll.position.maxScrollExtent);
        await t.pump();
        final target = find.byKey(const Key('bunny.bubble.p22'));
        final initial = t.getTopLeft(target).dy;
        for (int i = 0; i < 40; i++) {
          await t.pump(const Duration(milliseconds: 16));
        }
        expect(h.loadingOlder, isTrue);
        expect(h.draft.value, edit, reason: "IME while page is in flight");
        final y = t.getTopLeft(target).dy;
        gate.complete({'__handled__': true, 'before': 'older', 'messages': List.generate(20, line)});
        await t.pumpAndSettle();
        expect(h.messages, hasLength(40));
        shift = (t.getTopLeft(target).dy - y).abs();
        debugPrint("FEEL settlement=${y - initial} response=$shift");
        expect(shift, lessThan(1));
        expect(h.draft.value, edit);
        c.state['messages'] = [...c.state['messages'], row('one'), row('two')];
        h.didChangeAppLifecycleState(AppLifecycleState.paused);
        h.didChangeAppLifecycleState(AppLifecycleState.resumed);
        await t.pumpAndSettle();
        expect(t.widget<BunnyApprovalQueue>(find.byType(BunnyApprovalQueue)).entries, hasLength(2));
        expect(h.draft.value, edit, reason: 'two blocking approvals');
      });
      debugPrint('FEEL prepend $m shift=$shift calls=${c.calls.map((e) => e.$1)}');
      await t.pumpWidget(const SizedBox());
      await t.pumpAndSettle();
      expect(t.binding.transientCallbackCount, 0);
    });
  }
  testWidgets('narrow large text back while reading and stale switch result', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(320, 620);
    addTearDown(t.view.reset);
    t.platformDispatcher.textScaleFactorTestValue = 1.6;
    addTearDown(t.platformDispatcher.clearTextScaleFactorTestValue);
    final c = FakeBunnyClient();
    final pending = Completer<BunnyData>();
    var reads = 0;
    c.handler = (a, b) async {
      if (a == 'spaces' && b?['op'] == 'skydive') {
        if (b!.containsKey('enabled')) return {'__handled__': true, 'skydive': b['enabled']};
        if (++reads == 1) return pending.future;
        return {'__handled__': true, 'skydive': false};
      }
      return {};
    };
    await t.pumpWidget(bunnyApp(BunnyHome(client: c, settings: await memorySettings()), dark: true));
    await t.pumpAndSettle();
    await t.tap(find.byKey(const Key('bunny.preferences')).last);
    await t.pumpAndSettle();
    final exec = find.byKey(const Key(bool.fromEnvironment('BUNNY_PREVIEW') ? 'bunny.models.skydiveSettings' : 'bunny.models.execution'));
    await t.scrollUntilVisible(exec, 180, scrollable: find.descendant(of: find.byKey(const Key('bunny.preferences.sections')), matching: find.byType(Scrollable)).first);
    await t.pumpAndSettle();
    await t.tap(exec);
    await t.pumpAndSettle();
    await t.binding.handlePopRoute();
    await t.pumpAndSettle();
    await t.tap(exec);
    await t.pumpAndSettle();
    final sky = find.byKey(const Key('bunny.preferences.skydive'));
    await t.ensureVisible(sky);
    await t.pumpAndSettle();
    await t.tap(sky);
    await t.pumpAndSettle();
    expect(t.widget<SwitchListTile>(sky).value, isTrue);
    pending.complete({'__handled__': true, 'skydive': false});
    await t.pumpAndSettle();
    expect(t.widget<SwitchListTile>(sky).value, isTrue);
    expect(reads, 2);
    await t.pumpWidget(const SizedBox());
  });
  testWidgets('popped execution route does not chain a state read during reverse transition', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(390, 844);
    addTearDown(t.view.reset);
    final c = FakeBunnyClient();
    final gate = Completer<BunnyData>();
    c.handler = (a, b) async => a == 'spaces' && b?['op'] == 'list' ? gate.future : {};
    await t.pumpWidget(bunnyApp(BunnyHome(client: c, settings: await memorySettings())));
    await t.pumpAndSettle();
    await t.tap(find.byKey(const Key('bunny.preferences')).last);
    await t.pumpAndSettle();
    c.calls.clear();
    await t.tap(find.byKey(const Key('bunny.models.execution')));
    await t.pump();
    await t.pump(const Duration(milliseconds: 260));
    expect(c.calls.where((e) => e.$2?['op'] == 'list'), hasLength(1));
    await t.tap(find.byType(BackButton).last);
    await t.pump();
    gate.complete({'__handled__': true, 'revision': 1, 'slots': 2, 'childLimit': 2, 'autoReview': false});
    await t.pumpAndSettle();
    expect(find.byKey(const Key('bunny.models.execution')), findsOneWidget);
    expect(c.calls.where((e) => e.$1 == 'state'), isEmpty);
    await t.pumpWidget(const SizedBox());
  });
}

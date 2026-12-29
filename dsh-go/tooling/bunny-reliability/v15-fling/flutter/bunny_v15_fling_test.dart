// SPDX-License-Identifier: AGPL-3.0-only
// Real-product widget scenarios for V15 fling / rich text / cache lifecycle.
// Uninstrumented run: product source is untouched; metrics use debug hooks and
// public widget keys. Instrumented probe counters live in the probe test.
import 'dart:convert';

import 'package:dsh_app/bunny/bunny_chat_interactions.dart';
import 'package:dsh_app/bunny/bunny_files.dart';
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/bunny_markdown.dart';
import 'package:dsh_app/bunny/bunny_task_detail.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:gpt_markdown/gpt_markdown.dart';

import 'bunny_test_support.dart';
import 'bunny_v15_fling_fixture.dart';
import 'bunny_v15_fling_harness.dart';

List<int> _intListEnv(String name, String fallback) {
  final raw = const String.fromEnvironment('V15_SCALES', defaultValue: '1000,10000,50000');
  final src = raw.isEmpty ? fallback : raw;
  return src.split(',').map((s) => int.parse(s.trim())).where((n) => n > 0).toList();
}

List<int> _scales() => _intListEnv('V15_SCALES', '1000,10000,50000');
int _repeat() => const int.fromEnvironment('V15_REPEAT', defaultValue: 5);
bool _ablateAll() => const bool.fromEnvironment('V15_ABLATE_ALL', defaultValue: false);
List<V15Variant> _ablationVariants() => const [
  V15Variant.plainSyntax,
  V15Variant.plainShort,
  V15Variant.noImages,
  V15Variant.noToolCards,
];

Future<Map<String, Object?>> _phase(
  V15Hooks hooks,
  Set<String> seen,
  Future<Map<String, Object?>> Function() body,
) async {
  final before = hooks.snapshot();
  final beforePer = Map<String, int>.from(hooks.perBubble);
  final sw = Stopwatch()..start();
  final res = await body();
  final wallUs = sw.elapsedMicroseconds;
  final after = hooks.snapshot();
  int delta(String key) => (after[key] as int) - (before[key] as int);
  final first = <String>[];
  final revisit = <String>[];
  for (final e in hooks.perBubble.entries) {
    final d = e.value - (beforePer[e.key] ?? 0);
    if (d <= 0) continue;
    if (seen.contains(e.key)) {
      revisit.add(e.key);
    } else {
      first.add(e.key);
      seen.add(e.key);
    }
  }
  return {
    ...res,
    'wallMs': wallUs / 1000,
    'builds': delta('totalBuilds'),
    'homeBuilds': delta('homeBuilds'),
    'bubbleBuilds': delta('bubbleBuilds'),
    'bunnyMarkdownBuilds': delta('bunnyMarkdownBuilds'),
    'gptMarkdownBuilds': delta('gptMarkdownBuilds'),
    'layoutBuilderBuilds': delta('layoutBuilderBuilds'),
    'paints': delta('paints'),
    'firstTimeIds': first.length,
    'revisitIds': revisit.length,
    'firstIds': first,
    'revisitIdList': revisit,
  };
}

Future<Map<String, Object?>> _jumpPhase(
  WidgetTester t,
  V15Hooks hooks,
  Set<String> seen,
  ScrollPosition pos,
  double target,
) async {
  final mountedBefore = v15MountedBubbleIds(t);
  final res = await _phase(hooks, seen, () async {
    pos.jumpTo(target.clamp(pos.minScrollExtent, pos.maxScrollExtent).toDouble());
    await t.pump();
    await t.pump();
    return <String, Object?>{'targetPixels': pos.pixels};
  });
  final mountedAfter = v15MountedBubbleIds(t);
  final disposed = mountedBefore.where((id) => !mountedAfter.contains(id)).toList();
  final retained = mountedBefore.where((id) => mountedAfter.contains(id)).toList();
  res['mountedBefore'] = mountedBefore.length;
  res['mountedAfter'] = mountedAfter.length;
  res['disposedCount'] = disposed.length;
  res['retainedCount'] = retained.length;
  res['disposedIds'] = disposed;
  res['afterSample'] = v15Sample(t, hooks, prefix: 'm');
  return res;
}

Future<Map<String, Object?>> _runMainOnce(
  WidgetTester t,
  int scale,
  V15Variant variant, {
  required bool warmup,
  int? repeat,
  bool full = true,
  bool dark = false,
}) async {
  await v15PrepareView(t);
  PaintingBinding.instance.imageCache.clear();
  PaintingBinding.instance.imageCache.clearLiveImages();
  final hooks = V15Hooks()..start();
  final sw = Stopwatch()..start();
  final rssBefore = v15RssKiB();
  final c = await v15PumpMain(t, scale, variant, dark: dark);
  final coldMs = sw.elapsedMicroseconds / 1000;
  final pos = v15Position(t);
  final initialPixels = pos?.pixels ?? 0;
  final loaded = (c.state['messages'] as List).length;
  final cold = v15Sample(t, hooks, page: 'main', prefix: 'm');
  final seen = <String>{...hooks.touched};
  final phases = <String, Object?>{};
  phases['slow'] = await _phase(hooks, seen, () => v15SlowDrag(t, pos, travel: 180, steps: 10));
  phases['afterSlow'] = v15Sample(t, hooks, page: 'main', prefix: 'm');
  phases['flingFirst'] = await _phase(hooks, seen, () => v15FlingPath(t, pos, hooks, dy: 190, velocity: 5200, maxFlings: 4, targetIds: 50));
  final farPixels = pos?.pixels ?? 0;
  final startPixels = initialPixels;
  phases['flingFirstEnd'] = v15Sample(t, hooks, page: 'main', prefix: 'm');
  phases['leaveReturn'] = await _jumpPhase(t, hooks, seen, pos!, startPixels);
  phases['returnedSample'] = v15Sample(t, hooks, page: 'main', prefix: 'm');
  phases['samePathSecond'] = await _phase(hooks, seen, () => v15FlingPath(t, pos, hooks, dy: 190, velocity: 5200, maxFlings: 4, targetIds: 50));
  phases['samePathEnd'] = v15Sample(t, hooks, page: 'main', prefix: 'm');
  if (full) {
    pos.jumpTo(startPixels.clamp(pos.minScrollExtent, pos.maxScrollExtent).toDouble());
    await t.pump();
    phases['settingsReturn'] = await _phase(hooks, seen, () async {
      final beforeBubble = hooks.bubbleBuilds;
      await t.tap(find.byKey(const Key('bunny.preferences')).last);
      await t.pumpAndSettle();
      await t.tap(find.byKey(const Key('bunny.models.models')));
      await t.pumpAndSettle();
      final modelsVisible = find.byKey(const Key('bunny.models.assistant')).evaluate().isNotEmpty;
      for (var i = 0; i < 2; i++) {
        await t.binding.handlePopRoute();
        await t.pumpAndSettle();
      }
      return <String, Object?>{
        'modelsVisible': modelsVisible,
        'bubbleBuildsDuringSettings': hooks.bubbleBuilds - beforeBubble,
      };
    });
    phases['afterSettings'] = v15Sample(t, hooks, page: 'main', prefix: 'm');
    phases['samePathAfterSettings'] = await _phase(
      hooks,
      seen,
      () => v15FlingPath(t, pos, hooks, dy: 190, velocity: 5200, maxFlings: 4, targetIds: 50),
    );
  }
  final total = hooks.snapshot();
  hooks.stop();
  final end = v15Sample(t, hooks, page: 'main', prefix: 'm');
  await v15Unmount(t);
  final rssAfter = v15RssKiB();
  final row = <String, Object?>{
    ...v15RunMeta(scenario: 'main', page: 'main', variant: variant, scale: scale, loaded: loaded, repeat: repeat, warmup: warmup),
    'coldHostMs': coldMs,
    'full': full,
    'dark': dark,
    'cold': cold,
    'phases': phases,
    'total': total,
    'end': end,
    'endRssKiB': rssAfter.round(),
    'rssDeltaKiB': (rssAfter - rssBefore).round(),
    'farPixels': farPixels,
    'startPixels': startPixels,
  };
  v15Emit(row);
  return row;
}

Future<Map<String, Object?>> _runTaskOnce(
  WidgetTester t,
  int scale,
  V15Variant variant, {
  required bool warmup,
  int? repeat,
  bool full = true,
}) async {
  await v15PrepareView(t);
  PaintingBinding.instance.imageCache.clear();
  PaintingBinding.instance.imageCache.clearLiveImages();
  final hooks = V15Hooks()..start();
  final sw = Stopwatch()..start();
  final rssBefore = v15RssKiB();
  final loaded = await v15PumpTask(t, scale, variant);
  final coldMs = sw.elapsedMicroseconds / 1000;
  final pos = v15Position(t);
  final initialPixels = pos?.pixels ?? 0;
  final cold = v15Sample(t, hooks, page: 'task', prefix: '');
  final seen = <String>{...hooks.touched};
  final phases = <String, Object?>{};
  phases['slow'] = await _phase(hooks, seen, () => v15SlowDrag(t, pos, travel: 180, steps: 10));
  phases['flingFirst'] = await _phase(hooks, seen, () => v15FlingPath(t, pos, hooks, dy: 190, velocity: 5200, maxFlings: 4, targetIds: 50));
  phases['flingFirstEnd'] = v15Sample(t, hooks, page: 'task', prefix: '');
  final startPixels = initialPixels;
  phases['leaveReturn'] = await _jumpPhase(t, hooks, seen, pos!, initialPixels);
  phases['returnedSample'] = v15Sample(t, hooks, page: 'task', prefix: '');
  phases['samePathSecond'] = await _phase(hooks, seen, () => v15FlingPath(t, pos, hooks, dy: 190, velocity: 5200, maxFlings: 4, targetIds: 50));
  phases['samePathEnd'] = v15Sample(t, hooks, page: 'task', prefix: '');
  final total = hooks.snapshot();
  hooks.stop();
  final end = v15Sample(t, hooks, page: 'task', prefix: '');
  await v15Unmount(t);
  final rssAfter = v15RssKiB();
  final row = <String, Object?>{
    ...v15RunMeta(scenario: 'task', page: 'task', variant: variant, scale: scale, loaded: loaded, repeat: repeat, warmup: warmup),
    'coldHostMs': coldMs,
    'full': full,
    'cold': cold,
    'phases': phases,
    'total': total,
    'end': end,
    'endRssKiB': rssAfter.round(),
    'rssDeltaKiB': (rssAfter - rssBefore).round(),
    'startPixels': startPixels,
  };
  v15Emit(row);
  return row;
}

Future<String> _runRepeated(
  WidgetTester t,
  Future<Map<String, Object?>> Function(bool warmup, int? repeat) body,
) async {
  await body(true, null);
  final repeat = _repeat();
  for (var r = 0; r < repeat; r++) {
    await body(false, r);
  }
  return 'repeat=' + repeat.toString();
}

void main() {
  setUpAll(v15LoadFonts);

  for (final n in _scales()) {
    testWidgets('main mixed render fling scale=' + n.toString(), (t) async {
      await _runRepeated(t, (warmup, repeat) => _runMainOnce(t, n, V15Variant.mixed, warmup: warmup, repeat: repeat));
    });
    testWidgets('task mixed render fling scale=' + n.toString(), (t) async {
      await _runRepeated(t, (warmup, repeat) => _runTaskOnce(t, n, V15Variant.mixed, warmup: warmup, repeat: repeat));
    });
  }

  for (final variant in _ablationVariants()) {
    testWidgets('main ablation ' + v15VariantName(variant) + ' scale=1000', (t) async {
      await _runRepeated(
        t,
        (warmup, repeat) => _runMainOnce(t, 1000, variant, warmup: warmup, repeat: repeat, full: _ablateAll()),
      );
    });
    testWidgets('task ablation ' + v15VariantName(variant) + ' scale=1000', (t) async {
      await _runRepeated(
        t,
        (warmup, repeat) => _runTaskOnce(t, 1000, variant, warmup: warmup, repeat: repeat, full: _ablateAll()),
      );
    });
  }

  testWidgets('long row dispose and remount lifecycle', (t) async {
    await v15PrepareView(t);
    _runRepeated(t, (warmup, repeat) async {
      final hooks = V15Hooks()..start();
      final c = await v15PumpMain(t, 300, V15Variant.mixed);
      final pos = v15Position(t)!;
      final initialIds = v15MountedBubbleIds(t);
      final before = hooks.snapshot();
      await v15FlingPath(t, pos, hooks, dy: 220, velocity: 5600, maxFlings: 5, targetIds: 70);
      final afterFirst = hooks.snapshot();
      final farIds = v15MountedBubbleIds(t);
      final disposed = initialIds.where((id) => !farIds.contains(id)).toList();
      pos.jumpTo(0);
      await t.pump();
      await t.pump();
      final returned = v15MountedBubbleIds(t);
      final remounted = returned.where(initialIds.contains).toList();
      final afterReturn = hooks.snapshot();
      final row = <String, Object?>{
        ...v15RunMeta(scenario: 'lifecycle', page: 'main', variant: V15Variant.mixed, scale: 300, loaded: (c.state['messages'] as List).length, repeat: repeat, warmup: warmup, gesture: 'fling_out_jump_back'),
        'initialMounted': initialIds.length,
        'farMounted': farIds.length,
        'disposedOffscreen': disposed.length,
        'returnedMounted': returned.length,
        'remountedPreviouslySeen': remounted.length,
        'gptMarkdownBuildsFling': (afterFirst['gptMarkdownBuilds'] as int) - (before['gptMarkdownBuilds'] as int),
        'gptMarkdownBuildsReturn': (afterReturn['gptMarkdownBuilds'] as int) - (afterFirst['gptMarkdownBuilds'] as int),
        'bubbleBuildsFling': (afterFirst['bubbleBuilds'] as int) - (before['bubbleBuilds'] as int),
        'bubbleBuildsReturn': (afterReturn['bubbleBuilds'] as int) - (afterFirst['bubbleBuilds'] as int),
        'updateShouldNotify': true,
      };
      v15Emit(row);
      expect(disposed.isNotEmpty, isTrue, reason: 'offscreen rows must be disposed');
      expect(returned.length, lessThan(120));
      hooks.stop();
      await v15Unmount(t);
      return row;
    });
  });

  testWidgets('theme style text and attachment invalidation', (t) async {
    await v15PrepareView(t);
    _runRepeated(t, (warmup, repeat) async {
      final hooks = V15Hooks()..start();
      const longText = '## 主题\n\n**加粗** 与 \x60inline\x60 文本用于主题切换验证。';
      final entry = BunnyFileEntry.fromMap({
        'id': 'f1',
        'name': 'report.md',
        'folder': '',
        'mime': 'text/markdown',
        'size': 12,
        'type': 'file',
        'createdAt': 1,
        'updatedAt': 1,
        'source': 'agent',
        'version': '1',
      });
      await t.pumpWidget(bunnyApp(BunnyMarkdown(text: longText, style: const TextStyle(fontSize: 16)), dark: false));
      await t.pump();
      final base = hooks.gptMarkdownBuilds;
      await t.pumpWidget(bunnyApp(BunnyMarkdown(text: longText, style: const TextStyle(fontSize: 16)), dark: true));
      await t.pump();
      final afterTheme = hooks.gptMarkdownBuilds;
      await t.pumpWidget(bunnyApp(BunnyMarkdown(text: longText, style: const TextStyle(fontSize: 18)), dark: true));
      await t.pump();
      final afterStyle = hooks.gptMarkdownBuilds;
      await t.pumpWidget(bunnyApp(BunnyMarkdown(text: longText, files: [entry], style: const TextStyle(fontSize: 18)), dark: true));
      await t.pump();
      final afterFiles = hooks.gptMarkdownBuilds;
      await t.pumpWidget(bunnyApp(BunnyMarkdown(text: longText, files: [entry], style: const TextStyle(fontSize: 18), taskTitles: ValueNotifier({'k': 'v'})), dark: true));
      await t.pump();
      final afterTitles = hooks.gptMarkdownBuilds;
      final row = <String, Object?>{
        ...v15RunMeta(scenario: 'invalidation', page: 'markdown', variant: V15Variant.mixed, scale: 1, loaded: 1, repeat: repeat, warmup: warmup, gesture: 'pump_variants'),
        'baseGptBuilds': base,
        'themeDelta': afterTheme - base,
        'styleDelta': afterStyle - afterTheme,
        'filesDelta': afterFiles - afterStyle,
        'titlesDelta': afterTitles - afterFiles,
        'text': longText.length,
        'hasError': t.takeException() != null,
      };
      v15Emit(row);
      expect(afterTheme - base, greaterThanOrEqualTo(1), reason: 'theme change must invalidate _rendered');
      expect(afterStyle - afterTheme, greaterThanOrEqualTo(1), reason: 'style change must invalidate _rendered');
      expect(afterFiles - afterStyle, greaterThanOrEqualTo(1), reason: 'files change must invalidate _rendered');
      expect(afterTitles - afterFiles, greaterThanOrEqualTo(1), reason: 'taskTitles identity change must invalidate _rendered');
      hooks.stop();
      await v15Unmount(t);
      return row;
    });
  });

  testWidgets('memory pressure and cache bound smoke', (t) async {
    await v15PrepareView(t);
    _runRepeated(t, (warmup, repeat) async {
      final hooks = V15Hooks()..start();
      final c = await v15PumpMain(t, 500, V15Variant.mixed);
      final pos = v15Position(t)!;
      t.binding.handleMemoryPressure();
      await t.pump();
      await v15FlingPath(t, pos, hooks, dy: 210, velocity: 5400, maxFlings: 4, targetIds: 50);
      final snap = hooks.snapshot();
      final sample = v15Sample(t, hooks);
      final row = <String, Object?>{
        ...v15RunMeta(scenario: 'memory_pressure', page: 'main', variant: V15Variant.mixed, scale: 500, loaded: (c.state['messages'] as List).length, repeat: repeat, warmup: warmup, gesture: 'pressure_then_fling'),
        'sample': sample,
        'total': snap,
      };
      v15Emit(row);
      expect(sample['mountedBubbleCount'] as int, lessThan(120));
      hooks.stop();
      await v15Unmount(t);
      return row;
    });
  });

  testWidgets('account isolation across remount', (t) async {
    await v15PrepareView(t);
    final hooks = V15Hooks()..start();
    final a = FakeBunnyClient();
    a.state['messages'] = [
      {'id': 'same', 'role': 'assistant', 'text': '**账号A合成内容**', 'createdAtMs': 1700000000000},
    ];
    await t.pumpWidget(bunnyApp(BunnyHome(client: a, settings: await memorySettings())));
    await t.pump();
    await t.pump();
    final aFound = find.textContaining('账号A合成内容', findRichText: true).evaluate().isNotEmpty;
    await v15Unmount(t);
    final b = FakeBunnyClient();
    b.state['messages'] = [
      {'id': 'same', 'role': 'assistant', 'text': '**账号B合成内容**', 'createdAtMs': 1700000000000},
    ];
    final beforeB = hooks.gptMarkdownBuilds;
    await t.pumpWidget(bunnyApp(BunnyHome(client: b, settings: await memorySettings())));
    await t.pump();
    await t.pump();
    final bFound = find.textContaining('账号B合成内容', findRichText: true).evaluate().isNotEmpty;
    final aAfter = find.textContaining('账号A合成内容', findRichText: true).evaluate().isNotEmpty;
    final row = <String, Object?>{
      ...v15RunMeta(scenario: 'account_isolation', page: 'main', variant: V15Variant.mixed, scale: 1, loaded: 1, gesture: 'remount'),
      'aVisibleBefore': aFound,
      'bVisibleAfter': bFound,
      'aVisibleAfter': aAfter,
      'bGptMarkdownBuilds': hooks.gptMarkdownBuilds - beforeB,
    };
    v15Emit(row);
    expect(aFound, isTrue);
    expect(bFound, isTrue);
    expect(aAfter, isFalse);
    hooks.stop();
    await v15Unmount(t);
  });

  testWidgets('broken link guard callbacks', (t) async {
    await v15PrepareView(t);
    final opened = <String>[];
    final files = <String>[];
    const text = '[bad](bunny-file:///..%2Fsecret) [bad2](bunny-file:///../x) [bad3](javascript:alert(1)) [task](#bunny/task/job-1)';
    await t.pumpWidget(bunnyApp(BunnyMarkdown(
      text: text,
      onOpenTask: opened.add,
      onOpenFile: (f) => files.add(f.id),
    )));
    await t.pump();
    final md = t.widget<GptMarkdown>(find.byType(GptMarkdown));
    md.onLinkTap?.call('bunny-file:///..%2Fsecret', '');
    md.onLinkTap?.call('bunny-file:///../x', '');
    md.onLinkTap?.call('javascript:alert(1)', '');
    md.onLinkTap?.call('#bunny/task/job-1', '');
    final row = <String, Object?>{
      ...v15RunMeta(scenario: 'broken_link', page: 'markdown', variant: V15Variant.mixed, scale: 1, loaded: 1, gesture: 'onLinkTap'),
      'openedTasks': opened,
      'openedFiles': files,
      'exceptions': t.takeException() != null,
    };
    v15Emit(row);
    expect(opened, ['job-1']);
    expect(files, isEmpty);
    await v15Unmount(t);
  });

  testWidgets('oversize thumbnail cache budget', (t) async {
    await v15PrepareView(t);
    final big = v15PngBase64(256, 256, seed: 3, randomPixels: true);
    final big2 = v15PngBase64(256, 256, seed: 5, randomPixels: true);
    final msgs = <Map<String, dynamic>>[
      {'id': 't0', 'role': 'user', 'text': '大缩略图 0', 'createdAtMs': 1700000000000, 'file': 'a.png', 'fileKind': 'local', 'fileSize': 1, 'fileThumb': big},
      for (var i = 1; i < 200; i++)
        {'id': 'p$i', 'role': 'assistant', 'text': '短文本 $i', 'createdAtMs': 1700000000000 + i * 1000},
      {'id': 't2', 'role': 'user', 'text': '大缩略图 2', 'createdAtMs': 1700000001000, 'file': 'b.png', 'fileKind': 'local', 'fileSize': 1, 'fileThumb': big2},
    ];
    await v15PumpMain(t, msgs.length, V15Variant.mixed, messages: msgs);
    final thumbVisible = find.byKey(const Key('bunny.user.thumb.t0')).evaluate().isNotEmpty;
    final hooks = V15Hooks()..start();
    final pos = v15Position(t);
    await v15FlingPath(t, pos, hooks, dy: 200, velocity: 5000, maxFlings: 3, targetIds: 30);
    final sample = v15Sample(t, hooks);
    final row = <String, Object?>{
      ...v15RunMeta(scenario: 'oversize_thumb', page: 'main', variant: V15Variant.mixed, scale: msgs.length, loaded: msgs.length, gesture: 'fling'),
      'bigBase64Length': big.length,
      'thumbVisibleAtStart': thumbVisible,
      'sample': sample,
    };
    v15Emit(row);
    expect(thumbVisible, isTrue, reason: 'valid oversize thumbnail still renders');
    hooks.stop();
    await v15Unmount(t);
  });
}

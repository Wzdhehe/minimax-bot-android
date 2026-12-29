// SPDX-License-Identifier: AGPL-3.0-only
// Instrumented temp-copy probe scenarios (run only after instrument.mjs).
import 'dart:convert';

import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/bunny_markdown.dart';
import 'package:dsh_app/bunny/v15_fling_probe.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:gpt_markdown/gpt_markdown.dart';

import 'bunny_test_support.dart';
import 'bunny_v15_fling_fixture.dart';
import 'bunny_v15_fling_harness.dart';

List<int> _probeScales() {
  const raw = String.fromEnvironment('V15_PROBE_SCALES', defaultValue: '1000');
  return raw.split(',').map((s) => int.parse(s.trim())).where((n) => n > 0).toList();
}

int _probeRepeat() => const int.fromEnvironment('V15_PROBE_REPEAT', defaultValue: 1);

Future<void> _probeMain(WidgetTester t, int scale, V15Variant variant, {required bool warmup, int? repeat}) async {
  await v15PrepareView(t);
  V15Probe.reset();
  PaintingBinding.instance.imageCache.clear();
  PaintingBinding.instance.imageCache.clearLiveImages();
  final hooks = V15Hooks()..start();
  final sw = Stopwatch()..start();
  await v15PumpMain(t, scale, variant);
  final coldMs = sw.elapsedMicroseconds / 1000;
  final pos = v15Position(t);
  final initialPixels = pos?.pixels ?? 0;
  final cold = v15Sample(t, hooks);
  final probeCold = V15Probe.snapshot();
  final slow = await v15SlowDrag(t, pos, travel: 180, steps: 10);
  final probeSlow = V15Probe.snapshot();
  final first = await v15FlingPath(t, pos, hooks, dy: 190, velocity: 5200, maxFlings: 4, targetIds: 50);
  final probeFling = V15Probe.snapshot();
  final mountedFar = v15MountedBubbleIds(t);
  pos!.jumpTo(initialPixels);
  await t.pump();
  await t.pump();
  final mountedReturn = v15MountedBubbleIds(t);
  final probeReturn = V15Probe.snapshot();
  final second = await v15FlingPath(t, pos, hooks, dy: 190, velocity: 5200, maxFlings: 4, targetIds: 50);
  final probeSecond = V15Probe.snapshot();
  final total = hooks.snapshot();
  hooks.stop();
  await v15Unmount(t);
  final probeUnmount = V15Probe.snapshot();
  final row = <String, Object?>{
    ...v15RunMeta(scenario: 'probe_main', page: 'main', variant: variant, scale: scale, loaded: scale, repeat: repeat, warmup: warmup),
    'coldHostMs': coldMs,
    'cold': cold,
    'slow': slow,
    'flingFirst': first,
    'flingSecond': second,
    'disposedOnJump': mountedFar.where((id) => !mountedReturn.contains(id)).length,
    'probeCold': probeCold,
    'probeSlow': probeSlow,
    'probeFling': probeFling,
    'probeReturn': probeReturn,
    'probeSecond': probeSecond,
    'probeUnmount': probeUnmount,
    'total': total,
  };
  v15Emit(row);
  final u = probeUnmount;
  expect(u['mdActive'], 0, reason: 'unmount must dispose all BunnyMarkdown states');
  expect(u['anchorActive'], 0, reason: 'unmount must dispose all row anchors');
  expect(u['arrivalActive'], 0, reason: 'unmount must dispose all arrival wrappers');
  expect(u['thumbStateActive'], 0, reason: 'unmount must dispose all thumbnail states');
  expect(u['thumbBudgetOk'], isTrue);
  expect(u['previewBudgetOk'], isTrue);
  expect(u['foldBudgetOk'], isTrue);
  expect(probeFling['thumbDecodeCalls'] as int, greaterThan(0), reason: 'mixed fixture includes thumbnails');
  expect(probeFling['mdFull'] as int, greaterThan(0));
  expect(probeFling['anchorInit'] as int, greaterThan(0));
  expect(u['anchorDispose'] as int, greaterThan(0));
  expect(probeFling['anchorDispose'] as int, greaterThan(0), reason: 'long fling must dispose offscreen rows');
}

Future<void> _probeTask(WidgetTester t, int scale, V15Variant variant, {required bool warmup, int? repeat}) async {
  await v15PrepareView(t);
  V15Probe.reset();
  PaintingBinding.instance.imageCache.clear();
  PaintingBinding.instance.imageCache.clearLiveImages();
  final hooks = V15Hooks()..start();
  final sw = Stopwatch()..start();
  final loaded = await v15PumpTask(t, scale, variant);
  final coldMs = sw.elapsedMicroseconds / 1000;
  final pos = v15Position(t);
  final initialPixels = pos?.pixels ?? 0;
  final cold = v15Sample(t, hooks, page: 'task');
  final probeCold = V15Probe.snapshot();
  final slow = await v15SlowDrag(t, pos, travel: 180, steps: 10);
  final first = await v15FlingPath(t, pos, hooks, dy: 190, velocity: 5200, maxFlings: 4, targetIds: 50);
  final probeFling = V15Probe.snapshot();
  final mountedFar = v15MountedBubbleIds(t);
  pos!.jumpTo(initialPixels);
  await t.pump();
  await t.pump();
  final mountedReturn = v15MountedBubbleIds(t);
  final probeReturn = V15Probe.snapshot();
  final second = await v15FlingPath(t, pos, hooks, dy: 190, velocity: 5200, maxFlings: 4, targetIds: 50);
  final probeSecond = V15Probe.snapshot();
  final total = hooks.snapshot();
  hooks.stop();
  await v15Unmount(t);
  final probeUnmount = V15Probe.snapshot();
  final row = <String, Object?>{
    ...v15RunMeta(scenario: 'probe_task', page: 'task', variant: variant, scale: scale, loaded: loaded, repeat: repeat, warmup: warmup),
    'coldHostMs': coldMs,
    'cold': cold,
    'slow': slow,
    'flingFirst': first,
    'flingSecond': second,
    'disposedOnJump': mountedFar.where((id) => !mountedReturn.contains(id)).length,
    'probeCold': probeCold,
    'probeFling': probeFling,
    'probeReturn': probeReturn,
    'probeSecond': probeSecond,
    'probeUnmount': probeUnmount,
    'total': total,
  };
  v15Emit(row);
  final u = probeUnmount;
  expect(u['mdActive'], 0);
  expect(u['anchorActive'], 0);
  expect(u['arrivalActive'], 0);
  expect(u['thumbBudgetOk'], isTrue);
  expect(u['previewBudgetOk'], isTrue);
  expect(u['foldBudgetOk'], isTrue);
  expect(probeFling['mdFull'] as int, greaterThan(0));
  expect(probeFling['anchorInit'] as int, greaterThan(0));
}

void main() {
  setUpAll(v15LoadFonts);
  for (final n in _probeScales()) {
    testWidgets('probe main mixed scale=' + n.toString(), (t) async {
      await _probeMain(t, n, V15Variant.mixed, warmup: true);
      for (var r = 0; r < _probeRepeat(); r++) {
        await _probeMain(t, n, V15Variant.mixed, warmup: false, repeat: r);
      }
    });
    testWidgets('probe task mixed scale=' + n.toString(), (t) async {
      await _probeTask(t, n, V15Variant.mixed, warmup: true);
      for (var r = 0; r < _probeRepeat(); r++) {
        await _probeTask(t, n, V15Variant.mixed, warmup: false, repeat: r);
      }
    });
  }

  testWidgets('probe plain fast path characterization', (t) async {
    await v15PrepareView(t);
    V15Probe.reset();
    await t.pumpWidget(bunnyApp(BunnyMarkdown(text: 'a' * 500)));
    await t.pump();
    final p500 = V15Probe.snapshot();
    V15Probe.reset();
    await t.pumpWidget(bunnyApp(BunnyMarkdown(text: 'a' * 5000)));
    await t.pump();
    final p5000 = V15Probe.snapshot();
    V15Probe.reset();
    final c = FakeBunnyClient();
    c.state['messages'] = [
      {'id': 'foldedPlain', 'role': 'assistant', 'text': 'a' * 1601, 'createdAtMs': 1700000000000},
      {'id': 'shortPlain', 'role': 'assistant', 'text': 'a' * 200, 'createdAtMs': 1700000001000},
    ];
    await t.pumpWidget(bunnyApp(BunnyHome(client: c, settings: await memorySettings())));
    await t.pump();
    await t.pump();
    final pFolded = V15Probe.snapshot();
    final row = <String, Object?>{
      'kind': 'probe_characterization',
      'scenario': 'plain_fast_path',
      'p500': p500,
      'p5000': p5000,
      'foldedPlain1601': pFolded,
    };
    v15Emit(row);
    expect(p500['mdPlain'] as int, 1, reason: '500-char plain text takes fast path');
    expect(p500['mdFull'] as int, 0);
    expect(p5000['mdPlain'] as int, 0, reason: 'long plain text exceeds 512-char gate');
    expect(p5000['mdFull'] as int, greaterThanOrEqualTo(1));
    expect(pFolded['mdPlain'] as int, 0, reason: 'folded plain preview is >512 chars and bypasses fast path');
    expect(pFolded['mdFull'] as int, greaterThanOrEqualTo(1));
    await v15Unmount(t);
  });

  testWidgets('probe memory pressure clears caches', (t) async {
    await v15PrepareView(t);
    V15Probe.reset();
    await v15PumpMain(t, 500, V15Variant.mixed);
    final pos = v15Position(t);
    final hooks = V15Hooks()..start();
    await v15FlingPath(t, pos, hooks, dy: 210, velocity: 5400, maxFlings: 3, targetIds: 40);
    hooks.stop();
    final before = V15Probe.snapshot();
    t.binding.handleMemoryPressure();
    await t.pump();
    final after = V15Probe.snapshot();
    final row = <String, Object?>{
      'kind': 'probe_memory_pressure',
      'scenario': 'memory_pressure',
      'before': before,
      'after': after,
    };
    v15Emit(row);
    expect(after['cacheClear'] as int, greaterThan(before['cacheClear'] as int));
    expect(after['previewCount'], 0);
    expect(after['thumbCount'], 0);
    expect(after['foldCount'], 0);
    expect(after['thumbBytes'], 0);
    await v15Unmount(t);
  });

  testWidgets('probe oversize thumbnail bypasses cache', (t) async {
    await v15PrepareView(t);
    V15Probe.reset();
    final big = v15PngBase64(256, 256, seed: 3, randomPixels: true);
    final msgs = <Map<String, dynamic>>[
      {'id': 't0', 'role': 'user', 'text': '大缩略图 0', 'createdAtMs': 1700000000000, 'file': 'a.png', 'fileKind': 'local', 'fileSize': 1, 'fileThumb': big},
      for (var i = 1; i < 120; i++)
        {'id': 'p$i', 'role': 'assistant', 'text': '短文本 $i', 'createdAtMs': 1700000000000 + i * 1000},
    ];
    await v15PumpMain(t, msgs.length, V15Variant.mixed, messages: msgs);
    final hooks = V15Hooks()..start();
    final pos = v15Position(t);
    await v15FlingPath(t, pos, hooks, dy: 200, velocity: 5000, maxFlings: 4, targetIds: 60);
    hooks.stop();
    // jump back to bottom and return to force remount of t0
    pos?.jumpTo(0);
    await t.pump();
    await t.pump();
    final snap = V15Probe.snapshot();
    final row = <String, Object?>{
      'kind': 'probe_oversize_thumb',
      'base64Length': big.length,
      'snapshot': snap,
    };
    v15Emit(row);
    expect(snap['thumbOversize'] as int, greaterThan(0));
    expect(snap['thumbBudgetOk'], isTrue);
    expect(snap['thumbDecodeCalls'] as int, greaterThanOrEqualTo(1));
    await v15Unmount(t);
  });

  testWidgets('probe theme and content invalidation', (t) async {
    await v15PrepareView(t);
    V15Probe.reset();
    const text = '## 标题\n\n**加粗** 内容';
    await t.pumpWidget(bunnyApp(BunnyMarkdown(text: text)));
    await t.pump();
    final first = V15Probe.snapshot();
    await t.pumpWidget(bunnyApp(BunnyMarkdown(text: text), dark: true));
    await t.pump();
    final themed = V15Probe.snapshot();
    await t.pumpWidget(bunnyApp(BunnyMarkdown(text: text + ' 变更'), dark: true));
    await t.pump();
    final changed = V15Probe.snapshot();
    final row = <String, Object?>{
      'kind': 'probe_invalidation',
      'first': first,
      'themed': themed,
      'changed': changed,
    };
    v15Emit(row);
    expect(themed['mdInvalidateDeps'] as int, greaterThan(first['mdInvalidateDeps'] as int));
    expect(changed['mdInvalidateContent'] as int, greaterThan(themed['mdInvalidateContent'] as int));
    await v15Unmount(t);
  });
}

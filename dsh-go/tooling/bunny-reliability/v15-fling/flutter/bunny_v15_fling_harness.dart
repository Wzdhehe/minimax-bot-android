// SPDX-License-Identifier: AGPL-3.0-only
// Shared widget-test harness. Runs only inside a temporary copy of the app.
import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:dsh_app/bunny/bunny_chat_interactions.dart';
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/bunny_markdown.dart';
import 'package:dsh_app/bunny/bunny_task_detail.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:gpt_markdown/gpt_markdown.dart';

import 'bunny_test_support.dart';
import 'bunny_v15_fling_fixture.dart';

const double v15Width = 390;
const double v15Height = 844;
const Offset v15Center = Offset(195, 420);
bool v15FontsLoaded = false;
String v15FontStatus = 'not_attempted';

Future<void> v15PrepareView(WidgetTester t) async {
  t.view.devicePixelRatio = 1;
  t.view.physicalSize = const Size(v15Width, v15Height);
  addTearDown(t.view.reset);
  t.platformDispatcher.textScaleFactorTestValue = 1.0;
  addTearDown(t.platformDispatcher.clearTextScaleFactorTestValue);
}

Future<void> v15LoadFonts() async {
  if (v15FontsLoaded) return;
  final dir = const String.fromEnvironment('V15_FONT_DIR', defaultValue: '/usr/share/fonts/opentype/noto');
  final entries = <String, String>{
    'Roboto': 'NotoSansCJK-Regular.ttc',
    'RobotoBold': 'NotoSansCJK-Bold.ttc',
    'monospace': 'NotoSansCJK-Regular.ttc',
  };
  var loaded = 0;
  for (final e in entries.entries) {
    final f = File(dir + '/' + e.value);
    if (!await f.exists()) continue;
    try {
      final bytes = await f.readAsBytes();
      final loader = FontLoader(e.key)..addFont(Future.value(ByteData.sublistView(bytes)));
      await loader.load();
      loaded++;
    } catch (_) {}
  }
  v15FontsLoaded = loaded > 0;
  v15FontStatus = loaded > 0 ? 'loaded_$loaded' : 'missing_fonts_fallback_Ahem';
}

class V15Hooks {
  bool active = false;
  int totalBuilds = 0;
  int homeBuilds = 0;
  int taskPageBuilds = 0;
  int bubbleBuilds = 0;
  int bunnyMarkdownBuilds = 0;
  int gptMarkdownBuilds = 0;
  int layoutBuilderBuilds = 0;
  int paints = 0;
  final Map<String, int> perBubble = <String, int>{};
  final Set<String> touched = <String>{};

  void _reset() {
    totalBuilds = 0;
    homeBuilds = 0;
    taskPageBuilds = 0;
    bubbleBuilds = 0;
    bunnyMarkdownBuilds = 0;
    gptMarkdownBuilds = 0;
    layoutBuilderBuilds = 0;
    paints = 0;
    perBubble.clear();
    touched.clear();
  }

  void start({bool reset = true}) {
    if (reset) _reset();
    if (active) return;
    active = true;
    final oldBuild = debugOnRebuildDirtyWidget;
    final oldPaint = debugOnProfilePaint;
    _oldBuild = oldBuild;
    _oldPaint = oldPaint;
    debugOnRebuildDirtyWidget = (element, builtOnce) {
      if (active) {
        totalBuilds++;
        final w = element.widget;
        if (w is BunnyHome) homeBuilds++;
        if (w is BunnyTaskDetailPage) taskPageBuilds++;
        if (w is BunnyMarkdown) bunnyMarkdownBuilds++;
        if (w is GptMarkdown) gptMarkdownBuilds++;
        if (w is LayoutBuilder) layoutBuilderBuilds++;
        final key = w.key;
        if (key is ValueKey<String> && key.value.startsWith('bunny.bubble.')) {
          bubbleBuilds++;
          final id = key.value.substring('bunny.bubble.'.length);
          perBubble[id] = (perBubble[id] ?? 0) + 1;
          touched.add(id);
        }
      }
      oldBuild?.call(element, builtOnce);
    };
    debugOnProfilePaint = (renderObject) {
      if (active) paints++;
      oldPaint?.call(renderObject);
    };
  }

  void Function(Element, bool)? _oldBuild;
  void Function(RenderObject)? _oldPaint;

  void stop() {
    if (!active) return;
    active = false;
    debugOnRebuildDirtyWidget = _oldBuild;
    debugOnProfilePaint = _oldPaint;
  }

  Map<String, Object?> snapshot() => {
    'totalBuilds': totalBuilds,
    'homeBuilds': homeBuilds,
    'taskPageBuilds': taskPageBuilds,
    'bubbleBuilds': bubbleBuilds,
    'bunnyMarkdownBuilds': bunnyMarkdownBuilds,
    'gptMarkdownBuilds': gptMarkdownBuilds,
    'layoutBuilderBuilds': layoutBuilderBuilds,
    'paints': paints,
    'distinctBubbleIds': touched.length,
    'touchedIds': touched.toList()..sort(),
  };
}

/// Dry-run result of one measured phase; emitted as one JSON line.
void v15Emit(Map<String, Object?> row) {
  debugPrint('V15FLING ' + jsonEncode(row));
}

ScrollPosition? v15Position(WidgetTester t) {
  final lists = find.byType(BunnyChatList);
  if (lists.evaluate().isEmpty) return null;
  final scrollables = find.descendant(of: lists.first, matching: find.byType(Scrollable));
  if (scrollables.evaluate().isEmpty) return null;
  return t.state<ScrollableState>(scrollables.first).position;
}

List<String> v15MountedBubbleIds(WidgetTester t, {bool skipOffstage = false}) {
  final finder = find.byWidgetPredicate(
    (w) => w.key is ValueKey<String> && (w.key as ValueKey<String>).value.startsWith('bunny.bubble.'),
    skipOffstage: skipOffstage,
  );
  final out = <String>{};
  for (final e in finder.evaluate()) {
    final key = e.widget.key! as ValueKey<String>;
    out.add(key.value.substring('bunny.bubble.'.length));
  }
  return out.toList()..sort();
}

List<String> v15VisibleBubbleIds(WidgetTester t) {
  final out = <String>[];
  for (final id in v15MountedBubbleIds(t)) {
    final f = find.byKey(ValueKey<String>('bunny.bubble.' + id));
    if (f.evaluate().isEmpty) continue;
    try {
      final r = t.getRect(f);
      if (r.bottom > 0 && r.top < v15Height && r.right > 0 && r.left < v15Width) out.add(id);
    } catch (_) {}
  }
  return out;
}

int v15MountedCount<T extends Widget>(WidgetTester t) => find.byType(T, skipOffstage: false).evaluate().length;

double v15RssKiB() => ProcessInfo.currentRss / 1024;

Map<String, Object?> v15ImageCacheStats() {
  final cache = PaintingBinding.instance.imageCache;
  return {
    'imageCacheBytes': cache.currentSizeBytes,
    'imageCacheEntries': cache.currentSize,
    'imageCacheLive': cache.liveImageCount,
  };
}

Map<String, Object?> v15Sample(WidgetTester t, V15Hooks hooks, {String page = 'main', String prefix = 'm'}) {
  final mounted = v15MountedBubbleIds(t);
  final visible = v15VisibleBubbleIds(t);
  final pos = v15Position(t);
  return {
    'mountedBubbleCount': mounted.length,
    'mountedOffstageCount': v15MountedBubbleIds(t, skipOffstage: true).length,
    'visibleBubbleCount': visible.length,
    'visibleFirst': visible.isEmpty ? null : visible.first,
    'visibleLast': visible.isEmpty ? null : visible.last,
    'mountedFirst': mounted.isEmpty ? null : mounted.first,
    'mountedLast': mounted.isEmpty ? null : mounted.last,
    'gptMarkdownMounted': v15MountedCount<GptMarkdown>(t),
    'scrollPixels': pos?.pixels,
    'scrollMin': pos?.minScrollExtent,
    'scrollMax': pos?.maxScrollExtent,
    'rssKiB': v15RssKiB().round(),
    ...v15ImageCacheStats(),
    ...hooks.snapshot(),
  };
}

/// Fixed slow drag: 20 steps, 32 ms simulated per step (640 ms total).
Future<Map<String, Object?>> v15SlowDrag(
  WidgetTester t,
  ScrollPosition? pos, {
  double travel = 400,
  double sign = 1,
  int steps = 20,
}) async {
  final start = pos?.pixels;
  final sw = Stopwatch()..start();
  final g = await t.startGesture(v15Center);
  var simMs = 0;
  for (var i = 0; i < steps; i++) {
    await g.moveBy(Offset(0, sign * travel / steps));
    await t.pump(const Duration(milliseconds: 32));
    simMs += 32;
  }
  await g.up();
  await t.pump(const Duration(milliseconds: 32));
  simMs += 32;
  final end = pos?.pixels;
  return {
    'startPixels': start,
    'endPixels': end,
    'actualDistance': start != null && end != null ? (end - start).abs() : null,
    'simMs': simMs,
    'hostMs': sw.elapsedMicroseconds / 1000,
  };
}

/// One fling plus fixed 16 ms pumps until ballistic stops (or maxFrames).
Future<Map<String, Object?>> v15Fling(
  WidgetTester t,
  ScrollPosition? pos, {
  double dy = 200,
  double velocity = 5000,
  int maxFrames = 120,
}) async {
  final start = pos?.pixels;
  final sw = Stopwatch()..start();
  await t.flingFrom(v15Center, Offset(0, dy), velocity);
  var simMs = 0;
  var frames = 0;
  for (var i = 0; i < maxFrames; i++) {
    await t.pump(const Duration(milliseconds: 16));
    simMs += 16;
    frames++;
    if (i > 2 && pos != null && !pos.isScrollingNotifier.value) break;
  }
  await t.pump(const Duration(milliseconds: 32));
  simMs += 32;
  final end = pos?.pixels;
  return {
    'startPixels': start,
    'endPixels': end,
    'deltaPixels': start != null && end != null ? end - start : null,
    'actualDistance': start != null && end != null ? (end - start).abs() : null,
    'frames': frames,
    'simMs': simMs,
    'hostMs': sw.elapsedMicroseconds / 1000,
  };
}

/// Repeat the same fling direction until enough distinct messages are touched
/// or no progress. Returns the list of per-fling results.
Future<Map<String, Object?>> v15FlingPath(
  WidgetTester t,
  ScrollPosition? pos,
  V15Hooks hooks, {
  double dy = 190,
  double velocity = 5200,
  int maxFlings = 5,
  int targetIds = 60,
}) async {
  final start = pos?.pixels;
  final sw = Stopwatch()..start();
  final steps = <Map<String, Object?>>[];
  var simMs = 0;
  var startedWith = hooks.touched.length;
  for (var i = 0; i < maxFlings; i++) {
    final beforeIds = hooks.touched.length;
    final step = await v15Fling(t, pos, dy: dy, velocity: velocity);
    steps.add(step);
    simMs += (step['simMs'] as int?) ?? 0;
    final gained = hooks.touched.length - beforeIds;
    if (gained == 0 && ((step['actualDistance'] as double?) ?? 0) < 2) break;
    if (hooks.touched.length - startedWith >= targetIds) break;
  }
  final end = pos?.pixels;
  return {
    'startPixels': start,
    'endPixels': end,
    'actualDistance': start != null && end != null ? (end - start).abs() : null,
    'simMs': simMs,
    'hostMs': sw.elapsedMicroseconds / 1000,
    'steps': steps,
  };
}

Future<FakeBunnyClient> v15PumpMain(
  WidgetTester t,
  int n,
  V15Variant variant, {
  String prefix = 'm',
  bool dark = false,
  List<Map<String, dynamic>>? messages,
}) async {
  final c = FakeBunnyClient();
  c.state['messages'] = messages ?? buildMainMessages(n, variant: variant, prefix: prefix);
  await t.pumpWidget(bunnyApp(BunnyHome(client: c, settings: await memorySettings()), dark: dark));
  await t.pump();
  await t.pump();
  await t.pump();
  return c;
}

Future<int> v15PumpTask(WidgetTester t, int n, V15Variant variant) async {
  final response = buildTaskResponse(n, variant: variant);
  await t.pumpWidget(
    bunnyApp(
      BunnyTaskDetailPage(
        sessionId: 'job',
        settings: await memorySettings(),
        call: (action, [body]) async => action == 'task' ? response : <String, dynamic>{},
      ),
    ),
  );
  await t.pump();
  await t.pump();
  await t.pump();
  await t.pump();
  return (response['events'] as List).length;
}

Future<void> v15Unmount(WidgetTester t) async {
  await t.pumpWidget(const SizedBox());
  await t.pump();
}

Map<String, Object?> v15RunMeta({
  required String scenario,
  required String page,
  required V15Variant variant,
  required int scale,
  required int loaded,
  int? repeat,
  bool warmup = false,
  String gesture = '',
}) => {
  'kind': 'run',
  'scenario': scenario,
  'page': page,
  'variant': v15VariantName(variant),
  'scale': scale,
  'libraryN': scale,
  'loadedN': loaded,
  'repeat': repeat,
  'warmup': warmup,
  'gesture': gesture,
  'seed': v15Seed,
  'fonts': v15FontStatus,
  'textScale': 1.0,
  'width': v15Width,
  'height': v15Height,
};

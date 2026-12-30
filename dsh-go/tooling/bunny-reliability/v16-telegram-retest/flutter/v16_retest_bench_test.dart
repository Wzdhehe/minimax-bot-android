// SPDX-License-Identifier: AGPL-3.0-only
// V16 retest benchmark: uses the actual joint product projection
// (BunnyTaskProjection) and product full rebuild on synthetic maps. Reports
// n=5 samples after warmup=2, medians, ranges and logical workload counters.
// Host VM timings are not device frame rate, power or APK measurements.

import 'dart:convert';

import 'package:dsh_app/bunny/bunny_activity.dart';
import 'package:dsh_app/bunny/bunny_tasks.dart';
import 'package:dsh_app/bunny/bunny_v16_sequence.dart';
import 'package:flutter_test/flutter_test.dart';

import 'v16_support.dart';

const int _seed = 20261230;
const int _reps = 5;
const int _warmup = 2;

double _median(List<double> values) {
  final sorted = [...values]..sort();
  final mid = sorted.length ~/ 2;
  return sorted.length.isOdd ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

Map<String, dynamic> _measureAppend(
  int k,
  List<Map<String, dynamic>> loaded,
  List<Map<String, dynamic>> batch, {
  required bool withActivity,
}) {
  for (var i = 0; i < _warmup; i++) {
    final p = BunnyTaskProjection();
    p.append(loaded);
    p.append(batch);
    if (withActivity) bunnyTaskActivity(p.events);
  }
  final samples = <double>[];
  var itemsAdded = 0;
  var changed = 0;
  var fallbacks = 0;
  var retimeFallbacks = 0;
  var itemsAfter = 0;
  for (var i = 0; i < _reps; i++) {
    final p = BunnyTaskProjection();
    p.append(loaded);
    final before = p.items.length;
    final sw = Stopwatch()..start();
    final after = p.append(batch);
    if (withActivity) bunnyTaskActivity(p.events);
    sw.stop();
    samples.add(sw.elapsedMicroseconds / 1000.0);
    itemsAfter = after.length;
    itemsAdded = after.length - before;
    changed = p.changed.length;
    fallbacks = p.fullRebuildFallbacks;
    retimeFallbacks = p.retimeFallbacks;
  }
  final sorted = [...samples]..sort();
  double round3(double v) => (v * 1000).roundToDouble() / 1000;
  return <String, dynamic>{
    'id': 'loaded_50k_append_$k${withActivity ? '_with_activity' : '_projection_only'}',
    'n': samples.length,
    'warmup': _warmup,
    'medianMs': round3(_median(samples)),
    'minMs': round3(sorted.first),
    'maxMs': round3(sorted.last),
    'medianUs': round3(_median(samples) * 1000),
    'samplesMs': [for (final s in samples) round3(s)],
    'itemsAdded': itemsAdded,
    'itemsAfter': itemsAfter,
    'changed': changed,
    'fallbacks': fallbacks,
    'retimeFallbacks': retimeFallbacks,
  };
}

Map<String, dynamic> _appendWork(
  List<Map<String, dynamic>> loaded,
  List<Map<String, dynamic>> batch,
) {
  final counter = V16WorkCounter();
  final counted = v16CountingEvents(loaded, counter);
  final p = BunnyTaskProjection();
  p.append(counted);
  counter.reads = 0;
  counter.contains = 0;
  counter.iterations = 0;
  final before = p.items.length;
  final sw = Stopwatch()..start();
  final after = p.append(batch);
  bunnyTaskActivity(p.events);
  sw.stop();
  final delta = <String, dynamic>{
    'projectionOldMapReads': counter.reads,
    'projectionOldMapContains': counter.contains,
    'projectionOldMapIterations': counter.iterations,
    'projectionOldMapTotal': counter.total,
    'projectionAppendWorkMs': (sw.elapsedMicroseconds / 1000.0 * 1000).roundToDouble() / 1000,
  };
  final legacyCounter = V16WorkCounter();
  final legacyCounted = v16CountingEvents(loaded, legacyCounter);
  final legacyAll = [...legacyCounted, ...batch];
  bunnyBuildTaskTimeline(legacyAll);
  bunnyTaskActivity(legacyAll);
  return <String, dynamic>{
    'loadedEvents': loaded.length,
    'batch': batch.length,
    ...delta,
    'legacyOldMapReads': legacyCounter.reads,
    'legacyOldMapContains': legacyCounter.contains,
    'legacyOldMapIterations': legacyCounter.iterations,
    'legacyOldMapTotal': legacyCounter.total,
    'fallbacks': p.fullRebuildFallbacks,
    'changed': p.changed.length,
    'itemsAdded': after.length - before,
    'itemsAfter': after.length,
  };
}

Map<String, dynamic> _anchorCheck(
  List<Map<String, dynamic>> loaded,
  List<Map<String, dynamic>> batch,
) {
  final p = BunnyTaskProjection();
  p.append(loaded);
  final beforeItems = p.items;
  final anchorPos = beforeItems.length ~/ 2;
  final anchor = beforeItems[anchorPos];
  final anchorKey = (anchor.seq, 0);
  final lastOld = beforeItems.last;
  final lastOldPos = beforeItems.length - 1;
  final posBefore = beforeItems.position(anchorKey)!;
  final lastPosBefore = beforeItems.position((lastOld.seq, 0))!;
  p.append(batch);
  final afterItems = p.items;
  final posAfter = afterItems.position(anchorKey)!;
  final lastPosAfter = afterItems.position((lastOld.seq, 0))!;
  expect(posBefore, anchorPos);
  expect(lastPosBefore, lastOldPos);
  expect(posAfter, posBefore);
  expect(identical(afterItems[posAfter], anchor), isTrue);
  expect(lastPosAfter, lastPosBefore);
  expect(identical(afterItems[lastPosAfter], lastOld), isTrue);
  expect(afterItems.length, beforeItems.length + batch.length);
  expect(p.fullRebuildFallbacks, 0);
  return <String, dynamic>{
    'anchorSeq': anchor.seq,
    'anchorKind': anchor.kind.name,
    'positionBefore': posBefore,
    'positionAfter': posAfter,
    'anchorIdentityPreserved': identical(afterItems[posAfter], anchor),
    'lastOldSeq': lastOld.seq,
    'lastOldPositionBefore': lastPosBefore,
    'lastOldPositionAfter': lastPosAfter,
    'lengthBefore': beforeItems.length,
    'lengthAfter': afterItems.length,
    'fallbacks': p.fullRebuildFallbacks,
  };
}

Map<String, dynamic> _openWork(List<Map<String, dynamic>> input) {
  final counter = V16WorkCounter();
  final counted = v16CountingEvents(input, counter);
  final p = BunnyTaskProjection();
  final items = p.append(counted);
  bunnyTaskActivity(p.events);
  return <String, dynamic>{
    'loadedEvents': input.length,
    'copiedEvents': 0,
    'mapReads': counter.reads,
    'mapContainsKey': counter.contains,
    'mapIterations': counter.iterations,
    'totalMapOps': counter.total,
    'outputTimelineItems': items.length,
    'fallbacks': p.fullRebuildFallbacks,
  };
}

void main() {
  test('retest bench: default open 50k library vs loaded 50k append 1/8/10', () {
    final all = V16EventStream(seed: _seed).take(50008);
    final loaded50k = all.sublist(0, 50000);
    final latest50 = loaded50k.sublist(49950, 50000);

    final openDefault = v16Measure(
      'open_default_50k_db',
      reps: _reps,
      warmup: _warmup,
      body: () {
        final p = BunnyTaskProjection();
        p.append(latest50);
        bunnyTaskActivity(p.events);
      },
    );
    final openDefaultWork = _openWork(latest50)
      ..['dbTotalEvents'] = 50000
      ..['loadedEventsFromTailWindow'] = 50;

    final open50k = v16Measure(
      'open_50k_loaded_full_projection',
      reps: _reps,
      warmup: _warmup,
      body: () {
        final p = BunnyTaskProjection();
        p.append(loaded50k);
        bunnyTaskActivity(p.events);
      },
    );
    final open50kLegacy = v16Measure(
      'open_50k_loaded_legacy_full',
      reps: _reps,
      warmup: _warmup,
      body: () {
        bunnyBuildTaskTimeline(loaded50k);
        bunnyTaskActivity(loaded50k);
      },
    );

    final scenarios = <Map<String, dynamic>>[];
    for (final k in [1, 8, 10]) {
      final batch = [for (var j = 1; j <= k; j++) v16AssistantMessage(50000 + j, 'added $j')];
      final projectionOnly = _measureAppend(k, loaded50k, batch, withActivity: false);
      final withActivity = _measureAppend(k, loaded50k, batch, withActivity: true);
      final work = _appendWork(loaded50k, batch);
      expect(work['projectionOldMapTotal'], 0);
      expect(work['fallbacks'], 0);
      expect(work['changed'], k);
      expect(work['itemsAdded'], k);
      final anchor = _anchorCheck(loaded50k, batch);
      scenarios.add(<String, dynamic>{
        'append': k,
        'dbTotalEvents': 50000,
        'loadedEvents': 50000,
        'projectionOnly': projectionOnly,
        'withActivity': withActivity,
        'work': work,
        'anchor': anchor,
      });
    }

    final live = all[50000];
    final liveOnly = v16Measure(
      'live_only_build',
      reps: _reps,
      warmup: _warmup,
      body: () => bunnyBuildTaskTimeline([live]),
    );
    final worst64 = [for (var i = 1; i <= 70; i++) v16ToolFinished(i, 'never-started-$i')];
    final activityWorst = v16Measure(
      'activity_worst64',
      reps: _reps,
      warmup: _warmup,
      body: () => bunnyTaskActivity(worst64),
    );

    final payload = <String, dynamic>{
      'schema': 'bunny-v16-telegram-retest-bench/v1',
      'generatedAt': DateTime.now().toUtc().toIso8601String(),
      'seed': _seed,
      'warmup': _warmup,
      'reps': _reps,
      'n': _reps,
      'projection': 'BunnyTaskProjection',
      'note': 'In-process Flutter test VM microbenchmark on synthetic maps; medians in milliseconds. Not a device frame-rate, APK or power measurement.',
      'defaultOpen50kDb': {
        'dbTotalEvents': 50000,
        'loadedEvents': 50,
        'requestWindow': 'latest 50 events seq 49951..50000',
        'timing': openDefault,
        'work': openDefaultWork,
      },
      'loaded50kOpenFull': {
        'timingProjection': open50k,
        'timingLegacyFull': open50kLegacy,
        'note': 'Manual/loaded 50k comparison only; default UI open loads 50 and requires 1000 earlier pages to reach 50k.',
      },
      'loaded50kAppend': scenarios,
      'liveOnlyBuild': liveOnly,
      'activityWorst64': activityWorst,
    };
    // ignore: avoid_print
    print('V16TG|RETEST|${jsonEncode(payload)}');
  }, timeout: const Timeout(Duration(minutes: 10)));
}

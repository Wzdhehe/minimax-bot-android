// SPDX-License-Identifier: AGPL-3.0-only
// V16 timeline benchmark fixture. Synthetic events only; runs in the Flutter
// test VM. Reports wall-clock medians (n>=5), ranges and logical workload
// counters for loaded events, timeline items and activity scan.

import 'dart:convert';

import 'package:dsh_app/bunny/bunny_activity.dart';
import 'package:dsh_app/bunny/bunny_tasks.dart';
import 'package:flutter_test/flutter_test.dart';

import 'v16_support.dart';

const int _seed = 20261230;
const int _reps = 5;
const int _warmup = 2;

Map<String, dynamic> _builderWork(List<Map<String, dynamic>> input) {
  final counter = V16WorkCounter();
  final counted = v16CountingEvents(input, counter);
  final items = bunnyBuildTaskTimeline(counted);
  return <String, dynamic>{
    'loadedEvents': input.length,
    'copiedEvents': input.length,
    'rebuildTimelineOuterCopy': 1,
    'sortComparisonsMirror': v16SortComparisons(input),
    'mapReads': counter.reads,
    'mapContainsKey': counter.contains,
    'mapIterations': counter.iterations,
    'totalMapOps': counter.total,
    'outputTimelineItems': items.length,
    'renderedRowsProxy': items.length,
  };
}

Map<String, dynamic> _activityWork(List<Map<String, dynamic>> input) {
  final counter = V16WorkCounter();
  final counted = v16CountingEvents(input, counter);
  bunnyTaskActivity(counted);
  return <String, dynamic>{
    'scannedEvents': v16ActivityScanned(input),
    'maxWindow': 64,
    'mapReads': counter.reads,
    'mapContainsKey': counter.contains,
    'mapIterations': counter.iterations,
    'totalMapOps': counter.total,
  };
}

void main() {
  test('V16 timeline full rebuild and incremental comparison', () {
    final stream = V16EventStream(seed: _seed);
    final all = stream.take(50008);
    final scenarios = <Map<String, dynamic>>[];

    final sizes = <String, int>{'50': 50, '1k': 1000, '10k': 10000, '50k': 50000};
    for (final entry in sizes.entries) {
      final n = entry.value;
      final base = all.sublist(0, n);
      final single = all.sublist(0, n + 1);
      final batch = all.sublist(0, n + 8);
      final dbTotal = entry.key == '50' ? 50000 : n;
      final result = <String, dynamic>{
        'size': entry.key,
        'dbTotalEvents': dbTotal,
        'loadedEventsAfterOpen': entry.key == '50' ? 50 : n,
        'openFullBuild': v16Measure('open_${entry.key}', reps: _reps, warmup: _warmup, body: () => bunnyBuildTaskTimeline(base)),
        'append1FullBuild': v16Measure('append1_${entry.key}', reps: _reps, warmup: _warmup, body: () => bunnyBuildTaskTimeline(single)),
        'append8FullBuild': v16Measure('append8_${entry.key}', reps: _reps, warmup: _warmup, body: () => bunnyBuildTaskTimeline(batch)),
        'append1BuilderWork': _builderWork(single),
        'append8BuilderWork': _builderWork(batch),
        'append1ActivityScanWork': _activityWork(single),
        'append1ActivityScan': v16Measure('activity_${entry.key}', reps: _reps, warmup: _warmup, body: () => bunnyTaskActivity(single)),
      };

      if (n >= 1000) {
        double medianOf(List<double> xs) {
          final s = [...xs]..sort();
          final m = s.length ~/ 2;
          return s.length.isOdd ? s[m] : (s[m - 1] + s[m]) / 2;
        }

        Map<String, dynamic> incTime(List<Map<String, dynamic>> input, List<Map<String, dynamic>> extra) {
          for (var w = 0; w < _warmup; w++) {
            final inc = V16IncrementalTimeline();
            inc.append(base);
            inc.append(extra);
          }
          final samples = <double>[];
          for (var i = 0; i < _reps; i++) {
            final inc = V16IncrementalTimeline();
            inc.append(base);
            final sw = Stopwatch()..start();
            inc.append(extra);
            sw.stop();
            samples.add(sw.elapsedMicroseconds / 1000.0);
          }
          final sorted = [...samples]..sort();
          return {
            'n': samples.length,
            'warmup': _warmup,
            'medianMs': (medianOf(samples) * 1000).roundToDouble() / 1000,
            'minMs': (sorted.first * 1000).roundToDouble() / 1000,
            'maxMs': (sorted.last * 1000).roundToDouble() / 1000,
            'medianUs': (medianOf(samples) * 1000000).roundToDouble() / 1000,
            'samplesMs': [for (final s in samples) (s * 1000).roundToDouble() / 1000],
          };
        }

        final extra1 = all.sublist(n, n + 1);
        final extra8 = all.sublist(n, n + 8);
        // Verify candidate output equals the product full rebuild once per size.
        final incCheck = V16IncrementalTimeline();
        incCheck.append(base);
        final incItems = incCheck.append(extra1);
        final fullItems = bunnyBuildTaskTimeline([...base, ...extra1]);
        final diff = v16FirstDiff(fullItems, incItems);
        expect(diff, isNull, reason: 'incremental mismatch at ${entry.key}: $diff');
        result['incrementalOracle'] = {'matchesFullOnAppend1': diff == null, 'fallbacks': incCheck.fullRebuildFallbacks, 'draftCount': incCheck.draftCount};
        result['append1IncrementalCandidate'] = incTime(single, extra1);
        result['append8IncrementalCandidate'] = incTime(batch, extra8);
      }
      scenarios.add(result);
    }

    final live = all[50000];
    final liveOnly = v16Measure('live_only', reps: _reps, warmup: _warmup, body: () => bunnyBuildTaskTimeline([live]));
    final worst64 = [for (var i = 1; i <= 70; i++) v16ToolFinished(i, 'never-started-$i')];
    final activityWorst = v16Measure('activity_worst64', reps: _reps, warmup: _warmup, body: () => bunnyTaskActivity(worst64));

    final payload = <String, dynamic>{
      'schema': 'bunny-v16-telegram-bench/v1',
      'generatedAt': DateTime.now().toUtc().toIso8601String(),
      'seed': _seed,
      'reps': _reps,
      'warmup': _warmup,
      'note': 'In-process Flutter test VM microbenchmark on synthetic maps; medians in milliseconds. Not a device frame-rate, APK or power measurement.',
      'scenarios': scenarios,
      'liveOnlyBuild': liveOnly,
      'activityWorst64': {
        'timing': activityWorst,
        'work': _activityWork(worst64),
      },
    };
    // ignore: avoid_print
    print('V16TG|BENCH|${jsonEncode(payload)}');
  }, timeout: const Timeout(Duration(minutes: 10)));
}

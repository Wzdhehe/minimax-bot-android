// SPDX-License-Identifier: AGPL-3.0-only
// V16 retest row-plan probe: runs only in the disposable fixture copy that the
// product fixture script augments with V16Bench and the v16Nodes counter.
// Verifies actual product _TaskRows marks/positions/focus at 50k loaded and
// append 1/8/10 work, old-map access and node-copy bounds.

import 'dart:convert';

import 'package:dsh_app/bunny/bunny_activity.dart';
import 'package:dsh_app/bunny/bunny_task_detail.dart';
import 'package:dsh_app/bunny/bunny_v16_sequence.dart';
import 'package:flutter_test/flutter_test.dart';

import 'v16_support.dart';

double _median(List<double> values) {
  final sorted = [...values]..sort();
  final mid = sorted.length ~/ 2;
  return sorted.length.isOdd ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

Map<String, dynamic> _measureRows(
  List<Map<String, dynamic>> loaded,
  List<Map<String, dynamic>> batch,
  int k,
  int initialRows,
  int loadedItems,
) {
  const warmup = 2;
  const reps = 5;
  for (var i = 0; i < warmup; i++) {
    final b = V16Bench();
    b.append(loaded);
    b.append(batch);
  }
  final samples = <double>[];
  var nodes = 0;
  var writesDelta = 0;
  var changed = 0;
  var rows = 0;
  for (var i = 0; i < reps; i++) {
    final b = V16Bench();
    b.append(loaded);
    final w = b.writes;
    v16Nodes = 0;
    final sw = Stopwatch()..start();
    final count = b.append(batch);
    sw.stop();
    samples.add(sw.elapsedMicroseconds / 1000.0);
    nodes = v16Nodes;
    writesDelta = b.writes - w;
    changed = b.changed;
    rows = count;
    expect(b.notices, 2);
    expect(b.fallbacks, 0);
    expect(writesDelta, k);
    expect(changed, k);
    expect(rows, initialRows + k);
    expect(nodes, inInclusiveRange(k, 64 * k));
    expect(b.timeline.projection.items.length, loadedItems + k);
  }
  final sorted = [...samples]..sort();
  double round3(double v) => (v * 1000).roundToDouble() / 1000;
  return <String, dynamic>{
    'n': samples.length,
    'warmup': warmup,
    'medianMs': round3(_median(samples)),
    'minMs': round3(sorted.first),
    'maxMs': round3(sorted.last),
    'samplesMs': [for (final s in samples) round3(s)],
    'rowsBefore': initialRows,
    'rowsAfter': rows,
    'rowWritesDelta': writesDelta,
    'changed': changed,
    'nodeCopies': nodes,
    'fallbacks': 0,
  };
}

void main() {
  test('50k loaded product row plan: append 1/8/10 rows, nodes, old maps and focus', () {
    final all = V16EventStream(seed: 20261230).take(50008);
    final loaded = all.sublist(0, 50000);
    final probe = V16Bench();
    final initialRows = probe.append(loaded);
    final loadedItems = probe.timeline.projection.items.length;
    expect(probe.fallbacks, 0);
    expect(probe.notices, 1);
    final focusId = probe.timeline.projection.requests.isEmpty
        ? null
        : probe.timeline.projection.requests.first;
    probe.verify(null);
    if (focusId != null) probe.verify(focusId);

    final scenarios = <Map<String, dynamic>>[];
    for (final k in [1, 8, 10]) {
      final batch = [for (var j = 1; j <= k; j++) v16AssistantMessage(50000 + j, 'added $j')];
      final timing = _measureRows(loaded, batch, k, initialRows, loadedItems);

      // Old counted maps must not be read by the incremental append or activity scan.
      final counter = V16WorkCounter();
      final counted = v16CountingEvents(loaded, counter);
      final countedBench = V16Bench();
      countedBench.append(counted);
      counter.reads = 0;
      counter.contains = 0;
      counter.iterations = 0;
      final writesBefore = countedBench.writes;
      v16Nodes = 0;
      final rows = countedBench.append(batch);
      bunnyTaskActivity(countedBench.timeline.projection.events);
      expect(counter.total, 0);
      expect(countedBench.notices, 2);
      expect(countedBench.fallbacks, 0);
      expect(countedBench.writes - writesBefore, k);
      expect(countedBench.changed, k);
      expect(rows, initialRows + k);
      final countedNodes = v16Nodes;
      expect(countedNodes, inInclusiveRange(k, 64 * k));

      // Full row/mark/position verification and one-rank focus hiding at 50k.
      final verifyBench = V16Bench();
      verifyBench.append(loaded);
      verifyBench.append(batch);
      verifyBench.verify(null);
      if (focusId != null) verifyBench.verify(focusId);

      scenarios.add(<String, dynamic>{
        'append': k,
        'timing': timing,
        'oldMapReads': counter.reads,
        'oldMapContains': counter.contains,
        'oldMapIterations': counter.iterations,
        'oldMapTotal': counter.total,
        'nodeCopies': countedNodes,
        'rowWritesDelta': countedBench.writes - writesBefore,
        'rowPlanVerified': true,
        'focusRequestId': focusId,
        'focusVerified': focusId != null,
      });
    }

    final payload = <String, dynamic>{
      'schema': 'bunny-v16-telegram-retest-plan/v1',
      'seed': 20261230,
      'warmup': 2,
      'reps': 5,
      'n': 5,
      'loadedEvents': loaded.length,
      'rowsAtLoad': initialRows,
      'itemsAtLoad': loadedItems,
      'focusRequestId': focusId,
      'scenarios': scenarios,
      'note': 'Actual product _TaskRows/_TaskRowIndex via disposable fixture augmentation; synthetic host VM only.',
    };
    // ignore: avoid_print
    print('V16TG|RETEST-PLAN|${jsonEncode(payload)}');
  }, timeout: const Timeout(Duration(minutes: 10)));
}

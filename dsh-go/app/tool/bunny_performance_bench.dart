// SPDX-License-Identifier: AGPL-3.0-only
// Host-only comparative microbenchmark. No UI, engine, native channel or timers.
import 'dart:convert';
import 'dart:io';

import 'package:dsh_app/bunny/bunny_frame_window.dart';

void main(List<String> args) {
  final enabled = args.contains('--enabled');
  const n = 100000;
  final window = FrameWindow(0, 1000000000);
  final legacy = <String, int>{};
  void batch(int k) {
    for (var i = k; i < k + 10; i++) {
      final ui = i % 37 == 0 ? 19000 : 3000;
      final raster = i % 101 == 0 ? 12000 : 2000;
      legacy['count'] = (legacy['count'] ?? 0) + 1;
      if (ui > (legacy['maxBuildUs'] ?? 0)) legacy['maxBuildUs'] = ui;
      if (raster > (legacy['maxRasterUs'] ?? 0)) legacy['maxRasterUs'] = raster;
      for (final limit in const [8333, 16667, 33333]) {
        if (ui > limit || raster > limit) {
          final key = 'over${limit}Us';
          legacy[key] = (legacy[key] ?? 0) + 1;
        }
      }
      if (enabled) {
        if (i % 100 == 0) {
          window.mark(i * 8333, Scene.mainChat.bit | (i % 200 == 0 ? Scene.scroll.bit : Scene.fling.bit), 120);
        }
        window.add(i * 8333, ui, raster, ui + raster + 1500);
      }
    }
  }

  final before = ProcessInfo.currentRss;
  final sw = Stopwatch()..start();
  for (int i = 0; i < n; i += 10) {
    batch(i);
  }
  sw.stop();
  final rss = ProcessInfo.currentRss;
  final file = {
    'frameStages': legacy,
    'performance': enabled
        ? {'sceneTimeline': window.timeline(), ...summarizeFrames(window.snapshot(), 0)}
        : {'state': 'off'},
  };
  stdout.writeln(
    jsonEncode({
      'enabled': enabled,
      'frames': n,
      'batches': n ~/ 10,
      'retained': window.count,
      'marks': window.marks,
      'ingestWallUs': sw.elapsedMicroseconds,
      'rssBefore': before,
      'rssAfter': rss,
      'subsetPrettyJsonBytes': utf8.encode(const JsonEncoder.withIndent('  ').convert(file)).length,
    }),
  );
}

// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_frame_window.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('delayed batches, route, separate stages and changing display', () {
    final w = FrameWindow(0, 100000);
    w.mark(0, Scene.mainChat.bit, 60);
    w.mark(20000, Scene.taskChat.bit | Scene.fling.bit, 120);
    w.mark(60000, Scene.settings.bit, null);
    w.add(0, 10000, 11000, 25000);
    w.add(21000, 8400, 4000, 15000);
    w.add(32000, 5000, 18000, 24000);
    w.add(42000, 9000, 9000, 19000);
    w.add(62000, 99000, 99000, 210000);
    final s = summarizeFrames(w.snapshot(), 0);
    final f = s['frames'] as Map;
    expect(f['overBudget'], 3);
    expect(f['severe'], 1);
    expect(f['uiOver'], 2);
    expect(f['rasterOver'], 2);
    expect(f['unknownBudget'], 1);
    expect(f['maxConsecutive'], 3);
    expect((f['buildUs'] as Map)['p50'], 9000);
    expect(((s['scenes'] as Map)['mainChat'] as Map)['overBudget'], 0);
    expect(((s['scenes'] as Map)['fling'] as Map)['count'], 3);
    expect(w.changes, 2);
  });
  test('empty and late, unknown and 90/144 Hz', () {
    final w = FrameWindow(20, 200);
    expect((summarizeFrames(w.snapshot(), 20)['frames'] as Map)['count'], 0);
    w.mark(20, 1, 90);
    w.mark(50, 1, 144);
    w.mark(85, 1, double.nan);
    w.stopped = 100;
    for (final t in [1, 25, 55, 90, 110]) {
      w.add(t, 8000, 0, 8000);
    }
    expect(w.count, 3);
    expect(w.over, 1);
    expect(w.budgeted, 2);
  });
  test('100k frames, bounded event history, evicted associations unknown', () {
    final w = FrameWindow(0, 200000);
    for (int i = 0; i < 100000; i++) {
      w.mark(i, i.isEven ? 1 : 2, 120);
      w.add(i, 100, 100, 500);
    }
    w.add(0, 100, 100, 500);
    expect(w.count, 10000);
    expect(w.discarded, 90001);
    expect(w.marks, 512);
    expect(w.missingMarks, 1);
    expect(w.snapshot().last.tags, Scene.unknown.bit);
  });
}

// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:collection';

enum Scene {
  mainChat,
  taskChat,
  settings,
  sidebar,
  idle,
  scroll,
  fling,
  stream,
  thinking,
  history,
  approval,
  browser,
  widgets,
  keyboard,
  transition,
  background,
  unknown,
  settingsDetail,
  opening,
  returning,
  backGesture,
}

extension SceneBit on Scene {
  int get bit => 1 << index;
}

typedef _Mark = ({int at, int tags, double? hz});
typedef FrameRow = ({int at, int ui, int raster, int span, int tags, double? hz});

double? displayHz(double? hz) => hz != null && hz.isFinite && hz >= 20 && hz <= 500 ? hz : null;

class FrameWindow {
  FrameWindow(this.start, this.deadline);
  final int start, deadline;
  int? stopped;
  static const capacity = 10000;
  final _marks = ListQueue<_Mark>();
  final _frames = ListQueue<FrameRow>();
  int discarded = 0, missingMarks = 0, invalid = 0, changes = 0;
  int over = 0, budgeted = 0, batches = 0, callbackUs = 0, maxCallbackUs = 0;
  int get count => _frames.length;
  int get marks => _marks.length;

  void mark(int at, int tags, double? rate) {
    if (at < start || at > deadline || stopped != null) return;
    final hz = displayHz(rate);
    if (_marks.isNotEmpty) {
      final last = _marks.last;
      if (at < last.at || (last.tags == tags && last.hz == hz)) return;
      if (last.hz != hz) changes++;
    }
    if (_marks.length == 512) _marks.removeFirst();
    _marks.add((at: at, tags: tags, hz: hz));
  }

  // Android engine monotonic buildStart, never report delivery time.
  void add(int at, int ui, int raster, int span) {
    if (at < start || at > (stopped ?? deadline)) return;
    if (ui < 0 || raster < 0 || span < 0) {
      invalid++;
      return;
    }
    var lo = 0, hi = _marks.length;
    while (lo < hi) {
      final mid = (lo + hi) >> 1;
      if (_marks.elementAt(mid).at <= at) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    final m = lo == 0 ? null : _marks.elementAt(lo - 1);
    if (m == null) missingMarks++;
    final hz = m?.hz;
    if (hz != null) {
      budgeted++;
      if (ui * hz > 1000000 || raster * hz > 1000000) over++;
    }
    if (_frames.length == capacity) {
      final old = _frames.removeFirst();
      final prior = old.hz;
      if (prior != null) {
        budgeted--;
        if (old.ui * prior > 1000000 || old.raster * prior > 1000000) over--;
      }
      discarded++;
    }
    _frames.add((at: at, ui: ui, raster: raster, span: span, tags: m?.tags ?? Scene.unknown.bit, hz: hz));
  }

  List<FrameRow> snapshot() => _frames.toList(growable: false);
  List<Map<String, Object>> timeline() => [
    for (final m in _marks)
      {
        'offsetUs': m.at - start,
        'hz': m.hz ?? 'UNKNOWN',
        'scenes': [
          for (final s in Scene.values)
            if (m.tags & s.bit != 0) s.name,
        ],
      },
  ];
}

Map<String, int?> _percentiles(List<int> values) {
  values.sort();
  return {
    for (final p in [50, 90, 95, 99, 100])
      p == 100 ? 'max' : 'p$p': values.isEmpty ? null : values[(p * values.length - 1) ~/ 100],
  };
}

// Only run during summary/export. Scene counters overlap intentionally.
Map<String, Object> summarizeFrames(List<FrameRow> rows, int start) {
  rows.sort((a, b) => a.at.compareTo(b.at));
  // Only at export. Keep the raw frequency for budget math (e.g. 119.88 Hz).
  String band(double? hz) {
    if (hz == null) return 'unknown';
    for (final target in const [60, 90, 120]) {
      if ((hz - target).abs() <= 1) return '$target';
    }
    return 'other';
  }

  Map<String, Object?> stats(Scene? scene, [String? rate]) {
    final groups = <String>{};
    final ui = <int>[], raster = <int>[], span = <int>[];
    int slowUi = 0, slowRaster = 0, over = 0, severe = 0, run = 0, longest = 0, unknown = 0;
    int? last;
    for (final r in rows) {
      if ((scene != null && r.tags & scene.bit == 0) || (rate != null && band(r.hz) != rate)) {
        run = 0;
        continue;
      }
      if (rate == null) groups.add(band(r.hz));
      ui.add(r.ui);
      raster.add(r.raster);
      span.add(r.span);
      final hz = r.hz;
      if (hz == null) {
        unknown++;
        run = 0;
        continue;
      }
      final a = r.ui * hz, b = r.raster * hz;
      if (a > 1000000) slowUi++;
      if (b > 1000000) slowRaster++;
      if (a > 2000000 || b > 2000000) severe++;
      if (a > 1000000 || b > 1000000) {
        over++;
        if (last == null || r.at - last > 250000) run = 0;
        run++;
        if (run > longest) longest = run;
      } else {
        run = 0;
      }
      last = r.at;
    }
    return {
      'count': ui.length,
      'unknownBudget': unknown,
      'uiOver': slowUi,
      'rasterOver': slowRaster,
      'overBudget': over,
      'overBudgetPercent': ui.length == unknown ? null : (10000 * over / (ui.length - unknown)).round() / 100,
      if (rate == null) 'byRefreshHz': {for (final key in groups) key: stats(scene, key)},
      'severe': severe,
      'maxConsecutive': longest,
      'buildUs': _percentiles(ui),
      'rasterUs': _percentiles(raster),
      'totalSpanUs': _percentiles(span),
    };
  }

  // Rank by the slower stage against that frame's budget, never by their sum.
  double pressure(FrameRow r) => (r.ui > r.raster ? r.ui : r.raster) * (r.hz ?? 0);
  final spikes = rows.where((r) => pressure(r) > 1000000).toList()..sort((a, b) => pressure(b).compareTo(pressure(a)));
  final rates = <double>{};
  var mask = 0;
  for (final r in rows) {
    mask |= r.tags;
    if (r.hz != null) rates.add(r.hz!);
  }
  return {
    'frames': {
      ...stats(null),
      if (rows.isNotEmpty) ...{'firstUs': rows.first.at - start, 'lastUs': rows.last.at - start},
    },
    'scenes': {
      for (final s in Scene.values)
        if (mask & s.bit != 0) s.name: stats(s),
    },
    'worstStages': [
      for (final r in spikes.take(12))
        {
          'offsetUs': r.at - start,
          'hz': r.hz!,
          'buildUs': r.ui,
          'rasterUs': r.raster,
          'spanUs': r.span,
          'scenes': [
            for (final s in Scene.values)
              if (r.tags & s.bit != 0) s.name,
          ],
        },
    ],
    'budgets': [
      for (final hz in rates) {'hz': hz, 'budgetUs': 1000000 / hz},
    ],
  };
}

// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:math' as math;
import 'dart:ui';

typedef Knob = (String, double, double, double);
const controls = <String, List<Knob>>{
  'sine': [('A', 0, 5, 1), ('ω', 0, 6, 1), ('φ', -3.142, 3.142, 0)],
  'pid': [('Kp', 0, 8, 3), ('Ki', 0, 6, 1), ('Kd', 0, 4, 0.4)],
  'rc': [('R kΩ', .1, 10, 1), ('C μF', 1, 1000, 100), ('V', 1, 24, 5)],
  'ac': [('Hz', 10, 100, 50), ('V', 1, 400, 220), ('φ', -3.142, 3.142, 0)],
  'projectile': [('v m/s', 1, 80, 20), ('θ °', 1, 89, 45), ('g m/s²', 1, 20, 9.81)],
  'spring': [('m kg', .2, 10, 1), ('c Ns/m', 0, 5, .3), ('k N/m', 1, 50, 10)],
  'interest': [('P', 100, 100000, 10000), ('%', 0, 25, 5), ('N', 1, 50, 10)],
  'matrix': [('a', -3, 3, 1), ('b', -3, 3, 0), ('c', -3, 3, 0), ('d', -3, 3, 1)],
  'force': [('F N', 0, 50, 10), ('m kg', 1, 20, 2)],
};

class Plot {
  const Plot(this.lines, {this.note = '', this.names = const [], this.labels = const [], this.type = 'line'});
  final List<List<Offset>> lines;
  final String note, type;
  final List<String> names, labels;
}

String number(num n) =>
    n.abs() >= 10000 ? n.toStringAsPrecision(4) : n.toStringAsFixed(2).replaceFirst(RegExp(r'\.?0+$'), '');
Plot simulation(String mode, List<double> p) {
  final a = p[0], b = p[1], c = p.length > 2 ? p[2] : 0.0;
  List<Offset> sample(double end, double Function(double) f, {int n = 240}) => List.generate(n + 1, (i) {
    final x = end * i / n;
    return Offset(x, f(x));
  });
  switch (mode) {
    case 'sine':
      return Plot([sample(4 * math.pi, (x) => a * math.sin(b * x + c))], note: 'A sin(ωx + φ)');
    case 'ac':
      return Plot(
        [for (int i = 0; i < 3; i++) sample(.06, (t) => b * math.sin(2 * math.pi * a * t + c - i * 2 * math.pi / 3))],
        names: ['A', 'B', 'C'],
        note: 't (s)  ·  Δφ = 120°',
      );
    case 'rc':
      final tau = a * b / 1000;
      return Plot(
        [sample(5 * tau, (t) => c * (1 - math.exp(-t / tau))), sample(5 * tau, (t) => c * math.exp(-t / tau))],
        note: 'τ = ${number(tau * 1000)} ms   ·   t (s)',
        names: ['↗ V', '↘ V'],
      );
    case 'pid':
      // y'' + y' + y = u, unit step, derivative on measurement.
      double y = 0, v = 0, sum = 0, peak = 0;
      final out = <Offset>[];
      for (int i = 0; i <= 6000; i++) {
        if (i % 20 == 0) out.add(Offset(i * .002, y));
        final e = 1 - y;
        sum += e * .002;
        v += .002 * (a * e + b * sum - c * v - v - y);
        y += .002 * v;
        peak = math.max(peak, y);
      }
      return Plot(
        [
          out,
          [const Offset(0, 1), const Offset(12, 1)],
        ],
        names: ['y', 'r'],
        note: 'max(y−1, 0) = ${number(math.max(peak - 1, 0) * 100)}% · 12 s',
      );
    case 'projectile':
      final u = a * math.cos(b * math.pi / 180), v = a * math.sin(b * math.pi / 180);
      return Plot([
        sample(2 * u * v / c, (x) => v * x / u - .5 * c * (x / u) * (x / u)),
      ], note: 'x (m) · t = ${number(2 * v / c)} s');
    case 'spring':
      final z = b / (2 * a), q = c / a - z * z;
      return Plot([
        sample(10, (t) {
          if (q.abs() < 1e-8) return (1 + z * t) * math.exp(-z * t);
          final w = math.sqrt(q.abs());
          if (q < 0) return ((1 + z / w) * math.exp((-z + w) * t) + (1 - z / w) * math.exp((-z - w) * t)) / 2;
          return math.exp(-z * t) * (math.cos(w * t) + z / w * math.sin(w * t));
        }),
      ], note: 'mx″ + cx′ + kx = 0 · t (s)');
    case 'interest':
      return Plot([
        sample(c.roundToDouble(), (t) => a * math.pow(1 + b / 100, t), n: c.round()),
      ], note: 'P(1+r)ⁿ = ${number(a * math.pow(1 + b / 100, c.round()))}');
    case 'matrix':
      const square = [Offset.zero, Offset(1, 0), Offset(1, 1), Offset(0, 1), Offset.zero];
      return Plot(
        [
          square,
          [for (final v in square) Offset(a * v.dx + b * v.dy, c * v.dx + p[3] * v.dy)],
        ],
        note: 'det = ${number(a * p[3] - b * c)}',
        names: ['I', 'M'],
      );
    case 'force':
      return Plot([sample(5, (t) => .5 * a / b * t * t)], note: 'a = ${number(a / b)} m/s² · t (s)');
    default:
      throw const FormatException();
  }
}

void require(bool condition) {
  if (!condition) throw const FormatException();
}

String label(dynamic v, {int limit = 48}) {
  require(
    v is String &&
        v.trim().isNotEmpty &&
        v.length <= limit &&
        !RegExp(r'[\x00-\x1f\u202a-\u202e\u2066-\u2069]').hasMatch(v),
  );
  return v as String;
}

double value(dynamic v) {
  require(v is num && v.isFinite && v.abs() <= 1e9);
  return (v as num).toDouble();
}

class Scene {
  Scene(Map<String, dynamic> m) : mode = label(m['mode']) {
    final knobs = controls[mode];
    if (knobs != null) {
      final initial = m['values'] as List?;
      require(initial == null || initial.length == knobs.length);
      for (int i = 0; i < knobs.length; i++) {
        final k = knobs[i];
        final n = initial == null ? k.$4 : value(initial[i]);
        require(n >= k.$2 && n <= k.$3);
        params.add(n);
      }
    } else if (mode == 'form' || mode == 'flow') {
      final entries = m[mode == 'form' ? 'fields' : 'nodes'] as List;
      require(entries.isNotEmpty && entries.length <= 8);
      for (final e in entries) {
        labels.add(label(e));
      }
      require(labels.toSet().length == labels.length);
      if (mode == 'flow') {
        for (final e in (m['details'] ?? entries) as List) {
          details.add(label(e, limit: 400));
        }
        require(details.length == labels.length);
      }
    } else {
      require(['line', 'area', 'scatter', 'bar', 'pie', 'radar', 'dashboard'].contains(mode));
      final rows = m['series'] as List;
      require(rows.isNotEmpty && rows.length <= 6);
      for (final row in rows) {
        names.add(label(row['name']));
        final points = row['values'] as List;
        require(points.isNotEmpty && points.length <= 256 && (lines.isEmpty || points.length == lines.first.length));
        final line = <Offset>[];
        for (final v in points) {
          final point = v is List && v.length == 2
              ? Offset(value(v.first), value(v.last))
              : Offset(line.length.toDouble(), value(v));
          if (mode == 'pie' || mode == 'radar') require(point.dy >= 0 && points.length <= 24);
          line.add(point);
        }
        lines.add(line);
      }
      if (mode == 'pie') require(lines.length == 1 && lines.first.any((v) => v.dy > 0));
      if (mode == 'radar') require(lines.first.length >= 3);
      for (final v in (m['labels'] ?? []) as List) {
        labels.add(label(v));
      }
      require(labels.isEmpty || labels.length == lines.first.length);
    }
    if (m['prompt'] != null) prompt = label(m['prompt'], limit: 500);
    if (m['url'] != null) url = label(m['url'], limit: 800);
  }
  final String mode;
  String? prompt, url;
  final params = <double>[];
  final labels = <String>[], details = <String>[], names = <String>[];
  final lines = <List<Offset>>[];
  Plot plot(int until) => params.isNotEmpty
      ? simulation(mode, params)
      : Plot([for (final l in lines) l.take(until).toList()], type: mode, names: names, labels: labels);
}

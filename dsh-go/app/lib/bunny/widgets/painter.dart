// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:math' as math;

import 'package:flutter/material.dart';

import 'plots.dart';

Color seriesColor(int i, ColorScheme scheme) => [
  scheme.primary,
  scheme.brightness == Brightness.dark ? const Color(0xff65dfc7) : const Color(0xff00897b),
  const Color(0xffeb8844),
  const Color(0xffb579db),
  const Color(0xffe86486),
  const Color(0xff5389fc),
][i % 6];

class PlotPainter extends CustomPainter {
  PlotPainter(this.plot, this.colors, this.hidden, this.progress, this.cursor, this.zoom, this.pan);
  final Plot plot;
  final ColorScheme colors;
  final Set<int> hidden;
  final double progress, zoom, pan;
  final Offset? cursor;
  @override
  void paint(Canvas canvas, Size size) {
    if (size.width < 65 || size.height < 50) return;
    final box = Rect.fromLTRB(34, 14, size.width - 15, size.height - 24);
    final ink = Paint()
      ..strokeCap = StrokeCap.round
      ..strokeJoin = StrokeJoin.round;
    final grid = colors.outlineVariant.withValues(alpha: .52);
    void text(String s, Offset at, {Color? color}) {
      final t = TextPainter(
        text: TextSpan(
          text: s,
          style: TextStyle(fontSize: 10, color: color ?? colors.onSurfaceVariant),
        ),
        textDirection: TextDirection.ltr,
        maxLines: 1,
        ellipsis: '…',
      )..layout(maxWidth: size.width * .82);
      t.paint(canvas, Offset(at.dx.clamp(0, size.width - t.width), at.dy.clamp(0, size.height - t.height)));
      t.dispose();
    }

    void line(Offset a, Offset b, Color color, [double width = 1]) {
      canvas.drawLine(
        a,
        b,
        ink
          ..color = color
          ..strokeWidth = width,
      );
    }

    final lines = plot.lines;
    if (lines.isEmpty) return;
    if (plot.type == 'pie' || plot.type == 'radar') {
      final center = Offset(size.width / 2, size.height / 2);
      final radius = math.min(box.width, box.height) * .45 * zoom;
      final n = lines.first.length;
      final maxY = math.max(1.0, lines.expand((l) => l).map((v) => v.dy).reduce(math.max));
      Offset polar(int i, double scale) =>
          center + Offset.fromDirection(2 * math.pi * i / n - math.pi / 2, radius * scale);
      if (plot.type == 'pie') {
        final sum = lines.first.fold<double>(0, (v, p) => v + p.dy);
        var angle = -math.pi / 2;
        for (int i = 0; i < n; i++) {
          final arc = lines.first[i].dy / sum * 2 * math.pi;
          canvas.drawArc(
            Rect.fromCircle(center: center, radius: radius),
            angle,
            arc,
            true,
            ink
              ..color = seriesColor(i, colors)
              ..style = PaintingStyle.fill,
          );
          angle += arc;
        }
        canvas.drawCircle(center, radius * .52, ink..color = colors.surfaceContainerLow);
        text(number(sum), center - const Offset(15, 7));
      } else {
        for (int i = 0; i < n; i++) {
          line(center, polar(i, 1), grid);
          for (int k = 1; k <= 4; k++) {
            line(polar(i, k / 4), polar(i + 1, k / 4), grid);
          }
          text(plot.labels.isEmpty ? '${i + 1}' : plot.labels[i], polar(i, 1.1));
        }
        for (int j = 0; j < lines.length; j++) {
          if (hidden.contains(j)) continue;
          final path = Path()..addPolygon([for (int i = 0; i < n; i++) polar(i, lines[j][i].dy / maxY)], true);
          final color = seriesColor(j, colors);
          canvas.drawPath(
            path,
            ink
              ..color = color.withValues(alpha: .13)
              ..style = PaintingStyle.fill,
          );
          canvas.drawPath(
            path,
            ink
              ..color = color
              ..style = PaintingStyle.stroke
              ..strokeWidth = 2,
          );
        }
      }
      return;
    }
    final all = lines.expand((l) => l);
    var left = all.first.dx, right = left, low = 0.0, high = 0.0;
    for (final p in all) {
      left = math.min(left, p.dx);
      right = math.max(right, p.dx);
      low = math.min(low, p.dy);
      high = math.max(high, p.dy);
    }
    final bars = plot.type == 'bar' || plot.type == 'dashboard';
    if (bars) {
      left -= .5;
      right += .5;
    }
    if (high - low < 1e-9) high = low + 1;
    if (right - left < 1e-9) right = left + 1;
    final span = (right - left) / zoom;
    left += (right - left - span) * pan;
    double x(double v) => box.left + box.width * ((v - left) / span);
    double y(double v) => box.bottom - box.height * ((v - low) / (high - low));
    Offset point(Offset p) => Offset(x(p.dx), y(p.dy));
    for (int i = 0; i <= 4; i++) {
      final v = low + (high - low) * i / 4;
      line(Offset(box.left, y(v)), Offset(box.right, y(v)), grid);
      text(number(v), Offset(0, y(v) - 6));
    }
    line(Offset(box.left, y(0)), Offset(box.right, y(0)), colors.outline);
    text(number(left), box.bottomLeft + const Offset(0, 5));
    text(number(left + span), box.bottomRight + const Offset(-15, 5));
    canvas.save();
    canvas.clipRect(box.inflate(5));
    double dist = double.infinity;
    String? tip;
    Offset? focus;
    for (int j = 0; j < lines.length; j++) {
      if (hidden.contains(j)) continue;
      final color = seriesColor(j, colors);
      final data = lines[j];
      final path = Path();
      for (int i = 0; i < data.length; i++) {
        final o = point(data[i]);
        if (cursor != null && (cursor! - o).distanceSquared < dist) {
          dist = (cursor! - o).distanceSquared;
          focus = o;
          tip = '${plot.labels.isEmpty ? number(data[i].dx) : plot.labels[i]} · ${number(data[i].dy)}';
        }
        if (i == 0) {
          path.moveTo(o.dx, o.dy);
        } else {
          path.lineTo(o.dx, o.dy);
        }
        if (bars) {
          final w = box.width * .72 / data.length * zoom / lines.length;
          final dx = o.dx + (j - (lines.length - 1) / 2) * w;
          line(Offset(dx, y(0)), Offset(dx, o.dy), color, math.max(.5, w * .83));
        } else if (plot.type == 'scatter' || data.length == 1) {
          canvas.drawCircle(
            o,
            3,
            ink
              ..color = color
              ..style = PaintingStyle.fill,
          );
        }
      }
      if (!bars && plot.type != 'scatter') {
        canvas.drawPath(
          path,
          ink
            ..color = color
            ..style = PaintingStyle.stroke
            ..strokeWidth = 2.2,
        );
        if (plot.type == 'area') {
          path.lineTo(x(data.last.dx), y(0));
          path.lineTo(x(data.first.dx), y(0));
          path.close();
          canvas.drawPath(
            path,
            ink
              ..color = color.withValues(alpha: .16)
              ..style = PaintingStyle.fill,
          );
        }
        if (progress >= 0 && j == 0) {
          final ball = point(data[((data.length - 1) * progress).round()]);
          canvas.drawCircle(
            ball,
            6,
            ink
              ..color = color
              ..style = PaintingStyle.fill,
          );
        }
      }
    }
    canvas.restore();
    if (focus != null && tip != null) {
      canvas.drawCircle(
        focus,
        4,
        ink
          ..color = colors.primary
          ..style = PaintingStyle.fill,
      );
      text(tip, Offset(box.left, 0), color: colors.primary);
    }
  }

  @override
  bool shouldRepaint(PlotPainter old) => true;
}

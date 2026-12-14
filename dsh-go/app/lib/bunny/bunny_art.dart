// SPDX-License-Identifier: AGPL-3.0-only
import 'package:flutter/material.dart';

/// Draw the same face at avatar size and in the empty conversation.
class BunnyArt extends StatelessWidget {
  const BunnyArt({super.key, this.avatar = false});
  final bool avatar;

  @override
  Widget build(BuildContext context) => RepaintBoundary(
    child: CustomPaint(
      size: avatar ? const Size.square(32) : const Size(208, 156),
      painter: _BunnyPainter(avatar, Theme.of(context).brightness == Brightness.dark),
    ),
  );
}

class _BunnyPainter extends CustomPainter {
  const _BunnyPainter(this.avatar, this.dark);
  final bool avatar, dark;

  @override
  void paint(Canvas canvas, Size size) {
    canvas.save();
    canvas.scale(size.width / (avatar ? 126 : 208));
    if (avatar) canvas.translate(-41, -9);
    const ink = Color(0xff372b57);
    final paint = Paint();
    void fill(Path path, Color color) => canvas.drawPath(path, paint..color = color);
    void dot(double x, double y, double radius, Color color) =>
        canvas.drawCircle(Offset(x, y), radius, paint..color = color);
    void sparkle(double x, double y, double r, Color color) {
      final path = Path()..moveTo(x, y - r);
      for (final d in [Offset(r, 0), Offset(0, r), Offset(-r, 0), Offset(0, -r)]) {
        path.quadraticBezierTo(x, y, x + d.dx, y + d.dy);
      }
      fill(path, color);
    }

    if (!avatar) {
      canvas.drawOval(
        const Rect.fromLTWH(51, 130, 106, 9),
        paint..color = dark ? const Color(0xff343045) : const Color(0xffe6e1fa),
      );
      final lavender = dark ? const Color(0xffb9a4ff) : const Color(0xff8a72ec);
      sparkle(39, 64, 12, lavender);
      sparkle(166, 35, 8, lavender);
      sparkle(174, 93, 14, const Color(0xffffb44c));
      dot(56, 32, 3, const Color(0xffffc769));
      dot(189, 69, 2, lavender);
      dot(29, 101, 2, lavender);
    } else {
      dot(104, 72, 63, dark ? const Color(0xff4c416b) : const Color(0xffe7e0ff));
    }
    canvas.translate(104, 86);
    canvas.rotate(-.09);
    final head = Path()
      ..moveTo(-34, -21)
      ..cubicTo(-61, -82, -20, -96, -12, -32)
      ..quadraticBezierTo(0, -34, 12, -32)
      ..cubicTo(24, -98, 63, -73, 33, -21)
      ..cubicTo(70, 15, 43, 43, 0, 43)
      ..cubicTo(-47, 43, -69, 14, -34, -21)
      ..close();
    canvas.drawPath(
      head,
      Paint()
        ..style = PaintingStyle.stroke
        ..strokeWidth = avatar ? 4 : 2
        ..color = const Color(0xffb2a1ee),
    );
    canvas.drawPath(
      head,
      Paint()
        ..shader = const RadialGradient(
          center: Alignment(-.28, -.2),
          radius: .74,
          colors: [Colors.white, Color(0xfffcfaff), Color(0xffd1c5ff)],
          stops: [0, .66, 1],
        ).createShader(const Rect.fromLTWH(-51, -75, 102, 120)),
    );
    for (final direction in [-1.0, 1.0]) {
      canvas.save();
      canvas.scale(direction, 1);
      fill(
        Path()
          ..moveTo(19, -31)
          ..cubicTo(29, -76, 46, -64, 28, -26)
          ..close(),
        const Color(0xffffc1cf),
      );
      canvas.drawOval(const Rect.fromLTWH(15, -4, 9, 14), paint..color = ink);
      dot(18, -.5, 1.5, Colors.white);
      canvas.drawOval(const Rect.fromLTWH(24, 10, 14, 7), paint..color = const Color(0xffffb5c6));
      canvas.drawPath(
        Path()
          ..moveTo(0, 9)
          ..quadraticBezierTo(4, 16, 8, 10),
        Paint()
          ..style = PaintingStyle.stroke
          ..strokeCap = StrokeCap.round
          ..strokeWidth = 2.5
          ..color = ink,
      );
      canvas.restore();
    }
    dot(0, 8, 2.4, ink);
    if (!avatar) {
      for (final x in [-21.0, 21.0]) {
        final paw = Rect.fromCenter(center: Offset(x, 37), width: 20, height: 15);
        canvas.drawOval(paw, paint..color = const Color(0xffb9aaef));
        canvas.drawOval(paw.deflate(1.4), paint..color = Colors.white);
      }
    }
    canvas.restore();
  }

  @override
  bool shouldRepaint(_BunnyPainter old) => avatar != old.avatar || dark != old.dark;
}

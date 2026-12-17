// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_motion.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  testWidgets('thinking dots travel in sequence and respect reduced motion', (tester) async {
    Widget dots(bool reduce) => MaterialApp(
      home: MediaQuery(
        data: MediaQueryData(disableAnimations: reduce),
        child: const Center(child: BunnyThinkingDots()),
      ),
    );
    double y(int i) => tester.widget<Transform>(find.byKey(ValueKey('bunny.thinking.dot.$i'))).transform.storage[13];
    await tester.pumpWidget(dots(false));
    await tester.pump(const Duration(milliseconds: 240));
    expect(y(0), lessThan(y(1)));
    expect(y(1), lessThan(y(2)));
    await tester.pumpWidget(dots(true));
    expect(y(0), y(2));
    await tester.pump(const Duration(seconds: 2));
    expect(y(0), y(1));
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('fresh bubbles enter only once even after list recycling', (tester) async {
    final arrivals = BunnyArrivals();
    Widget build() => MaterialApp(home: Builder(builder: (_) => arrivals.wrap('ask', const Text('Ask'))));
    arrivals.mark('ask');
    await tester.pumpWidget(build());
    final fade = find.ancestor(of: find.text('Ask'), matching: find.byType(Opacity));
    expect(tester.widget<Opacity>(fade).opacity, lessThan(1));
    await tester.pump(const Duration(milliseconds: 250));
    expect(tester.widget<Opacity>(fade).opacity, 1);
    await tester.pumpWidget(const SizedBox());
    await tester.pumpWidget(build());
    expect(fade, findsNothing);
  });
}

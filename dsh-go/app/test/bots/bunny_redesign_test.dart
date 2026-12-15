// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_markdown.dart';
import 'package:dsh_app/bunny/bunny_theme.dart';
import 'package:dsh_app/ui/chat/render/markdown_math.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';

void main() {
  test('bunnyTheme matches official blue/neutral palette in light and dark', () {
    final light = bunnyTheme(ThemeData.light());
    final dark = bunnyTheme(ThemeData.dark());
    expect(light.colorScheme.primary, const Color(0xFF1E9BFF));
    expect(dark.colorScheme.primary, const Color(0xFF1E9BFF));
    expect(light.colorScheme.surface, const Color(0xFFFFFFFF));
    expect(dark.colorScheme.surface, const Color(0xFF0E0E10));
    expect(dark.colorScheme.surfaceContainer, const Color(0xFF1C1C1E));
    expect(light.colorScheme.surfaceContainer, const Color(0xFFF2F2F5));
  });

  testWidgets('assistant markdown renders headings, LaTeX and tables', (tester) async {
    await tester.pumpWidget(bunnyApp(const Scaffold(
      body: SingleChildScrollView(
        child: BunnyMarkdown(text: '# 标题\n\n公式 \$x^2\$ 结束\n\n| A | B |\n|---|---|\n| 1 | 2 |'),
      ),
    )));
    await tester.pumpAndSettle();
    expect(find.textContaining('标题'), findsOneWidget);
    expect(find.byType(MathFormula), findsWidgets);
    expect(find.textContaining('A'), findsWidgets);
    expect(tester.takeException(), isNull);
  });
}

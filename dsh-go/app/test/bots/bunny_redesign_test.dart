// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_home.dart';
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

  testWidgets('toolbar tint tracks theme, inset and high contrast without filtering', (tester) async {
    for (final base in [ThemeData.light(), ThemeData.dark()]) {
      final theme = bunnyTheme(base);
      for (final contrast in [false, true]) {
        await tester.pumpWidget(MaterialApp(
          theme: theme,
          themeAnimationDuration: Duration.zero,
          home: MediaQuery(
            data: MediaQueryData(padding: const EdgeInsets.only(top: 40), highContrast: contrast),
            child: const BunnyFadingGlassBackdrop(child: SizedBox(height: 96)),
          ),
        ));
        expect(find.byType(BackdropFilter), findsNothing);
        expect(find.byType(ShaderMask), findsNothing);
        final fill = tester.widget<DecoratedBox>(find.byKey(const Key('bunny.fading.glass.fill')));
        final decoration = fill.decoration as BoxDecoration;
        if (contrast) {
          expect(decoration.gradient, isNull);
          expect(decoration.color, theme.colorScheme.surface);
        } else {
          final gradient = decoration.gradient! as LinearGradient;
          expect(gradient.stops![1], 40 / 96);
          expect(gradient.colors.first.a, greaterThan(.9));
          expect(gradient.colors.last.a, 0);
          for (final color in gradient.colors) {
            expect(color.withValues(alpha: 1), theme.colorScheme.surface);
          }
        }
        final style = bunnyTopButton(tester.element(find.byType(BunnyFadingGlassBackdrop)));
        final dark = base.brightness == Brightness.dark;
        expect(style.backgroundColor!.resolve({}), dark ? const Color(0xFF303030) : Colors.white);
        expect(style.foregroundColor!.resolve({}), dark ? Colors.white : Colors.black);
      }
    }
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

  testWidgets('Only sheets blur, the toolbar uses a gradient and the composer is opaque', (tester) async {
    final client = FakeBunnyClient();
    final settings = await memorySettings();
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: settings)));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.top.glass')), findsOneWidget);
    expect(find.byKey(const Key('bunny.composer.surface')), findsOneWidget);
    final top = find.byKey(const Key('bunny.top.glass'));
    expect(find.descendant(of: top, matching: find.byType(ShaderMask)), findsNothing);
    expect(find.descendant(of: top, matching: find.byType(BackdropFilter)), findsNothing);
    final topFill = tester.widget<DecoratedBox>(find.byKey(const Key('bunny.fading.glass.fill')));
    final tint = (topFill.decoration as BoxDecoration).gradient! as LinearGradient;
    expect(tint.colors.first.a, greaterThan(.9));
    expect(tint.colors.last.a, 0);
    for (var i = 1; i < tint.colors.length; i++) {
      expect(tint.colors[i].a, lessThan(tint.colors[i - 1].a));
    }
    expect(tester.widget<Container>(find.byKey(const Key('bunny.topBar'))).decoration, isNull);
    expect(
      find.descendant(of: find.byKey(const Key('bunny.composer.surface')), matching: find.byType(BackdropFilter)),
      findsNothing,
    );
    final composer = tester.widget<AnimatedContainer>(find.descendant(
      of: find.byKey(const Key('bunny.composer.surface')), matching: find.byType(AnimatedContainer),
    ).first);
    expect((composer.decoration as BoxDecoration).color!.a, 1);
    expect(find.byType(BackdropFilter), findsNothing);

    await tester.tap(find.byKey(const Key('bunny.models')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
    expect(find.byKey(const Key('bunny.sheet.glass')), findsOneWidget);
    expect(
      find.descendant(of: find.byKey(const Key('bunny.sheet.glass')), matching: find.byType(BackdropFilter)),
      findsOneWidget,
    );
    Navigator.of(tester.element(find.byKey(const Key('bunny.sheet.glass')))).pop();
    await tester.pumpAndSettle();
  });

  testWidgets('Bunny dialogs use the frosted glass surface', (tester) async {
    await tester.pumpWidget(
      bunnyApp(
        Builder(
          builder: (context) => Scaffold(
            body: Center(
              child: TextButton(
                onPressed: () => showBunnyDialog<void>(
                  context: context,
                  builder: (_) => const Text('glass dialog'),
                ),
                child: const Text('open'),
              ),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.dialog.glass')), findsOneWidget);
    expect(
      find.descendant(of: find.byKey(const Key('bunny.dialog.glass')), matching: find.byType(BackdropFilter)),
      findsOneWidget,
    );
    expect(find.text('glass dialog'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
